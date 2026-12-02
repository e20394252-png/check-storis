import type { TrustedCampaignDraft } from '@prisma/client';
import { TRUSTED_DEFAULTS, formatTariffsPreview } from '@/lib/trusted-campaign';
import { requiredBalanceUsdt } from '@/lib/trusted-orgs';

function esc(s: string) {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function previewText(
  draft: TrustedCampaignDraft,
  extras?: { balanceHint?: string },
): string {
  const offer = draft.offerText ? esc(draft.offerText.slice(0, 800)) : '<i>без текста</i>';
  const link = draft.offerLink ? `\n🔗 ${esc(draft.offerLink)}` : '';
  const media =
    draft.mediaType === 'photo' ? '\n🖼 фото' : draft.mediaType === 'video' ? '\n🎬 видео' : '';
  const need = requiredBalanceUsdt(draft.budgetUsdt, draft.markupRate, null);
  return (
    `📋 <b>Черновик кампании (оплата по охвату)</b>\n\n` +
    `<b>Оффер:</b>\n${offer}${media}${link}\n\n` +
    `${formatTariffsPreview()}\n\n` +
    `💰 Бюджет выплат: <b>${draft.budgetUsdt.toFixed(2)} USDT</b>\n` +
    `× коэффициент ${draft.markupRate} → ориентир пополнения <b>${need.toFixed(2)} USDT</b>\n` +
    (extras?.balanceHint ? `\n${extras.balanceHint}\n` : '') +
    `\n⏱ Черновик до ${draft.expiresAt.toLocaleString('ru-RU')}`
  );
}

export function draftKeyboard(draftId: string) {
  const presets = TRUSTED_DEFAULTS.budgetPresets.map((n) => ({
    text: `${n} USDT`,
    callback_data: `td:b:${draftId}:${n}`,
  }));
  return {
    inline_keyboard: [
      presets.slice(0, 2),
      presets.slice(2, 4),
      [
        { text: '✏️ Свой бюджет', callback_data: `td:bi:${draftId}` },
        { text: '🚀 Запустить', callback_data: `td:l:${draftId}` },
      ],
      [{ text: '❌ Отмена', callback_data: `td:c:${draftId}` }],
    ],
  } as any;
}

export function topupKeyboard(draftId: string, payUrl: string, canForce: boolean) {
  const rows: { text: string; callback_data?: string; url?: string }[][] = [
    [{ text: '💳 Оплатить пополнение', url: payUrl }],
    [{ text: '🔄 Повторить запуск', callback_data: `td:l:${draftId}` }],
  ];
  if (canForce) {
    rows.push([{ text: '⚠️ Запустить всё равно', callback_data: `td:f:${draftId}` }]);
  }
  rows.push([{ text: '❌ Отмена', callback_data: `td:c:${draftId}` }]);
  return { inline_keyboard: rows as any };
}
