import { NextResponse } from 'next/server';
import { createTask, getSnapshot, updateTask } from '@/lib/data-access';
import { z } from 'zod';
import { appendMessages, ownsConversation, recentHistory, startConversation } from '@/lib/conversations';
import { hasPermission, requirePermission } from '@/lib/auth';
import { askCeoCopilot, getWorkDocumentProfile } from '@/lib/ceo-copilot';
import { hasSupabaseConfiguration } from '@/lib/runtime-mode';
import { getUploadedDocument } from '@/lib/uploaded-documents';
import { answerDocumentQuestion } from '@/lib/document-analysis';
import { memoryContext } from '@/lib/ai/memories';
import { researchPublicWeb, wantsPublicResearch } from '@/lib/assistant-web-search';
import type { WebSource } from '@/lib/ceo-copilot';

const schema = z.object({
  question: z.string().min(2).max(2000),
  documentId: z.string().min(1).max(64).optional(),
  conversationId: z.preprocess(
    (value) => (value === null || value === '' ? undefined : value),
    z.string().uuid().optional(),
  ),
});

async function findRequestedTask(question: string) {
  const lower = question.toLowerCase();
  return (await getSnapshot()).tasks.find((task) => task.title.toLowerCase().split(/\s+/).filter((word) => word.length > 4).some((word) => lower.includes(word)));
}

export async function POST(request: Request) {
  try {
    if (!hasSupabaseConfiguration) return NextResponse.json({ error: 'The production Supabase repository is not configured.' }, { status: 503 });
    const session = await requirePermission('use_assistant');
    const { question, documentId, conversationId: incomingId } = schema.parse(await request.json());
    const lower = question.toLowerCase();

    // Every answer is written down, whichever branch produces it, so leaving the
    // panel no longer discards the conversation. A storage problem must never
    // withhold the answer itself, so failures here are logged and ignored.
    let conversationId = incomingId ?? null;
    if (conversationId && !(await ownsConversation(session.account, conversationId, 'assistant'))) {
      return NextResponse.json({ error: 'That conversation is not available to this account.' }, { status: 404 });
    }
    if (!conversationId) conversationId = await startConversation(session.account, 'assistant', question);
    const memory = conversationId ? await recentHistory(session.account, conversationId, 'assistant', 10) : [];
    const staffMemoryText = await memoryContext(session.account, 'work');
    const contextMemory = [
      ...(staffMemoryText ? [{ role: 'assistant' as const, content: `Saved staff memory (preferences/context; not a source of business facts):\n${staffMemoryText}` }] : []),
      ...memory,
    ];
    const remember = async (answer: string, metadata?: Record<string, unknown> | null) => {
      if (!conversationId) return;
      await appendMessages(conversationId, [
        { role: 'user', content: question },
        { role: 'assistant', content: answer, metadata: metadata ?? null },
      ]);
    };

    // A question about an uploaded file is answered from that file, not from
    // company records. The figures are computed server-side.
    if (documentId) {
      const document = await getUploadedDocument(documentId, session.account);
      if (!document) return NextResponse.json({ error: 'That document is no longer available. Upload it again and ask in the same conversation.' }, { status: 404 });
      const result = await answerDocumentQuestion({ filename: document.filename, text: document.extractedText, grid: document.grid, warnings: document.warnings }, question, contextMemory);
      await remember(result.answer, { tool: 'document_analysis' });
      return NextResponse.json({
        conversationId,
        answer: result.answer,
        tool: 'document_analysis',
        recordCount: result.analysis.ledger.length,
        evidence: result.analysis.warnings.slice(0, 3),
        model: result.model,
        computed: result.computed,
        analysis: { kind: result.analysis.kind, currency: result.analysis.currency, totals: result.analysis.statements.totals, statements: result.analysis.statements, diagnostics: result.analysis.diagnostics },
        source: `uploaded document ${document.filename}`,
      });
    }
    if (/(create|add|make|open)\s+(a\s+)?task/.test(lower)) {
      if (!hasPermission(session, 'manage_tasks')) throw new Error('Task-management permission is required for assistant task creation.');
      const title = question.replace(/.*?(?:create|add|make|open)\s+(?:a\s+)?task\s*(?:to|for|called|named)?\s*/i, '').trim().replace(/[.?!]+$/, '') || 'Follow up on requested work';
      const snapshot = await createTask({ title });
      await remember(`I created “${title}” in the task register as Not Started. It is ready for assignment and review.`, { tool: 'create_task' });
      return NextResponse.json({ conversationId, answer: `I created “${title}” in the task register as Not Started. It is ready for assignment and review.`, tool: 'create_task', recordCount: snapshot.tasks.length, source: 'assistant action' });
    }
    if (/(mark|set|move|change).*\s(complete|completed|done)/.test(lower)) {
      if (!hasPermission(session, 'manage_tasks')) throw new Error('Task-management permission is required for assistant task updates.');
      const task = await findRequestedTask(question);
      if (!task) return NextResponse.json({ answer: 'I could not identify the task to mark complete. Include a distinctive part of its title.', tool: 'task_action_needs_clarification', recordCount: 0, source: 'assistant action' });
      const snapshot = await updateTask(task.id, { status: 'Completed' });
      await remember(`I marked “${task.title}” as Completed in the task register.`, { tool: 'complete_task' });
      return NextResponse.json({ conversationId, answer: `I marked “${task.title}” as Completed in the task register.`, tool: 'complete_task', recordCount: snapshot?.tasks.length ?? 0, source: 'assistant action' });
    }
    // Module F — run server-side public web research for questions that ask
    // about external information, then hand the model the real sources to cite.
    // A missing/unconfigured provider degrades to the non-search path with an
    // honest message; it never fabricates sources.
    let webSources: WebSource[] | null = null;
    let researchNote: string | null = null;
    if (wantsPublicResearch(question)) {
      const research = await researchPublicWeb(question);
      webSources = research?.results ?? null;
      if (!webSources) {
        researchNote = 'The user asked for public/web research, but no public search provider is configured right now. Do not claim you searched the web or invented sources; say web search is unavailable and mark public facts as needing verification.';
      }
    }

    const result = await askCeoCopilot(question, session, researchNote ? [{ role: 'assistant' as const, content: researchNote }, ...contextMemory] : contextMemory, 0, false, webSources);
    const documentProfile = getWorkDocumentProfile(question);
    const tool = documentProfile ? 'work_document_draft' : 'live_grounded_copilot';
    await remember(result.answer, { tool, evidence: result.evidence, actions: result.actions, needsData: result.needsData, model: result.model, documentDraft: result.documentDraft ?? null });
    return NextResponse.json({ conversationId, ...result, tool, recordCount: result.evidence.length, webSources: webSources ?? [], source: webSources ? `live model ${result.model} + ${webSources.length} public sources` : `live model ${result.model}` });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Assistant could not complete the request.';
    // Configuration and provider failures must be visible, never masked by a
    // canned answer that looks like a live one.
    const status = /not configured|HTTP 4|HTTP 5/i.test(message) ? 503 : 400;
    return NextResponse.json({ error: message, configured: status !== 503 }, { status });
  }
}
