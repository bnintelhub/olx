import { prisma } from '../../config/prisma';
import { AppError } from '../../shared/errors/app-error';
import { MessageType, MessageStatus } from '@prisma/client';
import { dispatchNotificationJob } from '../../jobs/notification.job';
import { ChatAbuseService } from './chat.abuse.service';
import { ChatPresenceService } from './chat.presence.service';
import { ChatMessageItem, SendMessagePayload } from './chat.types';
import { toPublicMediaUrl } from '../../shared/utils/media-url.util';
import { getAdCoverUrl } from './chat.mapper';

export class ChatMessageService {
  static async getMessages(userId: string, conversationId: string, cursor?: string, limit = 30) {
    const conversation = await prisma.conversation.findUnique({
      where: { id: conversationId },
      include: {
        ad: { select: { id: true, title: true, price: true, status: true, slug: true, images: { take: 1, include: { mediaAsset: true } } } },
        buyer: { select: { id: true, profile: true } },
        seller: { select: { id: true, profile: true } },
      },
    });

    if (!conversation) throw new AppError(404, 'CONVERSATION_NOT_FOUND', 'Conversation not found');
    if (conversation.buyerId !== userId && conversation.sellerId !== userId) {
      throw new AppError(403, 'FORBIDDEN', 'Access denied to this conversation');
    }

    await this.markAsRead(userId, conversationId);

    const safeLimit = Math.min(Math.max(limit, 10), 100);
    const messages = await prisma.message.findMany({
      where: { conversationId },
      take: safeLimit + 1,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      orderBy: { createdAt: 'desc' },
      include: { sender: { select: { id: true, profile: { select: { name: true, avatarUrl: true } } } } },
    });

    const hasMore = messages.length > safeLimit;
    const pagedMessages = hasMore ? messages.slice(0, safeLimit) : messages;
    const nextCursor = hasMore ? pagedMessages[pagedMessages.length - 1].id : null;

    const rawFormatted: ChatMessageItem[] = pagedMessages.reverse().map((m) => ({
      id: m.id,
      conversationId: m.conversationId,
      senderId: m.senderId,
      receiverId: m.receiverId,
      type: m.type,
      content: m.deletedAt ? 'This message was deleted' : m.content,
      attachmentUrl: m.deletedAt ? null : m.attachmentUrl ? toPublicMediaUrl(m.attachmentUrl) : null,
      replyToMessageId: m.replyToMessageId,
      clientMessageId: m.clientMessageId || null,
      status: m.status,
      isDeleted: Boolean(m.deletedAt),
      createdAt: m.createdAt,
      sender: m.sender,
    }));

    const formatted: ChatMessageItem[] = [];
    for (const msg of rawFormatted) {
      const isDup = formatted.some((prev) => {
        if (prev.senderId !== msg.senderId) return false;
        const timeDiff = Math.abs(new Date(prev.createdAt).getTime() - new Date(msg.createdAt).getTime());
        if (timeDiff > 3500) return false;
        if (msg.attachmentUrl && prev.attachmentUrl === msg.attachmentUrl) return true;
        if (msg.content && prev.content === msg.content) return true;
        return false;
      });
      if (!isDup) formatted.push(msg);
    }

    const isBuyer = conversation.buyerId === userId;
    const otherParty = isBuyer ? conversation.seller : conversation.buyer;

    return {
      messages: formatted,
      nextCursor,
      conversation: {
        id: conversation.id,
        adId: conversation.adId,
        ad: {
          id: conversation.ad.id,
          title: conversation.ad.title,
          price: Number(conversation.ad.price),
          status: conversation.ad.status,
          slug: conversation.ad.slug,
          imageUrl: getAdCoverUrl(conversation.ad.images[0]),
        },
        otherParty: {
          id: otherParty.id,
          name: otherParty.profile?.name || (isBuyer ? 'Seller' : 'Buyer'),
          avatarUrl: otherParty.profile?.avatarUrl || null,
          role: isBuyer ? 'Seller' : 'Buyer',
          isOnline: await ChatPresenceService.isUserOnline(otherParty.id),
        },
        lastMessageText: conversation.lastMessageText,
        lastMessageAt: conversation.lastMessageAt,
        lastActivityAt: conversation.lastActivityAt || conversation.lastMessageAt || conversation.createdAt,
        unreadCount: 0,
        isBlocked: conversation.isBlocked,
        status: conversation.status,
      },
    };
  }

