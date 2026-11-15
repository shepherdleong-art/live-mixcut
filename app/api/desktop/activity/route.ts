import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/db';
import { DESKTOP_NO_STORE_HEADERS, isDesktopRequestAuthorized } from '@/lib/desktop-request-auth';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export function GET(request: NextRequest): NextResponse {
  if (!isDesktopRequestAuthorized(request)) {
    return NextResponse.json(
      { error: 'desktop_activity_denied' },
      { status: 403, headers: DESKTOP_NO_STORE_HEADERS },
    );
  }

  try {
    const db = getDb();
    const exists = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='live_mixcut_tasks'").get();
    const active = Boolean(exists && (db.prepare("SELECT COUNT(*) AS count FROM live_mixcut_tasks WHERE status IN ('queued','running') AND expectedState='running'").get() as { count: number }).count);
    return NextResponse.json({ active }, { headers: DESKTOP_NO_STORE_HEADERS });
  } catch {
    // A status read failure must not silently claim that it is safe to exit.
    return NextResponse.json({ active: true, uncertain: true }, { headers: DESKTOP_NO_STORE_HEADERS });
  }
}
