import { MessageItem } from '../types/chat.types';
import { sortMessagesAsc } from './chatMessageSync';

export function findPendingById(
  pendingByConv: Record<string, MessageItem[]>,
  idOrClientId: string
): MessageItem | undefined {
  for (const list of Object.values(pendingByConv)) {
    const found = list.find((m) => m.clientMessageId === idOrClientId || m.id === idOrClientId);
    if (found) return found;
  }
  return undefined;
}

export function mapOrFilterMessage(
  list: MessageItem[],
  clientMessageId: string,
  updater: (prev: MessageItem) => MessageItem | null
): MessageItem[] {
  const result: MessageItem[] = [];
  for (const item of list) {
    if (item.clientMessageId === clientMessageId || item.id === clientMessageId) {
      const updated = updater(item);
      if (updated) result.push(updated);
    } else {
      result.push(item);
    }
  }
  return result;
}

export function applyConfirmedImageMessage(
  list: MessageItem[],
  confirmed: MessageItem,
  clientMessageId: string,
  previewUrl?: string
): MessageItem[] {
  const updated = list.map((m) =>
    m.clientMessageId === clientMessageId || m.id === confirmed.id
      ? {
          ...confirmed,
          attachmentUrl: previewUrl || confirmed.attachmentUrl,
          localPreviewUrl: previewUrl,
          uploadStage: undefined,
          uploadProgress: undefined,
          uploadError: undefined,
          uploadRetryable: undefined,
          uploadedServerUrl: undefined,
          isDeleted: false,
        }
      : m
  );
  return sortMessagesAsc(updated);
}
