-- 040: the report threshold, the device record it needs, the ban it applies, and the appeal that is
-- the only way back.
--
-- Ten distinct reporters inside seven days is the threshold. A pile-on needs several accounts acting
-- over minutes to hours, and it repeats: a group that did not land the first wave comes back the next
-- day, so a 24-hour window misses a campaign spread across days. Thirty days was rejected because
-- disputes moderation already saw and left alone would keep accumulating toward a ban nobody
-- re-examined. A dismissed report does not count: a dismissed report is moderation saying the report
-- was wrong, and counting it lets a group manufacture a ban out of rejected reports.
--
-- "Bans the device" needs a durable uid-to-device record, and there was none: `users` has no device
-- column, and the only device table was the underage lock. `user_devices` is that record, written
-- wherever a signed-in request already carries a device id.
--
-- Nothing here expires. A lifted ban is a decision the administration recorded, not the passage of
-- time: `moderation_appeals` holds the appeal and its decision, and only a granted appeal clears the
-- account status and the device rows.

CREATE INDEX IF NOT EXISTS idx_moderation_reports_target_created
    ON moderation_reports (target_user_id, created_at DESC);

-- One row per device, upserted on last_seen_at: not an event log, and no column beyond the hash,
-- the account and the last time it was seen. The hash is the only form the id ever takes.
CREATE TABLE IF NOT EXISTS user_devices (
    device_hash TEXT NOT NULL,
    uid TEXT NOT NULL,
    last_seen_ms BIGINT NOT NULL,
    PRIMARY KEY (device_hash, uid)
);

CREATE INDEX IF NOT EXISTS idx_user_devices_uid ON user_devices (uid);

-- A mark on one account's use of one device, not on the device: a phone can carry several accounts
-- and the other people on it did nothing. The ban is the pair, which is why it is the primary key.
CREATE TABLE IF NOT EXISTS moderation_device_bans (
    device_hash TEXT NOT NULL,
    uid TEXT NOT NULL,
    reason TEXT NOT NULL,
    report_id TEXT,
    banned_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    lifted_at TIMESTAMPTZ,
    lifted_by TEXT,
    PRIMARY KEY (device_hash, uid)
);

CREATE TABLE IF NOT EXISTS moderation_appeals (
    id TEXT PRIMARY KEY,
    uid TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'REPORT_THRESHOLD_BAN',
    statement TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'PENDING',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    decided_at TIMESTAMPTZ,
    decided_by TEXT,
    decision_note TEXT
);

CREATE INDEX IF NOT EXISTS idx_moderation_appeals_status ON moderation_appeals (status, created_at);

-- One open appeal per account: a second filing replaces nothing and adds nothing for the reviewer.
CREATE UNIQUE INDEX IF NOT EXISTS ux_moderation_appeals_open_per_uid
    ON moderation_appeals (uid) WHERE status = 'PENDING';
