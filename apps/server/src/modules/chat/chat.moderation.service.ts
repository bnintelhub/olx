import { prisma } from '../../config/prisma';
import { AppError } from '../../shared/errors/app-error';
import { ReportReason, ReportStatus } from '@prisma/client';

export class ChatModerationService {
  static async blockUser(blockerId: string, blockedId: string) {
    if (blockerId === blockedId) throw new AppError(400, 'CANNOT_BLOCK_SELF', 'Cannot block yourself');
    await prisma.block.upsert({
      where: { blockerId_blockedId: { blockerId, blockedId } },
      create: { blockerId, blockedId },
      update: {},
    });
    await prisma.conversation.updateMany({
      where: { OR: [{ buyerId: blockerId, sellerId: blockedId }, { buyerId: blockedId, sellerId: blockerId }] },
      data: { isBlocked: true },
    });
    return { success: true, message: 'User blocked successfully' };
  }

  static async unblockUser(blockerId: string, blockedId: string) {
    await prisma.block.deleteMany({ where: { blockerId, blockedId } });
    await prisma.conversation.updateMany({
      where: { OR: [{ buyerId: blockerId, sellerId: blockedId }, { buyerId: blockedId, sellerId: blockerId }] },
      data: { isBlocked: false },
    });
    return { success: true, message: 'User unblocked successfully' };
  }

  static async reportChat(
    reporterId: string,
    data: { conversationId?: string; messageId?: string; reportedUserId?: string; reason: ReportReason; details?: string }
  ) {
    let priority: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL' = 'LOW';
    if (data.reason === 'SPAM_OR_FRAUD') priority = 'HIGH';
    if (data.reason === 'PROHIBITED_ITEM' || data.reason === 'INAPPROPRIATE_CONTENT') priority = 'MEDIUM';

    const report = await prisma.report.create({
      data: {
        reporterId,
        reportedId: data.reportedUserId || null,
        conversationId: data.conversationId || null,
        messageId: data.messageId || null,
        reason: data.reason,
        details: data.details || null,
        status: ReportStatus.PENDING,
      },
    });
    return { success: true, reportId: report.id, priority };
  }
}
