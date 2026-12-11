
ALTER TABLE users ADD COLUMN city TEXT;
ALTER TABLE users ADD COLUMN country TEXT;

ALTER TABLE jobs ADD COLUMN job_city TEXT;
ALTER TABLE jobs ADD COLUMN job_country TEXT;
ALTER TABLE jobs ADD COLUMN is_remote INTEGER NOT NULL DEFAULT 0;
ALTER TABLE jobs ADD COLUMN application_deadline TEXT;
ALTER TABLE jobs ADD COLUMN expires_at TEXT;

CREATE INDEX IF NOT EXISTS idx_users_location
ON users(country, city);

CREATE INDEX IF NOT EXISTS idx_jobs_location
ON jobs(job_country, job_city, status);

CREATE INDEX IF NOT EXISTS idx_jobs_expiry
ON jobs(expires_at, status);
