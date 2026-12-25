-- Safe cancel of unpaid orders (WhatsApp) and payments that arrive for a cancelled order.
--
-- refundStatus: NEEDED when money was captured for an order that was already cancelled (it never goes to the
-- kitchen, the printer or Foodics), then REFUNDED or KEPT once staff decide. Null for every other order.
-- paymentExpiresAt: when the order's payment link stops working (Tap's charge expiry).
-- All nullable: no existing order changes, apart from the backfill below.

-- AlterTable
ALTER TABLE "Order" ADD COLUMN     "paymentExpiresAt" TIMESTAMP(3),
ADD COLUMN     "refundStatus" TEXT,
ADD COLUMN     "refundNeededAt" TIMESTAMP(3),
ADD COLUMN     "refundDecidedAt" TIMESTAMP(3),
ADD COLUMN     "refundDecidedBy" TEXT,
ADD COLUMN     "refundNote" TEXT;

-- CreateIndex
CREATE INDEX "Order_tenantId_refundStatus_idx" ON "Order"("tenantId", "refundStatus");

-- Backfill: orders already paid after they were cancelled (logged "REFUND NEEDED" until now) are marked, so staff
-- see them and decide. An order paid first and cancelled afterwards by staff is left alone.
UPDATE "Order"
SET "refundStatus" = 'NEEDED', "refundNeededAt" = "paidAt"
WHERE "status" = 'CANCELLED'
  AND "paymentStatus" = 'PAID'
  AND "paidAt" IS NOT NULL
  AND ("cancelledAt" IS NULL OR "cancelledAt" <= "paidAt");
