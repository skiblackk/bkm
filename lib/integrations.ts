/**
 * Integration state.
 *
 * This module used to report `gmail: { connected: true }` unconditionally. That
 * was a fixture: a Respond.io channel number and an SMTP relay record, not a
 * mailbox connection. The admin console printed "Gmail is connected through
 * Respond.io as SMTP - Gmail" to administrators on the strength of that literal,
 * which is precisely the kind of claim the system must not make.
 *
 * A mailbox connection is now a fact with evidence behind it — an OAuth exchange
 * that returned a token and a provider profile call that returned an address.
 * `mailConnectionCount` comes from the database; when it is zero, nothing has
 * been connected and the UI says so.
 *
 * Respond.io remains a real, configured channel for inbound communications, and
 * is reported as that: a relay, not a mailbox.
 */

export type MailConnectionSummary = {
  /** Number of employees with a live, token-bearing mailbox connection. */
  connected: number;
  providers: { google: number; microsoft: number };
};

export type IntegrationStatus = {
  /** Mailboxes actually connected through BKM Mail. Never inferred. */
  mail: {
    connected: boolean;
    count: number;
    google: number;
    microsoft: number;
    label: string;
    detail: string;
  };
  respondIo: {
    connected: boolean;
    label: string;
    detail: string;
    gmailChannelConfigured: boolean;
    whatsappChannels: number;
    smsChannels: number;
  };
  direct: {
    whatsapp: { connected: boolean; label: string };
    sms: { connected: boolean; label: string };
  };
};

const EMPTY: MailConnectionSummary = { connected: 0, providers: { google: 0, microsoft: 0 } };

function describeMail(count: number, google: number, microsoft: number) {
  if (count === 0) {
    return {
      label: 'No mailbox connected',
      detail: 'No employee has connected a mailbox yet. BKM Mail opens with a Connect button, not an inbox.',
    };
  }
  const parts = [
    google ? `${google} Google` : null,
    microsoft ? `${microsoft} Microsoft 365` : null,
  ].filter(Boolean) as string[];
  return {
    label: `${count} mailbox${count === 1 ? '' : 'es'} connected`,
    detail: parts.length ? `Live OAuth connections: ${parts.join(', ')}.` : 'Live OAuth connections.',
  };
}

export function getIntegrationStatus(
  mail: MailConnectionSummary = EMPTY,
  respondIo: { bridgeConfigured: boolean; bridgeMessage: string; gmailChannelConfigured: boolean } = {
    bridgeConfigured: false,
    bridgeMessage: '',
    gmailChannelConfigured: false,
  },
): IntegrationStatus {
  const google = mail.providers.google;
  const microsoft = mail.providers.microsoft;
  const described = describeMail(mail.connected, google, microsoft);

  return {
    mail: {
      connected: mail.connected > 0,
      count: mail.connected,
      google,
      microsoft,
      label: described.label,
      detail: described.detail,
    },
    respondIo: {
      connected: respondIo.bridgeConfigured,
      label: respondIo.bridgeConfigured
        ? 'Respond.io relay configured'
        : 'Respond.io relay not configured',
      detail: respondIo.bridgeConfigured
        ? `Inbound company messages are relayed through Respond.io. This is a relay, not a mailbox connection — it gives no employee access to their own mail. ${respondIo.bridgeMessage}`.trim()
        : 'No inbound relay is configured.',
      gmailChannelConfigured: respondIo.gmailChannelConfigured,
      whatsappChannels: 0,
      smsChannels: 0,
    },
    direct: {
      whatsapp: { connected: false, label: 'Direct Meta connection not configured' },
      sms: { connected: false, label: 'Direct SMS provider not configured' },
    },
  };
}
