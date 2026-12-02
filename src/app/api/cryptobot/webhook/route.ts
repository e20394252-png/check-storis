import { NextRequest, NextResponse } from 'next/server';
import { Prisma } from '@prisma/client';
import { getPrisma } from '@/lib/prisma';
import { verifyCryptoBotSignature } from '@/lib/cryptobot';

export const dynamic = 'force-dynamic';

/**
 * POST /api/cryptobot/webhook
 * CryptoBot calls this when an invoice is paid.
 * Идемпотентность: один invoice_id обрабатывается ровно один раз.
 */
export async function POST(req: NextRequest) {
  try {
    const rawBody = await req.text();
    const signature = req.headers.get('crypto-pay-api-signature') || '';

    // Verify signature
    if (!verifyCryptoBotSignature(rawBody, signature)) {
      console.warn('[cryptobot-webhook] Invalid signature');
      return NextResponse.json({ error: 'Invalid signature' }, { status: 403 });
    }

    const body = JSON.parse(rawBody);

    if (body.update_type !== 'invoice_paid') {
      return NextResponse.json({ ok: true }); // ignore non-payment updates
    }

    const invoice = body.payload;
    if (!invoice?.payload) {
      console.warn('[cryptobot-webhook] No payload in invoice');
      return NextResponse.json({ ok: true });
    }

    const invoiceId = invoice.invoice_id != null ? String(invoice.invoice_id) : '';
    if (!invoiceId) {
      console.warn('[cryptobot-webhook] Missing invoice_id');
      return NextResponse.json({ ok: true });
    }

    let parsed: {
      type?: string;
      draftId?: string;
      eventId?: string;
      organizerId?: string;
      additionalSlots?: number;
      additionalBudget?: number;
    };
    try {
      parsed = JSON.parse(invoice.payload);
    } catch {
      console.warn('[cryptobot-webhook] Bad invoice payload JSON');
      return NextResponse.json({ ok: true });
    }

    const { eventId, organizerId, additionalSlots, additionalBudget, draftId, type } = parsed;
    const paidAmount = parseFloat(invoice.amount);

    const prisma = getPrisma();

    // Идемпотентность: повторный invoice_paid — no-op
    try {
      await prisma.processedCryptoInvoice.create({
        data: {
          invoiceId,
          eventId: eventId || null,
          amount: Number.isFinite(paidAmount) ? paidAmount : null,
        },
      });
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        return NextResponse.json({ ok: true, duplicate: true });
      }
      throw err;
    }

    if (!eventId) {
      // например admin_deposit — деньги уже на балансе CryptoBot app
      return NextResponse.json({ ok: true });
    }

    const event = await prisma.event.findUnique({
      where: { id: eventId },
      include: { organizer: true },
    });

    if (!event) {
      console.error('[cryptobot-webhook] Event not found:', eventId);
      return NextResponse.json({ ok: true });
    }

    if (type === 'trusted_topup' && draftId) {
      const { activateDraftAfterPayment } = await import('@/lib/trusted-campaign');
      const push = await activateDraftAfterPayment(prisma, draftId, eventId);
      const orgTelegramId = event.organizer?.telegram_id;
      if (orgTelegramId) {
        const { notifyOrgPaymentReceived } = await import('@/lib/notify');
        notifyOrgPaymentReceived(
          orgTelegramId,
          event.title,
          Number.isFinite(paidAmount) ? paidAmount : 0,
        ).catch(console.error);
        try {
          const { bot } = await import('@/lib/bot');
          await bot.telegram.sendMessage(
            Number(orgTelegramId),
            `✅ Пополнение получено, кампания «${event.title}» запущена` +
              (push && 'sent' in push ? `\nРассылка: ${push.sent} ок` : ''),
          );
        } catch (e) {
          console.error('[cryptobot-webhook] trusted notify:', e);
        }
      }
      if (organizerId) {
        await prisma.organizerBalance.upsert({
          where: { organizerId },
          create: {
            organizerId,
            balance: 0,
            totalDeposited: Number.isFinite(paidAmount) ? paidAmount : 0,
            totalSpent: 0,
          },
          update: {
            totalDeposited: { increment: Number.isFinite(paidAmount) ? paidAmount : 0 },
          },
        });
      }
      return NextResponse.json({ ok: true, trusted: true });
    }

    if (additionalBudget && additionalBudget > 0) {
      const add = Math.round(Number(additionalBudget) * 100) / 100;
      const newBudget = Math.round(((event.campaignBudget || 0) + add) * 100) / 100;
      const newTotal = Math.round(newBudget * 1.2 * 100) / 100;
      await prisma.event.update({
        where: { id: eventId },
        data: {
          campaignBudget: newBudget,
          campaignTotal: newTotal,
          campaignStatus: 'active',
          isActive: true,
        },
      });
    } else if (additionalSlots && additionalSlots > 0) {
      const newRepostsNeeded = (event.repostsNeeded || 0) + additionalSlots;
      const newBudget = (event.repostRewardUsdt || 0) * newRepostsNeeded;
      const newTotal = Math.round(newBudget * 1.2 * 100) / 100;

      await prisma.event.update({
        where: { id: eventId },
        data: {
          repostsNeeded: newRepostsNeeded,
          campaignBudget: newBudget,
          campaignTotal: newTotal,
          campaignStatus: 'active',
        },
      });
    } else {
      await prisma.event.update({
        where: { id: eventId },
        data: {
          campaignStatus: 'active',
          isActive: true,
        },
      });
    }

    if (organizerId) {
      await prisma.organizerBalance.upsert({
        where: { organizerId },
        create: {
          organizerId,
          balance: 0,
          totalDeposited: Number.isFinite(paidAmount) ? paidAmount : 0,
          totalSpent: 0,
        },
        update: {
          totalDeposited: { increment: Number.isFinite(paidAmount) ? paidAmount : 0 },
        },
      });
    }

    const orgTelegramId = event.organizer?.telegram_id;
    if (orgTelegramId && Number.isFinite(paidAmount)) {
      const { notifyOrgPaymentReceived } = await import('@/lib/notify');
      notifyOrgPaymentReceived(
        orgTelegramId,
        event.title,
        paidAmount,
        additionalSlots && additionalSlots > 0 ? additionalSlots : undefined,
      ).catch(console.error);
    }

    return NextResponse.json({ ok: true });
  } catch (err: any) {
    console.error('[cryptobot-webhook] Error:', err);
    return NextResponse.json({ ok: true }); // always 200 to prevent retries on our errors
  }
}
