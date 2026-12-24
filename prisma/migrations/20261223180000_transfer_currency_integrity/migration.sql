-- Extend the existing deferred pair constraint without rewriting historical data.
CREATE OR REPLACE FUNCTION "assert_transfer_group_integrity"(target_group UUID)
RETURNS VOID
LANGUAGE plpgsql
AS $$
DECLARE
    active_count INTEGER;
    transfer_out_count INTEGER;
    transfer_in_count INTEGER;
    household_count INTEGER;
    account_count INTEGER;
    amount_count INTEGER;
    date_count INTEGER;
    status_count INTEGER;
    base_currency_count INTEGER;
BEGIN
    SELECT
        COUNT(*) FILTER (WHERE t."deleted_at" IS NULL),
        COUNT(*) FILTER (
            WHERE t."deleted_at" IS NULL
              AND t."transaction_type" = 3
        ),
        COUNT(*) FILTER (
            WHERE t."deleted_at" IS NULL
              AND t."transaction_type" = 4
        ),
        COUNT(DISTINCT t."household_id") FILTER (WHERE t."deleted_at" IS NULL),
        COUNT(DISTINCT t."account_id") FILTER (WHERE t."deleted_at" IS NULL),
        COUNT(DISTINCT t."amount") FILTER (WHERE t."deleted_at" IS NULL),
        COUNT(DISTINCT t."transaction_date") FILTER (WHERE t."deleted_at" IS NULL),
        COUNT(DISTINCT t."status") FILTER (WHERE t."deleted_at" IS NULL),
        COUNT(*) FILTER (WHERE t."deleted_at" IS NULL AND a."currency" = h."currency")
    INTO
        active_count,
        transfer_out_count,
        transfer_in_count,
        household_count,
        account_count,
        amount_count,
        date_count,
        status_count,
        base_currency_count
    FROM "transactions" t
    JOIN "accounts" a ON a."id" = t."account_id"
    JOIN "households" h ON h."id" = t."household_id"
    WHERE t."transfer_group_id" = target_group;

    IF active_count = 0 THEN
        RETURN;
    END IF;

    IF active_count <> 2
       OR transfer_out_count <> 1
       OR transfer_in_count <> 1
       OR household_count <> 1
       OR account_count <> 2
       OR amount_count <> 1
       OR date_count <> 1
       OR status_count <> 1
       OR base_currency_count <> 2 THEN
        RAISE EXCEPTION USING
            ERRCODE = '23514',
            CONSTRAINT = 'transactions_transfer_group_integrity_check',
            MESSAGE = 'Una transferencia debe tener dos movimientos equivalentes, opuestos y en la moneda del espacio.';
    END IF;
END;
$$;

