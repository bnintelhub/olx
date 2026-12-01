import { prisma } from '../../config/prisma';
import { AppError } from '../../shared/errors/app-error';
import { MessageType, MessageStatus, Prisma } from '@prisma/client';
import { dispatchNotificationJob } from '../../jobs/notification.job';
import { ChatAbuseService } from './chat.abuse.service';
import { ChatPresenceService } from './chat.presence.service';
import { ChatConversationSummary } from './chat.types';
import { CONV_INCLUDE, formatStartConvSummary } from './chat.mapper';

export class ChatConversationService {
  static async startConversation(
    buyerId: string,
    adId: string,
    initialMessage?: string,
    clientMessageId?: string
  ) {
    const ad = await prisma.ad.findUnique({
      where: { id: adId },
      include: {
        images: { where: { isCover: true }, take: 1 },
        user: { select: { id: true, profile: true, phoneNumber: true } },
      },
    });

    if (!ad) throw new AppError(404, 'AD_NOT_FOUND', 'Listing not found');
    if (ad.deletedAt) throw new AppError(400, 'AD_DELETED', 'Listing is no longer active');
    if (ad.status === 'REJECTED' || ad.status === 'ARCHIVED') {
      throw new AppError(400, 'AD_UNAVAILABLE', 'Listing is not eligible for chat inquiries');
    }

    if (ad.userId === buyerId) {
      const existing = await prisma.conversation.findFirst({
        where: { adId, sellerId: buyerId, lastMessageId: { not: null } },
        orderBy: { lastMessageAt: 'desc' },
        include: CONV_INCLUDE,
      });

      if (existing) {
        return {
          ...formatStartConvSummary(existing, buyerId, 'Buyer'),
          unreadCount: existing.sellerUnreadCount,
          createdMessage: null,
        };
      }
      throw new AppError(400, 'OWN_AD', 'You cannot initiate a conversation on your own listing');
    }

    const sellerId = ad.userId;
    const isBlocked = await prisma.block.findFirst({
      where: { OR: [{ blockerId: buyerId, blockedId: sellerId }, { blockerId: sellerId, blockedId: buyerId }] },
    });
    if (isBlocked) throw new AppError(403, 'USER_BLOCKED', 'Communication is restricted with this user');

    let conversation = await prisma.conversation.findUnique({
      where: { adId_buyerId_sellerId: { adId, buyerId, sellerId } },
      include: CONV_INCLUDE,
    });

    let createdMessage: any = null;

    if (!conversation) {
      const newConvLimit = await ChatAbuseService.checkNewConversationLimit(buyerId);
      if (!newConvLimit.allowed) {
        throw new AppError(429, 'RATE_LIMIT_EXCEEDED', 'Too many new conversations initiated. Please try again later.');
      }

      const trimmedInitial = (initialMessage || '').trim();
      if (trimmedInitial) {
        const spamCheck = ChatAbuseService.analyzeMessageRisk(trimmedInitial);
        if (!spamCheck.allowed) {
          throw new AppError(400, 'MESSAGE_REJECTED', spamCheck.reason || 'Message violates safety guidelines');
        }
      }

      try {
        if (trimmedInitial) {
          const txRes = await prisma.$transaction(async (tx) => {
            const createdConv = await tx.conversation.create({
              data: {
                adId,
                buyerId,
                sellerId,
                lastMessageText: trimmedInitial.slice(0, 500),
                lastMessageAt: new Date(),
                lastActivityAt: new Date(),
                buyerUnreadCount: 0,
                sellerUnreadCount: 1,
                status: 'ACTIVE',
              },
            });

            const createdMsg = await tx.message.create({
              data: {
                conversationId: createdConv.id,
                senderId: buyerId,
                receiverId: sellerId,
                type: MessageType.TEXT,
                content: trimmedInitial,
                status: MessageStatus.SENT,
                clientMessageId,
              },
              include: {
                sender: { select: { id: true, profile: { select: { name: true, avatarUrl: true } } } },
              },
            });

            await tx.conversation.update({
              where: { id: createdConv.id },
              data: { lastMessageId: createdMsg.id },
            });

            const fullConv = await tx.conversation.findUniqueOrThrow({
              where: { id: createdConv.id },
              include: CONV_INCLUDE,
            });
            return { fullConv, createdMsg };
          });

          conversation = txRes.fullConv;
          createdMessage = { ...txRes.createdMsg, attachmentUrl: null, isDeleted: false };

          void dispatchNotificationJob({
            userId: sellerId,
            type: 'CHAT_MESSAGE',
            title: 'New buyer inquiry',
            body: `${conversation.buyer.profile?.name || 'A buyer'} sent you an inquiry on "${ad.title}"`,
            data: { conversationId: conversation.id },
          });
        } else {
          // Open conversation container silently without auto-sending a message or notifying seller
          conversation = await prisma.conversation.create({
            data: {
              adId,
              buyerId,
              sellerId,
              lastMessageId: null,
              lastMessageText: null,
              lastMessageAt: null,
              lastActivityAt: new Date(),
              buyerUnreadCount: 0,
              sellerUnreadCount: 0,
              status: 'ACTIVE',
            },
            include: CONV_INCLUDE,
          });
        }
      } catch (err: any) {
        if (err.code === 'P2002' || err.message?.includes('Unique constraint')) {
          conversation = await prisma.conversation.findUniqueOrThrow({
            where: { adId_buyerId_sellerId: { adId, buyerId, sellerId } },
            include: CONV_INCLUDE,
          });
        } else {
          throw err;
        }
      }
    }

    return {
      ...formatStartConvSummary(conversation, buyerId),
      createdMessage,
    };
  }

