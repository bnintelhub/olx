import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import type { Socket } from 'socket.io-client';
import { AlertCircle, ArrowLeft, ChevronLeft, ShieldCheck } from 'lucide-react';
import { useAuth } from '@/context/useAuth';
import { getInMemoryAccessToken } from '@/lib/api-client';
import { ChatAuthRequired } from '../components/ChatAuthRequired';
import { ChatConversationList, ConversationItem } from '../components/ChatConversationList';
import { ChatErrorBoundary } from '../components/ChatErrorBoundary';
import { ChatMessageThread } from '../components/ChatMessageThread';
import { useChatActions } from '../hooks/useChatActions';
import { useChatImageQueue } from '../hooks/useChatImageQueue';
import { useChatInbox } from '../hooks/useChatInbox';
import { useChatSocketSync } from '../hooks/useChatSocketSync';
import { useChatUnreadStore } from '../stores/useChatUnreadStore';
import { MessageItem } from '../types/chat.types';

export const ChatPage: React.FC = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const { conversationId: routeConvId } = useParams();
  const targetConvIdParam = searchParams.get('conversationId') || routeConvId || null;
  const targetAdId = searchParams.get('adId');

  const { user, token, openAuthModal, isLoading: isAuthLoading } = useAuth();
  const hasSession = Boolean(user?.id || token || getInMemoryAccessToken());

  const [isDesktop, setIsDesktop] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 768 : true
  );
  const [conversations, setConversations] = useState<ConversationItem[]>([]);
  const [activeConvId, setActiveConvId] = useState<string | null>(() => targetConvIdParam);
  const [messages, setMessages] = useState<MessageItem[]>([]);
  const [inputText, setInputText] = useState('');
  const [isOtherTyping, setIsOtherTyping] = useState(false);
  const [loading, setLoading] = useState(true);
  const [chatAlert, setChatAlert] = useState<string | null>(null);
  const [mobileShowThread, setMobileShowThread] = useState(() => Boolean(targetConvIdParam || targetAdId));
  const [activeConvDetails, setActiveConvDetails] = useState<ConversationItem | null>(null);

  const socketRef = useRef<Socket | null>(null);
  const activeConvIdRef = useRef<string | null>(null);
  activeConvIdRef.current = activeConvId;
  const userIdRef = useRef<string | undefined>(undefined);
  userIdRef.current = user?.id;

  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const messagesContainerRef = useRef<HTMLDivElement | null>(null);
  const typingTimerRef = useRef<any>(null);
  const otherTypingTimerRef = useRef<any>(null);
  const fetchInboxRef = useRef<((isInitial?: boolean) => Promise<void>) | null>(null);
  const fetchConversationMessagesRef = useRef<((id: string, force?: boolean) => Promise<void>) | null>(null);

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia('(min-width: 768px)');
    const onChange = (e: MediaQueryListEvent) => setIsDesktop(e.matches);
    setIsDesktop(mq.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  const scrollToBottom = useCallback((behavior: ScrollBehavior = 'smooth') => {
    messagesContainerRef.current?.scrollTo({ top: messagesContainerRef.current.scrollHeight, behavior });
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

  const {
    nextCursor,
    loadingOlder,
    markConversationAsRead,
    fetchInbox,
    fetchConversationMessages,
    handleLoadOlder,
  } = useChatInbox({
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
  });

  fetchInboxRef.current = fetchInbox;
  fetchConversationMessagesRef.current = fetchConversationMessages;

  useChatSocketSync({
    enabled: Boolean(user?.id),
    userId: user?.id,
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
    playSounds: true,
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

  const isThreadVisible = Boolean(activeConvId && (isDesktop || mobileShowThread));

  // Immediately honor URL target conversationId (e.g. Sonner toast or push notification click)
  useEffect(() => {
    if (!targetConvIdParam) return;
    if (targetConvIdParam !== activeConvIdRef.current) {
      setChatAlert(null);
      setActiveConvId(targetConvIdParam);
    } else {
      void fetchConversationMessagesRef.current?.(targetConvIdParam, true);
    }
    setMobileShowThread(true);
    markConversationAsRead(targetConvIdParam);
  }, [targetConvIdParam, location.key, markConversationAsRead]);

  // Sync URL only when opened at bare /chat without an explicit URL target
  useEffect(() => {
    if (!activeConvId || targetConvIdParam || targetAdId || (!isDesktop && !mobileShowThread)) return;
    navigate(`/chat?conversationId=${encodeURIComponent(activeConvId)}`, { replace: true });
  }, [activeConvId, targetConvIdParam, targetAdId, isDesktop, mobileShowThread, navigate]);

  useEffect(() => {
    useChatUnreadStore.getState().setActiveConversationId(isThreadVisible ? activeConvId : null);
    if (!activeConvId) return;

    if (socketRef.current?.connected) {
      socketRef.current.emit('conversation.join', { conversationId: activeConvId });
    }

    return () => {
      useChatUnreadStore.getState().setActiveConversationId(null);
      socketRef.current?.emit('conversation.leave', { conversationId: activeConvId });
      if (otherTypingTimerRef.current) clearTimeout(otherTypingTimerRef.current);
      setIsOtherTyping(false);
    };
  }, [activeConvId, isThreadVisible]);

  useEffect(() => {
    return () => {
      useChatUnreadStore.getState().setActiveConversationId(null);
      void useChatUnreadStore.getState().fetchUnreadCount();
    };
  }, []);

  useEffect(() => {
    if (hasSession) void fetchInbox(true);
  }, [hasSession, targetAdId, fetchInbox]);

  useEffect(() => {
    setIsOtherTyping(false);
    if (otherTypingTimerRef.current) clearTimeout(otherTypingTimerRef.current);
    if (activeConvId) void fetchConversationMessages(activeConvId);
  }, [activeConvId, fetchConversationMessages]);

  if (isAuthLoading && !hasSession) {
    return (
      <div className="w-full h-full min-h-[240px] flex items-center justify-center bg-white">
        <div className="flex flex-col items-center gap-3">
          <div className="w-8 h-8 border-3 border-[#002f34] border-t-transparent rounded-full animate-spin" />
          <span className="text-xs font-semibold text-gray-500">Loading chat...</span>
        </div>
      </div>
    );
  }

  if (!user && !isAuthLoading && !hasSession) return <ChatAuthRequired onLogin={openAuthModal} />;
  const activeConversation = conversations.find((c) => c.id === activeConvId) || activeConvDetails;

  return (
    <div className="w-full h-full min-h-0 flex flex-col bg-white overflow-hidden select-none">
      <div className={`w-full bg-[#002f34] text-white px-4 sm:px-6 py-3 items-center justify-between border-b border-[#003d44] shadow-sm flex-shrink-0 z-20 ${mobileShowThread ? 'hidden md:flex' : 'flex'}`}>
        <div className="flex items-center gap-3">
          <button onClick={() => navigate('/')} className="p-1.5 hover:bg-white/10 rounded-lg text-gray-300 hover:text-white transition cursor-pointer" title="Back to Home">
            <ArrowLeft className="w-5 h-5" />
          </button>
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-base font-bold tracking-tight">BLX Orbit Messages</h1>
              <span className="inline-flex items-center gap-1 text-[11px] font-semibold bg-white/10 px-2 py-0.5 rounded-full text-teal-300">
                <ShieldCheck className="w-3 h-3 text-emerald-400" />
                Verified & Protected
              </span>
            </div>
            <p className="text-[11px] text-gray-300 hidden sm:block">Direct, real-time negotiation between verified buyers and sellers</p>
          </div>
        </div>
        <div className="flex items-center gap-3 text-xs">
          <span className="text-gray-300 hidden md:inline">
            Logged in as <strong className="text-white">{user?.profile?.name || user?.email || user?.phoneNumber || 'User'}</strong>
          </span>
        </div>
      </div>

      {chatAlert && (
        <div className="w-full bg-amber-50 border-b border-amber-200 px-4 py-2.5 flex items-center justify-between gap-2 text-xs text-amber-900 flex-shrink-0">
          <div className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 text-amber-600 flex-shrink-0" />
            <span>{chatAlert}</span>
          </div>
          <button onClick={() => setChatAlert(null)} className="text-amber-700 hover:text-amber-900 font-bold text-xs cursor-pointer">✕</button>
        </div>
      )}

      <div className="w-full flex-1 flex min-h-0 min-w-0 overflow-hidden bg-white">
        <div className={`w-full md:w-88 lg:w-96 flex-shrink-0 border-r border-gray-200 flex flex-col min-h-0 h-full ${mobileShowThread ? 'hidden md:flex' : 'flex'}`}>
          <ChatConversationList
            conversations={conversations}
            activeConvId={activeConvId}
            loading={loading}
            onSelectConversation={(id) => {
              setMobileShowThread(true);
              if (id !== activeConvId) {
                setChatAlert(null);
                setActiveConvId(id);
                navigate(`/chat?conversationId=${encodeURIComponent(id)}`, { replace: true });
              } else {
                void fetchConversationMessages(id, true);
              }
              markConversationAsRead(id);
            }}
          />
        </div>

        <div className={`flex-1 flex flex-col min-w-0 min-h-0 h-full ${!mobileShowThread ? 'hidden md:flex' : 'flex'}`}>
          {mobileShowThread && (
            <div className="md:hidden bg-gray-50 border-b border-gray-200 px-3 py-2 flex items-center flex-shrink-0">
              <button
                onClick={() => {
                  setMobileShowThread(false);
                  setActiveConvId(null);
                  navigate('/chat', { replace: true });
                }}
                className="flex items-center gap-1.5 text-xs font-bold text-[#002f34] p-1.5 rounded-lg hover:bg-gray-200 transition cursor-pointer"
              >
                <ChevronLeft className="w-4 h-4" />
                <span>All Conversations</span>
              </button>
            </div>
          )}

          <ChatErrorBoundary>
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
              messagesContainerRef={messagesContainerRef}
              hasMoreOlder={Boolean(nextCursor)}
              loadingOlder={loadingOlder}
              onLoadOlder={handleLoadOlder}
              isSending={isSending}
            />
          </ChatErrorBoundary>
        </div>
      </div>
    </div>
  );
};
