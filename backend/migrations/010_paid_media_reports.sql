-- Reports can point at a specific private-chat message (e.g. a paid image), so a
-- moderator sees exactly what was reported instead of free text with no evidence.
ALTER TABLE moderation_reports ADD COLUMN IF NOT EXISTS chat_id TEXT;
ALTER TABLE moderation_reports ADD COLUMN IF NOT EXISTS message_id TEXT;
