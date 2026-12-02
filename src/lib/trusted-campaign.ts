/**
 * Черновики и запуск views-кампаний от доверенных Telegram ID.
 */
import type { PrismaClient, TrustedCampaignDraft } from '@prisma/client';
import { createInvoice, getCryptoBotBalance } from '@/lib/cryptobot';
import { getAppUrl } from '@/lib/app-url';
import {
  draftTitleFromOffer,
  extractLink,
  findTrustedByTelegramId,
  getTrustedGlobalSettings,
  requiredBalanceUsdt,
  TRUSTED_DEFAULTS,
} from '@/lib/trusted-orgs';
import { round2 } from '@/lib/views-config';

export class DraftGoneError extends Error {
  constructor(message = 'Draft unavailable') {
    super(message);
    this.name = 'DraftGoneError';
  }
}

export class AlreadyLaunchedError extends Error {
  constructor() {
    super('Draft already launched');
    this.name = 'AlreadyLaunchedError';
  }
}

async function expireIfNeeded(prisma: PrismaClient, draft: TrustedCampaignDraft) {
  if (draft.status === 'launched' || draft.status === 'cancelled') return draft;
  if (draft.expiresAt.getTime() < Date.now() && draft.status !== 'expired') {
    await prisma.trustedCampaignDraft.updateMany({
      where: { id: draft.id, status: { in: ['draft', 'awaiting_payment'] } },
      data: { status: 'expired', pendingBudgetInput: false },
    });
    return { ...draft, status: 'expired' };
  }
  return draft;
}

export async function getActiveDraft(prisma: PrismaClient, draftId: string) {
  const draft = await prisma.trustedCampaignDraft.findUnique({ where: { id: draftId } });
  if (!draft) throw new DraftGoneError();
  return expireIfNeeded(prisma, draft);
}

/** Отменить незапущенные черновики пользователя перед новым оффером */
async function cancelOpenDrafts(prisma: PrismaClient, telegramId: bigint) {
  await prisma.trustedCampaignDraft.updateMany({
    where: { telegramId, status: { in: ['draft', 'awaiting_payment'] } },
    data: { status: 'cancelled', pendingBudgetInput: false },
  });
}

export type OfferInput = {
  telegramId: bigint;
  text?: string | null;
  caption?: string | null;
  mediaType?: 'photo' | 'video' | null;
  mediaFileId?: string | null;
  displayName: string;
};

export async function createDraftFromOffer(prisma: PrismaClient, input: OfferInput) {
  const trusted = await findTrustedByTelegramId(prisma, input.telegramId);
  if (!trusted) throw new Error('Not a trusted organizer');

  const settings = await getTrustedGlobalSettings(prisma);
  await cancelOpenDrafts(prisma, input.telegramId);

  const offerText = (input.caption || input.text || '').trim() || null;
  const offerLink = extractLink(offerText);
  const title = draftTitleFromOffer(offerText, input.displayName);
  const description = offerText;
  const expiresAt = new Date(Date.now() + settings.draftTtlHours * 3600_000);

  return prisma.trustedCampaignDraft.create({
    data: {
      telegramId: input.telegramId,
      status: 'draft',
      offerText,
      offerLink,
      mediaType: input.mediaType || null,
      mediaFileId: input.mediaFileId || null,
      title,
      description,
      budgetUsdt: settings.defaultBudgetUsdt,
      markupRate: trusted.markupRate,
      expiresAt,
    },
  });
}

export async function setDraftBudget(prisma: PrismaClient, draftId: string, budget: number) {
  const b = round2(budget);
  if (!Number.isFinite(b) || b <= 0) throw new Error('Invalid budget');
  const draft = await getActiveDraft(prisma, draftId);
  if (draft.status !== 'draft' && draft.status !== 'awaiting_payment') {
    throw new AlreadyLaunchedError();
  }
  const updated = await prisma.trustedCampaignDraft.updateMany({
    where: { id: draftId, status: { in: ['draft', 'awaiting_payment'] } },
    data: { budgetUsdt: b, pendingBudgetInput: false, status: 'draft', invoiceId: null, invoiceUrl: null },
  });
  if (updated.count !== 1) throw new AlreadyLaunchedError();
  return prisma.trustedCampaignDraft.findUniqueOrThrow({ where: { id: draftId } });
}

export async function markAwaitingBudgetInput(prisma: PrismaClient, draftId: string) {
  const updated = await prisma.trustedCampaignDraft.updateMany({
    where: { id: draftId, status: 'draft' },
    data: { pendingBudgetInput: true },
  });
  return updated.count === 1;
}

export async function cancelDraft(prisma: PrismaClient, draftId: string) {
  const updated = await prisma.trustedCampaignDraft.updateMany({
    where: { id: draftId, status: { in: ['draft', 'awaiting_payment'] } },
    data: { status: 'cancelled', pendingBudgetInput: false },
  });
  return updated.count === 1;
}

