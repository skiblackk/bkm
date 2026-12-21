'use client';

import { useRef, useState } from 'react';
import { CheckCircle2, Download, FileText, Loader2, Upload } from 'lucide-react';

function safeFilename(content: string) {
  const first = content.split(/\r?\n/).map((line) => line.trim()).find(Boolean) ?? 'BKM-DRAFT';
  return first.replace(/^#+\s*/, '').replace(/[^a-z0-9]+/gi, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'BKM-DRAFT';
}

function saveBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

export default function AssistantDraftActions({ content, unresolvedPlaceholderCount = (content.match(/TO CONFIRM/gi) ?? []).length }: { content: string; unresolvedPlaceholderCount?: number }) {
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState<'word' | 'pdf' | null>(null);
  const [notice, setNotice] = useState('');
  const [waiveUnresolved, setWaiveUnresolved] = useState(false);

  const downloadWord = async () => {
    setBusy('word'); setNotice('');
    try {
      const response = await fetch('/api/assistant/document-export', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content, format: 'docx', filename: safeFilename(content) }),
      });
      if (!response.ok) {
        const error = await response.json().catch(() => ({}));
        throw new Error(error.error ?? 'The Word draft could not be created.');
      }
      saveBlob(await response.blob(), `${safeFilename(content)}-DRAFT.docx`);
      setNotice('Editable Word draft downloaded. Edit it, save it, then upload the edited .docx below.');
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'The Word draft could not be created.');
    } finally { setBusy(null); }
  };

  const chooseFile = (selected: File | null) => {
    if (!selected) { setFile(null); return; }
    if (!selected.name.toLowerCase().endsWith('.docx')) { setFile(null); setNotice('Please choose the edited Word file (.docx).'); return; }
    if (selected.size > 20 * 1024 * 1024) { setFile(null); setNotice('The Word file must be under 20 MB.'); return; }
    setFile(selected); setNotice('');
  };

  const approveAndCreatePdf = async () => {
    if (!file || busy) return;
    if (unresolvedPlaceholderCount > 0 && !waiveUnresolved) { setNotice('Resolve every TO CONFIRM item in the edited file, or explicitly authorize a waiver before final PDF export.'); return; }
    if (!window.confirm('Approve this edited Word file and create its PDF? This action is for issuing the client document.')) return;
    setBusy('pdf'); setNotice('');
    try {
      const form = new FormData();
      form.set('file', file);
      form.set('approved', 'true');
      form.set('waiveUnresolved', waiveUnresolved ? 'true' : 'false');
      const response = await fetch('/api/assistant/document-export', { method: 'POST', body: form });
      if (!response.ok) {
        const error = await response.json().catch(() => ({}));
        throw new Error(error.error ?? 'The PDF could not be created.');
      }
      saveBlob(await response.blob(), `${safeFilename(content)}-APPROVED.pdf`);
      setNotice('Approved PDF downloaded from the edited Word file.');
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'The PDF could not be created.');
    } finally { setBusy(null); }
  };

  return (
    <div className="mt-3 rounded-lg border border-teal-100 bg-teal-50/40 p-3">
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" onClick={() => void downloadWord()} disabled={Boolean(busy)} className="flex items-center gap-1.5 rounded-md bg-teal-700 px-3 py-2 text-xs font-semibold text-white disabled:opacity-60">
          {busy === 'word' ? <Loader2 size={13} className="animate-spin" /> : <Download size={13} />}
          Download editable Word draft
        </button>
        <input ref={input} type="file" accept=".docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document" className="hidden" onChange={(event) => { chooseFile(event.currentTarget.files?.[0] ?? null); event.currentTarget.value = ''; }} />
        <button type="button" onClick={() => input.current?.click()} disabled={Boolean(busy)} className="flex items-center gap-1.5 rounded-md border border-teal-200 bg-white px-3 py-2 text-xs font-semibold text-teal-800 disabled:opacity-60">
          <Upload size={13} /> Choose edited Word file
        </button>
        {file && <span className="flex max-w-full items-center gap-1 text-[11px] text-slate-600"><FileText size={12} className="shrink-0" /><span className="truncate">{file.name}</span></span>}
        {file && unresolvedPlaceholderCount > 0 && <label className="flex w-full items-start gap-2 rounded border border-amber-200 bg-amber-50 p-2 text-[10px] leading-4 text-amber-900"><input type="checkbox" checked={waiveUnresolved} onChange={(e)=>setWaiveUnresolved(e.target.checked)} className="mt-0.5"/><span>I have reviewed the uploaded file and am authorized to waive its remaining {unresolvedPlaceholderCount} unresolved item{unresolvedPlaceholderCount===1?'':'s'}.</span></label>}
        <button type="button" onClick={() => void approveAndCreatePdf()} disabled={!file || Boolean(busy) || (unresolvedPlaceholderCount>0&&!waiveUnresolved)} className="flex items-center gap-1.5 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-900 disabled:opacity-50">
          {busy === 'pdf' ? <Loader2 size={13} className="animate-spin" /> : <CheckCircle2 size={13} />}
          Approve edited file & create PDF
        </button>
      </div>
      <p className="mt-2 text-[10px] leading-4 text-slate-500">The PDF is made from the edited file you upload, only after you approve it. Approval requires document-issuing permission.</p>
      {notice && <p role="status" className="mt-2 text-[11px] leading-4 text-teal-800">{notice}</p>}
    </div>
  );
}
