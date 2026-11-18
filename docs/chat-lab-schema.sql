-- Development only. Apply through the Dev schema workflow; never at application startup/build.
-- Publish remains an owner action. No existing table or data is altered.
CREATE TABLE IF NOT EXISTS chat_lab_cases (
 id text PRIMARY KEY, owner_id text NOT NULL, hash text NOT NULL, payload jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS chat_lab_cases_owner_hash ON chat_lab_cases(owner_id, hash);
CREATE TABLE IF NOT EXISTS chat_lab_variants (
 id text PRIMARY KEY, owner_id text NOT NULL, hash text NOT NULL, payload jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS chat_lab_variants_owner_hash ON chat_lab_variants(owner_id, hash);
CREATE TABLE IF NOT EXISTS chat_lab_runs (
 id text PRIMARY KEY, owner_id text NOT NULL, hash text NOT NULL, payload jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
 status text NOT NULL, budget_micros integer NOT NULL, held_micros integer NOT NULL DEFAULT 0, spent_micros integer NOT NULL DEFAULT 0,
 lease_until timestamptz, updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS chat_lab_runs_owner_id ON chat_lab_runs(owner_id,id);
CREATE UNIQUE INDEX IF NOT EXISTS chat_lab_runs_owner_key ON chat_lab_runs(owner_id,hash);
CREATE INDEX IF NOT EXISTS chat_lab_runs_owner_date ON chat_lab_runs(owner_id,created_at);
CREATE TABLE IF NOT EXISTS chat_lab_turns (
 id text PRIMARY KEY, owner_id text NOT NULL, hash text NOT NULL, payload jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
 run_id text NOT NULL, FOREIGN KEY(owner_id,run_id) REFERENCES chat_lab_runs(owner_id,id)
);
CREATE INDEX IF NOT EXISTS chat_lab_turns_run ON chat_lab_turns(owner_id,run_id);
CREATE TABLE IF NOT EXISTS chat_lab_evaluations (
 id text PRIMARY KEY, owner_id text NOT NULL, hash text NOT NULL, payload jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
 run_id text NOT NULL, FOREIGN KEY(owner_id,run_id) REFERENCES chat_lab_runs(owner_id,id)
);
CREATE INDEX IF NOT EXISTS chat_lab_evaluations_run ON chat_lab_evaluations(owner_id,run_id);
CREATE TABLE IF NOT EXISTS chat_lab_reviews (
 id text PRIMARY KEY, owner_id text NOT NULL, hash text NOT NULL, payload jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
 run_id text NOT NULL, FOREIGN KEY(owner_id,run_id) REFERENCES chat_lab_runs(owner_id,id)
);
CREATE INDEX IF NOT EXISTS chat_lab_reviews_run ON chat_lab_reviews(owner_id,run_id);
CREATE TABLE IF NOT EXISTS chat_lab_charges (
 id text PRIMARY KEY, owner_id text NOT NULL, hash text NOT NULL, payload jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
 run_id text NOT NULL, status text NOT NULL, amount_micros integer NOT NULL,
 FOREIGN KEY(owner_id,run_id) REFERENCES chat_lab_runs(owner_id,id)
);
CREATE INDEX IF NOT EXISTS chat_lab_charges_run ON chat_lab_charges(owner_id,run_id);
