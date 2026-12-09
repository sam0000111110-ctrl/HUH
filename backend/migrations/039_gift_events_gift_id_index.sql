-- 039: the gift_events index a retired gift id needs.
--
-- The catalog replace is destructive: an admin's save deletes every gift id missing from the new
-- list, and the audit row now names the ids it dropped and how many past gifts point at each of
-- them. That count, and the later "what still points at this retired id" lookup it exists for, both
-- filter gift_events by gift_id, which had no index - the count walked the whole table inside the
-- admin's request.
--
-- One index serves both: it makes the count an index scan over the dropped ids' own rows, and it
-- makes the repair lookup a single index scan instead of a table scan.
--
-- It does not serve an ordered per-id listing. A later `WHERE gift_id = $1 ORDER BY created_at DESC`
-- would filter on this index and then sort; that query wants (gift_id, created_at DESC), and this
-- index should not be read as covering it.

CREATE INDEX IF NOT EXISTS idx_gift_events_gift_id ON gift_events (gift_id);
