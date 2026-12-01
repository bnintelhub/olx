import React, { useEffect, useState } from 'react';
import { Ban, Image as ImageIcon, MessageCircle, MoreVertical, Shield, ShieldAlert, Sparkles } from 'lucide-react';
import { formatMediaUrl } from '@/lib/utils';
import { ConversationItem } from './ChatConversationList';
import { ChatInputBar } from './ChatInputBar';
import { ChatMessageRow } from './ChatMessageRow';
import { ChatReportModal } from './ChatReportModal';
import { ChatImageLightbox } from './ChatImageLightbox';
import { useThreadAutoScroll } from '../hooks/useThreadAutoScroll';
import type { MessageItem } from '../types/chat.types';

export type { MessageItem };

interface ChatMessageThreadProps {
  conversation: ConversationItem | null;
  currentUserId?: string;
  messages: MessageItem[];
  inputText: string;
  onInputChange: (val: string) => void;
  onSendMessage: (text?: string, attachmentUrl?: string, localPreviewUrl?: string) => void;
  onSendImage?: (file: File, previewUrl: string, caption: string) => void;
  onRetryMessage?: (messageId: string) => void;
  onCancelUpload?: (messageId: string) => void;
  onDeleteMessage?: (messageId: string) => void;
  onBlockUser?: (userId: string) => void;
  onReportChat?: (reason: string, details?: string) => void;
  isOtherTyping: boolean;
  messagesEndRef: React.RefObject<any>;
  messagesContainerRef?: React.RefObject<any>;
  hasMoreOlder?: boolean;
  loadingOlder?: boolean;
  onLoadOlder?: () => void;
  isSending?: boolean;
}

