/**
 * Next.js instrumentation — стартует фоновые задачи на Node runtime.
 * Не выполняется на Edge и во время `next build`.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME === 'edge') return;
  if (process.env.NEXT_PHASE === 'phase-production-build') return;

  const { startViewsScheduler } = await import('@/lib/views-scheduler');
  startViewsScheduler();
}
