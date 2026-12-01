ALTER TABLE applicants ALTER COLUMN password_hash DROP NOT NULL;
ALTER TABLE applicants ADD COLUMN email_verified_at timestamptz;
-- Preserve access for accounts provisioned before self-service registration existed.
UPDATE applicants SET email_verified_at=created_at;
ALTER TABLE applicants ALTER COLUMN email_verified_at SET DEFAULT now();

CREATE TABLE account_tokens (
  token_hash text PRIMARY KEY,
  purpose text NOT NULL CHECK(purpose IN ('signup','reset')),
  email text NOT NULL, applicant_id uuid REFERENCES applicants(id),
  created_at timestamptz NOT NULL DEFAULT now(), expires_at timestamptz NOT NULL
);
CREATE INDEX account_tokens_email ON account_tokens(email,purpose,created_at);

CREATE TABLE account_email_outbox (
  id uuid PRIMARY KEY, token_hash text NOT NULL REFERENCES account_tokens(token_hash) ON DELETE CASCADE,
  payload text NOT NULL,
  state text NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','sending','sent')),
  attempts integer NOT NULL DEFAULT 0,
  available_at timestamptz NOT NULL DEFAULT now(), locked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
