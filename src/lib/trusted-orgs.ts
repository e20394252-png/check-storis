/**
 * Доверенные организаторы (Telegram ID) и глобальные настройки быстрых кампаний.
 */
import type { PrismaClient } from '@prisma/client';
import { DEFAULT_VIEWS_BUCKETS, DEFAULT_VIEWS_SETTINGS, round2 } from '@/lib/views-config';

const KEY_DEFAULT_BUDGET = 'trusted_default_budget';
const KEY_FIXED_THRESHOLD = 'trusted_fixed_balance_threshold'; // пусто = порог = budget × markup
const KEY_DRAFT_TTL_HOURS = 'trusted_draft_ttl_hours';

export const TRUSTED_DEFAULTS = {
  defaultBudgetUsdt: 50,
  draftTtlHours: 2,
  markupRate: 1.2,
  budgetPresets: [20, 50, 100, 200] as number[],
};

export type TrustedOrganizerRow = {
  id: string;
  telegramId: string;
  label: string | null;
  markupRate: number;
  createdAt: string;
};

export type TrustedGlobalSettings = {
  defaultBudgetUsdt: number;
  /** Если задан >0 — фиксированный порог баланса; иначе budget×markup */
  fixedBalanceThresholdUsdt: number | null;
  draftTtlHours: number;
  viewsBuckets: typeof DEFAULT_VIEWS_BUCKETS;
  viewsCapUsdt: number;
  viewsPerThousandUsdt: number;
};

async function getSetting(prisma: PrismaClient, key: string): Promise<string | null> {
  const row = await prisma.appSetting.findUnique({ where: { key } });
  return row?.value ?? null;
}

async function setSetting(prisma: PrismaClient, key: string, value: string): Promise<void> {
  await prisma.appSetting.upsert({
    where: { key },
    create: { key, value },
    update: { value },
  });
}

export async function getTrustedGlobalSettings(prisma: PrismaClient): Promise<TrustedGlobalSettings> {
  const [budgetRaw, fixedRaw, ttlRaw] = await Promise.all([
    getSetting(prisma, KEY_DEFAULT_BUDGET),
    getSetting(prisma, KEY_FIXED_THRESHOLD),
    getSetting(prisma, KEY_DRAFT_TTL_HOURS),
  ]);
  const defaultBudgetUsdt = Math.max(1, Number(budgetRaw) || TRUSTED_DEFAULTS.defaultBudgetUsdt);
  const fixed = fixedRaw != null && fixedRaw !== '' ? Number(fixedRaw) : NaN;
  const draftTtlHours = Math.max(0.25, Number(ttlRaw) || TRUSTED_DEFAULTS.draftTtlHours);
  return {
    defaultBudgetUsdt: round2(defaultBudgetUsdt),
    fixedBalanceThresholdUsdt: Number.isFinite(fixed) && fixed > 0 ? round2(fixed) : null,
    draftTtlHours,
    viewsBuckets: DEFAULT_VIEWS_BUCKETS,
    viewsCapUsdt: DEFAULT_VIEWS_SETTINGS.capUsdt,
    viewsPerThousandUsdt: 6,
  };
}

export async function setTrustedGlobalSettings(
  prisma: PrismaClient,
  patch: {
    defaultBudgetUsdt?: number;
    fixedBalanceThresholdUsdt?: number | null;
    draftTtlHours?: number;
  },
): Promise<TrustedGlobalSettings> {
  if (patch.defaultBudgetUsdt != null && patch.defaultBudgetUsdt > 0) {
    await setSetting(prisma, KEY_DEFAULT_BUDGET, String(round2(patch.defaultBudgetUsdt)));
  }
  if (patch.fixedBalanceThresholdUsdt === null) {
    await setSetting(prisma, KEY_FIXED_THRESHOLD, '');
  } else if (patch.fixedBalanceThresholdUsdt != null && patch.fixedBalanceThresholdUsdt > 0) {
    await setSetting(prisma, KEY_FIXED_THRESHOLD, String(round2(patch.fixedBalanceThresholdUsdt)));
  }
  if (patch.draftTtlHours != null && patch.draftTtlHours > 0) {
    await setSetting(prisma, KEY_DRAFT_TTL_HOURS, String(patch.draftTtlHours));
  }
  return getTrustedGlobalSettings(prisma);
}

export function requiredBalanceUsdt(
  budget: number,
  markupRate: number,
  fixedThreshold: number | null,
): number {
  if (fixedThreshold != null && fixedThreshold > 0) return round2(fixedThreshold);
  return round2(budget * (markupRate > 0 ? markupRate : 1));
}

export async function listTrustedOrganizers(prisma: PrismaClient): Promise<TrustedOrganizerRow[]> {
  const rows = await prisma.trustedOrganizer.findMany({ orderBy: { createdAt: 'desc' } });
  return rows.map((r) => ({
    id: r.id,
    telegramId: r.telegramId.toString(),
    label: r.label,
    markupRate: r.markupRate,
    createdAt: r.createdAt.toISOString(),
  }));
}

export async function findTrustedByTelegramId(prisma: PrismaClient, telegramId: bigint) {
  return prisma.trustedOrganizer.findUnique({ where: { telegramId } });
}

export async function upsertTrustedOrganizer(
  prisma: PrismaClient,
  data: { telegramId: bigint; label?: string | null; markupRate?: number },
) {
  const markup =
    data.markupRate != null && data.markupRate > 0 ? round2(data.markupRate) : TRUSTED_DEFAULTS.markupRate;
  return prisma.trustedOrganizer.upsert({
    where: { telegramId: data.telegramId },
    create: {
      telegramId: data.telegramId,
      label: data.label || null,
      markupRate: markup,
    },
    update: {
      label: data.label !== undefined ? data.label : undefined,
      markupRate: data.markupRate != null ? markup : undefined,
    },
  });
}

export async function deleteTrustedOrganizer(prisma: PrismaClient, id: string) {
  await prisma.trustedOrganizer.delete({ where: { id } });
}

export function extractLink(text: string | null | undefined): string | null {
  if (!text) return null;
  const m = text.match(/https?:\/\/[^\s<>\]]+/i);
  return m ? m[0].replace(/[).,;]+$/, '') : null;
}

export function draftTitleFromOffer(text: string | null | undefined, fallbackName: string): string {
  const line = (text || '').split('\n').map((s) => s.trim()).find(Boolean);
  if (!line) return `Оффер · ${fallbackName}`.slice(0, 80);
  return line.replace(/https?:\/\/\S+/gi, '').trim().slice(0, 80) || `Оффер · ${fallbackName}`;
}
