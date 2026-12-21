'use client';

import { useMemo, useState } from 'react';
import { Badge } from './ui';
import AssistantDraftActions from './assistant-draft-actions';
import WorkMailHandoff from './work-mail-handoff';
import type { DocumentDraft } from '@/lib/ai/schemas';

function toContent(draft: DocumentDraft) {
  const lines = [`# ${draft.title}`, '', 'DRAFT — pending staff review'];
  if (draft.documentType) lines.push(`Document type: ${draft.documentType}`);
  if (draft.recipient.name || draft.recipient.organisation) lines.push(`Prepared for: ${[draft.recipient.name, draft.recipient.organisation].filter(Boolean).join(' · ')}`);
  if (draft.subject) lines.push(`Subject: ${draft.subject}`);
  for (const section of draft.bodySections) lines.push('', `## ${section.heading}`, '', section.body);
  const open = draft.placeholders.filter((item) => !item.resolved && !item.waived);
  const waived = draft.placeholders.filter((item) => item.waived);
  if (open.length) lines.push('', '## Unresolved inputs — TO CONFIRM', ...open.map((item) => `- ${item.label}${item.value ? `: ${item.value}` : ''}`));
  if (waived.length) lines.push('', '## Items waived for this draft', ...waived.map((item) => `- WAIVED — ${item.label}`));
  if (draft.attachmentsMentioned.length) lines.push('', '## Attachments', ...draft.attachmentsMentioned.map((item) => `- ${item}`));
  if (draft.sources.length) lines.push('', '## Public sources consulted', ...draft.sources.map((source) => `- [${source.title}](${source.url})${source.dateAccessed ? ` (accessed ${source.dateAccessed})` : ''}`));
  return lines.join('\n');
}

