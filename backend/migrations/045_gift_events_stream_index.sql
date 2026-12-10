-- 045: the gift_events index a per-stream total and a per-stream feed need.
--
-- Every gift has been filed against the room it was sent in since the wallet route began resolving
-- the live stream (`gift_events.stream_id`), but nothing read that column back. The per-stream feed
-- and the per-stream coin total both filter on it, and without an index each one walks the whole
-- table inside the request. Keyed the way both reads use it: stream_id to filter, created_at to
-- order. Partial, because a gift sent outside a room has no stream and is never looked up this way.
CREATE INDEX IF NOT EXISTS idx_gift_events_stream ON gift_events (stream_id, created_at DESC)
    WHERE stream_id IS NOT NULL;
