-- Additive migration. No production execution by the agent. No startup DDL.
CREATE TABLE IF NOT EXISTS user_workbooks (
  id varchar PRIMARY KEY, user_id varchar NOT NULL, name text NOT NULL, scope text NOT NULL,
  revision integer NOT NULL, hidden boolean NOT NULL DEFAULT false, purged boolean NOT NULL DEFAULT false,
  warnings jsonb NOT NULL DEFAULT '[]', created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS user_workbooks_owner ON user_workbooks(user_id,updated_at,id);
CREATE TABLE IF NOT EXISTS user_workbook_sheets (
  workbook_id varchar NOT NULL, user_id varchar NOT NULL, id varchar NOT NULL, position integer NOT NULL,
  name text NOT NULL, imported boolean NOT NULL DEFAULT false
);
CREATE UNIQUE INDEX IF NOT EXISTS user_workbook_sheets_key ON user_workbook_sheets(workbook_id,id);
CREATE TABLE IF NOT EXISTS user_workbook_columns (
  workbook_id varchar NOT NULL, user_id varchar NOT NULL, sheet_id varchar NOT NULL, id varchar NOT NULL,
  position integer NOT NULL, definition jsonb NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS user_workbook_columns_key ON user_workbook_columns(workbook_id,sheet_id,id);
CREATE TABLE IF NOT EXISTS user_workbook_rows (
  workbook_id varchar NOT NULL, user_id varchar NOT NULL, sheet_id varchar NOT NULL, id varchar NOT NULL,
  position integer NOT NULL, data jsonb NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS user_workbook_rows_key ON user_workbook_rows(workbook_id,sheet_id,id);
CREATE TABLE IF NOT EXISTS user_workbook_rules (
  workbook_id varchar PRIMARY KEY, user_id varchar NOT NULL, definition jsonb NOT NULL
);
CREATE TABLE IF NOT EXISTS user_workbook_changes (
  id varchar PRIMARY KEY, workbook_id varchar NOT NULL, user_id varchar NOT NULL, request_id varchar NOT NULL,
  input_hash text NOT NULL, revision integer NOT NULL, source jsonb NOT NULL, before jsonb, after jsonb,
  undone_by varchar, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS user_workbook_changes_request ON user_workbook_changes(user_id,request_id);
CREATE INDEX IF NOT EXISTS user_workbook_changes_history ON user_workbook_changes(user_id,workbook_id,revision);
CREATE TABLE IF NOT EXISTS user_workbook_jobs (
  id varchar PRIMARY KEY, user_id varchar NOT NULL, request_id varchar NOT NULL, input_hash text NOT NULL,
  kind text NOT NULL, status text NOT NULL, input jsonb NOT NULL, result jsonb, error_code text,
  lease_until timestamptz, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS user_workbook_jobs_request ON user_workbook_jobs(user_id,request_id);
CREATE INDEX IF NOT EXISTS user_workbook_jobs_queue ON user_workbook_jobs(status,created_at);
CREATE TABLE IF NOT EXISTS workbook_templates (
  id varchar PRIMARY KEY, profession_id varchar, name text NOT NULL, definition jsonb NOT NULL, version integer NOT NULL
);
