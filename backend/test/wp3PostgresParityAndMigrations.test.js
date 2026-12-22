// These tests exercise payout flow, not the settlement hold (covered in paymentsSettlementHold.test.js).
process.env.PAYOUT_SETTLEMENT_HOLD_HOURS = '0';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  MemoryLedgerStore,
  PostgresLedgerStore,
  PLATFORM_TREASURY_UID,
  DEFAULT_BADGE_LEVELS
} from '../src/ledgerStore.js';
import { PostgresCallStore } from '../src/callStore.js';
import {
  loadMigrations,
  runMigrations,
  getMigrationStatus,
  MigrationError
} from '../src/migrator.js';
import { reconcileLedgerSnapshot } from '../src/reconcileLedger.js';
import { createCallServer } from '../src/server.js';

// This file pins exact purchase balances and gift splits, so it runs with the new
// economy levers off (first-purchase bonus, rank gift discount). Each has its own test.
// The bonus itself is covered by firstPurchaseBonus.test.js.
process.env.FIRST_PURCHASE_BONUS_PERCENT = '0';
process.env.RANK_GIFT_DISCOUNT_ENABLED = 'false';

/**
 * Stateful PostgreSQL harness enforcing:
 * - schema_migrations checksums & DDL state
 * - users.agency_name
 * - ON DELETE RESTRICT across all 5 financial tables (SQLSTATE 23503)
 * - trg_ledger_entries_immutable append-only trigger (SQLSTATE 55000 on UPDATE/DELETE)
 * - Transaction BEGIN / COMMIT / ROLLBACK rollback snapshots
 * - All LedgerStore & CallStore SQL queries
 */