  static async sendMessage(
    userId: string,
    payload: SendMessagePayload
  ): Promise<{ message: ChatMessageItem; safetyNotice?: string | null; isDuplicate?: boolean }> {
    const { conversationId, content, attachmentUrl, clientMessageId, replyToMessageId } = payload;
    const textContent = (content || '').trim();

    if (!textContent && !attachmentUrl) {
      throw new AppError(400, 'EMPTY_MESSAGE', 'Message content or image attachment is required');
    }

    if (textContent.length > 2000) {
      throw new AppError(400, 'MESSAGE_TOO_LONG', 'Message exceeds 2000 characters limit');
    }

    if (clientMessageId) {
      const existing = await prisma.message.findFirst({
        where: { conversationId, senderId: userId, clientMessageId },
        include: { sender: { select: { id: true, profile: { select: { name: true, avatarUrl: true } } } } },
      });
      if (existing) {
        return {
          message: {
            ...existing,
            attachmentUrl: existing.attachmentUrl ? toPublicMediaUrl(existing.attachmentUrl) : null,
            isDeleted: Boolean(existing.deletedAt),
          },
          isDuplicate: true,
        };
      }
    }

    const recentDuplicate = await prisma.message.findFirst({
      where: {
        conversationId,
        senderId: userId,
        content: textContent,
        attachmentUrl: attachmentUrl || null,
        createdAt: { gte: new Date(Date.now() - 3500) },
      },
      include: { sender: { select: { id: true, profile: { select: { name: true, avatarUrl: true } } } } },
    });
    if (recentDuplicate) {
      return {
        message: {
          ...recentDuplicate,
          attachmentUrl: recentDuplicate.attachmentUrl ? toPublicMediaUrl(recentDuplicate.attachmentUrl) : null,
          isDeleted: Boolean(recentDuplicate.deletedAt),
        },
        isDuplicate: true,
      };
    }

    const conversation = await prisma.conversation.findUnique({
      where: { id: conversationId },
      include: { ad: true },
    });

    if (!conversation) throw new AppError(404, 'CONVERSATION_NOT_FOUND', 'Conversation not found');
    if (conversation.buyerId !== userId && conversation.sellerId !== userId) {
      throw new AppError(403, 'FORBIDDEN', 'Access denied to this conversation');
    }
    if (conversation.isBlocked) {
      throw new AppError(403, 'CONVERSATION_BLOCKED', 'This conversation is blocked');
    }

    const isBuyer = conversation.buyerId === userId;
    const recipientId = isBuyer ? conversation.sellerId : conversation.buyerId;

    const isUserBlocked = await prisma.block.findFirst({
      where: { OR: [{ blockerId: userId, blockedId: recipientId }, { blockerId: recipientId, blockedId: userId }] },
    });
    if (isUserBlocked) {
      throw new AppError(403, 'USER_BLOCKED', 'Messaging is blocked between you and this user');
    }

    const rateCheck = await ChatAbuseService.checkRateLimits(userId, conversationId);
    if (!rateCheck.allowed) {
      throw new AppError(429, 'RATE_LIMIT_EXCEEDED', `Message sending rate limit exceeded. Retry in ${rateCheck.retryAfter || 10}s.`);
    }

    let safetyNotice: string | null = null;
    if (textContent) {
      const recentMessages = await prisma.message.findMany({
        where: { senderId: userId },
        take: 5,
        orderBy: { createdAt: 'desc' },
        select: { content: true },
      });
      const spamCheck = ChatAbuseService.analyzeMessageRisk(textContent, recentMessages.map((m) => m.content));
      if (!spamCheck.allowed) {
        throw new AppError(400, 'MESSAGE_REJECTED', spamCheck.reason || 'Message violates marketplace safety guidelines');
      }
      safetyNotice = spamCheck.safetyNotice || null;
    }

    const message = await prisma.$transaction(async (tx) => {
      let mediaAssetId: string | null = null;
      if (attachmentUrl) {
        const mediaMatch = attachmentUrl.match(/med_[a-zA-Z0-9_]+/);
        if (mediaMatch) mediaAssetId = mediaMatch[0];
      }

      const created = await tx.message.create({
        data: {
          conversationId,
          senderId: userId,
          receiverId: recipientId,
          type: attachmentUrl ? MessageType.IMAGE : MessageType.TEXT,
          content: textContent || (attachmentUrl ? 'Photo' : ''),
          attachmentUrl: attachmentUrl || null,
          attachmentMediaAssetId: mediaAssetId,
          replyToMessageId: replyToMessageId || null,
          clientMessageId: clientMessageId || null,
          status: MessageStatus.SENT,
        },
        include: {
          sender: { select: { id: true, profile: { select: { name: true, avatarUrl: true } } } },
        },
      });

      if (mediaAssetId) {
        await tx.mediaAsset.updateMany({
          where: { id: mediaAssetId },
          data: { entityType: 'CHAT', entityId: created.id, status: 'READY' },
        }).catch(() => {});
      }

      await tx.conversation.update({
        where: { id: conversationId },
        data: {
          lastMessageId: created.id,
          lastMessageText: (textContent || 'Photo').slice(0, 500),
          lastMessageAt: new Date(),
          lastActivityAt: new Date(),
          buyerUnreadCount: isBuyer ? conversation.buyerUnreadCount : { increment: 1 },
          sellerUnreadCount: isBuyer ? { increment: 1 } : conversation.sellerUnreadCount,
          buyerDeletedAt: null,
          sellerDeletedAt: null,
        },
      });

      return created;
    });

    void dispatchNotificationJob({
      userId: recipientId,
      type: 'CHAT_MESSAGE',
      title: 'New message',
      body: `${message.sender.profile?.name || 'Someone'}: ${(textContent || 'Sent a photo').slice(0, 60)}`,
      data: { conversationId, messageId: message.id },
    });

    return {
      message: {
        ...message,
        attachmentUrl: message.attachmentUrl ? toPublicMediaUrl(message.attachmentUrl) : null,
        isDeleted: false,
      },
      safetyNotice,
    };
  }

