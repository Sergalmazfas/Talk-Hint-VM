-- DEV ONLY, manually applied with owner approval. Never startup/build DDL.
CREATE TABLE IF NOT EXISTS meeting_sessions (
  id uuid PRIMARY KEY, owner_id text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
  ended_at timestamptz, status text NOT NULL CHECK(status IN ('active','ended','blocked')),
  mode text NOT NULL CHECK(mode IN ('meeting','rehearsal')),
  config jsonb NOT NULL, consent jsonb NOT NULL,
  budget_limit_micro_usd bigint NOT NULL CHECK(budget_limit_micro_usd > 0),
  reserved_micro_usd bigint NOT NULL DEFAULT 0 CHECK(reserved_micro_usd >= 0),
  settled_micro_usd bigint NOT NULL DEFAULT 0 CHECK(settled_micro_usd >= 0),
  max_duration_seconds integer NOT NULL CHECK(max_duration_seconds BETWEEN 1 AND 3600)
);
CREATE TABLE IF NOT EXISTS meeting_events (
  id uuid PRIMARY KEY, meeting_id uuid NOT NULL REFERENCES meeting_sessions(id),
  sequence bigint NOT NULL, turn_id text, source_item_id text, response_id text,
  speaker text NOT NULL, kind text NOT NULL, source_lang text, source_text text, target_text text,
  delivery_status text NOT NULL, client_timing jsonb, server_timing jsonb,
  latency_ms numeric, created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(meeting_id,sequence)
);
CREATE TABLE IF NOT EXISTS meeting_budget_entries (
  id uuid PRIMARY KEY, meeting_id uuid NOT NULL REFERENCES meeting_sessions(id),
  operation_key text NOT NULL UNIQUE, provider text NOT NULL, model text NOT NULL,
  state text NOT NULL CHECK(state IN ('reserved','bounded','unknown')),
  reserved_micro_usd bigint NOT NULL CHECK(reserved_micro_usd >= 0),
  actual_micro_usd bigint, usage jsonb, created_at timestamptz NOT NULL DEFAULT now(),
  settled_at timestamptz
);
