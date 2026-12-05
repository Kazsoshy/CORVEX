-- Optional evidence photo on collector unavailability requests (BM review).
-- Additive only. Unique 103_ prefix.

ALTER TABLE collector_unavailability
  ADD COLUMN IF NOT EXISTS evidence_photo TEXT;

COMMENT ON COLUMN collector_unavailability.evidence_photo IS
  'Optional supporting image (data URL) for leave/medical/training requests.';
