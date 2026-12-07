import type { Metadata } from 'next';

export const metadata: Metadata = {
  title: 'BKM Mail — What this application is',
  description:
    'A plain description of BKM Mail, the email feature of the BKM Operations Hub, and what it does with Google and Microsoft 365 mailbox data.',
};

export const dynamic = 'force-static';

/**
 * Public, unauthenticated, static.
 *
 * This page exists because Google's reviewers require an application homepage
 * that explains what the app does, is reachable without signing in, and links
 * to the privacy policy on the same domain. The root of this deployment is a
 * client-rendered shell that reads "Checking your secure workspace session", and
 * a reviewer opening it sees a login screen — which Google's documentation
 * names as a rejection reason ("your homepage can not be only a login page").
 *
 * So the homepage Google is given is this page, not `/`.
 *
 * It is written for a reviewer who has never heard of BKM and has five minutes:
 * who operates the app, who it is for, exactly which mailbox data it touches,
 * where that data is stored, and how a user gets rid of it.
 */
export default function AboutPage() {
  return (
    <main className="min-h-screen bg-canvas px-5 py-12">
      <article className="mx-auto max-w-3xl rounded-xl border border-line bg-white p-8 shadow-panel md:p-12">
        <div className="flex items-center gap-3">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/brand/bkm-logo.png" alt="BKM Audit Tax Advisory" className="w-[150px]" />
        </div>

        <p className="eyebrow mt-8 text-navy/60">About</p>
        <h1 className="mt-2 text-3xl font-semibold tracking-[-0.04em] text-navy">
          BKM Mail — an internal workspace for one firm
        </h1>
        <p className="mt-3 text-sm leading-6 text-slate-500">
          BenKim Associates (BKM) is an audit, tax and advisory firm in Nairobi, Kenya. This web application is the
          firm&rsquo;s internal operations system. It is used by BKM&rsquo;s own employees and is not offered, sold,
          or marketed to the public.
        </p>

        <div className="prose-bkm mt-9 space-y-8 text-sm leading-6 text-slate-600">
          <section>
            <h2 className="text-base font-semibold text-navy">What BKM Mail is</h2>
            <p className="mt-2">
              BKM Mail is one part of that internal system. It lets an employee read, search, label, draft and send
              email without leaving the workspace, so that client correspondence sits beside the engagements,
              quotations and records it belongs to.
            </p>
            <p className="mt-2">
              Each employee connects <strong>their own</strong> mailbox. There is no shared inbox, and no employee
              can see another employee&rsquo;s mail. A BKM administrator cannot read an employee&rsquo;s mailbox
              either; the application has no screen that shows one person&rsquo;s mail to another.
            </p>
          </section>

          <section>
            <h2 className="text-base font-semibold text-navy">Why it needs access to a mailbox</h2>
            <p className="mt-2">
              The application connects to Google (Gmail) or Microsoft 365 using that provider&rsquo;s own sign-in
              page. BKM never sees, asks for, or stores a mailbox password. After the employee approves access on
              the provider&rsquo;s page, the provider issues BKM a token, and the application uses that token to call
              the provider&rsquo;s mail API on that employee&rsquo;s behalf.
            </p>
            <p className="mt-2">
              The Google permission requested is{' '}
              <code className="rounded bg-canvas px-1 text-[12px]">gmail.modify</code>, together with{' '}
              <code className="rounded bg-canvas px-1 text-[12px]">openid</code>,{' '}
              <code className="rounded bg-canvas px-1 text-[12px]">email</code> and{' '}
              <code className="rounded bg-canvas px-1 text-[12px]">profile</code>. That single mail permission is
              the narrowest one that supports reading a message, applying a label, saving a draft and sending. It
              does <strong>not</strong> allow permanent deletion, and it does not grant access to Google Drive,
              Calendar, Contacts or any other Google service. BKM requests nothing beyond it.
            </p>
          </section>

          <section>
            <h2 className="text-base font-semibold text-navy">What is stored, and where</h2>
            <p className="mt-2">
              The mailbox password is never stored, because it is never received. The token issued by the provider
              is stored in BKM&rsquo;s database, encrypted, on servers operated by Supabase (database) and Vercel
              (application hosting). Message content is fetched when an employee opens a message and is stored
              alongside that employee&rsquo;s account so the inbox loads without re-fetching the provider on every
              screen.
            </p>
          </section>

          <section>
            <h2 className="text-base font-semibold text-navy">How access ends</h2>
            <p className="mt-2">
              An employee can disconnect a mailbox from inside the application at any time. Disconnecting cancels
              the token at the provider first, then deletes the stored copy. Access can also be ended from the
              provider side, from the Google Account&rsquo;s third-party access settings, without involving BKM.
            </p>
          </section>

          <section>
            <h2 className="text-base font-semibold text-navy">
              BKM&rsquo;s use of Google user data is limited
            </h2>
            <p className="mt-2">
              BKM&rsquo;s use of information received from Google APIs adheres to the{' '}
              <a
                className="font-semibold text-navy underline decoration-navy/30 underline-offset-2"
                href="https://developers.google.com/terms/api-services-user-data-policy"
                rel="noreferrer noopener"
                target="_blank"
              >
                Google API Services User Data Policy
              </a>
              , including the Limited Use requirements. Mailbox data is used only to provide the mail features
              described above to the employee who granted access. It is not sold, not used for advertising, not
              used to train machine-learning models, and not transferred to third parties except as needed to run
              the service (database and hosting providers named above).
            </p>
          </section>

          <section>
            <h2 className="text-base font-semibold text-navy">Where to read more</h2>
            <ul className="mt-2 space-y-1.5">
              <li>
                <a
                  className="font-semibold text-navy underline decoration-navy/30 underline-offset-2"
                  href="/privacy"
                >
                  Privacy Policy
                </a>{' '}
                — the full statement of what is accessed, stored, retained and deleted.
              </li>
            </ul>
          </section>

          <section className="rounded-lg border border-line bg-canvas/60 p-4">
            <h2 className="text-sm font-semibold text-navy">Contact</h2>
            <p className="mt-2 text-[13px]">
              BenKim Associates · Nairobi, Kenya ·{' '}
              <a className="font-semibold text-navy underline decoration-navy/30 underline-offset-2" href="mailto:info@bkm.co.ke">
                info@bkm.co.ke
              </a>
            </p>
          </section>
        </div>
      </article>
    </main>
  );
}
