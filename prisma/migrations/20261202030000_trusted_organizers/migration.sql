-- Trusted organizers + campaign drafts from Telegram DMs
CREATE TABLE IF NOT EXISTS "TrustedOrganizer" (
  id TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  "telegramId" BIGINT NOT NULL UNIQUE,
  label TEXT,
  "markupRate" DOUBLE PRECISION NOT NULL DEFAULT 1.2,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS "TrustedCampaignDraft" (
  id TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  "telegramId" BIGINT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft',
  "offerText" TEXT,
  "offerLink" TEXT,
  "mediaType" TEXT,
  "mediaFileId" TEXT,
  title TEXT NOT NULL,
  description TEXT,
  "budgetUsdt" DOUBLE PRECISION NOT NULL,
  "markupRate" DOUBLE PRECISION NOT NULL DEFAULT 1.2,
  "pendingBudgetInput" BOOLEAN NOT NULL DEFAULT FALSE,
  "eventId" TEXT,
  "invoiceId" TEXT,
  "invoiceUrl" TEXT,
  "previewMessageId" INTEGER,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  "expiresAt" TIMESTAMPTZ NOT NULL,
  "launchedAt" TIMESTAMPTZ,
  "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS "TrustedCampaignDraft_telegramId_status_idx"
  ON "TrustedCampaignDraft" ("telegramId", status);

-- Стартовый список доверенных (коэффициент 1.2)
INSERT INTO "TrustedOrganizer" (id, "telegramId", label, "markupRate", "createdAt", "updatedAt")
VALUES
  (gen_random_uuid()::text, 214831617, 'Trusted #1', 1.2, NOW(), NOW()),
  (gen_random_uuid()::text, 886461030, 'Trusted #2', 1.2, NOW(), NOW())
ON CONFLICT ("telegramId") DO NOTHING;
