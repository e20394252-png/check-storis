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

  const cors = {
    'Access-Control-Allow-Origin': '*',
    'Cache-Control': 'public, max-age=3600',
  };

  if (event.imageUrl?.startsWith('data:')) {
    const m = event.imageUrl.match(/^data:([^;]+);base64,(.+)$/);
    if (m) {
      const buf = Buffer.from(m[2], 'base64');
      return new NextResponse(buf, {
        headers: {
          ...cors,
          'Content-Type': m[1],
          'Content-Disposition': 'inline',
        },
      });
    }
  }

  // Не редиректим: shareToStory нужен прямой HTTPS с Content-Type image/* или video/mp4
  if (event.imageUrl?.startsWith('http')) {
    try {
      const upstream = await fetch(event.imageUrl);
      if (!upstream.ok) {
        return NextResponse.json({ error: 'Upstream media failed' }, { status: 502 });
      }
      const buf = Buffer.from(await upstream.arrayBuffer());
      const ctype =
        upstream.headers.get('content-type') ||
        (event.tgOfferMediaType === 'video' ? 'video/mp4' : 'image/jpeg');
      return new NextResponse(buf, {
        headers: {
          ...cors,
          'Content-Type': ctype,
          'Content-Disposition': 'inline',
        },
      });
    } catch {
      return NextResponse.json({ error: 'Upstream fetch error' }, { status: 502 });
    }
  }

  if (event.tgOfferFileId) {
    const file = await downloadTelegramFile(event.tgOfferFileId);
    if (!file) return NextResponse.json({ error: 'Media unavailable' }, { status: 502 });
    return new NextResponse(new Uint8Array(file.buffer), {
      headers: {
        ...cors,
        'Content-Type': file.mime,
        'Content-Disposition': 'inline',
      },
    });
  }

  return NextResponse.json({ error: 'No media' }, { status: 404 });
}

export async function OPTIONS() {
  return new NextResponse(null, {
    status: 204,
    headers: {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, OPTIONS',
      'Access-Control-Allow-Headers': '*',
    },
  });
}
