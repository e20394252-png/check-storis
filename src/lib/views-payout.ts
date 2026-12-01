/**
 * Выплаты за репост по охвату (второй скрин с просмотрами).
 * Гарантии PR #3: claim только из нужного статуса, транзакции, без двойных выплат.
 */
import type { PrismaClient } from '@prisma/client';
import {
  AlreadyProcessedError,
  creditReferralFromCommission,
  type ApprovePaidResult,
} from '@/lib/paid-repost';
import {
  calcViewsPayoutUsdt,
  getEventViewsSettings,
  round2,
} from '@/lib/views-config';

type Tx = Parameters<Parameters<PrismaClient['$transaction']>[0]>[0];

const GLOBAL_AUTO_KEY = 'views_auto_payout';

export async function getGlobalViewsAutoPayout(prisma: PrismaClient): Promise<boolean> {
  const row = await prisma.appSetting.findUnique({ where: { key: GLOBAL_AUTO_KEY } });
  return row?.value === 'true';
}

export async function setGlobalViewsAutoPayout(prisma: PrismaClient, enabled: boolean): Promise<void> {
  await prisma.appSetting.upsert({
    where: { key: GLOBAL_AUTO_KEY },
    create: { key: GLOBAL_AUTO_KEY, value: enabled ? 'true' : 'false' },
    update: { value: enabled ? 'true' : 'false' },
  });
}

/** Авто для кампании: флаг события ИЛИ глобальный (если событие false — глобальный всё равно может включить? Нет: event.viewsAutoPayout OR global) */
export async function isViewsAutoEnabled(
  prisma: PrismaClient,
  event: { viewsAutoPayout?: boolean | null },
): Promise<boolean> {
  if (event.viewsAutoPayout) return true;
  return getGlobalViewsAutoPayout(prisma);
}

export async function getUserAverageViews(
  prisma: PrismaClient | Tx,
  userId: string,
): Promise<{ avg: number | null; samples: number }> {
  const rows = await prisma.userViewSample.findMany({
    where: { userId },
    orderBy: { createdAt: 'desc' },
    take: 20,
    select: { views: true },
  });
  if (rows.length === 0) return { avg: null, samples: 0 };
  const sum = rows.reduce((s, r) => s + r.views, 0);
  return { avg: sum / rows.length, samples: rows.length };
}

export function isSuspiciousViews(
  views: number,
  avg: number | null,
  samples: number,
  multiplier = 3,
  minSamples = 3,
): boolean {
  if (samples < minSamples || avg == null || avg <= 0) return false;
  return views > avg * multiplier;
}

/**
 * Принять первый скрин (участие) без оплаты: PENDING → AWAITING_VIEWS.
 */
export async function acceptViewsParticipation(
  prisma: PrismaClient,
  registrationId: string,
  adminNote?: string | null,
): Promise<{ eventTitle: string; userTelegramId: bigint | null; reminderHours: number }> {
  return prisma.$transaction(async (tx) => {
    const reg = await tx.registration.findUnique({
      where: { id: registrationId },
      include: { user: true, event: true },
    });
    if (!reg?.event?.isPaidRepost || reg.event.payoutMode !== 'views') {
      throw new Error('Not a views-mode campaign registration');
    }

    const claimed = await tx.registration.updateMany({
      where: {
        id: registrationId,
        status: 'PENDING',
        paidAmount: null,
      },
      data: {
        status: 'AWAITING_VIEWS',
        proofAcceptedAt: new Date(),
        adminNote: adminNote || null,
      },
    });
    if (claimed.count !== 1) throw new AlreadyProcessedError();

    // Слот участия (не выплата)
    await tx.event.update({
      where: { id: reg.eventId },
      data: { repostsFilled: { increment: 1 } },
    });

    const settings = getEventViewsSettings(reg.event);
    return {
      eventTitle: reg.event.title,
      userTelegramId: reg.user?.telegram_id ?? null,
      reminderHours: settings.reminderHours,
    };
  });
}

/**
 * Отклонить на этапе первого скрина или views.
 */
export async function rejectViewsRegistration(
  prisma: PrismaClient,
  registrationId: string,
  adminNote?: string | null,
): Promise<boolean> {
  const result = await prisma.registration.updateMany({
    where: {
      id: registrationId,
      status: { in: ['PENDING', 'AWAITING_VIEWS', 'VIEWS_PENDING'] },
      paidAmount: null,
    },
    data: { status: 'REJECTED', adminNote: adminNote || null },
  });
  return result.count === 1;
}

export type ApproveViewsResult = ApprovePaidResult & {
  views: number;
  suspicious: boolean;
  cappedByBudget: boolean;
};

/**
 * Начислить по охвату: только VIEWS_PENDING + paidAmount IS NULL.
 */
