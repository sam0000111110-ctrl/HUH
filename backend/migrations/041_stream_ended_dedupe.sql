-- 041: one stream end is one audit row, even when two writers race.
--
-- recordStreamEndedAudit read then inserted. Two processes ending the same stream in the same moment
-- could both read nothing and both insert, so the trail could carry two lines for one end - and the
-- route path and an engine path do race on purpose, which is exactly why the dedupe key exists.
-- The insert is now ON CONFLICT DO NOTHING; this index is what makes a conflict mean the same key.
--
-- The index cannot be created over rows that already collide, so the duplicates go first: for each
-- STREAM_ENDED dedupe key the earliest row is kept and the later ones are dropped. On a database
-- that never raced this deletes nothing. The worst case is bounded by the duplicates themselves -
-- it removes every row beyond the first for a key, and a key is one stream, so the most a healthy
-- database can lose is a repeated line for a stream that ended once.

DELETE FROM audit_logs a
USING audit_logs b
WHERE a.action = 'STREAM_ENDED'
  AND b.action = 'STREAM_ENDED'
  AND a.details->>'dedupeKey' = b.details->>'dedupeKey'
  AND a.id > b.id;

-- Rows written before the key existed carry no dedupeKey; NULLs do not collide in a unique index,
-- so they are left alone rather than merged into one another.
CREATE UNIQUE INDEX IF NOT EXISTS audit_logs_stream_ended_dedupe_key
  ON audit_logs ((details->>'dedupeKey'))
  WHERE action = 'STREAM_ENDED';
