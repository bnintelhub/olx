import { useRef, useState } from 'react';
import type { Socket } from 'socket.io-client';
import { apiClient } from '@/lib/api-client';
import { ConversationItem } from '../components/ChatConversationList';
import { MessageItem } from '../types/chat.types';
import { sendMessageWithFallback, sortConversationsDesc, sortMessagesAsc } from '../utils/chatMessageSync';

interface UseChatActionsParams {
  userId?: string;
  activeConvId: string | null;
  socketRef: React.MutableRefObject<Socket | null>;
  typingTimerRef: React.MutableRefObject<any>;
  inputText: string;
  setInputText: React.Dispatch<React.SetStateAction<string>>;
  setMessages: React.Dispatch<React.SetStateAction<MessageItem[]>>;
  setConversations: React.Dispatch<React.SetStateAction<ConversationItem[]>>;
  setChatAlert: React.Dispatch<React.SetStateAction<string | null>>;
  scrollToBottom: (behavior?: ScrollBehavior) => void;
  enqueueImageMessage: (convId: string, file: File, previewUrl: string, caption: string) => void;
  cancelOrRemoveLocalMessage: (id: string) => boolean;
}

export function useChatActions({
  userId,
  activeConvId,
  socketRef,
  typingTimerRef,
  inputText,
  setInputText,
  setMessages,
  setConversations,
  setChatAlert,
  scrollToBottom,
  enqueueImageMessage,
  cancelOrRemoveLocalMessage,
}: UseChatActionsParams) {
  const [isSending, setIsSending] = useState(false);
  const isSendingRef = useRef(false);
  const lastSentRef = useRef<{ text: string; time: number }>({ text: '', time: 0 });

  const handleInputChange = (val: string) => {
    setInputText(val);
    if (!activeConvId || !socketRef.current) return;

    if (val.trim().length === 0) {
      if (typingTimerRef.current) clearTimeout(typingTimerRef.current);
      socketRef.current.emit('typing.stop', { conversationId: activeConvId });
      return;
    }

    socketRef.current.emit('typing.start', { conversationId: activeConvId });
    if (typingTimerRef.current) clearTimeout(typingTimerRef.current);
    typingTimerRef.current = setTimeout(() => {
      socketRef.current?.emit('typing.stop', { conversationId: activeConvId });
    }, 2500);
  };

  const handleSendMessage = async (customText?: string, attachmentUrl?: string, localPreviewUrl?: string) => {
    if (typingTimerRef.current) clearTimeout(typingTimerRef.current);
    if (activeConvId && socketRef.current) {
      socketRef.current.emit('typing.stop', { conversationId: activeConvId });
    }

    const textToSend = (customText || inputText).trim();
    if ((!textToSend && !attachmentUrl) || !activeConvId || !userId || isSendingRef.current || isSending) return;

    const now = Date.now();
    if (textToSend && !attachmentUrl && lastSentRef.current.text === textToSend && now - lastSentRef.current.time < 2000) {
      return;
    }
    lastSentRef.current = { text: textToSend, time: now };
    isSendingRef.current = true;
    setIsSending(true);

    const convId = activeConvId;
    const clientMessageId = crypto.randomUUID();
    const tempId = `temp-${clientMessageId}`;

    const optimisticMsg: MessageItem = {
      id: tempId,
      conversationId: convId,
      senderId: userId,
      content: textToSend,
      attachmentUrl: localPreviewUrl || attachmentUrl || null,
      localPreviewUrl,
      clientMessageId,
      status: 'SENT',
      createdAt: new Date().toISOString(),
      isDeleted: false,
    };

    setMessages((prev) => sortMessagesAsc([...prev, optimisticMsg]));
    setTimeout(() => scrollToBottom('smooth'), 50);
    if (!customText) setInputText('');

    const sendRes = await sendMessageWithFallback(socketRef.current, {
      conversationId: convId,
      content: textToSend,
      attachmentUrl,
      clientMessageId,
    });

    if (sendRes.ok && sendRes.data) {
      setMessages((prev) =>
        sortMessagesAsc(
          prev.map((m) =>
            m.id === tempId || m.clientMessageId === clientMessageId
              ? { ...sendRes.data!, isDeleted: false }
              : m
          )
        )
      );
      if (sendRes.safetyNotice) setChatAlert(sendRes.safetyNotice);
      setConversations((prev) =>
        sortConversationsDesc(
          prev.map((c) =>
            c.id === convId
              ? {
                  ...c,
                  lastMessageText: textToSend || 'Photo',
                  lastMessageAt: new Date().toISOString(),
                  lastActivityAt: new Date().toISOString(),
                  unreadCount: 0,
                }
              : c
          )
        )
      );
    } else {
      setChatAlert(sendRes.error || 'Unable to send message');
      setMessages((prev) => prev.filter((m) => m.id !== tempId));
    }

    setTimeout(() => {
      isSendingRef.current = false;
      setIsSending(false);
    }, 300);
  };

  const handleSendImage = (file: File, previewUrl: string, caption: string) => {
    if (!activeConvId) return;
    if (typingTimerRef.current) clearTimeout(typingTimerRef.current);
    socketRef.current?.emit('typing.stop', { conversationId: activeConvId });
    enqueueImageMessage(activeConvId, file, previewUrl, caption);
  };

  const handleDeleteMessage = async (messageId: string) => {
    if (cancelOrRemoveLocalMessage(messageId)) return;

    setMessages((prev) =>
      prev.map((m) =>
        m.id === messageId || m.clientMessageId === messageId
          ? { ...m, content: 'This message was deleted', isDeleted: true, attachmentUrl: undefined, localPreviewUrl: undefined }
          : m
      )
    );
    if (socketRef.current?.connected) {
      socketRef.current.emit('message.delete', { messageId });
    }
    try {
      await apiClient.delete(`/chat/messages/${messageId}`);
    } catch (err) {
      console.error('Failed to delete message', err);
    }
  };

  const handleBlockUser = async (targetUserId: string) => {
    try {
      const res = await apiClient.post('/chat/users/block', { targetUserId });
      if (res.data?.success) {
        setConversations((prev) => prev.map((c) => (c.otherParty.id === targetUserId ? { ...c, isBlocked: true } : c)));
        setChatAlert('User blocked. Messaging is restricted.');
      }
    } catch (err) {
      console.error('Failed to block user', err);
    }
  };

  const handleReportChat = async (reason: string, details?: string) => {
    try {
      const res = await apiClient.post('/chat/reports', { conversationId: activeConvId, reason, details });
      if (res.data?.success) setChatAlert('Report submitted to moderation team. Thank you.');
    } catch (err) {
      console.error('Failed to submit report', err);
    }
  };

  return {
    isSending,
    handleInputChange,
    handleSendMessage,
    handleSendImage,
    handleDeleteMessage,
    handleBlockUser,
    handleReportChat,
  };
}