export async function approveViewsPayout(
  prisma: PrismaClient,
  registrationId: string,
  views: number,
  adminNote?: string | null,
): Promise<ApproveViewsResult> {
  if (!Number.isFinite(views) || views < 0) {
    throw new Error('Invalid views count');
  }
  const viewsInt = Math.round(views);

  return prisma.$transaction(async (tx) => {
    const reg = await tx.registration.findUnique({
      where: { id: registrationId },
      include: { user: true, event: { include: { organizer: true } } },
    });
    if (!reg?.event?.isPaidRepost || reg.event.payoutMode !== 'views') {
      throw new Error('Not a views-mode campaign registration');
    }

    const settings = getEventViewsSettings(reg.event);
    let rewardAmount = calcViewsPayoutUsdt(viewsInt, settings.buckets, settings.capUsdt);

    const { avg, samples } = await getUserAverageViews(tx, reg.userId);
    const suspicious = isSuspiciousViews(
      viewsInt,
      avg,
      samples,
      settings.suspiciousMultiplier,
      settings.suspiciousMinSamples,
    );

    // Бюджет кампании: не платим больше остатка
    const budget = reg.event.campaignBudget ?? 0;
    const alreadyPaid = reg.event.rewardsPaidUsdt ?? 0;
    const remainingBudget = round2(budget - alreadyPaid);
    let cappedByBudget = false;
    if (rewardAmount > remainingBudget) {
      rewardAmount = Math.max(0, remainingBudget);
      cappedByBudget = true;
    }
    rewardAmount = round2(rewardAmount);

    const claimed = await tx.registration.updateMany({
      where: {
        id: registrationId,
        status: 'VIEWS_PENDING',
        paidAmount: null,
      },
      data: {
        status: 'APPROVED',
        viewsFinal: viewsInt,
        viewsSuspicious: suspicious,
        paidAmount: rewardAmount,
        adminNote: adminNote || null,
      },
    });
    if (claimed.count !== 1) throw new AlreadyProcessedError();

    if (rewardAmount > 0) {
      const reserved = await tx.$executeRaw`
        UPDATE "Event"
        SET "rewardsPaidUsdt" = "rewardsPaidUsdt" + ${rewardAmount},
            "updatedAt" = NOW()
        WHERE id = ${reg.eventId}
          AND (COALESCE("campaignBudget", 0) - COALESCE("rewardsPaidUsdt", 0)) >= ${rewardAmount}
      `;
      if (Number(reserved) !== 1) {
        // Откат claim — редкий race по бюджету
        await tx.registration.update({
          where: { id: registrationId },
          data: { status: 'VIEWS_PENDING', paidAmount: null, viewsFinal: null },
        });
        throw new Error('Campaign budget exhausted');
      }

      await tx.userWallet.upsert({
        where: { userId: reg.userId },
        create: {
          userId: reg.userId,
          balance: rewardAmount,
          totalEarned: rewardAmount,
        },
        update: {
          balance: { increment: rewardAmount },
          totalEarned: { increment: rewardAmount },
        },
      });
    }

    await tx.userViewSample.create({
      data: {
        userId: reg.userId,
        registrationId,
        eventId: reg.eventId,
        views: viewsInt,
      },
    });

    // Завершение кампании: бюджет исчерпан или слоты
    const updatedEvent = await tx.event.findUnique({ where: { id: reg.eventId } });
    let campaignCompleted = false;
    if (updatedEvent) {
      const rem = round2((updatedEvent.campaignBudget ?? 0) - (updatedEvent.rewardsPaidUsdt ?? 0));
      const slotsFull =
        !!updatedEvent.repostsNeeded && updatedEvent.repostsFilled >= updatedEvent.repostsNeeded;
      if (rem <= 0 || slotsFull) {
        await tx.event.update({
          where: { id: reg.eventId },
          data: { campaignStatus: 'completed', isActive: false },
        });
        campaignCompleted = true;
      }
    }

    const referral =
      rewardAmount > 0
        ? await creditReferralFromCommission(tx, {
            eventId: reg.eventId,
            campaignBudget: updatedEvent?.campaignBudget,
            referralPaidUsdt: updatedEvent?.referralPaidUsdt ?? 0,
            userId: reg.userId,
            registrationId,
            rewardAmount,
          })
        : null;

    const orgTelegramId =
      reg.event.organizer?.telegram_id ||
      (reg.event.organizerId
        ? (
            await tx.organizer.findUnique({
              where: { id: reg.event.organizerId },
              select: { telegram_id: true },
            })
          )?.telegram_id ?? null
        : null);

    return {
      rewardAmount,
      eventTitle: reg.event.title,
      eventId: reg.eventId,
      userTelegramId: reg.user?.telegram_id ?? null,
      campaignCompleted,
      orgTelegramId,
      referral,
      views: viewsInt,
      suspicious,
      cappedByBudget,
    };
  });
}

export function viewsWindowState(
  proofAcceptedAt: Date | null | undefined,
  reminderHours: number,
  windowMaxHours: number,
  now = new Date(),
): {
  open: boolean;
  expired: boolean;
  reminderDue: boolean;
  hoursLeft: number | null;
} {
  if (!proofAcceptedAt) {
    return { open: false, expired: false, reminderDue: false, hoursLeft: null };
  }
  const elapsedMs = now.getTime() - proofAcceptedAt.getTime();
  const elapsedH = elapsedMs / 3600000;
  const expired = elapsedH > windowMaxHours;
  const open = !expired;
  const reminderDue = elapsedH >= reminderHours && !expired;
  const hoursLeft = expired ? 0 : Math.max(0, windowMaxHours - elapsedH);
  return { open, expired, reminderDue, hoursLeft };
}
