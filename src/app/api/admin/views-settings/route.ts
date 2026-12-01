import { NextRequest, NextResponse } from 'next/server';
import { getSession } from '@/lib/admin-session';
import { getPrisma } from '@/lib/prisma';
import { getGlobalViewsAutoPayout, setGlobalViewsAutoPayout } from '@/lib/views-payout';
import { DEFAULT_VIEWS_BUCKETS, DEFAULT_VIEWS_SETTINGS } from '@/lib/views-config';
import { hasViewsOcrProvider } from '@/lib/views-ocr';

export const dynamic = 'force-dynamic';

/** GET — глобальный авто-режим + дефолты корзин + OCR */
export async function GET() {
  const me = await getSession();
  if (!me) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  if (me.status !== 'APPROVED') return NextResponse.json({ error: 'Not approved' }, { status: 403 });

  const prisma = getPrisma();
  const auto = await getGlobalViewsAutoPayout(prisma);

  return NextResponse.json({
    globalAutoPayout: auto,
    canToggleGlobal: me.isSuperAdmin,
    ocrEnabled: hasViewsOcrProvider(),
    ocrEnv: 'OPENROUTER_API_KEY',
    ocrModelEnv: 'OPENROUTER_VISION_MODEL',
    ocrDefaultModel: 'google/gemma-4-31b-it:free',
    ocrFallbackModel: 'nvidia/nemotron-3.5-super-vl:free',
    defaults: {
      buckets: DEFAULT_VIEWS_BUCKETS,
      capUsdt: DEFAULT_VIEWS_SETTINGS.capUsdt,
      reminderHours: DEFAULT_VIEWS_SETTINGS.reminderHours,
      windowMaxHours: DEFAULT_VIEWS_SETTINGS.windowMaxHours,
      perThousandUsdt: 6,
    },
  });
}

/** PATCH { globalAutoPayout: boolean } — только суперадмин */
export async function PATCH(req: NextRequest) {
  const me = await getSession();
  if (!me?.isSuperAdmin) {
    return NextResponse.json({ error: 'Superadmin only' }, { status: 403 });
  }

  const { globalAutoPayout } = await req.json();
  if (typeof globalAutoPayout !== 'boolean') {
    return NextResponse.json({ error: 'globalAutoPayout boolean required' }, { status: 400 });
  }

  const prisma = getPrisma();
  await setGlobalViewsAutoPayout(prisma, globalAutoPayout);
  return NextResponse.json({ success: true, globalAutoPayout });
}