// The statements the migrator sends are the migration files, and this harness models rows as plain
// objects rather than applying DDL: what a migration creates is proven by schemaDrift.test.js against
// sql/schema.sql and by the Postgres-gated tests against a real database, not by this fake. The set is
// read from the migration loader the migrator itself uses, so a new migration is accepted here the day
// it is written. Acknowledging each one with another `includes` line was the previous shape, and it
// broke this file on every migration added since (six times, each fixed with the same line).
// Normalised the same way executeQuery normalises a statement, because that is the form compared.
const migrationStatements = new Set(
  loadMigrations().map((migration) => String(migration.sql).replace(/\s+/g, ' ').trim())
);
function createStatefulPgHarness() {
  const freshState = () => ({
    schemaMigrations: new Map(),
    triggers: new Set(),
    constraints: {
      wallet_accounts: 'RESTRICT',
      ledger_holds: 'RESTRICT',
      ledger_entries: 'RESTRICT',
      iap_transactions: 'RESTRICT',
      payout_requests: 'RESTRICT'
    },
    users: new Map(),
    wallets: new Map(),
    ledger: [],
    holds: new Map(),
    iap: new Map(),
    economyConfig: null,
    dailyDeviceClaims: new Map(),
    dailyActivities: new Map(),
    giftEvents: [],
    giftCatalogRows: [],
    rankTierRows: [],
    subscriptions: new Map(),
    subscriptionGrants: new Map(),
    agencies: new Map(),
    agencyMemberships: new Map(),
    payouts: [],
    ageVerifications: new Map(),
    underageDeviceLocks: new Map(),
    moderationReports: new Map(),
    moderationSamples: new Map(),
    blocks: [],
    audits: [],
    callGovernanceConfig: null,
    callSessions: new Map(),
    callAlerts: new Map(),
    callCompletions: new Map(),
    badgeLevels: new Map(),
    broadcasterStats: new Map(),
    broadcastSessions: new Map()
  });

  let state = freshState();

  function cloneState(src) {
    return {
      schemaMigrations: new Map(src.schemaMigrations),
      triggers: new Set(src.triggers),
      constraints: { ...src.constraints },
      users: new Map(Array.from(src.users.entries(), ([k, v]) => [k, { ...v }])),
      wallets: new Map(Array.from(src.wallets.entries(), ([k, v]) => [k, { ...v }])),
      ledger: src.ledger.map((e) => ({ ...e, metadata: { ...(e.metadata || {}) } })),
      holds: new Map(Array.from(src.holds.entries(), ([k, v]) => [k, { ...v }])),
      iap: new Map(Array.from(src.iap.entries(), ([k, v]) => [k, { ...v }])),
      economyConfig: src.economyConfig ? { ...src.economyConfig } : null,
      dailyDeviceClaims: new Map(Array.from(src.dailyDeviceClaims.entries(), ([k, v]) => [k, { ...v }])),
      dailyActivities: new Map(src.dailyActivities),
      giftEvents: src.giftEvents.map((e) => ({ ...e })),
      giftCatalogRows: src.giftCatalogRows.map((r) => ({ ...r })),
      rankTierRows: src.rankTierRows.map((r) => ({ ...r })),
      agencies: new Map(Array.from(src.agencies.entries(), ([k, v]) => [k, { ...v }])),
      agencyMemberships: new Map(Array.from(src.agencyMemberships.entries(), ([k, v]) => [k, { ...v }])),
      payouts: src.payouts.map((p) => ({ ...p })),
      ageVerifications: new Map(Array.from(src.ageVerifications.entries(), ([k, v]) => [k, { ...v }])),
      underageDeviceLocks: new Map(Array.from(src.underageDeviceLocks.entries(), ([k, v]) => [k, { ...v }])),
      moderationReports: new Map(Array.from(src.moderationReports.entries(), ([k, v]) => [k, { ...v }])),
      moderationSamples: new Map(Array.from(src.moderationSamples.entries(), ([k, v]) => [k, { ...v }])),
      blocks: src.blocks.map((b) => ({ ...b })),
      audits: src.audits.map((a) => ({ ...a, details: { ...(a.details || {}) } })),
      callGovernanceConfig: src.callGovernanceConfig ? JSON.parse(JSON.stringify(src.callGovernanceConfig)) : null,
      callSessions: new Map(Array.from(src.callSessions.entries(), ([k, v]) => [k, JSON.parse(JSON.stringify(v))])),
      callAlerts: new Map(Array.from(src.callAlerts.entries(), ([k, v]) => [k, JSON.parse(JSON.stringify(v))])),
      callCompletions: new Map(Array.from(src.callCompletions.entries(), ([k, v]) => [k, JSON.parse(JSON.stringify(v))])),
      badgeLevels: new Map(Array.from(src.badgeLevels.entries(), ([k, v]) => [k, { ...v }])),
      broadcasterStats: new Map(Array.from(src.broadcasterStats.entries(), ([k, v]) => [k, { ...v }])),
      broadcastSessions: new Map(Array.from(src.broadcastSessions.entries(), ([k, v]) => [k, { ...v }])),
      subscriptions: new Map(Array.from(src.subscriptions.entries(), ([k, v]) => [k, { ...v }])),
      subscriptionGrants: new Map(Array.from(src.subscriptionGrants.entries(), ([k, v]) => [k, { ...v }]))
    };
  }

  let txSnapshot = null;

  async function executeQuery(sql, params = []) {
    const q = sql.replace(/\s+/g, ' ').trim();

    if (q === 'BEGIN') {
      txSnapshot = cloneState(state);
      return { rowCount: 0, rows: [] };
    }
    if (q === 'COMMIT') {
      txSnapshot = null;
      return { rowCount: 0, rows: [] };
    }
    if (q === 'ROLLBACK') {
      if (txSnapshot) {
        state = txSnapshot;
        txSnapshot = null;
      }
      return { rowCount: 0, rows: [] };
    }

    // DDL & Migration runner queries
    if (q.startsWith('CREATE TABLE IF NOT EXISTS schema_migrations')) {
      return { rowCount: 0, rows: [] };
    }
    if (q.includes('SELECT version, filename, checksum') && q.includes('FROM schema_migrations')) {
      const rows = Array.from(state.schemaMigrations.values()).sort((a, b) => a.version.localeCompare(b.version));
      return { rowCount: rows.length, rows };
    }
    // Migration 012: the retention purge table, its index, and the controlled append-only
    // exception on ledger_entries (DELETE allowed only inside a session that set
    // huh.retention_purge, which the purge job does in its own transaction).
    if (q.includes('CREATE TABLE IF NOT EXISTS retention_purge_deletions')) {
      // The whole file arrives as one statement: record the trigger it recreates and stop.
      if (q.includes('CREATE TRIGGER trg_ledger_entries_immutable')) {
        state.triggers.add('trg_ledger_entries_immutable');
      }
      return { rowCount: 0, rows: [] };
    }
    if (q.startsWith('CREATE INDEX IF NOT EXISTS idx_retention_purge_deletions_uid')) {
      return { rowCount: 0, rows: [] };
    }
    // Migration 013: the record windows. uid becomes nullable (a record-window batch has no single
    // owner), window_name names the window, and one index keeps the reader cheap.
    if (
      q.includes('ALTER TABLE retention_purge_deletions ALTER COLUMN uid DROP NOT NULL') ||
      q.includes('ALTER TABLE retention_purge_deletions ADD COLUMN IF NOT EXISTS window_name') ||
      q.startsWith('CREATE INDEX IF NOT EXISTS idx_retention_purge_deletions_window')
    ) {
      return { rowCount: 0, rows: [] };
    }
    if (q.startsWith('CREATE OR REPLACE FUNCTION prevent_ledger_entries_mutation')) {
      return { rowCount: 0, rows: [] };
    }
    if (q.startsWith('DROP TRIGGER IF EXISTS trg_ledger_entries_immutable')) {
      state.triggers.delete('trg_ledger_entries_immutable');
      return { rowCount: 0, rows: [] };
    }
    if (q.startsWith('CREATE TRIGGER trg_ledger_entries_immutable')) {
      state.triggers.add('trg_ledger_entries_immutable');
      return { rowCount: 0, rows: [] };
    }
    if (q.startsWith('INSERT INTO schema_migrations')) {
      const [version, filename, checksum] = params;
      state.schemaMigrations.set(version, {
        version,
        filename,
        checksum,
        applied_at: new Date().toISOString()
      });
      return { rowCount: 1, rows: [] };
    }
    if (
      q.includes('CREATE TABLE IF NOT EXISTS users') ||
      q.includes('CREATE TABLE IF NOT EXISTS ledger_holds') ||
      q.includes('ALTER TABLE users ADD COLUMN IF NOT EXISTS agency_name') ||
      q.includes('ALTER TABLE users ADD COLUMN IF NOT EXISTS status') ||
      q.includes('ALTER TABLE users ADD COLUMN IF NOT EXISTS admin_permissions') ||
      q.includes('ADD COLUMN IF NOT EXISTS primary_cut_percent') ||
      q.includes('ALTER TABLE payout_requests ADD COLUMN IF NOT EXISTS approved_by') ||
      q.includes('CREATE TABLE IF NOT EXISTS underage_device_locks') ||
      q.includes('CREATE TABLE IF NOT EXISTS moderation_samples') ||
      q.includes('CREATE TABLE IF NOT EXISTS moderation_daily_usage_by_user') ||
      q.includes('CREATE TABLE IF NOT EXISTS app_copy_history') ||
      q.includes('ALTER TABLE moderation_reports ADD COLUMN IF NOT EXISTS chat_id') ||
      q.includes('ALTER TABLE moderation_reports ADD COLUMN IF NOT EXISTS message_id') ||
      q.includes('ALTER TABLE moderation_reports ADD COLUMN IF NOT EXISTS priority') ||
      q.includes('ALTER TABLE moderation_reports ADD COLUMN IF NOT EXISTS low_trust') ||
      q.includes('CREATE INDEX IF NOT EXISTS moderation_reports_open_low_trust_idx') ||
      q.includes('CREATE UNIQUE INDEX IF NOT EXISTS moderation_reports_open_media_quota_idx') ||      q.includes('ALTER TABLE iap_transactions ADD COLUMN IF NOT EXISTS amount_source') ||
      q.includes('ADD COLUMN IF NOT EXISTS revenue_micros') ||
      q.includes('ALTER TABLE payout_requests ADD COLUMN IF NOT EXISTS cancelled_at') ||
      q.includes('CREATE TABLE IF NOT EXISTS payout_destinations') ||
      // Migration 051. The harness ignores DDL - a real PostgreSQL is what proves the statement
      // parses - so the invite table and its indexes are listed here the way every other migration's
      // are. The invite queries themselves are exercised against PostgreSQL by
      // agencyInviteRealAccount.test.js, not by this shim.
      q.includes('CREATE TABLE IF NOT EXISTS agency_invites') ||
      q.includes('CREATE UNIQUE INDEX IF NOT EXISTS agency_invites_one_pending_per_person') ||
      q.includes('CREATE INDEX IF NOT EXISTS agency_invites_pending_by_phone') ||
      q.includes('CREATE INDEX IF NOT EXISTS agency_invites_pending_by_email') ||
      q.includes('CREATE INDEX IF NOT EXISTS agency_invites_by_inviter')
    ) {
      if (q.includes('CREATE TRIGGER trg_ledger_entries_immutable')) {
        state.triggers.add('trg_ledger_entries_immutable');
      }
      if (q.includes('ON DELETE RESTRICT')) {
        state.constraints = {
          wallet_accounts: 'RESTRICT',
          ledger_holds: 'RESTRICT',
          ledger_entries: 'RESTRICT',
          iap_transactions: 'RESTRICT',
          payout_requests: 'RESTRICT'
        };
      }
      return { rowCount: 0, rows: [] };
    }
    if (
      q.includes('ALTER TABLE users ADD COLUMN IF NOT EXISTS phone_number') ||
      q.includes('ALTER TABLE users ADD COLUMN IF NOT EXISTS phone_verified') ||
      q.includes('ALTER TABLE users ADD COLUMN IF NOT EXISTS email_verified') ||
      q.includes('CREATE TABLE IF NOT EXISTS badge_levels') ||
      q.includes('CREATE TABLE IF NOT EXISTS broadcaster_stats') ||
      q.includes('CREATE TABLE IF NOT EXISTS broadcast_sessions')
    ) {
      if (q.includes('INSERT INTO badge_levels')) {
        for (const l of DEFAULT_BADGE_LEVELS) {
          if (!state.badgeLevels.has(l.level)) {
            state.badgeLevels.set(l.level, {
              level: l.level,
              name_ar: l.nameAr,
              name_en: l.nameEn,
              min_broadcast_seconds: l.minBroadcastSeconds,
              min_total_views: l.minTotalViews
            });
          }
        }
      }
      return { rowCount: 0, rows: [] };
    }
    // Migration 015: updated_at index on call_sessions, nothing to seed.
    if (q.includes('CREATE INDEX IF NOT EXISTS idx_call_sessions_updated_at')) {
      return { rowCount: 0, rows: [] };
    }
    // Migrations 048 and 049 widen existing columns and add an index. This JS harness does not
    // model integer widths or indexes. Both effects are tested with PostgreSQL separately.
    if (q.includes('ALTER COLUMN free_coins_remaining TYPE BIGINT') &&
        q.includes('ALTER COLUMN free_coins_held TYPE BIGINT') ||
        q.includes('CREATE INDEX IF NOT EXISTS idx_call_sessions_ended_billing_retry')) {
      return { rowCount: 0, rows: [] };
    }
    // App copy overrides (migration 006). These tests exercise the ledger and the call
    // store, so the copy table only has to exist and answer with nothing.
    if (
      q.includes('CREATE TABLE IF NOT EXISTS app_copy_overrides') ||
      q.includes('CREATE INDEX IF NOT EXISTS app_copy_overrides_lang_idx')
    ) {
      return { rowCount: 0, rows: [] };
    }
    // Gift catalog, gift events and rank tiers (migration 008).
    // VIP subscription (migration 009): two tables and their indexes, nothing to seed.
    // Migration 014: the buyer-initiated refund queue, its two indexes, nothing to seed.
    if (
      q.includes('CREATE TABLE IF NOT EXISTS media_refund_requests') ||
      q.includes('CREATE INDEX IF NOT EXISTS idx_media_refund_requests_status') ||
      q.includes('CREATE UNIQUE INDEX IF NOT EXISTS idx_media_refund_requests_pending')
    ) {
      return { rowCount: 0, rows: [] };
    }
    if (
      q.includes('CREATE TABLE IF NOT EXISTS subscriptions') ||
      q.includes('CREATE TABLE IF NOT EXISTS subscription_grants') ||
      q.includes('CREATE INDEX IF NOT EXISTS idx_subscription_grants_uid') ||
      q.includes('CREATE INDEX IF NOT EXISTS idx_subscriptions_active_until')
    ) {
      return { rowCount: 0, rows: [] };
    }
    if (
      q.includes('CREATE TABLE IF NOT EXISTS gift_catalog') ||
      q.includes('CREATE TABLE IF NOT EXISTS gift_events') ||
      q.includes('CREATE TABLE IF NOT EXISTS rank_tiers') ||
      q.includes('CREATE INDEX IF NOT EXISTS idx_gift_catalog_active_sort') ||
      q.includes('CREATE INDEX IF NOT EXISTS idx_gift_events') ||
      q.includes('INSERT INTO gift_catalog (gift_id, name_ar, name_en, emoji, coins_cost, tier, animation_key, sound_key, sort_order)') ||
      q.includes('INSERT INTO rank_tiers (tier, name_ar, name_en, min_score)')
    ) {
      return { rowCount: 0, rows: [] };
    }
    if (q.startsWith('SELECT gift_id, name_ar')) {
      return { rowCount: state.giftCatalogRows.length, rows: state.giftCatalogRows };
    }
    if (q.startsWith('DELETE FROM gift_catalog')) {
      state.giftCatalogRows = [];
      return { rowCount: 0, rows: [] };
    }
    if (q.startsWith('INSERT INTO gift_catalog (gift_id, name_ar, name_en, emoji, coins_cost, tier, animation_key, sound_key, sort_order, is_active, updated_by)')) {
      const [gift_id, name_ar, name_en, emoji, coins_cost, tier, animation_key, sound_key, sort_order, is_active] = params;
      state.giftCatalogRows.push({ gift_id, name_ar, name_en, emoji, coins_cost, tier, animation_key, sound_key, sort_order, is_active });
      return { rowCount: 1, rows: [] };
    }
    if (q.startsWith('INSERT INTO gift_events')) {
      const [id, sender_uid, sender_name, recipient_uid, recipient_name, gift_id, gift_name, coins_cost, stream_id] = params;
      state.giftEvents.push({ id, sender_uid, sender_name, recipient_uid, recipient_name, gift_id, gift_name, coins_cost, stream_id, is_public: true, created_at: new Date(1_760_000_000_000) });
      return { rowCount: 1, rows: [] };
    }
    if (q.includes('FROM gift_events WHERE is_public ORDER BY created_at DESC')) {
      const limit = Number(params[0]) || 20;
      return { rowCount: Math.min(limit, state.giftEvents.length), rows: state.giftEvents.slice(-limit).reverse() };
    }
    if (q.includes('COUNT(*)::int AS n FROM gift_events')) {
      const uid = params[0];
      return { rowCount: 1, rows: [{ n: state.giftEvents.filter((e) => e.recipient_uid === uid && e.is_public).length }] };
    }
    if (q.includes('FROM gift_events WHERE recipient_uid = $1 AND is_public')) {
      const uid = params[0];
      const rows = state.giftEvents.filter((e) => e.recipient_uid === uid && e.is_public).slice(-10).reverse();
      return { rowCount: rows.length, rows };
    }
    if (q.startsWith('SELECT tier, name_ar, name_en, min_score FROM rank_tiers')) {
      return { rowCount: state.rankTierRows.length, rows: state.rankTierRows };
    }
    if (q.startsWith('DELETE FROM rank_tiers')) {
      state.rankTierRows = [];
      return { rowCount: 0, rows: [] };
    }
    if (q.startsWith('INSERT INTO rank_tiers (tier, name_ar, name_en, min_score, updated_by)')) {
      const [tier, name_ar, name_en, min_score] = params;
      state.rankTierRows.push({ tier, name_ar, name_en, min_score });
      return { rowCount: 1, rows: [] };
    }
    if (q.startsWith('SELECT total_accumulated_points, total_points_spent FROM wallet_accounts')) {
      const w = state.wallets.get(params[0]);
      return { rowCount: w ? 1 : 0, rows: w ? [{ total_accumulated_points: w.total_accumulated_points, total_points_spent: w.total_points_spent }] : [] };
    }
    if (q.includes('FROM daily_activity_counters WHERE uid = $1 GROUP BY activity_type')) {
      const uid = params[0];
      const totals = new Map();
      for (const [k, v] of state.dailyActivities) {
        const [u, , type] = k.split(':');
        if (u !== uid) continue;
        totals.set(type, (totals.get(type) || 0) + v);
      }
      return { rowCount: totals.size, rows: Array.from(totals, ([activity_type, total]) => ({ activity_type, total })) };
    }
    if (q.startsWith('SELECT uid, display_name, profile_visibility FROM users WHERE uid = $1')) {
      // getPublicProfile reads the privacy setting with the name, because it has to answer
      // PRIVATE_HIDDEN the way firestore.rules does; a fake that still knew the old two-column
      // shape would answer a query the store no longer runs.
      const u = state.users.get(params[0]);
      return { rowCount: u ? 1 : 0, rows: u ? [{ uid: u.uid, display_name: u.display_name, profile_visibility: u.profile_visibility || 'PUBLIC' }] : [] };
    }
    // Hot-path indexes (migration 007). Indexes change no query result, so the
    // harness only has to accept the DDL and move on.
    if (
      q.includes('CREATE INDEX IF NOT EXISTS idx_payout_requests_uid_created') ||
      q.includes('CREATE INDEX IF NOT EXISTS idx_users_host_status_updated') ||
      q.includes('CREATE INDEX IF NOT EXISTS idx_ledger_entries_uid_type_created')
    ) {
      return { rowCount: 0, rows: [] };
    }
    if (q.startsWith('SELECT copy_key, text FROM app_copy_overrides')) {
      return { rowCount: 0, rows: [] };
    }
    if (q.includes('INSERT INTO app_copy_overrides')) {
      return { rowCount: 1, rows: [] };
    }
    if (q.startsWith('DELETE FROM app_copy_overrides')) {
      return { rowCount: 0, rows: [] };
    }
    if (q.includes('INTENTIONAL_BAD_SQL_FOR_TEST')) {
      const err = new Error('syntax error at or near "INTENTIONAL_BAD_SQL_FOR_TEST"');
      err.code = '42601';
      throw err;
    }

    // Enforce append-only trigger on ledger_entries
    if (/^UPDATE\s+ledger_entries\b/i.test(q) || /^DELETE\s+FROM\s+ledger_entries\b/i.test(q)) {
      const op = /^UPDATE/i.test(q) ? 'UPDATE' : 'DELETE';
      const err = new Error(`ledger_entries is append-only: ${op} is forbidden`);
      err.code = '55000';
      throw err;
    }

    // Enforce ON DELETE RESTRICT when deleting from users
    if (/^DELETE\s+FROM\s+users\s+WHERE\s+uid\s*=\s*\$1/i.test(q)) {
      const uid = params[0];
      const hasFinancialRows =
        state.wallets.has(uid) ||
        state.ledger.some((e) => e.uid === uid) ||
        Array.from(state.holds.values()).some((h) => h.uid === uid) ||
        Array.from(state.iap.values()).some((t) => t.uid === uid) ||
        state.payouts.some((p) => p.uid === uid);
      if (hasFinancialRows) {
        const err = new Error(`update or delete on table "users" violates foreign key constraint on financial table`);
        err.code = '23503';
        throw err;
      }
      state.users.delete(uid);
      return { rowCount: 1, rows: [] };
    }

    if (q.startsWith("SELECT 1 FROM audit_logs WHERE action = 'ADMIN_ROLE_ADOPTED_FROM_CONFIGURATION'")) {
      // Nothing has adopted a role for this account yet in the fixture.
      return { rowCount: 0, rows: [] };
    }

    if (q.startsWith("UPDATE users SET admin_role = $2, is_admin = TRUE, updated_at = NOW() WHERE uid = $1 AND COALESCE(admin_role, 'NONE') = 'NONE' RETURNING *")) {
      // The one-time adoption of a configured admin role; it only fills a role that is still empty.
      const [uid, role] = params;
      const u = state.users.get(uid);
      if (!u || String(u.admin_role || 'NONE') !== 'NONE') return { rowCount: 0, rows: [] };
      u.admin_role = role;
      u.is_admin = true;
      return { rowCount: 1, rows: [{ ...u }] };
    }

    // Users
    if (q.startsWith('INSERT INTO users (uid, display_name, email, email_verified, phone_number, phone_verified, referral_code, is_admin, admin_role)')) {
      const [uid, display_name, email, email_verified, phone_number, phone_verified, referral_code, is_admin, admin_role] = params;
      if (!state.users.has(uid)) {
        state.users.set(uid, {
          uid,
          display_name,
          email,
          email_verified: Boolean(email_verified),
          photo_url: null,
          bio: '',
          country: '',
          country_code: '',
          gender: '',
          dob: null,
          age_years: 0,
          age_verified: false,
          age_verification_status: 'UNVERIFIED',
          status: 'ACTIVE',
          status_reason: null,
          underage_locked: false,
          underage_locked_reason: null,
          underage_locked_at: null,
          is_admin: Boolean(is_admin) || uid === PLATFORM_TREASURY_UID,
          admin_role: admin_role || (uid === PLATFORM_TREASURY_UID ? 'SUPER_ADMIN' : 'NONE'),
          is_agent: false,
          is_host: false,
          host_status: 'NONE',
          agent_commission_percent: 20,
          host_commission_percent: 50,
          agency_id: '',
          agency_name: '',
          phone_number: phone_number || '',
          phone_verified: Boolean(phone_verified),
          referral_code,
          profile_visibility: 'PUBLIC',
          direct_message_permission: 'EVERYONE',
          accepted_terms_at: null,
          accepted_privacy_at: null,
          deleted_at: null
        });
      } else {
        const u = state.users.get(uid);
        if (!u.display_name && display_name) u.display_name = display_name;
        // Mirrors _ensureUserTx's CASE branch for branch, the empty branch included. This line used to
        // read `if (email && email !== u.email)`, which was more careful than the SQL: the fake kept
        // the address while Postgres erased it, so this suite stayed green while the database was
        // wrong. A model that cannot fail the way the database can is worse than no model.
        if (email === '') { /* not supplied: keep the stored address and its flag */ }
        else if (email !== u.email) { u.email = email; u.email_verified = Boolean(email_verified); }
        else { u.email_verified = u.email_verified || Boolean(email_verified); }
        if (phone_number && phone_number !== u.phone_number) { u.phone_number = phone_number; u.phone_verified = Boolean(phone_verified); }
      }
      return { rowCount: 1, rows: [] };
    }
    if (q.startsWith('INSERT INTO users (uid, display_name, country, referral_code)')) {
      const [uid, display_name, country, referral_code] = params;
      if (!state.users.has(uid)) {
        state.users.set(uid, {
          uid, display_name, email: '', country, referral_code,
          age_years: 0, age_verified: false, age_verification_status: 'UNVERIFIED',
          status: 'ACTIVE', status_reason: null, underage_locked: false, underage_locked_reason: null, underage_locked_at: null,
          is_admin: false, admin_role: 'NONE', is_agent: false, is_host: false, host_status: 'NONE',
          agent_commission_percent: 20, host_commission_percent: 50, agency_id: '', agency_name: '',
          profile_visibility: 'PUBLIC', direct_message_permission: 'EVERYONE'
        });
      }
      return { rowCount: 1, rows: [] };
    }
    if (q.startsWith('SELECT * FROM users WHERE uid = $1')) {
      const u = state.users.get(params[0]);
      return { rowCount: u ? 1 : 0, rows: u ? [{ ...u }] : [] };
    }
    if (q.startsWith('SELECT 1 FROM underage_device_locks WHERE device_hash = $1')) {
      return { rowCount: state.underageDeviceLocks.has(params[0]) ? 1 : 0, rows: state.underageDeviceLocks.has(params[0]) ? [{ '?column?': 1 }] : [] };
    }
    if (q.startsWith('INSERT INTO underage_device_locks')) {
      const [device_hash, uid, dob_submitted] = params;
      if (!state.underageDeviceLocks.has(device_hash)) {
        state.underageDeviceLocks.set(device_hash, { device_hash, uid, dob_submitted, reason: 'UNDERAGE_SUBMISSION' });
      }
      return { rowCount: 1, rows: [] };
    }
    if (q.startsWith('UPDATE users SET host_status = CASE WHEN is_host = FALSE')) {
      const [cleanAgency, uid, recruiterAgencyId = null, attributedSubAgent = null] = params;
      const u = state.users.get(uid);
      if (!u.is_host && u.host_status !== 'APPROVED') u.host_status = 'PENDING';
      if (cleanAgency) u.agency_name = cleanAgency;
      // The application carries the attribution its code resolved to. COALESCE keeps the one the
      // host already had, so a second application with a different code changes nothing.
      if (recruiterAgencyId) u.agency_id = u.agency_id || recruiterAgencyId;
      u.sub_agent_uid = u.sub_agent_uid || attributedSubAgent || null;
      return { rowCount: 1, rows: [{ ...u }] };
    }
    if (q.startsWith('UPDATE users SET is_agent = COALESCE')) {
      const [isAgent, isHost, isAdmin, agentP, hostP, agencyId, uid, agencyName, adminRole] = params;
      const u = state.users.get(uid);
      if (isAgent !== null) u.is_agent = isAgent;
      if (isHost !== null) {
        u.is_host = isHost;
        u.host_status = isHost ? 'APPROVED' : 'NONE';
      }
      if (isAdmin !== null) u.is_admin = isAdmin;
      if (adminRole !== null && adminRole !== undefined) u.admin_role = adminRole;
      if (agentP !== null) u.agent_commission_percent = agentP;
      if (hostP !== null) u.host_commission_percent = hostP;
      if (agencyId) u.agency_id = agencyId;
      if (agencyName !== null && agencyName !== undefined) u.agency_name = agencyName;
      return { rowCount: 1, rows: [{ ...u }] };
    }
    if (q.startsWith('UPDATE users SET underage_locked = TRUE')) {
      const [lockedAt, dob, ageYears, uid] = params;
      const u = state.users.get(uid);
      u.underage_locked = true; u.underage_locked_reason = 'UNDERAGE_SUBMISSION'; u.underage_locked_at = lockedAt;
      u.age_verified = false; u.age_verification_status = 'REJECTED_UNDERAGE'; u.dob = dob; u.age_years = ageYears;
      return { rowCount: 1, rows: [] };
    }
    if (q.startsWith('UPDATE users SET dob = $1, age_years = $2')) {
      const [dob, ageYears, termsAt, privacyAt, verified, status, uid] = params;
      const u = state.users.get(uid);
      u.dob = dob; u.age_years = ageYears; u.accepted_terms_at = termsAt; u.accepted_privacy_at = privacyAt;
      u.age_verified = verified; u.age_verification_status = status;
      return { rowCount: 1, rows: [] };
    }
    if (q.startsWith('UPDATE users SET age_verified=$1')) {
      const [verified, status, uid] = params;
      const u = state.users.get(uid);
      u.age_verified = verified; u.age_verification_status = status;
      return { rowCount: 1, rows: [{ ...u }] };
    }
    if (q.startsWith("UPDATE users SET deleted_at=$1, display_name='حساب محذوف'")) {
      const [deletedAt, uid] = params;
      const u = state.users.get(uid);
      if (u) {
        u.deleted_at = deletedAt;
        u.display_name = 'حساب محذوف';
        u.email = '';
        u.dob = null;
        u.bio = '';
        u.photo_url = null;
      }
      return { rowCount: u ? 1 : 0, rows: [] };
    }

    // Wallets
    if (q.startsWith('INSERT INTO wallet_accounts')) {
      const [uid] = params;
      if (!state.wallets.has(uid)) {
        state.wallets.set(uid, {
          uid, points_balance: 0, debt_coins: 0, held_coins: 0,
          host_earnings_coins: 0, sub_agents_earnings_coins: 0,
          reserved_payout_coins: 0, platform_revenue_coins: 0, free_coins_remaining: 0, host_earnings_withdrawable_coins: 0, sub_agents_earnings_withdrawable_coins: 0,
          total_accumulated_points: 0, total_points_spent: 0, last_daily_claim_ms: 0
        });
      }
      return { rowCount: 1, rows: [] };
    }
    if (q.startsWith('SELECT * FROM wallet_accounts WHERE uid = $1')) {
      const w = state.wallets.get(params[0]);
      return { rowCount: w ? 1 : 0, rows: w ? [{ ...w }] : [] };
    }
    if (q === 'SELECT * FROM wallet_accounts') {
      return { rowCount: state.wallets.size, rows: Array.from(state.wallets.values(), (w) => ({ ...w })) };
    }
    if (q.includes('SET points_balance = points_balance + $1, debt_coins = debt_coins - $2')) {
      const [addPts, settleDebt, totalAcc, uid] = params;
      const w = state.wallets.get(uid);
      w.points_balance += addPts; w.debt_coins -= settleDebt; w.total_accumulated_points += totalAcc;
      return { rowCount: 1, rows: [{ ...w }] };
    }
    if (q.includes('SET points_balance = points_balance - $1, debt_coins = debt_coins + $2')) {
      const [deducted, addedDebt, uid] = params;
      const w = state.wallets.get(uid);
      w.points_balance -= deducted; w.debt_coins += addedDebt;
      return { rowCount: 1, rows: [{ ...w }] };
    }
    if (q.includes('SET points_balance = points_balance - $1, held_coins = held_coins + $1')) {
      const [amt, uid] = params;
      const w = state.wallets.get(uid);
      if (w.points_balance < amt) return { rowCount: 0, rows: [] };
      w.points_balance -= amt; w.held_coins += amt;
      return { rowCount: 1, rows: [{ ...w }] };
    }
    if (q.includes('SET held_coins = held_coins - $1, points_balance = points_balance + $2, total_points_spent = total_points_spent + $3')) {
      const [rem, rel, cap, uid] = params;
      const w = state.wallets.get(uid);
      if (w.held_coins < rem) return { rowCount: 0, rows: [] };
      w.held_coins -= rem; w.points_balance += rel; w.total_points_spent += cap;
      return { rowCount: 1, rows: [{ ...w }] };
    }
    if (q.includes('SET held_coins = GREATEST(0, held_coins - $1), points_balance = points_balance + $1')) {
      const [rem, uid] = params;
      const w = state.wallets.get(uid);
      w.held_coins = Math.max(0, w.held_coins - rem); w.points_balance += rem;
      return { rowCount: 1, rows: [{ ...w }] };
    }
    // releaseHold: row-first release, so the wallet update is the last step and it refuses a short hold.
    if (q.includes('SET held_coins = held_coins - $1, points_balance = points_balance + $1, updated_at = NOW()')) {
      const [rem, uid] = params;
      const w = state.wallets.get(uid);
      if (w.held_coins < rem) return { rowCount: 0, rows: [] };
      w.held_coins -= rem; w.points_balance += rem;
      return { rowCount: 1, rows: [{ ...w }] };
    }
    if (q.includes('SET points_balance = points_balance - $1, total_points_spent = total_points_spent + $1')) {
      const [amt, uid] = params;
      const w = state.wallets.get(uid);
      if (w.points_balance < amt) return { rowCount: 0, rows: [] };
      w.points_balance -= amt; w.total_points_spent += amt;
      return { rowCount: 1, rows: [{ ...w }] };
    }
    if (q.includes('SET points_balance = points_balance + $1, total_accumulated_points = total_accumulated_points + $1, last_daily_claim_ms = $2')) {
      const [amt, claimMs, uid] = params;
      const w = state.wallets.get(uid);
      w.points_balance += amt; w.total_accumulated_points += amt; w.last_daily_claim_ms = claimMs;
      return { rowCount: 1, rows: [{ ...w }] };
    }
    if (q.includes('SET points_balance = points_balance + $1, total_accumulated_points = total_accumulated_points + $1, updated_at = NOW()')) {
      const [amt, uid] = params;
      const w = state.wallets.get(uid);
      w.points_balance += amt; w.total_accumulated_points += amt;
      return { rowCount: 1, rows: [{ ...w }] };
    }
    if (q.includes('SET host_earnings_coins = host_earnings_coins + $1')) {
      const [amt, uid] = params;
      const w = state.wallets.get(uid);
      w.host_earnings_coins += amt;
      // The gift row carries the withdrawable part as $3; the fake credits it so the payout path sees it.
      w.host_earnings_withdrawable_coins = (w.host_earnings_withdrawable_coins || 0) + Number(params[2] || 0);
      return { rowCount: 1, rows: [{ ...w }] };
    }
    if (q.includes('SET sub_agents_earnings_coins = sub_agents_earnings_coins + $1')) {
      const [amt, uid] = params;
      const w = state.wallets.get(uid);
      w.sub_agents_earnings_coins += amt;
      w.sub_agents_earnings_withdrawable_coins = (w.sub_agents_earnings_withdrawable_coins || 0) + Number(params[2] || 0);
      return { rowCount: 1, rows: [{ ...w }] };
    }
    if (q.includes('SET platform_revenue_coins = platform_revenue_coins + $1')) {
      const [amt, uid] = params;
      const w = state.wallets.get(uid);
      w.platform_revenue_coins += amt;
      return { rowCount: 1, rows: [{ ...w }] };
    }
    if (q.includes('SET sub_agents_earnings_coins = sub_agents_earnings_coins - $1') && q.includes('reserved_payout_coins = reserved_payout_coins + $3')) {
      const [fromSub, fromHost, total, uid] = params;
      const w = state.wallets.get(uid);
      w.sub_agents_earnings_coins -= fromSub; w.host_earnings_coins -= fromHost; w.reserved_payout_coins += total;
        // The draw now takes the same amounts out of the withdrawable subsets.
        w.sub_agents_earnings_withdrawable_coins = (w.sub_agents_earnings_withdrawable_coins || 0) - fromSub;
        w.host_earnings_withdrawable_coins = (w.host_earnings_withdrawable_coins || 0) - fromHost;
      return { rowCount: 1, rows: [{ ...w }] };
    }
    if (q.includes('SET reserved_payout_coins = GREATEST(0, reserved_payout_coins - $1), sub_agents_earnings_coins = sub_agents_earnings_coins + $2') && q.includes('host_earnings_coins = host_earnings_coins + $3')) {
      const [amt, fromSub, fromHost, uid] = params;
      const w = state.wallets.get(uid);
      w.reserved_payout_coins = Math.max(0, w.reserved_payout_coins - amt); w.sub_agents_earnings_coins += fromSub; w.host_earnings_coins += fromHost;
        w.sub_agents_earnings_withdrawable_coins = (w.sub_agents_earnings_withdrawable_coins || 0) + fromSub;
        w.host_earnings_withdrawable_coins = (w.host_earnings_withdrawable_coins || 0) + fromHost;
      return { rowCount: 1, rows: [{ ...w }] };
    }
    if (q.includes('SET reserved_payout_coins = GREATEST(0, reserved_payout_coins - $1), updated_at = NOW()')) {
      const [amt, uid] = params;
      const w = state.wallets.get(uid);
      w.reserved_payout_coins = Math.max(0, w.reserved_payout_coins - amt);
      return { rowCount: 1, rows: [{ ...w }] };
    }

    // Economy Config
    if (q.startsWith('SELECT * FROM economy_config WHERE id = 1')) {
      return state.economyConfig ? { rowCount: 1, rows: [{ ...state.economyConfig }] } : { rowCount: 0, rows: [] };
    }
    if (q.startsWith('INSERT INTO economy_config')) {
      const [hostP, agentP, platP, updatedBy] = params;
      state.economyConfig = {
        id: 1, host_commission_percent: hostP, agent_commission_percent: agentP, platform_commission_percent: platP,
        min_platform_percent: 15, coins_per_usd: 250, min_payout_coins: 500, payout_hold_hours: 24,
        daily_free_reward_cap_coins: 25, updated_by: updatedBy
      };
      return { rowCount: 1, rows: [{ ...state.economyConfig }] };
    }

    // Daily device & activity
    if (q.startsWith('SELECT * FROM daily_device_claims WHERE device_hash = $1 AND day_key = $2')) {
      const r = state.dailyDeviceClaims.get(`${params[0]}:${params[1]}`);
      return { rowCount: r ? 1 : 0, rows: r ? [{ ...r }] : [] };
    }
    if (q.startsWith('SELECT free_coins_claimed FROM daily_device_claims WHERE device_hash = $1 AND day_key = $2')) {
      const r = state.dailyDeviceClaims.get(`${params[0]}:${params[1]}`);
      return { rowCount: r ? 1 : 0, rows: r ? [{ free_coins_claimed: r.free_coins_claimed }] : [] };
    }
    if (q.startsWith('INSERT INTO daily_device_claims')) {
      if (params.length === 4) {
        const [device_hash, day_key, last_daily_claim_ms, coins] = params;
        const k = `${device_hash}:${day_key}`;
        const prev = state.dailyDeviceClaims.get(k) || { device_hash, day_key, last_daily_claim_ms: 0, free_coins_claimed: 0 };
        prev.last_daily_claim_ms = last_daily_claim_ms;
        prev.free_coins_claimed += coins;
        state.dailyDeviceClaims.set(k, prev);
      } else {
        const [device_hash, day_key, coins] = params;
        const k = `${device_hash}:${day_key}`;
        const prev = state.dailyDeviceClaims.get(k) || { device_hash, day_key, last_daily_claim_ms: 0, free_coins_claimed: 0 };
        prev.free_coins_claimed += coins;
        state.dailyDeviceClaims.set(k, prev);
      }
      return { rowCount: 1, rows: [] };
    }
    if (q.startsWith('INSERT INTO daily_activity_counters')) {
      const [uid, dayKey, type, cnt] = params;
      const k = `${uid}:${dayKey}:${type}`;
      const next = (state.dailyActivities.get(k) || 0) + cnt;
      state.dailyActivities.set(k, next);
      return { rowCount: 1, rows: [{ activity_count: next }] };
    }
    if (q.startsWith('SELECT activity_count FROM daily_activity_counters')) {
      const [uid, dayKey, type] = params;
      const cnt = state.dailyActivities.get(`${uid}:${dayKey}:${type}`);
      return { rowCount: cnt !== undefined ? 1 : 0, rows: cnt !== undefined ? [{ activity_count: cnt }] : [] };
    }

    // Free reward dayKey sum
    if (q.includes('SELECT COALESCE(SUM(delta), 0)::bigint AS total_free FROM ledger_entries')) {
      const [uid, dayKey] = params;
      const total = state.ledger
        .filter((e) => e.uid === uid && (e.entry_type === 'DAILY_FREE' || e.entry_type === 'MISSION_REWARD'))
        .filter((e) => (e.metadata?.dayKey || '') === dayKey)
        .reduce((acc, e) => acc + Number(e.delta), 0);
      return { rowCount: 1, rows: [{ total_free: total }] };
    }

    // IAP
    if (q.startsWith('SELECT * FROM iap_transactions WHERE purchase_token = $1')) {
      const r = state.iap.get(params[0]);
      return { rowCount: r ? 1 : 0, rows: r ? [{ ...r }] : [] };
    }
    if (q.startsWith('INSERT INTO iap_transactions')) {
      const [purchase_token, order_id, uid, package_id, product_id, coins_credited, amount_micros, currency_code, amount_source, purchase_state, acknowledged, obfuscated_external_account_id, verification_source] = params;
      if (state.iap.has(purchase_token)) return { rowCount: 0, rows: [] };
      const row = {
        purchase_token, order_id, uid, package_id, product_id, coins_credited, amount_micros,
        currency_code, amount_source, purchase_state, acknowledged, obfuscated_external_account_id,
        is_voided: false, voided_at: null, voided_reason: null, verification_source, verified_at: new Date().toISOString()
      };
      state.iap.set(purchase_token, row);
      return { rowCount: 1, rows: [{ ...row }] };
    }
    if (q.startsWith('UPDATE iap_transactions SET acknowledged = TRUE')) {
      const r = state.iap.get(params[0]);
      if (r) r.acknowledged = true;
      return { rowCount: r ? 1 : 0, rows: [] };
    }
    if (q.startsWith('UPDATE iap_transactions SET is_voided = TRUE')) {
      const [reason, token] = params;
      const r = state.iap.get(token);
      if (r) {
        r.is_voided = true; r.voided_at = new Date().toISOString(); r.voided_reason = reason;
      }
      return { rowCount: r ? 1 : 0, rows: [] };
    }

    // Holds
    if (q.startsWith('SELECT * FROM ledger_holds WHERE idempotency_key = $1')) {
      const h = Array.from(state.holds.values()).find((x) => x.idempotency_key === params[0]);
      return { rowCount: h ? 1 : 0, rows: h ? [{ ...h }] : [] };
    }
    if (q.startsWith('SELECT * FROM ledger_holds WHERE hold_id = $1')) {
      const h = state.holds.get(params[0]);
      return { rowCount: h ? 1 : 0, rows: h ? [{ ...h }] : [] };
    }
    if (q === 'SELECT * FROM ledger_holds') {
      return { rowCount: state.holds.size, rows: Array.from(state.holds.values(), (h) => ({ ...h })) };
    }
    if (q.startsWith('INSERT INTO ledger_holds')) {
      const [hold_id, uid, purpose, reference_id, amount_coins, idempotency_key] = params;
      const h = {
        hold_id, uid, purpose, reference_id, amount_coins, captured_coins: 0, released_coins: 0,
        status: 'ACTIVE', idempotency_key, created_at: new Date().toISOString(), settled_at: null
      };
      state.holds.set(hold_id, h);
      return { rowCount: 1, rows: [{ ...h }] };
    }
    if (q.startsWith('UPDATE ledger_holds SET captured_coins = captured_coins + $1')) {
      const [cap, rel, holdId] = params;
      const h = state.holds.get(holdId);
      h.captured_coins += cap; h.released_coins += rel; h.status = 'CAPTURED'; h.settled_at = new Date().toISOString();
      return { rowCount: 1, rows: [{ ...h }] };
    }
    if (q.startsWith('UPDATE ledger_holds SET released_coins = released_coins + $1')) {
      const [rem, holdId] = params;
      const h = state.holds.get(holdId);
      h.released_coins += rem; h.status = 'RELEASED'; h.settled_at = new Date().toISOString();
      return { rowCount: 1, rows: [{ ...h }] };
    }

    // Agencies
    if (q.startsWith('INSERT INTO agencies')) {
      const [id, owner_uid, name, country, commission_percent] = params;
      if (!state.agencies.has(id)) {
        state.agencies.set(id, { id, owner_uid, name, country, commission_percent, status: 'ACTIVE' });
      } else if (!q.includes('ON CONFLICT (id) DO NOTHING')) {
        const a = state.agencies.get(id);
        a.commission_percent = commission_percent;
        if (name) a.name = name;
      }
      return { rowCount: 1, rows: [] };
    }
    if (q.startsWith('INSERT INTO agency_memberships')) {
      // The agent's own row carries its role and no parent; the host and sub-agent rows carry a
      // parent. DO NOTHING means an existing row keeps what it had.
      if (q.includes("'AGENT'")) {
        const [uid, agency_id, commission_percent] = params;
        if (!state.agencyMemberships.has(uid)) {
          state.agencyMemberships.set(uid, { uid, agency_id, parent_agent_uid: null, commission_percent, role: 'AGENT' });
        }
        return { rowCount: 1, rows: [] };
      }
      const [uid, agency_id, parent_agent_uid, commission_percent] = params;
      const role = q.includes("'HOST'") ? 'HOST' : q.includes("'SUB_AGENT'") ? 'SUB_AGENT' : null;
      state.agencyMemberships.set(uid, { uid, agency_id, parent_agent_uid, commission_percent, role });
      return { rowCount: 1, rows: [] };
    }
    if (q.startsWith('SELECT') && q.includes('FROM agency_memberships WHERE uid = $1')) {
      const m = state.agencyMemberships.get(params[0]);
      return { rowCount: m ? 1 : 0, rows: m ? [{ ...m }] : [] };
    }
    if (q.startsWith('SELECT COUNT(*)::int AS cnt FROM agency_memberships WHERE parent_agent_uid=$1')) {
      const cnt = Array.from(state.agencyMemberships.values()).filter((m) => m.parent_agent_uid === params[0]).length;
      return { rowCount: 1, rows: [{ cnt }] };
    }
    if (q.startsWith('SELECT parent_agent_uid, commission_percent FROM agency_memberships WHERE uid = $1')) {
      const m = state.agencyMemberships.get(params[0]);
      return { rowCount: m ? 1 : 0, rows: m ? [{ parent_agent_uid: m.parent_agent_uid, commission_percent: m.commission_percent }] : [] };
    }
    if (q.startsWith('SELECT parent_agent_uid FROM agency_memberships WHERE uid = $1')) {
      const m = state.agencyMemberships.get(params[0]);
      return { rowCount: m ? 1 : 0, rows: m ? [{ parent_agent_uid: m.parent_agent_uid }] : [] };
    }
    // A host's attribution is resolved from the code the applicant typed: the code belongs to a
    // user, and that user must hold a membership row, because the membership row is the table
    // attribution lives in. The harness models both, so the join is answered for real.
    if (q.startsWith('SELECT u.uid, m.agency_id FROM users u JOIN agency_memberships m')) {
      const [code, excludeUid] = params;
      const owner = Array.from(state.users.values()).find((u) => u.referral_code === code && u.uid !== excludeUid);
      const membership = owner ? state.agencyMemberships.get(owner.uid) : null;
      if (!owner || !membership) return { rowCount: 0, rows: [] };
      return { rowCount: 1, rows: [{ uid: owner.uid, agency_id: membership.agency_id }] };
    }

    // Age verifications
    if (q.startsWith('SELECT status, submitted_at, reviewed_at FROM age_verifications')) {
      const [uid] = params;
      const row = state.ageVerifications.get(uid);
      if (!row) return { rowCount: 0, rows: [] };
      return { rowCount: 1, rows: [{ status: row.status, submitted_at: row.submitted_at, reviewed_at: row.reviewed_at }] };
    }
    if (q.startsWith('INSERT INTO age_verifications')) {
      const [uid, display_name, email, dob, age_years, status, reviewer_uid, rejection_reason, accepted_terms_at, accepted_privacy_at, reviewed_at] = params;
      const row = {
        uid, display_name, email, dob, age_years, status: status || 'PENDING_REVIEW',
        reviewer_uid: reviewer_uid ?? null, rejection_reason: rejection_reason ?? null,
        accepted_terms_at, accepted_privacy_at,
        submitted_at: new Date().toISOString(), reviewed_at: reviewed_at ?? null
      };
      state.ageVerifications.set(uid, row);
      return { rowCount: 1, rows: [{ ...row }] };
    }
    if (q.startsWith('UPDATE age_verifications SET status=$1')) {
      const [status, reviewer_uid, rejection_reason, uid] = params;
      const row = state.ageVerifications.get(uid);
      if (!row) return { rowCount: 0, rows: [] };
      row.status = status; row.reviewer_uid = reviewer_uid; row.rejection_reason = rejection_reason;
      row.reviewed_at = new Date().toISOString();
      return { rowCount: 1, rows: [{ ...row }] };
    }
    if (q.startsWith('SELECT * FROM age_verifications')) {
      const target = q.includes('WHERE status = $1') ? params[0] : null;
      const rows = Array.from(state.ageVerifications.values()).filter((r) => !target || r.status === target);
      return { rowCount: rows.length, rows };
    }
    if (q.startsWith('DELETE FROM age_verifications WHERE uid=$1')) {
      state.ageVerifications.delete(params[0]);
      return { rowCount: 1, rows: [] };
    }

    // Payouts
    if (q.startsWith('SELECT id FROM payout_requests WHERE uid = $1 AND status IN')) {
      const found = state.payouts.filter((p) => p.uid === params[0] && (p.status === 'PENDING_REVIEW' || p.status === 'APPROVED'));
      return { rowCount: found.length > 0 ? 1 : 0, rows: found.slice(0, 1).map((p) => ({ id: p.id })) };
    }
    if (q.startsWith('INSERT INTO payout_requests')) {
      // Migration 054 retired the four bank columns: the insert names the money, the route and the
      // client's key, and nothing about where the money goes.
      const [id, uid, amount_coins, usd_equivalent_cents, payout_method, from_sub_agents_coins, from_host_coins, earliest_review_at, client_request_key] = params;
      const row = {
        id, uid, amount_coins, usd_equivalent_cents, payout_method,
        from_sub_agents_coins, from_host_coins, client_request_key,
        earliest_review_at, status: 'PENDING_REVIEW', created_at: new Date().toISOString(), reviewed_at: null
      };
      state.payouts.push(row);
      return { rowCount: 1, rows: [{ ...row }] };
    }
    if (q.startsWith('SELECT p.*, u.display_name FROM payout_requests p LEFT JOIN users u ON u.uid = p.uid WHERE p.id = $1')) {
      const r = state.payouts.find((p) => p.id === params[0]);
      return { rowCount: r ? 1 : 0, rows: r ? [{ ...r }] : [] };
    }
    // D5 follow-up: the payout reads that map rows for a human join users for deleted_at now.
    if (q.startsWith('SELECT p.*, u.deleted_at FROM payout_requests p')) {
      const rows = state.payouts.filter((p) => (q.includes('WHERE p.uid = $1') ? p.uid === params[0] : true));
      return { rowCount: rows.length, rows: rows.map((p) => ({ ...p, deleted_at: null })) };
    }
    // There is no payout destination to read or write any more: migration 054 retired the table's
    // readers along with the admin route and the reveal. A query for one reaching this harness is a
    // regression, so it falls through to the unhandled-SQL error below.
    if (q === 'SELECT * FROM payout_requests') {
      return { rowCount: state.payouts.length, rows: state.payouts.map((p) => ({ ...p })) };
    }
    if (q.startsWith('SELECT p.*, u.display_name, u.deleted_at FROM payout_requests p LEFT JOIN users u ON u.uid = p.uid')) {
      const rows = (q.includes('WHERE p.uid = $1') ? state.payouts.filter((p) => p.uid === params[0]) : state.payouts)
        .map((p) => ({ ...p, display_name: state.users.get(p.uid)?.display_name || '' }));
      return { rowCount: rows.length, rows };
    }
    if (q.startsWith('UPDATE payout_requests SET status=$1')) {
      const [status, reviewer_uid, reviewer_note, payment_reference, id] = params;
      const p = state.payouts.find((x) => x.id === id);
      // Migration 037's column, written by the same statement: the approval names its actor so the
      // later PAID decision can refuse when the same reviewer signs both.
      if (status === 'APPROVED') p.approved_by = reviewer_uid;
      p.status = status; p.reviewer_uid = reviewer_uid; p.reviewer_note = reviewer_note;
      if (payment_reference !== null) p.payment_reference = payment_reference;
      p.reviewed_at = new Date().toISOString();
      return { rowCount: 1, rows: [{ ...p }] };
    }

    // The migrator's pre-migration repair: a table probe, then the duplicate reconciliation that has
    // to happen before 029's unique index can be created.
    if (q.includes("SELECT to_regclass('public.moderation_reports') AS name")) {
      return { rowCount: 1, rows: [{ name: 'moderation_reports' }] };
    }
    if (q.startsWith('WITH ranked AS') && q.includes('PARTITION BY report_type, target_user_id')) {
      // The repair is scoped to MEDIA_QUOTA, like the partial index it unblocks: two open
      // USER_PROFILE rows for one target are two reports, not a duplicate.
      const open = Array.from(state.moderationReports.values())
        .filter((row) => row.status === 'PENDING_REVIEW' && row.target_user_id && row.report_type === 'MEDIA_QUOTA')
        .sort(
          (a, b) =>
            String(b.created_at || '').localeCompare(String(a.created_at || '')) ||
            String(b.id).localeCompare(String(a.id))
        );
      const seen = new Set();
      const targets = [];
      for (const row of open) {
        const key = `${row.report_type}|${row.target_user_id}`;
        if (!seen.has(key)) {
          seen.add(key);
          continue;
        }
        row.status = 'DISMISSED';
        row.reviewed_at = row.reviewed_at || new Date().toISOString();
        row.details = `${row.details || ''} | auto-repaired at boot: duplicate open report for this target, the newest row was kept`;
        targets.push({ report_type: row.report_type, target_user_id: row.target_user_id });
      }
      return { rowCount: targets.length, rows: targets };
    }

    // Moderation & Blocks
    if (q.startsWith('INSERT INTO moderation_reports')) {
      const [id, report_type, target_user_id, stream_id, chat_id, message_id, reporter_uid, reason, details, priority] = params;
      const row = {
        id, report_type, target_user_id, stream_id, chat_id, message_id, reporter_uid, reason, details,
        priority: priority || 'NORMAL',
        status: 'PENDING_REVIEW', action_taken: null, reviewer_uid: null, created_at: new Date().toISOString(), reviewed_at: null
      };
      state.moderationReports.set(id, row);
      return { rowCount: 1, rows: [{ ...row }] };
    }
    if (q.startsWith('SELECT * FROM moderation_reports WHERE reporter_uid = $1')) {
      const [reporterUid, dayStart] = params;
      const cutoff = new Date(dayStart).getTime();
      const rows = Array.from(state.moderationReports.values()).filter((row) =>
        String(row.reporter_uid) === String(reporterUid) &&
        (String(row.status) === 'PENDING_REVIEW' || new Date(row.created_at).getTime() >= cutoff)
      );
      return { rowCount: rows.length, rows: rows.map((row) => ({ ...row })) };
    }
    if (q.startsWith('SELECT * FROM moderation_reports WHERE id = $1')) {
      const row = state.moderationReports.get(params[0]);
      return row ? { rowCount: 1, rows: [{ ...row }] } : { rowCount: 0, rows: [] };
    }
    if (q.startsWith('UPDATE moderation_reports SET status=$1')) {
      const [status, action_taken, reviewer_uid, id] = params;
      const row = state.moderationReports.get(id);
      if (!row) return { rowCount: 0, rows: [] };
      row.status = status; row.action_taken = action_taken; row.reviewer_uid = reviewer_uid;
      row.reviewed_at = new Date().toISOString();
      return { rowCount: 1, rows: [{ ...row }] };
    }
    if (q.startsWith('INSERT INTO user_blocks')) {
      const [blocker_uid, blocked_uid] = params;
      if (!state.blocks.some((b) => b.blocker_uid === blocker_uid && b.blocked_uid === blocked_uid)) {
        state.blocks.push({ blocker_uid, blocked_uid });
      }
      return { rowCount: 1, rows: [] };
    }
    if (q.startsWith('DELETE FROM user_blocks WHERE blocker_uid=$1 AND blocked_uid=$2')) {
      state.blocks = state.blocks.filter((b) => !(b.blocker_uid === params[0] && b.blocked_uid === params[1]));
      return { rowCount: 1, rows: [] };
    }
    if (q.startsWith('DELETE FROM user_blocks WHERE blocker_uid=$1 OR blocked_uid=$1')) {
      state.blocks = state.blocks.filter((b) => b.blocker_uid !== params[0] && b.blocked_uid !== params[0]);
      return { rowCount: 1, rows: [] };
    }
    if (q.startsWith('SELECT blocked_uid FROM user_blocks WHERE blocker_uid=$1')) {
      const rows = state.blocks.filter((b) => b.blocker_uid === params[0]).map((b) => ({ blocked_uid: b.blocked_uid }));
      return { rowCount: rows.length, rows };
    }

    // Ledger entries
    if (q.startsWith('SELECT * FROM ledger_entries WHERE idempotency_key = $1')) {
      const found = state.ledger.filter((e) => e.idempotency_key === params[0]);
      return { rowCount: found.length, rows: found };
    }
    if (q.startsWith('SELECT delta FROM ledger_entries WHERE idempotency_key = $1')) {
      const found = state.ledger.filter((e) => e.idempotency_key === params[0]);
      return { rowCount: found.length, rows: found.map((e) => ({ delta: e.delta })) };
    }
    if (q.startsWith('SELECT 1 FROM ledger_entries WHERE idempotency_key IN ($1, $2)')) {
      const found = state.ledger.filter((e) => e.idempotency_key === params[0] || e.idempotency_key === params[1]);
      return { rowCount: found.length, rows: found };
    }
    if (q.startsWith('SELECT * FROM ledger_entries WHERE uid = $1 ORDER BY created_at DESC, id DESC LIMIT $2')) {
      const [uid, limit] = params;
      const rows = state.ledger.filter((e) => e.uid === uid).slice().reverse().slice(0, limit);
      return { rowCount: rows.length, rows };
    }
    if (q.startsWith('SELECT * FROM ledger_entries WHERE uid = $1 ORDER BY created_at DESC LIMIT $2')) {
      const [uid, limit] = params;
      const rows = state.ledger.filter((e) => e.uid === uid).slice().reverse().slice(0, limit);
      return { rowCount: rows.length, rows };
    }
    if (q === 'SELECT * FROM ledger_entries') {
      return { rowCount: state.ledger.length, rows: [...state.ledger] };
    }
    if (q.includes("SELECT DISTINCT COALESCE(metadata->>'recipientUid', reference_id) AS recipient_uid FROM ledger_entries")) {
      const uid = params[0];
      const recips = Array.from(new Set(
        state.ledger.filter((e) => e.uid === uid && e.entry_type === 'GIFT_SENT').map((e) => e.metadata?.recipientUid || e.reference_id).filter(Boolean)
      ));
      return { rowCount: recips.length, rows: recips.map((recipient_uid) => ({ recipient_uid })) };
    }
    if (q.startsWith('INSERT INTO ledger_entries')) {
      let entry_uuid, uid, entry_type, bucket = 'POINTS', delta, balance_after, idempotency_key, reference_id = null, description, metadata = '{}';
      if (q.includes("VALUES ($1,$2,'PURCHASE_DEBT_SETTLEMENT','DEBT'")) {
        [entry_uuid, uid, delta, balance_after, idempotency_key, reference_id, description, metadata] = params;
        entry_type = 'PURCHASE_DEBT_SETTLEMENT'; bucket = 'DEBT';
      } else if (q.includes("VALUES ($1,$2,'PURCHASE','POINTS'")) {
        [entry_uuid, uid, delta, balance_after, idempotency_key, reference_id, description, metadata] = params;
        entry_type = 'PURCHASE'; bucket = 'POINTS';
      } else if (q.includes("VALUES ($1,$2,'HOLD_RESERVE','POINTS'")) {
        [entry_uuid, uid, delta, balance_after, idempotency_key, reference_id, description, metadata] = params;
        entry_type = 'HOLD_RESERVE';
      } else if (q.includes("VALUES ($1,$2,'HOLD_RELEASE','POINTS'")) {
        [entry_uuid, uid, delta, balance_after, idempotency_key, reference_id, description, metadata] = params;
        entry_type = 'HOLD_RELEASE';
      } else if (q.includes("VALUES ($1,$2,'DAILY_FREE','POINTS'")) {
        [entry_uuid, uid, delta, balance_after, idempotency_key, description, metadata] = params;
        entry_type = 'DAILY_FREE';
      } else if (q.includes("VALUES ($1,$2,'MISSION_REWARD','POINTS'")) {
        [entry_uuid, uid, delta, balance_after, idempotency_key, reference_id, description, metadata] = params;
        entry_type = 'MISSION_REWARD';
      } else if (q.includes("VALUES ($1,$2,'GIFT_SENT','POINTS'")) {
        [entry_uuid, uid, delta, balance_after, idempotency_key, reference_id, description, metadata] = params;
        entry_type = 'GIFT_SENT';
      } else if (q.includes("VALUES ($1,$2,'GIFT_RECEIVE','HOST_EARNINGS'")) {
        [entry_uuid, uid, delta, balance_after, idempotency_key, reference_id, description, metadata] = params;
        entry_type = 'GIFT_RECEIVE'; bucket = 'HOST_EARNINGS';
      } else if (q.includes("VALUES ($1,$2,'AGENT_COMMISSION','AGENCY_EARNINGS'")) {
        [entry_uuid, uid, delta, balance_after, idempotency_key, reference_id, description, metadata] = params;
        entry_type = 'AGENT_COMMISSION'; bucket = 'AGENCY_EARNINGS';
      } else if (q.includes("VALUES ($1,$2,'PLATFORM_REVENUE','PLATFORM_REVENUE'")) {
        [entry_uuid, uid, delta, balance_after, idempotency_key, reference_id, description, metadata] = params;
        entry_type = 'PLATFORM_REVENUE'; bucket = 'PLATFORM_REVENUE';
      } else if (q.includes("VALUES ($1,$2,'REFUND_CLAWBACK','POINTS'")) {
        [entry_uuid, uid, delta, balance_after, idempotency_key, reference_id, description, metadata] = params;
        entry_type = 'REFUND_CLAWBACK';
      } else if (q.includes("VALUES ($1,$2,'WITHDRAWAL_RESERVE','RESERVED_PAYOUT'")) {
        [entry_uuid, uid, delta, balance_after, idempotency_key, reference_id, description, metadata] = params;
        entry_type = 'WITHDRAWAL_RESERVE'; bucket = 'RESERVED_PAYOUT';
      } else if (q.includes("VALUES ($1,$2,'WITHDRAWAL_REFUND','AGENCY_EARNINGS'")) {
        [entry_uuid, uid, delta, balance_after, idempotency_key, reference_id, description, metadata] = params;
        entry_type = 'WITHDRAWAL_REFUND'; bucket = 'AGENCY_EARNINGS';
      } else if (q.includes("VALUES ($1,$2,'WITHDRAWAL_REFUND','HOST_EARNINGS'")) {
        [entry_uuid, uid, delta, balance_after, idempotency_key, reference_id, description, metadata] = params;
        entry_type = 'WITHDRAWAL_REFUND'; bucket = 'HOST_EARNINGS';
      } else if (q.includes("VALUES ($1,$2,'WITHDRAWAL','RESERVED_PAYOUT'")) {
        [entry_uuid, uid, delta, balance_after, idempotency_key, reference_id, description] = params;
        entry_type = 'WITHDRAWAL'; bucket = 'RESERVED_PAYOUT';
      } else if (q.includes("VALUES ($1,$2,$3,'HELD_POINTS'")) {
        [entry_uuid, uid, entry_type, delta, balance_after, idempotency_key, reference_id, description, metadata] = params;
        bucket = 'HELD_POINTS';
      } else {
        [entry_uuid, uid, entry_type, delta, balance_after, idempotency_key, reference_id, description, metadata] = params;
      }
      if (!state.ledger.some((e) => e.idempotency_key === idempotency_key)) {
        state.ledger.push({
          id: state.ledger.length + 1,
          entry_uuid, uid, entry_type, bucket, delta, balance_after, idempotency_key, reference_id, description,
          metadata: typeof metadata === 'string' ? JSON.parse(metadata) : (metadata || {}),
          created_at: new Date().toISOString()
        });
      }
      return { rowCount: 1, rows: [] };
    }

    // Audit logs
    // VIP subscription runtime queries (migration 009).
    if (q.startsWith('SELECT * FROM subscriptions WHERE uid = $1')) {
      const row = state.subscriptions.get(params[0]);
      return { rowCount: row ? 1 : 0, rows: row ? [{ ...row }] : [] };
    }
    if (q.startsWith('INSERT INTO subscription_grants')) {
      const [grant_key, uid, plan_id, purchase_token, order_id, coins_credited] = params;
      if (state.subscriptionGrants.has(grant_key)) {
        return { rowCount: 0, rows: [] };
      }
      const row = { grant_key, uid, plan_id, purchase_token, order_id, coins_credited, period_end: null };
      state.subscriptionGrants.set(grant_key, row);
      return { rowCount: 1, rows: [{ ...row }] };
    }
    if (q.startsWith('SELECT * FROM subscription_grants WHERE grant_key = $1')) {
      const row = state.subscriptionGrants.get(params[0]);
      return { rowCount: row ? 1 : 0, rows: row ? [{ ...row }] : [] };
    }
    if (q.startsWith('INSERT INTO subscriptions')) {
      const [uid, plan_id, product_id, active_until, auto_renewing, last_order_id, last_purchase_token] = params;
      const row = {
        uid,
        plan_id,
        product_id,
        active_until: new Date(Number(active_until)).toISOString(),
        auto_renewing,
        last_order_id,
        last_purchase_token
      };
      state.subscriptions.set(uid, row);
      return { rowCount: 1, rows: [{ ...row }] };
    }
    if (q.startsWith('UPDATE subscriptions')) {
      const row = state.subscriptions.get(params[0]);
      if (row) {
        row.auto_renewing = false;
        row.active_until = new Date().toISOString();
      }
      return { rowCount: row ? 1 : 0, rows: row ? [{ ...row }] : [] };
    }
    // `includes`, not `startsWith`: the migrator sends a whole migration file as one query, so the
    // 041 text arrives with its own comments and its CREATE INDEX after the DELETE.
    if (q.includes('DELETE FROM audit_logs a USING audit_logs b')) {
      // Migration 041 clears duplicate STREAM_ENDED rows before it builds the unique index: for each
      // dedupe key the earliest row survives. Same rule here, over the fixture's own rows.
      const seen = new Set();
      const kept = [];
      for (const row of state.auditLogs || []) {
        if (row.action !== 'STREAM_ENDED') { kept.push(row); continue; }
        const key = row.details?.dedupeKey;
        if (key === undefined || key === null) { kept.push(row); continue; }
        if (seen.has(key)) continue;
        seen.add(key);
        kept.push(row);
      }
      const removed = (state.auditLogs || []).length - kept.length;
      state.auditLogs = kept;
      return { rowCount: removed, rows: [] };
    }
    if (q.startsWith('INSERT INTO audit_logs')) {
      let actor_uid, action, target_id, details = {};
      if (q.includes("VALUES ($1,'UPDATE_ECONOMY_CONFIG','economy_config',$2)")) {
        [actor_uid, details] = params;
        action = 'UPDATE_ECONOMY_CONFIG'; target_id = 'economy_config';
      } else if (q.includes("VALUES ($1, 'IAP_PURCHASE_CREDITED', $2, $3)")) {
        [actor_uid, target_id, details] = params; action = 'IAP_PURCHASE_CREDITED';
      } else if (q.includes("VALUES ($1, 'IAP_PURCHASE_VOIDED', $2, $3)")) {
        [actor_uid, target_id, details] = params; action = 'IAP_PURCHASE_VOIDED';
      } else if (q.includes("VALUES ('system', 'REFUND_CLAWBACK_DEBT', $1, $2)")) {
        actor_uid = 'system'; action = 'REFUND_CLAWBACK_DEBT'; [target_id, details] = params;
      } else if (q.includes("VALUES ('system', 'HOST_EARNINGS_REVIEW_FLAGGED', $1, $2)")) {
        actor_uid = 'system'; action = 'HOST_EARNINGS_REVIEW_FLAGGED'; [target_id, details] = params;
      } else if (q.includes("VALUES ($1,'HOST_APPLICATION_SUBMITTED',$2,$3)")) {
        [actor_uid, target_id, details] = params; action = 'HOST_APPLICATION_SUBMITTED';
      } else if (q.includes("VALUES ($1,'REVIEW_AGE_VERIFICATION',$2,$3)")) {
        [actor_uid, target_id, details] = params; action = 'REVIEW_AGE_VERIFICATION';
      } else if (q.includes("VALUES ($1,'CREATE_PAYOUT_REQUEST',$2,$3)")) {
        [actor_uid, target_id, details] = params; action = 'CREATE_PAYOUT_REQUEST';
      } else if (q.includes("VALUES ($1,'UPDATE_BADGE_LEVELS','badge_levels',$2)")) {
        [actor_uid, details] = params; action = 'UPDATE_BADGE_LEVELS'; target_id = 'badge_levels';
      } else if (q.includes("VALUES ('system_badges','BADGE_LEVEL_UP',$1,$2)")) {
        actor_uid = 'system_badges'; action = 'BADGE_LEVEL_UP'; [target_id, details] = params;
      } else if (q.includes("VALUES ($1,$2,$3,$4)")) {
        [actor_uid, action, target_id, details] = params;
      } else if (q.includes("VALUES ($1,'ADMIN_UPDATE_USER_ROLES',$2,$3)")) {
        [actor_uid, target_id, details] = params; action = 'ADMIN_UPDATE_USER_ROLES';
      } else if (q.includes("VALUES ($1,'RESOLVE_MODERATION_REPORT',$2,$3)")) {
        [actor_uid, target_id, details] = params; action = 'RESOLVE_MODERATION_REPORT';
      } else if (q.includes("VALUES ($1,'ACCOUNT_DELETED',$1,'{}')")) {
        [actor_uid] = params; target_id = actor_uid; action = 'ACCOUNT_DELETED'; details = '{}';
      }
      state.audits.push({
        id: state.audits.length + 1,
        actor_uid,
        action,
        target_id,
        details: typeof details === 'string' ? JSON.parse(details) : (details || {}),
        created_at: new Date().toISOString()
      });
      return { rowCount: 1, rows: [] };
    }
    if (q.startsWith('SELECT * FROM audit_logs')) {
      let rows = [...state.audits];
      const matches = [...q.matchAll(/(actor_uid|action|target_id) = \$(\d+)/g)];
      for (const m of matches) {
        const col = m[1];
        const val = params[Number(m[2]) - 1];
        rows = rows.filter((r) => r[col] === val);
      }
      const limit = Number(params[params.length - 1] || 100);
      rows = rows.slice().reverse().slice(0, limit);
      return { rowCount: rows.length, rows };
    }

    // CallStore tables (C2)
    if (q.startsWith('SELECT config_json FROM call_governance_config WHERE id = 1')) {
      return state.callGovernanceConfig
        ? { rowCount: 1, rows: [{ config_json: JSON.parse(JSON.stringify(state.callGovernanceConfig)) }] }
        : { rowCount: 0, rows: [] };
    }
    if (q.startsWith('INSERT INTO call_governance_config')) {
      state.callGovernanceConfig = JSON.parse(params[0]);
      return { rowCount: 1, rows: [] };
    }
    // Boot read, first half (callStore.js loadState): the payloads for live calls, recent calls,
    // calls still retrying their billing and the newest rows for history, capped by the caller. The
    // shim has no clock column and no LIMIT, so it answers with every stored session; the dedupe
    // against the second half is the store's, and it is what these tests exercise.
    if (q.startsWith('(SELECT payload_json FROM call_sessions') || q.includes('FROM call_sessions') && q.includes('UNION')) {
      const rows = Array.from(state.callSessions.values()).map((c) => ({ payload_json: JSON.parse(JSON.stringify(c)) }));
      return { rowCount: rows.length, rows };
    }
    // Boot read, second half (P5-07): the current month reduced to the seven columns the daily and
    // monthly caps read, instead of a JSON payload per call. Modelled as the projection it is, over
    // the same stored rows and the same terminal-status filter the real query applies. The shim has
    // no updated_at column, so "current month" cannot be expressed here; that is why the real SQL is
    // also covered by callStoreMonthHydration.test.js against a real PostgreSQL.
    if (q.startsWith('SELECT call_id,') && q.includes("payload_json->>'callerId'")) {
      const terminal = new Set(['ENDED', 'REJECTED', 'MISSED', 'FAILED']);
      const rows = Array.from(state.callSessions.entries())
        .filter(([, c]) => terminal.has(String(c.status || '').toUpperCase()))
        .map(([callId, c]) => ({
          call_id: callId,
          caller_id: c.callerId ?? null,
          callee_id: c.calleeId ?? null,
          call_type: c.callType ?? null,
          status: c.status ?? null,
          accepted_at: c.acceptedAt == null ? null : String(c.acceptedAt),
          initiated_at: c.initiatedAt == null ? null : String(c.initiatedAt),
          duration_seconds: c.connectedDurationSeconds == null ? null : String(c.connectedDurationSeconds),
          estimated_cost: c.estimatedCost == null ? null : String(c.estimatedCost)
        }));
      return { rowCount: rows.length, rows };
    }
    if (q.startsWith('INSERT INTO call_sessions')) {
      const [call_id, _room, _caller, _callee, _type, _status, payloadStr] = params;
      state.callSessions.set(call_id, JSON.parse(payloadStr));
      return { rowCount: 1, rows: [] };
    }
    if (q.startsWith('SELECT payload_json FROM call_alerts')) {
      const rows = Array.from(state.callAlerts.values()).map((a) => ({ payload_json: JSON.parse(JSON.stringify(a)) }));
      return { rowCount: rows.length, rows };
    }
    if (q.startsWith('INSERT INTO call_alerts')) {
      const [alert_id, _dedup, payloadStr] = params;
      state.callAlerts.set(alert_id, JSON.parse(payloadStr));
      return { rowCount: 1, rows: [] };
    }
    if (q.startsWith('SELECT payload_json FROM call_completions')) {
      const rows = Array.from(state.callCompletions.values())
        .sort((a, b) => (b.loggedAt || 0) - (a.loggedAt || 0))
        .map((l) => ({ payload_json: JSON.parse(JSON.stringify(l)) }));
      return { rowCount: rows.length, rows };
    }
    if (q.startsWith('INSERT INTO call_completions')) {
      const [call_id, _status, _type, _caller, _callee, payloadStr] = params;
      if (!state.callCompletions.has(call_id)) {
        state.callCompletions.set(call_id, JSON.parse(payloadStr));
      }
      return { rowCount: 1, rows: [] };
    }

    // Broadcast badges (WP-5)
    if (q.startsWith('SELECT level, name_ar, name_en, min_broadcast_seconds, min_total_views FROM badge_levels ORDER BY level')) {
      const rows = Array.from(state.badgeLevels.values()).sort((a, b) => a.level - b.level).map((r) => ({ ...r }));
      return { rowCount: rows.length, rows };
    }
    if (q.startsWith('DELETE FROM badge_levels')) {
      state.badgeLevels.clear();
      return { rowCount: 0, rows: [] };
    }
    if (q.startsWith('INSERT INTO badge_levels')) {
      const [level, name_ar, name_en, min_broadcast_seconds, min_total_views, updated_by] = params;
      state.badgeLevels.set(Number(level), {
        level: Number(level), name_ar, name_en, min_broadcast_seconds, min_total_views, updated_by: updated_by || null
      });
      return { rowCount: 1, rows: [] };
    }
    if (q.startsWith('SELECT uid, total_broadcast_seconds, total_views, current_level FROM broadcaster_stats FOR UPDATE')) {
      const rows = Array.from(state.broadcasterStats.values()).map((r) => ({ ...r }));
      return { rowCount: rows.length, rows };
    }
    if (q.startsWith('SELECT total_broadcast_seconds, total_views, current_level FROM broadcaster_stats WHERE uid = $1')) {
      const r = state.broadcasterStats.get(params[0]);
      return { rowCount: r ? 1 : 0, rows: r ? [{ ...r }] : [] };
    }
    if (q.startsWith('INSERT INTO broadcaster_stats')) {
      const [uid, addSeconds, addViews] = params;
      const existing = state.broadcasterStats.get(uid);
      const prevLevel = existing ? existing.current_level : 0;
      const next = {
        uid,
        total_broadcast_seconds: Number(existing?.total_broadcast_seconds || 0) + Number(addSeconds || 0),
        total_views: Number(existing?.total_views || 0) + Number(addViews || 0),
        current_level: prevLevel
      };
      state.broadcasterStats.set(uid, next);
      return {
        rowCount: 1,
        rows: [{
          total_broadcast_seconds: next.total_broadcast_seconds,
          total_views: next.total_views,
          current_level: prevLevel
        }]
      };
    }
    if (q.startsWith('UPDATE broadcaster_stats SET current_level=$2')) {
      const r = state.broadcasterStats.get(params[0]);
      if (r) r.current_level = Number(params[1]);
      return { rowCount: r ? 1 : 0, rows: [] };
    }
    if (q.startsWith('INSERT INTO broadcast_sessions')) {
      const [id, stream_id, host_uid, started_at_ms, ended_at_ms, duration_seconds, total_joins, peak_viewers] = params;
      if (state.broadcastSessions.has(stream_id)) {
        return { rowCount: 0, rows: [] };
      }
      state.broadcastSessions.set(stream_id, {
        id, stream_id, host_uid, started_at_ms, ended_at_ms, duration_seconds, total_joins, peak_viewers
      });
      return { rowCount: 1, rows: [{ id }] };
    }
    if (q.startsWith('SELECT u.uid, u.display_name, u.phone_number,') && q.includes('LEFT JOIN broadcaster_stats')) {
      const [treasuryUid, phoneOnly, limit] = params;
      const rows = [];
      for (const u of state.users.values()) {
        if (u.uid === treasuryUid) continue;
        if (phoneOnly && !(u.phone_number || '')) continue;
        const s = state.broadcasterStats.get(u.uid);
        rows.push({
          uid: u.uid,
          display_name: u.display_name,
          phone_number: u.phone_number || '',
          tbs: Number(s?.total_broadcast_seconds || 0),
          tv: Number(s?.total_views || 0),
          lvl: Number(s?.current_level || 0)
        });
      }
      rows.sort((a, b) => b.tbs - a.tbs || b.tv - a.tv);
      const limited = rows.slice(0, Number(limit) || 500);
      return { rowCount: limited.length, rows: limited };
    }

    // The real SQL for these two runs against PostgreSQL in auditAdversarialMoney.test.js; this shim

    // only has to keep the query order the store expects.

    if (q.startsWith('SELECT pg_advisory_xact_lock')) return { rowCount: 1, rows: [] };

    // Migration 016 adds users.sub_agent_uid. Harness user rows are plain objects, so the column is
    // already present on every one of them; the DDL and its index are accepted rather than modelled.
    if (q.includes('ADD COLUMN IF NOT EXISTS sub_agent_uid')) return { rowCount: 0, rows: [] };
    // 021 coin provenance: schema-only DDL. The harness models columns on its wallet rows, so the
    // statements themselves change nothing here.
    if (q.includes('ADD COLUMN IF NOT EXISTS free_coins_remaining') ||
        q.includes('ADD COLUMN IF NOT EXISTS free_coins_held') ||
        q.includes("conname = 'wallet_free_coins_within_balance'")) return { rowCount: 0, rows: [] };
    if (q.includes('idx_users_sub_agent_uid')) return { rowCount: 0, rows: [] };

    // Migration 017 sets the daily free-coin cap default to 30 and rewrites a row still holding the
    // old 25. The harness does not model economy_config rows, so the DDL and the rewrite are
    // accepted rather than applied.
    if (q.includes('daily_free_reward_cap_coins SET DEFAULT')) return { rowCount: 0, rows: [] };

    if (q.startsWith('SELECT 1 FROM users WHERE uid = $1 FOR UPDATE')) return { rowCount: 1, rows: [{ locked: 1 }] };
    // recordServerActivity's existence check before it increments a counter. The harness models a
    // store whose accounts already exist, which is the case that path optimises for.
    if (q.startsWith('SELECT 1 FROM users WHERE uid = $1')) return { rowCount: 1, rows: [{ exists: 1 }] };
    // Migration 052: the account-deletion path reads the contact before it anonymises the row, because
    // the invites addressed to that contact have to be erased and the row no longer knows it afterwards.
    if (q.startsWith('SELECT phone_number, phone_verified, email, email_verified FROM users WHERE uid = $1')) {
      const u = state.users.get(params[0]);
      if (!u) return { rowCount: 0, rows: [] };
      return {
        rowCount: 1,
        rows: [{
          phone_number: u.phone_number || '',
          phone_verified: u.phone_verified === true,
          email: u.email || '',
          email_verified: u.email_verified === true
        }]
      };
    }
    // The two invite statements that follow it. The harness keeps no invite rows, so nothing is
    // withdrawn and nothing is erased; the behaviour itself is proven on the memory store and on real
    // Postgres in agencyInviteContactRetention.test.js.
    if (q.includes("UPDATE agency_invites SET state = 'CANCELLED'")
      || q.includes('SET invitee_contact_hash = encode(sha256(convert_to(')) return { rowCount: 0, rows: [] };
    if (q.startsWith('SELECT 1 FROM users WHERE uid = $1 AND deleted_at IS NULL')) return { rowCount: 1, rows: [{ exists: 1 }] };
    // D5: the payout review reads the requester's account state before deciding. These harnesses
    // model no deleted accounts, so the answer here is "not deleted".
    if (q.startsWith('SELECT deleted_at FROM users WHERE uid = $1')) return { rowCount: 1, rows: [{ deleted_at: null }] };
    // The coin-transfer switch the payout store reads before it creates a request. The harness has
    // no way to turn it on, so this answers the off state, which is the state every account starts
    // in; the pair that proves the refusal runs on the memory store and on real Postgres.
    if (q.startsWith('SELECT coin_transfer_enabled FROM users WHERE uid = $1')) {
      const u = state.users.get(params[0]);
      return { rowCount: 1, rows: [{ coin_transfer_enabled: u?.coin_transfer_enabled === true }] };
    }

    // H137: the gift path asks whether either side blocked the other, before anything moves. This
    // harness keeps no block rows, so the answer is "nobody blocked anybody".
    if (q.includes('FROM user_blocks')) return { rowCount: 0, rows: [] };
    // Migration 018 drops the 24 default and the NOT NULL on economy_config.payout_hold_hours so a
    // row that never carried a chosen hold can say so. The harness does not model that column.
    if (q.includes('ALTER COLUMN payout_hold_hours DROP NOT NULL')) return { rowCount: 0, rows: [] };
    // Migration 019 holds economy_config.min_platform_percent to the code's floor with a CHECK, and
    // raises any row below it. The harness does not model column constraints, so the DDL is accepted
    // rather than applied; that the constraint's floor equals MIN_PLATFORM_PERCENT is asserted in
    // commissionFloorParity.test.js, which reads this migration file.
    if (q.includes('economy_config_min_platform_percent_check')) return { rowCount: 0, rows: [] };
    // Migration 020 makes a bank reference unique among PAID rows. The harness does not model
    // indexes or the duplicate pre-check, so the migration is accepted rather than applied; the
    // refusal itself is covered on the memory store in payoutReviewHardening.test.js and against
    // real Postgres in auditAdversarialMoney.test.js.
    if (q.includes('payout_requests_payment_reference_paid_uniq')) return { rowCount: 0, rows: [] };
    // Migration 022 lets a payout request clawed back by a refund hold a zero amount and keeps one
    // adjustment per refund on the row. The harness models payout rows as plain objects, so the DDL
    // is accepted rather than applied.
    if (q.includes('payout_requests_one_active_per_uid')) return { rowCount: 0, rows: [] };
    if (q.includes('payout_requests_amount_coins_check') ||
        q.includes('payout_requests_usd_equivalent_cents_check') ||
        q.includes('ADD COLUMN IF NOT EXISTS refund_adjustments')) return { rowCount: 0, rows: [] };
    // Migration 036 adds the column that says the underage lock's Firestore mirror is still owed.
    // Accepted rather than applied: harness user rows are snake_case plain objects handed back by
    // SELECT *, and nothing in this file marks or clears a pending mirror. The real round trip is
    // underageLockMirror.test.js against Postgres.
    if (q.includes('ADD COLUMN IF NOT EXISTS underage_lock_pending_ms')) return { rowCount: 0, rows: [] };
    // Migration 040 adds the report threshold's device record, the device ban and the appeal. The
    // harness models none of those tables, so the DDL is accepted rather than applied; the threshold,
    // the pair-shaped device mark and the appeal are covered against real Postgres in
    // reportThresholdBan.test.js.
    if (q.includes('moderation_device_bans') || q.includes('moderation_appeals') || q.includes('CREATE TABLE IF NOT EXISTS user_devices')) {
      return { rowCount: 0, rows: [] };
    }
    // The threshold count, run on every report filing now: this harness holds no report rows, so the
    // count is zero and no ban follows.
    if (q.includes('count(DISTINCT reporter_uid)')) return { rowCount: 1, rows: [{ n: 0 }] };
    if (q.includes('INSERT INTO user_devices')) return { rowCount: 1, rows: [] };
    // Migration 035 adds the column that says a revocation mark is still owed: the ledger has the
    // revocation, the mirror the rules read does not. The harness accepts the ALTER rather than
    // applying it. It does not model the column's value: harness user rows are snake_case plain
    // objects handed back by SELECT *, and nothing in this file marks or clears a pending
    // revocation. The real round trip is accessRevokeConvergence.test.js against Postgres.
    if (q.includes('ADD COLUMN IF NOT EXISTS access_revoke_pending_ms')) return { rowCount: 0, rows: [] };
    if (q.includes('ADD COLUMN IF NOT EXISTS sessions_valid_after_ms')) return { rowCount: 0, rows: [] };
    // Migration 031 gives a payout request the key the client minted for one attempt, so a resend of
    // a POST whose answer was lost answers with the request that exists instead of a 409. The harness
    // models payout rows as plain objects, so the column and its partial index are accepted rather
    // than applied; the replay itself is covered on the memory store in payoutIdempotency.test.js and
    // against real Postgres in the same file's database-gated case.
    if (q.includes('ADD COLUMN IF NOT EXISTS client_request_key') ||
        q.includes('uniq_payout_request_client_key')) return { rowCount: 0, rows: [] };
    // The payout review re-reads the wallet's debt and asks whether another PAID request already
    // claims the same bank reference. The harness keeps neither, so the answers are zero and none.
    if (q.startsWith('SELECT debt_coins FROM wallet_accounts')) return { rowCount: 1, rows: [{ debt_coins: 0 }] };
    if (q.includes("FROM payout_requests WHERE status = 'PAID' AND payment_reference")) return { rowCount: 0, rows: [] };

        // Provenance subsets (021): free-first debits, free restores on the side a hold took from, and free
    // mints. Explicit per statement shape, so a statement that forgets the free column fails here.
    if (q.includes('free_coins_remaining = free_coins_remaining - $3') && q.includes('held_coins = held_coins + $1')) {
      const [amount, uid, freeHeld] = params;
      const w = state.wallets.get(uid);
      w.points_balance -= amount; w.free_coins_remaining -= freeHeld; w.held_coins += amount;
      return { rowCount: 1, rows: [{ ...w }] };
    }
    if (q.includes('free_coins_remaining = free_coins_remaining + $5')) {
      const [remaining, toRelease, toCapture, uid, freeOfReleased] = params;
      const w = state.wallets.get(uid);
      w.held_coins -= remaining; w.points_balance += toRelease; w.total_points_spent += toCapture;
      w.free_coins_remaining += freeOfReleased;
      return { rowCount: 1, rows: [{ ...w }] };
    }
    if (q.includes('held_coins = held_coins - $1') && q.includes('free_coins_remaining = free_coins_remaining + $3')) {
      const [remaining, uid, freeRestored] = params;
      const w = state.wallets.get(uid);
      w.held_coins -= remaining; w.points_balance += remaining; w.free_coins_remaining += freeRestored;
      return { rowCount: 1, rows: [{ ...w }] };
    }
    if (q.includes('free_coins_remaining = free_coins_remaining - $3') && q.includes('total_points_spent = total_points_spent + $1')) {
      const [amount, uid, freeSpent] = params;
      const w = state.wallets.get(uid);
      if (w.points_balance < amount) return { rowCount: 0, rows: [] };
      w.points_balance -= amount; w.free_coins_remaining -= freeSpent; w.total_points_spent += amount;
      return { rowCount: 1, rows: [{ ...w }] };
    }
    if (q.includes('free_coins_remaining = free_coins_remaining + $1') && q.includes('last_daily_claim_ms')) {
      const [amount, nowMs, uid] = params;
      const w = state.wallets.get(uid);
      w.points_balance += amount; w.free_coins_remaining += amount;
      w.total_accumulated_points += amount; w.last_daily_claim_ms = nowMs;
      return { rowCount: 1, rows: [{ ...w }] };
    }
    if (q.includes('free_coins_remaining = free_coins_remaining + $1') && q.includes('total_accumulated_points = total_accumulated_points + $1') && !q.includes('last_daily_claim_ms')) {
      const [amount, uid] = params;
      const w = state.wallets.get(uid);
      w.points_balance += amount; w.free_coins_remaining += amount; w.total_accumulated_points += amount;
      return { rowCount: 1, rows: [{ ...w }] };
    }
    if (q.includes('free_coins_remaining = free_coins_remaining + $1') && q.includes('GREATEST(0, total_points_spent')) {
      const [amount, uid] = params;
      const w = state.wallets.get(uid);
      w.points_balance += amount; w.free_coins_remaining += amount;
      w.total_points_spent = Math.max(0, w.total_points_spent - amount);
      return { rowCount: 1, rows: [{ ...w }] };
    }
    if (q.startsWith('SELECT COALESCE(SUM(COALESCE(NULLIF(metadata->>\'withdrawableCoins\', \'\')::int, 0)), 0) AS unsettled FROM ledger_entries')) {
      // No earnings in this fixture; the sign-in path asks for the unsettled total to build the view.
      return { rowCount: 1, rows: [{ unsettled: 0 }] };
    }
    // Migration 043 adds the two columns the two-person destination rule reads: who moved an
    // account's payout destination, and when. The harness models destination rows as plain objects,
    // so the DDL is accepted rather than applied; the rule is covered on the memory store and
    // against real Postgres in payoutDestinationTwoPerson.test.js.
    if (q.includes('ADD COLUMN IF NOT EXISTS changed_by')) return { rowCount: 0, rows: [] };
    // Migration 046 moves the gift_events visibility default from TRUE to FALSE. The harness models
    // gift_events rows as plain objects, so the DDL is accepted rather than applied; the default itself
    // is covered against real Postgres in giftDefaultVisibility.test.js, and the INSERT that names the
    // column is the shipped path either way.
    if (q.includes('ALTER TABLE gift_events ALTER COLUMN is_public SET DEFAULT FALSE')) return { rowCount: 0, rows: [] };
    // Migration 050 detaches the payout rows from a deleted account (P5-04): uid becomes nullable,
    // the foreign key becomes ON DELETE SET NULL, and users gains the three columns the deletion
    // retry loop needs. The harness models these rows as plain objects, so the DDL is accepted rather
    // than applied; the behaviour is covered by retentionPayoutDetach.test.js, and the real DDL by
    // the schema drift test and by migration 050 itself.
    if (q.includes('ADD COLUMN IF NOT EXISTS retention_attempts')) return { rowCount: 0, rows: [] };
    // Migration 052 stops a decided invite from keeping the contact it was addressed to: the 051 CHECK
    // is replaced by one that only an undecided offer has to satisfy, and the row gains the time its
    // contact was erased and a digest of what it was. The harness models invite rows as plain objects,
    // so the DDL is accepted rather than applied; the behaviour is covered against real Postgres in
    // agencyInviteContactRetention.test.js, and the columns by the schema drift test.
    if (q.includes('agency_invites DROP CONSTRAINT IF EXISTS agency_invites_has_a_contact')
      || q.includes('ADD COLUMN IF NOT EXISTS contact_cleared_at')
      || q.includes('ADD COLUMN IF NOT EXISTS invitee_contact_hash')) return { rowCount: 0, rows: [] };
    // Migration 042 adds the coin-transfer switch, its own nullable rate and the transfer rows. The
    // migrator sends a whole migration file as one query, so this keys on the table it creates
    // rather than on the first statement, and on nothing a runtime query would contain.
    if (q.includes('CREATE TABLE IF NOT EXISTS coin_transfers')) {
      state.coinTransfers = [];
      return { rowCount: 0, rows: [] };
    }
    // Migration 053 adds the agent program: platform reward issuances, held gift grants and
    // agent-to-account transfers. The harness models these rows as plain objects, so the DDL is
    // accepted rather than applied; the behaviour is covered against the memory store in
    // agentRewards.test.js and agentTransfer.test.js, and the DDL by the schema drift test and by the
    // migration itself.
    // Migration 054 retires the bank columns: they stop being written, the values are cleared, and
    // nothing is dropped. The harness models payout rows as plain objects, so the DDL and the
    // clearing statements are accepted rather than applied; the behaviour is covered against real
    // Postgres in retireBankDetails.test.js, and the columns by the schema drift test.
    // Migration 055 retires the per-agent payout method the owner removed the day it was built: the
    // rows are cleared and nothing is dropped.
    if (q.includes('ALTER TABLE payout_requests ALTER COLUMN bank_account_holder SET DEFAULT')
      || q.includes('DELETE FROM payout_destinations')
      || q.includes('UPDATE agent_payout_methods SET label')
      || q.includes('DELETE FROM agent_payout_methods')) return { rowCount: 0, rows: [] };
    if (q.includes('CREATE TABLE IF NOT EXISTS agent_reward_issuances')) {
      state.agentRewardIssuances = [];
      state.agentGiftGrants = [];
      state.agentCoinTransfers = [];
      return { rowCount: 0, rows: [] };
    }
    // The DDL of a migration file, accepted rather than applied (see migrationStatements above).
    // Every specific branch above still runs first, because the ones that initialise state have to.
    if (migrationStatements.has(q)) return { rowCount: 0, rows: [] };
    throw new Error(`Unhandled SQL in WP-3 PG harness: ${q}`);
  }

  const client = {
    query: (sql, params) => executeQuery(sql, params),
    release: () => {}
  };

  return {
    pool: {
      query: (sql, params) => executeQuery(sql, params),
      connect: async () => client,
      end: async () => {}
    },
    getState: () => state
  };
}

