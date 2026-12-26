-- Alerts, email check, closed-dashboard notifications, joining AI calls, attendance, counted stock, offers and tickets.
-- Nothing is removed. Existing shops keep working the same until they turn on the new parts.

CREATE TYPE "OfferType" AS ENUM ('FIXED_PRICE', 'PERCENT_OFF');
CREATE TYPE "NoticeStatus" AS ENUM ('WAITING', 'SENT', 'FAILED');
CREATE TYPE "WorkState" AS ENUM ('WORKING', 'BREAK', 'FINISHED');
CREATE TYPE "TicketStatus" AS ENUM ('OPEN', 'CLAIMED', 'WAITING_CUSTOMER', 'SOLVED');

ALTER TABLE "Shop"
  ADD COLUMN "telegramChatId" TEXT,
  ADD COLUMN "telegramChatName" TEXT,
  ADD COLUMN "alertEmails" TEXT NOT NULL DEFAULT '',
  ADD COLUMN "alertAllCalls" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "attendanceOn" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "lat" DOUBLE PRECISION,
  ADD COLUMN "lng" DOUBLE PRECISION,
  ADD COLUMN "radiusM" INTEGER NOT NULL DEFAULT 100,
  ADD COLUMN "bulkQuantity" INTEGER DEFAULT 20,
  ADD COLUMN "bulkTotalInr" INTEGER,
  ADD COLUMN "nextTicketNo" INTEGER NOT NULL DEFAULT 1001,
  ADD COLUMN "ticketHours" INTEGER NOT NULL DEFAULT 24;

ALTER TABLE "Product"
  ADD COLUMN "stock" INTEGER,
  ADD COLUMN "held" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "lowStockAt" INTEGER NOT NULL DEFAULT 3,
  ADD COLUMN "checkedAt" TIMESTAMP(3),
  -- The last guard: whatever the program does, stock can never go below zero or below what is kept for orders.
  ADD CONSTRAINT "Product_stock_check" CHECK ("held" >= 0 AND ("stock" IS NULL OR ("stock" >= 0 AND "stock" >= "held")));

ALTER TABLE "User"
  ADD COLUMN "outsideOk" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "missedRings" INTEGER NOT NULL DEFAULT 0;

ALTER TABLE "Call"
  ADD COLUMN "productId" TEXT,
  ADD COLUMN "productName" TEXT,
  ADD COLUMN "round" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "droppedStaffIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN "takenOverAt" TIMESTAMP(3),
  ADD COLUMN "aiRestarts" INTEGER NOT NULL DEFAULT 0;

ALTER TABLE "Request"
  ADD COLUMN "bulk" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "remindAt" TIMESTAMP(3), -- Stays empty for old requests, so there is no flood of reminders on the first day.
  ADD COLUMN "reminders" INTEGER NOT NULL DEFAULT 0;
CREATE INDEX "Request_remindAt_idx" ON "Request"("remindAt");

ALTER TABLE "OrderItem"
  ADD COLUMN "listPriceInr" INTEGER,
  ADD COLUMN "offerText" TEXT,
  ADD COLUMN "productId" TEXT,
  ADD COLUMN "heldQty" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "takenQty" INTEGER NOT NULL DEFAULT 0;

ALTER TABLE "Recording" ADD COLUMN "userId" TEXT;
UPDATE "Recording" r SET "userId" = c."answeredById" FROM "Call" c WHERE c."id" = r."callId";

