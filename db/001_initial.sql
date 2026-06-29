CREATE TABLE IF NOT EXISTS tokens (
  id uuid PRIMARY KEY,
  mint text NOT NULL UNIQUE,
  symbol text NOT NULL,
  source text NOT NULL,
  status text NOT NULL,
  fdv_usd double precision,
  liquidity_usd double precision,
  price_usd double precision,
  age_seconds double precision,
  volume_24h_usd double precision,
  buy_volume_24h_usd double precision,
  sell_volume_24h_usd double precision,
  txns_24h integer,
  buys_24h integer,
  sells_24h integer,
  price_change_24h double precision,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  removed_at timestamptz,
  remove_reason text
);
CREATE TABLE IF NOT EXISTS pools (
  pool_address text PRIMARY KEY,
  mint text NOT NULL,
  base_vault_address text,
  quote_vault_address text,
  base_reserve_atomic numeric(40,0) NOT NULL,
  quote_reserve_lamports numeric(40,0) NOT NULL,
  base_decimals integer NOT NULL,
  fee_bps integer,
  last_updated_slot bigint NOT NULL,
  last_updated_at timestamptz NOT NULL,
  certain boolean NOT NULL,
  source text NOT NULL
);
ALTER TABLE pools ADD COLUMN IF NOT EXISTS base_vault_address text;
ALTER TABLE pools ADD COLUMN IF NOT EXISTS quote_vault_address text;
CREATE TABLE IF NOT EXISTS signals (
  id uuid PRIMARY KEY,
  trace_id uuid NOT NULL,
  mint text NOT NULL,
  pool_address text NOT NULL,
  dump_signature text NOT NULL,
  dump_slot bigint NOT NULL,
  route_type text NOT NULL,
  sell_size_sol double precision NOT NULL,
  estimated_impact_pct double precision NOT NULL,
  estimated_rank integer,
  expected_slot_delta integer,
  decision text NOT NULL,
  skip_reason text,
  total_latency_ms double precision NOT NULL,
  created_at timestamptz NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS signals_dump_signature_idx ON signals(dump_signature);
CREATE INDEX IF NOT EXISTS signals_created_at_idx ON signals(created_at DESC);
CREATE TABLE IF NOT EXISTS trades (
  id uuid PRIMARY KEY,
  trace_id uuid NOT NULL,
  mint text NOT NULL,
  side text NOT NULL,
  signature text NOT NULL,
  slot bigint NOT NULL,
  amount_sol double precision NOT NULL,
  amount_token double precision NOT NULL,
  price_sol double precision NOT NULL,
  status text NOT NULL,
  execution_channel text,
  compute_unit_limit integer,
  priority_fee_micro_lamports bigint,
  priority_fee_lamports bigint,
  jito_tip_lamports bigint,
  tpu_priority_score double precision,
  jito_auction_score double precision,
  exit_reason text,
  created_at timestamptz NOT NULL
);
ALTER TABLE trades ADD COLUMN IF NOT EXISTS execution_channel text;
ALTER TABLE trades ADD COLUMN IF NOT EXISTS compute_unit_limit integer;
ALTER TABLE trades ADD COLUMN IF NOT EXISTS priority_fee_micro_lamports bigint;
ALTER TABLE trades ADD COLUMN IF NOT EXISTS priority_fee_lamports bigint;
ALTER TABLE trades ADD COLUMN IF NOT EXISTS jito_tip_lamports bigint;
ALTER TABLE trades ADD COLUMN IF NOT EXISTS tpu_priority_score double precision;
ALTER TABLE trades ADD COLUMN IF NOT EXISTS jito_auction_score double precision;
CREATE UNIQUE INDEX IF NOT EXISTS trades_signature_idx ON trades(signature);
CREATE TABLE IF NOT EXISTS positions (
  id uuid PRIMARY KEY,
  trace_id uuid NOT NULL,
  mint text NOT NULL,
  pool_address text NOT NULL,
  entry_slot bigint NOT NULL,
  trigger_slot bigint,
  entry_slot_delta integer,
  execution_mode text NOT NULL DEFAULT 'PAPER',
  exit_slot bigint,
  entry_sol double precision NOT NULL,
  token_amount_atomic numeric(40,0) NOT NULL,
  entry_price_sol double precision NOT NULL,
  current_exit_sol double precision NOT NULL,
  exit_sol double precision,
  pnl_sol double precision NOT NULL,
  pnl_pct double precision NOT NULL,
  status text NOT NULL,
  exit_reason text,
  created_at timestamptz NOT NULL,
  closed_at timestamptz
);
ALTER TABLE positions ADD COLUMN IF NOT EXISTS trigger_slot bigint;
ALTER TABLE positions ADD COLUMN IF NOT EXISTS entry_slot_delta integer;
ALTER TABLE positions ADD COLUMN IF NOT EXISTS execution_mode text NOT NULL DEFAULT 'PAPER';
UPDATE positions SET trigger_slot=entry_slot WHERE trigger_slot IS NULL;
UPDATE positions SET entry_slot_delta=GREATEST(0,entry_slot-trigger_slot) WHERE entry_slot_delta IS NULL;
DROP INDEX IF EXISTS one_open_position_per_mint;
CREATE UNIQUE INDEX IF NOT EXISTS one_open_live_position_per_mint ON positions(mint) WHERE status = 'OPEN' AND execution_mode = 'LIVE';
CREATE TABLE IF NOT EXISTS health_events (
  id bigserial PRIMARY KEY,
  module text NOT NULL,
  status text NOT NULL,
  message text NOT NULL,
  latency_ms double precision,
  created_at timestamptz NOT NULL
);
CREATE TABLE IF NOT EXISTS config_history (
  id uuid PRIMARY KEY,
  key text NOT NULL,
  old_value double precision NOT NULL,
  new_value double precision NOT NULL,
  changed_by text NOT NULL,
  created_at timestamptz NOT NULL
);
