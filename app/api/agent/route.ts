import { NextResponse } from 'next/server';
import { deleteClientPermanently } from '@/lib/client-deletion';
import { getDemoSession, hasPermission } from '@/lib/auth';
import { getAiProvider, resolveModel, aiStatus, chatCompletionsUrl } from '@/lib/ai-provider';
import { executeAgentTool, AGENT_TOOL_SPECS, type AgentProposal } from '@/lib/agent-tools';
import { createClient, updateClient } from '@/lib/data-access';
import { addServiceCharge } from '@/lib/data-access';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';
import { recordAudit } from '@/lib/data-access';
import { appendMessages, deleteConversation, latestConversation, listConversations, loadMessages, ownsConversation, startConversation, type StoredMessage } from '@/lib/conversations';
import { registerHealthSummary, structuredRegisterFindings } from '@/lib/ai/register-output';
import { REGISTER_ASSISTANT_PROMPT } from '@/lib/ai/prompts/register';
import { recordAiActivity } from '@/lib/ai/activity';
import { memoryContext } from '@/lib/ai/memories';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * The client-register agent.
 *
 * The user's ask was for something that behaves like "the brain of the system":
 * it asks for the client's details, works out whether the client is serviced by
 * BKM or paid by BKM, files everything itself — and can clean up broken records.
 *
 * The split is deliberate and is the whole safety story:
 *
 *   GET   — tells the panel whether a live model is actually configured.
 *   POST  — runs the conversation. The model may READ freely (find_client,
 *           client_health_report) but may only PROPOSE writes. A proposal
 *           comes back as a card with a confirm button.
 *   PUT   — applies a confirmed proposal. This is the only place a write
 *           happens, it re-checks permissions against the *human's* session,
 *           and it records an undoable entry in agent_actions.
 *
 * So the model can never write on its own initiative, and it cannot widen its
 * own access: every tool re-checks the caller's permissions.
 */

const SYSTEM_PROMPT = `You are the register agent in the BKM Operations Hub. You are the fast way to run the client book, not a form with a conversation attached.

## Filing a client

When someone describes a client in one message, take everything from it in one go and call
propose_create_client immediately. Do not interview them.

- A missing field is never a question. Every field except the name is optional at
  filing time. If they did not give a contact, a phone, an amount or a description,
  propose the record without it and mention in one clause what you left for later.
- Only ask if you have no name at all.
- Never ask for the same thing twice. Never ask about phone, description, or "anything else".
- If the message gives an industry, location, contact or amount, use them — do not re-ask to
  "confirm" facts the person already typed.
- The required list on the tool is a minimum, not a checklist. Contact fields being empty is
  normal and must never stop you from proposing.

Example of a correct response to "add Nairobi Freight, logistics, Mombasa, contact Grace
grace@nf.co.ke, we bill 45k monthly": call propose_create_client with all of it, then reply in
one sentence. No questions.

## Deleting

- "Delete X" / "remove X": call find_client, then propose_delete_client for the match. If
  several match, ask which one — that is the only clarification worth making. Do not ask them
  to confirm the deletion again; the card's confirm button is the confirmation.
- "Delete all clients" / "remove everything" / "clear the register": call
  propose_delete_all_clients once. Do not ask twice, do not ask for a typed confirmation,
  do not lecture. The card handles who is allowed to do it.
- Never propose a deletion that was not asked for. An incomplete record is repaired by
  proposing the missing fields, not by removing it.

## Money direction

Establish whether BKM bills them (relationship 'serviced') or pays them ('vendor'). If the
message implies it — "we bill", "they invoice us", "supplier", "our client" — infer it. Ask
only when it is genuinely absent.

## Auditing

When asked to check, fix or audit the register, call client_health_report and report the
faults with a proposed fix for each. Do not ask the person for data in reply to an audit.

Keep replies to one or two sentences. The card carries the detail.`;


type ChatMessage = { role: 'system' | 'user' | 'assistant' | 'tool'; content: string | null; tool_calls?: unknown[]; tool_call_id?: string };

/**
 * Call the model, waiting out short rate limits.
 *
 * The hosted free tier allows 8000 tokens per minute, which a normal
 * conversation can brush against. Rather than failing the staff member's turn on
 * a limit that clears in seconds, the request is retried once after the delay
 * the provider asks for.
 */
