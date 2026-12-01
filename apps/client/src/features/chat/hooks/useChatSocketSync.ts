import { useEffect, useRef } from 'react';
import type { Socket } from 'socket.io-client';
import { apiClient } from '@/lib/api-client';
import { playConversationSound, playNotificationSound } from '@/lib/soundService';
import { ConversationItem } from '../components/ChatConversationList';
import { getChatSocket } from '../services/chatSocket.service';
import { useChatUnreadStore } from '../stores/useChatUnreadStore';
import { MessageItem } from '../types/chat.types';
import { reconcileIncomingMessage, sortConversationsDesc } from '../utils/chatMessageSync';

interface UseChatSocketSyncParams {
  enabled: boolean;
  userId?: string;
  activeConvIdRef: React.MutableRefObject<string | null>;
  userIdRef: React.MutableRefObject<string | undefined>;
  socketRef: React.MutableRefObject<Socket | null>;
  setMessages: React.Dispatch<React.SetStateAction<MessageItem[]>>;
  setConversations: React.Dispatch<React.SetStateAction<ConversationItem[]>>;
  setIsOtherTyping: React.Dispatch<React.SetStateAction<boolean>>;
  otherTypingTimerRef: React.MutableRefObject<any>;
  fetchInboxRef: React.MutableRefObject<((isInitial?: boolean) => Promise<void>) | null>;
  fetchConversationMessagesRef: React.MutableRefObject<((convId: string, force?: boolean) => Promise<void>) | null>;
  removePendingRecord: (clientMessageId?: string) => void;
  swapPreviewWhenReady: (convId: string, messageId: string, serverUrl: string, blobUrl: string) => void;
  scrollToBottom: (behavior?: ScrollBehavior) => void;
  playSounds?: boolean;
}

