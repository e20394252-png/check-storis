/**
 * Telegram notification helper for check-storis
 * Sends messages to users via Bot API using simple fetch
 */

import { getAdminUrl, getAppUrl } from '@/lib/app-url';

const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;

async function sendMessage(chatId: string | number | bigint, text: string, extra?: object): Promise<boolean> {
  if (!BOT_TOKEN) {
    console.warn('[notify] TELEGRAM_BOT_TOKEN not set, skipping notification');
    return false;
  }
  try {
    const res = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: chatId.toString(),
        text,
        parse_mode: 'HTML',
        ...extra,
      }),
    });
    if (!res.ok) {
      const err = await res.text();
      console.error('[notify] Telegram API error:', err);
      return false;
    }
    return true;
  } catch (err) {
    console.error('[notify] Failed to send notification:', err);
    return false;
  }
}

export function escapeHtml(text: string): string {
  if (!text) return '';
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/** Конвертирует markdown-разметку из описания мероприятия в Telegram HTML */
export function markdownToTgHtml(text: string): string {
  if (!text) return '';
  return escapeHtml(text)
    .replace(/\*\*(.+?)\*\*/g, '<b>$1</b>')
    .replace(/__(.+?)__/g, '<i>$1</i>')
    .replace(/~~(.+?)~~/g, '<s>$1</s>')
    .replace(/`(.+?)`/g, '<code>$1</code>')
    .replace(/\[(.+?)\]\((.+?)\)/g, '<a href="$2">$1</a>');
}

async function sendPhoto(
  chatId: string | number | bigint,
  base64Image: string,
  caption: string,
  replyMarkup: object
) {
  if (!BOT_TOKEN) return false;
  try {
    const base64Data = base64Image.replace(/^data:image\/\w+;base64,/, '');
    const buffer = Buffer.from(base64Data, 'base64');

    // Use Telegraf's telegram helper — handles multipart correctly
    const { bot } = await import('@/lib/bot');
    await bot.telegram.sendPhoto(
      chatId.toString(),
      { source: buffer },
      {
        caption,
        parse_mode: 'HTML',
        reply_markup: replyMarkup as any,
      }
    );
    return true;
  } catch (err) {
    console.error('[notify] sendPhoto failed, will send text fallback:', err);
    return false;
  }
}


const openAppButton = {
  reply_markup: JSON.stringify({
    inline_keyboard: [[{ text: '📱 Открыть приложение', web_app: { url: getAppUrl() } }]],
  }),
};

const tryAgainButton = {
  reply_markup: JSON.stringify({
    inline_keyboard: [[{ text: '📸 Попробовать снова', web_app: { url: getAppUrl() } }]],
  }),
};

// ─── Notification functions ────────────────────────────────────────────────

/** Send notification when admin approves registration */
export async function notifyRegistrationApproved(
  telegramId: bigint,
  eventTitle: string,
  eventDate?: string | null,
  eventLocation?: string | null,
  username?: string | null
) {
  await sendMessage(telegramId,
    `🎉 <b>Регистрация подтверждена!</b>\n\n` +
    `Ты в списке участников <b>${escapeHtml(eventTitle)}</b> ✅\n\n` +
    (eventDate ? `📅 Дата: ${escapeHtml(eventDate)}\n` : '') +
    (eventLocation ? `📍 Место: ${escapeHtml(eventLocation)}\n` : '') +
    `\nДо встречи!`,
    openAppButton
  );
}

/** Send notification when admin rejects registration */
export async function notifyRegistrationRejected(
  telegramId: bigint,
  eventTitle: string,
  adminNote?: string | null,
  username?: string | null
) {
  await sendMessage(telegramId,
    `⚠️ <b>Скриншот не прошёл проверку</b>\n\n` +
    `К сожалению, мы не смогли подтвердить твой репост для <b>${escapeHtml(eventTitle)}</b>.\n\n` +
    (adminNote ? `Причина: ${escapeHtml(adminNote)}\n\n` : '') +
    `Загрузи скриншот повторно — убедись, что репост виден в твоём профиле.`,
    tryAgainButton
  );
}

/** Notify admin(s) about new pending registration — sends photo + buttons
 *  Supports multiple admins via ADMIN_CHAT_IDS="id1,id2" env var
 *  Falls back to single ADMIN_CHAT_ID for backward compat
 */
export async function notifyAdminNewRegistration(
  registrationId: string,
  userName: string,
  username?: string | null,
  proofBase64?: string | null
) {
  // Support both ADMIN_CHAT_IDS (comma-separated) and legacy ADMIN_CHAT_ID
  const raw = process.env.ADMIN_CHAT_IDS || process.env.ADMIN_CHAT_ID || '';
  const adminIds = raw.split(',').map(s => s.trim()).filter(Boolean);
  if (adminIds.length === 0) return;

  const caption =
    `🔔 <b>Новая заявка на проверку!</b>\n\n` +
    `👤 ${escapeHtml(userName)}${username ? ` (@${escapeHtml(username)})` : ''}\n\n` +
    `<a href="${getAdminUrl()}">Открыть панель модератора →</a>`;

  const replyMarkup = JSON.stringify({
    inline_keyboard: [[
      { text: '✅ Одобрить', callback_data: `reg:approve:${registrationId}` },
      { text: '❌ Отклонить', callback_data: `reg:reject:${registrationId}` },
    ]]
  });

  // Send to all admins in parallel
  await Promise.all(adminIds.map(async (adminId) => {
    if (proofBase64) {
      const sent = await sendPhoto(adminId, proofBase64, caption, JSON.parse(replyMarkup));
      if (!sent) {
        // Fallback: text only if photo failed
        await sendMessage(adminId, caption, {
          reply_markup: replyMarkup,
          parse_mode: 'HTML',
          disable_web_page_preview: true,
        });
      }
    } else {
      await sendMessage(adminId, caption, {
        reply_markup: replyMarkup,
        parse_mode: 'HTML',
        disable_web_page_preview: true,
      });
    }
  }));
}

/** Broadcast event announcement to list of users via bot */
export async function broadcastEventPush(
  event: {
    id: string;
    title: string;
    description?: string | null;
    date?: Date | null;
    location?: string | null;
    repostUrl?: string | null;
    imageUrl?: string | null;
    tgOfferFileId?: string | null;
  },
  telegramIds: bigint[]
): Promise<{ sent: number; failed: number }> {
  const dateStr = event.date
    ? new Date(event.date).toLocaleDateString('ru-RU', { day: '2-digit', month: 'long', year: 'numeric' })
    : null;

  const text =
    `📣 <b>${escapeHtml(event.title)}</b>\n\n` +
    (event.description ? `${markdownToTgHtml(event.description)}\n\n` : '') +
    (dateStr ? `📅 <b>Дата:</b> ${escapeHtml(dateStr)}\n` : '') +
    (event.location ? `📍 <b>Место:</b> ${escapeHtml(event.location)}\n` : '') +
    (event.repostUrl ? `\n🔗 <a href="${escapeHtml(event.repostUrl)}">Открыть публикацию для репоста</a>\n` : '') +
    `\nНажми кнопку ниже чтобы зарегистрироваться!`;

  const hasMedia = !!(event.imageUrl || event.tgOfferFileId);
  const rows: { text: string; web_app?: { url: string }; url?: string }[][] = [];
  if (hasMedia) {
    rows.push([
      {
        text: '📲 Сделать репост',
        web_app: { url: `${getAppUrl()}/?repost=${encodeURIComponent(event.id)}` },
      },
    ]);
  }
  rows.push([{ text: '📱 Зарегистрироваться', web_app: { url: getAppUrl() } }]);

  const replyMarkup = JSON.stringify({ inline_keyboard: rows });

  let sent = 0;
  let failed = 0;

  for (const telegramId of telegramIds) {
    try {
      const success = await sendMessage(telegramId, text, {
        reply_markup: replyMarkup,
        disable_web_page_preview: true,
      });
      if (success) {
        sent++;
      } else {
        failed++;
      }
      await new Promise(r => setTimeout(r, 50)); // ~20 msg/sec — Telegram rate limit
    } catch {
      failed++;
    }
  }

  return { sent, failed };
}

// ─── Уведомления суперадмину ──────────────────────────────────────────────

function getSuperAdminIds(): string[] {
  return (process.env.SUPER_ADMIN_IDS || '').split(',').map(s => s.trim()).filter(Boolean);
}

/** Уведомить суперадмина о новом организаторе */
export async function notifySuperAdminNewOrganizer(organizerId: string, name: string, login: string) {
  const ids = getSuperAdminIds();
  if (ids.length === 0) return;

  const adminUrl = getAdminUrl();
  const text =
    `👤 <b>Новый организатор!</b>\n\n` +
    `Имя: <b>${escapeHtml(name)}</b>\n` +
    `Логин: <b>${escapeHtml(login)}</b>\n\n` +
    `👉 <a href="${adminUrl}">Открыть панель</a> для одобрения`;

  await Promise.all(ids.map(id => sendMessage(id, text)));
}

/** Уведомить суперадмина о новом мероприятии от организатора */
export async function notifySuperAdminNewEvent(eventId: string, title: string, organizerName: string) {
  const ids = getSuperAdminIds();
  if (ids.length === 0) return;

  const adminUrl = getAdminUrl();
  const text =
    `📋 <b>Новое мероприятие на проверку!</b>\n\n` +
    `📌 <b>${escapeHtml(title)}</b>\n` +
    `👤 Организатор: ${escapeHtml(organizerName)}\n\n` +
    `Мероприятие ожидает активации.\n` +
    `👉 <a href="${adminUrl}">Открыть панель</a>`;

  await Promise.all(ids.map(id => sendMessage(id, text)));
}

// ─── Уведомление организатору о новой заявке ─────────────────────────────

/** Notify organizer that a new submission arrived for their event */
export async function notifyOrgNewSubmission(
  orgTelegramId: bigint,
  userName: string,
  username?: string | null,
  eventTitle?: string,
) {
  const adminUrl = getAdminUrl();
  const text =
    `📸 <b>Новая заявка!</b>\n\n` +
    `📅 ${escapeHtml(eventTitle || 'Мероприятие')}\n` +
    `👤 ${escapeHtml(userName)}${username ? ` (@${escapeHtml(username)})` : ''}\n\n` +
    `Зайдите в панель организатора для проверки.`;

  await sendMessage(orgTelegramId, text, {
    reply_markup: JSON.stringify({
      inline_keyboard: [[{ text: '📋 Открыть панель', url: adminUrl }]],
    }),
  });
}

// ─── Платные репосты: уведомления ─────────────────────────────────────────

/** Notify organizer about a new paid repost submission (with approve/reject buttons) */
export async function notifyOrgNewPaidRepost(
  orgTelegramId: bigint,
  registrationId: string,
  userName: string,
  username?: string | null,
  storyUrl?: string | null,
  eventTitle?: string,
) {
  const caption =
    `💰 <b>Новый платный репост!</b>\n\n` +
    `📅 ${escapeHtml(eventTitle || 'Мероприятие')}\n` +
    `👤 ${escapeHtml(userName)}${username ? ` (@${escapeHtml(username)})` : ''}\n` +
    (storyUrl ? `🔗 <a href="${escapeHtml(storyUrl)}">Ссылка на сторис</a>\n` : '') +
    `\nПроверьте и примите решение:`;

  const replyMarkup = {
    inline_keyboard: [[
      { text: '✅ Одобрить и оплатить', callback_data: `paid_reg:approve:${registrationId}` },
      { text: '❌ Отклонить', callback_data: `paid_reg:reject:${registrationId}` },
    ]],
  };

  await sendMessage(orgTelegramId, caption, {
    reply_markup: JSON.stringify(replyMarkup),
    disable_web_page_preview: false,
  });
}

/** Notify user that their paid repost was approved and funds credited */
export async function notifyUserPaidRepostApproved(
  telegramId: bigint,
  amountUsdt: number,
  eventTitle: string,
) {
  await sendMessage(telegramId,
    `💸 <b>Начислено ${amountUsdt} USDT!</b>\n\n` +
    `Ваш репост для <b>${escapeHtml(eventTitle)}</b> одобрен ✅\n` +
    `Средства зачислены на ваш баланс.\n\n` +
    `Откройте приложение чтобы вывести средства.`,
    openAppButton
  );
}

/** Notify user that their paid repost was rejected */
export async function notifyUserPaidRepostRejected(
  telegramId: bigint,
  eventTitle: string,
  reason?: string | null,
) {
  await sendMessage(telegramId,
    `❌ <b>Репост не принят</b>\n\n` +
    `Ваш репост для <b>${escapeHtml(eventTitle)}</b> не прошёл проверку.\n` +
    (reason ? `Причина: ${escapeHtml(reason)}\n\n` : '\n') +
    `Попробуйте загрузить скриншот повторно.`,
    tryAgainButton
  );
}

/** Notify organizer that their payment was received */
export async function notifyOrgPaymentReceived(
  orgTelegramId: bigint,
  eventTitle: string,
  amountUsdt: number,
  additionalSlots?: number,
) {
  const text = additionalSlots
    ? `✅ <b>Доплата получена!</b>\n\n` +
      `📅 ${escapeHtml(eventTitle)}\n` +
      `💰 ${amountUsdt} USDT\n` +
      `➕ Докуплено ${additionalSlots} сторис\n\n` +
      `Кампания активна.`
    : `✅ <b>Оплата получена!</b>\n\n` +
      `📅 ${escapeHtml(eventTitle)}\n` +
      `💰 ${amountUsdt} USDT\n\n` +
      `Кампания активирована! Теперь пользователи видят ваше объявление.`;

  await sendMessage(orgTelegramId, text);
}

/** Notify organizer that campaign is complete (all repost slots filled) */
export async function notifyOrgCampaignCompleted(
  orgTelegramId: bigint,
  eventTitle: string,
) {
  await sendMessage(orgTelegramId,
    `🎉 <b>Кампания завершена!</b>\n\n` +
    `📅 ${escapeHtml(eventTitle)}\n\n` +
    `Все репосты набраны. Объявление снято с размещения.\n` +
    `Вы можете докупить ещё сторис в панели управления.`
  );
}

// ── Referral notifications ──

/** Notify referrer when a new user joins via their link */
export async function notifyNewReferral(
  referrerTelegramId: bigint,
  referralName: string,
) {
  await sendMessage(referrerTelegramId,
    `👥 <b>Новый реферал!</b>\n\n` +
    `${escapeHtml(referralName)} перешёл по вашей ссылке 🎉\n\n` +
    `Вы будете получать <b>10%</b> от каждого его заработка на репостах!`,
    {
      reply_markup: {
        inline_keyboard: [[
          { text: '📱 Открыть приложение', web_app: { url: getAppUrl() } },
        ]],
      },
    }
  );
}

/** Notify referrer when they earned a referral bonus */
export async function notifyReferrerBonus(
  referrerTelegramId: bigint,
  amount: number,
  referralName: string,
  isFirstRepost: boolean,
) {
  const firstBonusText = isFirstRepost ? `\n🎁 Включая бонус 0.10 USDT за первый репост друга!` : '';
  await sendMessage(referrerTelegramId,
    `💰 <b>Реферальный бонус!</b>\n\n` +
    `+${amount.toFixed(2)} USDT от реферала ${escapeHtml(referralName)}${firstBonusText}\n\n` +
    `Сумма зачислена на ваш баланс 💎`,
    {
      reply_markup: {
        inline_keyboard: [[
          { text: '📱 Проверить баланс', web_app: { url: getAppUrl() } },
        ]],
      },
    }
  );
}

// ── Views-based payout notifications ──

export async function notifyViewsReminder(
  telegramId: bigint,
  eventTitle: string,
  hoursLeft: number,
  appUrl: string,
) {
  await sendMessage(
    telegramId,
    `⏰ <b>Пора прислать скрин просмотров</b>\n\n` +
      `📅 ${escapeHtml(eventTitle)}\n` +
      `Осталось ~${hoursLeft} ч до конца окна.\n\n` +
      `Откройте приложение и загрузите скрин списка просмотров вашей сторис — по нему начислим выплату.`,
    {
      reply_markup: {
        inline_keyboard: [[{ text: '📱 Открыть приложение', web_app: { url: appUrl } }]],
      },
    },
  );
}

export async function notifyViewsExpired(telegramId: bigint, eventTitle: string) {
  await sendMessage(
    telegramId,
    `⌛ <b>Окно для скрина просмотров закрыто</b>\n\n` +
      `📅 ${escapeHtml(eventTitle)}\n` +
      `Второй скрин не получен вовремя — выплата не начисляется.`,
  );
}

export async function notifyViewsParticipationAccepted(
  telegramId: bigint,
  eventTitle: string,
  reminderHours: number,
) {
  await sendMessage(
    telegramId,
    `✅ <b>Репост принят</b>\n\n` +
      `📅 ${escapeHtml(eventTitle)}\n` +
      `Выплата будет после скрина с просмотрами.\n` +
      `Напомним примерно через ${reminderHours} ч.`,
    {
      reply_markup: {
        inline_keyboard: [[{ text: '📱 Открыть приложение', web_app: { url: getAppUrl() } }]],
      },
    },
  );
}

export async function notifyViewsPayoutApproved(
  telegramId: bigint,
  amount: number,
  views: number,
  eventTitle: string,
) {
  await sendMessage(
    telegramId,
    `💸 <b>Начислено ${amount.toFixed(2)} USDT</b>\n\n` +
      `📅 ${escapeHtml(eventTitle)}\n` +
      `👁 Просмотры: ${views}\n` +
      (amount > 0 ? `Сумма на балансе в приложении.` : `По корзине охвата выплата 0 USDT.`),
    {
      reply_markup: {
        inline_keyboard: [[{ text: '📱 Проверить баланс', web_app: { url: getAppUrl() } }]],
      },
    },
  );
}

/** Карточка модератору: скрин просмотров + OCR + кнопки */
export async function notifyOrgViewsModeration(params: {
  orgTelegramId: bigint;
  registrationId: string;
  displayName: string;
  username?: string | null;
  eventTitle: string;
  viewsDetected: number | null;
  estimatedPayout: number;
  suspicious: boolean;
  viewsProofUrl: string;
}) {
  const uname = params.username ? `@${escapeHtml(params.username)}` : '';
  const viewsLine =
    params.viewsDetected != null
      ? `👁 Распознано: <b>${params.viewsDetected}</b> ≈ ${params.estimatedPayout.toFixed(2)} USDT`
      : `👁 Число просмотров <b>не распознано</b> — введите вручную в админке`;
  const sus = params.suspicious ? `\n⚠️ Подозрительный скачок охвата` : '';

  const caption =
    `🖼 <b>Скрин просмотров</b>\n\n` +
    `👤 ${escapeHtml(params.displayName)} ${uname}\n` +
    `📅 ${escapeHtml(params.eventTitle)}\n` +
    `${viewsLine}${sus}`;

  const buttons: { text: string; callback_data: string }[][] = [];
  if (params.viewsDetected != null) {
    buttons.push([
      {
        text: `✅ Одобрить (${params.viewsDetected} = ${params.estimatedPayout.toFixed(2)} USDT)`,
        callback_data: `views_reg:approve:${params.registrationId}:${params.viewsDetected}`,
      },
    ]);
  }
  buttons.push([
    { text: '✏️ В админке', callback_data: `views_reg:admin:${params.registrationId}` },
    { text: '❌ Отклонить', callback_data: `views_reg:reject:${params.registrationId}` },
  ]);

  if (params.viewsProofUrl.startsWith('data:')) {
    await sendPhoto(params.orgTelegramId, params.viewsProofUrl, caption, {
      inline_keyboard: buttons,
    });
  } else {
    await sendMessage(params.orgTelegramId, caption + `\n\n<a href="${getAdminUrl()}">Открыть админку</a>`, {
      reply_markup: { inline_keyboard: buttons },
    });
  }
}
