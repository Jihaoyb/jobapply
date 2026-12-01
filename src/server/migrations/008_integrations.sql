CREATE TABLE integration_settings (
  applicant_id uuid PRIMARY KEY REFERENCES applicants(id),
  contact_provider text NOT NULL DEFAULT 'manual' CHECK(contact_provider IN ('manual','apollo','hunter')),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE account_connections (
  applicant_id uuid NOT NULL REFERENCES applicants(id),
  provider text NOT NULL CHECK(provider IN ('gmail','apollo','hunter')),
  account_label text NOT NULL, secret text NOT NULL, verified_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(applicant_id,provider)
);
CREATE TABLE google_identities (
  subject text PRIMARY KEY, applicant_id uuid NOT NULL UNIQUE REFERENCES applicants(id),
  email text NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE oauth_attempts (
  state_hash text PRIMARY KEY, browser_hash text NOT NULL,
  purpose text NOT NULL CHECK(purpose IN ('gmail','login','link')),
  applicant_id uuid REFERENCES applicants(id), session_hash text,
  verifier text NOT NULL, nonce text NOT NULL, expires_at timestamptz NOT NULL
);
CREATE TABLE manual_contacts (
  id uuid PRIMARY KEY, applicant_id uuid NOT NULL REFERENCES applicants(id),
  domain text NOT NULL, name text NOT NULL, title text NOT NULL,
  email text, linkedin_url text, created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE outreach_shortlists ADD COLUMN provider text NOT NULL DEFAULT 'apollo';
ALTER TABLE outreach_candidates ADD COLUMN provider text NOT NULL DEFAULT 'apollo';
ALTER TABLE outreach_candidates ADD COLUMN provider_data jsonb NOT NULL DEFAULT '{}';