CREATE TABLE "StockChange" (
  "id" TEXT NOT NULL,
  "shopId" TEXT NOT NULL,
  "productId" TEXT,
  "productName" TEXT NOT NULL,
  "byName" TEXT NOT NULL,
  "orderNo" INTEGER,
  "change" INTEGER NOT NULL,
  "stockAfter" INTEGER NOT NULL,
  "reason" TEXT NOT NULL,
  "note" TEXT NOT NULL DEFAULT '',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "StockChange_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "Offer" (
  "id" TEXT NOT NULL,
  "shopId" TEXT NOT NULL,
  "productId" TEXT NOT NULL,
  "type" "OfferType" NOT NULL,
  "value" INTEGER NOT NULL,
  "minQty" INTEGER NOT NULL DEFAULT 1,
  "startsAt" TIMESTAMP(3) NOT NULL,
  "endsAt" TIMESTAMP(3) NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "Offer_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "Device" (
  "id" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "endpoint" TEXT NOT NULL,
  "p256dh" TEXT NOT NULL,
  "auth" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "Device_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "EmailCheck" (
  "id" TEXT NOT NULL,
  "shopId" TEXT NOT NULL,
  "callId" TEXT NOT NULL,
  "email" TEXT NOT NULL,
  "codeHash" TEXT,
  "expiresAt" TIMESTAMP(3),
  "tries" INTEGER NOT NULL DEFAULT 0,
  "sends" INTEGER NOT NULL DEFAULT 0,
  "lastSentAt" TIMESTAMP(3),
  "verifiedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "EmailCheck_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "Notice" (
  "id" TEXT NOT NULL,
  "shopId" TEXT NOT NULL,
  "key" TEXT NOT NULL,
  "channel" TEXT NOT NULL,
  "sendTo" TEXT NOT NULL,
  "subject" TEXT NOT NULL DEFAULT '',
  "body" TEXT NOT NULL,
  "orderId" TEXT,
  "status" "NoticeStatus" NOT NULL DEFAULT 'WAITING',
  "tries" INTEGER NOT NULL DEFAULT 0,
  "sendAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "problem" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "sentAt" TIMESTAMP(3),
  CONSTRAINT "Notice_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "Attendance" (
  "id" TEXT NOT NULL,
  "shopId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "punchInAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "punchOutAt" TIMESTAMP(3),
  "state" "WorkState" NOT NULL DEFAULT 'WORKING',
  "distanceM" INTEGER,
  "breakStartAt" TIMESTAMP(3),
  "breakSec" INTEGER NOT NULL DEFAULT 0,
  "flag" TEXT NOT NULL DEFAULT 'none',
  CONSTRAINT "Attendance_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "AttendanceFix" (
  "id" TEXT NOT NULL,
  "attendanceId" TEXT NOT NULL,
  "byName" TEXT NOT NULL,
  "reason" TEXT NOT NULL,
  "oldIn" TIMESTAMP(3) NOT NULL,
  "oldOut" TIMESTAMP(3),
  "newIn" TIMESTAMP(3) NOT NULL,
  "newOut" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "AttendanceFix_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "Ticket" (
  "id" TEXT NOT NULL,
  "shopId" TEXT NOT NULL,
  "number" INTEGER NOT NULL,
  "callId" TEXT,
  "clientId" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "phone" TEXT NOT NULL,
  "problem" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "status" "TicketStatus" NOT NULL DEFAULT 'OPEN',
  "ownerId" TEXT,
  "dueAt" TIMESTAMP(3) NOT NULL,
  "solvedNote" TEXT,
  "solvedBy" TEXT,
  "solvedAt" TIMESTAMP(3),
  "remindAt" TIMESTAMP(3),
  "reminders" INTEGER NOT NULL DEFAULT 0,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "Ticket_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "Product_id_shopId_key" ON "Product"("id", "shopId");
CREATE INDEX "StockChange_productId_createdAt_idx" ON "StockChange"("productId", "createdAt");
CREATE INDEX "StockChange_shopId_createdAt_idx" ON "StockChange"("shopId", "createdAt");
CREATE INDEX "Offer_productId_endsAt_idx" ON "Offer"("productId", "endsAt");
CREATE INDEX "Offer_shopId_idx" ON "Offer"("shopId");
CREATE UNIQUE INDEX "Device_endpoint_key" ON "Device"("endpoint");
CREATE INDEX "Device_userId_idx" ON "Device"("userId");
CREATE UNIQUE INDEX "EmailCheck_callId_key" ON "EmailCheck"("callId");
CREATE INDEX "EmailCheck_shopId_idx" ON "EmailCheck"("shopId");
CREATE INDEX "EmailCheck_email_lastSentAt_idx" ON "EmailCheck"("email", "lastSentAt");
CREATE UNIQUE INDEX "Notice_key_key" ON "Notice"("key");
CREATE INDEX "Notice_status_sendAt_idx" ON "Notice"("status", "sendAt");
CREATE INDEX "Notice_shopId_createdAt_idx" ON "Notice"("shopId", "createdAt");
CREATE INDEX "Notice_orderId_idx" ON "Notice"("orderId");
CREATE INDEX "Attendance_shopId_punchInAt_idx" ON "Attendance"("shopId", "punchInAt");
CREATE INDEX "Attendance_userId_state_idx" ON "Attendance"("userId", "state");
-- One person can have only one unfinished working period, even with two taps at once.
CREATE UNIQUE INDEX "Attendance_one_open" ON "Attendance"("userId") WHERE "state" <> 'FINISHED';
CREATE INDEX "AttendanceFix_attendanceId_idx" ON "AttendanceFix"("attendanceId");
CREATE UNIQUE INDEX "Ticket_clientId_key" ON "Ticket"("clientId");
CREATE UNIQUE INDEX "Ticket_shopId_number_key" ON "Ticket"("shopId", "number");
CREATE INDEX "Ticket_remindAt_idx" ON "Ticket"("remindAt");
CREATE INDEX "Ticket_shopId_status_dueAt_idx" ON "Ticket"("shopId", "status", "dueAt");

ALTER TABLE "StockChange" ADD CONSTRAINT "StockChange_shopId_fkey" FOREIGN KEY ("shopId") REFERENCES "Shop"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "StockChange" ADD CONSTRAINT "StockChange_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "Offer" ADD CONSTRAINT "Offer_shopId_fkey" FOREIGN KEY ("shopId") REFERENCES "Shop"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Offer" ADD CONSTRAINT "Offer_productId_shopId_fkey" FOREIGN KEY ("productId", "shopId") REFERENCES "Product"("id", "shopId") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Device" ADD CONSTRAINT "Device_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "EmailCheck" ADD CONSTRAINT "EmailCheck_shopId_fkey" FOREIGN KEY ("shopId") REFERENCES "Shop"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "EmailCheck" ADD CONSTRAINT "EmailCheck_callId_fkey" FOREIGN KEY ("callId") REFERENCES "Call"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Notice" ADD CONSTRAINT "Notice_shopId_fkey" FOREIGN KEY ("shopId") REFERENCES "Shop"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Attendance" ADD CONSTRAINT "Attendance_shopId_fkey" FOREIGN KEY ("shopId") REFERENCES "Shop"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Attendance" ADD CONSTRAINT "Attendance_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AttendanceFix" ADD CONSTRAINT "AttendanceFix_attendanceId_fkey" FOREIGN KEY ("attendanceId") REFERENCES "Attendance"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Ticket" ADD CONSTRAINT "Ticket_shopId_fkey" FOREIGN KEY ("shopId") REFERENCES "Shop"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Ticket" ADD CONSTRAINT "Ticket_callId_fkey" FOREIGN KEY ("callId") REFERENCES "Call"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "Ticket" ADD CONSTRAINT "Ticket_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
