-- Separate shops, safer calls, and one list of customer requests.
-- Existing shops, products, answers, staff and calls are all kept.

ALTER TYPE "UserRole" ADD VALUE 'PLATFORM';
CREATE TYPE "ShopStatus" AS ENUM ('ACTIVE', 'PAUSED');
CREATE TYPE "RequestType" AS ENUM ('ORDER', 'MESSAGE', 'CALLBACK');
CREATE TYPE "RequestStatus" AS ENUM ('OPEN', 'DONE');

ALTER TABLE "Shop"
  ADD COLUMN "weeklyHours" JSONB,
  ADD COLUMN "timezone" TEXT NOT NULL DEFAULT 'Asia/Kolkata',
  ADD COLUMN "status" "ShopStatus" NOT NULL DEFAULT 'ACTIVE',
  ADD COLUMN "aiEnabled" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "ringSeconds" INTEGER NOT NULL DEFAULT 20,
  ADD COLUMN "maxDailyCalls" INTEGER NOT NULL DEFAULT 50;

ALTER TABLE "Product"
  ADD COLUMN "aliases" TEXT NOT NULL DEFAULT '',
  ADD COLUMN "isActive" BOOLEAN NOT NULL DEFAULT true;

ALTER TABLE "Faq"
  ADD COLUMN "aliases" TEXT NOT NULL DEFAULT '',
  ADD COLUMN "isActive" BOOLEAN NOT NULL DEFAULT true;

ALTER TABLE "User"
  ALTER COLUMN "shopId" DROP NOT NULL,
  ADD COLUMN "isActive" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "mustChangePassword" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "sessionVersion" INTEGER NOT NULL DEFAULT 1;

-- Shop people always have a shop. Platform people never do.
ALTER TABLE "User" ADD CONSTRAINT "User_shop_matches_role"
  CHECK (("role"::text = 'PLATFORM') = ("shopId" IS NULL));

ALTER TABLE "Call"
  ADD COLUMN "targetStaffIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN "declinedStaffIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN "aiReason" TEXT,
  ADD COLUMN "aiDeadlineAt" TIMESTAMP(3),
  ADD COLUMN "maxEndsAt" TIMESTAMP(3);

CREATE UNIQUE INDEX "Call_id_shopId_key" ON "Call"("id", "shopId");

-- No call can still be running while the update is installed.
UPDATE "Call" SET "status" = 'MISSED', "endReason" = 'server_restarted', "endedAt" = COALESCE("endedAt", CURRENT_TIMESTAMP)
  WHERE "status" = 'RINGING' OR ("status" = 'AI_ACTIVE' AND NOT "handledByAi");
UPDATE "Call" SET "status" = 'ENDED', "endReason" = 'server_restarted', "endedAt" = COALESCE("endedAt", CURRENT_TIMESTAMP)
  WHERE "status" IN ('ANSWERED', 'AI_ACTIVE');

CREATE TABLE "TranscriptLine" (
  "id" TEXT NOT NULL,
  "callId" TEXT NOT NULL,
  "shopId" TEXT NOT NULL,
  "clientId" TEXT NOT NULL,
  "role" TEXT NOT NULL,
  "text" TEXT NOT NULL,
  "latencyMs" INTEGER,
  "spokenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "TranscriptLine_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "Request" (
  "id" TEXT NOT NULL,
  "shopId" TEXT NOT NULL,
  "callId" TEXT NOT NULL,
  "clientId" TEXT NOT NULL,
  "type" "RequestType" NOT NULL,
  "status" "RequestStatus" NOT NULL DEFAULT 'OPEN',
  "name" TEXT NOT NULL,
  "phone" TEXT NOT NULL,
  "item" TEXT,
  "quantity" INTEGER,
  "message" TEXT,
  "handledById" TEXT,
  "handledAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "Request_pkey" PRIMARY KEY ("id")
);

-- Copy what older calls already saved.
INSERT INTO "TranscriptLine" ("id", "callId", "shopId", "clientId", "role", "text", "latencyMs", "spokenAt")
SELECT 'old_' || md5(c."id" || ':' || e.n), c."id", c."shopId", 'old:' || e.n,
       CASE WHEN e.v->>'role' = 'customer' THEN 'customer' ELSE 'ai' END,
       e.v->>'text',
       CASE WHEN jsonb_typeof(e.v->'replyLatencyMs') = 'number' THEN round((e.v->>'replyLatencyMs')::numeric)::int END,
       c."createdAt" + (e.n * interval '1 second')
FROM "Call" c
CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(c."transcriptJson") = 'array' THEN c."transcriptJson" ELSE '[]'::jsonb END)
  WITH ORDINALITY AS e(v, n)
WHERE COALESCE(e.v->>'text', '') <> '';

INSERT INTO "Request" ("id", "shopId", "callId", "clientId", "type", "name", "phone", "item", "quantity", "createdAt", "updatedAt")
SELECT 'old_' || md5(c."id" || ':order'), c."shopId", c."id", 'old:order', 'ORDER',
       COALESCE(c."orderRequestJson"->>'customerName', 'Customer'), COALESCE(c."orderRequestJson"->>'phone', ''),
       c."orderRequestJson"->>'item',
       CASE WHEN jsonb_typeof(c."orderRequestJson"->'quantity') = 'number' THEN (c."orderRequestJson"->>'quantity')::numeric::int END,
       c."createdAt", CURRENT_TIMESTAMP
FROM "Call" c WHERE jsonb_typeof(c."orderRequestJson") = 'object';

INSERT INTO "Request" ("id", "shopId", "callId", "clientId", "type", "name", "phone", "message", "createdAt", "updatedAt")
SELECT 'old_' || md5(c."id" || ':callback'), c."shopId", c."id", 'old:callback', 'CALLBACK',
       COALESCE(c."callbackName", 'Customer'), c."callbackPhone", c."callbackMessage", c."createdAt", CURRENT_TIMESTAMP
FROM "Call" c WHERE c."callbackPhone" IS NOT NULL;

CREATE UNIQUE INDEX "TranscriptLine_callId_clientId_key" ON "TranscriptLine"("callId", "clientId");
CREATE INDEX "TranscriptLine_callId_spokenAt_idx" ON "TranscriptLine"("callId", "spokenAt");
CREATE INDEX "TranscriptLine_shopId_idx" ON "TranscriptLine"("shopId");
CREATE UNIQUE INDEX "Request_callId_clientId_key" ON "Request"("callId", "clientId");
CREATE INDEX "Request_shopId_status_createdAt_idx" ON "Request"("shopId", "status", "createdAt");

ALTER TABLE "TranscriptLine" ADD CONSTRAINT "TranscriptLine_callId_shopId_fkey" FOREIGN KEY ("callId", "shopId") REFERENCES "Call"("id", "shopId") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "TranscriptLine" ADD CONSTRAINT "TranscriptLine_shopId_fkey" FOREIGN KEY ("shopId") REFERENCES "Shop"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Request" ADD CONSTRAINT "Request_callId_shopId_fkey" FOREIGN KEY ("callId", "shopId") REFERENCES "Call"("id", "shopId") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Request" ADD CONSTRAINT "Request_shopId_fkey" FOREIGN KEY ("shopId") REFERENCES "Shop"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Request" ADD CONSTRAINT "Request_handledById_fkey" FOREIGN KEY ("handledById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
