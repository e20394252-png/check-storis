import { NextRequest, NextResponse } from 'next/server';
import { getSession } from '@/lib/admin-session';
import { getPrisma } from '@/lib/prisma';

export const dynamic = 'force-dynamic';

/**
 * GET /api/admin/inspect-event?q=Лагерь&key=ADMIN_SECRET
 * Read-only: поля оффера/медиа у мероприятия + связанный trusted draft.
 */
export async function GET(req: NextRequest) {
  const me = await getSession();
  const key = req.nextUrl.searchParams.get('key');
  const adminSecret = process.env.ADMIN_SECRET || 'checkStoris2026';
  if (!me?.isSuperAdmin && key !== adminSecret) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const q = (req.nextUrl.searchParams.get('q') || '').trim();
  const id = req.nextUrl.searchParams.get('id');
  if (!q && !id) {
    return NextResponse.json({ error: 'q or id required' }, { status: 400 });
  }

  const prisma = getPrisma();
  const events = await prisma.event.findMany({
    where: id
      ? { id }
      : { title: { contains: q, mode: 'insensitive' } },
    take: 5,
    orderBy: { createdAt: 'desc' },
    select: {
      id: true,
      title: true,
      description: true,
      repostUrl: true,
      imageUrl: true,
      tgOfferFileId: true,
      tgOfferMediaType: true,
      isPaidRepost: true,
      payoutMode: true,
      campaignStatus: true,
      isActive: true,
      createdAt: true,
    },
  });

  const enriched = [];
  for (const ev of events) {
    const draft = await prisma.trustedCampaignDraft.findFirst({
      where: { eventId: ev.id },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        status: true,
        offerLink: true,
        mediaType: true,
        mediaFileId: true,
        offerText: true,
        budgetUsdt: true,
        createdAt: true,
      },
    });
    enriched.push({
      ...ev,
      imageUrl: ev.imageUrl
        ? { present: true, kind: ev.imageUrl.startsWith('data:') ? 'data' : 'url', length: ev.imageUrl.length }
        : null,
      descriptionPreview: (ev.description || '').slice(0, 280),
      description: undefined,
      draft: draft
        ? {
            ...draft,
            offerTextPreview: (draft.offerText || '').slice(0, 280),
            offerText: undefined,
            hasMediaFileId: !!draft.mediaFileId,
          }
        : null,
    });
  }

  return NextResponse.json({ events: enriched });
}
