import Link from 'next/link';
import { ResetPasswordForm } from '@/components/reset-password-form';

export const metadata = { title: 'Set a new password | BKM Associates' };

/* A page at last. The reset API route had been writing redirectTo
 * /auth/callback?next=/reset-password since it was written, and nothing was
 * listening at the other end — so the mail arrived, the link worked, and the
 * person landed on the workspace with their old password still in place. */
export default async function ResetPasswordPage({
  searchParams,
}: {
  searchParams: Promise<{ token?: string }>;
}) {
  const { token } = await searchParams;
  return (
    <main className="flex min-h-screen items-center justify-center bg-canvas px-5 py-10">
      <div className="w-full max-w-lg animate-page-in overflow-hidden rounded-[18px] border border-line bg-white shadow-deep">
        <div className="bg-navy px-8 py-8 text-white">
          <img src="/brand/bkm-logo.png" alt="BKM Audit Tax Advisory" className="w-[150px] rounded bg-white p-2" />
          <div className="eyebrow mt-7 text-white/50">Account recovery</div>
          <h1 className="mt-2 text-2xl font-semibold tracking-[-0.04em]">Set a new password</h1>
          <p className="mt-2 text-sm leading-6 text-white/65">
            Choose a password only you know. This also signs out every other device that was using the old one.
          </p>
        </div>
        <div className="p-8">
          <ResetPasswordForm token={token ?? ''} />
          <p className="mt-6 text-center text-[11px] leading-5 text-slate-400">
            Not you, or the link has expired?{' '}
            <Link href="/" className="font-semibold text-navy underline underline-offset-2">Request a new link</Link>.
          </p>
        </div>
      </div>
    </main>
  );
}
