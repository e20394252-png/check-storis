/**
 * Атомарное одобрение платного репоста + рефералка из комиссии платформы (20%).
 */
import type { PrismaClient } from '@prisma/client';

export class AlreadyProcessedError extends Error {
  constructor(message = 'Registration already processed') {
    super(message);
    this.name = 'AlreadyProcessedError';
  }
}

export const REFERRAL_PERCENT = 0.10;
export const FIRST_REPOST_BONUS = 0.10;
export const PLATFORM_COMMISSION_RATE = 0.20;

export type ApprovePaidResult = {
  rewardAmount: number;
  eventTitle: string;
  eventId: string;
  userTelegramId: bigint | null;
  campaignCompleted: boolean;
  orgTelegramId: bigint | null;
  referral?: {
    referrerTelegramId: bigint;
    amount: number;
    referralName: string;
    isFirstRepost: boolean;
  } | null;
};

type Tx = Parameters<Parameters<PrismaClient['$transaction']>[0]>[0];

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/**
 * Реферальные бонусы платятся только из комиссии кампании (20% от campaignBudget).
 * Не увеличиваем цену для организатора; если пул исчерпан — бонус не платим / режем.
 */
export async function creditReferralFromCommission(
  tx: Tx,
  params: {
    eventId: string;
    campaignBudget: number | null | undefined;
    referralPaidUsdt: number;
    userId: string;
    registrationId: string;
    rewardAmount: number;
  },
): Promise<ApprovePaidResult['referral']> {
  const user = await tx.user.findUnique({
    where: { id: params.userId },
    select: { id: true, referredById: true, username: true, first_name: true },
  });
  if (!user?.referredById) return null;

  const referrer = await tx.user.findUnique({
    where: { id: user.referredById },
    select: { id: true, telegram_id: true },
  });
  if (!referrer) return null;

  const commissionBonus = round2(params.rewardAmount * REFERRAL_PERCENT);
  const approvedCount = await tx.registration.count({
    where: { userId: user.id, status: 'APPROVED', paidAmount: { gt: 0 } },
  });
  // Текущая заявка уже APPROVED в этой транзакции
  const isFirstRepost = approvedCount <= 1;

  let desired = commissionBonus;
  if (isFirstRepost) desired = round2(desired + FIRST_REPOST_BONUS);

  const budget = params.campaignBudget ?? 0;
  const commissionPool = round2(budget * PLATFORM_COMMISSION_RATE);
  const remaining = round2(commissionPool - (params.referralPaidUsdt || 0));
  if (remaining <= 0 || desired <= 0) return null;

  const toPay = Math.min(desired, remaining);
  if (toPay <= 0) return null;

  // Атомарно резервируем место в пуле комиссии
  const reserved = await tx.$executeRaw`
    UPDATE "Event"
    SET "referralPaidUsdt" = "referralPaidUsdt" + ${toPay},
        "updatedAt" = NOW()
    WHERE id = ${params.eventId}
      AND (COALESCE("campaignBudget", 0) * ${PLATFORM_COMMISSION_RATE} - COALESCE("referralPaidUsdt", 0)) >= ${toPay}
  `;
  if (Number(reserved) !== 1) return null;

  // Распределяем: сначала % комиссии, остаток — first_repost
  let left = toPay;
  const payCommission = Math.min(commissionBonus, left);
  left = round2(left - payCommission);

  if (payCommission > 0) {
    await tx.referralEarning.create({
      data: {
        referrerId: referrer.id,
        referralId: user.id,
        registrationId: params.registrationId,
        amount: payCommission,
        type: 'commission',
      },
    });
  }

  let payFirst = 0;
  if (isFirstRepost && left > 0) {
    payFirst = Math.min(FIRST_REPOST_BONUS, left);
    if (payFirst > 0) {
      await tx.referralEarning.create({
        data: {
          referrerId: referrer.id,
          referralId: user.id,
          registrationId: params.registrationId,
          amount: payFirst,
          type: 'first_repost',
        },
      });
    }
  }

  const totalBonus = round2(payCommission + payFirst);
  if (totalBonus <= 0) return null;

  await tx.userWallet.upsert({
    where: { userId: referrer.id },
    create: { userId: referrer.id, balance: totalBonus, totalEarned: totalBonus },
    update: { balance: { increment: totalBonus }, totalEarned: { increment: totalBonus } },
  });

  return {
    referrerTelegramId: referrer.telegram_id,
    amount: totalBonus,
    referralName: user.username || user.first_name || 'Юзер',
    isFirstRepost: isFirstRepost && payFirst > 0,
  };
}

/**
 * Одобрить платную заявку: только PENDING + paidAmount IS NULL, в одной транзакции.
 */
export async function approvePaidRegistration(
  prisma: PrismaClient,
  registrationId: string,
  adminNote?: string | null,
): Promise<ApprovePaidResult> {
  return prisma.$transaction(async (tx) => {
    const reg = await tx.registration.findUnique({
      where: { id: registrationId },
      include: { user: true, event: { include: { organizer: true } } },
    });
    if (!reg) throw new Error('Registration not found');
    if (!reg.event?.isPaidRepost) {
      throw new Error('Not a paid repost registration');
    }
    // Views-mode: первый approve не платит — используйте acceptViewsParticipation / approveViewsPayout
    if ((reg.event as any).payoutMode === 'views') {
      throw new Error('Use views payout flow for this campaign');
    }
    if (!reg.event.repostRewardUsdt) {
      throw new Error('Not a paid repost registration');
    }

    const rewardAmount = reg.event.repostRewardUsdt;

    // Условный claim: только PENDING и ещё не оплачено
    const claimed = await tx.registration.updateMany({
      where: {
        id: registrationId,
        status: 'PENDING',
        paidAmount: null,
      },
      data: {
        status: 'APPROVED',
        adminNote: adminNote || null,
        paidAmount: rewardAmount,
      },
    });
    if (claimed.count !== 1) {
      throw new AlreadyProcessedError();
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

    const updatedEvent = await tx.event.update({
      where: { id: reg.eventId },
      data: { repostsFilled: { increment: 1 } },
    });

    let campaignCompleted = false;
    if (updatedEvent.repostsNeeded && updatedEvent.repostsFilled >= updatedEvent.repostsNeeded) {
      await tx.event.update({
        where: { id: reg.eventId },
        data: { campaignStatus: 'completed', isActive: false },
      });
      campaignCompleted = true;
    }

    const referral = await creditReferralFromCommission(tx, {
      eventId: reg.eventId,
      campaignBudget: updatedEvent.campaignBudget,
      referralPaidUsdt: updatedEvent.referralPaidUsdt,
      userId: reg.userId,
      registrationId,
      rewardAmount,
    });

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
    };
  });
}

/**
 * Отклонить заявку только из PENDING (атомарно).
 */
export async function rejectRegistration(
  prisma: PrismaClient,
  registrationId: string,
  adminNote?: string | null,
): Promise<boolean> {
  const result = await prisma.registration.updateMany({
    where: { id: registrationId, status: 'PENDING' },
    data: { status: 'REJECTED', adminNote: adminNote || null },
  });
  return result.count === 1;
}

/**
 * Одобрить обычную (не платную) заявку только из PENDING.
 */
export async function approveStandardRegistration(
  prisma: PrismaClient,
  registrationId: string,
  adminNote?: string | null,
): Promise<boolean> {
  const result = await prisma.registration.updateMany({
    where: { id: registrationId, status: 'PENDING' },
    data: { status: 'APPROVED', adminNote: adminNote || null },
  });
  return result.count === 1;
}
