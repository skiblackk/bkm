import { NextResponse } from 'next/server';
import { triageMessage } from '@/lib/mail/assistant';
import { outOfOfficeText } from '@/lib/mail/triage';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

// TEMPORARY diagnostic route, deleted immediately after use. It exists because
// the build sandbox is blocked by Cloudflare from calling Groq directly, so the
// production prompt could otherwise only ever be tested against the marketing
// mail that happens to be in the mailbox. A triage prompt tested only on
// newsletters has not been tested.
export async function POST(request: Request) {
  const admin = createSupabaseAdminClient();
  const { data: secret } = admin ? await admin.rpc('bkm_job_secret') : { data: null };
  if (!secret || request.headers.get('x-bkm-job') !== secret) {
    return NextResponse.json({ error: 'no' }, { status: 401 });
  }

  const cases = [
    { name: 'client asks for documents', subject: 'Missing documents for FY2026 audit', from: 'grace@nairobitex.co.ke',
      body: 'Hi Joshua,\n\nWe are getting ready for the audit next month. Could you send me the list of documents you need from us, and confirm whether the October bank statements should be included? Also, can we meet on Thursday at 10am at our offices?\n\nThanks,\nGrace' },
    { name: 'invoice dispute', subject: 'Invoice INV-4471 query', from: 'billing@supplier.co.ke',
      body: 'We notice your payment of KES 45,000 does not match our invoice of KES 54,000. Please advise on the discrepancy within 7 days or the amount remains outstanding.' },
    { name: 'company newsletter', subject: '5 tips to grow your audit practice', from: 'news@accountingweekly.com',
      body: 'Read our latest article on practice growth. Unsubscribe here.' },
    { name: 'receipt', subject: 'Your receipt for December', from: 'no-reply@quickbooks.com',
      body: 'Thank you for your payment of $30. Your subscription renews next month.' },
    { name: 'colleague needs approval', subject: 'Need your approval on the quotation', from: 'mary@bkma.co.ke',
      body: 'Joshua, can you approve the KRA quotation before I send it to the client this afternoon? I need your go-ahead.' },
    { name: 'spotify promotion', subject: 'Get 3 months of Premium for KES 0', from: 'no-reply@spotify.com',
      body: 'Limited offer. Upgrade now and enjoy ad-free music.' },
  ];

  const results: Array<Record<string, unknown>> = [];
  for (const item of cases) {
    try {
      const verdict = await triageMessage({ subject: item.subject, fromName: null, fromAddress: item.from, body: item.body });
      results.push({ name: item.name, needsReply: verdict.needsReply, category: verdict.category, priority: verdict.priority, reason: verdict.reason });
    } catch (error) {
      results.push({ name: item.name, error: error instanceof Error ? error.message : 'failed' });
    }
  }

  return NextResponse.json({
    results,
    outOfOfficeDefault: outOfOfficeText({ senderName: 'Joshua Musumbi', endsOn: '2026-12-11', custom: null }),
  });
}