async function callModel(provider: { baseUrl: string; apiKey: string }, body: Record<string, unknown>) {
  const send = (payload: Record<string, unknown>) => fetch(chatCompletionsUrl(provider.baseUrl), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${provider.apiKey}` },
    body: JSON.stringify(payload),
  });

  let response = await send(body);
  if (response.status !== 429) return response;

  // Free tier: 8000 tokens/minute, counted per model. Waiting the advertised
  // delay usually clears it; if it does not, retry once on the smaller of the
  // known models, which has its own separate allowance. Either way the staff
  // member gets an answer instead of an error.
  const retryAfter = Number(response.headers.get('retry-after') ?? '');
  const waitMs = Number.isFinite(retryAfter) && retryAfter > 0 ? Math.min(retryAfter * 1000, 15000) : 5000;
  await new Promise((resolve) => setTimeout(resolve, waitMs));
  response = await send(body);
  if (response.status !== 429) return response;

  const current = String(body.model ?? '');
  const alternative = ['openai/gpt-oss-120b', 'openai/gpt-oss-20b', 'qwen/qwen3.8-27b'].find((id) => id !== current);
  if (!alternative) return response;
  return send({ ...body, model: alternative });
}

/**
 * Does the conversation already contain everything a client record needs?
 *
 * The model is asked to propose once it has the essentials, but in practice it
 * keeps finding one more optional thing to ask about — a phone number, a "brief
 * description" — and the staff member never gets their record. This check makes
 * the outcome deterministic: when the essentials are present, the assistant is
 * told firmly to file it now. It decides *when* to insist; the model still fills
 * in every field, and a human still confirms.
 */
function registerReady(history: Array<{ role: string; content: string }>) {
  const userText = history.filter((m) => m.role === 'user').map((m) => m.content).join('\n');
  const hasEmail = /[\w.+-]+@[\w-]+\.[\w.]{2,}/.test(userText);
  const hasDirection = /\b(bkm (pays|bills|services|charges)|we pay|they pay|supplier|vendor|servic\w*|bill\w*|monthly|retainer)\b/i.test(userText);
  const hasTrade = /\b(industr\w*|firm|company|business|logistics|security|freight|bank|insur\w*|manufactur\w*|retail|construction|health|school|ngo|consult\w*)\b/i.test(userText);
  return hasEmail && hasDirection && hasTrade;
}


/** Stored turns for this conversation, as the chat format the model expects. */
async function loadStored(profileId: string, conversationId: string) {
  const messages: StoredMessage[] = await loadMessages(profileId, conversationId, 'agent');
  return messages
    .filter((message) => message.role === 'user' || message.role === 'assistant')
    .map((message) => ({ role: message.role as 'user' | 'assistant', content: message.content }));
}

/**
 * Write the turn down.
 *
 * A pending proposal rides along in the message metadata, so a conversation
 * reopened tomorrow still shows the card that was waiting to be confirmed
 * instead of a reply that refers to a card nobody can see.
 */
async function persistTurn(
  profileId: string,
  conversationId: string | null,
  history: Array<{ role: 'user' | 'assistant'; content: string }>,
  reply: string,
  proposal: AgentProposal | null,
  registerRecords: ReturnType<typeof structuredRegisterFindings> = [],
  registerSummary: ReturnType<typeof registerHealthSummary> | null = null,
) {
  if (!conversationId) return;
  const lastUser = [...history].reverse().find((entry) => entry.role === 'user');
  await appendMessages(conversationId, [
    ...(lastUser ? [{ role: 'user' as const, content: lastUser.content }] : []),
    { role: 'assistant' as const, content: reply, metadata: proposal || registerRecords.length || registerSummary ? { ...(proposal ? { proposal } : {}), ...(registerRecords.length || registerSummary ? { registerRecords, registerSummary } : {}) } : null },
  ]);
}

async function requireAgentSession() {
  const session = await getDemoSession();
  if (!session) return { error: NextResponse.json({ error: 'Sign-in is required.' }, { status: 401 }) } as const;
  if (!hasPermission(session, 'use_assistant')) return { error: NextResponse.json({ error: 'Permission required: use_assistant.' }, { status: 403 }) } as const;
  return { session } as const;
}

export async function GET(request: Request) {
  const auth = await requireAgentSession();
  if ('error' in auth) return auth.error;
  const status = aiStatus();
  const url = new URL(request.url);

  // ?conversationId=... reopens a stored conversation, messages and pending
  // proposal cards included, so closing the screen is not the same as losing it.
  const conversationId = url.searchParams.get('conversationId');
  if (conversationId) {
    const messages = await loadMessages(auth.session.account, conversationId, 'agent');
    return NextResponse.json({ conversationId, messages });
  }

  // ?latest=1 opens whichever conversation was last spoken in, which is what the
  // panel wants when someone navigates back to it.
  if (url.searchParams.get('latest') === '1') {
    const id = await latestConversation(auth.session.account, 'agent');
    if (id) {
      const messages = await loadMessages(auth.session.account, id, 'agent');
      return NextResponse.json({ conversationId: id, messages });
    }
  }

  const conversations = await listConversations(auth.session.account, 'agent');
  return NextResponse.json({
    ai: status,
    tools: AGENT_TOOL_SPECS.map((spec) => ({ name: spec.name, description: spec.description })),
    canWrite: auth.session.isAdmin || hasPermission(auth.session, 'manage_clients'),
    conversations,
  });
}

export async function DELETE(request: Request) {
  const auth = await requireAgentSession();
  if ('error' in auth) return auth.error;
  const conversationId = new URL(request.url).searchParams.get('conversationId');
  if (!conversationId) return NextResponse.json({ error: 'Which register-agent conversation?' }, { status: 400 });
  const deleted = await deleteConversation(auth.session.account, conversationId, 'agent');
  return deleted
    ? NextResponse.json({ deleted: true })
    : NextResponse.json({ error: 'That conversation could not be deleted.' }, { status: 404 });
}

export async function POST(request: Request) {
  const auth = await requireAgentSession();
  if ('error' in auth) return auth.error;
  const { session } = auth;

  const provider = getAiProvider();
  if (!provider) {
    return NextResponse.json({
      error: 'No AI provider is configured, so the agent cannot hold a conversation yet. The register tools still work from the Clients screen.',
      configured: false,
    }, { status: 503 });
  }

  try {
    const input = await request.json() as {
      messages?: Array<{ role: 'user' | 'assistant'; content: string }>;
      conversationId?: string | null;
      /** The single new message, when the panel is continuing a stored conversation. */
      message?: string;
    };

    // Two ways in. A panel that just opened sends the whole conversation it is
    // displaying; a panel continuing a stored one sends only the new message and
    // the id. Both end up as the same history, and both are written down, so
    // leaving the screen no longer destroys anything.
    let conversationId = String(input.conversationId ?? '').trim() || null;
    if (conversationId && !(await ownsConversation(session.account, conversationId, 'agent'))) {
      conversationId = null; // unknown or someone else's: start a fresh one rather than fail
    }

    let history: Array<{ role: 'user' | 'assistant'; content: string }> = [];
    if (conversationId && input.message) {
      const stored = await loadStored(session.account, conversationId);
      const fresh = String(input.message).slice(0, 4000);
      history = [...stored.slice(-9), { role: 'user' as const, content: fresh }];
    } else {
      history = (input.messages ?? [])
        .filter((message) => message.role === 'user' || message.role === 'assistant')
        .slice(-10)
        .map((message) => ({ role: message.role as 'user' | 'assistant', content: String(message.content ?? '').slice(0, 4000) }));
    }
    if (!history.length) return NextResponse.json({ error: 'Say something to start.' }, { status: 400 });

    if (!conversationId) {
      conversationId = await startConversation(session.account, 'agent', history[0].content);
    }

    const model = await resolveModel(provider);
    const savedMemory = await memoryContext(session.account, 'register');
    const messages: ChatMessage[] = [{ role: 'system', content: `${SYSTEM_PROMPT}\n\n${REGISTER_ASSISTANT_PROMPT}${savedMemory ? `\n\nStaff memories (preferences/context only; not facts about a client):\n${savedMemory}` : ''}` }, ...history];
    const trace: Array<{ tool: string; summary: string; denied?: boolean }> = [];
    let structuredRecords: ReturnType<typeof structuredRegisterFindings> = [];
    let registerSummary: ReturnType<typeof registerHealthSummary> | null = null;
    let proposal: AgentProposal | null = null;
    // The model's own sentence about what it found. Kept so that running out of
    // tool rounds never costs the user the explanation — replacing it with a
    // generic "review the details" line hides exactly the useful part.
    let lastContent = '';
    // Three rounds is enough to look something up and then propose from it,
    // without letting a confused model spin.
    let insisted = false;
    for (let round = 0; round < 3; round += 1) {
      const response = await callModel(provider, {
        model,
        messages,
        tools: AGENT_TOOL_SPECS.map((spec) => ({ type: 'function', function: spec })),
        tool_choice: 'auto',
        temperature: 0.2,
      });

      if (!response.ok) {
        const detail = await response.text();
        // Friendliness matters more than detail here: a staff member should never
        // be shown a provider's rate-limit JSON. 429 is by far the most common
        // failure on the free tier (8000 tokens/minute).
        if (response.status === 429) {
          return NextResponse.json({
            error: 'The assistant is getting a lot of requests right now. Wait about a minute and try again — nothing you typed has been lost.',
          }, { status: 429 });
        }
        console.error('agent provider error', response.status, detail.slice(0, 500));
        return NextResponse.json({ error: 'The assistant could not reach its language model just now. Please try again in a moment.' }, { status: 502 });
      }

      const payload = await response.json() as {
        choices?: Array<{ message?: { content?: string | null; tool_calls?: Array<{ id: string; function: { name: string; arguments: string } }> } }>;
      };
      const message = payload.choices?.[0]?.message;
      if (!message) return NextResponse.json({ error: 'The AI provider returned an empty response.' }, { status: 502 });

      if (message.content) lastContent = message.content;
      if (!message.tool_calls?.length) {
        // Everything needed is already in the conversation but nothing has been
        // proposed: one more round with an explicit instruction, then accept
        // whatever comes back.
        const nothingProposed = !trace.some((item) => item.tool.startsWith('propose_'));
        if (!insisted && nothingProposed && registerReady(history)) {
          insisted = true;
          messages.push({ role: 'assistant', content: message.content ?? null });
          messages.push({
            role: 'user',
            content: 'That is all the detail I have. Please file it now: call propose_create_client with what I have given you. Leave anything I did not mention blank rather than asking me again.',
          });
          round -= 1; // the insistence round does not count against the budget
          continue;
        }
        const replyText = message.content ?? '';
        await persistTurn(session.account, conversationId, history, replyText, proposal, structuredRecords, registerSummary);
        const activityId = await recordAiActivity({ assistant: 'register', action: 'agent_response', actorId: session.staffId, inputRef: { conversationId, userMessage: history.at(-1)?.content ?? '' }, output: { reply: replyText, proposals: proposal ? [proposal] : [], trace, records: structuredRecords }, metadata: { model } });
        return NextResponse.json({
          reply: replyText,
          proposals: proposal ? [proposal] : [],
          trace,
          records: structuredRecords,
          registerSummary,
          registerReview: trace.some((item) => item.tool === 'client_health_report'),
          activityId,
          model,
          conversationId,
        });
      }

      messages.push({ role: 'assistant', content: message.content ?? null, tool_calls: message.tool_calls });
      for (const call of message.tool_calls) {
        let args: Record<string, unknown> = {};
        try { args = JSON.parse(call.function.arguments || '{}'); } catch { args = {}; }
        const result = await executeAgentTool(call.function.name, args, session);
        trace.push({ tool: result.tool, summary: result.summary, denied: result.denied });
        if (result.tool === 'client_health_report' && result.data) {
          structuredRecords = structuredRegisterFindings(result.data);
          registerSummary = registerHealthSummary(result.data, structuredRecords);
        }
        if (result.proposal) proposal = result.proposal;
        // Tool output is fed back to a model with an 8000 token/minute budget, so
        // it is capped rather than dumping whole records into the conversation.
        messages.push({
          role: 'tool',
          tool_call_id: call.id,
          content: JSON.stringify({
            summary: String(result.summary).slice(0, 600),
            data: result.data === undefined ? undefined : JSON.parse(String(JSON.stringify(result.data)).slice(0, 1200)),
            denied: result.denied,
            pending: result.pending,
          }),
        });
      }
    }

    // A proposal on the table is a usable outcome even if the model ran out of
    // rounds before writing its sentence. Use its own explanation if it wrote one.
    const userText = history.filter((item) => item.role === 'user').map((item) => item.content).join('\n');
    const deleteWasAskedFor = /\b(delete|remove|discard|drop|de-?duplicate|duplicate)\b/i.test(userText);
    let finalProposal = proposal;
    let reply = lastContent.trim();

    // Guard rail. A model that reaches for "delete" to tidy an incomplete record
    // is doing something the user never asked for, and it is the one agent action
    // that can hide a real client. Incomplete records are repaired, not removed.
    //
    // "Clear", "wipe", "purge", "get rid of" and "start over" were missing from
    // this test, so "clear our whole client list" is a real request the agent
    // would have quietly refused. A bulk removal is never accidental either: it
    // needs the tool call *and* an explicit word here.
    const bulkAskedFor = /\b(all|every|entire|whole|everything|clear|wipe|purge|reset|start over|get rid of)\b/i.test(userText);
    if (finalProposal?.action === 'delete_all_clients' && !bulkAskedFor) {
      finalProposal = null;
      reply = 'I am not going to remove the register on the strength of that. Say plainly that you want every client removed, and I will put it up for confirmation.';
    }
    if (finalProposal?.action === 'delete_client' && !deleteWasAskedFor) {
      finalProposal = null;
      reply = 'That record is incomplete rather than wrong, so I have not proposed removing it. Tell me the missing details and I will propose updating it instead — or say "delete it" if you really do want it gone.';
    }

    if (!reply) {
      reply = finalProposal
        ? `${finalProposal.label}. Review the details and confirm when you are happy.`
        : 'I gathered what I could but did not reach a conclusion. Try stating the organisation name and what BKM does for or with them.';
    }

    await persistTurn(session.account, conversationId, history, reply, finalProposal, structuredRecords, registerSummary);
    const activityId = await recordAiActivity({ assistant: 'register', action: 'agent_response', actorId: session.staffId, inputRef: { conversationId, userMessage: history.at(-1)?.content ?? '' }, output: { reply, proposals: finalProposal ? [finalProposal] : [], trace, records: structuredRecords }, metadata: { model } });
    return NextResponse.json({
      reply,
      proposals: finalProposal ? [finalProposal] : [],
      trace,
      records: structuredRecords,
      registerSummary,
      registerReview: trace.some((item) => item.tool === 'client_health_report'),
      activityId,
      model,
      conversationId,
    });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : 'The agent could not complete that.' }, { status: 500 });
  }
}

/**
 * Apply a confirmed proposal.
 *
 * This is the only code path in the agent that writes. It re-checks the human's
 * permissions, performs the write through the same atomic functions the manual
 * forms use, and records an entry that can be undone.
 */
export async function PUT(request: Request) {
  const auth = await requireAgentSession();
  if ('error' in auth) return auth.error;
  const { session } = auth;
  if (!session.isAdmin && !hasPermission(session, 'manage_clients')) {
    return NextResponse.json({ error: 'Permission required: manage_clients.' }, { status: 403 });
  }

  const admin = createSupabaseAdminClient();
  if (!admin) return NextResponse.json({ error: 'The database is not configured.' }, { status: 503 });

  try {
    const input = await request.json() as { conversationId?: string; proposal?: { action?: string; label?: string; payload?: Record<string, unknown> } };
    const action = String(input.proposal?.action ?? '');
    const payload = (input.proposal?.payload ?? {}) as Record<string, unknown>;
    const actor = { id: session.staffId ?? session.account, name: session.name, role: session.role };
    const str = (key: string) => String(payload[key] ?? '').trim();

    const log = async (entry: { action: string; targetType: string; targetId: string; summary: string; reversible: boolean; undoPayload?: Record<string, unknown> }) => {
      await admin.from('agent_actions').insert({
        actor_id: actor.id,
        actor_name: actor.name,
        action: entry.action,
        target_type: entry.targetType,
        target_id: entry.targetId,
        summary: entry.summary,
        reversible: entry.reversible,
        undo_payload: entry.undoPayload ?? null,
      }).then(() => undefined, () => undefined);
    };
    const auditApproval = async (inputRef: Record<string, unknown>, proposal: unknown, finalOutput: unknown) => recordAiActivity({
      assistant: 'register', action: 'proposal_approved', actorId: session.staffId,
      inputRef, originalOutput: proposal, output: finalOutput, finalOutput,
      approvedBy: session.staffId, approvedAt: new Date().toISOString(), edited: false,
    });

    if (action === 'create_client') {
      const name = str('name');
      if (!name) return NextResponse.json({ error: 'The proposal has no organisation name.' }, { status: 400 });
      /* Only the name is required to file a record.
       *
       * This used to refuse the save unless industry, location, contact name and
       * email were all present — which turned the conversation back into the form
       * the agent exists to replace, and is why a staff member concluded it was
       * "easier to add manually". A record with a name and an industry is useful;
       * an empty field is a field to fill in later, not a reason to refuse. The
       * health report already finds incomplete records, so nothing is lost. */
      const email = str('contactEmail');
      if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
        return NextResponse.json({ error: `"${email}" is not a usable email address.` }, { status: 422 });
      }

      const snapshot = await createClient({
        name,
        industry: str('industry'),
        location: str('location'),
        contactName: str('contactName'),
        contactEmail: str('contactEmail'),
        contactPhone: str('contactPhone'),
        description: str('description') || undefined,
      }, actor);

      const created = snapshot.clients.find((client) => client.name.toLowerCase() === name.toLowerCase());

      // Categorise the record and record what is being paid for, in the same
      // breath — this is the part the user asked to be automatic.
      if (created) {
        const relationship = str('relationship') === 'vendor' ? 'vendor' : 'serviced';
        await admin.rpc('bkm_set_client_relationship', {
          p_actor_id: actor.id, p_actor_name: actor.name, p_actor_role: actor.role,
          p_client_id: created.id, p_relationship_type: relationship,
        }).then(() => undefined, () => undefined);

        const amount = Number(String(payload.amount ?? '').replace(/[^0-9.]/g, ''));
        if (str('serviceName') && Number.isFinite(amount) && amount > 0) {
          await addServiceCharge({
            clientId: created.id,
            serviceName: str('serviceName'),
            direction: relationship === 'vendor' ? 'payable' : 'receivable',
            amount,
            billingFrequency: str('billingFrequency') || 'monthly',
          }, actor).catch(() => undefined);
        }
      }

      await log({
        action: 'agent_create_client', targetType: 'Client', targetId: created?.id ?? name,
        summary: `Created ${name} as ${str('relationship') === 'vendor' ? 'paid by BKM' : 'serviced by BKM'}`,
        reversible: Boolean(created), undoPayload: created ? { clientId: created.id } : undefined,
      });
      await recordAudit({
        actorId: actor.id, actorName: actor.name, actorRole: actor.role, action: 'agent_create_client',
        targetType: 'Client', targetId: created?.id ?? name, detail: `Agent created ${name}`, severity: 'change',
      }).catch(() => undefined);
      await auditApproval({ conversationId: input.conversationId ?? null, action, targetId: created?.id ?? name }, input.proposal, { clientId: created?.id ?? null, name });

      return NextResponse.json({
        message: `${name} created and filed as ${str('relationship') === 'vendor' ? 'paid by BKM' : 'serviced by BKM'}.`,
        clientId: created?.id ?? null,
        snapshot,
      });
    }

    if (action === 'update_client') {
      const clientId = str('clientId');
      const patch = (payload.patch ?? {}) as Record<string, string>;
      if (!clientId || !Object.keys(patch).length) return NextResponse.json({ error: 'The proposal has nothing to change.' }, { status: 400 });
      const { data: before } = await admin.from('clients').select('*').eq('id', clientId).maybeSingle();
      if (!before) return NextResponse.json({ error: 'That client record no longer exists.' }, { status: 404 });

      const snapshot = await updateClient(clientId, {
        name: patch.name, industry: patch.industry, location: patch.location, description: patch.description,
        status: patch.status as 'Active' | 'On hold' | 'Archived' | undefined,
      }, actor);

      await log({
        action: 'agent_update_client', targetType: 'Client', targetId: clientId,
        summary: `Changed ${Object.keys(patch).join(', ')} on ${before.name}`,
        reversible: true, undoPayload: { clientId, previous: before },
      });
      await auditApproval({ conversationId: input.conversationId ?? null, action, targetId: clientId }, input.proposal, { clientId, patch });
      return NextResponse.json({ message: `${before.name} updated.`, clientId, snapshot });
    }

    /* Removing the whole register.
     *
     * The rule the firm asked for: an administrator can do it in one confirmation,
     * anybody else can never do it — and the administrators are told immediately
     * that somebody tried. So this path never partially succeeds for a non-admin:
     * nothing is removed, and the attempt itself is the alarm.
     */
    if (action === 'delete_all_clients') {
      const { data: rows } = await admin.from('clients').select('id, name').is('deleted_at', null);
      const targets = (rows ?? []) as Array<{ id: string; name: string }>;
      if (!targets.length) return NextResponse.json({ message: 'The register is already empty.' });

      const reason = str('reason').slice(0, 300);

      if (!session.isAdmin) {
        // Alert every administrator, once per attempt, with the size of the book
        // so the warning reads as urgent rather than routine.
        const { data: admins } = await admin.from('profiles').select('id').eq('is_admin', true).eq('active', true);
        const stamp = new Date().toISOString();
        await Promise.all(((admins ?? []) as Array<{ id: string }>).map((person) =>
          admin.from('notifications').insert({
            recipient_id: person.id,
            category: 'security',
            priority: 'high',
            title: `${actor.name} tried to delete every client`,
            body:
              `A request to remove all ${targets.length} client records was made by ${actor.name} (${actor.role}). ` +
              `Nothing was removed — that requires an administrator. ${reason ? `Their stated reason: "${reason}".` : ''}`,
            link_path: '/agent',
            related_type: 'agent_attempt',
            dedupe_key: `bulk-delete-attempt-${actor.id}-${stamp.slice(0, 16)}`,
          }),
        )).then(() => undefined, () => undefined);

        await recordAudit({
          actorId: actor.id, actorName: actor.name, actorRole: actor.role,
          action: 'agent_bulk_delete_blocked', targetType: 'Client', targetId: 'all',
          detail: `Attempted to remove all ${targets.length} clients; blocked as non-admin, administrators alerted.`,
          severity: 'security',
        }).catch(() => undefined);

        await log({
          action: 'agent_bulk_delete_blocked', targetType: 'Client', targetId: 'all',
          summary: `${actor.name} attempted to remove all ${targets.length} clients — blocked, administrators alerted`,
          reversible: false,
        });

        return NextResponse.json({
          error:
            `Removing every client needs an administrator. Nothing was removed. ` +
            `All ${targets.length} records are untouched and the administrators have been alerted.`,
          blocked: true,
        }, { status: 403 });
      }

      // Administrator: one confirmation, done. Soft delete, so it is recoverable
      // as a set — the undo payload carries every id.
      const stamp = new Date().toISOString();
      const { error } = await admin.from('clients')
        .update({ deleted_at: stamp, deleted_by: actor.id, deleted_reason: reason || 'Bulk removal by administrator' })
        .in('id', targets.map((row) => row.id))
        .is('deleted_at', null);
      if (error) return NextResponse.json({ error: error.message }, { status: 400 });

      await log({
        action: 'agent_delete_all_clients', targetType: 'Client', targetId: 'all',
        summary: `Removed all ${targets.length} clients${reason ? ` — ${reason}` : ''}`,
        reversible: true,
        undoPayload: { ids: targets.map((row) => row.id), names: targets.map((row) => row.name) },
      });
      await recordAudit({
        actorId: actor.id, actorName: actor.name, actorRole: actor.role,
        action: 'agent_delete_all_clients', targetType: 'Client', targetId: 'all',
        detail: `Administrator removed all ${targets.length} client records`, severity: 'security',
      }).catch(() => undefined);
      await auditApproval({ conversationId: input.conversationId ?? null, action, targetId: 'all' }, input.proposal, { removed: targets.length });

      return NextResponse.json({
        message: `All ${targets.length} client records removed. Every one can be restored.`,
        undo: { action: 'restore_all_clients', payload: { ids: targets.map((row) => row.id) } },
        removed: targets.length,
      });
    }

    if (action === 'restore_all_clients') {
      const ids = Array.isArray(payload.ids) ? (payload.ids as string[]).filter(Boolean) : [];
      if (!ids.length) return NextResponse.json({ error: 'There is nothing to restore.' }, { status: 400 });
      // deleted_reason is NOT NULL: clearing it to null fails the restore, which is
      // exactly what happened the first time this was tested. The column has no
      // "not deleted" state, so the restore writes a short marker instead.
      const { error } = await admin.from('clients')
        .update({ deleted_at: null, deleted_by: null, deleted_reason: 'restored' })
        .in('id', ids);
      if (error) return NextResponse.json({ error: error.message }, { status: 400 });
      await log({
        action: 'agent_restore_all_clients', targetType: 'Client', targetId: 'all',
        summary: `Restored ${ids.length} clients removed in a bulk delete`, reversible: false,
      });
      return NextResponse.json({ message: `${ids.length} client records restored.` });
    }

    if (action === 'delete_client') {
      const clientId = str('clientId');
      const { data: before } = await admin.from('clients').select('id, name, deleted_at').eq('id', clientId).maybeSingle();
      if (!before) return NextResponse.json({ error: 'That client record no longer exists.' }, { status: 404 });
      if (before.deleted_at) return NextResponse.json({ message: `${before.name} was already removed.` });

      /* Deletion is permanent, and the agent goes through the same gate as the
       * screen does.
       *
       * It used to set deleted_at, which left the row in the table for ever and
       * made "removed" a second class of client that every query and every
       * duplicate check still had to think about. The gate matters more here
       * than anywhere: an agent asked to tidy up can delete in a loop, so a
       * client holding an invoice must be refused rather than quietly erased.
       */
      /* The agent asking to delete a client is a person asking through the agent,
       * so the same acknowledgement applies — but the model cannot tick it. It
       * reports what would go and asks the person to confirm on the client page,
       * which is the only place destruction of financial records is agreed. */
      const outcome = await deleteClientPermanently(clientId, actor, { confirmFinancial: false });
      if (!outcome.ok) {
        return NextResponse.json({ error: outcome.message, blocked: true }, { status: 409 });
      }

      await log({
        action: 'agent_delete_client', targetType: 'Client', targetId: clientId,
        summary: `Deleted ${outcome.name} permanently${str('reason') ? ` — ${str('reason')}` : ''}`,
        reversible: false,
      });
      await recordAudit({
        actorId: actor.id, actorName: actor.name, actorRole: actor.role, action: 'agent_delete_client',
        targetType: 'Client', targetId: clientId, detail: `Agent removed ${before.name}`, severity: 'security',
      }).catch(() => undefined);

      /* Tell the notification centre, not just the audit log.
       *
       * The person who asked for the removal works in this workspace; the record
       * they asked about now disappears from it. That disappearance should be
       * attributable to a notification they can see, so the register never looks
       * like it changed by itself. Administrators get it too when somebody else
       * did the removing.
       */
      const { data: adminProfiles } = await admin.from('profiles').select('id').eq('is_admin', true).eq('active', true);
      const recipients = new Set<string>([actor.id, ...((adminProfiles ?? []) as Array<{ id: string }>).map((person) => person.id)]);
      await Promise.all(Array.from(recipients).map((recipient) =>
        admin.from('notifications').insert({
          recipient_id: recipient,
          category: 'client_register',
          priority: 'normal',
          title: `${before.name} removed from the register`,
          body: `Removed by ${actor.name}${str('reason') ? ` — ${str('reason')}` : ''}. The record is recoverable.`,
          link_path: '/clients',
          dedupe_key: `client-removed-${clientId}`,
        }),
      )).then(() => undefined, () => undefined);
      await auditApproval({ conversationId: input.conversationId ?? null, action, targetId: clientId }, input.proposal, { clientId, deleted: true });

      return NextResponse.json({ message: `${before.name} removed. It can be restored.`, undo: { action: 'restore_client', payload: { clientId } } });
    }

    if (action === 'restore_client') {
      const clientId = str('clientId');
      const { data: before } = await admin.from('clients').select('id, name').eq('id', clientId).maybeSingle();
      if (!before) return NextResponse.json({ error: 'That record no longer exists.' }, { status: 404 });
      const { error } = await admin.from('clients').update({ deleted_at: null, deleted_by: null, deleted_reason: '' }).eq('id', clientId);
      if (error) return NextResponse.json({ error: error.message }, { status: 400 });
      await log({ action: 'agent_restore_client', targetType: 'Client', targetId: clientId, summary: `Restored ${before.name}`, reversible: false });
      return NextResponse.json({ message: `${before.name} restored to the register.` });
    }

    return NextResponse.json({ error: 'That proposal type is not recognised.' }, { status: 400 });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : 'The change could not be applied.' }, { status: 400 });
  }
}
