'use client';

import { useEffect, useState } from 'react';
import { Brain, Loader2, Plus, Trash2 } from 'lucide-react';

type Memory = { id: string; assistant: string; label: string; content: string; updated_at: string };
export default function AssistantMemories({ assistant }: { assistant: 'work' | 'mail' | 'register' | 'copilot' }) {
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<Memory[]>([]);
  const [label, setLabel] = useState('');
  const [content, setContent] = useState('');
  const [scope, setScope] = useState<'shared' | 'work' | 'mail' | 'register' | 'copilot'>(assistant);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const load = async () => {
    const response = await fetch(`/api/ai/memories?assistant=${assistant}`, { cache: 'no-store' });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload.error ?? 'Memories could not be loaded.');
    setItems(payload.memories ?? []);
  };
  useEffect(() => { if (open) void load().catch((caught) => setError(caught instanceof Error ? caught.message : 'Memories could not be loaded.')); }, [open, assistant]);
  const save = async () => {
    if (!label.trim() || !content.trim()) return;
    setBusy(true); setError('');
    try {
      const response = await fetch('/api/ai/memories', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ assistant: scope, label, content }) });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error ?? 'Memory could not be saved.');
      setLabel(''); setContent(''); await load();
    } catch (caught) { setError(caught instanceof Error ? caught.message : 'Memory could not be saved.'); }
    finally { setBusy(false); }
  };
  const remove = async (id: string) => {
    const response = await fetch(`/api/ai/memories?id=${encodeURIComponent(id)}`, { method: 'DELETE' });
    if (!response.ok) { const payload = await response.json().catch(() => ({})); setError(payload.error ?? 'Memory could not be removed.'); return; }
    setItems((current) => current.filter((item) => item.id !== id));
  };
  return <section className="rounded-lg border border-line bg-white">
    <button type="button" aria-expanded={open} onClick={() => setOpen((value) => !value)} className="flex w-full items-center gap-2 px-3 py-2 text-left"><Brain size={13} className="text-navy"/><span className="text-[11px] font-semibold text-navy">Assistant memories</span><span className="text-[10px] text-slate-400">Saved context you can reuse</span><span className="ml-auto text-[10px] font-semibold text-teal-700">{open ? 'Hide' : 'Manage'}</span></button>
    {open && <div className="space-y-3 border-t border-line p-3">
      <p className="text-[10px] leading-4 text-slate-500">Add stable preferences or facts you want remembered across conversations. Memories are private to your account and can be edited by replacing a label or deleted at any time.</p>
      {items.length > 0 && <ul className="space-y-2">{items.map((item) => <li key={item.id} className="flex items-start gap-2 rounded-md bg-slate-50 p-2"><div className="min-w-0 flex-1"><div className="text-[10px] font-semibold text-navy">{item.label}{item.assistant === 'shared' ? ' · shared' : ''}</div><div className="mt-0.5 whitespace-pre-wrap text-[10px] leading-4 text-slate-600">{item.content}</div></div><button type="button" aria-label={`Delete memory ${item.label}`} onClick={() => void remove(item.id)} className="shrink-0 rounded p-1 text-slate-400 hover:bg-red-50 hover:text-red-700"><Trash2 size={12}/></button></li>)}</ul>}
      <div className="grid gap-2 sm:grid-cols-[150px_1fr]">
        <select aria-label="Memory scope" value={scope} onChange={(e) => setScope(e.target.value as typeof scope)} className="rounded-md border border-line bg-white px-2 py-2 text-[10px]"><option value="shared">All assistants</option><option value={assistant}>{assistant} only</option></select>
        <input value={label} onChange={(e) => setLabel(e.target.value)} maxLength={80} placeholder="Memory label (e.g. preferred tone)" className="rounded-md border border-line px-2 py-2 text-[10px] outline-none focus:border-teal-400" />
      </div>
      <textarea value={content} onChange={(e) => setContent(e.target.value)} maxLength={2000} rows={2} placeholder="What should the assistant remember?" className="w-full resize-y rounded-md border border-line px-2 py-2 text-[10px] outline-none focus:border-teal-400" />
      <div className="flex items-center justify-between"><span className="text-[9px] text-slate-400">Shared memories can be added from any assistant panel.</span><button type="button" disabled={busy || !label.trim() || !content.trim()} onClick={() => void save()} className="flex items-center gap-1 rounded-md bg-navy px-2.5 py-1.5 text-[10px] font-semibold text-white disabled:opacity-40">{busy ? <Loader2 size={11} className="animate-spin"/> : <Plus size={11}/>} Save memory</button></div>
      {error && <p role="alert" className="text-[10px] text-red-700">{error}</p>}
    </div>}
  </section>;
}
