-- Telegram offer media on Event (trusted-organizer campaigns)
ALTER TABLE "Event" ADD COLUMN IF NOT EXISTS "tgOfferFileId" TEXT;
ALTER TABLE "Event" ADD COLUMN IF NOT EXISTS "tgOfferMediaType" TEXT;
