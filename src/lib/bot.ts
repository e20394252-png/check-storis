import { Telegraf } from 'telegraf';
import { getPrisma } from '@/lib/prisma';
import { notifyRegistrationApproved, notifyRegistrationRejected } from '@/lib/notify';
import { getAppUrl } from '@/lib/app-url';

export const bot = new Telegraf(process.env.TELEGRAM_BOT_TOKEN || 'dummy_token');
// ── /start handler — авторизация через login_ deep link ───────────────────
// Обычный /start (без payload) обработает ЛидТех.
// /start login_TOKEN — авторизация организатора (наш webhook).
bot.start(async (ctx) => {
  const payload = (ctx as any).startPayload || '';

  // ── Referral deep link: /start ref_XXXXXX ──
  if (payload.startsWith('ref_')) {
    const refCode = payload.slice(4); // remove "ref_"
    const prisma = getPrisma();
    const tgId = BigInt(ctx.from.id);

    // Don't let user refer themselves
    const referrer = await prisma.user.findFirst({ where: { referralCode: refCode } });
    if (!referrer || referrer.telegram_id === tgId) {
      // Still open the app — just no referral link
      await ctx.reply(
        `👋 Добро пожаловать в CheckStoris!\n\nЗарабатывай на репостах сторис 💰`,
        { reply_markup: { inline_keyboard: [[{ text: '📱 Открыть приложение', web_app: { url: getAppUrl() } }]] } }
      );
      return;
    }

    // Generate referralCode for new user
    const generateCode = () => {
      const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
      let code = '';
      for (let i = 0; i < 6; i++) code += chars[Math.floor(Math.random() * chars.length)];
      return code;
    };

    // Upsert user with referral link
    const existingUser = await prisma.user.findUnique({ where: { telegram_id: tgId } });

    if (existingUser?.referredById) {
      // Already has a referrer — just open app
      await ctx.reply(
        `👋 С возвращением!\n\nОткройте приложение, чтобы заработать на репостах 💰`,
        { reply_markup: { inline_keyboard: [[{ text: '📱 Открыть приложение', web_app: { url: getAppUrl() } }]] } }
      );
      return;
    }

    // Create or update user with referral
    let newCode = generateCode();
    // Ensure unique code
    while (await prisma.user.findFirst({ where: { referralCode: newCode } })) {
      newCode = generateCode();
    }

    await prisma.user.upsert({
      where: { telegram_id: tgId },
      create: {
        telegram_id: tgId,
        username: ctx.from.username || null,
        first_name: ctx.from.first_name || null,
        referralCode: newCode,
        referredById: referrer.id,
      },
      update: {
        username: ctx.from.username || null,
        first_name: ctx.from.first_name || null,
        referredById: referrer.id,
        ...(existingUser?.referralCode ? {} : { referralCode: newCode }),
      },
    });

    // Notify referrer
    const { notifyNewReferral } = await import('@/lib/notify');
    notifyNewReferral(referrer.telegram_id, ctx.from.username || ctx.from.first_name || 'Юзер').catch(console.error);

    await ctx.reply(
      `👋 Добро пожаловать в CheckStoris!\n\nВас пригласил @${referrer.username || referrer.first_name || 'друг'} 🎉\nЗарабатывайте на репостах сторис — ваш друг тоже получит бонус!`,
      { reply_markup: { inline_keyboard: [[{ text: '📱 Открыть приложение', web_app: { url: getAppUrl() } }]] } }
    );
    return;
  }

  // Если нет login_ payload — пропускаем, ЛидТех обработает
  if (!payload.startsWith('login_')) return;

  const token = payload.slice(6); // убираем "login_"
  const prisma = getPrisma();
  const { verifyAuthToken } = await import('@/lib/auth-tokens');

  const tgId = BigInt(ctx.from.id);
  const superAdminIds = (process.env.SUPER_ADMIN_IDS || '').split(',').map(s => s.trim()).filter(Boolean);
  const isSuperAdmin = superAdminIds.includes(String(ctx.from.id));

  const organizer = await prisma.organizer.upsert({
    where: { telegram_id: tgId },
    update: {
      username: ctx.from.username || null,
      first_name: ctx.from.first_name || null,
      ...(isSuperAdmin ? { status: 'APPROVED', isSuperAdmin: true } : {}),
    },
    create: {
      telegram_id: tgId,
      username: ctx.from.username || null,
      first_name: ctx.from.first_name || null,
      status: isSuperAdmin ? 'APPROVED' : 'PENDING',
      isSuperAdmin,
    },
  });

  const ok = verifyAuthToken(token, {
    organizerId: organizer.id,
    telegramId: tgId,
    firstName: ctx.from.first_name,
    username: ctx.from.username,
  });

  if (ok) {
    await ctx.reply(
      `✅ Авторизация успешна!\n\nВернитесь на сайт — вход выполнен автоматически.`,
      { parse_mode: 'HTML' }
    );
  } else {
    await ctx.reply('❌ Ссылка для входа устарела. Попробуйте ещё раз на сайте.');
  }
});

