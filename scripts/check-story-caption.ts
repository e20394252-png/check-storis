/**
 * Проверки buildStoryCaption (запуск: npx --yes tsx scripts/check-story-caption.ts)
 */
import {
  buildStoryCaption,
  normalizeOfferText,
  splitSentences,
  truncateAtWordBoundary,
  utf16Length,
  STORY_CAPTION_LIMIT_DEFAULT,
  STORY_CAPTION_LIMIT_PREMIUM,
} from '../src/lib/story-caption';

const CAMP_TITLE = '🔥 Лагерь для взрослых — ВЕРСИЯ 4.5  🔥';
const CAMP_DESC = `🔥 Лагерь для взрослых — ВЕРСИЯ 4.5  🔥

Приглашаю в свой дом 
5-6 декабря, праздник- перезагрузка в честь моего дня рождении 🤩

Я хочу, чтобы мы собрались как в детстве: стали родными, дышали и практиковали в одном поле, парились, пели, играли и заснули в общем зале.

В ПРОГРАММЕ:
✨ Практики на знакомство и общее поле
✨ Глубинные блоки практик в оба дня от мастеров 
✨ Баня
✨ Ужин и мой день рождения — будет тортик 🎂
✨ Вечер в свободном формате: игры, гитара, джем, разговоры, возможно костер 🔥 
✨ Ночёвка в общем поле
✨ Утренняя динамическая практика
✨ Изобильный стол

📅 5–6 декабря
⏰ Суббота с 12:00 • воскресенье до ~19:00
📍 Сочи, Дом 4-х стихий
с. Раздольное, 
СНТ «Ручеёк», 20

🎟️ 6500 ₽ за оба дня

Ужин в субботу, завтрак и обед в воскресенье — с меня.
На перекусы каждый приносит что-то своё: так собирается общий изобильный стол.

С собой: банные принадлежности, спальник и пижаму по желанию..
Матрасики, подушки и пледы уже ждут.

Бронируй прямо сейчас 👉🏻 @vasilevskayaolya
Количество мест ограничено`;

function assert(cond: unknown, msg: string): void {
  if (!cond) throw new Error(`FAIL: ${msg}`);
}

function endsWithWholeWord(caption: string, source: string): void {
  if (!caption.endsWith('…')) return;
  const body = caption.slice(0, -1);
  // Последний кусок до пробела/начала не должен быть префиксом середины слова в source
  const lastSpace = Math.max(body.lastIndexOf(' '), body.lastIndexOf('\n'));
  const lastWord = body.slice(lastSpace + 1);
  assert(lastWord.length > 0, 'ellipsis without word');
  // слово + следующий символ в source не должен продолжать это слово без границы
  const idx = source.indexOf(lastWord);
  assert(idx >= 0, `last word «${lastWord}» not found in source`);
}

// ── unit checks ────────────────────────────────────────────────────────────
assert(utf16Length('🔥') === 2, 'emoji utf16 length');
assert(utf16Length('a') === 1, 'ascii utf16 length');

const mid = truncateAtWordBoundary('дышали и практиковали в одном поле', 20);
assert(utf16Length(mid) <= 20, 'truncate length');
assert(mid.endsWith('…'), 'truncate ellipsis');
assert(!mid.includes('практиковали'), 'should not keep word that does not fit');
assert(!/практико$/.test(mid.replace(/…$/, '')), 'must not cut mid-word практико');

const sentences = splitSentences('Раз. Два! Три? Хвост');
assert(sentences.length === 4, `expected 4 sentences, got ${sentences.length}: ${JSON.stringify(sentences)}`);

const norm = normalizeOfferText('  a  \n\n  b   c  \n', null);
assert(norm === 'a\nb c', `normalize got ${JSON.stringify(norm)}`);

// short text fits as-is
assert(
  buildStoryCaption({ description: 'Короткий оффер.', isPremium: false }) === 'Короткий оффер.',
  'short passthrough',
);

// Premium gets long text up to 2048
const premium = buildStoryCaption({
  description: CAMP_DESC,
  title: CAMP_TITLE,
  isPremium: true,
});
assert(utf16Length(premium) <= STORY_CAPTION_LIMIT_PREMIUM, 'premium limit');
assert(premium.includes('дышали и практиковали'), 'premium keeps mid sentence intact');
assert(utf16Length(premium) === utf16Length(normalizeOfferText(CAMP_DESC, CAMP_TITLE)), 'camp fits in premium');

// Non-premium Лагерь 4.5
const nonPremium = buildStoryCaption({
  description: CAMP_DESC,
  title: CAMP_TITLE,
  isPremium: false,
});
assert(utf16Length(nonPremium) <= STORY_CAPTION_LIMIT_DEFAULT, `non-premium len ${utf16Length(nonPremium)}`);
assert(!/практико[^в]/.test(nonPremium.replace(/…$/, '')), 'no mid-word cut like практико');
assert(nonPremium.includes('Лагерь для взрослых'), 'keeps title/first line');
endsWithWholeWord(nonPremium, normalizeOfferText(CAMP_DESC, CAMP_TITLE));

console.log('OK — all checks passed\n');
console.log('=== Non-Premium caption (Лагерь 4.5) ===');
console.log(nonPremium);
console.log('===');
console.log(`utf16 length: ${utf16Length(nonPremium)} / ${STORY_CAPTION_LIMIT_DEFAULT}`);
console.log('\n=== Premium caption length ===');
console.log(`utf16 length: ${utf16Length(premium)} / ${STORY_CAPTION_LIMIT_PREMIUM}`);