  static async markAsRead(userId: string, conversationId: string) {
    const conversation = await prisma.conversation.findUnique({ where: { id: conversationId } });
    if (!conversation) return;

    const isBuyer = conversation.buyerId === userId;
    await prisma.conversation.update({
      where: { id: conversationId },
      data: isBuyer ? { buyerUnreadCount: 0 } : { sellerUnreadCount: 0 },
    });

    await prisma.message.updateMany({
      where: { conversationId, senderId: { not: userId }, status: { not: MessageStatus.READ } },
      data: { status: MessageStatus.READ },
    });
  }

  static async deleteMessage(userId: string, messageId: string) {
    let msg = await prisma.message.findUnique({
      where: { id: messageId },
      include: { conversation: { select: { id: true, buyerId: true, sellerId: true, lastMessageId: true } } },
    });

    if (!msg) {
      msg = await prisma.message.findFirst({
        where: { clientMessageId: messageId },
        include: { conversation: { select: { id: true, buyerId: true, sellerId: true, lastMessageId: true } } },
      });
    }

    if (!msg) throw new AppError(404, 'MESSAGE_NOT_FOUND', 'Message not found');
    if (msg.senderId !== userId) throw new AppError(403, 'FORBIDDEN', 'You can only delete your own messages');

    await prisma.message.update({ where: { id: msg.id }, data: { deletedAt: new Date() } });

    const isLastMessage = msg.conversation?.lastMessageId === msg.id;
    if (isLastMessage && msg.conversation) {
      await prisma.conversation.update({
        where: { id: msg.conversationId },
        data: { lastMessageText: 'This message was deleted' },
      });
    }

    return {
      success: true,
      conversationId: msg.conversationId,
      messageId: msg.id,
      clientMessageId: msg.clientMessageId,
      buyerId: msg.conversation?.buyerId,
      sellerId: msg.conversation?.sellerId,
      isLastMessage,
    };
  }
}
