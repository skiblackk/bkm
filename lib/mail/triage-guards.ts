export type HandoffEchoCandidate = {
  fromAddress: string | null | undefined;
  toAddresses: string[];
  hasAttachments: boolean;
};

export function normalizeMailAddress(value: string | null | undefined): string {
  return (value ?? '').trim().toLowerCase();
}

/** True for any mailbox identity attached to the current staff profile. */
export function isOwnedMailboxAddress(
  fromAddress: string | null | undefined,
  ownedAddresses: ReadonlySet<string>,
): boolean {
  const normalized = normalizeMailAddress(fromAddress);
  return Boolean(normalized && ownedAddresses.has(normalized));
}

/**
 * Suppress only a sent Work handoff echoed into a mailbox we own, with the
 * attachment and recipient matching the recorded handoff pair. A matching
 * sender/recipient pair alone is deliberately insufficient.
 */
export function isRecordedHandoffEcho(
  message: HandoffEchoCandidate,
  currentMailbox: string,
  recordedSenderRecipientPairs: ReadonlySet<string>,
): boolean {
  const mailbox = normalizeMailAddress(currentMailbox);
  const sender = normalizeMailAddress(message.fromAddress);
  if (!mailbox || !sender || !message.hasAttachments) return false;
  const pair = `${sender}|${mailbox}`;
  return recordedSenderRecipientPairs.has(pair)
    && message.toAddresses.some((address) => normalizeMailAddress(address) === mailbox);
}
