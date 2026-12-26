import { NextResponse } from 'next/server';
import { z } from 'zod';
import { createLead } from '@/lib/leads';

export const runtime = 'nodejs';

// Simple in-memory rate limit: the website form can retry, but a burst of
// identical posts from one source should not flood the pipeline.
const WINDOW_MS = 60_000;
const MAX_PER_WINDOW = 10;
const hits = new Map<string, number[]>();

function rateLimited(key: string) {
  const now = Date.now();
  const recent = (hits.get(key) ?? []).filter((time) => now - time < WINDOW_MS);
  if (recent.length >= MAX_PER_WINDOW) {
    hits.set(key, recent);
    return true;
  }
  recent.push(now);
  hits.set(key, recent);
  return false;
}

const payloadSchema = z.object({
  name: z.string().trim().min(2, 'A name is required.').max(160),
  company: z.string().trim().max(160).optional(),
  email: z.string().trim().email('A valid email is required.').max(200).optional(),
  phone: z.string().trim().max(40).optional(),
  source: z.string().trim().max(40).optional(),
  message: z.string().trim().max(4000).optional(),
});

/**
 * Public webhook the BKM website form calls. Validated with zod, rate limited,
 * and gated on a shared secret. The lead is created and a Mail Assistant draft
 * reply is triggered for staff approval — nothing is sent.
 */
export async function POST(request: Request) {
  const expected = process.env.BKM_LEAD_WEBHOOK_SECRET;
  const supplied = request.headers.get('x-bkm-webhook-secret') ?? request.headers.get('x-webhook-secret');
  if (expected && supplied !== expected) {
    return NextResponse.json({ error: 'Webhook signature did not match.' }, { status: 401 });
  }

  const forwarded = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ?? 'unknown';
  if (rateLimited(forwarded)) {
    return NextResponse.json({ error: 'Too many submissions. Try again shortly.' }, { status: 429 });
  }

  try {
    const body = payloadSchema.parse(await request.json());
    const lead = await createLead(body, { id: 'webhook', name: 'Website webhook', role: 'System' });
    return NextResponse.json({ ok: true, lead: { id: lead.id, stage: lead.stage } }, { status: 201 });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return NextResponse.json({ error: error.issues[0]?.message ?? 'Invalid submission.', fields: Object.fromEntries(error.issues.map((issue) => [String(issue.path[0]), issue.message])) }, { status: 400 });
    }
    return NextResponse.json({ error: error instanceof Error ? error.message : 'The lead could not be captured.' }, { status: 500 });
  }
}
