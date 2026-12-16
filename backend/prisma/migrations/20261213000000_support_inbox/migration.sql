-- The support inbox (Admin → Inbox): the WhatsApp bot copies every conversation, complaint and "talk to our team"
-- request here, and staff answer customers from the dashboard (services/supportService.js). Added columns on
-- WhatsappMessage and two new tables; nothing existing changes.

-- AlterTable
ALTER TABLE "WhatsappMessage" ADD COLUMN     "author" TEXT,
ADD COLUMN     "clientId" TEXT,
ADD COLUMN     "kind" TEXT NOT NULL DEFAULT 'MESSAGE';

-- CreateTable
CREATE TABLE "SupportThread" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "phone" TEXT NOT NULL,
    "name" TEXT,
    "needsReply" BOOLEAN NOT NULL DEFAULT false,
    "unread" INTEGER NOT NULL DEFAULT 0,
    "lastText" TEXT,
    "lastMessageAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastInboundAt" TIMESTAMP(3),
    "botPausedUntil" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SupportThread_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SupportComplaint" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "ref" TEXT NOT NULL,
    "phone" TEXT NOT NULL,
    "name" TEXT,
    "orderNumber" TEXT,
    "text" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "note" TEXT,
    "resolvedBy" TEXT,
    "resolvedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SupportComplaint_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "SupportThread_tenantId_needsReply_lastMessageAt_idx" ON "SupportThread"("tenantId", "needsReply", "lastMessageAt");

-- CreateIndex
CREATE UNIQUE INDEX "SupportThread_tenantId_phone_key" ON "SupportThread"("tenantId", "phone");

-- CreateIndex
CREATE INDEX "SupportComplaint_tenantId_status_createdAt_idx" ON "SupportComplaint"("tenantId", "status", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "SupportComplaint_tenantId_ref_key" ON "SupportComplaint"("tenantId", "ref");

-- CreateIndex
CREATE UNIQUE INDEX "WhatsappMessage_tenantId_clientId_key" ON "WhatsappMessage"("tenantId", "clientId");


-- Like every other table: no access through Supabase's public Data API (see 20261025000000_row_level_security).
ALTER TABLE "SupportThread" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "SupportComplaint" ENABLE ROW LEVEL SECURITY;
