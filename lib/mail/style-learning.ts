export function countMailWords(value: string): number {
  return value.trim().split(/\s+/).filter(Boolean).length;
}

/**
 * Make a tentative style-only prompt hint after repeated human-approved edits.
 * Input/output text is intentionally not accepted here, only aggregate counts.
 */
export function approvedEditStyleHint(input: {
  count: number;
  originalWords: number;
  finalWords: number;
}): string | null {
  if (input.count < 2 || input.originalWords <= 0) return null;
  const change = Math.round(((input.finalWords - input.originalWords) / input.originalWords) * 100);
  const tendency = change <= -10
    ? 'The staff-approved versions tend to be shorter; prefer concise wording.'
    : change >= 10
      ? 'The staff-approved versions tend to be more detailed; include enough context without padding.'
      : 'The staff-approved versions are generally close to the proposed length.';
  return `Approved-edit style signal (${input.count} sent drafts; aggregate word counts only, not client facts): ${tendency}`;
}
