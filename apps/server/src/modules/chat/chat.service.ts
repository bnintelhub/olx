import { ReportReason } from '@prisma/client';
import { ChatConversationService } from './chat.conversation.service';
import { ChatMessageService } from './chat.message.service';
import { ChatModerationService } from './chat.moderation.service';
import { ChatMessageItem, SendMessagePayload } from './chat.types';

export class ChatService {
  static startConversation(buyerId: string, adId: string, initialMessage?: string, clientMessageId?: string) {
    return ChatConversationService.startConversation(buyerId, adId, initialMessage, clientMessageId);
  }

  static getConversations(userId: string, filter: 'all' | 'archived' = 'all') {
    return ChatConversationService.getConversations(userId, filter);
  }

  static getMessages(userId: string, conversationId: string, cursor?: string, limit = 30) {
    return ChatMessageService.getMessages(userId, conversationId, cursor, limit);
  }

  static sendMessage(
    userId: string,
    payload: SendMessagePayload
  ): Promise<{ message: ChatMessageItem; safetyNotice?: string | null; isDuplicate?: boolean }> {
    return ChatMessageService.sendMessage(userId, payload);
  }

  static markAsRead(userId: string, conversationId: string) {
    return ChatMessageService.markAsRead(userId, conversationId);
  }

  static deleteMessage(userId: string, messageId: string) {
    return ChatMessageService.deleteMessage(userId, messageId);
  }

  static blockUser(blockerId: string, blockedId: string) {
    return ChatModerationService.blockUser(blockerId, blockedId);
  }

  static unblockUser(blockerId: string, blockedId: string) {
    return ChatModerationService.unblockUser(blockerId, blockedId);
  }

  static reportChat(
    reporterId: string,
    data: { conversationId?: string; messageId?: string; reportedUserId?: string; reason: ReportReason; details?: string }
  ) {
    return ChatModerationService.reportChat(reporterId, data);
  }

  static togglePinConversation(userId: string, conversationId: string, isPinned?: boolean) {
    return ChatConversationService.togglePinConversation(userId, conversationId, isPinned);
  }

  static toggleArchiveConversation(userId: string, conversationId: string, isArchived?: boolean) {
    return ChatConversationService.toggleArchiveConversation(userId, conversationId, isArchived);
  }
}
