import React, { useEffect } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';

interface ChatImageLightboxProps {
  imageUrl: string;
  onClose: () => void;
}

export const ChatImageLightbox: React.FC<ChatImageLightboxProps> = ({ imageUrl, onClose }) => {
  useEffect(() => {
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };

    // Capture phase closes only the lightbox before outer modal Escape handlers run
    window.addEventListener('keydown', handleKeyDown, true);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [onClose]);

  if (typeof document === 'undefined') {
    return null;
  }

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Full view image"
      onClick={onClose}
      className="fixed inset-0 z-[9999] bg-black/95 backdrop-blur-md flex items-center justify-center p-4 sm:p-8 select-none animate-in fade-in duration-150"
      style={{ overscrollBehavior: 'contain' }}
    >
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          onClose();
        }}
        title="Close (Esc)"
        aria-label="Close full view"
        className="absolute top-4 right-4 sm:top-6 sm:right-6 z-20 h-10 w-10 rounded-full bg-white/15 hover:bg-white/25 active:scale-95 text-white flex items-center justify-center transition cursor-pointer backdrop-blur-md border border-white/15 shadow-lg"
      >
        <X className="h-5 w-5" />
      </button>

      <img
        src={imageUrl}
        alt="Chat attachment full view"
        onClick={(e) => e.stopPropagation()}
        className="max-h-full max-w-full w-auto h-auto object-contain rounded-md shadow-2xl"
      />
    </div>,
    document.body
  );
};