/**
 * Shared contract test suite executed identically against BOTH MemoryLedgerStore and PostgresLedgerStore.
 */
async function runSharedLedgerContractTests(createStoreForRun) {
  let clockMs = 1_760_000_000_000;
  const clock = () => clockMs;
  const store = await createStoreForRun(clock);

  // 1. User creation + +18 approval + host application sets users.agency_name + writes audit log
  await store.ensureUser({ uid: 'host_c1', displayName: 'مضيف العقد', email: 'host@ayer.test' });
  await store.submitAgeVerification({
    uid: 'host_c1',
    displayName: 'مضيف العقد',
    email: 'host@ayer.test',
    dob: '1994-05-10',
    acceptedTermsAt: clockMs,
    acceptedPrivacyAt: clockMs
  });
  const ageReviewedHost = await store.reviewAgeVerification({
    reviewerUid: 'admin_c1',
    reviewerAdminRole: 'SUPER_ADMIN',
    targetUid: 'host_c1',
    decision: 'APPROVED'
  });
  assert.equal(ageReviewedHost.user.ageVerified, true);
  const hostAgeAudits = await store.getAuditLogs({ action: 'REVIEW_AGE_VERIFICATION', targetId: 'host_c1' });
  assert.equal(hostAgeAudits.length, 1);
  assert.equal(hostAgeAudits[0].details.decision, 'APPROVED');

  const hostApplied = await store.applyForHost({ uid: 'host_c1', agencyName: 'وكالة النخبة' });
  assert.equal(hostApplied.user.hostStatus, 'PENDING');
  assert.equal(hostApplied.user.agencyName, 'وكالة النخبة');
  const hostAudits = await store.getAuditLogs({ action: 'HOST_APPLICATION_SUBMITTED', targetId: 'host_c1' });
  assert.equal(hostAudits.length, 1);
  assert.equal(hostAudits[0].details.agencyName, 'وكالة النخبة');

  // 2. Admin sets roles, commissions, and agencyName -> reflected on user & audit log
  const promotedAgent = await store.adminSetUserRolesAndCommission({
    reviewerUid: 'admin_c1',
    reviewerAdminRole: 'SUPER_ADMIN',
    targetUid: 'agent_c1',
    isAgent: true,
    agentCommissionPercent: 25,
    agencyName: 'وكالة الشرق'
  });
  assert.equal(promotedAgent.isAgent, true);
  assert.equal(promotedAgent.agencyName, 'وكالة الشرق');
  assert.ok(promotedAgent.agencyId.startsWith('ag_'));

  const promotedHost = await store.adminSetUserRolesAndCommission({
    reviewerUid: 'admin_c1',
    reviewerAdminRole: 'SUPER_ADMIN',
    targetUid: 'host_c1',
    isHost: true,
    hostCommissionPercent: 55
  });
  assert.equal(promotedHost.isHost, true);
  assert.equal(promotedHost.hostStatus, 'APPROVED');
  assert.equal(promotedHost.agencyName, 'وكالة النخبة');

  // The host is attributed the way production does it: the agency recruits a sub-agent, and the
  // host applies with that sub-agent's code, which writes the membership row. Handing recruit a
  // ready-made account was the shortcut the hijack fix refuses.
  const recruitedC1 = await store.recruitSubAgent({ agentUid: 'agent_c1', subAgentName: 'وكيل فرعي للعقد', country: 'SA' });
  const subC1Code = (await store.ensureUser({ uid: recruitedC1.membership.uid })).user.referralCode;
  const attributedC1 = await store.applyForHost({ uid: 'host_c1', agentCode: subC1Code });
  assert.equal(attributedC1.agentCodeOutcome, 'APPLIED');
  assert.equal((await store.ensureUser({ uid: 'host_c1' })).user.subAgentUid, recruitedC1.membership.uid);

  // 3. Age verification submit + review writes REVIEW_AGE_VERIFICATION audit log.
  // A second account, because a verified account may no longer submit again: that would reset it to
  // PENDING_REVIEW and wipe the approval the block above just made.
  await store.submitAgeVerification({
    uid: 'host_c1_bis',
    displayName: 'مضيف العقد الثاني',
    email: 'host2@ayer.test',
    dob: '1994-05-10',
    ageYears: 31,
    acceptedTermsAt: clockMs,
    acceptedPrivacyAt: clockMs
  });
  const ageReviewed = await store.reviewAgeVerification({
    reviewerUid: 'admin_c1',
    reviewerAdminRole: 'SUPER_ADMIN',
    targetUid: 'host_c1_bis',
    decision: 'APPROVED'
  });
  assert.equal(ageReviewed.user.ageVerified, true);
  const ageAudits = await store.getAuditLogs({ action: 'REVIEW_AGE_VERIFICATION', targetId: 'host_c1_bis' });
  assert.ok(ageAudits.length >= 1);
  assert.equal(ageAudits[0].details.decision, 'APPROVED');

  // 4. Daily bonus + verified activity + mission reward + synthetic dayKey rollover
  const bonusDay1 = await store.claimDailyBonus({ uid: 'buyer_c1', deviceId: 'dev_c1' });
  assert.equal(bonusDay1.creditedCoins, 10);
  await store.recordServerActivity({ uid: 'buyer_c1', activityType: 'STREAM_WATCHED', count: 1 });
  const missionDay1 = await store.claimMissionReward({ uid: 'buyer_c1', missionId: 'mission_stream', deviceId: 'dev_c1' });
  assert.equal(missionDay1.creditedCoins, 10);
  await assert.rejects(
    () => store.claimMissionReward({ uid: 'buyer_c1', missionId: 'mission_stream', deviceId: 'dev_c1' }),
    (err) => err.code === 'MISSION_ALREADY_CLAIMED'
  );

  // Advance clock by 24h + 1ms -> new dayKey allows daily bonus again without DB NOW() drift
  clockMs += 24 * 60 * 60 * 1000 + 1;
  const bonusDay2 = await store.claimDailyBonus({ uid: 'buyer_c1', deviceId: 'dev_c1' });
  assert.equal(bonusDay2.creditedCoins, 10);
  assert.equal(bonusDay2.wallet.pointsBalance, 30);

  // 5. Purchase -> Hold -> Capture -> Gift -> Payout -> Reject -> Void Clawback -> Reconcile
  const credited = await store.creditPlayPurchase({
    uid: 'buyer_c1',
    packageId: 'pkg_1200',
    productId: 'ayer_coins_1200',
    coinsCredited: 1400,
    priceUsd: 9.99,
    purchaseToken: 'pt_contract_1200'
  });
  assert.equal(credited.wallet.pointsBalance, 1430);

  // Verify buyer_c1 as +18 before hold/gift operations (WP-4 universal gate)
  await store.submitAgeVerification({
    uid: 'buyer_c1',
    displayName: 'مشتري العقد',
    email: 'buyer@ayer.test',
    dob: '1993-02-02',
    acceptedTermsAt: clockMs,
    acceptedPrivacyAt: clockMs
  });
  await store.reviewAgeVerification({ reviewerUid: 'admin_c1', targetUid: 'buyer_c1', decision: 'APPROVED' });

  const hold = await store.holdCoins({ uid: 'buyer_c1', amount: 30, purpose: 'MATCH_HOLD', idempotencyKey: 'hold_c1' });
  assert.equal(hold.wallet.heldCoins, 30);
  const cap = await store.captureHold({ holdId: hold.hold.holdId, captureAmount: 20, idempotencyKey: 'cap_c1' });
  assert.equal(cap.wallet.pointsBalance, 1410);
  assert.equal(cap.wallet.heldCoins, 0);

  // Send 2x gift_rocket (600 each = 1200 coins): host 55% (330*2=660), agent 25% (150*2=300), platform 20% (120*2=240)
  await store.sendGiftAtomic({ senderUid: 'buyer_c1', recipientUid: 'host_c1', giftId: 'gift_rocket', idempotencyKey: 'gift_c1_a' });
  await store.sendGiftAtomic({ senderUid: 'buyer_c1', recipientUid: 'host_c1', giftId: 'gift_rocket', idempotencyKey: 'gift_c1_b' });

  // A payout request names the money and the route, and no destination: the platform holds no bank
  // detail to compare or to return, in either store.
  const payout = await store.createPayoutRequest({
    uid: 'host_c1',
    amountCoins: 500,
    payoutMethod: 'BANK_TRANSFER'
  });
  assert.equal(payout.request.usdEquivalentCents, 200);
  assert.equal(payout.request.payoutMethod, 'BANK_TRANSFER');
  assert.equal(Object.prototype.hasOwnProperty.call(payout.request, 'ibanMasked'), false,
    'the row carries no account number, masked or otherwise');

  const rejectedPayout = await store.reviewPayoutRequest({
    reviewerUid: 'admin_c1',
    reviewerAdminRole: 'SUPER_ADMIN',
    requestId: payout.request.id,
    decision: 'REJECTED',
    note: 'تحقق من الاسم'
  });
  assert.equal(rejectedPayout.wallet.hostEarningsCoins, 660);

  // 6. Moderation report + resolve writes RESOLVE_MODERATION_REPORT audit log
  const rep = await store.createModerationReport({
    reportType: 'USER_PROFILE',
    targetUserId: 'spam_c1',
    reporterUid: 'buyer_c1',
    reason: 'SPAM'
  });
  const resolvedRep = await store.resolveModerationReport({
    reviewerUid: 'admin_c1',
    reviewerAdminRole: 'SUPER_ADMIN',
    reportId: rep.id,
    status: 'RESOLVED',
    actionTaken: 'WARNING'
  });
  assert.equal(resolvedRep.status, 'RESOLVED');
  const repAudits = await store.getAuditLogs({ action: 'RESOLVE_MODERATION_REPORT', targetId: rep.id });
  assert.equal(repAudits.length, 1);
  assert.equal(repAudits[0].details.targetUserId, 'spam_c1');

  // 7. Block user + account deletion anonymizes PII, clears blocks & age verification, logs ACCOUNT_DELETED, preserves financial ledger
  await store.blockUser({ blockerUid: 'buyer_c1', blockedUid: 'spam_c1' });
  assert.deepEqual(await store.getBlockedUsers('buyer_c1'), ['spam_c1']);
  const deleted = await store.deleteUserAccount({ uid: 'buyer_c1' });
  assert.equal(deleted.deleted, true);
  assert.deepEqual(await store.getBlockedUsers('buyer_c1'), []);
  const postDeleteSummary = await store.getWalletSummary('buyer_c1', 20);
  assert.equal(postDeleteSummary.user.displayName, 'حساب محذوف');
  assert.equal(postDeleteSummary.wallet.pointsBalance, 210);
  assert.ok(postDeleteSummary.transactions.length >= 4);
  const delAudits = await store.getAuditLogs({ action: 'ACCOUNT_DELETED', targetId: 'buyer_c1' });
  assert.equal(delAudits.length, 1);

  // 8. Ledger conservation 100% intact
  const recon = reconcileLedgerSnapshot(await store.exportReconciliationSnapshot());
  assert.equal(recon.ok, true, recon.discrepancies.join('\n'));
}

