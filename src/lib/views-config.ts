/**
 * Корзины охвата и настройки выплат за просмотры (настраиваются на кампанию).
 */

export type ViewsBucket = {
  /** Верхняя граница корзины включительно; null = «и выше» */
  maxViews: number | null;
  /** Фикс за попадание в корзину (USDT). Для верхней корзины обычно 0 + perThousand. */
  amountUsdt?: number;
  /** Ставка USDT за 1000 просмотров (для корзины «100+»). */
  perThousandUsdt?: number;
};

export type ViewsPayoutSettings = {
  buckets: ViewsBucket[];
  /** Потолок выплаты за один репост (USDT). */
  capUsdt: number;
  /** Часов после первого скрина, когда слать напоминание. */
  reminderHours: number;
  /** Макс. часов после первого скрина на приём второго скрина. */
  windowMaxHours: number;
  /** Множитель среднего охвата: выше → подозрительно. */
  suspiciousMultiplier: number;
  /** Минимум точек истории для проверки скачка. */
  suspiciousMinSamples: number;
};

/** Стартовые корзины по ТЗ владелицы. */
export const DEFAULT_VIEWS_BUCKETS: ViewsBucket[] = [
  { maxViews: 19, amountUsdt: 0 },
  { maxViews: 49, amountUsdt: 0.1 },
  { maxViews: 99, amountUsdt: 0.25 },
  { maxViews: null, amountUsdt: 0, perThousandUsdt: 6 },
];

export const DEFAULT_VIEWS_SETTINGS: ViewsPayoutSettings = {
  buckets: DEFAULT_VIEWS_BUCKETS,
  capUsdt: 3,
  reminderHours: 18,
  windowMaxHours: 26,
  suspiciousMultiplier: 3,
  suspiciousMinSamples: 3,
};

export function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export function parseViewsBuckets(json: string | null | undefined): ViewsBucket[] {
  if (!json) return DEFAULT_VIEWS_BUCKETS;
  try {
    const parsed = JSON.parse(json);
    if (!Array.isArray(parsed) || parsed.length === 0) return DEFAULT_VIEWS_BUCKETS;
    return parsed as ViewsBucket[];
  } catch {
    return DEFAULT_VIEWS_BUCKETS;
  }
}

/**
 * Сумма за данное число просмотров по корзинам + потолок.
 * Корзина «100+» с perThousand: amount = views/1000 * perThousand (не суммируется с фиксом нижних).
 */
export function calcViewsPayoutUsdt(
  views: number,
  buckets: ViewsBucket[] = DEFAULT_VIEWS_BUCKETS,
  capUsdt: number = DEFAULT_VIEWS_SETTINGS.capUsdt,
): number {
  if (!Number.isFinite(views) || views < 0) return 0;

  const sorted = [...buckets].sort((a, b) => {
    if (a.maxViews == null) return 1;
    if (b.maxViews == null) return -1;
    return a.maxViews - b.maxViews;
  });

  for (const b of sorted) {
    const inBucket = b.maxViews == null ? true : views <= b.maxViews;
    if (!inBucket) continue;

    let amount = 0;
    if (b.perThousandUsdt != null && b.perThousandUsdt > 0) {
      amount = (views / 1000) * b.perThousandUsdt;
    } else {
      amount = b.amountUsdt ?? 0;
    }
    amount = round2(amount);
    if (capUsdt > 0) amount = Math.min(amount, capUsdt);
    return round2(amount);
  }
  return 0;
}

export function getEventViewsSettings(event: {
  viewsBucketsJson?: string | null;
  viewsPayoutCapUsdt?: number | null;
  viewsPerThousandUsdt?: number | null;
  viewsReminderHours?: number | null;
  viewsWindowMaxHours?: number | null;
}): ViewsPayoutSettings {
  let buckets = parseViewsBuckets(event.viewsBucketsJson);
  if (event.viewsPerThousandUsdt != null && event.viewsPerThousandUsdt > 0) {
    buckets = buckets.map((b) =>
      b.maxViews == null ? { ...b, perThousandUsdt: event.viewsPerThousandUsdt! } : b,
    );
  }
  return {
    buckets,
    capUsdt: event.viewsPayoutCapUsdt ?? DEFAULT_VIEWS_SETTINGS.capUsdt,
    reminderHours: event.viewsReminderHours ?? DEFAULT_VIEWS_SETTINGS.reminderHours,
    windowMaxHours: event.viewsWindowMaxHours ?? DEFAULT_VIEWS_SETTINGS.windowMaxHours,
    suspiciousMultiplier: DEFAULT_VIEWS_SETTINGS.suspiciousMultiplier,
    suspiciousMinSamples: DEFAULT_VIEWS_SETTINGS.suspiciousMinSamples,
  };
}
