-- 101_spot_cash_missed_pickup.sql
-- Missed Spot Cash pickup flags (ops fault). Never auto-cancels awaiting_pickup.
-- delay_fault: ops (staff) vs customer. goods_released_at gates handover until collected.

ALTER TABLE sales_invoices
  ADD COLUMN IF NOT EXISTS spot_cash_missed_kind VARCHAR(40);

ALTER TABLE sales_invoices
  ADD COLUMN IF NOT EXISTS spot_cash_missed_at TIMESTAMPTZ;

ALTER TABLE sales_invoices
  ADD COLUMN IF NOT EXISTS delay_fault VARCHAR(20);

ALTER TABLE sales_invoices
  ADD COLUMN IF NOT EXISTS goods_released_at TIMESTAMPTZ;

ALTER TABLE sales_invoices
  ADD COLUMN IF NOT EXISTS spot_cash_bm_due_date DATE;

ALTER TABLE sales_invoices
  ADD COLUMN IF NOT EXISTS spot_cash_escalated_at TIMESTAMPTZ;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'sales_invoices_spot_cash_missed_kind_check'
  ) THEN
    ALTER TABLE sales_invoices
      ADD CONSTRAINT sales_invoices_spot_cash_missed_kind_check
      CHECK (
        spot_cash_missed_kind IS NULL
        OR spot_cash_missed_kind IN ('unassigned', 'assigned_not_closed')
      );
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'sales_invoices_delay_fault_check'
  ) THEN
    ALTER TABLE sales_invoices
      ADD CONSTRAINT sales_invoices_delay_fault_check
      CHECK (
        delay_fault IS NULL
        OR delay_fault IN ('ops', 'customer')
      );
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_sales_invoices_spot_cash_missed
  ON sales_invoices (branch_id, spot_cash_missed_kind)
  WHERE spot_cash_missed_kind IS NOT NULL
    AND spot_cash_settlement = 'awaiting_pickup';

CREATE TABLE IF NOT EXISTS spot_cash_pickup_notes (
  note_id           SERIAL PRIMARY KEY,
  sales_invoices_id INTEGER NOT NULL REFERENCES sales_invoices(sales_invoices_id) ON DELETE CASCADE,
  action            VARCHAR(40) NOT NULL,
  late_reason       VARCHAR(40),
  note              TEXT NOT NULL,
  meta_json         JSONB,
  created_by        INTEGER REFERENCES users(id),
  created_at        TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT spot_cash_pickup_notes_action_check CHECK (
    action IN (
      'flag_missed',
      'reassign',
      'schedule_next_day',
      'void',
      'collect_late',
      'override',
      'escalate_om',
      'release_goods'
    )
  ),
  CONSTRAINT spot_cash_pickup_notes_late_reason_check CHECK (
    late_reason IS NULL
    OR late_reason IN (
      'not_assigned',
      'collector_unavailable',
      'route_overload',
      'other'
    )
  )
);

CREATE INDEX IF NOT EXISTS idx_spot_cash_pickup_notes_invoice
  ON spot_cash_pickup_notes (sales_invoices_id, created_at DESC);

INSERT INTO system_settings (setting_key, setting_value, updated_at)
VALUES (
  'spot_cash_missed_pickup',
  '{"bm_response_days":2}',
  CURRENT_TIMESTAMP
)
ON CONFLICT (setting_key) DO NOTHING;
