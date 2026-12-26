-- One order with many items, order steps, stock, tunes and automatic clean-up. Nothing is removed here.

CREATE TYPE "OrderStage" AS ENUM ('NEW', 'CALLED', 'CONFIRMED', 'DELIVERED', 'CANCELLED');

ALTER TABLE "Shop"
  ADD COLUMN "nextOrderNo" INTEGER NOT NULL DEFAULT 101,
  ADD COLUMN "keepDays" INTEGER NOT NULL DEFAULT 90,
  ADD COLUMN "ringTune" TEXT NOT NULL DEFAULT 'veena',
  ADD COLUMN "callerTune" TEXT NOT NULL DEFAULT 'flute';

ALTER TABLE "Product" ADD COLUMN "inStock" BOOLEAN NOT NULL DEFAULT true;

ALTER TABLE "Request"
  ADD COLUMN "orderNo" INTEGER,
  ADD COLUMN "stage" "OrderStage",
  ADD COLUMN "totalInr" INTEGER;

CREATE TABLE "OrderItem" (
  "id" TEXT NOT NULL,
  "requestId" TEXT NOT NULL,
  "shopId" TEXT NOT NULL,
  "position" INTEGER NOT NULL,
  "name" TEXT NOT NULL,
  "quantity" INTEGER NOT NULL,
  "priceInr" INTEGER,
  CONSTRAINT "OrderItem_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ShopTune" (
  "id" TEXT NOT NULL,
  "shopId" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "mime" TEXT NOT NULL,
  "data" BYTEA NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ShopTune_pkey" PRIMARY KEY ("id")
);

-- Give older orders a number, a step and their item. Their price was never saved, so it stays empty.
WITH numbered AS (
  SELECT "id", 100 + row_number() OVER (PARTITION BY "shopId" ORDER BY "createdAt", "id") AS n FROM "Request" WHERE "type" = 'ORDER'
)
UPDATE "Request" r SET "orderNo" = numbered.n,
  "stage" = CASE WHEN r."status" = 'DONE' THEN 'DELIVERED'::"OrderStage" ELSE 'NEW'::"OrderStage" END
FROM numbered WHERE numbered."id" = r."id";

UPDATE "Shop" s SET "nextOrderNo" = m.next
FROM (SELECT "shopId", max("orderNo") + 1 AS next FROM "Request" WHERE "orderNo" IS NOT NULL GROUP BY "shopId") m
WHERE m."shopId" = s."id";

CREATE UNIQUE INDEX "Request_id_shopId_key" ON "Request"("id", "shopId");
CREATE UNIQUE INDEX "Request_shopId_orderNo_key" ON "Request"("shopId", "orderNo");

INSERT INTO "OrderItem" ("id", "requestId", "shopId", "position", "name", "quantity")
SELECT 'old_' || md5("id"), "id", "shopId", 0, "item", COALESCE("quantity", 1) FROM "Request" WHERE "type" = 'ORDER' AND "item" IS NOT NULL;

CREATE INDEX "OrderItem_requestId_idx" ON "OrderItem"("requestId");
CREATE INDEX "OrderItem_shopId_idx" ON "OrderItem"("shopId");
CREATE INDEX "ShopTune_shopId_idx" ON "ShopTune"("shopId");

ALTER TABLE "OrderItem" ADD CONSTRAINT "OrderItem_requestId_shopId_fkey" FOREIGN KEY ("requestId", "shopId") REFERENCES "Request"("id", "shopId") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "OrderItem" ADD CONSTRAINT "OrderItem_shopId_fkey" FOREIGN KEY ("shopId") REFERENCES "Shop"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ShopTune" ADD CONSTRAINT "ShopTune_shopId_fkey" FOREIGN KEY ("shopId") REFERENCES "Shop"("id") ON DELETE CASCADE ON UPDATE CASCADE;
