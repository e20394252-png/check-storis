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
import {
  acceptViewsParticipation,
  approveViewsPayout,
  rejectViewsRegistration,
} from '@/lib/views-payout';
import { calcViewsPayoutUsdt, getEventViewsSettings } from '@/lib/views-config';

export const dynamic = 'force-dynamic';

export async function GET() {
  const me = await getSession();
  if (!me) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  if (me.status !== 'APPROVED') return NextResponse.json({ error: 'Not approved' }, { status: 403 });

  const prisma = getPrisma();
  const where = me.isSuperAdmin ? {} : { event: { organizerId: me.id } };

  const registrations = await prisma.registration.findMany({
    where,
    include: { user: true, event: true },
    orderBy: { createdAt: 'desc' },
  });

  const serialized = registrations.map((r: any) => {
    const settings =
      r.event?.payoutMode === 'views' ? getEventViewsSettings(r.event) : null;
    const previewViews = r.viewsFinal ?? r.viewsDetected;
    const estimated =
      settings && previewViews != null
        ? calcViewsPayoutUsdt(previewViews, settings.buckets, settings.capUsdt)
        : null;
    return {
      id: r.id,
      status: r.status,
      proofUrl: r.proofUrl,
      storyUrl: r.storyUrl,
      adminNote: r.adminNote,
      paidAmount: r.paidAmount,
      proofAcceptedAt: r.proofAcceptedAt?.toISOString?.() || r.proofAcceptedAt || null,
      viewsProofUrl: r.viewsProofUrl,
      viewsSubmittedAt: r.viewsSubmittedAt?.toISOString?.() || r.viewsSubmittedAt || null,
      viewsDetected: r.viewsDetected,
      viewsFinal: r.viewsFinal,
      viewsSuspicious: r.viewsSuspicious,
      estimatedPayout: estimated,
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
        payoutMode: r.event?.payoutMode || 'fixed',
        repostRewardUsdt: r.event?.repostRewardUsdt || null,
      },
    };
  });

  return NextResponse.json({ registrations: serialized });
}

/**
 * PATCH actions:
 * - approve / reject (legacy + routing)
 * - accept_proof — views: PENDING → AWAITING_VIEWS (без оплаты)
 * - approve_views — body.views: number
 */
export async function PATCH(req: NextRequest) {
  const me = await getSession();
  if (!me) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  if (me.status !== 'APPROVED') return NextResponse.json({ error: 'Not approved' }, { status: 403 });

  const body = await req.json();
  const { registrationId, action, adminNote, views } = body;
  if (
    !registrationId ||
    !['approve', 'reject', 'accept_proof', 'approve_views'].includes(action)
  ) {
    return NextResponse.json({ error: 'Bad request' }, { status: 400 });
  }

  const prisma = getPrisma();
  const reg = await prisma.registration.findUnique({
    where: { id: registrationId },
    include: { user: true, event: { include: { organizer: true } } },
  });
  if (!reg) return NextResponse.json({ error: 'Not found' }, { status: 404 });

  if (!me.isSuperAdmin && reg.event?.organizerId !== me.id) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }

  const isViewsCampaign = !!reg.event?.isPaidRepost && reg.event.payoutMode === 'views';

  // ── reject ──
  if (action === 'reject') {
    const ok = isViewsCampaign
      ? await rejectViewsRegistration(prisma, registrationId, adminNote)
      : await rejectRegistration(prisma, registrationId, adminNote);
    if (!ok) {
      return NextResponse.json({ error: 'Already processed', code: 'ALREADY_PROCESSED' }, { status: 409 });
    }
    const telegramId = reg.user?.telegram_id;
    const eventTitle = reg.event?.title || 'Мероприятие';
    if (telegramId) {
      if (reg.event?.isPaidRepost) {
        const { notifyUserPaidRepostRejected } = await import('@/lib/notify');
        notifyUserPaidRepostRejected(telegramId, eventTitle).catch(console.error);
      } else {
        notifyRegistrationRejected(telegramId, eventTitle, adminNote, reg.user?.username).catch(console.error);
      }
    }
    return NextResponse.json({ success: true, status: 'REJECTED' });
  }

  // ── accept first proof (views) ──
  if (action === 'accept_proof' || (action === 'approve' && isViewsCampaign && reg.status === 'PENDING')) {
    try {
      const result = await acceptViewsParticipation(prisma, registrationId, adminNote);
      if (result.userTelegramId) {
        const { notifyViewsParticipationAccepted } = await import('@/lib/notify');
        notifyViewsParticipationAccepted(
          result.userTelegramId,
          result.eventTitle,
          result.reminderHours,
        ).catch(console.error);
      }
      return NextResponse.json({ success: true, status: 'AWAITING_VIEWS' });
    } catch (err) {
      if (err instanceof AlreadyProcessedError) {
        return NextResponse.json({ error: 'Already processed', code: 'ALREADY_PROCESSED' }, { status: 409 });
      }
      console.error('[admin/registrations] accept_proof:', err);
      return NextResponse.json({ error: 'Accept failed' }, { status: 500 });
    }
  }

  // ── approve views payout ──
  if (action === 'approve_views' || (action === 'approve' && isViewsCampaign && reg.status === 'VIEWS_PENDING')) {
    const viewsCount =
      views != null ? Number(views) : reg.viewsDetected != null ? Number(reg.viewsDetected) : NaN;
    if (!Number.isFinite(viewsCount) || viewsCount < 0) {
      return NextResponse.json({ error: 'views required' }, { status: 400 });
    }
    try {
      const result = await approveViewsPayout(prisma, registrationId, viewsCount, adminNote);
      if (result.userTelegramId) {
        const { notifyViewsPayoutApproved } = await import('@/lib/notify');
        notifyViewsPayoutApproved(
          result.userTelegramId,
          result.rewardAmount,
          result.views,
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
        views: result.views,
      });
    } catch (err) {
      if (err instanceof AlreadyProcessedError) {
        return NextResponse.json({ error: 'Already processed', code: 'ALREADY_PROCESSED' }, { status: 409 });
      }
      console.error('[admin/registrations] approve_views:', err);
      return NextResponse.json(
        { error: err instanceof Error ? err.message : 'Approve failed' },
        { status: 500 },
      );
    }
  }

  // ── fixed paid approve ──
  if (reg.event?.isPaidRepost && reg.event?.repostRewardUsdt && reg.event.payoutMode !== 'views') {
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

  // ── standard ──
  const ok = await approveStandardRegistration(prisma, registrationId, adminNote);
  if (!ok) {
    return NextResponse.json({ error: 'Already processed', code: 'ALREADY_PROCESSED' }, { status: 409 });
  }

  const telegramId = reg.user?.telegram_id;
  const eventTitle = reg.event?.title || 'Мероприятие';
  const eventDate = reg.event?.date
    ? new Date(reg.event.date).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' })
    : null;
  if (telegramId) {
    notifyRegistrationApproved(
      telegramId,
      eventTitle,
      eventDate,
      reg.event?.location,
      reg.user?.username,
    ).catch(console.error);
  }

  return NextResponse.json({ success: true, status: 'APPROVED' });
}