async function ensureOrganizer(prisma: PrismaClient, telegramId: bigint, displayName: string) {
  return prisma.organizer.upsert({
    where: { telegram_id: telegramId },
    create: {
      telegram_id: telegramId,
      first_name: displayName,
      status: 'APPROVED',
      isSuperAdmin: false,
    },
    update: {},
  });
}

async function resolveOfferImageUrl(draft: TrustedCampaignDraft): Promise<string | null> {
  if (!draft.mediaFileId || draft.mediaType !== 'photo') return null;
  try {
    const { telegramFileToDataUrl } = await import('@/lib/telegram-file');
    return await telegramFileToDataUrl(draft.mediaFileId);
  } catch (err) {
    console.error('[trusted-campaign] download offer photo:', err);
    return null;
  }
}

async function createViewsEvent(
  prisma: PrismaClient,
  draft: TrustedCampaignDraft,
  organizerId: string,
  status: 'active' | 'pending_payment',
) {
  const settings = await getTrustedGlobalSettings(prisma);
  const campaignBudget = round2(draft.budgetUsdt);
  const campaignTotal = round2(campaignBudget * draft.markupRate);
  const imageUrl = await resolveOfferImageUrl(draft);
  return prisma.event.create({
    data: {
      title: draft.title,
      description: draft.description,
      repostUrl: draft.offerLink,
      imageUrl,
      tgOfferFileId: draft.mediaFileId || null,
      tgOfferMediaType: draft.mediaType || null,
      isActive: status === 'active',
      isPaidRepost: true,
      payoutMode: 'views',
      campaignBudget,
      campaignTotal,
      campaignStatus: status,
      organizerId,
      viewsPayoutCapUsdt: settings.viewsCapUsdt,
      viewsPerThousandUsdt: settings.viewsPerThousandUsdt,
      viewsBucketsJson: JSON.stringify(settings.viewsBuckets),
      viewsReminderHours: 18,
      viewsWindowMaxHours: 26,
      viewsAutoPayout: false,
    },
  });
}

/**
 * Подтянуть медиа/file_id из TrustedCampaignDraft на Event без imageUrl
 * (для кампаний, созданных до фикса). Безопасно вызывать повторно.
 */
export async function backfillTrustedEventMedia(prisma: PrismaClient): Promise<{ updated: number }> {
  const drafts = await prisma.trustedCampaignDraft.findMany({
    where: {
      eventId: { not: null },
      OR: [{ mediaFileId: { not: null } }, { offerLink: { not: null } }],
    },
  });
  let updated = 0;
  for (const d of drafts) {
    if (!d.eventId) continue;
    const event = await prisma.event.findUnique({ where: { id: d.eventId } });
    if (!event) continue;
    const patch: Record<string, unknown> = {};
    if (!event.repostUrl && d.offerLink) patch.repostUrl = d.offerLink;
    if (!event.tgOfferFileId && d.mediaFileId) {
      patch.tgOfferFileId = d.mediaFileId;
      patch.tgOfferMediaType = d.mediaType || null;
    }
    if (!event.imageUrl && d.mediaFileId && d.mediaType === 'photo') {
      const dataUrl = await resolveOfferImageUrl(d);
      if (dataUrl) patch.imageUrl = dataUrl;
    }
    if (Object.keys(patch).length === 0) continue;
    await prisma.event.update({ where: { id: event.id }, data: patch });
    updated++;
  }
  return { updated };
}

async function pushEventToUsers(prisma: PrismaClient, eventId: string) {
  const event = await prisma.event.findUnique({ where: { id: eventId } });
  if (!event) return { sent: 0, failed: 0 };
  const users = await prisma.user.findMany({ select: { telegram_id: true } });
  const { broadcastEventPush } = await import('@/lib/notify');
  return broadcastEventPush(
    event,
    users.map((u) => u.telegram_id),
  );
}

export type LaunchResult =
  | {
      kind: 'launched';
      draft: TrustedCampaignDraft;
      eventId: string;
      balance: number;
      required: number;
      push: { sent: number; failed: number };
      forced?: boolean;
    }
  | {
      kind: 'need_topup';
      draft: TrustedCampaignDraft;
      eventId: string;
      balance: number;
      required: number;
      shortfall: number;
      invoiceUrl: string;
      canForce: boolean;
    };

/**
 * Запуск: атомарный claim draft → проверка баланса → active или инвойс.
 * force=true только если balance > 0 (запуск при низком пороге).
 */
