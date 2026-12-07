-- The POS link: the POS menu is the master, and orders go to the POS. Only added columns; nothing existing changes.
ALTER TABLE "Category" ADD COLUMN "posCategoryId" TEXT;
ALTER TABLE "MenuItem" ADD COLUMN "posItemId" TEXT;
ALTER TABLE "CustomizationOption" ADD COLUMN "posModifierId" TEXT;
ALTER TABLE "PickupLocation" ADD COLUMN "posBranchId" TEXT;
ALTER TABLE "Order" ADD COLUMN "posOrderId" TEXT;
ALTER TABLE "Order" ADD COLUMN "posError" TEXT;
CREATE INDEX "Order_posOrderId_idx" ON "Order"("posOrderId");
