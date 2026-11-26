-- CreateTable
CREATE TABLE "telematics_imports" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "source" TEXT NOT NULL,
    "message_id" TEXT,
    "received_at" TIMESTAMPTZ NOT NULL,
    "filename" TEXT,
    "status" TEXT NOT NULL,
    "summary" JSONB NOT NULL DEFAULT '{}',
    "created_by_id" UUID,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "telematics_imports_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "telematics_imports_message_id_key" ON "telematics_imports"("message_id");

-- CreateIndex
CREATE INDEX "telematics_imports_organization_id_received_at_idx" ON "telematics_imports"("organization_id", "received_at");

