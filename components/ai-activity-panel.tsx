'use client';

import { useEffect, useState } from 'react';
import { Clock3, Loader2 } from 'lucide-react';

type Activity = { id: string; assistant: string; action: string; input_ref: Record<string, unknown>; output: unknown; final_output: unknown; approved_by: string | null; approved_at: string | null; edited: boolean; created_at: string; metadata: Record<string, unknown> };

export default function AiActivityPanel({ assistant }: { assistant?: 'work' | 'mail' | 'register' }) {
  const [activities, setActivities] = useState<Activity[]>([]);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    fetch(`/api/ai/activity${assistant ? `?assistant=${assistant}` : ''}`, { cache: 'no-store' })
      .then(async (response) => { const payload = await response.json(); if (!response.ok) throw new Error(payload.error ?? 'Activity could not be loaded.'); if (active) setActivities(payload.activities ?? []); })
      .catch((caught) => { if (active) setError(caught instanceof Error ? caught.message : 'Activity could not be loaded.'); })
      .finally(() => { if (active) setBusy(false); });
    return () => { active = false; };
  }, [assistant]);
  return <section className="rounded-xl border border-line bg-white p-4" aria-label="AI activity">
    <div className="flex items-center gap-2"><Clock3 size={14} className="text-navy"/><h3 className="text-sm font-semibold text-navy">Activity</h3><span className="ml-auto text-[10px] text-slate-400">AI actions and staff approvals</span></div>
    {busy ? <div className="mt-4 flex items-center gap-2 text-xs text-slate-500"><Loader2 size={13} className="animate-spin"/>Loading activity…</div> : error ? <div className="mt-3 rounded-md border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800">{error}</div> : activities.length ? <ul className="mt-3 divide-y divide-line">{activities.map((item) => <li key={item.id} className="py-3 first:pt-0 last:pb-0"><div className="flex flex-wrap items-center gap-2"><span className="rounded-full bg-slate-100 px-2 py-0.5 text-[9px] font-semibold uppercase text-slate-600">{item.assistant}</span><span className="text-xs font-semibold text-navy">{item.action.replaceAll('_',' ')}</span><time className="ml-auto text-[10px] text-slate-400">{new Date(item.created_at).toLocaleString()}</time></div><p className="mt-1 text-[10px] leading-4 text-slate-500">{item.approved_at ? `Approved ${new Date(item.approved_at).toLocaleString()}${item.edited ? ' · edited before approval' : ''}` : item.approved_by ? 'Approved by staff' : 'Pending staff review'}</p><p className="mt-1 break-words text-[10px] text-slate-400">Reference: {JSON.stringify(item.input_ref)}</p></li>)}</ul> : <div className="mt-4 rounded-md bg-slate-50 px-3 py-6 text-center text-xs text-slate-500">No AI activity has been recorded yet.</div>}
  </section>;
}
