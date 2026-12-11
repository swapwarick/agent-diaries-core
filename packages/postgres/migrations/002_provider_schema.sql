-- Agent Diaries PostgreSQL provider schema.
-- The v2 tables avoid colliding with the earlier placeholder schema.

CREATE TABLE IF NOT EXISTS agent_diaries_v2_workflows (
  id TEXT PRIMARY KEY,
  payload JSONB NOT NULL
);
CREATE INDEX IF NOT EXISTS agent_diaries_v2_workflows_signature_idx
  ON agent_diaries_v2_workflows ((payload->>'signature'));

CREATE TABLE IF NOT EXISTS agent_diaries_v2_traces (
  id TEXT PRIMARY KEY,
  workflow_id TEXT,
  payload JSONB NOT NULL
);
CREATE INDEX IF NOT EXISTS agent_diaries_v2_traces_workflow_idx
  ON agent_diaries_v2_traces (workflow_id);

CREATE TABLE IF NOT EXISTS agent_diaries_v2_timeline (
  id TEXT PRIMARY KEY,
  workflow_id TEXT,
  timestamp BIGINT NOT NULL,
  payload JSONB NOT NULL
);
CREATE INDEX IF NOT EXISTS agent_diaries_v2_timeline_workflow_time_idx
  ON agent_diaries_v2_timeline (workflow_id, timestamp);

CREATE TABLE IF NOT EXISTS agent_diaries_v2_metrics (
  id BIGSERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  timestamp BIGINT NOT NULL,
  payload JSONB NOT NULL
);
CREATE INDEX IF NOT EXISTS agent_diaries_v2_metrics_name_time_idx
  ON agent_diaries_v2_metrics (name, timestamp);

CREATE TABLE IF NOT EXISTS agent_diaries_v2_checkpoints (
  workflow_id TEXT NOT NULL,
  step_id TEXT NOT NULL,
  payload JSONB NOT NULL,
  PRIMARY KEY (workflow_id, step_id)
);

CREATE TABLE IF NOT EXISTS agent_diaries_v2_locks (
  key TEXT PRIMARY KEY,
  token TEXT NOT NULL,
  expires_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS agent_diaries_v2_locks_expires_idx
  ON agent_diaries_v2_locks (expires_at);
