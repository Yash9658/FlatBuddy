-- CreateEnum
CREATE TYPE "MatchDealbreaker" AS ENUM (
  'BUDGET_OVERLAP',
  'NO_SMOKING',
  'SAME_FOOD',
  'NO_DRINKING',
  'PETS_REQUIRED',
  'SAME_GENDER'
);

-- AlterTable: Preference dealbreakers
ALTER TABLE "Preference"
  ADD COLUMN "dealbreakers" "MatchDealbreaker"[] NOT NULL DEFAULT ARRAY[]::"MatchDealbreaker"[];

-- AlterTable: ConnectionRequest symmetric pairKey
ALTER TABLE "ConnectionRequest" ADD COLUMN "pairKey" TEXT;

UPDATE "ConnectionRequest"
SET "pairKey" = LEAST("senderId", "receiverId") || ':' || GREATEST("senderId", "receiverId")
WHERE "pairKey" IS NULL;

-- Deduplicate any legacy reversed pairs before enforcing uniqueness (keep earliest row)
DELETE FROM "ConnectionRequest" a
USING "ConnectionRequest" b
WHERE a."pairKey" = b."pairKey"
  AND (
    a."createdAt" > b."createdAt"
    OR (a."createdAt" = b."createdAt" AND a."id" > b."id")
  );

ALTER TABLE "ConnectionRequest" ALTER COLUMN "pairKey" SET NOT NULL;

CREATE UNIQUE INDEX "ConnectionRequest_pairKey_key" ON "ConnectionRequest"("pairKey");

-- AlterTable: Subscription event ordering guard
ALTER TABLE "Subscription" ADD COLUMN "lastStripeEventCreated" INTEGER;

-- CreateTable: StripeWebhookEvent deduplication
CREATE TABLE "StripeWebhookEvent" (
    "id" TEXT NOT NULL,
    "eventType" TEXT NOT NULL,
    "processedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StripeWebhookEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex: composite & lookup performance indexes
CREATE INDEX "User_role_isEmailVerified_isSuspended_idx" ON "User"("role", "isEmailVerified", "isSuspended");
CREATE INDEX "Profile_targetCityId_occupation_idx" ON "Profile"("targetCityId", "occupation");
CREATE INDEX "Property_status_cityId_monthlyRent_idx" ON "Property"("status", "cityId", "monthlyRent");
CREATE INDEX "Property_ownerId_status_idx" ON "Property"("ownerId", "status");
CREATE INDEX "Property_cityId_areaName_status_idx" ON "Property"("cityId", "areaName", "status");
CREATE INDEX "RefreshToken_userId_revokedAt_idx" ON "RefreshToken"("userId", "revokedAt");
CREATE INDEX "RefreshToken_tokenHash_idx" ON "RefreshToken"("tokenHash");
CREATE INDEX "ConnectionRequest_senderId_status_idx" ON "ConnectionRequest"("senderId", "status");
CREATE INDEX "ConnectionRequest_receiverId_status_idx" ON "ConnectionRequest"("receiverId", "status");
CREATE INDEX "Message_chatId_createdAt_idx" ON "Message"("chatId", "createdAt");
CREATE INDEX "SavedProperty_propertyId_idx" ON "SavedProperty"("propertyId");
CREATE INDEX "Report_resolved_createdAt_idx" ON "Report"("resolved", "createdAt");
