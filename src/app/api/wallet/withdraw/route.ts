import { NextRequest, NextResponse } from 'next/server';
import { getPrisma } from '@/lib/prisma';
import { validateInitData, parseUserFromInitData } from '@/lib/twa';
import { cryptoBotTransfer } from '@/lib/cryptobot';

export const dynamic = 'force-dynamic';

const MIN_WITHDRAW = 1.5;
const TRANSFER_TIMEOUT_MS = 25_000;

function isAmbiguousTransferError(err: unknown): boolean {
  const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
  return /timeout|timed out|aborted|abort|network|econnreset|econnrefused|fetch failed|socket|hang up/.test(
    msg,
  );
}

async function transferWithTimeout(
  telegramUserId: bigint,
  amount: number,
  spendId: string,
) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      cryptoBotTransfer(telegramUserId, amount, spendId),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error('CryptoBot transfer timeout')),
          TRANSFER_TIMEOUT_MS,
        );
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * POST /api/wallet/withdraw — user requests a USDT withdrawal via CryptoBot Transfer
 *
 * Порядок: атомарно списать баланс + создать Withdrawal(pending) → transfer →
 * completed | failed(+refund) | needs_review(без автовозврата при неясном исходе).
 */
export async function POST(req: NextRequest) {
  try {
    const initData = req.headers.get('x-telegram-init-data') || '';
    const botToken = process.env.TELEGRAM_BOT_TOKEN || '';
    if (!validateInitData(initData, botToken)) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const tgUser = parseUserFromInitData(initData);
    if (!tgUser?.id) {
      return NextResponse.json({ error: 'Invalid user' }, { status: 400 });
    }

    const { amount: rawAmount } = await req.json();
    const amount = typeof rawAmount === 'number' ? rawAmount : parseFloat(rawAmount);
    if (!amount || !Number.isFinite(amount) || amount <= 0) {
      return NextResponse.json({ error: 'Invalid amount' }, { status: 400 });
    }
    if (amount < MIN_WITHDRAW) {
      return NextResponse.json({
        error: `Минимальная сумма вывода — ${MIN_WITHDRAW} USDT. Накопите ещё ${(MIN_WITHDRAW - amount).toFixed(2)} USDT.`,
        code: 'AMOUNT_TOO_SMALL',
      }, { status: 400 });
    }

    const prisma = getPrisma();
    const user = await prisma.user.findUnique({
      where: { telegram_id: BigInt(tgUser.id) },
      include: { wallet: true },
    });

    if (!user?.wallet) {
      return NextResponse.json({ error: 'No wallet found' }, { status: 400 });
    }

    const walletId = user.wallet.id;

    // 1) Атомарно резервируем: conditional decrement + pending withdrawal
    let withdrawalId: string;
    try {
      withdrawalId = await prisma.$transaction(async (tx) => {
        const reserved = await tx.$executeRaw`
          UPDATE "UserWallet"
          SET balance = balance - ${amount},
              "updatedAt" = NOW()
          WHERE id = ${walletId}
            AND balance >= ${amount}
        `;
        if (Number(reserved) !== 1) {
          throw new Error('INSUFFICIENT_BALANCE');
        }

        const withdrawal = await tx.withdrawal.create({
          data: {
            walletId,
            amount,
            status: 'pending',
          },
        });
        return withdrawal.id;
      });
    } catch (err: any) {
      if (err?.message === 'INSUFFICIENT_BALANCE') {
        return NextResponse.json({ error: 'Insufficient balance' }, { status: 400 });
      }
      throw err;
    }

    // 2) CryptoBot transfer (spend_id = withdrawal id)
    try {
      const result = await transferWithTimeout(user.telegram_id, amount, withdrawalId);

      await prisma.$transaction([
        prisma.withdrawal.update({
          where: { id: withdrawalId },
          data: {
            status: 'completed',
            transferId: String(result.transfer_id),
          },
        }),
        prisma.userWallet.update({
          where: { id: walletId },
          data: {
            totalPaid: { increment: amount },
          },
        }),
      ]);

      return NextResponse.json({
        success: true,
        transferId: result.transfer_id,
        amount,
      });
    } catch (transferErr: any) {
      const errMsg = transferErr?.message || 'Transfer failed';

      if (isAmbiguousTransferError(transferErr)) {
        // Неясный исход — не возвращаем баланс автоматически
        await prisma.withdrawal.update({
          where: { id: withdrawalId },
          data: {
            status: 'needs_review',
            error: errMsg,
          },
        });
        return NextResponse.json({
          error: 'Вывод принят, но подтверждение от CryptoBot не получено. Средства зарезервированы — обратитесь к администратору @andrewsochy.',
          code: 'NEEDS_REVIEW',
          withdrawalId,
        }, { status: 202 });
      }

      // Явный сбой — возвращаем баланс
      await prisma.$transaction([
        prisma.withdrawal.update({
          where: { id: withdrawalId },
          data: {
            status: 'failed',
            error: errMsg,
          },
        }),
        prisma.userWallet.update({
          where: { id: walletId },
          data: {
            balance: { increment: amount },
          },
        }),
      ]);

      if (errMsg.includes('USER_NOT_FOUND') || errMsg.toLowerCase().includes('not found')) {
        return NextResponse.json({
          error: 'Для вывода средств необходимо активировать @CryptoBot в Telegram. Нажмите Start в боте @CryptoBot и попробуйте снова.',
          code: 'CRYPTOBOT_NOT_ACTIVATED',
        }, { status: 400 });
      }
      if (errMsg.includes('AMOUNT_TOO_SMALL')) {
        return NextResponse.json({
          error: 'Сумма слишком мала для вывода через CryptoBot. Минимум — 1.5 USDT.',
          code: 'AMOUNT_TOO_SMALL',
        }, { status: 400 });
      }
      if (errMsg.includes('NOT_ENOUGH')) {
        return NextResponse.json({
          error: 'Недостаточно средств на кошельке приложения. Обратитесь к администратору @andrewsochy.',
          code: 'APP_LOW_BALANCE',
        }, { status: 400 });
      }

      return NextResponse.json({ error: errMsg }, { status: 500 });
    }
  } catch (err: any) {
    console.error('[wallet/withdraw] Error:', err);
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
