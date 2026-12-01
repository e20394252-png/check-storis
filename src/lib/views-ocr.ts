/**
 * Опциональное распознавание числа просмотров со скрина через OpenRouter (Vision).
 * Env: OPENROUTER_API_KEY, OPENROUTER_VISION_MODEL (default google/gemma-4-31b-it:free).
 * Fallback model on error/429: nvidia/nemotron-3.5-super-vl:free
 */

export type ViewsOcrResult = {
  ok: boolean;
  views: number | null;
  confidence: 'high' | 'medium' | 'low' | 'none';
  looksLikeTelegramStory?: boolean | null;
  model?: string;
  raw?: string;
  error?: string;
};

const OPENROUTER_URL = 'https://openrouter.ai/api/v1/chat/completions';
const DEFAULT_MODEL = 'google/gemma-4-31b-it:free';
const FALLBACK_MODEL = 'nvidia/nemotron-3.5-super-vl:free';

export function hasViewsOcrProvider(): boolean {
  return !!process.env.OPENROUTER_API_KEY;
}

function primaryModel(): string {
  return (process.env.OPENROUTER_VISION_MODEL || '').trim() || DEFAULT_MODEL;
}

/** Вытащить JSON из ответа модели (допускает ```json ... ``` и лишний текст). */
export function parseLooseJson(text: string): Record<string, unknown> | null {
  if (!text) return null;
  const trimmed = text.trim();
  try {
    return JSON.parse(trimmed) as Record<string, unknown>;
  } catch {
    /* continue */
  }
  const fence = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence?.[1]) {
    try {
      return JSON.parse(fence[1].trim()) as Record<string, unknown>;
    } catch {
      /* continue */
    }
  }
  const start = trimmed.indexOf('{');
  const end = trimmed.lastIndexOf('}');
  if (start >= 0 && end > start) {
    try {
      return JSON.parse(trimmed.slice(start, end + 1)) as Record<string, unknown>;
    } catch {
      return null;
    }
  }
  return null;
}

function normalizeResult(
  parsed: Record<string, unknown> | null,
  raw: string,
  model: string,
): ViewsOcrResult {
  if (!parsed) {
    return { ok: false, views: null, confidence: 'none', model, raw, error: 'bad JSON from model' };
  }

  const viewsRaw = parsed.views ?? parsed.view_count ?? parsed.viewCount;
  const views =
    viewsRaw == null || viewsRaw === ''
      ? null
      : Math.max(0, Math.round(Number(viewsRaw)));

  const confRaw = parsed.confidence;
  let confidence: ViewsOcrResult['confidence'] =
    confRaw === 'high' || confRaw === 'medium' || confRaw === 'low' || confRaw === 'none'
      ? confRaw
      : views == null
        ? 'low'
        : 'medium';

  const storyFlag = parsed.looksLikeTelegramStory ?? parsed.isTelegramStory ?? parsed.telegram_story;
  let looksLikeTelegramStory: boolean | null = null;
  if (typeof storyFlag === 'boolean') looksLikeTelegramStory = storyFlag;
  else if (storyFlag === 'true' || storyFlag === 1) looksLikeTelegramStory = true;
  else if (storyFlag === 'false' || storyFlag === 0) looksLikeTelegramStory = false;

  // Не похоже на сториз Telegram → не доверяем авто
  if (looksLikeTelegramStory === false && confidence !== 'none') {
    confidence = 'low';
  }

  const ok =
    views != null &&
    Number.isFinite(views) &&
    (confidence === 'high' || confidence === 'medium');

  return {
    ok,
    views: Number.isFinite(views as number) ? (views as number) : null,
    confidence,
    looksLikeTelegramStory,
    model,
    raw,
  };
}

async function callOpenRouter(
  apiKey: string,
  model: string,
  imageDataUrl: string,
): Promise<{ okHttp: boolean; status: number; content: string; errorText?: string }> {
  const res = await fetch(OPENROUTER_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
      'HTTP-Referer': 'https://check-storis',
      'X-Title': 'check-storis',
    },
    body: JSON.stringify({
      model,
      temperature: 0,
      messages: [
        {
          role: 'system',
          content: `Ты читаешь скриншот списка просмотров Telegram Stories.
Верни СТРОГО один JSON-объект без markdown и без пояснений:
{"views": number|null, "confidence": "high"|"medium"|"low", "looksLikeTelegramStory": boolean, "signals": string[]}
- views — целое число просмотров/охвата на скрине; если не видно уверенно — null
- confidence — уверенность в числе
- looksLikeTelegramStory — похоже ли на UI списка просмотров Telegram Stories
- signals — короткие признаки (например "viewers list", "eye icon", "Story")
Не выдумывай число просмотров.`,
        },
        {
          role: 'user',
          content: [
            {
              type: 'text',
              text: 'Сколько просмотров на этом скрине? Ответь только JSON.',
            },
            { type: 'image_url', image_url: { url: imageDataUrl } },
          ],
        },
      ],
    }),
  });

  const text = await res.text();
  if (!res.ok) {
    return { okHttp: false, status: res.status, content: '', errorText: text.slice(0, 400) };
  }

  let content = '';
  try {
    const data = JSON.parse(text);
    content = data?.choices?.[0]?.message?.content || '';
    if (Array.isArray(content)) {
      content = content
        .map((p: { text?: string; type?: string }) => (typeof p === 'string' ? p : p?.text || ''))
        .join('\n');
    }
  } catch {
    return { okHttp: false, status: res.status, content: '', errorText: 'invalid OpenRouter JSON' };
  }

  return { okHttp: true, status: res.status, content: String(content || '') };
}

/**
 * @param imageDataUrl data:image/...;base64,... (предпочтительно) или https URL
 */
export async function detectViewsFromScreenshot(imageDataUrl: string): Promise<ViewsOcrResult> {
  const apiKey = process.env.OPENROUTER_API_KEY;
  if (!apiKey) {
    return { ok: false, views: null, confidence: 'none', error: 'OPENROUTER_API_KEY not set' };
  }

  const models = [primaryModel(), FALLBACK_MODEL].filter(
    (m, i, arr) => m && arr.indexOf(m) === i,
  );

  let lastError = '';
  for (let i = 0; i < models.length; i++) {
    const model = models[i];
    try {
      const res = await callOpenRouter(apiKey, model, imageDataUrl);
      if (!res.okHttp) {
        lastError = `HTTP ${res.status}: ${res.errorText || 'error'}`;
        const retryable = res.status === 429 || res.status >= 500;
        if (retryable && i < models.length - 1) continue;
        // неретраябл или последний фолбэк
        if (i < models.length - 1) continue;
        return { ok: false, views: null, confidence: 'none', model, error: lastError };
      }

      const parsed = parseLooseJson(res.content);
      const normalized = normalizeResult(parsed, res.content, model);
      // Пустой/битый ответ → пробуем фолбэк
      if (!parsed && i < models.length - 1) {
        lastError = 'bad JSON from model';
        continue;
      }
      return normalized;
    } catch (err: unknown) {
      lastError = err instanceof Error ? err.message : 'ocr failed';
      if (i < models.length - 1) continue;
      return { ok: false, views: null, confidence: 'none', model, error: lastError };
    }
  }

  return { ok: false, views: null, confidence: 'none', error: lastError || 'ocr failed' };
}
