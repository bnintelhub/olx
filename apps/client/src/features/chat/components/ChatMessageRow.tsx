import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  Check,
  CheckCheck,
  Clock,
  Image as ImageIcon,
  Loader2,
  RotateCcw,
  Trash2,
  X,
} from 'lucide-react';
import { MessageItem } from '../types/chat.types';
import { formatAttachmentUrl } from '../utils/chatMedia';

interface ChatMessageRowProps {
  msg: MessageItem;
  isMine: boolean;
  otherPartyName: string;
  otherPartyRole: string;
  onDeleteMessage?: (id: string) => void;
  onRetryMessage?: (id: string) => void;
  onCancelUpload?: (id: string) => void;
  onImageLoaded?: () => void;
  onImageClick?: (imageUrl: string) => void;
}

const RING_RADIUS = 18;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

export const ChatMessageRow: React.FC<ChatMessageRowProps> = React.memo(({
  msg,
  isMine,
  otherPartyName,
  otherPartyRole,
  onDeleteMessage,
  onRetryMessage,
  onCancelUpload,
  onImageLoaded,
  onImageClick,
}) => {
  const attachmentSrc = formatAttachmentUrl(msg.localPreviewUrl || msg.attachmentUrl);
  const [imgLoadFailed, setImgLoadFailed] = useState(false);

  useEffect(() => {
    setImgLoadFailed(false);
  }, [attachmentSrc]);

  const formattedTime = useMemo(() => {
    try {
      return new Date(msg.createdAt).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });
    } catch {
      return '';
    }
  }, [msg.createdAt]);

  const isUploading = msg.uploadStage === 'UPLOADING' || msg.uploadStage === 'PROCESSING' || msg.uploadStage === 'SENDING';
  const isFailed = msg.uploadStage === 'FAILED';
  const actionId = msg.clientMessageId || msg.id;
  const pct = Math.max(0, Math.min(100, msg.uploadProgress ?? 0));
  const strokeDashoffset = RING_CIRCUMFERENCE - (pct / 100) * RING_CIRCUMFERENCE;

  const statusLabel =
    msg.uploadStage === 'SENDING'
      ? 'Sending...'
      : msg.uploadStage === 'PROCESSING'
      ? 'Processing...'
      : `Uploading ${pct}%`;

  return (
    <div className={`flex flex-col group ${isMine ? 'items-end' : 'items-start'}`}>
      <div
        className={`max-w-[78%] sm:max-w-md rounded-2xl px-3.5 py-2 text-xs shadow-xs relative ${
          isMine
            ? isFailed
              ? 'bg-[#002f34]/95 text-white rounded-br-xs ring-1 ring-rose-400/70'
              : 'bg-[#002f34] text-white rounded-br-xs'
            : 'bg-white text-gray-900 border border-gray-200 rounded-bl-xs'
        }`}
      >
        {!isMine && (
          <span className="text-[10px] font-bold text-[#002f34] block mb-0.5">
            {otherPartyName} ({otherPartyRole})
          </span>
        )}

        {(msg.attachmentUrl || msg.localPreviewUrl) && !msg.isDeleted && (
          imgLoadFailed && !isUploading && !isFailed ? (
            <div className="mb-2 flex items-center gap-2 py-2 px-3 text-xs bg-black/10 rounded-lg text-gray-300">
              <ImageIcon className="w-4 h-4" />
              <span>Attachment unavailable</span>
            </div>
          ) : (
            <div className="mb-2 rounded-lg overflow-hidden border border-black/15 bg-black/10 relative inline-block min-w-[190px] max-w-full">
              {imgLoadFailed ? (
                <div className="w-48 h-36 bg-gray-900/70 flex items-center justify-center">
                  <ImageIcon className="w-8 h-8 text-gray-400" />
                </div>
              ) : (
                <img
                  src={attachmentSrc}
                  alt="Attachment"
                  className={`max-h-72 max-w-full w-auto h-auto object-contain rounded-lg block transition-opacity ${
                    isUploading || isFailed ? 'opacity-70' : 'cursor-pointer hover:opacity-95'
                  }`}
                  onClick={() => {
                    if (!isUploading && !isFailed && attachmentSrc) {
                      onImageClick?.(attachmentSrc);
                    }
                  }}
                  loading="eager"
                  onLoad={onImageLoaded}
                  onError={() => setImgLoadFailed(true)}
                />
              )}

              {/* WhatsApp-style upload progress overlay */}
              {isUploading && (
                <div className="absolute inset-0 bg-black/45 backdrop-blur-[1px] flex flex-col items-center justify-center gap-2 p-3 text-white">
                  <div className="relative w-11 h-11 flex items-center justify-center">
                    {msg.uploadStage === 'UPLOADING' ? (
                      <svg className="w-11 h-11 -rotate-90" viewBox="0 0 44 44">
                        <circle
                          cx="22"
                          cy="22"
                          r={RING_RADIUS}
                          fill="rgba(0,0,0,0.45)"
                          stroke="rgba(255,255,255,0.28)"
                          strokeWidth="3"
                        />
                        <circle
                          cx="22"
                          cy="22"
                          r={RING_RADIUS}
                          fill="none"
                          stroke="#25d366"
                          strokeWidth="3"
                          strokeLinecap="round"
                          strokeDasharray={RING_CIRCUMFERENCE}
                          strokeDashoffset={strokeDashoffset}
                          className="transition-[stroke-dashoffset] duration-150 ease-out"
                        />
                      </svg>
                    ) : (
                      <div className="w-11 h-11 rounded-full bg-black/55 flex items-center justify-center">
                        <Loader2 className="w-5 h-5 animate-spin text-[#25d366]" />
                      </div>
                    )}

                    {msg.uploadStage !== 'SENDING' && onCancelUpload && (
                      <button
                        type="button"
                        onClick={() => onCancelUpload(actionId)}
                        title="Cancel upload"
                        className="absolute inset-0 flex items-center justify-center text-white/90 hover:text-white cursor-pointer"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    )}
                  </div>
                  <span className="text-[11px] font-semibold px-2.5 py-0.5 rounded-full bg-black/60 tracking-tight">
                    {statusLabel}
                  </span>
                </div>
              )}

              {/* Clean failed overlay keeping the image intact with Retry / Remove */}
              {isFailed && (
                <div className="absolute inset-0 bg-black/60 backdrop-blur-[1px] flex flex-col items-center justify-center gap-2 p-3 text-center text-white">
                  <div className="flex items-center gap-1.5 text-rose-300 font-semibold text-[11px] max-w-[210px] leading-snug">
                    <AlertCircle className="w-4 h-4 shrink-0 text-rose-400" />
                    <span>{msg.uploadError || 'Failed to send image'}</span>
                  </div>
                  <div className="flex items-center gap-2">
                    {msg.uploadRetryable !== false && onRetryMessage && (
                      <button
                        type="button"
                        onClick={() => onRetryMessage(actionId)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-white text-[#002f34] font-bold text-[11px] hover:bg-gray-100 transition cursor-pointer shadow-sm"
                      >
                        <RotateCcw className="w-3 h-3" />
                        <span>Retry</span>
                      </button>
                    )}
                    {onCancelUpload && (
                      <button
                        type="button"
                        onClick={() => onCancelUpload(actionId)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-rose-600/90 text-white font-semibold text-[11px] hover:bg-rose-700 transition cursor-pointer shadow-sm"
                      >
                        <Trash2 className="w-3 h-3" />
                        <span>Remove</span>
                      </button>
                    )}
                  </div>
                </div>
              )}
            </div>
          )
        )}

        {Boolean(msg.content) && (
          <p className={`whitespace-pre-wrap leading-relaxed break-words ${msg.isDeleted ? 'italic text-gray-400' : ''}`}>
            {msg.content}
          </p>
        )}

        <div className={`flex items-center justify-end gap-1 mt-1 text-[9px] ${isMine ? 'text-gray-300' : 'text-gray-400'}`}>
          {isFailed && <span className="text-rose-300 font-semibold mr-0.5">Not sent</span>}
          <span>{formattedTime}</span>
          {isMine && !msg.isDeleted && (
            isFailed ? (
              <span title={msg.uploadError || 'Failed to send'}>
                <AlertCircle className="w-3.5 h-3.5 text-rose-400" />
              </span>
            ) : isUploading ? (
              <span title={statusLabel}>
                <Clock className="w-3 h-3 text-gray-300 animate-pulse" />
              </span>
            ) : msg.status === 'READ' ? (
              <span title="Read"><CheckCheck className="w-3.5 h-3.5 text-[#53bdeb]" /></span>
            ) : msg.status === 'DELIVERED' ? (
              <span title="Delivered"><CheckCheck className="w-3.5 h-3.5 text-gray-300" /></span>
            ) : (
              <span title="Sent"><Check className="w-3.5 h-3.5 text-gray-400" /></span>
            )
          )}
        </div>

        {/* Soft delete icon for confirmed own messages */}
        {isMine && !msg.isDeleted && !isUploading && !isFailed && onDeleteMessage && (
          <button
            type="button"
            onClick={() => onDeleteMessage(msg.id)}
            title="Delete message"
            className="absolute -left-6 top-2 hidden group-hover:block text-gray-400 hover:text-rose-500 p-1 cursor-pointer"
          >
            <Trash2 className="w-3 h-3" />
          </button>
        )}
      </div>
    </div>
  );
});
ChatMessageRow.displayName = 'ChatMessageRow';
