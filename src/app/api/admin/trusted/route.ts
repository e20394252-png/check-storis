import { NextRequest, NextResponse } from 'next/server';
import { getSession } from '@/lib/admin-session';
import { getPrisma } from '@/lib/prisma';
import {
  deleteTrustedOrganizer,
  getTrustedGlobalSettings,
  listTrustedOrganizers,
  setTrustedGlobalSettings,
  upsertTrustedOrganizer,
  TRUSTED_DEFAULTS,
} from '@/lib/trusted-orgs';

export const dynamic = 'force-dynamic';

/** GET — список доверенных + глобальные настройки (суперадмин) */
export async function GET() {
  const me = await getSession();
  if (!me?.isSuperAdmin) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const prisma = getPrisma();
  const [organizers, settings] = await Promise.all([
    listTrustedOrganizers(prisma),
    getTrustedGlobalSettings(prisma),
  ]);

  return NextResponse.json({
    organizers,
    settings,
    defaults: TRUSTED_DEFAULTS,
  });
}

/** POST — добавить/обновить доверенного { telegramId, label?, markupRate? } */
export async function POST(req: NextRequest) {
  const me = await getSession();
  if (!me?.isSuperAdmin) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const body = await req.json();
  let telegramId: bigint;
  try {
    telegramId = BigInt(String(body.telegramId || '').trim());
  } catch {
    return NextResponse.json({ error: 'telegramId required' }, { status: 400 });
  }
  if (!telegramId || telegramId <= BigInt(0)) {
    return NextResponse.json({ error: 'telegramId required' }, { status: 400 });
  }

  const prisma = getPrisma();
  const row = await upsertTrustedOrganizer(prisma, {
    telegramId,
    label: body.label ?? null,
    markupRate: body.markupRate != null ? Number(body.markupRate) : undefined,
  });

  return NextResponse.json({
    success: true,
    organizer: {
      id: row.id,
      telegramId: row.telegramId.toString(),
      label: row.label,
      markupRate: row.markupRate,
      createdAt: row.createdAt.toISOString(),
    },
  });
}

/** PATCH — глобальные настройки { defaultBudgetUsdt?, fixedBalanceThresholdUsdt?, draftTtlHours? } */
export async function PATCH(req: NextRequest) {
  const me = await getSession();
  if (!me?.isSuperAdmin) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const body = await req.json();
  const prisma = getPrisma();
  const settings = await setTrustedGlobalSettings(prisma, {
    defaultBudgetUsdt: body.defaultBudgetUsdt != null ? Number(body.defaultBudgetUsdt) : undefined,
    fixedBalanceThresholdUsdt:
      body.fixedBalanceThresholdUsdt === null
        ? null
        : body.fixedBalanceThresholdUsdt != null
          ? Number(body.fixedBalanceThresholdUsdt)
          : undefined,
    draftTtlHours: body.draftTtlHours != null ? Number(body.draftTtlHours) : undefined,
  });

  return NextResponse.json({ success: true, settings });
}

/** DELETE — { id } */
export async function DELETE(req: NextRequest) {
  const me = await getSession();
  if (!me?.isSuperAdmin) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const body = await req.json();
  if (!body.id) return NextResponse.json({ error: 'id required' }, { status: 400 });

  const prisma = getPrisma();
  await deleteTrustedOrganizer(prisma, body.id);
  return NextResponse.json({ success: true });
}
