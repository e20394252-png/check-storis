/**
 * Внутренний планировщик views-jobs (напоминания + expiry).
 * Стартует из instrumentation.ts на Node runtime; не для edge/build.
 */
import { getPrisma } from '@/lib/prisma';
import { processViewsJobs } from '@/lib/views-reminders';

const INTERVAL_MS = 15 * 60 * 1000;
const LEASE_KEY = 'views_jobs_lease';
/** Лизинг чуть короче интервала, чтобы следующий тик мог взять замок. */
const LEASE_MS = 14 * 60 * 1000;
const GLOBAL_FLAG = '__csViewsSchedulerStarted';

declare global {
  // eslint-disable-next-line no-var
  var __csViewsSchedulerStarted: boolean | undefined;
}

function shouldSkipBoot(): boolean {
  if (process.env.NEXT_RUNTIME === 'edge') return true;
  if (process.env.NEXT_PHASE === 'phase-production-build') return true;
  // Во время `next build` / сборки standalone
  if (process.env.npm_lifecycle_event === 'build') return true;
  return false;
}

/**
 * Атомарный lease через AppSetting: только один инстанс крутит jobs за окно.
 * Напоминания дополнительно защищены updateMany(viewsReminderSentAt: null).
 */
async function tryAcquireLease(): Promise<boolean> {
  const prisma = getPrisma();
  const nowIso = new Date().toISOString();
  const untilIso = new Date(Date.now() + LEASE_MS).toISOString();

  try {
    const claimed = await prisma.$queryRaw<{ key: string }[]>`
      INSERT INTO "AppSetting" (key, value, "updatedAt")
      VALUES (${LEASE_KEY}, ${untilIso}, NOW())
      ON CONFLICT (key) DO UPDATE
        SET value = EXCLUDED.value,
            "updatedAt" = NOW()
      WHERE "AppSetting".value < ${nowIso}
      RETURNING key
    `;
    return Array.isArray(claimed) && claimed.length > 0;
  } catch (err) {
    console.error('[views-scheduler] lease error:', err);
    // Если таблицы ещё нет — не валим процесс, просто пропустим тик
    return false;
  }
}

let tickRunning = false;

async function tick(): Promise<void> {
  if (tickRunning) return;
  tickRunning = true;
  try {
    const got = await tryAcquireLease();
    if (!got) {
      console.log('[views-scheduler] skip tick (lease held)');
      return;
    }
    const prisma = getPrisma();
    const result = await processViewsJobs(prisma);
    if (result.reminded || result.expired) {
      console.log('[views-scheduler]', result);
    }
  } catch (err) {
    console.error('[views-scheduler] tick failed:', err);
  } finally {
    tickRunning = false;
  }
}

/** Запуск интервала (идемпотентно в рамках процесса). */
export function startViewsScheduler(): void {
  if (shouldSkipBoot()) {
    console.log('[views-scheduler] skip boot (edge/build)');
    return;
  }
  if (globalThis[GLOBAL_FLAG]) return;
  globalThis[GLOBAL_FLAG] = true;

  console.log('[views-scheduler] started, interval 15m');
  // Первый проход через ~30с после бута (дать БД подняться), далее каждые 15м
  setTimeout(() => {
    tick().catch(console.error);
    setInterval(() => {
      tick().catch(console.error);
    }, INTERVAL_MS);
  }, 30_000);
}
