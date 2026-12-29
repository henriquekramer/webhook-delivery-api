-- AlterTable
ALTER TABLE "events" ADD COLUMN     "idempotency_key" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "events_application_id_idempotency_key_key" ON "events"("application_id", "idempotency_key");

