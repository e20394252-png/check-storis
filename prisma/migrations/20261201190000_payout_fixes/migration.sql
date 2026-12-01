-- Payout fixes: referral commission pool tracker + CryptoBot invoice idempotency
ALTER TABLE "Event" ADD COLUMN IF NOT EXISTS "referralPaidUsdt" DOUBLE PRECISION NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS "ProcessedCryptoInvoice" (
  id TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  "invoiceId" TEXT NOT NULL UNIQUE,
  "eventId" TEXT,
  amount DOUBLE PRECISION,
  "processedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
