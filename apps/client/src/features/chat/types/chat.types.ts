export type MessageUploadStage = 'UPLOADING' | 'PROCESSING' | 'SENDING' | 'FAILED';

export interface MessageItem {
  id: string;
  conversationId: string;
  senderId: string;
  type?: string;
  content: string;
  attachmentUrl?: string | null;
  localPreviewUrl?: string;
  clientMessageId?: string;
  status: 'SENT' | 'DELIVERED' | 'READ';
  createdAt: string;
  isDeleted?: boolean;
  // Client-only upload tracking fields (not sent to backend)
  uploadStage?: MessageUploadStage;
  uploadProgress?: number;
  uploadError?: string;
  uploadRetryable?: boolean;
  uploadedServerUrl?: string;
}

export interface SendMessageResult {
  ok: boolean;
  data?: MessageItem;
  safetyNotice?: string | null;
  error?: string;
  code?: string;
  retryable?: boolean;
}
