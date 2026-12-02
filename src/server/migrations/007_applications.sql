ALTER TABLE pairing_tokens ADD COLUMN worker_enabled boolean NOT NULL DEFAULT false;
CREATE TABLE application_settings (
  applicant_id uuid PRIMARY KEY REFERENCES applicants(id),
  profile jsonb NOT NULL DEFAULT '{}', resume_id uuid,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE application_documents (
  id uuid PRIMARY KEY, applicant_id uuid NOT NULL REFERENCES applicants(id),
  filename text NOT NULL, mime_type text NOT NULL, content bytea NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(), UNIQUE (id,applicant_id)
);
ALTER TABLE application_settings ADD CONSTRAINT settings_resume_owner
  FOREIGN KEY (resume_id,applicant_id) REFERENCES application_documents(id,applicant_id);
CREATE TABLE application_runs (
  job_id uuid PRIMARY KEY, applicant_id uuid NOT NULL,
  snapshot jsonb, answer_session_id uuid, form_screen_hash text,
  documents jsonb NOT NULL DEFAULT '{}',
  FOREIGN KEY (job_id,applicant_id) REFERENCES jobs(id,applicant_id)
);
CREATE TABLE application_file_tickets (
  ticket_id uuid PRIMARY KEY, applicant_id uuid NOT NULL, job_id uuid NOT NULL,
  field_id text NOT NULL, formats text NOT NULL,
  FOREIGN KEY (job_id,applicant_id) REFERENCES jobs(id,applicant_id)
);
CREATE TABLE application_leases (
  applicant_id uuid PRIMARY KEY REFERENCES applicants(id),
  worker_id uuid NOT NULL, pairing_id uuid NOT NULL REFERENCES pairing_tokens(id),
  expires_at timestamptz NOT NULL
);
CREATE TABLE application_receipts (
  id uuid PRIMARY KEY, applicant_id uuid NOT NULL, job_id uuid NOT NULL,
  url text NOT NULL, selector text NOT NULL, acknowledgement text NOT NULL,
  screenshot bytea NOT NULL, mime_type text NOT NULL, observed_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(), UNIQUE (job_id), UNIQUE(id,applicant_id),
  FOREIGN KEY (job_id,applicant_id) REFERENCES jobs(id,applicant_id)
);