  static async getConversations(userId: string, filter: 'all' | 'archived' = 'all') {
    const where: Prisma.ConversationWhereInput =
      filter === 'archived'
        ? {
            OR: [
              { buyerId: userId, buyerDeletedAt: null, buyerArchivedAt: { not: null }, lastMessageId: { not: null } },
              { sellerId: userId, sellerDeletedAt: null, sellerArchivedAt: { not: null }, lastMessageId: { not: null } },
            ],
          }
        : {
            OR: [
              { buyerId: userId, buyerDeletedAt: null, buyerArchivedAt: null, lastMessageId: { not: null } },
              { sellerId: userId, sellerDeletedAt: null, sellerArchivedAt: null, lastMessageId: { not: null } },
            ],
          };

    const conversations = await prisma.conversation.findMany({
      where,
      orderBy: [{ lastMessageAt: 'desc' }, { createdAt: 'desc' }],
      include: CONV_INCLUDE,
    });

    const otherUserIds = conversations.map((c) => (c.buyerId === userId ? c.sellerId : c.buyerId));
    const onlineMap = await ChatPresenceService.getOnlineStatusBatch(otherUserIds);

    let totalUnread = 0;
    const formatted: ChatConversationSummary[] = conversations.map((conv: any) => {
      const isBuyer = conv.buyerId === userId;
      const unread = isBuyer ? conv.buyerUnreadCount : conv.sellerUnreadCount;
      totalUnread += unread;

      const otherParty = isBuyer ? conv.seller : conv.buyer;
      const pinnedAt: Date | null = isBuyer ? (conv.buyerPinnedAt ?? null) : (conv.sellerPinnedAt ?? null);
      const summary = formatStartConvSummary(conv, userId, isBuyer ? 'Seller' : 'Buyer', Boolean(onlineMap[otherParty.id]));

      return {
        ...summary,
        isPinned: Boolean(pinnedAt),
        pinnedAt,
        isArchived: Boolean(isBuyer ? conv.buyerArchivedAt : conv.sellerArchivedAt),
      };
    });

    formatted.sort((a, b) => {
      if (a.isPinned !== b.isPinned) return a.isPinned ? -1 : 1;
      if (a.isPinned && b.isPinned) {
        const pinA = a.pinnedAt ? new Date(a.pinnedAt).getTime() : 0;
        const pinB = b.pinnedAt ? new Date(b.pinnedAt).getTime() : 0;
        if (pinB !== pinA) return pinB - pinA;
      }
      const actA = new Date(a.lastActivityAt || a.lastMessageAt || 0).getTime();
      const actB = new Date(b.lastActivityAt || b.lastMessageAt || 0).getTime();
      return actB - actA;
    });

    return { conversations: formatted, totalUnread };
  }

  static async togglePinConversation(userId: string, conversationId: string, isPinned?: boolean) {
    const conversation = await prisma.conversation.findUnique({ where: { id: conversationId } });
    if (!conversation) throw new AppError(404, 'CONVERSATION_NOT_FOUND', 'Conversation not found');
    if (conversation.buyerId !== userId && conversation.sellerId !== userId) {
      throw new AppError(403, 'FORBIDDEN', 'Access denied to this conversation');
    }

    const isBuyer = conversation.buyerId === userId;
    const currentPinned = isBuyer ? Boolean((conversation as any).buyerPinnedAt) : Boolean((conversation as any).sellerPinnedAt);
    const newPinned = isPinned !== undefined ? isPinned : !currentPinned;
    const newPinnedAt = newPinned ? new Date() : null;

    await prisma.conversation.update({
      where: { id: conversationId },
      data: (isBuyer ? { buyerPinnedAt: newPinnedAt } : { sellerPinnedAt: newPinnedAt }) as any,
    });

    return { conversationId, isPinned: newPinned, pinnedAt: newPinnedAt };
  }

  static async toggleArchiveConversation(userId: string, conversationId: string, isArchived?: boolean) {
    const conversation = await prisma.conversation.findUnique({ where: { id: conversationId } });
    if (!conversation) throw new AppError(404, 'CONVERSATION_NOT_FOUND', 'Conversation not found');
    if (conversation.buyerId !== userId && conversation.sellerId !== userId) {
      throw new AppError(403, 'FORBIDDEN', 'Access denied to this conversation');
    }

    const isBuyer = conversation.buyerId === userId;
    const currentArchived = isBuyer ? Boolean(conversation.buyerArchivedAt) : Boolean(conversation.sellerArchivedAt);
    const newArchived = isArchived !== undefined ? isArchived : !currentArchived;
    const newArchivedAt = newArchived ? new Date() : null;

    await prisma.conversation.update({
      where: { id: conversationId },
      data: isBuyer ? { buyerArchivedAt: newArchivedAt } : { sellerArchivedAt: newArchivedAt },
    });

    return { conversationId, isArchived: newArchived, archivedAt: newArchivedAt };
  }
}