export function useChatSocketSync({
  enabled,
  userId,
  activeConvIdRef,
  userIdRef,
  socketRef,
  setMessages,
  setConversations,
  setIsOtherTyping,
  otherTypingTimerRef,
  fetchInboxRef,
  fetchConversationMessagesRef,
  removePendingRecord,
  swapPreviewWhenReady,
  scrollToBottom,
  playSounds = true,
}: UseChatSocketSyncParams) {
  const removePendingRef = useRef(removePendingRecord);
  removePendingRef.current = removePendingRecord;
  const swapPreviewRef = useRef(swapPreviewWhenReady);
  swapPreviewRef.current = swapPreviewWhenReady;
  const scrollToBottomRef = useRef(scrollToBottom);
  scrollToBottomRef.current = scrollToBottom;

  useEffect(() => {
    if (!enabled || !userId) return;

    let socket: Socket | null = null;
    let isMounted = true;

    const handleConnect = () => {
      if (activeConvIdRef.current) {
        socket?.emit('conversation.join', { conversationId: activeConvIdRef.current });
        void fetchConversationMessagesRef.current?.(activeConvIdRef.current, true);
      }
    };

    const handleChatReady = () => {
      if (activeConvIdRef.current) {
        socket?.emit('conversation.join', { conversationId: activeConvIdRef.current });
      }
    };

    const handleMessageNew = (msg: MessageItem) => {
      const currentActiveId = activeConvIdRef.current;
      const currentUserId = userIdRef.current;
      const isCurrentActive = msg.conversationId === currentActiveId;
      const isFromMe = msg.senderId === currentUserId;

      if (!isFromMe && playSounds) {
        if (isCurrentActive && document.visibilityState === 'visible') {
          playConversationSound();
        } else {
          playNotificationSound();
        }
      }

      if (msg.clientMessageId && isFromMe) {
        removePendingRef.current(msg.clientMessageId);
      }

      if (isCurrentActive) {
        setMessages((prev) => {
          const { next, resolvedClientId, pendingSwap } = reconcileIncomingMessage(prev, msg);
          if (resolvedClientId) removePendingRef.current(resolvedClientId);
          if (pendingSwap) {
            swapPreviewRef.current(msg.conversationId, pendingSwap.id, pendingSwap.serverUrl, pendingSwap.blobUrl);
          }
          return next;
        });

        if (otherTypingTimerRef.current) clearTimeout(otherTypingTimerRef.current);
        setIsOtherTyping(false);
        setTimeout(() => scrollToBottomRef.current('smooth'), 50);

        if (!isFromMe && currentActiveId) {
          socket?.emit('message.read', { conversationId: currentActiveId });
          void apiClient.patch(`/chat/conversations/${currentActiveId}/read`).catch(() => {});
          useChatUnreadStore.getState().fetchUnreadCount();
        }
      }

      const msgTime = typeof msg.createdAt === 'string' ? msg.createdAt : new Date(msg.createdAt).toISOString();
      const msgText = msg.content || (msg.attachmentUrl ? 'Photo' : 'New message');

      setConversations((prev) => {
        const exists = prev.some((c) => c.id === msg.conversationId);
        if (!exists) {
          void fetchInboxRef.current?.(false);
          return prev;
        }
        const updated = prev.map((c) =>
          c.id === msg.conversationId
            ? {
                ...c,
                lastMessageText: msgText,
                lastMessageAt: msgTime,
                lastActivityAt: msgTime,
                unreadCount: isCurrentActive || isFromMe ? 0 : c.unreadCount + 1,
              }
            : c
        );
        return sortConversationsDesc(updated);
      });
    };

    const handleConvUpdated = (data: { conversationId: string; lastMessageText: string; lastMessageAt: string }) => {
      setConversations((prev) =>
        sortConversationsDesc(
          prev.map((c) =>
            c.id === data.conversationId
              ? {
                  ...c,
                  lastMessageText: data.lastMessageText,
                  lastMessageAt: data.lastMessageAt,
                  lastActivityAt: data.lastMessageAt,
                }
              : c
          )
        )
      );
    };

    const handleMessageSent = (data: { messageId: string; clientMessageId?: string; status: string }) => {
      if (!data.clientMessageId) return;
      removePendingRef.current(data.clientMessageId);
      setMessages((prev) =>
        prev.map((m) =>
          m.clientMessageId === data.clientMessageId
            ? {
                ...m,
                id: data.messageId,
                status: (data.status as any) || m.status || 'SENT',
                uploadStage: undefined,
                uploadProgress: undefined,
                uploadError: undefined,
              }
            : m
        )
      );
    };

    const handleMessageRead = (data: { conversationId: string; readerId: string }) => {
      const currentUserId = userIdRef.current;
      if (data.conversationId === activeConvIdRef.current && data.readerId !== currentUserId) {
        setMessages((prev) => prev.map((m) => (m.senderId === currentUserId ? { ...m, status: 'READ' } : m)));
      }
      if (data.readerId === currentUserId) {
        setConversations((prev) => prev.map((c) => (c.id === data.conversationId ? { ...c, unreadCount: 0 } : c)));
        void useChatUnreadStore.getState().fetchUnreadCount();
      }
    };

    const handleMessageDelivered = (data: { messageId: string; conversationId: string }) => {
      if (data.conversationId === activeConvIdRef.current) {
        setMessages((prev) =>
          prev.map((m) => (m.id === data.messageId && m.status === 'SENT' ? { ...m, status: 'DELIVERED' } : m))
        );
      }
    };

    const handleTypingStart = (data: { conversationId: string; userId: string }) => {
      if (data.conversationId === activeConvIdRef.current && data.userId && data.userId !== userIdRef.current) {
        setIsOtherTyping(true);
        if (otherTypingTimerRef.current) clearTimeout(otherTypingTimerRef.current);
        otherTypingTimerRef.current = setTimeout(() => setIsOtherTyping(false), 3500);
      }
    };

    const handleTypingStop = (data: { conversationId: string }) => {
      if (data.conversationId === activeConvIdRef.current) {
        if (otherTypingTimerRef.current) clearTimeout(otherTypingTimerRef.current);
        setIsOtherTyping(false);
      }
    };

    const handlePresenceUpdate = (data: { userId: string; isOnline: boolean }) => {
      setConversations((prev) =>
        prev.map((c) =>
          c.otherParty.id === data.userId ? { ...c, otherParty: { ...c.otherParty, isOnline: data.isOnline } } : c
        )
      );
    };

    const handleMessageDeleted = (data: { conversationId: string; messageId: string; clientMessageId?: string }) => {
      if (data.conversationId === activeConvIdRef.current) {
        setMessages((prev) =>
          prev.map((m) =>
            m.id === data.messageId ||
            (data.clientMessageId && m.id === data.clientMessageId) ||
            (m.clientMessageId &&
              (m.clientMessageId === data.messageId ||
                (data.clientMessageId && m.clientMessageId === data.clientMessageId)))
              ? {
                  ...m,
                  content: 'This message was deleted',
                  isDeleted: true,
                  attachmentUrl: undefined,
                  localPreviewUrl: undefined,
                }
              : m
          )
        );
      }
      setConversations((prev) =>
        prev.map((c) =>
          c.id === data.conversationId ? { ...c, lastMessageText: 'This message was deleted' } : c
        )
      );
    };

    void getChatSocket(userId).then((sock) => {
      if (!isMounted || !sock) return;
      socket = sock;
      socketRef.current = sock;

      sock.on('connect', handleConnect);
      sock.on('chat:ready', handleChatReady);
      sock.on('message.new', handleMessageNew);
      sock.on('conversation.updated', handleConvUpdated);
      sock.on('message.sent', handleMessageSent);
      sock.on('message.read', handleMessageRead);
      sock.on('message.delivered', handleMessageDelivered);
      sock.on('message.deleted', handleMessageDeleted);
      sock.on('typing.start', handleTypingStart);
      sock.on('typing.stop', handleTypingStop);
      sock.on('presence.update', handlePresenceUpdate);

      if (sock.connected) handleConnect();
    });

    return () => {
      isMounted = false;
      if (socket) {
        socket.off('connect', handleConnect);
        socket.off('chat:ready', handleChatReady);
        socket.off('message.new', handleMessageNew);
        socket.off('conversation.updated', handleConvUpdated);
        socket.off('message.sent', handleMessageSent);
        socket.off('message.read', handleMessageRead);
        socket.off('message.delivered', handleMessageDelivered);
        socket.off('message.deleted', handleMessageDeleted);
        socket.off('typing.start', handleTypingStart);
        socket.off('typing.stop', handleTypingStop);
        socket.off('presence.update', handlePresenceUpdate);
      }
    };
  }, [
    enabled,
    userId,
    activeConvIdRef,
    userIdRef,
    socketRef,
    setMessages,
    setConversations,
    setIsOtherTyping,
    otherTypingTimerRef,
    fetchInboxRef,
    fetchConversationMessagesRef,
    playSounds,
  ]);
}
