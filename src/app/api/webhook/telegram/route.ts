import { NextRequest, NextResponse } from 'next/server';
import { bot } from '@/lib/bot';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Решаем, наше ли это обновление (иначе прокси в LeadTech).
 * Важно: доверенные офферы в ЛС и callbacks views/td должны доходить до bot.ts.
 */
async function isOurTelegramUpdate(body: any): Promise<boolean> {
  const text: string = body?.message?.text || '';
  const callbackData: string = body?.callback_query?.data || '';

  if (
    text.includes('/start login_') ||
    text.includes('/start ref_') ||
    text.trim() === '/viewsauto' ||
    text.startsWith('/viewsauto@') ||
    callbackData.startsWith('reg:') ||
    callbackData.startsWith('paid_reg:') ||
    callbackData.startsWith('views_reg:') ||
    callbackData.startsWith('views_auto:') ||
    callbackData.startsWith('td:')
  ) {
    return true;
  }

  // ЛС от доверенного ID: текст/подпись/фото/видео (не команды)
  const msg = body?.message;
  if (!msg || msg.chat?.type !== 'private' || !msg.from?.id) return false;
  if (typeof text === 'string' && text.startsWith('/')) return false;

  const hasContent = !!(
    (typeof text === 'string' && text.trim()) ||
    (typeof msg.caption === 'string' && msg.caption.trim()) ||
    (Array.isArray(msg.photo) && msg.photo.length) ||
    msg.video?.file_id
  );
  if (!hasContent) return false;

  try {
    const { getPrisma } = await import('@/lib/prisma');
    const { findTrustedByTelegramId } = await import('@/lib/trusted-orgs');
    const trusted = await findTrustedByTelegramId(getPrisma(), BigInt(msg.from.id));
    return !!trusted;
  } catch (err) {
    console.error('[webhook/telegram] trusted lookup:', err);
    return false;
  }
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const ours = await isOurTelegramUpdate(body);

    if (ours) {
      await bot.handleUpdate(body);
    } else {
      const lidtechWebhook =
        process.env.LIDTECH_BOT_WEBHOOK_URL ||
        'https://b860998.leadteh.ru/webhooks/telegram/610732:jHNcejZ9JzDkhaV6u48fWNm5SrkBj8Z6H2fLqH7JhqVrmN0SSPgA3YiSnTe1NtKl';
      if (lidtechWebhook) {
        fetch(lidtechWebhook, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        }).catch((err) => console.error('[proxy->lidtech]', err));
      }
    }

    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error('[webhook/telegram] Error:', err);
    return NextResponse.json({ error: 'Internal error' }, { status: 500 });
  }
}