test('WP-3 C6: Versioned SQL migrations, schema.sql invariants, append-only ledger trigger, and ON DELETE RESTRICT', async () => {
  // Verify migration files & schema.sql define ON DELETE RESTRICT and append-only trigger
  const migrations = loadMigrations();
  assert.ok(migrations.length >= 4);
  assert.equal(migrations[0].version, '001');
  assert.equal(migrations[1].version, '002');
  assert.equal(migrations[2].version, '003');
  assert.equal(migrations[3].version, '004');
  assert.equal(migrations[4].version, '005');

  const schemaSql = fs.readFileSync(fileURLToPath(new URL('../sql/schema.sql', import.meta.url)), 'utf8');
  assert.ok(schemaSql.includes('agency_name TEXT NOT NULL DEFAULT'));
  assert.ok(schemaSql.includes('trg_ledger_entries_immutable'));
  assert.ok(schemaSql.includes('BEFORE UPDATE OR DELETE ON ledger_entries'));
  assert.ok(schemaSql.includes('CREATE TABLE IF NOT EXISTS call_completions'));
  // Every financial table refuses to lose its rows to a deleted account, except the one that has to
  // be detached instead: payout_requests is kept as the record that money left the platform, but its
  // foreign key must not block the deletion for ever (P5-04, migration 050). SET NULL detaches the
  // person from the record; CASCADE would delete the record, which is the thing that must not happen.
  const detachInsteadOfRestrict = new Set(['payout_requests']);
  for (const finTable of ['wallet_accounts', 'ledger_holds', 'ledger_entries', 'iap_transactions', 'payout_requests']) {
    const tableBlockMatch = schemaSql.match(new RegExp(`CREATE TABLE IF NOT EXISTS ${finTable}[\\s\\S]*?\\);`));
    assert.ok(tableBlockMatch, `Missing ${finTable} in schema.sql`);
    const expected = detachInsteadOfRestrict.has(finTable)
      ? 'REFERENCES users(uid) ON DELETE SET NULL'
      : 'REFERENCES users(uid) ON DELETE RESTRICT';
    assert.ok(tableBlockMatch[0].includes(expected), `${finTable} must use ${expected.split(' ').slice(-3).join(' ')}`);
    assert.ok(!tableBlockMatch[0].includes('ON DELETE CASCADE'), `${finTable} must NOT use ON DELETE CASCADE`);
  }

  // Run migrations cleanly on fresh DB & verify idempotency
  const harness = createStatefulPgHarness();
  const run1 = await runMigrations(harness.pool);
  assert.equal(run1.ok, true);
  assert.equal(run1.applied.length, migrations.length);
  assert.equal(run1.skipped.length, 0);

  const run2 = await runMigrations(harness.pool);
  assert.equal(run2.applied.length, 0);
  assert.equal(run2.skipped.length, migrations.length);

  const status = await getMigrationStatus(harness.pool);
  assert.equal(status.applied.length, migrations.length);
  assert.equal(status.pending.length, 0);

  // Tampering an already-applied migration fails closed with MIGRATION_CHECKSUM_MISMATCH
  const tmpMigDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ayer-mig-'));
  try {
    for (const m of migrations) {
      fs.writeFileSync(path.join(tmpMigDir, m.filename), m.sql, 'utf8');
    }
    fs.writeFileSync(path.join(tmpMigDir, migrations[0].filename), `${migrations[0].sql}\n-- tampered`, 'utf8');
    await assert.rejects(
      () => runMigrations(harness.pool, { migrationsDir: tmpMigDir }),
      (err) => err instanceof MigrationError && err.code === 'MIGRATION_CHECKSUM_MISMATCH'
    );

    // Failed pending migration rolls back atomically without recording its version.
    // The number is 999 so this fixture never collides with a real migration.
    fs.writeFileSync(path.join(tmpMigDir, migrations[0].filename), migrations[0].sql, 'utf8');
    fs.writeFileSync(path.join(tmpMigDir, '999_bad_migration.sql'), 'INTENTIONAL_BAD_SQL_FOR_TEST;', 'utf8');
    await assert.rejects(() => runMigrations(harness.pool, { migrationsDir: tmpMigDir }));
    assert.equal(harness.getState().schemaMigrations.has('999'), false);
  } finally {
    fs.rmSync(tmpMigDir, { recursive: true, force: true });
  }

  // Verify database-level triggers & ON DELETE RESTRICT protections on ledger_entries & users
  const pgStore = new PostgresLedgerStore({ pool: harness.pool, env: { PAYOUT_SETTLEMENT_HOLD_HOURS: '0', BANK_ENCRYPTION_KEY: 'wp3-c6-key' } });
  await pgStore.creditPlayPurchase({
    uid: 'fin_protected_user',
    packageId: 'pkg_100',
    productId: 'ayer_coins_100',
    coinsCredited: 110,
    priceUsd: 0.99,
    purchaseToken: 'pt_restrict_1'
  });

  await assert.rejects(
    () => harness.pool.query(`UPDATE ledger_entries SET delta = 999999 WHERE uid = $1`, ['fin_protected_user']),
    (err) => err.code === '55000'
  );
  await assert.rejects(
    () => harness.pool.query(`DELETE FROM ledger_entries WHERE uid = $1`, ['fin_protected_user']),
    (err) => err.code === '55000'
  );
  await assert.rejects(
    () => harness.pool.query(`DELETE FROM users WHERE uid = $1`, ['fin_protected_user']),
    (err) => err.code === '23503'
  );
});

