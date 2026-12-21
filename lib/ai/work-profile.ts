import type { WorkDocumentProfile } from './schemas';

/** Pick a requested document profile only when the user is asking us to draft it. */
export function getWorkDocumentProfile(question: string): WorkDocumentProfile | null {
  if (!/\b(draft|write|prepare|create|build|generate|compose)\b/i.test(question)) return null;
  if (/\b(engagement letter|letter of engagement|engagement terms)\b/i.test(question)) return 'engagement_letter';
  if (/\b(request for information|\bRFI\b|information request)\b/i.test(question)) return 'rfi';
  if (/\b(quotation|quote|cost proposal)\b/i.test(question)) return 'quotation';
  if (/\bproposal\b/i.test(question)) return 'proposal';
  return null;
}

/** Whether the request contains a specifically named client/prospect to research. */
export function namesAClient(question: string): boolean {
  const explicit = question.match(/\b(?:client|prospect|company|organisation|organization)\s+(?:named|called|is)\s+["“]?([A-Z][A-Za-z0-9&.,'’ -]{1,60})/);
  if (explicit) return true;
  const afterFor = question.match(/\bfor\s+(?!a\b|an\b|the\b|new\b|prospective\b|potential\b|unnamed\b)([A-Z][A-Za-z0-9&.,'’ -]{2,60})/);
  return Boolean(afterFor);
}
