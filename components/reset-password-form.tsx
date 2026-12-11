'use client';

import { useState } from 'react';
import { Check, ChevronRight, Loader2 } from 'lucide-react';

/**
 * The form half of password recovery.
 *
 * Three states worth handling carefully:
 *  - success: say the password changed and give a way back in, rather than
 *    leaving the person staring at the form wondering whether it took.
 *  - expired link: the API answers 401 with a sentence that tells them to
 *    request a new link, and that is shown verbatim.
 *  - mismatch: caught before the request, because a round trip to be told the
 *    two boxes differ is a waste of a person's attention.
 */
export function ResetPasswordForm({ token = '' }: { token?: string }) {
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState(false);

  const submit = async () => {
    setError('');
    if (password.length < 8) { setError('Use at least 8 characters.'); return; }
    if (password !== confirmPassword) { setError('The two passwords do not match.'); return; }
    setBusy(true);
    try {
      const response = await fetch('/api/auth/password-reset/update', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password, confirmPassword, token }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload.error ?? 'The password could not be changed.');
      setDone(true);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'The password could not be changed.');
    } finally {
      setBusy(false);
    }
  };

  if (done) {
    return (
      <div className="text-center">
        <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-emerald-50 text-emerald-600">
          <Check size={22} />
        </div>
        <h2 className="mt-4 text-lg font-semibold text-navy">Password changed</h2>
        <p className="mt-2 text-sm leading-6 text-slate-500">
          You can sign in with it now. Any other device that was signed in with your old password has been
          signed out.
        </p>
        <a href="/" className="mt-6 inline-flex items-center gap-2 rounded-md bg-navy px-4 py-3 text-sm font-semibold text-white transition hover:bg-navy-deep">
          Go to sign in <ChevronRight size={15} />
        </a>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <label className="block">
        <span className="mb-1.5 block text-[10px] font-semibold uppercase tracking-[0.13em] text-slate-500">New password</span>
        <input
          className="field"
          type="password"
          autoComplete="new-password"
          placeholder="At least 8 characters"
          value={password}
          onChange={(event) => setPassword(event.target.value)}
        />
      </label>
      <label className="block">
        <span className="mb-1.5 block text-[10px] font-semibold uppercase tracking-[0.13em] text-slate-500">Repeat it</span>
        <input
          className="field"
          type="password"
          autoComplete="new-password"
          placeholder="Type it again"
          value={confirmPassword}
          onChange={(event) => setConfirmPassword(event.target.value)}
          onKeyDown={(event) => { if (event.key === 'Enter') void submit(); }}
        />
      </label>
      <p className="text-[11px] leading-5 text-slate-400">
        At least 8 characters, including one letter and one number.
      </p>
      {error && (
        <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2.5 text-xs leading-5 text-red-800">{error}</div>
      )}
      <button
        type="button"
        disabled={busy}
        onClick={() => void submit()}
        className="mt-2 flex w-full items-center justify-center gap-2 rounded-md bg-navy px-4 py-3 text-sm font-semibold text-white transition hover:bg-navy-deep disabled:opacity-60"
      >
        {busy && <Loader2 size={15} className="animate-spin" />} Save the new password <ChevronRight size={15} />
      </button>
    </div>
  );
}
