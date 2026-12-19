'use client';

import { useMemo, useState } from 'react';
import { Search, ChevronUp, ChevronDown } from 'lucide-react';
import type { RegisterRecordOutput } from '@/lib/ai/schemas';

export default function RegisterFindingsTable({ records, summary }: { records: RegisterRecordOutput[]; summary?: { filed: number; needsReview: number; broken: number; totalClients: number } | null }) {
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState<'all' | RegisterRecordOutput['status']>('all');
  const [sortByConfidence, setSortByConfidence] = useState(true);
  const [page, setPage] = useState(0);
  const pageSize = 8;
  const counts = { filed: summary?.filed ?? records.filter((r) => r.status === 'filed').length, review: summary?.needsReview ?? records.filter((r) => r.status === 'needs_review').length, broken: summary?.broken ?? records.filter((r) => r.status === 'broken').length };
  const filtered = useMemo(() => {
    const term = query.trim().toLowerCase();
    const found = records.filter((row) => (status === 'all' || row.status === status) && (!term || [row.client, row.documentType, row.classification, row.issues.join(' '), row.suggestedAction].join(' ').toLowerCase().includes(term)));
    return found.sort((a, b) => sortByConfidence ? a.confidence - b.confidence : a.client.localeCompare(b.client));
  }, [records, query, status, sortByConfidence]);
  const visible = filtered.slice(page * pageSize, (page + 1) * pageSize);
  return <section className="mt-3 overflow-hidden rounded-xl border border-line bg-white" aria-label="Register review findings">
    <div className="grid grid-cols-3 divide-x divide-line border-b border-line bg-slate-50">
      <div className="px-3 py-2.5"><div className="text-lg font-semibold tabular text-emerald-700">{counts.filed}</div><div className="text-[10px] text-slate-500">Filed</div></div>
      <div className="px-3 py-2.5"><div className="text-lg font-semibold tabular text-amber-700">{counts.review}</div><div className="text-[10px] text-slate-500">Needs review</div></div>
      <div className="px-3 py-2.5"><div className="text-lg font-semibold tabular text-red-700">{counts.broken}</div><div className="text-[10px] text-slate-500">Broken</div></div>
    </div>
    <div className="flex flex-wrap items-center gap-2 border-b border-line p-3">
      <label className="flex min-w-40 flex-1 items-center gap-2 rounded-md border border-line px-2.5 py-2"><Search size={13} className="text-slate-400"/><input value={query} onChange={(e) => { setQuery(e.target.value); setPage(0); }} className="w-full text-xs outline-none" placeholder="Search client, issue, action" /></label>
      <select value={status} onChange={(e) => { setStatus(e.target.value as typeof status); setPage(0); }} className="rounded-md border border-line bg-white px-2.5 py-2 text-xs"><option value="all">All statuses</option><option value="filed">Filed</option><option value="needs_review">Needs review</option><option value="broken">Broken</option></select>
      <button type="button" onClick={() => setSortByConfidence((value) => !value)} className="flex items-center gap-1 rounded-md border border-line px-2.5 py-2 text-xs">Confidence {sortByConfidence ? <ChevronUp size={12}/> : <ChevronDown size={12}/>}</button>
    </div>
    {visible.length ? <div className="overflow-x-auto"><table className="w-full min-w-[700px] text-left text-xs"><thead className="bg-slate-50 text-[10px] uppercase tracking-wide text-slate-500"><tr><th className="px-3 py-2">Client</th><th className="px-3 py-2">Document / classification</th><th className="px-3 py-2">Status</th><th className="px-3 py-2">Issue</th><th className="px-3 py-2">Confidence</th><th className="px-3 py-2">Suggested fix</th></tr></thead><tbody className="divide-y divide-line">{visible.map((row, index) => <tr key={`${row.client}-${row.classification}-${index}`} className="align-top"><td className="px-3 py-2.5 font-semibold text-navy">{row.client}</td><td className="px-3 py-2.5"><div className="font-medium">{row.documentType}</div><div className="mt-0.5 text-[10px] text-slate-500">{row.classification}</div></td><td className="px-3 py-2.5"><span className={`rounded-full px-2 py-1 text-[10px] font-semibold ${row.status === 'broken' ? 'bg-red-50 text-red-700' : row.status === 'needs_review' ? 'bg-amber-50 text-amber-800' : 'bg-emerald-50 text-emerald-700'}`}>{row.status.replace('_',' ')}</span></td><td className="max-w-48 px-3 py-2.5 text-slate-600">{row.issues.join(' ')}</td><td className="px-3 py-2.5 tabular">{Math.round(row.confidence * 100)}%</td><td className="max-w-56 px-3 py-2.5 text-slate-600">{row.suggestedAction}</td></tr>)}</tbody></table></div> : <div className="p-6 text-center text-xs text-slate-500">No register findings match these filters.</div>}
    <div className="flex items-center justify-between border-t border-line px-3 py-2 text-[10px] text-slate-500"><span>{filtered.length} result(s)</span><div className="flex gap-2"><button type="button" disabled={page === 0} onClick={() => setPage((value) => Math.max(0, value - 1))} className="rounded border border-line px-2 py-1 disabled:opacity-40">Previous</button><button type="button" disabled={(page + 1) * pageSize >= filtered.length} onClick={() => setPage((value) => value + 1)} className="rounded border border-line px-2 py-1 disabled:opacity-40">Next</button></div></div>
  </section>;
}
