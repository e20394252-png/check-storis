/**
 * Подпись для Telegram.WebApp.shareToStory.
 * Лимиты Telegram: 200 (обычные) / 2048 (Premium), длина в UTF-16 code units
 * (как String.length в JS — эмодзи считаются корректно).
 */

export const STORY_CAPTION_LIMIT_DEFAULT = 200;
export const STORY_CAPTION_LIMIT_PREMIUM = 2048;

const ELLIPSIS = '…';

/** Длина в UTF-16 code units (как у Telegram / JS String.length). */
export function utf16Length(text: string): number {
  return text.length;
}

/** Убрать лишние пробелы и пустые строки, сохранить разбиение на строки. */
export function normalizeOfferText(description?: string | null, title?: string | null): string {
  const raw = (description || title || '').replace(/\r\n?/g, '\n');
  return raw
    .split('\n')
    .map((line) => line.replace(/[ \t\u00a0]+/g, ' ').trim())
    .filter((line) => line.length > 0)
    .join('\n');
}

/** Обрезка по границе слова + «…». Никогда не режет посреди слова. */
export function truncateAtWordBoundary(text: string, maxUtf16: number): string {
  if (maxUtf16 <= 0) return '';
  if (utf16Length(text) <= maxUtf16) return text;

  if (utf16Length(ELLIPSIS) >= maxUtf16) {
    return ELLIPSIS.slice(0, maxUtf16);
  }

  const budget = maxUtf16 - utf16Length(ELLIPSIS);
  let slice = text.slice(0, budget);

  // Если обрезали посреди «слова» (непробельный хвост) — откат к последнему пробелу
  const nextChar = text[budget];
  if (nextChar && !/\s/.test(nextChar) && !/\s/.test(slice[slice.length - 1] || '')) {
    const lastWs = Math.max(slice.lastIndexOf(' '), slice.lastIndexOf('\n'), slice.lastIndexOf('\t'));
    if (lastWs > 0) {
      slice = slice.slice(0, lastWs);
    } else {
      // Одно длинное «слово» без пробелов — вынужденно режем по бюджету
      slice = text.slice(0, budget);
    }
  }

  return slice.replace(/\s+$/u, '') + ELLIPSIS;
}

/** Разбить текст на предложения (сохраняя завершающую пунктуацию). */
export function splitSentences(text: string): string[] {
  const t = text.replace(/\s+/g, ' ').trim();
  if (!t) return [];

  const out: string[] = [];
  let buf = '';

  for (let i = 0; i < t.length; i++) {
    const ch = t[i];
    buf += ch;

    const isEndMark = ch === '.' || ch === '!' || ch === '?' || ch === '…';
    if (!isEndMark) continue;

    // Многоточие из точек: "..."
    if (ch === '.') {
      while (i + 1 < t.length && t[i + 1] === '.') {
        i += 1;
        buf += t[i];
      }
    }

    const next = t[i + 1];
    if (next === undefined || /\s/.test(next)) {
      const piece = buf.trim();
      if (piece) out.push(piece);
      buf = '';
      while (i + 1 < t.length && /\s/.test(t[i + 1])) i += 1;
    }
  }

  const tail = buf.trim();
  if (tail) out.push(tail);
  return out;
}

export type BuildStoryCaptionOptions = {
  description?: string | null;
  title?: string | null;
  isPremium?: boolean;
  /** Переопределение лимита (для тестов). */
  limit?: number;
};

/**
 * Короткая подпись: первая строка (или заголовок) + целые предложения,
 * что влезают в лимит. Неполное предложение — по границе слова + «…».
 */
export function buildShortStoryCaption(normalized: string, title: string | null | undefined, limit: number): string {
  if (!normalized) {
    const fallback = (title || '').replace(/\s+/g, ' ').trim();
    return truncateAtWordBoundary(fallback, limit);
  }

  if (utf16Length(normalized) <= limit) return normalized;

  const lines = normalized.split('\n');
  const lead = lines[0] || (title || '').replace(/\s+/g, ' ').trim();
  if (!lead) return '';

  if (utf16Length(lead) >= limit) {
    return truncateAtWordBoundary(lead, limit);
  }

  let result = lead;
  const rest = lines.slice(1).join(' ').replace(/\s+/g, ' ').trim();
  if (!rest) return result;

  const sentences = splitSentences(rest);
  for (const sentence of sentences) {
    const sep = '\n';
    const candidate = result + sep + sentence;
    if (utf16Length(candidate) <= limit) {
      result = candidate;
      continue;
    }

    const remaining = limit - utf16Length(result) - utf16Length(sep);
    // Нужно место хотя бы под одно слово + «…»
    if (remaining <= utf16Length(ELLIPSIS)) break;

    const partial = truncateAtWordBoundary(sentence, remaining);
    // Если после обрезки почти ничего (только …) — не добавляем
    if (!partial || partial === ELLIPSIS) break;
    result = result + sep + partial;
    break;
  }

  return result;
}

/** Полный текст оффера с аккуратной обрезкой до лимита. */
export function buildFullStoryCaption(normalized: string, limit: number): string {
  if (utf16Length(normalized) <= limit) return normalized;
  return truncateAtWordBoundary(normalized, limit);
}

/**
 * Подпись для shareToStory.
 * Premium → до 2048; иначе короткая сборка до 200.
 */
export function buildStoryCaption(opts: BuildStoryCaptionOptions): string {
  const isPremium = !!opts.isPremium;
  const limit =
    opts.limit ??
    (isPremium ? STORY_CAPTION_LIMIT_PREMIUM : STORY_CAPTION_LIMIT_DEFAULT);

  const normalized = normalizeOfferText(opts.description, opts.title);

  if (isPremium) {
    return buildFullStoryCaption(normalized, limit);
  }
  return buildShortStoryCaption(normalized, opts.title, limit);
}
