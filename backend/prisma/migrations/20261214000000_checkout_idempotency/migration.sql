-- The WhatsApp bot's checkout contract: a repeat of an order request (same Idempotency-Key) gets the first
-- order back, and the order keeps the client's checkout reference. Nullable: website orders carry neither.

-- AlterTable
ALTER TABLE "Order" ADD COLUMN     "clientReference" TEXT,
ADD COLUMN     "idempotencyKey" TEXT,
ADD COLUMN     "requestHash" TEXT;

-- CreateIndex
CREATE INDEX "Order_tenantId_clientReference_idx" ON "Order"("tenantId", "clientReference");

-- CreateIndex
CREATE UNIQUE INDEX "Order_tenantId_idempotencyKey_key" ON "Order"("tenantId", "idempotencyKey");
