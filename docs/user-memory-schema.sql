-- Development schema preparation / owner Publish review ONLY.
-- Not a startup script and not a production migration runner.
CREATE TABLE IF NOT EXISTS user_memory_states (
  user_id varchar NOT NULL,
  kind text NOT NULL,
  record_id varchar NOT NULL,
  state jsonb NOT NULL,
  updated_at timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT user_memory_states_user_id_kind_record_id_pk PRIMARY KEY(user_id,kind,record_id)
);
CREATE TABLE IF NOT EXISTS user_memory_proposals (
  id varchar PRIMARY KEY,
  user_id varchar NOT NULL,
  conversation_id varchar NOT NULL,
  message_id varchar NOT NULL,
  memory_hash text NOT NULL,
  patches jsonb NOT NULL,
  status text NOT NULL DEFAULT 'proposed',
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  expires_at timestamp with time zone NOT NULL
);
CREATE INDEX IF NOT EXISTS user_memory_proposals_owner ON user_memory_proposals(user_id,conversation_id,message_id);
CREATE TABLE IF NOT EXISTS user_memory_versions (
  id varchar PRIMARY KEY,
  user_id varchar NOT NULL,
  kind text NOT NULL,
  record_id varchar NOT NULL,
  proposal_id varchar,
  "before" jsonb,
  "after" jsonb,
  created_at timestamp with time zone NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS user_memory_versions_record ON user_memory_versions(user_id,kind,record_id,created_at);
CREATE TABLE IF NOT EXISTS profession_templates (
  id varchar PRIMARY KEY,
  version text NOT NULL,
  definition jsonb NOT NULL
);
