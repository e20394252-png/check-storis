import { NextRequest, NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(req: NextRequest) {
  const { getSession } = await import('@/lib/admin-session');
  const me = await getSession();
  const key = req.nextUrl.searchParams.get('key');
  const adminSecret = process.env.ADMIN_SECRET || 'checkStoris2026';
  if (!me?.isSuperAdmin && key !== adminSecret) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const dbUrl = process.env.DATABASE_URL;
  if (!dbUrl) return NextResponse.json({ error: 'DATABASE_URL not set' }, { status: 500 });

  try {
    const { getPrisma } = await import('@/lib/prisma');
    const prisma = getPrisma();
    await prisma.$connect();
    const results: string[] = [];

    const run = async (label: string, sql: string) => {
      try {
        await prisma.$executeRawUnsafe(sql);
        results.push(`✅ ${label}`);
      } catch (e: any) {
        results.push(`⚠️ ${label}: ${e.message.split('\n')[0]}`);
      }
    };

    // ENUMS
    await run('ENUM RegistrationStatus', `
      DO $$ BEGIN
        CREATE TYPE "RegistrationStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED');
      EXCEPTION WHEN duplicate_object THEN NULL;
      END $$;
    `);
    await run('ENUM OrganizerStatus', `
      DO $$ BEGIN
        CREATE TYPE "OrganizerStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED');
      EXCEPTION WHEN duplicate_object THEN NULL;
      END $$;
    `);

    // User table
    await run('Table User', `
      CREATE TABLE IF NOT EXISTS "User" (
        id TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
        telegram_id BIGINT UNIQUE NOT NULL,
        username TEXT,
        first_name TEXT,
        "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    // Organizer table (NEW)
    await run('Table Organizer', `
      CREATE TABLE IF NOT EXISTS "Organizer" (
        id TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
        telegram_id BIGINT UNIQUE NOT NULL,
        username TEXT,
        first_name TEXT,
        photo_url TEXT,
        status "OrganizerStatus" NOT NULL DEFAULT 'PENDING',
        "isSuperAdmin" BOOLEAN NOT NULL DEFAULT FALSE,
        "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    // Event table
    await run('Table Event', `
      CREATE TABLE IF NOT EXISTS "Event" (
        id TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
        title TEXT NOT NULL,
        description TEXT,
        date TIMESTAMPTZ,
        location TEXT,
        "repostUrl" TEXT,
        "isActive" BOOLEAN NOT NULL DEFAULT TRUE,
        "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    // New columns on Event
    await run('Event.imageUrl', `ALTER TABLE "Event" ADD COLUMN IF NOT EXISTS "imageUrl" TEXT;`);
    await run('Event.organizerId', `ALTER TABLE "Event" ADD COLUMN IF NOT EXISTS "organizerId" TEXT;`);
    await run('Event FK organizer', `
      DO $$ BEGIN
        ALTER TABLE "Event" ADD CONSTRAINT fk_event_organizer FOREIGN KEY ("organizerId") REFERENCES "Organizer"(id);
      EXCEPTION WHEN duplicate_object THEN NULL;
      END $$;
    `);
    await run('Event.price', `ALTER TABLE "Event" ADD COLUMN IF NOT EXISTS "price" INTEGER;`);
    await run('Event.discountPrice', `ALTER TABLE "Event" ADD COLUMN IF NOT EXISTS "discountPrice" INTEGER;`);

    // Organizer login/password fields
    await run('Organizer.login', `ALTER TABLE "Organizer" ADD COLUMN IF NOT EXISTS "login" TEXT;`);
    await run('Organizer.password', `ALTER TABLE "Organizer" ADD COLUMN IF NOT EXISTS "password" TEXT;`);
    await run('Organizer.login unique', `
      DO $$ BEGIN
        ALTER TABLE "Organizer" ADD CONSTRAINT "Organizer_login_key" UNIQUE ("login");
      EXCEPTION WHEN duplicate_table THEN NULL; WHEN duplicate_object THEN NULL;
      END $$;
    `);
    // telegram_id может быть 0 для организаторов по логину — убираем NOT NULL если мешает
    await run('Organizer.telegram_id nullable', `
      ALTER TABLE "Organizer" ALTER COLUMN telegram_id DROP NOT NULL;
    `);
    // Фикс: записи с telegram_id=0 → null (чтобы не блокировали unique)
    await run('Fix telegram_id=0 to null', `
      UPDATE "Organizer" SET telegram_id = NULL WHERE telegram_id = 0;
    `);

    // Registration table
    await run('Table Registration', `
      CREATE TABLE IF NOT EXISTS "Registration" (
        id TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
        "userId" TEXT NOT NULL,
        "eventId" TEXT NOT NULL,
        status "RegistrationStatus" NOT NULL DEFAULT 'PENDING',
        "proofUrl" TEXT,
        "adminNote" TEXT,
        "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        CONSTRAINT fk_user FOREIGN KEY ("userId") REFERENCES "User"(id) ON DELETE CASCADE,
        CONSTRAINT fk_event FOREIGN KEY ("eventId") REFERENCES "Event"(id)
      );
    `);

    // New column on Registration
    await run('Registration.storyUrl', `ALTER TABLE "Registration" ADD COLUMN IF NOT EXISTS "storyUrl" TEXT;`);

    // Constraints
    await run('Drop old userId unique', `ALTER TABLE "Registration" DROP CONSTRAINT IF EXISTS "Registration_userId_key";`);
    await run('Compound unique userId+eventId', `
      DO $$ BEGIN
        ALTER TABLE "Registration" ADD CONSTRAINT "Registration_userId_eventId_key" UNIQUE ("userId", "eventId");
      EXCEPTION WHEN duplicate_table THEN NULL;
      END $$;
    `);

    // PaymentRequest table
    await run('Table PaymentRequest', `
      CREATE TABLE IF NOT EXISTS "PaymentRequest" (
        id TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
        "eventId" TEXT NOT NULL,
        "eventTitle" TEXT NOT NULL DEFAULT '',
        price INTEGER NOT NULL DEFAULT 0,
        "paymentType" TEXT NOT NULL DEFAULT 'full',
        "telegramId" BIGINT NOT NULL,
        "firstName" TEXT,
        username TEXT,
        status TEXT NOT NULL DEFAULT 'new',
        "createdAt" TIMESTAMPTZ DEFAULT now(),
        CONSTRAINT fk_pr_event FOREIGN KEY ("eventId") REFERENCES "Event"(id)
      );
    `);

    // ════════════════════════════════════════════════════════════
    // Платные репосты — новые поля и таблицы
    // ════════════════════════════════════════════════════════════

    // Event — новые поля для платного репоста
    await run('Event.isPaidRepost', `ALTER TABLE "Event" ADD COLUMN IF NOT EXISTS "isPaidRepost" BOOLEAN NOT NULL DEFAULT FALSE;`);
    await run('Event.repostRewardUsdt', `ALTER TABLE "Event" ADD COLUMN IF NOT EXISTS "repostRewardUsdt" DOUBLE PRECISION;`);
    await run('Event.repostsNeeded', `ALTER TABLE "Event" ADD COLUMN IF NOT EXISTS "repostsNeeded" INTEGER;`);
    await run('Event.repostsFilled', `ALTER TABLE "Event" ADD COLUMN IF NOT EXISTS "repostsFilled" INTEGER NOT NULL DEFAULT 0;`);
    await run('Event.campaignBudget', `ALTER TABLE "Event" ADD COLUMN IF NOT EXISTS "campaignBudget" DOUBLE PRECISION;`);
    await run('Event.campaignTotal', `ALTER TABLE "Event" ADD COLUMN IF NOT EXISTS "campaignTotal" DOUBLE PRECISION;`);
    await run('Event.campaignStatus', `ALTER TABLE "Event" ADD COLUMN IF NOT EXISTS "campaignStatus" TEXT;`);
    await run('Event.invoiceId', `ALTER TABLE "Event" ADD COLUMN IF NOT EXISTS "invoiceId" TEXT;`);
    await run('Event.invoiceUrl', `ALTER TABLE "Event" ADD COLUMN IF NOT EXISTS "invoiceUrl" TEXT;`);
    await run('Event.isFeatured', `ALTER TABLE "Event" ADD COLUMN IF NOT EXISTS "isFeatured" BOOLEAN NOT NULL DEFAULT FALSE;`);
    await run('Event.referralPaidUsdt', `ALTER TABLE "Event" ADD COLUMN IF NOT EXISTS "referralPaidUsdt" DOUBLE PRECISION NOT NULL DEFAULT 0;`);
    await run('Event.payoutMode', `ALTER TABLE "Event" ADD COLUMN IF NOT EXISTS "payoutMode" TEXT NOT NULL DEFAULT 'fixed';`);
    await run('Event.rewardsPaidUsdt', `ALTER TABLE "Event" ADD COLUMN IF NOT EXISTS "rewardsPaidUsdt" DOUBLE PRECISION NOT NULL DEFAULT 0;`);
    await run('Event.viewsBucketsJson', `ALTER TABLE "Event" ADD COLUMN IF NOT EXISTS "viewsBucketsJson" TEXT;`);
    await run('Event.viewsPayoutCapUsdt', `ALTER TABLE "Event" ADD COLUMN IF NOT EXISTS "viewsPayoutCapUsdt" DOUBLE PRECISION;`);
    await run('Event.viewsPerThousandUsdt', `ALTER TABLE "Event" ADD COLUMN IF NOT EXISTS "viewsPerThousandUsdt" DOUBLE PRECISION;`);
    await run('Event.viewsReminderHours', `ALTER TABLE "Event" ADD COLUMN IF NOT EXISTS "viewsReminderHours" DOUBLE PRECISION;`);
    await run('Event.viewsWindowMaxHours', `ALTER TABLE "Event" ADD COLUMN IF NOT EXISTS "viewsWindowMaxHours" DOUBLE PRECISION;`);
    await run('Event.viewsAutoPayout', `ALTER TABLE "Event" ADD COLUMN IF NOT EXISTS "viewsAutoPayout" BOOLEAN NOT NULL DEFAULT FALSE;`);

    await run('Registration.proofAcceptedAt', `ALTER TABLE "Registration" ADD COLUMN IF NOT EXISTS "proofAcceptedAt" TIMESTAMPTZ;`);
    await run('Registration.viewsProofUrl', `ALTER TABLE "Registration" ADD COLUMN IF NOT EXISTS "viewsProofUrl" TEXT;`);
    await run('Registration.viewsSubmittedAt', `ALTER TABLE "Registration" ADD COLUMN IF NOT EXISTS "viewsSubmittedAt" TIMESTAMPTZ;`);
    await run('Registration.viewsDetected', `ALTER TABLE "Registration" ADD COLUMN IF NOT EXISTS "viewsDetected" INTEGER;`);
    await run('Registration.viewsFinal', `ALTER TABLE "Registration" ADD COLUMN IF NOT EXISTS "viewsFinal" INTEGER;`);
    await run('Registration.viewsReminderSentAt', `ALTER TABLE "Registration" ADD COLUMN IF NOT EXISTS "viewsReminderSentAt" TIMESTAMPTZ;`);
    await run('Registration.viewsSuspicious', `ALTER TABLE "Registration" ADD COLUMN IF NOT EXISTS "viewsSuspicious" BOOLEAN NOT NULL DEFAULT FALSE;`);

    await run('ENUM RegistrationStatus AWAITING_VIEWS', `
      DO $$ BEGIN
        ALTER TYPE "RegistrationStatus" ADD VALUE IF NOT EXISTS 'AWAITING_VIEWS';
      EXCEPTION WHEN duplicate_object THEN NULL;
      END $$;
    `);
    await run('ENUM RegistrationStatus VIEWS_PENDING', `
      DO $$ BEGIN
        ALTER TYPE "RegistrationStatus" ADD VALUE IF NOT EXISTS 'VIEWS_PENDING';
      EXCEPTION WHEN duplicate_object THEN NULL;
      END $$;
    `);
    await run('ENUM RegistrationStatus EXPIRED', `
      DO $$ BEGIN
        ALTER TYPE "RegistrationStatus" ADD VALUE IF NOT EXISTS 'EXPIRED';
      EXCEPTION WHEN duplicate_object THEN NULL;
      END $$;
    `);

    await run('Table UserViewSample', `
      CREATE TABLE IF NOT EXISTS "UserViewSample" (
        id TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
        "userId" TEXT NOT NULL,
        "registrationId" TEXT,
        "eventId" TEXT,
        views INTEGER NOT NULL,
        "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        CONSTRAINT fk_viewsample_user FOREIGN KEY ("userId") REFERENCES "User"(id) ON DELETE CASCADE
      );
    `);

    await run('Table AppSetting', `
      CREATE TABLE IF NOT EXISTS "AppSetting" (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    // Registration — paidAmount
    await run('Registration.paidAmount', `ALTER TABLE "Registration" ADD COLUMN IF NOT EXISTS "paidAmount" DOUBLE PRECISION;`);

    // UserWallet table
    await run('Table UserWallet', `
      CREATE TABLE IF NOT EXISTS "UserWallet" (
        id TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
        "userId" TEXT UNIQUE NOT NULL,
        balance DOUBLE PRECISION NOT NULL DEFAULT 0,
        "totalEarned" DOUBLE PRECISION NOT NULL DEFAULT 0,
        "totalPaid" DOUBLE PRECISION NOT NULL DEFAULT 0,
        "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        CONSTRAINT fk_wallet_user FOREIGN KEY ("userId") REFERENCES "User"(id) ON DELETE CASCADE
      );
    `);

    // Withdrawal table
    await run('Table Withdrawal', `
      CREATE TABLE IF NOT EXISTS "Withdrawal" (
        id TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
        "walletId" TEXT NOT NULL,
        amount DOUBLE PRECISION NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        "transferId" TEXT,
        error TEXT,
        "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        CONSTRAINT fk_withdrawal_wallet FOREIGN KEY ("walletId") REFERENCES "UserWallet"(id)
      );
    `);

    // OrganizerBalance table
    await run('Table OrganizerBalance', `
      CREATE TABLE IF NOT EXISTS "OrganizerBalance" (
        id TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
        "organizerId" TEXT UNIQUE NOT NULL,
        balance DOUBLE PRECISION NOT NULL DEFAULT 0,
        "totalDeposited" DOUBLE PRECISION NOT NULL DEFAULT 0,
        "totalSpent" DOUBLE PRECISION NOT NULL DEFAULT 0,
        "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        CONSTRAINT fk_orgbalance_org FOREIGN KEY ("organizerId") REFERENCES "Organizer"(id)
      );
    `);

    // ════════════════════════════════════════════════════════════
    // Реферальная система
    // ════════════════════════════════════════════════════════════

    await run('User.referralCode', `ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "referralCode" TEXT;`);
    await run('User.referralCode unique', `
      DO $$ BEGIN
        ALTER TABLE "User" ADD CONSTRAINT "User_referralCode_key" UNIQUE ("referralCode");
      EXCEPTION WHEN duplicate_table THEN NULL; WHEN duplicate_object THEN NULL;
      END $$;
    `);
    await run('User.referredById', `ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "referredById" TEXT;`);
    await run('User FK referredBy', `
      DO $$ BEGIN
        ALTER TABLE "User" ADD CONSTRAINT fk_user_referrer FOREIGN KEY ("referredById") REFERENCES "User"(id);
      EXCEPTION WHEN duplicate_object THEN NULL;
      END $$;
    `);

    // ReferralEarning table
    await run('Table ReferralEarning', `
      CREATE TABLE IF NOT EXISTS "ReferralEarning" (
        id TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
        "referrerId" TEXT NOT NULL,
        "referralId" TEXT NOT NULL,
        "registrationId" TEXT NOT NULL,
        amount DOUBLE PRECISION NOT NULL,
        type TEXT NOT NULL,
        "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    // CryptoBot invoice idempotency
    await run('Table ProcessedCryptoInvoice', `
      CREATE TABLE IF NOT EXISTS "ProcessedCryptoInvoice" (
        id TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
        "invoiceId" TEXT NOT NULL UNIQUE,
        "eventId" TEXT,
        amount DOUBLE PRECISION,
        "processedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    // ════════════════════════════════════════════════════════════
    // Trusted organizers (быстрый запуск views-кампаний из ЛС)
    // ════════════════════════════════════════════════════════════
    await run('Table TrustedOrganizer', `
      CREATE TABLE IF NOT EXISTS "TrustedOrganizer" (
        id TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
        "telegramId" BIGINT NOT NULL UNIQUE,
        label TEXT,
        "markupRate" DOUBLE PRECISION NOT NULL DEFAULT 1.2,
        "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);
    await run('Table TrustedCampaignDraft', `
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
    `);
    await run('Index TrustedCampaignDraft telegramId+status', `
      CREATE INDEX IF NOT EXISTS "TrustedCampaignDraft_telegramId_status_idx"
        ON "TrustedCampaignDraft" ("telegramId", status);
    `);
    await run('Seed TrustedOrganizer 214831617', `
      INSERT INTO "TrustedOrganizer" (id, "telegramId", label, "markupRate", "createdAt", "updatedAt")
      VALUES (gen_random_uuid()::text, 214831617, 'Trusted #1', 1.2, NOW(), NOW())
      ON CONFLICT ("telegramId") DO NOTHING;
    `);
    await run('Seed TrustedOrganizer 886461030', `
      INSERT INTO "TrustedOrganizer" (id, "telegramId", label, "markupRate", "createdAt", "updatedAt")
      VALUES (gen_random_uuid()::text, 886461030, 'Trusted #2', 1.2, NOW(), NOW())
      ON CONFLICT ("telegramId") DO NOTHING;
    `);

    await run('Event.tgOfferFileId', `ALTER TABLE "Event" ADD COLUMN IF NOT EXISTS "tgOfferFileId" TEXT;`);
    await run('Event.tgOfferMediaType', `ALTER TABLE "Event" ADD COLUMN IF NOT EXISTS "tgOfferMediaType" TEXT;`);

    try {
      const { backfillTrustedEventMedia } = await import('@/lib/trusted-campaign');
      const bf = await backfillTrustedEventMedia(prisma);
      results.push(`✅ Backfill trusted event media: ${bf.updated}`);
    } catch (e: any) {
      results.push(`⚠️ Backfill trusted event media: ${e.message?.split('\n')[0] || e}`);
    }

    const tables = await prisma.$queryRawUnsafe<{ tablename: string }[]>(
      `SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename;`
    );
    await prisma.$disconnect();

    return NextResponse.json({ success: true, results, tables: tables.map((t: any) => t.tablename) });
  } catch (err: any) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}

export async function GET(req: NextRequest) {
  // Allow superadmin session OR admin secret key
  const { getSession } = await import('@/lib/admin-session');
  const me = await getSession();
  const key = req.nextUrl.searchParams.get('key');
  const adminSecret = process.env.ADMIN_SECRET || 'checkStoris2026';

  if (!me?.isSuperAdmin && key !== adminSecret) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  // Run migration (same as POST)
  return POST(req);
}
