import { useCallback, useEffect, useRef } from 'react';
import type { Socket } from 'socket.io-client';
import { ConversationItem } from '../components/ChatConversationList';
import { MessageItem } from '../types/chat.types';
import { mapUploadError, uploadChatImageFile } from '../utils/chatImageUpload';
import {
  preloadImageUrl,
  sendMessageWithFallback,
  sortConversationsDesc,
  sortMessagesAsc,
} from '../utils/chatMessageSync';
import {
  applyConfirmedImageMessage,
  findPendingById,
  mapOrFilterMessage,
} from '../utils/chatPendingHelpers';

interface UploadAssetEntry {
  file: File;
  previewUrl: string;
  conversationId: string;
  caption: string;
  abortController?: AbortController;
}

interface UseChatImageQueueParams {
  userId?: string;
  activeConvIdRef: React.MutableRefObject<string | null>;
  socketRef: React.MutableRefObject<Socket | null>;
  setMessages: React.Dispatch<React.SetStateAction<MessageItem[]>>;
  setConversations?: React.Dispatch<React.SetStateAction<ConversationItem[]>>;
  setChatAlert: React.Dispatch<React.SetStateAction<string | null>>;
  scrollToBottom: (behavior?: ScrollBehavior) => void;
}

export function useChatImageQueue({
  userId,
  activeConvIdRef,
  socketRef,
  setMessages,
  setConversations,
  setChatAlert,
  scrollToBottom,
}: UseChatImageQueueParams) {
  const pendingByConvRef = useRef<Record<string, MessageItem[]>>({});
  const assetsRef = useRef<Record<string, UploadAssetEntry>>({});

  const getPendingForConv = useCallback((convId: string): MessageItem[] => {
    return pendingByConvRef.current[convId] || [];
  }, []);

  const syncPendingItem = useCallback(
    (convId: string, clientMessageId: string, updater: (prev: MessageItem) => MessageItem | null) => {
      pendingByConvRef.current[convId] = mapOrFilterMessage(
        pendingByConvRef.current[convId] || [],
        clientMessageId,
        updater
      );
      if (activeConvIdRef.current === convId) {
        setMessages((prev) => mapOrFilterMessage(prev, clientMessageId, updater));
      }
    },
    [activeConvIdRef, setMessages]
  );

  const removePendingRecord = useCallback((clientMessageId?: string) => {
    if (!clientMessageId) return;
    for (const convId of Object.keys(pendingByConvRef.current)) {
      pendingByConvRef.current[convId] = pendingByConvRef.current[convId].filter(
        (m) => m.clientMessageId !== clientMessageId && m.id !== clientMessageId
      );
    }
    delete assetsRef.current[clientMessageId];
  }, []);

  const swapPreviewWhenReady = useCallback(
    (convId: string, messageId: string, serverUrl: string, blobUrl: string) => {
      void preloadImageUrl(serverUrl).then((loaded) => {
        if (!loaded) return;
        if (activeConvIdRef.current === convId) {
          setMessages((prev) =>
            prev.map((m) => (m.id === messageId ? { ...m, attachmentUrl: serverUrl, localPreviewUrl: undefined } : m))
          );
        }
        if (blobUrl.startsWith('blob:')) URL.revokeObjectURL(blobUrl);
      });
    },
    [activeConvIdRef, setMessages]
  );

  const runUploadAndSend = useCallback(
    async (clientMessageId: string, existingServerUrl?: string) => {
      const entry = assetsRef.current[clientMessageId];
      if (!entry) return;

      const { file, previewUrl, conversationId, caption } = entry;
      const controller = new AbortController();
      entry.abortController = controller;

      try {
        const serverUrl =
          existingServerUrl ||
          (await uploadChatImageFile({
            file,
            conversationId,
            signal: controller.signal,
            onProgress: (percent, stage) => {
              syncPendingItem(conversationId, clientMessageId, (m) => ({
                ...m,
                uploadStage: stage,
                uploadProgress: percent,
                uploadError: undefined,
              }));
            },
          }));

        if (controller.signal.aborted || !assetsRef.current[clientMessageId]) return;

        syncPendingItem(conversationId, clientMessageId, (m) => ({
          ...m,
          uploadedServerUrl: serverUrl,
          uploadStage: 'SENDING',
          uploadProgress: 100,
        }));

        const sendRes = await sendMessageWithFallback(socketRef.current, {
          conversationId,
          content: caption,
          attachmentUrl: serverUrl,
          clientMessageId,
        });

        if (!assetsRef.current[clientMessageId]) return;

        if (sendRes.ok && sendRes.data) {
          const confirmed = sendRes.data;
          removePendingRecord(clientMessageId);

          if (activeConvIdRef.current === conversationId) {
            setMessages((prev) => applyConfirmedImageMessage(prev, confirmed, clientMessageId, previewUrl));
          }
          if (confirmed.attachmentUrl && previewUrl) {
            swapPreviewWhenReady(conversationId, confirmed.id, confirmed.attachmentUrl, previewUrl);
          } else if (previewUrl.startsWith('blob:')) {
            URL.revokeObjectURL(previewUrl);
          }
          if (sendRes.safetyNotice) setChatAlert(sendRes.safetyNotice);

          setConversations?.((prev) =>
            sortConversationsDesc(
              prev.map((c) =>
                c.id === conversationId
                  ? {
                      ...c,
                      lastMessageText: caption || 'Photo',
                      lastMessageAt: confirmed.createdAt || new Date().toISOString(),
                      lastActivityAt: confirmed.createdAt || new Date().toISOString(),
                      unreadCount: 0,
                    }
                  : c
              )
            )
          );
          return;
        }

        syncPendingItem(conversationId, clientMessageId, (m) => ({
          ...m,
          uploadStage: 'FAILED',
          uploadError: sendRes.error || 'Failed to send image. Tap Retry.',
          uploadRetryable: sendRes.retryable ?? true,
          uploadedServerUrl: serverUrl,
        }));
      } catch (err: any) {
        const mapped = mapUploadError(err);
        if (mapped.cancelled || !assetsRef.current[clientMessageId]) return;

        syncPendingItem(conversationId, clientMessageId, (m) => ({
          ...m,
          uploadStage: 'FAILED',
          uploadError: mapped.message,
          uploadRetryable: mapped.retryable,
        }));
      }
    },
    [activeConvIdRef, removePendingRecord, setChatAlert, setConversations, setMessages, socketRef, swapPreviewWhenReady, syncPendingItem]
  );

  const enqueueImageMessage = useCallback(
    (conversationId: string, file: File, previewUrl: string, caption: string) => {
      if (!userId || !conversationId) return;
      const clientMessageId = crypto.randomUUID();
      const trimmedCaption = caption.trim();
      const optimistic: MessageItem = {
        id: `temp-${clientMessageId}`,
        conversationId,
        senderId: userId,
        type: 'IMAGE',
        content: trimmedCaption,
        attachmentUrl: previewUrl,
        localPreviewUrl: previewUrl,
        clientMessageId,
        status: 'SENT',
        createdAt: new Date().toISOString(),
        isDeleted: false,
        uploadStage: 'UPLOADING',
        uploadProgress: 0,
      };

      assetsRef.current[clientMessageId] = { file, previewUrl, conversationId, caption: trimmedCaption };
      pendingByConvRef.current[conversationId] = [...(pendingByConvRef.current[conversationId] || []), optimistic];

      if (activeConvIdRef.current === conversationId) {
        setMessages((prev) => sortMessagesAsc([...prev, optimistic]));
        setTimeout(() => scrollToBottom('smooth'), 50);
      }
      void runUploadAndSend(clientMessageId);
    },
    [activeConvIdRef, runUploadAndSend, scrollToBottom, setMessages, userId]
  );

  const retryImageMessage = useCallback(
    (messageIdOrClientId: string) => {
      const target = findPendingById(pendingByConvRef.current, messageIdOrClientId);
      if (!target?.clientMessageId || target.uploadStage !== 'FAILED') return;

      const cId = target.clientMessageId;
      const serverUrl = target.uploadedServerUrl;
      syncPendingItem(target.conversationId, cId, (m) => ({
        ...m,
        uploadStage: serverUrl ? 'SENDING' : 'UPLOADING',
        uploadProgress: serverUrl ? 100 : 0,
        uploadError: undefined,
      }));
      void runUploadAndSend(cId, serverUrl);
    },
    [runUploadAndSend, syncPendingItem]
  );

  const cancelOrRemoveLocalMessage = useCallback(
    (messageIdOrClientId: string): boolean => {
      const target = findPendingById(pendingByConvRef.current, messageIdOrClientId);
      if (!target) return false;

      const targetClientId = target.clientMessageId || target.id;
      const entry = assetsRef.current[targetClientId];
      entry?.abortController?.abort();
      if (entry?.previewUrl?.startsWith('blob:')) URL.revokeObjectURL(entry.previewUrl);

      syncPendingItem(target.conversationId, targetClientId, () => null);
      removePendingRecord(targetClientId);
      return true;
    },
    [removePendingRecord, syncPendingItem]
  );

  useEffect(() => {
    const assetsMap = assetsRef.current;
    const pendingMap = pendingByConvRef.current;
    return () => {
      for (const entry of Object.values(assetsMap)) {
        entry.abortController?.abort();
        if (entry.previewUrl?.startsWith('blob:')) URL.revokeObjectURL(entry.previewUrl);
      }
      for (const key of Object.keys(assetsMap)) delete assetsMap[key];
      for (const key of Object.keys(pendingMap)) delete pendingMap[key];
    };
  }, [userId]);

  return {
    getPendingForConv,
    removePendingRecord,
    swapPreviewWhenReady,
    enqueueImageMessage,
    retryImageMessage,
    cancelOrRemoveLocalMessage,
  };
}
