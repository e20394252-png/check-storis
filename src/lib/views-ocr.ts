/**
 * Опциональное распознавание числа просмотров со скрина через OpenAI Vision.
 * Нужен OPENAI_API_KEY (уже используется в /api/admin/parse-link).
 */

export type ViewsOcrResult = {
  ok: boolean;
  views: number | null;
  confidence: 'high' | 'medium' | 'low' | 'none';
  raw?: string;
  error?: string;
};

export function hasViewsOcrProvider(): boolean {
  return !!process.env.OPENAI_API_KEY;
}

/**
 * @param imageDataUrl data:image/...;base64,... или https URL
 */
export async function detectViewsFromScreenshot(imageDataUrl: string): Promise<ViewsOcrResult> {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) {
    return { ok: false, views: null, confidence: 'none', error: 'OPENAI_API_KEY not set' };
  }

  try {
    const res = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model: 'gpt-4o-mini',
        response_format: { type: 'json_object' },
        temperature: 0,
        messages: [
          {
            role: 'system',
            content: `Ты читаешь скриншот списка просмотров Telegram Stories.
Верни JSON: {"views": number|null, "confidence": "high"|"medium"|"low"}.
views — общее число просмотров сторис (целое). Если не видно уверенно — null и confidence low.
Не выдумывай.`,
          },
          {
            role: 'user',
            content: [
              { type: 'text', text: 'Сколько просмотров на этом скрине?' },
              { type: 'image_url', image_url: { url: imageDataUrl } },
            ],
          },
        ],
      }),
    });

    if (!res.ok) {
      const err = await res.text();
      return { ok: false, views: null, confidence: 'none', error: err.slice(0, 300) };
    }

    const data = await res.json();
    const raw = data?.choices?.[0]?.message?.content || '';
    let parsed: { views?: number | null; confidence?: string } = {};
    try {
      parsed = JSON.parse(raw);
    } catch {
      return { ok: false, views: null, confidence: 'none', raw, error: 'bad JSON from model' };
    }

    const views =
      parsed.views == null || parsed.views === undefined
        ? null
        : Math.max(0, Math.round(Number(parsed.views)));
    const confidence =
      parsed.confidence === 'high' || parsed.confidence === 'medium' || parsed.confidence === 'low'
        ? parsed.confidence
        : views == null
          ? 'low'
          : 'medium';

    return {
      ok: views != null && Number.isFinite(views),
      views: Number.isFinite(views as number) ? (views as number) : null,
      confidence,
      raw,
    };
  } catch (err: any) {
    return { ok: false, views: null, confidence: 'none', error: err?.message || 'ocr failed' };
  }
}
