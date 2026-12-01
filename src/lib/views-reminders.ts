/**
 * Напоминания о втором скрине и истечение окна (~18ч / ~26ч).
 * Вызывается из /api/cron/views-jobs и оппортунистически из /api/me.
 */
import type { PrismaClient } from '@prisma/client';
import { getEventViewsSettings } from '@/lib/views-config';
import { viewsWindowState } from '@/lib/views-payout';
import { getAppUrl } from '@/lib/app-url';

export async function processViewsJobs(prisma: PrismaClient): Promise<{
  reminded: number;
  expired: number;
}> {
  const awaiting = await prisma.registration.findMany({
    where: { status: 'AWAITING_VIEWS', paidAmount: null },
    include: {
      user: { select: { telegram_id: true, first_name: true } },
      event: true,
    },
    take: 100,
  });

  let reminded = 0;
  let expired = 0;
  const now = new Date();

  for (const reg of awaiting) {
    if (!reg.proofAcceptedAt || !reg.event) continue;
    const settings = getEventViewsSettings(reg.event);
    const win = viewsWindowState(
      reg.proofAcceptedAt,
      settings.reminderHours,
      settings.windowMaxHours,
      now,
    );

    if (win.expired) {
      const ok = await prisma.registration.updateMany({
        where: { id: reg.id, status: 'AWAITING_VIEWS', paidAmount: null },
        data: { status: 'EXPIRED' },
      });
      if (ok.count === 1) {
        expired++;
        if (reg.user?.telegram_id) {
          const { notifyViewsExpired } = await import('@/lib/notify');
          notifyViewsExpired(reg.user.telegram_id, reg.event.title).catch(console.error);
        }
      }
      continue;
    }

    if (win.reminderDue && !reg.viewsReminderSentAt && reg.user?.telegram_id) {
      const updated = await prisma.registration.updateMany({
        where: { id: reg.id, status: 'AWAITING_VIEWS', viewsReminderSentAt: null },
        data: { viewsReminderSentAt: now },
      });
      if (updated.count === 1) {
        reminded++;
        const { notifyViewsReminder } = await import('@/lib/notify');
        notifyViewsReminder(
          reg.user.telegram_id,
          reg.event.title,
          Math.ceil(win.hoursLeft || 0),
          getAppUrl(),
        ).catch(console.error);
      }
    }
  }

  return { reminded, expired };
}
