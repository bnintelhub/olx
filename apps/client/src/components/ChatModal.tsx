import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Info, LogIn, MessageCircle, X } from 'lucide-react';
import type { Socket } from 'socket.io-client';
import { ChatConversationList, ConversationItem } from '@/features/chat/components/ChatConversationList';
import { ChatMessageThread } from '@/features/chat/components/ChatMessageThread';
import { useChatActions } from '@/features/chat/hooks/useChatActions';
import { useChatImageQueue } from '@/features/chat/hooks/useChatImageQueue';
import { useChatSocketSync } from '@/features/chat/hooks/useChatSocketSync';
import { MessageItem } from '@/features/chat/types/chat.types';
import { mergeLocalPendingMessages, sortMessagesAsc } from '@/features/chat/utils/chatMessageSync';
import { apiClient } from '@/lib/api-client';
import { useAuth } from '../context/useAuth';
import { AdItem } from '../types';

interface ChatModalProps {
  isOpen: boolean;
  onClose: () => void;
  initialAd?: AdItem | null;
}

export const ChatModal: React.FC<ChatModalProps> = ({ isOpen, onClose, initialAd }) => {
  const { user, openAuthModal } = useAuth();
  const [conversations, setConversations] = useState<ConversationItem[]>([]);
  const [activeConvId, setActiveConvId] = useState<string | null>(null);
  const [messages, setMessages] = useState<MessageItem[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [inputText, setInputText] = useState('');
  const [isOtherTyping, setIsOtherTyping] = useState(false);
  const [loading, setLoading] = useState(false);
  const [chatAlert, setChatAlert] = useState<string | null>(null);

  const socketRef = useRef<Socket | null>(null);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const typingTimerRef = useRef<any>(null);
  const otherTypingTimerRef = useRef<any>(null);
  const activeConvIdRef = useRef<string | null>(null);
  activeConvIdRef.current = activeConvId;
  const userIdRef = useRef<string | undefined>(undefined);
  userIdRef.current = user?.id;
  const fetchInboxRef = useRef<((isInitial?: boolean) => Promise<void>) | null>(null);
  const fetchMessagesRef = useRef<((convId: string, force?: boolean) => Promise<void>) | null>(null);

  const scrollToBottom = useCallback((behavior: ScrollBehavior = 'smooth') => {
    messagesEndRef.current?.scrollIntoView({ behavior });
  }, []);

  const {
    getPendingForConv,
    removePendingRecord,
    swapPreviewWhenReady,
    enqueueImageMessage,
    retryImageMessage,
    cancelOrRemoveLocalMessage,
  } = useChatImageQueue({
    userId: user?.id,
    activeConvIdRef,
    socketRef,
    setMessages,
    setConversations,
    setChatAlert,
    scrollToBottom,
  });

  const fetchModalConversations = useCallback(async () => {
    if (!isOpen || !user?.id) return;
    setLoading(true);
    try {
      let targetConvId: string | null = null;
      if (initialAd) {
        const sellerId = (initialAd as any).userId || initialAd.seller?.id;
        if (sellerId && sellerId === user.id) {
          setChatAlert('This is your own listing! Viewing buyer inquiries for this ad.');
        } else {
          setChatAlert(null);
          const startRes = await apiClient.post('/chat/conversations', { adId: initialAd.id });
          if (startRes.data?.success && startRes.data.data?.id) targetConvId = startRes.data.data.id;
        }
      }
      const res = await apiClient.get('/chat/conversations');
      const convList: ConversationItem[] = res.data?.data?.conversations || (Array.isArray(res.data?.data) ? res.data.data : []);
      setConversations(convList);
      if (targetConvId) setActiveConvId(targetConvId);
      else if (convList.length > 0 && !activeConvIdRef.current) setActiveConvId(convList[0].id);
    } catch (err) {
      console.error('Failed to load conversations', err);
    } finally {
      setLoading(false);
    }
  }, [initialAd, isOpen, user?.id]);

  const fetchModalMessages = useCallback(
    async (convId: string) => {
      if (!convId || !user?.id) return;
      try {
        const res = await apiClient.get(`/chat/conversations/${convId}/messages?limit=30`);
        if (res.data?.success && res.data.data?.messages) {
          setMessages(mergeLocalPendingMessages(res.data.data.messages, getPendingForConv(convId)));
          setNextCursor(res.data.data.nextCursor || null);
          socketRef.current?.emit('conversation.join', { conversationId: convId });
          setConversations((prev) => prev.map((c) => (c.id === convId ? { ...c, unreadCount: 0 } : c)));
        }
      } catch (err) {
        console.error('Failed to fetch messages', err);
      }
    },
    [getPendingForConv, user?.id]
  );

  fetchInboxRef.current = fetchModalConversations;
  fetchMessagesRef.current = fetchModalMessages;

  useChatSocketSync({
    enabled: Boolean(isOpen && user?.id),
    userId: user?.id,
    activeConvIdRef,
    userIdRef,
    socketRef,
    setMessages,
    setConversations,
    setIsOtherTyping,
    otherTypingTimerRef,
    fetchInboxRef,
    fetchConversationMessagesRef: fetchMessagesRef,
    removePendingRecord,
    swapPreviewWhenReady,
    scrollToBottom,
    playSounds: false,
  });

  const {
    isSending,
    handleInputChange,
    handleSendMessage,
    handleSendImage,
    handleDeleteMessage,
    handleBlockUser,
    handleReportChat,
  } = useChatActions({
    userId: user?.id,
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
  });

  useEffect(() => {
    void fetchModalConversations();
  }, [fetchModalConversations]);

  useEffect(() => {
    if (!isOpen || !activeConvId || !user?.id) return;
    if (otherTypingTimerRef.current) clearTimeout(otherTypingTimerRef.current);
    setIsOtherTyping(false);
    void fetchModalMessages(activeConvId);
    return () => {
      socketRef.current?.emit('conversation.leave', { conversationId: activeConvId });
    };
  }, [activeConvId, fetchModalMessages, isOpen, user?.id]);

  useEffect(() => {
    scrollToBottom('smooth');
  }, [messages, isOtherTyping, scrollToBottom]);

  const handleLoadOlder = async () => {
    if (!activeConvId || !nextCursor || loadingOlder) return;
    setLoadingOlder(true);
    try {
      const res = await apiClient.get(`/chat/conversations/${activeConvId}/messages?cursor=${nextCursor}&limit=30`);
      if (res.data?.success && res.data.data?.messages) {
        setMessages((prev) => sortMessagesAsc([...res.data.data.messages, ...prev]));
        setNextCursor(res.data.data.nextCursor || null);
      }
    } catch (err) {
      console.error('Failed loading older messages', err);
    } finally {
      setLoadingOlder(false);
    }
  };

  if (!isOpen) return null;
  if (!user) {
    return (
      <div className="fixed inset-0 z-50 overflow-hidden bg-black/70 backdrop-blur-sm flex justify-center items-center p-4 animate-fadeIn">
        <div className="relative w-full max-w-md bg-white rounded-2xl shadow-2xl overflow-hidden p-6 text-center space-y-5 border border-gray-100">
          <button onClick={onClose} className="absolute right-4 top-4 text-gray-400 hover:text-gray-700 p-1 rounded-full hover:bg-gray-100 transition">
            <X className="w-5 h-5" />
          </button>
          <div className="w-16 h-16 rounded-full bg-teal-50 text-teal-800 flex items-center justify-center mx-auto text-3xl shadow-sm">💬</div>
          <div>
            <h3 className="text-lg font-bold text-gray-900">Login to Start Chatting</h3>
            <p className="text-xs text-gray-500 mt-1.5 max-w-xs mx-auto leading-relaxed">
              Connect directly with sellers in real time to negotiate price, ask questions, and arrange local pickup safely.
            </p>
          </div>
          <button onClick={() => { onClose(); openAuthModal(); }} className="w-full bg-[#002f34] hover:bg-[#003d44] text-white py-3 rounded-xl font-bold text-sm shadow transition flex items-center justify-center gap-2 cursor-pointer">
            <LogIn className="w-4 h-4" />
            <span>Login / Verify Phone</span>
          </button>
        </div>
      </div>
    );
  }

  const activeConversation = conversations.find((c) => c.id === activeConvId) || null;
  return (
    <div className="fixed inset-0 z-50 overflow-hidden bg-black/70 backdrop-blur-sm flex justify-center items-center p-2 sm:p-4 md:p-6 animate-fadeIn">
      <div className="relative w-full max-w-5xl bg-white rounded-xl shadow-2xl overflow-hidden flex flex-col h-[88vh] max-h-[750px] border border-gray-200">
        <div className="bg-[#002f34] text-white px-5 py-3.5 flex items-center justify-between border-b border-[#003d44] flex-shrink-0">
          <div className="flex items-center gap-2">
            <div className="w-8 h-8 rounded-full bg-white/10 flex items-center justify-center text-[#ffce32]"><MessageCircle className="w-5 h-5" /></div>
            <div>
              <h2 className="text-sm font-bold tracking-tight">BLX Orbit Chat</h2>
              <p className="text-[11px] text-gray-300">Secure Direct Buyer-Seller Inquiries</p>
            </div>
          </div>
          <button onClick={onClose} className="text-gray-300 hover:text-white p-1 rounded-full hover:bg-white/10 transition cursor-pointer"><X className="w-5 h-5" /></button>
        </div>

        {chatAlert && (
          <div className="bg-amber-50 border-b border-amber-200 px-4 py-2.5 flex items-center justify-between gap-2 text-xs text-amber-900 flex-shrink-0 animate-fadeIn">
            <div className="flex items-center gap-2"><Info className="w-4 h-4 text-amber-600 flex-shrink-0" /><span>{chatAlert}</span></div>
            <button onClick={() => setChatAlert(null)} className="text-amber-700 hover:text-amber-900 font-bold text-xs cursor-pointer">✕</button>
          </div>
        )}

        <div className="flex flex-grow overflow-hidden">
          <ChatConversationList conversations={conversations} activeConvId={activeConvId} loading={loading} onSelectConversation={setActiveConvId} />
          <ChatMessageThread
            conversation={activeConversation}
            currentUserId={user?.id}
            messages={messages}
            inputText={inputText}
            onInputChange={handleInputChange}
            onSendMessage={handleSendMessage}
            onSendImage={handleSendImage}
            onRetryMessage={retryImageMessage}
            onCancelUpload={cancelOrRemoveLocalMessage}
            onDeleteMessage={handleDeleteMessage}
            onBlockUser={handleBlockUser}
            onReportChat={handleReportChat}
            isOtherTyping={isOtherTyping}
            messagesEndRef={messagesEndRef}
            hasMoreOlder={Boolean(nextCursor)}
            loadingOlder={loadingOlder}
            onLoadOlder={handleLoadOlder}
            isSending={isSending}
          />
        </div>
      </div>
    </div>
  );
};
