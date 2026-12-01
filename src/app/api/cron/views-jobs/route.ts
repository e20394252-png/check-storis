import { NextRequest, NextResponse } from 'next/server';
import { getPrisma } from '@/lib/prisma';
import { processViewsJobs } from '@/lib/views-reminders';

export const dynamic = 'force-dynamic';

/**
 * Ручной запасной endpoint (основной тик — instrumentation / views-scheduler раз в 15м).
 * GET/POST /api/cron/views-jobs?key=ADMIN_SECRET|CRON_SECRET
 * или заголовок x-cron-key.
 */
async function run(req: NextRequest) {
  const key = req.nextUrl.searchParams.get('key') || req.headers.get('x-cron-key');
  const secret = process.env.CRON_SECRET || process.env.ADMIN_SECRET || 'checkStoris2026';
  if (key !== secret) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const prisma = getPrisma();
  const result = await processViewsJobs(prisma);
  return NextResponse.json({ ok: true, ...result, at: new Date().toISOString() });
}

export async function GET(req: NextRequest) {
  return run(req);
}

export async function POST(req: NextRequest) {
  return run(req);
}