export const ChatMessageThread: React.FC<ChatMessageThreadProps> = React.memo(({
  conversation,
  currentUserId,
  messages,
  inputText,
  onInputChange,
  onSendMessage,
  onSendImage,
  onRetryMessage,
  onCancelUpload,
  onDeleteMessage,
  onBlockUser,
  onReportChat,
  isOtherTyping,
  messagesEndRef,
  messagesContainerRef,
  hasMoreOlder,
  loadingOlder,
  onLoadOlder,
  isSending,
}) => {
  const [showMenu, setShowMenu] = useState(false);
  const [showReportModal, setShowReportModal] = useState(false);
  const [clickedPrompts, setClickedPrompts] = useState<string[]>([]);
  const [headerImgError, setHeaderImgError] = useState(false);
  const [previewImageUrl, setPreviewImageUrl] = useState<string | null>(null);

  useEffect(() => {
    setHeaderImgError(false);
    setShowMenu(false);
    setPreviewImageUrl(null);
  }, [conversation?.id]);

  const { containerRef, handleScroll, handleMediaLoaded } = useThreadAutoScroll({
    conversationId: conversation?.id,
    messages,
    externalContainerRef: messagesContainerRef,
  });

  if (!conversation) {
    return (
      <div className="flex-grow flex flex-col items-center justify-center p-8 text-center text-gray-400">
        <MessageCircle className="w-12 h-12 text-gray-300 mb-3" />
        <h3 className="text-base font-bold text-gray-700">Select a Conversation</h3>
        <p className="text-xs text-gray-500 max-w-xs mt-1">
          Choose a conversation from the left to start chatting with verified buyers and sellers.
        </p>
      </div>
    );
  }

  const isBuyer = conversation.otherParty?.role === 'Seller';
  const quickPrompts = isBuyer
    ? ['Hi, is this still available?', 'What is your final price?', 'Can I inspect it today?', 'Where in the city can we meet?']
    : ['Yes, it is available.', 'Price is firm.', 'Yes, you can inspect it today.', 'When would you like to pick it up?'];

  const availablePrompts = quickPrompts.filter(
    (prompt) =>
      !clickedPrompts.includes(prompt) &&
      !messages.some((m) => m.content?.toLowerCase().trim() === prompt.toLowerCase().trim())
  );

  const handleQuickPromptClick = (prompt: string) => {
    if (isSending || conversation.isBlocked) return;
    setClickedPrompts((prev) => [...prev, prompt]);
    onSendMessage(prompt);
  };

  const rawThumb =
    conversation.ad?.imageUrl ||
    (conversation.ad?.images?.[0] as any)?.url ||
    conversation.ad?.images?.[0]?.displayUrl ||
    conversation.ad?.images?.[0]?.thumbnailUrl;

  const adThumb = rawThumb ? formatMediaUrl(rawThumb) : null;

  return (
    <div className="flex-1 h-full flex flex-col bg-white min-w-0 min-h-0 relative overflow-hidden">
      {/* Active Chat Header */}
      <div className="p-3 border-b border-gray-200 bg-white flex items-center justify-between gap-3 shadow-xs flex-shrink-0">
        <div className="flex items-center gap-3 truncate">
          <div className="relative flex-shrink-0 w-11 h-11 rounded bg-gray-100 border border-gray-200 overflow-hidden flex items-center justify-center">
            {adThumb && !headerImgError ? (
              <img
                src={adThumb}
                alt=""
                className="w-full h-full object-cover"
                onError={() => setHeaderImgError(true)}
              />
            ) : (
              <ImageIcon className="w-5 h-5 text-gray-400" />
            )}
            {conversation.otherParty?.isOnline && (
              <span className="absolute -bottom-0.5 -right-0.5 w-2.5 h-2.5 bg-emerald-500 border-2 border-white rounded-full z-10" />
            )}
          </div>
          <div className="truncate">
            <div className="flex items-center gap-1.5 truncate">
              <h4 className="text-sm font-bold text-gray-900 truncate">{conversation.otherParty?.name || 'User'}</h4>
              <span className="text-[10px] text-gray-400">({conversation.otherParty?.role || 'User'})</span>
              {conversation.otherParty?.isOnline && (
                <span className="text-[10px] text-emerald-600 font-semibold">• Online</span>
              )}
            </div>
            <div className="flex items-center gap-2 text-xs text-gray-500 mt-0.5 truncate">
              <span className="font-semibold text-[#002f34] truncate">{conversation.ad?.title || 'Classified Ad'}</span>
              <span>•</span>
              <span className="font-bold text-emerald-800">
                ₹{Number(conversation.ad?.price || 0).toLocaleString('en-IN')}
              </span>
            </div>
          </div>
        </div>

        <div className="relative flex items-center gap-1">
          <button
            type="button"
            onClick={() => setShowMenu(!showMenu)}
            className="p-1.5 rounded-full hover:bg-gray-100 text-gray-500 cursor-pointer transition"
          >
            <MoreVertical className="w-4 h-4" />
          </button>

          {showMenu && (
            <div className="absolute right-0 top-8 bg-white border border-gray-200 shadow-lg rounded-xl py-1.5 w-44 z-30 text-xs">
              <button
                type="button"
                onClick={() => {
                  setShowMenu(false);
                  setShowReportModal(true);
                }}
                className="w-full text-left px-3.5 py-2 hover:bg-gray-50 flex items-center gap-2 text-gray-700 font-medium cursor-pointer"
              >
                <Shield className="w-3.5 h-3.5 text-amber-600" />
                <span>Report Chat</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowMenu(false);
                  if (confirm(`Block ${conversation.otherParty?.name || 'this user'}? You will no longer receive messages from this user.`)) {
                    if (conversation.otherParty?.id) onBlockUser?.(conversation.otherParty.id);
                  }
                }}
                className="w-full text-left px-3.5 py-2 hover:bg-gray-50 flex items-center gap-2 text-rose-600 font-medium cursor-pointer"
              >
                <Ban className="w-3.5 h-3.5" />
                <span>Block User</span>
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Safety Notice Header */}
      <div className="bg-amber-50/70 border-b border-amber-200/60 px-4 py-2 flex items-center gap-2 text-[11px] text-amber-900 flex-shrink-0">
        <ShieldAlert className="w-3.5 h-3.5 text-amber-600 flex-shrink-0" />
        <span>Safety Notice: Never send advance money via QR codes or UPI. Inspect item physically before payment.</span>
      </div>

      {/* Message Thread Scroll View */}
      <div
        ref={containerRef}
        onScroll={handleScroll}
        className="flex-1 min-h-0 overflow-y-auto p-4 space-y-3 bg-[#f8f9fa] no-scrollbar overscroll-contain"
      >
        {hasMoreOlder && (
          <div className="text-center py-1">
            <button
              type="button"
              onClick={onLoadOlder}
              disabled={loadingOlder}
              className="text-xs font-semibold text-[#002f34] bg-white border border-gray-200 px-3 py-1 rounded-full hover:bg-gray-50 transition shadow-2xs cursor-pointer"
            >
              {loadingOlder ? 'Loading...' : 'Load older messages'}
            </button>
          </div>
        )}

        {messages.length === 0 ? (
          <div className="h-full flex flex-col items-center justify-center text-center px-6 py-10 text-gray-400">
            <MessageCircle className="w-8 h-8 text-gray-300 mb-2" />
            <p className="text-xs font-semibold text-gray-600">No messages yet</p>
            <p className="text-[11px] text-gray-400 mt-1 max-w-xs">
              Type your message below or tap a quick question to start chatting with {conversation.otherParty?.name || 'the seller'}.
            </p>
          </div>
        ) : (
          messages.map((msg) => (
            <ChatMessageRow
              key={msg.clientMessageId || msg.id}
              msg={msg}
              isMine={msg.senderId === currentUserId}
              otherPartyName={conversation.otherParty?.name || 'User'}
              otherPartyRole={conversation.otherParty?.role || 'User'}
              onDeleteMessage={onDeleteMessage}
              onRetryMessage={onRetryMessage}
              onCancelUpload={onCancelUpload}
              onImageLoaded={handleMediaLoaded}
              onImageClick={setPreviewImageUrl}
            />
          ))
        )}

        {isOtherTyping && (
          <div className="flex items-center gap-1.5 text-xs text-gray-400 italic py-1">
            <span className="w-2 h-2 rounded-full bg-gray-400 animate-ping" />
            <span>{conversation.otherParty?.name || 'User'} is typing...</span>
          </div>
        )}

        <div ref={messagesEndRef} />
      </div>

      {/* Quick Prompts Strip */}
      {availablePrompts.length > 0 && (
        <div className="bg-white border-t border-gray-100 px-3 py-2 flex items-center gap-1.5 overflow-x-auto no-scrollbar flex-shrink-0">
          <Sparkles className="w-3.5 h-3.5 text-amber-500 flex-shrink-0 mr-1" />
          {availablePrompts.map((prompt) => (
            <button
              key={prompt}
              type="button"
              disabled={isSending || conversation.isBlocked}
              onClick={() => handleQuickPromptClick(prompt)}
              className="text-[11px] whitespace-nowrap bg-gray-100 hover:bg-gray-200 text-[#002f34] font-medium px-2.5 py-1 rounded-full border border-gray-200 transition cursor-pointer disabled:opacity-40"
            >
              {prompt}
            </button>
          ))}
        </div>
      )}

      <ChatInputBar
        inputText={inputText}
        isBlocked={conversation.isBlocked}
        isSending={isSending}
        onInputChange={onInputChange}
        onSendText={(text) => onSendMessage(text)}
        onSendImage={onSendImage}
      />

      {showReportModal && (
        <ChatReportModal
          onClose={() => setShowReportModal(false)}
          onSubmit={(reason, details) => {
            onReportChat?.(reason, details);
            setShowReportModal(false);
          }}
        />
      )}

      {previewImageUrl && (
        <ChatImageLightbox
          imageUrl={previewImageUrl}
          onClose={() => setPreviewImageUrl(null)}
        />
      )}
    </div>
  );
});
