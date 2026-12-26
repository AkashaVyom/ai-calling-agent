-- Product photos, and what goes into receipts. Nothing is removed.

ALTER TABLE "Shop" ADD COLUMN "showMore" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "Product" ADD COLUMN "featured" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE "ProductPhoto" (
  "id" TEXT NOT NULL,
  "shopId" TEXT NOT NULL,
  "productId" TEXT NOT NULL,
  "position" INTEGER NOT NULL,
  "data" BYTEA NOT NULL,
  "small" BYTEA NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ProductPhoto_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "ProductPhoto_productId_position_idx" ON "ProductPhoto"("productId", "position");
CREATE INDEX "ProductPhoto_shopId_idx" ON "ProductPhoto"("shopId");
ALTER TABLE "ProductPhoto" ADD CONSTRAINT "ProductPhoto_shopId_fkey" FOREIGN KEY ("shopId") REFERENCES "Shop"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ProductPhoto" ADD CONSTRAINT "ProductPhoto_productId_shopId_fkey" FOREIGN KEY ("productId", "shopId") REFERENCES "Product"("id", "shopId") ON DELETE CASCADE ON UPDATE CASCADE;
