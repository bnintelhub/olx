import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import { MessageItem } from '../types/chat.types';

interface UseThreadAutoScrollParams {
  conversationId?: string | null;
  messages: MessageItem[];
  externalContainerRef?: React.RefObject<any>;
}

export function useThreadAutoScroll({
  conversationId,
  messages,
  externalContainerRef,
}: UseThreadAutoScrollParams) {
  const internalRef = useRef<HTMLDivElement>(null);
  const containerRef = (externalContainerRef || internalRef) as React.RefObject<HTMLDivElement>;

  const stickToBottomRef = useRef(true);
  const prevConvIdRef = useRef<string | null | undefined>(undefined);
  const prevFirstIdRef = useRef<string | undefined>(undefined);
  const prevLastIdRef = useRef<string | undefined>(undefined);
  const prevScrollHeightRef = useRef(0);
  const prevClientHeightRef = useRef(0);

  const snapToBottom = useCallback(() => {
    const el = containerRef.current;
    if (!el || el.clientHeight === 0) return;
    el.scrollTop = el.scrollHeight;
  }, [containerRef]);

  const handleScroll = useCallback(() => {
    const el = containerRef.current;
    if (!el || el.clientHeight === 0) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    stickToBottomRef.current = distanceFromBottom < 120;
    prevScrollHeightRef.current = el.scrollHeight;
  }, [containerRef]);

  const handleMediaLoaded = useCallback(() => {
    if (!stickToBottomRef.current) return;
    requestAnimationFrame(snapToBottom);
  }, [snapToBottom]);

  useLayoutEffect(() => {
    const el = containerRef.current;
    const firstId = messages[0]?.id;
    const lastId = messages[messages.length - 1]?.id;
    const convChanged = prevConvIdRef.current !== conversationId;

    if (convChanged) {
      stickToBottomRef.current = true;
      prevConvIdRef.current = conversationId;
      prevFirstIdRef.current = firstId;
      prevLastIdRef.current = lastId;
      if (el) {
        snapToBottom();
        requestAnimationFrame(snapToBottom);
        prevScrollHeightRef.current = el.scrollHeight;
      }
      return;
    }

    const prependedOlder =
      Boolean(prevFirstIdRef.current) &&
      firstId !== prevFirstIdRef.current &&
      lastId === prevLastIdRef.current;

    if (el && prependedOlder) {
      const delta = el.scrollHeight - prevScrollHeightRef.current;
      if (delta > 0) el.scrollTop += delta;
    } else if (el && (lastId !== prevLastIdRef.current || stickToBottomRef.current)) {
      if (stickToBottomRef.current) {
        snapToBottom();
        requestAnimationFrame(snapToBottom);
      }
    }

    prevFirstIdRef.current = firstId;
    prevLastIdRef.current = lastId;
    if (el) prevScrollHeightRef.current = el.scrollHeight;
  }, [conversationId, messages, snapToBottom, containerRef]);

  // Snap to bottom when thread transitions from hidden -> visible (e.g. mobile list -> thread) or resizes
  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;

    prevClientHeightRef.current = el.clientHeight;
    const observer = new ResizeObserver(() => {
      const currentHeight = el.clientHeight;
      const wasHidden = prevClientHeightRef.current === 0 && currentHeight > 0;
      prevClientHeightRef.current = currentHeight;

      if (currentHeight > 0 && (wasHidden || stickToBottomRef.current)) {
        snapToBottom();
      }
    });

    observer.observe(el);
    return () => observer.disconnect();
  }, [conversationId, containerRef, snapToBottom]);

  return {
    containerRef,
    handleScroll,
    handleMediaLoaded,
  };
}
