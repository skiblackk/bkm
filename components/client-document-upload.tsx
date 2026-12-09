'use client';
import { useEffect, useRef, useState } from 'react';
import { CheckCircle2, FileSearch, FileText, Loader2, ScanLine, Trash2, UploadCloud, X } from 'lucide-react';
import type { UploadedDocument } from '@/lib/uploaded-documents';

export default function ClientDocumentUpload({ clientId, clientName }: { clientId: string; clientName: string }) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [documents, setDocuments] = useState<UploadedDocument[]>([]);
  const [selected, setSelected] = useState<UploadedDocument | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [deleting, setDeleting] = useState('');
  const [confirmDelete, setConfirmDelete] = useState('');

  const load = async () => {
    const response = await fetch(`/api/documents?clientId=${encodeURIComponent(clientId)}`, { cache: 'no-store' });
    if (response.ok) setDocuments((await response.json()).documents);
  };

  useEffect(() => { void load(); }, [clientId]);

  const upload = async (file: File) => {
    setBusy(true); setMessage(''); setError('');
    const form = new FormData();
    form.set('file', file);
    form.set('clientId', clientId);
    form.set('clientName', clientName);
    const response = await fetch('/api/documents', { method: 'POST', body: form });
    const result = await response.json();
    if (!response.ok) setError(result.error ?? 'The upload could not be completed.');
    else {
      setMessage(`${file.name} reviewed. Check the extracted information below before using it.`);
      setSelected(result.document);
      await load();
    }
    setBusy(false);
  };

  /**
   * Remove an uploaded document. There was previously no way to delete one:
   * a file uploaded against the wrong client stayed there permanently.
   */
  const remove = async (id: string) => {
    setDeleting(id); setError(''); setMessage('');
    try {
      const response = await fetch(`/api/documents?id=${encodeURIComponent(id)}`, { method: 'DELETE' });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) { setError(result.error ?? 'The document could not be deleted.'); return; }
      if (selected?.id === id) setSelected(null);
      setConfirmDelete('');
      setMessage('Document deleted.');
      await load();
    } catch {
      setError('The document could not be deleted.');
    } finally { setDeleting(''); }
  };

  return <div className="panel p-5">
    <div className="flex items-start justify-between gap-3">
      <div>
        <div className="eyebrow">Client evidence intake</div>
        <h3 className="mt-1 text-base font-semibold">Upload documents for review</h3>
        <p className="mt-1 max-w-xl text-xs leading-5 text-slate-500">Upload a bank statement, invoice, receipt, ledger or client schedule. The server reads the file and returns extracted fields for review; nothing is posted to accounting automatically.</p>
      </div>
      <FileSearch size={18} className="text-teal-600" />
    </div>

    <input ref={inputRef} type="file" accept=".pdf,.csv,.txt,.xlsx,.xls,application/pdf,text/csv,text/plain,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel" className="hidden" onChange={(event) => { const file = event.target.files?.[0]; if (file) void upload(file); event.currentTarget.value = ''; }} />
    <button disabled={busy} onClick={() => inputRef.current?.click()} className="mt-4 flex w-full items-center justify-center gap-2 border border-dashed border-teal-300 bg-teal-50/50 px-4 py-5 text-xs font-semibold text-teal-700 hover:bg-teal-50 disabled:opacity-60">
      {busy ? <><Loader2 size={16} className="animate-spin" /> Reviewing document…</> : <><UploadCloud size={17} /> Choose PDF, CSV, TXT or Excel document</>}
    </button>

    <a href={`/portal?client=${encodeURIComponent(clientId)}`} target="_blank" rel="noreferrer" className="mt-3 block text-center text-[11px] font-semibold text-teal-700 hover:text-teal-600">
      Open the client evidence portal for {clientName} →
    </a>

    {message && <div className="mt-3 flex items-start gap-2 bg-slate-50 p-3 text-xs leading-5 text-slate-600"><ScanLine size={14} className="mt-0.5 shrink-0 text-teal-600" />{message}</div>}
    {error && <div className="mt-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">{error}</div>}

    {documents.length > 0 && <div className="mt-5 border-t border-line pt-4">
      <div className="mb-3 text-xs font-semibold">Uploaded for this client</div>
      <div className="space-y-2">{documents.map((document) => <div key={document.id} className="border border-line">
        <div className="flex items-center gap-3 p-3">
          <button onClick={() => setSelected(document)} className="flex min-w-0 flex-1 items-center gap-3 text-left hover:opacity-80">
            <FileText size={16} className="shrink-0 text-slate-400" />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-xs font-semibold">{document.filename}</span>
              <span className="block text-[10px] text-slate-400">{new Date(document.uploadedAt).toLocaleString()}</span>
            </span>
            <span className={`rounded-full px-2 py-1 text-[10px] font-semibold ${document.status === 'AI analyzed' ? 'bg-teal-50 text-teal-700' : 'bg-amber-50 text-amber-700'}`}>{document.status}</span>
          </button>
          <button
            type="button"
            aria-label={`Delete ${document.filename}`}
            title={`Delete ${document.filename}`}
            disabled={deleting === document.id}
            onClick={() => setConfirmDelete(confirmDelete === document.id ? '' : document.id)}
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-line text-slate-500 transition hover:border-red-300 hover:bg-red-50 hover:text-red-600 disabled:opacity-50"
          >
            {deleting === document.id ? <Loader2 size={13} className="animate-spin" /> : <Trash2 size={13} />}
          </button>
        </div>
        {confirmDelete === document.id && <div className="flex flex-wrap items-center justify-between gap-2 border-t border-red-100 bg-red-50/60 px-3 py-2">
          <span className="text-[11px] font-semibold text-red-800">Delete “{document.filename}” permanently?</span>
          <span className="flex items-center gap-2">
            <button onClick={() => void remove(document.id)} disabled={deleting === document.id} className="rounded bg-red-600 px-2.5 py-1 text-[11px] font-bold text-white hover:bg-red-700 disabled:opacity-50">{deleting === document.id ? 'Deleting…' : 'Delete'}</button>
            <button onClick={() => setConfirmDelete('')} className="rounded border border-line bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-600">Keep</button>
          </span>
        </div>}
      </div>)}</div>
    </div>}

    {selected && <div className="mt-4 border-t border-line pt-4">
      <div className="flex items-start justify-between gap-2">
        <div>
          <div className="text-xs font-semibold">Review result · {selected.filename}</div>
          <div className="mt-1 text-xs leading-5 text-slate-600">{selected.summary}</div>
        </div>
        <button onClick={() => setSelected(null)} aria-label="Close review" className="text-slate-400 hover:text-ink"><X size={15} /></button>
      </div>
      <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-3">{selected.keyFields.map((field) => <div key={field.label} className="bg-slate-50 p-2.5"><div className="text-[10px] uppercase tracking-[0.1em] text-slate-400">{field.label}</div><div className="mt-1 text-sm font-semibold tabular">{field.value}</div></div>)}</div>
      {selected.transactions.length > 0 && <div className="mt-3 overflow-x-auto">
        <table className="w-full min-w-[420px] text-left text-xs">
          <thead className="border-b border-line text-[10px] uppercase tracking-[0.1em] text-slate-400"><tr><th className="py-2">Date</th><th className="py-2">Description</th><th className="py-2 text-right">Amount</th></tr></thead>
          <tbody className="divide-y divide-line">{selected.transactions.slice(0, 8).map((transaction, index) => <tr key={`${transaction.date}-${index}`}><td className="py-2 tabular">{transaction.date}</td><td className="py-2">{transaction.description || '—'}</td><td className="py-2 text-right tabular">{transaction.amount}</td></tr>)}</tbody>
        </table>
      </div>}
      {selected.warnings.map((warning) => <div key={warning} className="mt-3 flex gap-2 text-xs leading-5 text-amber-700"><CheckCircle2 size={14} className="mt-0.5 shrink-0" />{warning}</div>)}
    </div>}
  </div>;
}
