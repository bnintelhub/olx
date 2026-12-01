import { useCallback, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import type { Socket } from 'socket.io-client';
import { apiClient } from '@/lib/api-client';
import { ConversationItem } from '../components/ChatConversationList';
import { useChatUnreadStore } from '../stores/useChatUnreadStore';
import { MessageItem } from '../types/chat.types';
import { mergeLocalPendingMessages, sortConversationsDesc, sortMessagesAsc } from '../utils/chatMessageSync';

interface UseChatInboxParams {
  hasSession: boolean;
  isDesktop: boolean;
  targetAdId: string | null;
  targetConvIdParam: string | null;
  activeConvId: string | null;
  activeConvIdRef: React.MutableRefObject<string | null>;
  socketRef: React.MutableRefObject<Socket | null>;
  setActiveConvId: React.Dispatch<React.SetStateAction<string | null>>;
  setActiveConvDetails: React.Dispatch<React.SetStateAction<ConversationItem | null>>;
  setConversations: React.Dispatch<React.SetStateAction<ConversationItem[]>>;
  setMessages: React.Dispatch<React.SetStateAction<MessageItem[]>>;
  setChatAlert: React.Dispatch<React.SetStateAction<string | null>>;
  setMobileShowThread: React.Dispatch<React.SetStateAction<boolean>>;
  setLoading: React.Dispatch<React.SetStateAction<boolean>>;
  getPendingForConv: (convId: string) => MessageItem[];
  scrollToBottom: (behavior?: ScrollBehavior) => void;
}

export function useChatInbox({
  hasSession,
  isDesktop,
  targetAdId,
  targetConvIdParam,
  activeConvId,
  activeConvIdRef,
  socketRef,
  setActiveConvId,
  setActiveConvDetails,
  setConversations,
  setMessages,
  setChatAlert,
  setMobileShowThread,
  setLoading,
  getPendingForConv,
  scrollToBottom,
}: UseChatInboxParams) {
  const navigate = useNavigate();
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);

  const readConversationsRef = useRef<Set<string>>(new Set());
  const lastFetchedConvIdRef = useRef<string | null>(null);
  const inFlightInboxRef = useRef<Promise<void> | null>(null);
  const startedAdIdsRef = useRef<Set<string>>(new Set());
  const targetConvIdParamRef = useRef<string | null>(targetConvIdParam);
  targetConvIdParamRef.current = targetConvIdParam;
  const isDesktopRef = useRef(isDesktop);
  isDesktopRef.current = isDesktop;

  const markConversationAsRead = useCallback(
    (convId: string) => {
      if (!convId) return;

      if (socketRef.current?.connected) {
        socketRef.current.emit('message.read', { conversationId: convId });
      }
      void apiClient.patch(`/chat/conversations/${convId}/read`).catch(() => {});

      setConversations((prev) => {
        const target = prev.find((c) => c.id === convId);
        const unread = target?.unreadCount || 0;
        if (unread > 0) useChatUnreadStore.getState().decrementUnread(unread);
        if (unread === 0 && readConversationsRef.current.has(convId)) return prev;
        readConversationsRef.current.add(convId);
        return prev.map((c) => (c.id === convId ? { ...c, unreadCount: 0 } : c));
      });
    },
    [setConversations, socketRef]
  );

  const fetchInbox = useCallback(
    async (isInitial = false) => {
      if (!hasSession) return;
      if (inFlightInboxRef.current) {
        await inFlightInboxRef.current;
        if (!targetAdId) return;
      }

      const run = (async () => {
        if (isInitial) setLoading(true);
        try {
          let targetConvId: string | null = null;
          let targetConvItem: ConversationItem | null = null;

          if (targetAdId && !startedAdIdsRef.current.has(targetAdId)) {
            try {
              const startRes = await apiClient.post('/chat/conversations', { adId: targetAdId });
              if (startRes.data?.success && startRes.data.data?.id) {
                startedAdIdsRef.current.add(targetAdId);
                const startedConvId = String(startRes.data.data.id);
                targetConvId = startedConvId;
                targetConvItem = startRes.data.data;
                setActiveConvDetails(startRes.data.data);
                setActiveConvId(startedConvId);
                setMobileShowThread(true);
                navigate(`/chat?conversationId=${encodeURIComponent(startedConvId)}`, { replace: true });
              }
            } catch (err: any) {
              const errMsg = err.response?.data?.message;
              if (errMsg) setChatAlert(errMsg);
            }
          }

          const res = await apiClient.get('/chat/conversations');
          let convList: ConversationItem[] =
            res.data?.data?.conversations || (Array.isArray(res.data?.data) ? res.data.data : []);
          if (targetConvItem && !convList.some((c) => c.id === targetConvItem!.id)) {
            convList = [targetConvItem, ...convList];
          }
          convList = sortConversationsDesc(convList);

          const paramConvId = targetConvIdParamRef.current;
          const selectedId =
            targetConvId ||
            paramConvId ||
            (!activeConvIdRef.current && convList.length > 0 && isDesktopRef.current ? convList[0].id : null);

          const effectiveActiveId = selectedId || activeConvIdRef.current;

          const otherUnreadTotal = convList
            .filter((c) => c.id !== effectiveActiveId)
            .reduce((sum, c) => sum + (Number(c.unreadCount) || 0), 0);
          useChatUnreadStore.getState().setUnreadCount(otherUnreadTotal);

          if (effectiveActiveId) {
            const activeItem = convList.find((c) => c.id === effectiveActiveId);
            if (activeItem && activeItem.unreadCount > 0) {
              if (socketRef.current?.connected) {
                socketRef.current.emit('message.read', { conversationId: effectiveActiveId });
              }
              void apiClient.patch(`/chat/conversations/${effectiveActiveId}/read`).catch(() => {});
            }
            convList = convList.map((c) => (c.id === effectiveActiveId ? { ...c, unreadCount: 0 } : c));
          }
          setConversations(convList);

          if (selectedId) {
            if (selectedId !== activeConvIdRef.current) setActiveConvId(selectedId);
            if (targetConvId || paramConvId) setMobileShowThread(true);
            markConversationAsRead(selectedId);
          }
        } catch (err) {
          console.error('Failed to load conversations', err);
        } finally {
          if (isInitial) setLoading(false);
        }
      })();

      inFlightInboxRef.current = run;
      try {
        await run;
      } finally {
        if (inFlightInboxRef.current === run) {
          inFlightInboxRef.current = null;
        }
      }
    },
    [
      activeConvIdRef,
      hasSession,
      markConversationAsRead,
      navigate,
      setActiveConvDetails,
      setActiveConvId,
      setChatAlert,
      setConversations,
      setLoading,
      setMobileShowThread,
      socketRef,
      targetAdId,
    ]
  );

  const fetchConversationMessages = useCallback(
    async (convId: string, force = false) => {
      if (!convId || !hasSession) return;
      const isSwitching = lastFetchedConvIdRef.current !== convId;
      if (!force && !isSwitching) return;

      lastFetchedConvIdRef.current = convId;
      if (isSwitching) {
        setMessages(mergeLocalPendingMessages([], getPendingForConv(convId)));
        setNextCursor(null);
      }

      try {
        const res = await apiClient.get(`/chat/conversations/${convId}/messages?limit=30`);
        // Guard against stale async responses if user already switched conversations
        if (activeConvIdRef.current && activeConvIdRef.current !== convId) return;

        if (res.data?.success && res.data.data?.messages) {
          const merged = mergeLocalPendingMessages(res.data.data.messages, getPendingForConv(convId));
          setMessages(merged);
          setNextCursor(res.data.data.nextCursor || null);

          if (res.data.data.conversation) {
            const fetchedConv = res.data.data.conversation;
            setActiveConvDetails(fetchedConv);
            setConversations((prev) =>
              prev.some((c) => c.id === convId) ? prev : sortConversationsDesc([fetchedConv, ...prev])
            );
          }
          setTimeout(() => scrollToBottom('auto'), 30);
          markConversationAsRead(convId);
        }
      } catch (err: any) {
        console.error('Failed to fetch messages', err);
        const errMsg = err.response?.data?.message;
        if (errMsg && errMsg.includes('Access denied')) {
          setChatAlert('Access denied to this conversation. You are not a participant in this chat.');
        }
      }
    },
    [
      activeConvIdRef,
      getPendingForConv,
      hasSession,
      markConversationAsRead,
      scrollToBottom,
      setActiveConvDetails,
      setChatAlert,
      setConversations,
      setMessages,
    ]
  );

  const handleLoadOlder = useCallback(async () => {
    if (!activeConvId || !nextCursor || loadingOlder) return;
    setLoadingOlder(true);
    try {
      const res = await apiClient.get(`/chat/conversations/${activeConvId}/messages?cursor=${nextCursor}&limit=30`);
      if (res.data?.success && res.data.data?.messages) {
        setMessages((prev) => {
          const existingIds = new Set(prev.map((m) => m.id));
          const newOlder = res.data.data.messages.filter((m: MessageItem) => !existingIds.has(m.id));
          return sortMessagesAsc([...newOlder, ...prev]);
        });
        setNextCursor(res.data.data.nextCursor || null);
      }
    } catch (err) {
      console.error('Failed loading older messages', err);
    } finally {
      setLoadingOlder(false);
    }
  }, [activeConvId, loadingOlder, nextCursor, setMessages]);

  return {
    nextCursor,
    loadingOlder,
    markConversationAsRead,
    fetchInbox,
    fetchConversationMessages,
    handleLoadOlder,
  };
}
