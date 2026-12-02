import { NextRequest, NextResponse } from 'next/server';
import { getPrisma } from '@/lib/prisma';
import { validateInitData, parseUserFromInitData } from '@/lib/twa';
import { sendOfferToUser } from '@/lib/telegram-file';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/**
 * POST /api/events/[id]/send-offer
 * Body: { initData }
 * Если нет repostUrl — присылает оффер (медиа+текст) участнику в ЛС бота.
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const body = await req.json();
    const initData = body.initData || '';
    const botToken = process.env.TELEGRAM_BOT_TOKEN || '';
    if (!validateInitData(initData, botToken)) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    const tgUser = parseUserFromInitData(initData);
    if (!tgUser?.id) return NextResponse.json({ error: 'Invalid user' }, { status: 400 });

    const prisma = getPrisma();
    const event = await prisma.event.findUnique({ where: { id } });
    if (!event || !event.isActive) {
      return NextResponse.json({ error: 'Event not found' }, { status: 404 });
    }

    if (event.repostUrl) {
      return NextResponse.json({
        success: true,
        mode: 'link',
        url: event.repostUrl,
      });
    }

    const hasMedia = !!(event.tgOfferFileId || event.imageUrl);
    const hasText = !!(event.description || event.title);
    if (!hasMedia && !hasText) {
      return NextResponse.json({ error: 'Нет материала для репоста' }, { status: 400 });
    }

    const ok = await sendOfferToUser({
      telegramId: BigInt(tgUser.id),
      text: event.description,
      mediaType: event.tgOfferMediaType,
      fileId: event.tgOfferFileId,
      imageDataUrl: event.imageUrl,
      title: event.title,
      eventId: event.id,
    });

    if (!ok) {
      return NextResponse.json({ error: 'Не удалось отправить в чат с ботом' }, { status: 502 });
    }

    return NextResponse.json({
      success: true,
      mode: 'dm',
      message: 'Отправили оффер в чат с ботом — перешлите/выложите в сторис',
    });
  } catch (err: any) {
    console.error('[send-offer]', err);
    return NextResponse.json({ error: err.message || 'Error' }, { status: 500 });
  }
}