export async function launchTrustedDraft(
  prisma: PrismaClient,
  draftId: string,
  opts: { force?: boolean; displayName: string },
): Promise<LaunchResult> {
  const draft0 = await getActiveDraft(prisma, draftId);
  if (draft0.status === 'launched') throw new AlreadyLaunchedError();
  if (draft0.status === 'expired' || draft0.status === 'cancelled') throw new DraftGoneError();

  // Claim: только draft (или awaiting_payment при force после смены бюджета — сбрасываем в draft)
  const claimed = await prisma.trustedCampaignDraft.updateMany({
    where: { id: draftId, status: { in: ['draft', 'awaiting_payment'] }, launchedAt: null },
    data: { pendingBudgetInput: false },
  });
  if (claimed.count !== 1) throw new AlreadyLaunchedError();

  const draft = await prisma.trustedCampaignDraft.findUniqueOrThrow({ where: { id: draftId } });
  const settings = await getTrustedGlobalSettings(prisma);
  const required = requiredBalanceUsdt(
    draft.budgetUsdt,
    draft.markupRate,
    settings.fixedBalanceThresholdUsdt,
  );

  let balance = 0;
  try {
    balance = await getCryptoBotBalance();
  } catch (err) {
    console.error('[trusted-campaign] getBalance failed:', err);
    throw new Error('Не удалось прочитать баланс Crypto Pay');
  }

  const organizer = await ensureOrganizer(prisma, draft.telegramId, opts.displayName);

  // Достаточно баланса или force при balance > 0
  if (balance >= required || (opts.force && balance > 0)) {
    const event = draft.eventId
      ? await prisma.event.update({
          where: { id: draft.eventId },
          data: {
            campaignStatus: 'active',
            isActive: true,
            campaignBudget: round2(draft.budgetUsdt),
            campaignTotal: round2(draft.budgetUsdt * draft.markupRate),
          },
        })
      : await createViewsEvent(prisma, draft, organizer.id, 'active');

    const fin = await prisma.trustedCampaignDraft.updateMany({
      where: {
        id: draftId,
        status: { in: ['draft', 'awaiting_payment'] },
        launchedAt: null,
      },
      data: { status: 'launched', launchedAt: new Date(), eventId: event.id },
    });
    if (fin.count !== 1) {
      // Редкий race: другой инстанс уже запустил — не пушим повторно
      throw new AlreadyLaunchedError();
    }

    const push = await pushEventToUsers(prisma, event.id);
    const updated = await prisma.trustedCampaignDraft.findUniqueOrThrow({ where: { id: draftId } });
    return {
      kind: 'launched',
      draft: updated,
      eventId: event.id,
      balance,
      required,
      push,
      forced: !!opts.force && balance < required,
    };
  }

  // Низкий баланс → инвойс на shortfall (не меньше 1 USDT), кампания pending_payment
  const shortfall = round2(Math.max(1, required - balance));
  let eventId = draft.eventId;
  if (!eventId) {
    const event = await createViewsEvent(prisma, draft, organizer.id, 'pending_payment');
    eventId = event.id;
  } else {
    await prisma.event.update({
      where: { id: eventId },
      data: {
        campaignStatus: 'pending_payment',
        isActive: false,
        campaignBudget: round2(draft.budgetUsdt),
        campaignTotal: round2(draft.budgetUsdt * draft.markupRate),
      },
    });
  }

  const invoice = await createInvoice({
    amount: shortfall,
    description: `Пополнение для кампании «${draft.title}» (${shortfall} USDT)`,
    payload: JSON.stringify({
      type: 'trusted_topup',
      draftId: draft.id,
      eventId,
      organizerId: organizer.id,
    }),
    paidBtnUrl: getAppUrl(),
  });

  await prisma.trustedCampaignDraft.update({
    where: { id: draftId },
    data: {
      status: 'awaiting_payment',
      eventId,
      invoiceId: String(invoice.invoice_id),
      invoiceUrl: invoice.bot_invoice_url,
    },
  });

  const updated = await prisma.trustedCampaignDraft.findUniqueOrThrow({ where: { id: draftId } });
  return {
    kind: 'need_topup',
    draft: updated,
    eventId,
    balance,
    required,
    shortfall,
    invoiceUrl: invoice.bot_invoice_url,
    canForce: balance > 0,
  };
}

/** После оплаты инвойса trusted_topup — активировать и запушить (идемпотентно). */
export async function activateDraftAfterPayment(prisma: PrismaClient, draftId: string, eventId: string) {
  const fin = await prisma.trustedCampaignDraft.updateMany({
    where: {
      id: draftId,
      status: { in: ['awaiting_payment', 'draft'] },
      launchedAt: null,
    },
    data: { status: 'launched', launchedAt: new Date(), eventId },
  });

  await prisma.event.update({
    where: { id: eventId },
    data: { campaignStatus: 'active', isActive: true },
  });

  if (fin.count === 1) {
    return pushEventToUsers(prisma, eventId);
  }
  return { sent: 0, failed: 0, skipped: true as const };
}

export function formatTariffsPreview(): string {
  return (
    `Тарифы охвата:\n` +
    `• до 20 → 0 USDT\n` +
    `• 20–49 → 0.10\n` +
    `• 50–99 → 0.25\n` +
    `• 100+ → 6 USDT / 1000 (потолок 3 USDT)`
  );
}

export { TRUSTED_DEFAULTS };
