import { NextRequest, NextResponse } from 'next/server';
import { getPrisma } from '@/lib/prisma';
import { getSession } from '@/lib/admin-session';
import { notifyRegistrationApproved, notifyRegistrationRejected } from '@/lib/notify';
import {
  AlreadyProcessedError,
  approvePaidRegistration,
  approveStandardRegistration,
  rejectRegistration,
} from '@/lib/paid-repost';

export const dynamic = 'force-dynamic';

// GET /api/admin/registrations — заявки для текущего организатора
export async function GET() {
  const me = await getSession();
  if (!me) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  if (me.status !== 'APPROVED') return NextResponse.json({ error: 'Not approved' }, { status: 403 });

  const prisma = getPrisma();

  // Суперадмин видит все, остальные — только свои
  const where = me.isSuperAdmin ? {} : { event: { organizerId: me.id } };

  const registrations = await prisma.registration.findMany({
    where,
    include: { user: true, event: true },
    orderBy: { createdAt: 'desc' },
  });

  // Убираем BigInt для JSON
  const serialized = registrations.map((r: any) => ({
    id: r.id,
    status: r.status,
    proofUrl: r.proofUrl,
    storyUrl: r.storyUrl,
    adminNote: r.adminNote,
    paidAmount: r.paidAmount,
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
    user: {
      first_name: r.user?.first_name || null,
      username: r.user?.username || null,
    },
    event: {
      id: r.event?.id,
      title: r.event?.title || null,
      isPaidRepost: r.event?.isPaidRepost || false,
      repostRewardUsdt: r.event?.repostRewardUsdt || null,
    },
  }));

  return NextResponse.json({ registrations: serialized });
}

// PATCH /api/admin/registrations — одобрить/отклонить заявку
export async function PATCH(req: NextRequest) {
  const me = await getSession();
  if (!me) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  if (me.status !== 'APPROVED') return NextResponse.json({ error: 'Not approved' }, { status: 403 });

  const { registrationId, action, adminNote } = await req.json();
  if (!registrationId || !['approve', 'reject'].includes(action)) {
    return NextResponse.json({ error: 'Bad request' }, { status: 400 });
  }

  const prisma = getPrisma();
  const reg = await prisma.registration.findUnique({
    where: { id: registrationId },
    include: { user: true, event: { include: { organizer: true } } },
  });
  if (!reg) return NextResponse.json({ error: 'Not found' }, { status: 404 });

  // Проверяем право доступа
  if (!me.isSuperAdmin && reg.event?.organizerId !== me.id) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }

  // === Reject (атомарно только из PENDING) ===
  if (action === 'reject') {
    const ok = await rejectRegistration(prisma, registrationId, adminNote);
    if (!ok) {
      return NextResponse.json({ error: 'Already processed', code: 'ALREADY_PROCESSED' }, { status: 409 });
    }

    const telegramId = reg.user?.telegram_id;
    const eventTitle = reg.event?.title || 'Мероприятие';
    const username = reg.user?.username;

    if (telegramId) {
      if (reg.event?.isPaidRepost) {
        const { notifyUserPaidRepostRejected } = await import('@/lib/notify');
        notifyUserPaidRepostRejected(telegramId, eventTitle).catch(console.error);
      } else {
        notifyRegistrationRejected(telegramId, eventTitle, adminNote, username).catch(console.error);
      }
    }

    return NextResponse.json({ success: true, status: 'REJECTED' });
  }

  // === Approve paid ===
  if (reg.event?.isPaidRepost && reg.event?.repostRewardUsdt) {
    try {
      const result = await approvePaidRegistration(prisma, registrationId, adminNote);

      if (result.userTelegramId) {
        const { notifyUserPaidRepostApproved } = await import('@/lib/notify');
        notifyUserPaidRepostApproved(
          result.userTelegramId,
          result.rewardAmount,
          result.eventTitle,
        ).catch(console.error);
      }

      if (result.campaignCompleted && result.orgTelegramId) {
        const { notifyOrgCampaignCompleted } = await import('@/lib/notify');
        notifyOrgCampaignCompleted(result.orgTelegramId, result.eventTitle).catch(console.error);
      }

      if (result.referral) {
        const { notifyReferrerBonus } = await import('@/lib/notify');
        notifyReferrerBonus(
          result.referral.referrerTelegramId,
          result.referral.amount,
          result.referral.referralName,
          result.referral.isFirstRepost,
        ).catch(console.error);
      }

      return NextResponse.json({
        success: true,
        status: 'APPROVED',
        paidAmount: result.rewardAmount,
      });
    } catch (err) {
      if (err instanceof AlreadyProcessedError) {
        return NextResponse.json({ error: 'Already processed', code: 'ALREADY_PROCESSED' }, { status: 409 });
      }
      console.error('[admin/registrations] paid approve error:', err);
      return NextResponse.json({ error: 'Approve failed' }, { status: 500 });
    }
  }

  // === Approve standard (non-paid) ===
  const ok = await approveStandardRegistration(prisma, registrationId, adminNote);
  if (!ok) {
    return NextResponse.json({ error: 'Already processed', code: 'ALREADY_PROCESSED' }, { status: 409 });
  }

  const telegramId = reg.user?.telegram_id;
  const username = reg.user?.username;
  const eventTitle = reg.event?.title || 'Мероприятие';
  const eventDate = reg.event?.date
    ? new Date(reg.event.date).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' })
    : null;
  const eventLoc = reg.event?.location;

  if (telegramId) {
    notifyRegistrationApproved(telegramId, eventTitle, eventDate, eventLoc, username).catch(console.error);
  }

  return NextResponse.json({ success: true, status: 'APPROVED' });
}
