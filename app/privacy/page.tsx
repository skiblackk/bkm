import type { Metadata } from 'next';

export const metadata: Metadata = {
  title: 'BKM Mail — Privacy Policy',
  description:
    'How BKM Mail handles Google and Microsoft 365 mailbox access for BenKim Associates staff.',
};

export const dynamic = 'force-static';

const UPDATED = '2026-12-04';

/**
 * Public, unauthenticated, static.
 *
 * Google requires a reachable privacy policy before it will let an app leave
 * Testing mode, and its reviewers read this page. So it says what the system
 * actually does rather than what would read best: what is stored, what is not,
 * how long a token lives, and how to disconnect.
 */
export default function MailPrivacyPage() {
  return (
    <main className="min-h-screen bg-canvas px-5 py-12">
      <article className="mx-auto max-w-3xl rounded-xl border border-line bg-white p-8 shadow-panel md:p-12">
        <div className="flex items-center gap-3">
          <img src="/brand/bkm-logo.png" alt="BKM Audit Tax Advisory" className="w-[150px]" />
        </div>

        <p className="eyebrow mt-8 text-navy/60">Legal</p>
        <h1 className="mt-2 text-3xl font-semibold tracking-[-0.04em] text-navy">Privacy Policy — BKM Mail</h1>
        <p className="mt-2 text-xs text-slate-400">Last updated {UPDATED}</p>

        <div className="prose-bkm mt-8 space-y-7 text-sm leading-6 text-slate-600">
          <section>
            <h2 className="text-base font-semibold text-navy">Who this covers</h2>
            <p className="mt-2">
              BKM Mail is an internal email feature of the BKM Operations Hub, operated by BenKim Associates
              (&ldquo;BKM&rdquo;) for its own staff. It is not a public product and BKM does not offer it to
              anyone outside the firm. This policy explains what happens when an employee connects their own
              Google (Gmail) or Microsoft 365 mailbox to it.
            </p>
          </section>

          <section>
            <h2 className="text-base font-semibold text-navy">What we never ask for</h2>
            <p className="mt-2">
              BKM Mail never asks for, sees, or stores your email password. Access is granted through Google or
              Microsoft&rsquo;s own sign-in page, and you can revoke it there at any time without involving BKM.
            </p>
          </section>

          <section>
            <h2 className="text-base font-semibold text-navy">What we access</h2>
            <p className="mt-2">
              With your permission, and only for your own mailbox:
            </p>
            <ul className="mt-2 list-disc space-y-1 pl-5">
              <li>
                <strong>Google:</strong> <code className="rounded bg-canvas px-1">openid</code>,{' '}
                <code className="rounded bg-canvas px-1">email</code> and{' '}
                <code className="rounded bg-canvas px-1">profile</code> to identify the account you connected,
                and <code className="rounded bg-canvas px-1">gmail.modify</code> to read, label, draft and send
                mail in your mailbox.
              </li>
              <li>
                <strong>Microsoft 365:</strong> <code className="rounded bg-canvas px-1">openid</code>,{' '}
                <code className="rounded bg-canvas px-1">profile</code>,{' '}
                <code className="rounded bg-canvas px-1">email</code> and{' '}
                <code className="rounded bg-canvas px-1">offline_access</code> to keep the connection alive, plus
                delegated <code className="rounded bg-canvas px-1">Mail.ReadWrite</code> and{' '}
                <code className="rounded bg-canvas px-1">Mail.Send</code>.
              </li>
            </ul>
            <p className="mt-2">
              BKM Mail does not request permanent deletion rights, does not request access to your Google
              account beyond mail, and does not use IMAP or SMTP.
            </p>
          </section>

          <section>
            <h2 className="text-base font-semibold text-navy">What we store</h2>
            <ul className="mt-2 list-disc space-y-1 pl-5">
              <li>
                The email address of the connected mailbox and which provider it belongs to, so the app can
                show you which mailbox is connected.
              </li>
              <li>
                The provider&rsquo;s <strong>refresh token</strong>, encrypted with AES-256-GCM before it is
                written. The encryption key is held only in the server environment and never in the database.
              </li>
              <li>Mailbox metadata and short previews needed to list messages, and an activity log of actions taken in the app.</li>
            </ul>
            <p className="mt-2">
              Message bodies are <strong>not</strong> stored in the database. They are fetched from the provider
              when you open a message.
            </p>
          </section>

          <section>
            <h2 className="text-base font-semibold text-navy">Who can see your mail</h2>
            <p className="mt-2">
              You. Each mailbox is bound to one employee account, enforced by database row-level security rather
              than by the interface. Other employees cannot see your mailbox, and{' '}
              <strong>neither can BKM administrators</strong>. The stored credential table is readable only by
              the server itself and is denied to every signed-in user, including administrators.
            </p>
            <p className="mt-2">
              Administrators can see one operational fact per employee: whether a mailbox is connected,
              needs reconnecting, or was never connected. They cannot see the address on it, its mail, or
              anything inside it.
            </p>
          </section>

          <section>
            <h2 className="text-base font-semibold text-navy">How long access lasts</h2>
            <p className="mt-2">
              Until you disconnect, or until Google or Microsoft stops honouring the token. Google expires
              refresh tokens after seven days for apps that have not completed its verification process, which
              means you may be asked to reconnect periodically. That is a Google policy on unverified apps, not
              a BKM choice, and reconnecting takes a few seconds. Disconnecting deletes the stored credential
              immediately.
            </p>
          </section>

          <section>
            <h2 className="text-base font-semibold text-navy">AI features</h2>
            <p className="mt-2">
              Where the assistant is used on a message, the text needed for that one task is sent to the
              language-model provider to produce the result. AI-generated messages are always shown to you as a
              draft and are never sent without your explicit approval.
            </p>
          </section>

          <section>
            <h2 className="text-base font-semibold text-navy">Your controls</h2>
            <ul className="mt-2 list-disc space-y-1 pl-5">
              <li>
                <strong>Disconnect in BKM Mail:</strong> the app revokes the token at the provider, then deletes
                the stored credential.
              </li>
              <li>
                <strong>Disconnect at the provider:</strong> Google Account &rarr; Security &rarr; Third-party
                apps with account access; or Microsoft Account &rarr; Privacy &rarr; Apps and services. Revoking
                there takes effect at once, and BKM Mail will report the mailbox as needing reconnection.
              </li>
            </ul>
          </section>

          <section>
            <h2 className="text-base font-semibold text-navy">Contact</h2>
            <p className="mt-2">
              Questions about this policy, or a request relating to your data, go to the BKM administrator who
              issued your workspace account. This policy is reviewed whenever the app&rsquo;s permissions
              change.
            </p>
          </section>
        </div>

        <p className="mt-10 border-t border-line pt-5 text-[11px] leading-5 text-slate-400">
          BenKim Associates — Audit, Tax and Advisory. BKM Mail is an internal system and is not offered to the
          public.
        </p>
      </article>
    </main>
  );
}
