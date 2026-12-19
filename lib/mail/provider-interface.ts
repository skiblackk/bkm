import type { MailProvider } from './connections';

export type ProviderMessage = { id: string; threadId?: string | null; subject: string; from: string; to: string[]; text: string; receivedAt?: string | null; attachmentRefs?: Array<{ name: string; providerRef: string }> };
export type ProviderDraft = { to: string[]; subject: string; text: string; html?: string | null; attachments?: Array<{ filename: string; mimeType: string; content: Buffer }> ; sourceRef?: string | null };
export type ProviderDraftRef = { draftId: string; messageId: string; threadId?: string | null };

/** Stable contract for Gmail, Microsoft Graph, or a future n8n transport. */
export interface EmailProviderAdapter {
  readonly id: MailProvider | 'n8n';
  readThread(input: { accessToken: string; messageId: string }): Promise<ProviderMessage[]>;
  createDraft(input: { accessToken: string; from: { name: string | null; address: string }; draft: ProviderDraft }): Promise<ProviderDraftRef>;
  sendApproved(input: { accessToken: string; from: { name: string | null; address: string }; draft: ProviderDraft }): Promise<{ messageId: string; threadId?: string | null }>;
}

/** Adapters are registered by provider id; missing providers fail explicitly. */
export function requireEmailAdapter<T extends EmailProviderAdapter>(registry: Partial<Record<EmailProviderAdapter['id'], T>>, id: EmailProviderAdapter['id']): T {
  const adapter = registry[id];
  if (!adapter) throw new Error(`Email provider adapter "${id}" is not configured.`);
  return adapter;
}
