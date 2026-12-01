import React, { useEffect, useRef, useState } from 'react';
import { AlertCircle, Image as ImageIcon, Send, X } from 'lucide-react';
import { validateSelectedImageFile } from '../utils/chatImageUpload';

interface ChatInputBarProps {
  inputText: string;
  isBlocked?: boolean;
  isSending?: boolean;
  onInputChange: (val: string) => void;
  onSendText: (text: string) => void;
  onSendImage?: (file: File, previewUrl: string, caption: string) => void;
  onSendLegacyAttachment?: (file: File, previewUrl: string, caption: string) => void;
}

export const ChatInputBar: React.FC<ChatInputBarProps> = ({
  inputText,
  isBlocked,
  isSending,
  onInputChange,
  onSendText,
  onSendImage,
  onSendLegacyAttachment,
}) => {
  const [selectedImage, setSelectedImage] = useState<File | null>(null);
  const [imagePreviewUrl, setImagePreviewUrl] = useState<string | null>(null);
  const [previewError, setPreviewError] = useState(false);
  const [selectError, setSelectError] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const previewUrlRef = useRef<string | null>(null);
  previewUrlRef.current = imagePreviewUrl;

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    const nextHeight = Math.min(el.scrollHeight, 120);
    el.style.height = `${Math.max(nextHeight, 36)}px`;
  }, [inputText]);

  useEffect(() => {
    return () => {
      if (previewUrlRef.current?.startsWith('blob:')) {
        URL.revokeObjectURL(previewUrlRef.current);
      }
    };
  }, []);

  const clearSelectedImage = (revoke = true) => {
    if (revoke && imagePreviewUrl?.startsWith('blob:')) {
      URL.revokeObjectURL(imagePreviewUrl);
    }
    setSelectedImage(null);
    setImagePreviewUrl(null);
    setPreviewError(false);
  };

  const handleImageSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    // Reset input value so picking the same file again after cancel still triggers onChange
    e.target.value = '';
    if (!file) return;

    const validationError = validateSelectedImageFile(file);
    if (validationError) {
      setSelectError(validationError);
      return;
    }

    setSelectError(null);
    setPreviewError(false);
    if (imagePreviewUrl?.startsWith('blob:')) {
      URL.revokeObjectURL(imagePreviewUrl);
    }
    setSelectedImage(file);
    setImagePreviewUrl(URL.createObjectURL(file));
    setTimeout(() => textareaRef.current?.focus(), 10);
  };

  const handleSubmit = () => {
    if (isBlocked) return;
    const textToSend = inputText.trim();

    if (selectedImage && imagePreviewUrl) {
      const file = selectedImage;
      const preview = imagePreviewUrl;
      // Hand preview ownership to upload queue; do NOT revoke here
      clearSelectedImage(false);
      onInputChange('');
      setSelectError(null);

      if (onSendImage) {
        onSendImage(file, preview, textToSend);
      } else {
        onSendLegacyAttachment?.(file, preview, textToSend);
      }
      setTimeout(() => textareaRef.current?.focus(), 10);
      return;
    }

    if (textToSend && !isSending) {
      onSendText(textToSend);
      onInputChange('');
      setTimeout(() => textareaRef.current?.focus(), 10);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      if ((inputText.trim() || selectedImage) && !isBlocked) {
        handleSubmit();
      }
    }
  };

  const canSend = Boolean((inputText.trim() || selectedImage) && !isBlocked && (!isSending || selectedImage));

  return (
    <div className="p-2.5 sm:p-3 bg-[#f0f2f5] border-t border-gray-200 flex-shrink-0">
      {selectError && (
        <div className="mb-2 flex items-center justify-between gap-2 bg-rose-50 border border-rose-200 text-rose-800 px-3 py-1.5 rounded-xl text-[11px]">
          <div className="flex items-center gap-1.5">
            <AlertCircle className="w-3.5 h-3.5 text-rose-600 shrink-0" />
            <span>{selectError}</span>
          </div>
          <button
            type="button"
            onClick={() => setSelectError(null)}
            className="text-rose-600 hover:text-rose-800 font-bold cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {imagePreviewUrl && (
        <div className="mb-2 flex items-center gap-2.5">
          <div className="relative inline-block">
            {previewError ? (
              <div className="w-16 h-16 rounded-xl border border-gray-300 bg-gray-200 flex items-center justify-center shadow-sm">
                <ImageIcon className="w-6 h-6 text-gray-500" />
              </div>
            ) : (
              <img
                src={imagePreviewUrl}
                alt="Preview"
                onError={() => setPreviewError(true)}
                className="w-16 h-16 object-cover rounded-xl border border-gray-300 shadow-sm"
              />
            )}
            <button
              type="button"
              onClick={() => clearSelectedImage(true)}
              title="Remove selected image"
              className="absolute -top-1.5 -right-1.5 bg-gray-900/85 text-white rounded-full p-0.5 hover:bg-black cursor-pointer"
            >
              <X className="w-3 h-3" />
            </button>
          </div>
          <span className="text-[11px] text-gray-500">Add a caption or press Send</span>
        </div>
      )}

      <form
        onSubmit={(e) => {
          e.preventDefault();
          handleSubmit();
        }}
        className="flex items-end gap-2"
      >
        <input
          type="file"
          ref={fileInputRef}
          onChange={handleImageSelect}
          accept="image/jpeg,image/png,image/webp,image/heic,image/heif"
          className="hidden"
        />

        <button
          type="button"
          onClick={() => fileInputRef.current?.click()}
          title="Attach image"
          disabled={isBlocked}
          className="p-2 text-gray-500 hover:text-[#002f34] hover:bg-gray-200 rounded-full transition cursor-pointer disabled:opacity-40 mb-0.5 shrink-0"
        >
          <ImageIcon className="w-5 h-5" />
        </button>

        <div className="flex-1 bg-white border border-gray-300 focus-within:border-[#002f34] focus-within:ring-1 focus-within:ring-[#002f34] rounded-2xl px-3.5 py-2 shadow-sm transition flex items-center min-h-[40px]">
          <textarea
            ref={textareaRef}
            rows={1}
            value={inputText}
            onChange={(e) => onInputChange(e.target.value)}
            onKeyDown={handleKeyDown}
            spellCheck={true}
            autoCorrect="on"
            autoCapitalize="sentences"
            autoComplete="on"
            placeholder={isBlocked ? 'This conversation is blocked' : 'Type a message... (Shift + Enter for new line)'}
            disabled={isBlocked}
            className="w-full text-xs text-gray-800 placeholder-gray-400 bg-transparent resize-none focus:outline-none max-h-28 overflow-y-auto leading-relaxed scrollbar-thin"
          />
        </div>

        <button
          type="submit"
          disabled={!canSend}
          className="p-2.5 bg-[#002f34] text-white hover:bg-[#003d44] rounded-full disabled:opacity-40 transition cursor-pointer shrink-0 mb-0.5 shadow-sm active:scale-95"
          title="Send message (Enter)"
        >
          <Send className="w-4 h-4" />
        </button>
      </form>
    </div>
  );
};
