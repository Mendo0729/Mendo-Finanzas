-- Invitations are email-bound, not bearer tokens. Only one pending invitation
-- per normalized recipient and household may exist at any time.
CREATE TABLE "household_invitations" (
    "id" BIGSERIAL NOT NULL,
    "household_id" BIGINT NOT NULL,
    "invited_by" BIGINT NOT NULL,
    "email" VARCHAR(254) NOT NULL,
    "role" SMALLINT NOT NULL,
    "status" SMALLINT NOT NULL DEFAULT 1,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "resolved_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "household_invitations_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "household_invitations_household_id_fkey" FOREIGN KEY ("household_id") REFERENCES "households"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "household_invitations_invited_by_fkey" FOREIGN KEY ("invited_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "household_invitations_role_check" CHECK ("role" IN (2, 3, 4)),
    CONSTRAINT "household_invitations_email_check" CHECK ("email" = lower(btrim("email")) AND length("email") > 0),
    CONSTRAINT "household_invitations_status_check" CHECK ("status" IN (1, 2, 3, 4, 5)),
    CONSTRAINT "household_invitations_expiry_check" CHECK ("expires_at" > "created_at"),
    CONSTRAINT "household_invitations_resolution_check" CHECK (("status" = 1 AND "resolved_at" IS NULL) OR ("status" <> 1 AND "resolved_at" IS NOT NULL))
);

CREATE INDEX "household_invitations_email_status_expires_at_idx" ON "household_invitations"("email", "status", "expires_at");
CREATE INDEX "household_invitations_household_id_status_expires_at_idx" ON "household_invitations"("household_id", "status", "expires_at");
CREATE INDEX "household_invitations_invited_by_idx" ON "household_invitations"("invited_by");
CREATE UNIQUE INDEX "household_invitations_one_pending_key" ON "household_invitations"("household_id", "email") WHERE "status" = 1;

-- Preserve historical attribution on edits after removing a former member.
CREATE OR REPLACE FUNCTION "validate_transaction_integrity"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
    category_kind SMALLINT;
    needs_membership BOOLEAN;
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM "accounts"
        WHERE "id" = NEW."account_id"
          AND "household_id" = NEW."household_id"
    ) THEN
        RAISE EXCEPTION USING
            ERRCODE = '23514',
            CONSTRAINT = 'transactions_account_household_check',
            MESSAGE = 'La cuenta no pertenece al espacio financiero de la transacción.';
    END IF;

    -- A former member remains the historical creator. Only inserts or
    -- changes of creator/space require a current membership.
    needs_membership := TG_OP = 'INSERT';
    IF TG_OP = 'UPDATE' THEN
        needs_membership := NEW."created_by" IS DISTINCT FROM OLD."created_by"
            OR NEW."household_id" IS DISTINCT FROM OLD."household_id";
    END IF;

    IF needs_membership THEN
        -- Follow the same household-before-membership lock order as member removal.
        PERFORM 1 FROM "households" WHERE "id" = NEW."household_id" FOR KEY SHARE;
        PERFORM 1 FROM "household_members"
        WHERE "household_id" = NEW."household_id"
          AND "user_id" = NEW."created_by"
        FOR KEY SHARE;

        IF NOT FOUND THEN
            RAISE EXCEPTION USING
                ERRCODE = '23514',
                CONSTRAINT = 'transactions_creator_membership_check',
                MESSAGE = 'El usuario creador no pertenece al espacio financiero.';
        END IF;
    END IF;

    IF NEW."category_id" IS NOT NULL THEN
        SELECT "category_type"
        INTO category_kind
        FROM "categories"
        WHERE "id" = NEW."category_id"
          AND "household_id" = NEW."household_id";

        IF NOT FOUND THEN
            RAISE EXCEPTION USING
                ERRCODE = '23514',
                CONSTRAINT = 'transactions_category_household_check',
                MESSAGE = 'La categoría no pertenece al espacio financiero de la transacción.';
        END IF;

        IF NEW."transaction_type" IN (1, 2)
           AND category_kind <> NEW."transaction_type" THEN
            RAISE EXCEPTION USING
                ERRCODE = '23514',
                CONSTRAINT = 'transactions_category_type_check',
                MESSAGE = 'El tipo de categoría no coincide con el tipo de transacción.';
        END IF;
    END IF;

    RETURN NEW;
END;
$$;

