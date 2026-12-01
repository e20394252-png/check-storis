import { NextRequest, NextResponse } from 'next/server';
import { getPrisma } from '@/lib/prisma';
import { validateInitData, parseUserFromInitData } from '@/lib/twa';
import { notifyAdminNewRegistration } from '@/lib/notify';
import { calcViewsPayoutUsdt, getEventViewsSettings } from '@/lib/views-config';
import { detectViewsFromScreenshot, hasViewsOcrProvider } from '@/lib/views-ocr';
import {
  approveViewsPayout,
  getUserAverageViews,
  isSuspiciousViews,
  isViewsAutoEnabled,
  viewsWindowState,
} from '@/lib/views-payout';
import { AlreadyProcessedError } from '@/lib/paid-repost';
import { processViewsJobs } from '@/lib/views-reminders';

export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const { initData, eventId, proofBase64, storyUrl, stage } = body;
    const submitStage = stage === 'views' ? 'views' : 'proof';

    const botToken = process.env.TELEGRAM_BOT_TOKEN || '';
    if (!validateInitData(initData, botToken)) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const tgUser = parseUserFromInitData(initData);
    if (!tgUser?.id) {
      return NextResponse.json({ error: 'Invalid user data' }, { status: 400 });
    }

    if (!proofBase64) {
      return NextResponse.json({ error: 'Screenshot required' }, { status: 400 });
    }

    if (!eventId) {
      return NextResponse.json({ error: 'Event ID required' }, { status: 400 });
    }

    const prisma = getPrisma();
    // Оппортунистически: напоминания/expiry
    processViewsJobs(prisma).catch(console.error);

    const user = await prisma.user.upsert({
      where: { telegram_id: BigInt(tgUser.id) },
      update: {
        username: tgUser.username || null,
        first_name: tgUser.first_name || null,
      },
      create: {
        telegram_id: BigInt(tgUser.id),
        username: tgUser.username || null,
        first_name: tgUser.first_name || null,
      },
    });

    const event = await prisma.event.findUnique({
      where: { id: eventId },
      include: { organizer: true },
    });
    if (!event) {
      return NextResponse.json({ error: 'Event not found' }, { status: 404 });
    }

    const proofUrl = proofBase64.startsWith('data:')
      ? proofBase64
      : `data:image/jpeg;base64,${proofBase64}`;

    const displayName = tgUser.first_name || tgUser.username || 'Пользователь';

    // ─── Второй скрин: просмотры ───
    if (submitStage === 'views') {
      if (!event.isPaidRepost || event.payoutMode !== 'views') {
        return NextResponse.json({ error: 'Views submit only for views campaigns' }, { status: 400 });
      }

      const existing = await prisma.registration.findUnique({
        where: { userId_eventId: { userId: user.id, eventId } },
      });
      if (!existing || existing.status !== 'AWAITING_VIEWS') {
        return NextResponse.json(
          { error: 'Сначала нужно подтверждение первого скрина', code: 'NOT_AWAITING_VIEWS' },
          { status: 400 },
        );
      }
      if (existing.paidAmount != null) {
        return NextResponse.json({ error: 'Already paid', code: 'ALREADY_APPROVED' }, { status: 409 });
      }

      const settings = getEventViewsSettings(event);
      const win = viewsWindowState(
        existing.proofAcceptedAt,
        settings.reminderHours,
        settings.windowMaxHours,
      );
      if (win.expired) {
        await prisma.registration.updateMany({
          where: { id: existing.id, status: 'AWAITING_VIEWS' },
          data: { status: 'EXPIRED' },
        });
        return NextResponse.json({ error: 'Окно для скрина просмотров закрыто', code: 'EXPIRED' }, { status: 400 });
      }

      // OCR (опционально, OpenRouter)
      let viewsDetected: number | null = null;
      let ocrConfidence: string = 'none';
      let ocrOk = false;
      let looksLikeStory: boolean | null = null;
      if (hasViewsOcrProvider()) {
        const ocr = await detectViewsFromScreenshot(proofUrl);
        viewsDetected = ocr.views;
        ocrConfidence = ocr.confidence;
        ocrOk = ocr.ok;
        looksLikeStory = ocr.looksLikeTelegramStory ?? null;
        if (ocr.error) console.warn('[register/views] OCR:', ocr.error, ocr.model);
      }

      const { avg, samples } = await getUserAverageViews(prisma, user.id);
      const suspicious =
        viewsDetected != null &&
        isSuspiciousViews(
          viewsDetected,
          avg,
          samples,
          settings.suspiciousMultiplier,
          settings.suspiciousMinSamples,
        );

      const moved = await prisma.registration.updateMany({
        where: { id: existing.id, status: 'AWAITING_VIEWS', paidAmount: null },
        data: {
          status: 'VIEWS_PENDING',
          viewsProofUrl: proofUrl,
          viewsSubmittedAt: new Date(),
          viewsDetected,
          viewsSuspicious: suspicious || looksLikeStory === false,
        },
      });
      if (moved.count !== 1) {
        return NextResponse.json({ error: 'Already processed', code: 'ALREADY_PROCESSED' }, { status: 409 });
      }

      const estimated =
        viewsDetected != null
          ? calcViewsPayoutUsdt(viewsDetected, settings.buckets, settings.capUsdt)
          : 0;
      const uncapped =
        viewsDetected != null
          ? calcViewsPayoutUsdt(viewsDetected, settings.buckets, 0)
          : 0;
      const hitsCap = settings.capUsdt > 0 && uncapped > settings.capUsdt;

      const autoOn = await isViewsAutoEnabled(prisma, event);
      const canAuto =
        autoOn &&
        ocrOk &&
        viewsDetected != null &&
        ocrConfidence !== 'low' &&
        ocrConfidence !== 'none' &&
        looksLikeStory !== false &&
        !suspicious &&
        !hitsCap;

      if (canAuto) {
        try {
          const result = await approveViewsPayout(prisma, existing.id, viewsDetected!);
          if (result.userTelegramId) {
            const { notifyViewsPayoutApproved } = await import('@/lib/notify');
            notifyViewsPayoutApproved(
              result.userTelegramId,
              result.rewardAmount,
              result.views,
              result.eventTitle,
            ).catch(console.error);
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
            status: 'approved',
            auto: true,
            paidAmount: result.rewardAmount,
            views: result.views,
          });
        } catch (err) {
          if (!(err instanceof AlreadyProcessedError)) {
            console.error('[register/views] auto payout failed, fall back to manual:', err);
          }
        }
      }

      // Ручная модерация
      if (event.organizer?.telegram_id) {
        const { notifyOrgViewsModeration } = await import('@/lib/notify');
        notifyOrgViewsModeration({
          orgTelegramId: event.organizer.telegram_id,
          registrationId: existing.id,
          displayName,
          username: tgUser.username,
          eventTitle: event.title,
          viewsDetected,
          estimatedPayout: estimated,
          suspicious,
          viewsProofUrl: proofUrl,
        }).catch(console.error);
      }

      return NextResponse.json({
        success: true,
        status: 'views_pending',
        viewsDetected,
        estimatedPayout: estimated,
        needsManualReview: true,
      });
    }

    // ─── Первый скрин (participation / fixed) ───
    if (event.isPaidRepost) {
      if (event.campaignStatus !== 'active') {
        return NextResponse.json({ error: 'Campaign is not active' }, { status: 400 });
      }
      if (event.repostsNeeded && event.repostsFilled >= event.repostsNeeded) {
        return NextResponse.json({ error: 'Campaign slots are full' }, { status: 400 });
      }
      if (!storyUrl) {
        return NextResponse.json({ error: 'Story link is required for paid campaigns' }, { status: 400 });
      }
    }

    const existing = await prisma.registration.findUnique({
      where: { userId_eventId: { userId: user.id, eventId } },
    });

    if (
      existing &&
      (existing.status === 'APPROVED' ||
        existing.status === 'AWAITING_VIEWS' ||
        existing.status === 'VIEWS_PENDING' ||
        existing.status === 'EXPIRED' ||
        (existing.paidAmount != null && existing.paidAmount > 0))
    ) {
      return NextResponse.json(
        {
          error: 'Вы уже участвуете в этом мероприятии',
          code: 'ALREADY_APPROVED',
        },
        { status: 409 },
      );
    }

    let registration;
    if (existing) {
      registration = await prisma.registration.update({
        where: { id: existing.id },
        data: {
          proofUrl,
          storyUrl: storyUrl || null,
          status: 'PENDING',
          adminNote: null,
        },
      });
    } else {
      registration = await prisma.registration.create({
        data: {
          userId: user.id,
          eventId,
          proofUrl,
          storyUrl: storyUrl || null,
          status: 'PENDING',
        },
      });
    }

    if (event.isPaidRepost && event.organizer?.telegram_id) {
      const { notifyOrgNewPaidRepost } = await import('@/lib/notify');
      notifyOrgNewPaidRepost(
        event.organizer.telegram_id,
        registration.id,
        displayName,
        tgUser.username,
        storyUrl,
        event.title,
      ).catch(console.error);
    } else {
      notifyAdminNewRegistration(registration.id, displayName, tgUser.username, proofUrl).catch(console.error);

      if (event.organizer?.telegram_id) {
        const { notifyOrgNewSubmission } = await import('@/lib/notify');
        notifyOrgNewSubmission(
          event.organizer.telegram_id,
          displayName,
          tgUser.username,
          event.title,
        ).catch(console.error);
      }
    }

    return NextResponse.json({ success: true, status: 'pending' });
  } catch (err) {
    console.error('[api/register] Error:', err);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
