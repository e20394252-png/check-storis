import { NextRequest, NextResponse } from 'next/server';
import { getPrisma } from '@/lib/prisma';
import { downloadTelegramFile } from '@/lib/telegram-file';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/**
 * GET /api/events/[id]/offer-media
 * Отдаёт картинку/видео оффера: imageUrl (data) или Telegram file_id.
 */
export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const prisma = getPrisma();
  const event = await prisma.event.findUnique({
    where: { id },
    select: { imageUrl: true, tgOfferFileId: true, tgOfferMediaType: true, isActive: true },
  });
  if (!event || !event.isActive) {
    return NextResponse.json({ error: 'Not found' }, { status: 404 });
  }

  if (event.imageUrl?.startsWith('data:')) {
    const m = event.imageUrl.match(/^data:([^;]+);base64,(.+)$/);
    if (m) {
      const buf = Buffer.from(m[2], 'base64');
      return new NextResponse(buf, {
        headers: {
          'Content-Type': m[1],
          'Cache-Control': 'public, max-age=86400',
        },
      });
    }
  }

  if (event.imageUrl?.startsWith('http')) {
    return NextResponse.redirect(event.imageUrl);
  }

  if (event.tgOfferFileId) {
    const file = await downloadTelegramFile(event.tgOfferFileId);
    if (!file) return NextResponse.json({ error: 'Media unavailable' }, { status: 502 });
    return new NextResponse(new Uint8Array(file.buffer), {
      headers: {
        'Content-Type': file.mime,
        'Cache-Control': 'public, max-age=3600',
      },
    });
  }

  return NextResponse.json({ error: 'No media' }, { status: 404 });
}
