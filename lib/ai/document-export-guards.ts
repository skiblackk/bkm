/** Guards for the final approved-PDF release path. Extracted for testability. */

/** Sanitize a user-supplied filename into a safe download name fragment. */
export function sanitizeDownloadName(value: string): string {
  const clean = value
    .replace(/\.[^.]+$/, '')
    .normalize('NFKD')
    .replace(/[^a-zA-Z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 70);
  return clean || 'BKM-client-document';
}

/** Count unresolved "TO CONFIRM" markers in the extracted document text. */
export function countUnresolvedMarkers(text: string): number {
  return (text.match(/\bTO\s+CONFIRM\b/gi) ?? []).length;
}

export type PdfReleaseDecision = {
  allowed: boolean;
  status: number;
  error?: string;
  unresolvedPlaceholders?: number;
};

/**
 * Decide whether a final PDF may be released. Unresolved placeholders block
 * the release unless the approver explicitly authorized a waiver.
 */
export function decidePdfRelease(input: { unresolvedMarkers: number; waiverAuthorized: boolean }): PdfReleaseDecision {
  if (input.unresolvedMarkers > 0 && !input.waiverAuthorized) {
    return {
      allowed: false,
      status: 409,
      error: `The uploaded document still contains ${input.unresolvedMarkers} TO CONFIRM placeholder(s). Resolve them or explicitly authorize a waiver before final PDF export.`,
      unresolvedPlaceholders: input.unresolvedMarkers,
    };
  }
  return { allowed: true, status: 200 };
}
