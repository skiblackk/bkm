'use client';

import { useState } from 'react';
import { Mail, Loader2, Paperclip } from 'lucide-react';

type Props = { content: string; title: string; defaultType?: string };
export default function WorkMailHandoff({ content, title, defaultType = 'Proposal / quotation' }: Props) {
  const [open, setOpen] = useState(false);
  const [recipientName, setRecipientName] = useState('');
  const [recipientOrganisation, setRecipientOrganisation] = useState('');
  const [recipientEmail, setRecipientEmail] = useState('');
  const [documentType, setDocumentType] = useState(defaultType);
  const [instruction, setInstruction] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const submit = async () => {
    setBusy(true); setError(''); setNotice('');
    try {
      const response = await fetch('/api/assistant/handoff', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ recipientName, recipientOrganisation, recipientEmail, documentType, title, documentBody: content, instruction }) });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok && response.status !== 202) throw new Error(payload.error ?? 'Could not create the Mail draft.');
      setNotice(payload.message ?? 'Handoff queued. No email was sent.');
      if (payload.status === 'draft_created') setOpen(false);
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not create the Mail draft.'); }
    finally { setBusy(false); }
  };
  return <div className="mt-3 border-t border-line pt-3">
    {!open ? <button type="button" onClick={() => setOpen(true)} className="flex items-center gap-2 rounded-md border border-teal-200 bg-teal-50 px-3 py-2 text-[11px] font-semibold text-teal-900 hover:bg-teal-100"><Mail size={13}/>Create unsent Mail draft</button> : <div className="space-y-2 rounded-lg border border-teal-200 bg-teal-50/40 p-3">
      <div className="flex items-start gap-2 text-[10px] leading-4 text-teal-900"><Paperclip size={13} className="mt-0.5 shrink-0"/><span>The current Work document will be attached as an editable Word file. This creates a draft only; it will not send.</span></div>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        <label className="text-[10px] font-semibold text-slate-600">Recipient name<input value={recipientName} onChange={(e)=>setRecipientName(e.target.value)} maxLength={160} className="mt-1 w-full rounded border border-line bg-white px-2.5 py-2 text-xs" placeholder="Name"/></label>
        <label className="text-[10px] font-semibold text-slate-600">Recipient email<input type="email" value={recipientEmail} onChange={(e)=>setRecipientEmail(e.target.value)} maxLength={254} className="mt-1 w-full rounded border border-line bg-white px-2.5 py-2 text-xs" placeholder="name@organisation.com"/></label>
        <label className="text-[10px] font-semibold text-slate-600">Organisation (optional)<input value={recipientOrganisation} onChange={(e)=>setRecipientOrganisation(e.target.value)} maxLength={200} className="mt-1 w-full rounded border border-line bg-white px-2.5 py-2 text-xs" placeholder="Organisation"/></label>
        <label className="text-[10px] font-semibold text-slate-600">Document profile<select value={documentType} onChange={(e)=>setDocumentType(e.target.value)} className="mt-1 w-full rounded border border-line bg-white px-2.5 py-2 text-xs"><option>Proposal / quotation</option><option>Engagement letter</option><option>Request for information</option><option>Other work document</option></select></label>
      </div>
      <label className="block text-[10px] font-semibold text-slate-600">Mail instructions (optional)<textarea value={instruction} onChange={(e)=>setInstruction(e.target.value)} maxLength={2000} rows={2} className="mt-1 w-full rounded border border-line bg-white px-2.5 py-2 text-xs" placeholder="Anything the covering email should include…"/></label>
      {error && <p role="alert" className="rounded bg-red-50 px-2.5 py-2 text-[10px] text-red-800">{error}</p>}
      {notice && <p role="status" className="rounded bg-emerald-50 px-2.5 py-2 text-[10px] text-emerald-800">{notice}</p>}
      <div className="flex flex-wrap gap-2"><button type="button" disabled={busy||!recipientName.trim()||!recipientEmail.trim()} onClick={()=>void submit()} className="flex items-center gap-1.5 rounded bg-teal-700 px-3 py-2 text-[10px] font-semibold text-white disabled:opacity-50">{busy?<Loader2 size={12} className="animate-spin"/>:<Mail size={12}/>}Create draft only</button><button type="button" disabled={busy} onClick={()=>setOpen(false)} className="rounded border border-line bg-white px-3 py-2 text-[10px] font-semibold text-slate-600">Cancel</button></div>
    </div>}
    {notice && !open && <p role="status" className="mt-2 rounded bg-emerald-50 px-2.5 py-2 text-[10px] text-emerald-800">{notice}</p>}
  </div>;
}
