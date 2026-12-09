CREATE TABLE password_recovery (
  user_id bigint PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  token_hash text NOT NULL,
  requested_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE password_recovery ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON password_recovery FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON password_recovery FROM anon;
  END IF;
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON password_recovery FROM authenticated;
  END IF;
END $$;
