import { z } from 'zod';

export type WorkDocumentProfile = 'proposal' | 'quotation' | 'engagement_letter' | 'rfi';

export const SourceSchema = z.object({
  title: z.string().default('Source'),
  url: z.string().url(),
  dateAccessed: z.string().default(''),
  excerpt: z.string().default(''),
});
export type AiSource = z.infer<typeof SourceSchema>;

export const WorkAssistantSchema = z.object({
  summary: z.string(),
  sections: z.array(z.object({ title: z.string(), content: z.string() })).default([]),
  findings: z.array(z.object({
    severity: z.enum(['high', 'medium', 'low']),
    description: z.string(),
    reference: z.string().default(''),
    suggestedAction: z.string().default(''),
  })).default([]),
  sources: z.array(SourceSchema).default([]),
  missing: z.array(z.string()).default([]),
  nextSteps: z.array(z.string()).default([]),
  preparedAt: z.string().optional(),
  model: z.string().optional(),
});
export type WorkAssistantOutput = z.infer<typeof WorkAssistantSchema>;

export const DocumentDraftSchema = z.object({
  documentType: z.string(),
  title: z.string(),
  recipient: z.object({ name: z.string().default(''), organisation: z.string().default(''), email: z.string().default('') }),
  subject: z.string().default(''),
  bodySections: z.array(z.object({ heading: z.string(), body: z.string() })),
  attachmentsMentioned: z.array(z.string()).default([]),
  emailContent: z.object({ subject: z.string().default(''), keyPoints: z.array(z.string()).default([]), requestedActions: z.array(z.string()).default([]) }).optional(),
  placeholders: z.array(z.object({ label: z.string(), resolved: z.boolean().default(false), value: z.string().optional(), waived: z.boolean().default(false) })).default([]),
  sources: z.array(SourceSchema).default([]),
  preparedAt: z.string().optional(),
});
export type DocumentDraft = z.infer<typeof DocumentDraftSchema>;

export const MailAssistantSchema = z.object({
  category: z.string(),
  urgency: z.enum(['urgent', 'high', 'normal', 'low']),
  summaryOfEmail: z.string(),
  draftSubject: z.string(),
  draftBody: z.string(),
  reasonForReply: z.string(),
  pointsToConfirm: z.array(z.string()).default([]),
  confidence: z.number().min(0).max(1),
  noReplyNeeded: z.boolean().default(false),
  noReplyReason: z.string().optional(),
  sourceDocumentId: z.string().optional(),
  documentType: z.string().optional(),
  inferredTypeConfidence: z.number().min(0).max(1).optional(),
  attachments: z.array(z.object({ name: z.string(), reference: z.string() })).default([]),
});
export type MailAssistantOutput = z.infer<typeof MailAssistantSchema>;

export const RegisterRecordSchema = z.object({
  sourceId: z.string().optional(),
  client: z.string(),
  documentType: z.string(),
  classification: z.string(),
  confidence: z.number().min(0).max(1),
  status: z.enum(['filed', 'needs_review', 'broken']),
  issues: z.array(z.string()).default([]),
  suggestedAction: z.string(),
  reasoning: z.string().default(''),
});
export type RegisterRecordOutput = z.infer<typeof RegisterRecordSchema>;
export const RegisterAgentSchema = z.object({ records: z.array(RegisterRecordSchema) });
export type RegisterAgentOutput = z.infer<typeof RegisterAgentSchema>;

export const HandoffPayloadSchema = z.object({
  documentId: z.string().min(1),
  documentType: z.string().min(1),
  title: z.string().min(1),
  recipient: DocumentDraftSchema.shape.recipient,
  emailContent: z.object({ subject: z.string().default(''), keyPoints: z.array(z.string()).default([]), requestedActions: z.array(z.string()).default([]) }),
  documentBody: z.string().min(1).max(200_000),
  attachment: z.object({ name: z.string(), mimeType: z.string(), storageRef: z.string().optional() }).optional(),
  initiatedBy: z.string().min(1),
  senderEmail: z.string().email().optional(),
  instruction: z.string().max(2000).default(''),
});
export type HandoffPayload = z.infer<typeof HandoffPayloadSchema>;
