ALTER TABLE "users" ADD COLUMN "session_version" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "user_mfa" ADD COLUMN "last_totp_counter" BIGINT;
ALTER TABLE "transactions" ADD COLUMN "idempotency_key" UUID;
CREATE UNIQUE INDEX "transactions_household_id_created_by_idempotency_key_key"
  ON "transactions"("household_id", "created_by", "idempotency_key");