test('WP-3 C1: Shared contract test suite passes identically on MemoryLedgerStore and PostgresLedgerStore', async () => {
  await runSharedLedgerContractTests(async (clock) => {
    const store = new MemoryLedgerStore({
      nowProvider: clock,
      env: { PAYOUT_SETTLEMENT_HOLD_HOURS: '0', BANK_ENCRYPTION_KEY: 'wp3-shared-contract-key' },
      payoutHoldMs: 24 * 60 * 60 * 1000
    });
    await store.init();
    return store;
  });

  await runSharedLedgerContractTests(async (clock) => {
    const harness = createStatefulPgHarness();
    const store = new PostgresLedgerStore({
      pool: harness.pool,
      nowProvider: clock,
      env: { PAYOUT_SETTLEMENT_HOLD_HOURS: '0', BANK_ENCRYPTION_KEY: 'wp3-shared-contract-key' },
      payoutHoldMs: 24 * 60 * 60 * 1000
    });
    await store.init();
    return store;
  });
});

test('WP-3 C2: Call governance config, sessions, alerts, and completions persist in PostgreSQL across server restarts', async () => {
  const harness = createStatefulPgHarness();
  const sharedEnv = {
    LIVEKIT_URL: 'wss://test.livekit.cloud',
    LIVEKIT_API_KEY: 'lk_wp3_key',
    LIVEKIT_API_SECRET: 'lk_wp3_secret_should_never_leak',
    ADMIN_UIDS: 'admin_c2',
    ALLOW_DEV_AUTH: 'true'
  };

  let createdCallId = '';
  const tokenVerifier = async (token) => {
    if (!token.startsWith('u:')) return null;
    const uid = token.slice(2);
    return { uid, name: uid, email: `${uid}@ayer.test`, isAdmin: uid === 'admin_c2' };
  };

  // Boot Server 1 backed by PG Pool (no DATA_FILE)
  const srv1 = createCallServer({ env: sharedEnv, pool: harness.pool, tokenVerifier });
  await new Promise((resolve) => srv1.server.listen(0, '127.0.0.1', resolve));
  const baseUrl1 = `http://127.0.0.1:${srv1.server.address().port}`;

  try {
    const healthRes = await fetch(`${baseUrl1}/health`);
    assert.equal(healthRes.status, 200);
    const health = await healthRes.json();
    assert.equal(health.storageMode, 'postgres');
    assert.equal(health.callPersistenceMode, 'postgres');
    assert.equal(health.realtimeArchitecture, 'single-instance');

    // Signing in is where a deployment's configured admin is adopted into the ledger, once; the
    // admin routes below read the role from there rather than from the token.
    const syncRes = await fetch(`${baseUrl1}/api/auth/sync`, {
      method: 'POST',
      headers: { Authorization: 'Bearer u:admin_c2', 'Content-Type': 'application/json' },
      body: JSON.stringify({ displayName: 'admin_c2' })
    });
    assert.equal(syncRes.status, 200);

    const cfgRes = await fetch(`${baseUrl1}/api/admin/calls/config`, {
      method: 'PUT',
      headers: { Authorization: 'Bearer u:admin_c2', 'Content-Type': 'application/json' },
      body: JSON.stringify({ monthlyBudgetAmount: 777, maxCallDurationMinutes: 45 })
    });
    assert.equal(cfgRes.status, 200);

    const ledger1 = await srv1.getLedger();
    await ledger1.submitAgeVerification({
      uid: 'caller_pg',
      displayName: 'كريم',
      email: 'caller_pg@ayer.test',
      dob: '1993-07-07',
      acceptedTermsAt: 1000,
      acceptedPrivacyAt: 1000
    });
    await ledger1.reviewAgeVerification({ reviewerUid: 'admin_c2', targetUid: 'caller_pg', decision: 'APPROVED' });

    const initRes = await fetch(`${baseUrl1}/api/calls/initiate`, {
      method: 'POST',
      headers: { Authorization: 'Bearer u:caller_pg', 'Content-Type': 'application/json' },
      body: JSON.stringify({ callerName: 'كريم', calleeId: 'callee_pg', calleeName: 'ليلى', callType: 'VIDEO' })
    });
    assert.equal(initRes.status, 201);
    createdCallId = (await initRes.json()).call.callId;

    const accRes = await fetch(`${baseUrl1}/api/calls/${createdCallId}/accept`, {
      method: 'POST',
      headers: { Authorization: 'Bearer u:callee_pg' }
    });
    assert.equal(accRes.status, 200);

    const endRes = await fetch(`${baseUrl1}/api/calls/${createdCallId}/end`, {
      method: 'POST',
      headers: { Authorization: 'Bearer u:caller_pg', 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason: 'USER_HANGUP' })
    });
    assert.equal(endRes.status, 200);
  } finally {
    await new Promise((r) => srv1.server.close(r));
  }

  // Verify PG tables hold the persisted call state
  const pgState = harness.getState();
  assert.equal(pgState.callGovernanceConfig.monthlyBudgetAmount, 777);
  assert.equal(pgState.callSessions.get(createdCallId)?.status, 'ENDED');
  assert.equal(pgState.callCompletions.get(createdCallId)?.callType, 'VIDEO');

  // Boot Server 2 against the SAME PG Pool -> must load persisted call config & logs on startup
  const srv2 = createCallServer({ env: sharedEnv, pool: harness.pool, tokenVerifier });
  await new Promise((resolve) => srv2.server.listen(0, '127.0.0.1', resolve));
  const baseUrl2 = `http://127.0.0.1:${srv2.server.address().port}`;

  try {
    const cfgAfter = await fetch(`${baseUrl2}/api/admin/calls/config`, {
      headers: { Authorization: 'Bearer u:admin_c2' }
    });
    assert.equal(cfgAfter.status, 200);
    const cfgJson = await cfgAfter.json();
    assert.equal(cfgJson.monthlyBudgetAmount, 777);
    assert.equal(cfgJson.maxCallDurationMinutes, 45);

    const logsAfter = await fetch(`${baseUrl2}/api/admin/calls/logs`, {
      headers: { Authorization: 'Bearer u:admin_c2' }
    });
    assert.equal(logsAfter.status, 200);
    const logsJson = await logsAfter.json();
    assert.equal(logsJson.total, 1);
    assert.equal(logsJson.logs[0].callId, createdCallId);

    // Direct PostgresCallStore check
    const directCallStore = new PostgresCallStore({ pool: harness.pool });
    const loaded = await directCallStore.loadState();
    assert.equal(loaded.calls.length, 1);
    assert.equal(loaded.callLogs.length, 1);
  } finally {
    await new Promise((r) => srv2.server.close(r));
  }
});
