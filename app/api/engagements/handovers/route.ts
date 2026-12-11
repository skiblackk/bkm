import { NextResponse } from 'next/server';
import { listEngagementHandovers } from '@/lib/data-access';
import { getDemoSession, requirePermission } from '@/lib/auth';
import { isPermissionError } from '@/lib/permissions';
import { hasSupabaseConfiguration } from '@/lib/runtime-mode';

/**
 * Read the handover log for one engagement.
 *
 * Kept separate from /api/actions because it is a plain read on every selection
 * change in the register — putting it through the write endpoint would mean
 * posting a body to fetch a list.
 *
 * Visibility: whoever can see the engagement. That is `manage_clients` today,
 * the same permission the register itself sits behind, so the log cannot be
 * wider than the screen it appears on.
 */
export async function GET(request: Request) {
  try {
    if (!hasSupabaseConfiguration) {
      return NextResponse.json({ error: 'The production Supabase repository is not configured.' }, { status: 503 });
    }

    const session = await getDemoSession();
    if (!session) return NextResponse.json({ error: 'Sign in is required.' }, { status: 401 });

    await requirePermission('manage_clients');

    const engagementId = new URL(request.url).searchParams.get('engagementId') ?? '';
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(engagementId)) {
      return NextResponse.json({ error: 'A valid engagement is required.' }, { status: 400 });
    }

    const handovers = await listEngagementHandovers(engagementId);
    return NextResponse.json({ handovers });
  } catch (error) {
    if (isPermissionError(error)) {
      return NextResponse.json({ error: error.message }, { status: 403 });
    }
    // The message is deliberately general: this route is reachable by any signed-in
    // administrator, and a database error here can name internal tables.
    console.error('handover read failed', error);
    return NextResponse.json({ error: 'The handover log could not be read.' }, { status: 500 });
  }
}