export default function WorkDocumentCard({ initialDraft, onChange }: { initialDraft: DocumentDraft; onChange?: (draft: DocumentDraft) => void }) {
  const [draft, setDraft] = useState(initialDraft);
  const [showSections, setShowSections] = useState(true);
  const update = (next: DocumentDraft) => { setDraft(next); onChange?.(next); };
  const content = useMemo(() => toContent(draft), [draft]);
  const openCount = draft.placeholders.filter((item) => !item.resolved && !item.waived).length;
  const resolvedCount = draft.placeholders.filter((item) => item.resolved).length;
  const waivedCount = draft.placeholders.filter((item) => item.waived).length;
  return <div className="space-y-3">
    <div className="rounded-lg border border-amber-200 bg-amber-50/60 p-3"><div className="flex flex-wrap items-center justify-between gap-2"><Badge tone="amber">AI-PREPARED · STAFF REVIEW REQUIRED</Badge><time className="text-[10px] text-slate-500">{draft.preparedAt ? new Date(draft.preparedAt).toLocaleString() : ''}</time></div>
      <label className="mt-3 block text-[10px] font-semibold text-slate-600">Document title<input value={draft.title} onChange={(e)=>update({...draft,title:e.target.value})} maxLength={240} className="mt-1 w-full rounded border border-amber-200 bg-white px-2.5 py-2 text-sm font-semibold text-navy"/></label>
      <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2"><label className="text-[10px] font-semibold text-slate-600">Client / recipient name<input value={draft.recipient.name} onChange={(e)=>update({...draft,recipient:{...draft.recipient,name:e.target.value}})} maxLength={160} className="mt-1 w-full rounded border border-line bg-white px-2.5 py-2 text-xs"/></label><label className="text-[10px] font-semibold text-slate-600">Organisation<input value={draft.recipient.organisation} onChange={(e)=>update({...draft,recipient:{...draft.recipient,organisation:e.target.value}})} maxLength={200} className="mt-1 w-full rounded border border-line bg-white px-2.5 py-2 text-xs"/></label></div>
      <label className="mt-2 block text-[10px] font-semibold text-slate-600">Subject<input value={draft.subject} onChange={(e)=>update({...draft,subject:e.target.value})} maxLength={240} className="mt-1 w-full rounded border border-line bg-white px-2.5 py-2 text-xs"/></label>
    </div>
    <section className="rounded-lg border border-line bg-white"><button type="button" aria-expanded={showSections} onClick={()=>setShowSections((v)=>!v)} className="flex w-full items-center justify-between px-3 py-2.5 text-left text-xs font-semibold text-navy">Document sections <span className="text-[10px] text-slate-400">{showSections?'Collapse':'Expand'} · {draft.bodySections.length}</span></button>{showSections && <div className="space-y-3 border-t border-line p-3">{draft.bodySections.map((section,index)=><div key={`${index}-${section.heading}`}><label className="block text-[10px] font-bold text-slate-600">Section heading<input value={section.heading} onChange={(e)=>update({...draft,bodySections:draft.bodySections.map((s,i)=>i===index?{...s,heading:e.target.value}:s)})} maxLength={200} className="mt-1 w-full rounded border border-line px-2 py-1.5 text-xs font-semibold"/></label><label className="mt-1.5 block text-[10px] font-bold text-slate-600">Section text<textarea value={section.body} onChange={(e)=>update({...draft,bodySections:draft.bodySections.map((s,i)=>i===index?{...s,body:e.target.value}:s)})} rows={Math.min(14,Math.max(4,section.body.split('\n').length+2))} maxLength={30000} className="mt-1 w-full resize-y rounded border border-line px-2.5 py-2 text-xs leading-5 text-slate-700"/></label></div>)}</div>}</section>
    {draft.placeholders.length>0 && <section className="rounded-lg border border-amber-200 bg-amber-50/40 p-3"><div className="flex flex-wrap items-center justify-between gap-2"><h3 className="text-xs font-semibold text-amber-950">Inputs to resolve or waive</h3><span className="text-[10px] text-amber-900">{openCount} open · {resolvedCount} resolved · {waivedCount} waived</span></div><div className="mt-2 space-y-2">{draft.placeholders.map((item,index)=><div key={`${index}-${item.label}`} className="rounded-md border border-amber-200 bg-white p-2.5"><div className="flex items-start justify-between gap-2"><span className="text-[11px] font-semibold text-slate-700">{item.label}</span><span className={`rounded-full px-2 py-0.5 text-[9px] font-bold uppercase ${item.resolved?'bg-emerald-50 text-emerald-800':item.waived?'bg-slate-100 text-slate-600':'bg-amber-100 text-amber-900'}`}>{item.resolved?'Resolved':item.waived?'Waived':'TO CONFIRM'}</span></div>{!item.waived && <input value={item.value ?? ''} onChange={(e)=>update({...draft,placeholders:draft.placeholders.map((p,i)=>i===index?{...p,value:e.target.value,resolved:Boolean(e.target.value.trim())}:p)})} maxLength={500} placeholder="Enter the confirmed value, or leave blank" className="mt-2 w-full rounded border border-line px-2 py-1.5 text-xs"/>}<div className="mt-2 flex flex-wrap gap-2"><button type="button" onClick={()=>update({...draft,placeholders:draft.placeholders.map((p,i)=>i===index?{...p,resolved:Boolean(p.value?.trim()),waived:false}:p)})} className="rounded border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-[10px] font-semibold text-emerald-800">Use confirmed value</button><button type="button" onClick={()=>update({...draft,placeholders:draft.placeholders.map((p,i)=>i===index?{...p,resolved:false,waived:!p.waived}:p)})} className="rounded border border-line px-2.5 py-1 text-[10px] font-semibold text-slate-600">{item.waived?'Undo waiver':'Waive for this draft'}</button></div></div>)}</div><p className="mt-2 text-[10px] leading-4 text-amber-900">A waived item is explicitly labelled in the draft and logged if you approve a final PDF. Never waive a material commercial or legal term without authority.</p></section>}
    {draft.sources.length>0 && <section className="rounded-lg border border-line bg-slate-50 p-3"><h3 className="text-xs font-semibold text-navy">Public sources</h3><ul className="mt-1 space-y-1">{draft.sources.map((source,i)=><li key={`${source.url}-${i}`} className="text-[10px]"><a href={source.url} rel="noreferrer" target="_blank" className="font-semibold text-teal-800 underline">{source.title}</a> <span className="text-slate-500">· {source.url} · accessed {source.dateAccessed||'date not recorded'}</span></li>)}</ul></section>}
    {draft.emailContent && <details className="rounded-lg border border-line bg-white p-3"><summary className="cursor-pointer text-xs font-semibold text-navy">Suggested covering email</summary><div className="mt-2 text-xs leading-5 text-slate-600"><p className="font-semibold">{draft.emailContent.subject}</p><ul className="list-disc pl-4">{draft.emailContent.keyPoints.map((line,i)=><li key={`k${i}`}>{line}</li>)}{draft.emailContent.requestedActions.map((line,i)=><li key={`a${i}`}>{line}</li>)}</ul></div></details>}
    <AssistantDraftActions content={content} unresolvedPlaceholderCount={openCount} />
    <WorkMailHandoff content={content} title={draft.title} defaultType={draft.documentType} />
  </div>;
}