// ── Callback query handler (approve/reject from admin Telegram message) ────
/** Суперадмин: переключатель глобального авто-режима выплат по охвату */
bot.command('viewsauto', async (ctx) => {
  const superIds = (process.env.SUPER_ADMIN_IDS || '').split(',').map((s) => s.trim()).filter(Boolean);
  if (!superIds.includes(String(ctx.from?.id))) {
    await ctx.reply('⛔ Только суперадмин');
    return;
  }
  const prisma = getPrisma();
  const { getGlobalViewsAutoPayout } = await import('@/lib/views-payout');
  const enabled = await getGlobalViewsAutoPayout(prisma);
  await ctx.reply(
    `👁 Режим выплат по охвату\n\n` +
      `Сейчас: ${enabled ? '🟢 АВТО' : '🔴 РУЧНАЯ проверка'}\n` +
      `Подозрительные и нераспознанные всегда идут модератору.`,
    {
      reply_markup: {
        inline_keyboard: [
          [
            {
              text: enabled ? '🟢 Авто ВКЛ — выключить' : '🔴 Авто ВЫКЛ — включить',
              callback_data: enabled ? 'views_auto:off' : 'views_auto:on',
            },
          ],
        ],
      },
    },
  );
});

bot.on('callback_query', async (ctx) => {
  try {
    const data = (ctx.callbackQuery as any).data as string;
    if (!data) return;

    // ── Standard registration approve/reject (admin) ──
    if (data.startsWith('reg:')) {
      const [, action, registrationId] = data.split(':');

      const prisma = getPrisma();
      const registration = await prisma.registration.findUnique({
        where: { id: registrationId },
        include: { user: true, event: true },
      });

      if (!registration) {
        await ctx.answerCbQuery('❌ Заявка не найдена');
        return;
      }

      if (registration.status !== 'PENDING') {
        await ctx.answerCbQuery('⚠️ Уже обработано');
        await ctx.editMessageReplyMarkup({ inline_keyboard: [] });
        return;
      }

      const telegramId = registration.user?.telegram_id;
      const username = registration.user?.username;
      const eventTitle = registration.event?.title || 'Мероприятие';
      const eventDate = registration.event?.date
        ? new Date(registration.event.date).toLocaleDateString('ru-RU', { day: '2-digit', month: 'long', year: 'numeric' })
        : null;
      const eventLocation = registration.event?.location;

      if (action === 'approve') {
        await prisma.registration.update({
          where: { id: registrationId },
          data: { status: 'APPROVED' },
        });
        await ctx.answerCbQuery('✅ Одобрено!');
        await ctx.editMessageReplyMarkup({
          inline_keyboard: [[{ text: '✅ ОДОБРЕНО', callback_data: 'done' }]],
        });
        if (telegramId) {
          notifyRegistrationApproved(telegramId, eventTitle, eventDate, eventLocation, username).catch(console.error);
        }
      } else if (action === 'reject') {
        await prisma.registration.update({
          where: { id: registrationId },
          data: { status: 'REJECTED' },
        });
        await ctx.answerCbQuery('❌ Отклонено');
        await ctx.editMessageReplyMarkup({
          inline_keyboard: [[{ text: '❌ ОТКЛОНЕНО', callback_data: 'done' }]],
        });
        if (telegramId) {
          notifyRegistrationRejected(telegramId, eventTitle, null, username).catch(console.error);
        }
      }
      return;
    }

    // ── Paid repost approve/reject (organizer) ──
    if (data.startsWith('paid_reg:')) {
      const [, action, registrationId] = data.split(':');

      const prisma = getPrisma();
      const registration = await prisma.registration.findUnique({
        where: { id: registrationId },
        include: { user: true, event: { include: { organizer: true } } },
      });

      if (!registration) {
        await ctx.answerCbQuery('❌ Заявка не найдена');
        return;
      }

      // Verify the caller is the event organizer
      const callerTgId = BigInt(ctx.from.id);
      if (registration.event?.organizer?.telegram_id !== callerTgId) {
        await ctx.answerCbQuery('⛔ Вы не организатор этого мероприятия');
        return;
      }

      const { AlreadyProcessedError, approvePaidRegistration, rejectRegistration } = await import(
        '@/lib/paid-repost'
      );
      const {
        acceptViewsParticipation,
        approveViewsPayout,
        rejectViewsRegistration,
      } = await import('@/lib/views-payout');

      const isViews = registration.event?.payoutMode === 'views';

      if (action === 'approve') {
        try {
          if (isViews) {
            // Первый скрин: участие без оплаты
            const result = await acceptViewsParticipation(prisma, registrationId);
            await ctx.answerCbQuery('✅ Репост принят — ждём скрин просмотров');
            await ctx.editMessageReplyMarkup({
              inline_keyboard: [[{ text: '✅ УЧАСТИЕ ПРИНЯТО (ждём просмотры)', callback_data: 'done' }]],
            });
            if (result.userTelegramId) {
              const { notifyViewsParticipationAccepted } = await import('@/lib/notify');
              notifyViewsParticipationAccepted(
                result.userTelegramId,
                result.eventTitle,
                result.reminderHours,
              ).catch(console.error);
            }
          } else {
            const result = await approvePaidRegistration(prisma, registrationId);

            await ctx.answerCbQuery(`✅ Одобрено! +${result.rewardAmount} USDT юзеру`);
            await ctx.editMessageReplyMarkup({
              inline_keyboard: [[{ text: `✅ ОДОБРЕНО (+${result.rewardAmount} USDT)`, callback_data: 'done' }]],
            });

            if (result.userTelegramId) {
              const { notifyUserPaidRepostApproved } = await import('@/lib/notify');
              notifyUserPaidRepostApproved(
                result.userTelegramId,
                result.rewardAmount,
                result.eventTitle,
              ).catch(console.error);
            }

            if (result.campaignCompleted) {
              const { notifyOrgCampaignCompleted } = await import('@/lib/notify');
              notifyOrgCampaignCompleted(callerTgId, result.eventTitle).catch(console.error);
            }

            if (result.referral) {
              const { notifyReferrerBonus } = await import('@/lib/notify');
              notifyReferrerBonus(
                result.referral.referrerTelegramId,
                result.referral.amount,
                result.referral.referralName,
                result.referral.isFirstRepost,
              ).catch(console.error);
            }
          }
        } catch (err) {
          if (err instanceof AlreadyProcessedError) {
            await ctx.answerCbQuery('⚠️ Уже обработано');
            await ctx.editMessageReplyMarkup({ inline_keyboard: [] });
            return;
          }
          console.error('[paid_reg] approve error:', err);
          await ctx.answerCbQuery('Ошибка сервера');
        }
      } else if (action === 'reject') {
        const ok = isViews
          ? await rejectViewsRegistration(prisma, registrationId)
          : await rejectRegistration(prisma, registrationId);
        if (!ok) {
          await ctx.answerCbQuery('⚠️ Уже обработано');
          await ctx.editMessageReplyMarkup({ inline_keyboard: [] });
          return;
        }

        await ctx.answerCbQuery('❌ Отклонено');
        await ctx.editMessageReplyMarkup({
          inline_keyboard: [[{ text: '❌ ОТКЛОНЕНО', callback_data: 'done' }]],
        });

        const telegramId = registration.user?.telegram_id;
        const eventTitle = registration.event?.title || 'Мероприятие';
        if (telegramId) {
          const { notifyUserPaidRepostRejected } = await import('@/lib/notify');
          notifyUserPaidRepostRejected(telegramId, eventTitle).catch(console.error);
        }
      }
      return;
    }

    // ── Views screenshot moderation ──
    if (data.startsWith('views_reg:')) {
      const parts = data.split(':');
      const action = parts[1];
      const registrationId = parts[2];
      const viewsFromBtn = parts[3] != null ? Number(parts[3]) : NaN;

      const prisma = getPrisma();
      const registration = await prisma.registration.findUnique({
        where: { id: registrationId },
        include: { user: true, event: { include: { organizer: true } } },
      });
      if (!registration) {
        await ctx.answerCbQuery('❌ Заявка не найдена');
        return;
      }

      const callerTgId = BigInt(ctx.from.id);
      const isOrg = registration.event?.organizer?.telegram_id === callerTgId;
      const superIds = (process.env.SUPER_ADMIN_IDS || '').split(',').map((s) => s.trim()).filter(Boolean);
      const isSuper = superIds.includes(String(ctx.from.id));
      if (!isOrg && !isSuper) {
        await ctx.answerCbQuery('⛔ Нет доступа');
        return;
      }

      const { AlreadyProcessedError } = await import('@/lib/paid-repost');
      const { approveViewsPayout, rejectViewsRegistration } = await import('@/lib/views-payout');

      if (action === 'approve') {
        const viewsCount = Number.isFinite(viewsFromBtn)
          ? viewsFromBtn
          : registration.viewsDetected != null
            ? registration.viewsDetected
            : NaN;
        if (!Number.isFinite(viewsCount)) {
          await ctx.answerCbQuery('Нет числа просмотров — откройте админку');
          return;
        }
        try {
          const result = await approveViewsPayout(prisma, registrationId, viewsCount);
          await ctx.answerCbQuery(`✅ +${result.rewardAmount} USDT (${result.views} просм.)`);
          await ctx.editMessageReplyMarkup({
            inline_keyboard: [
              [{ text: `✅ ВЫПЛАЧЕНО ${result.rewardAmount} USDT`, callback_data: 'done' }],
            ],
          });
          if (result.userTelegramId) {
            const { notifyViewsPayoutApproved } = await import('@/lib/notify');
            notifyViewsPayoutApproved(
              result.userTelegramId,
              result.rewardAmount,
              result.views,
              result.eventTitle,
            ).catch(console.error);
          }
          if (result.referral) {
            const { notifyReferrerBonus } = await import('@/lib/notify');
            notifyReferrerBonus(
              result.referral.referrerTelegramId,
              result.referral.amount,
              result.referral.referralName,
              result.referral.isFirstRepost,
            ).catch(console.error);
          }
        } catch (err) {
          if (err instanceof AlreadyProcessedError) {
            await ctx.answerCbQuery('⚠️ Уже обработано');
            return;
          }
          console.error('[views_reg] approve:', err);
          await ctx.answerCbQuery('Ошибка');
        }
      } else if (action === 'reject') {
        const ok = await rejectViewsRegistration(prisma, registrationId);
        if (!ok) {
          await ctx.answerCbQuery('⚠️ Уже обработано');
          return;
        }
        await ctx.answerCbQuery('❌ Отклонено');
        await ctx.editMessageReplyMarkup({
          inline_keyboard: [[{ text: '❌ ОТКЛОНЕНО', callback_data: 'done' }]],
        });
        if (registration.user?.telegram_id) {
          const { notifyUserPaidRepostRejected } = await import('@/lib/notify');
          notifyUserPaidRepostRejected(
            registration.user.telegram_id,
            registration.event?.title || 'Мероприятие',
          ).catch(console.error);
        }
      } else if (action === 'admin') {
        const { getAdminUrl } = await import('@/lib/app-url');
        await ctx.answerCbQuery('Откройте админку');
        await ctx.reply(`Админка: ${getAdminUrl()}`);
      }
      return;
    }

    // ── Global auto payout toggle (superadmin) ──
    if (data.startsWith('views_auto:')) {
      const enabled = data.split(':')[1] === 'on';
      const superIds = (process.env.SUPER_ADMIN_IDS || '').split(',').map((s) => s.trim()).filter(Boolean);
      if (!superIds.includes(String(ctx.from.id))) {
        await ctx.answerCbQuery('⛔ Только суперадмин');
        return;
      }
      const prisma = getPrisma();
      const { setGlobalViewsAutoPayout } = await import('@/lib/views-payout');
      await setGlobalViewsAutoPayout(prisma, enabled);
      await ctx.answerCbQuery(enabled ? 'Авто-выплаты ВКЛ' : 'Авто-выплаты ВЫКЛ');
      await ctx.editMessageReplyMarkup({
        inline_keyboard: [
          [
            {
              text: enabled ? '🟢 Авто ВКЛ — выключить' : '🔴 Авто ВЫКЛ — включить',
              callback_data: enabled ? 'views_auto:off' : 'views_auto:on',
            },
          ],
        ],
      });
      return;
    }
  } catch (err) {
    console.error('callback_query error:', err);
    await ctx.answerCbQuery('Ошибка сервера');
  }
});

bot.catch((err, ctx) => {
  console.error(`Bot error for ${ctx.updateType}`, err);
});

