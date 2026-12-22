import crypto from 'node:crypto';
import { paidMediaRefundPolicy, refundEligibility, PAID_MEDIA_REFUND_MESSAGES } from '../paidMediaRefund.js';
import { CallEngineError } from '../callEngine.js';
import { runMigrations } from '../migrator.js';
import { withPgRetry } from '../pgResilience.js';
import { ADMIN_PAGE_DEFAULT } from '../adminPaging.js';
import { DEFAULT_GIFT_CATALOG, giftPriceForUser, normalizeGiftCatalog, publicGiftView, resolveGiftPrice } from '../gifts.js';
import { DEFAULT_RANK_TIERS, DEFAULT_RANK_WEIGHTS, RANK_LIMITS, computeRankScore, giftDiscountPercentForIndex, resolveRankTier, validateRankTiers } from '../ranks.js';
import { BOOST_ENTRY_TYPES, boostExpiryFrom } from '../boost.js';
import { AGENT_REWARD_REASONS, MAX_REWARD_COINS, MAX_REWARD_GIFTS, MAX_TRANSFER_COINS, normalizeRewardNote, normalizeRewardReason, publicAgentTransfer, publicGiftGrant, resolveAccountBadge, resolveAgentRewardsEnabled } from '../agentRewards.js';
import { assertCanChangeUserStatus, assertCanResolveReport, normalizeModerationResolution, BAN_OR_SUSPEND_ACTIONS, statusForModerationAction } from '../adminAuthority.js';
import { resolveSubscriptionPlan } from '../subscriptions.js';
import { MAX_PRIMARY_CUT_PERCENT, COINS_PER_USD, MIN_PAYOUT_COINS, giftIdBelongsToMedia, PAYOUT_HOLD_MS, resolveSettlementHoldMs, resolvePayoutHoldMs, normalizePayoutHoldHours, MAX_BROADCAST_SESSION_SECONDS, MAX_SESSION_JOINS, MAX_GIFT_FEED_LIMIT, MAX_GIFT_FEED_PAGE, TOP_GIFTS_IN_STREAM_TOTALS, GIFT_EVENT_PUBLIC_SQL, BADGE_ADMIN_USERS_LIMIT, DEFAULT_BADGE_LEVELS, validateBadgeLevels, computeBadgeLevel, badgeProgress, sanitizePhoneNumber, DAILY_BONUS_COINS, DAILY_CLAIM_COOLDOWN_MS, AGE_VERIFICATION_RESUBMIT_COOLDOWN_MS, AGE_CORRECTION_MAX_ATTEMPTS_PER_WINDOW, AGE_CORRECTION_WINDOW_MS, AGE_PROVIDER_MAX_ATTEMPTS_PER_WINDOW, AGE_PROVIDER_ATTEMPT_WINDOW_MS, AGE_PROVIDER_MAX_ATTEMPTS_PER_DAY, AGE_PROVIDER_ATTEMPT_DAY_MS, startOfUtcDay, DAILY_FREE_REWARD_CAP_COINS, FIRST_PURCHASE_BONUS_MAX_COINS, resolveRankGiftDiscountEnabled, resolveAgenciesEnabled, resolveFirstPurchaseBonusPercent, ALLOWED_CLIENT_SPEND_ENTRY_TYPES, SERVER_ONLY_SPEND_ENTRY_TYPES, MAX_PAID_MEDIA_COINS, shapeLeaderboardEntry, shapeLeaderboardResponse, clampLeaderboardLimit, SERVER_MISSION_CATALOG, DEFAULT_ECONOMY_CONFIG, normalizeGiftFeedCursor, generateReferralCode, hashDeviceId, requireDeviceHash, computeExactAgeFromDob, REPORT_THRESHOLD_BAN, VALID_USER_STATUSES, VALID_ADMIN_ROLES, resolveAdminRoleSync, assertAccountActive, assertGiftRecipientEligible, assertAdultVerified, normalizeMinPlatformPercent, validateCommissionPair, computeRevenueSplit, agentRateCeiling, readPrimaryCutPercent, splitAgentShare, sanitizeSpendDescription, SAFETY_CASE_STEPS, isChildSafetyReport, cleanSafetyReference, payoutTerms, resolveIapAmount, assertActionAppliesToReport, assertSamePayoutAttempt, MAX_OPEN_AGENCY_INVITES, resolveAgencyInviteTtlMs, isLegacyMintedUid, normalizeInvitePhone, normalizeInviteEmail, normalizeInviteContact, normalizeInviteRate, publicAgencyInvite } from './ledgerRules.js';
import { roleAuditSnapshot, sameConfigValue, isSystemReviewer, ageCooldownSentence, ageRateLimitedSentence, ageCorrectionLimitedSentence, coinTransferDebits, mediaRecoveryCharges, groupPaidMediaCharges, isProfileHiddenFrom, PLATFORM_TREASURY_UID, PAID_MEDIA_RECOVERY_LIST_LIMIT, moneyAccountReadOnly } from './sharedLedgerHelpers.js'; import { createPlatformRevenueSnapshot } from '../platformRevenueSnapshot.js';
import { CREATOR_LEADERBOARD_SQL, readLeaderboardSnapshot, resolveLeaderboardSnapshotConfig } from '../leaderboardSnapshot.js';

export class PostgresLedgerStore {
  constructor({
    pool,
    nowProvider = () => Date.now(),
    env = process.env,
    payoutHoldMs = PAYOUT_HOLD_MS,
    ageVerificationProvider = null
  }) {
    this.mode = 'postgres';
    this.pool = pool;
    this.env = env;
    this.now = nowProvider;
    this.payoutHoldMs = payoutHoldMs;
    this.settlementHoldMs = resolveSettlementHoldMs(env);
    this.ageVerificationProvider = ageVerificationProvider;
    this.firstPurchaseBonusPercent = resolveFirstPurchaseBonusPercent(env);
    this.rankGiftDiscountEnabled = resolveRankGiftDiscountEnabled(env);
    this.refundPolicy = paidMediaRefundPolicy(env);
    // The leaderboard's scheduled snapshot (src/leaderboardSnapshot.js). Off unless
    // LEADERBOARD_SNAPSHOT_ENABLED is set, and off means the read path is the query this class
    // has always run.
    this.leaderboardSnapshot = resolveLeaderboardSnapshotConfig(env);
    this.leaderboardSnapshotFallbackNotedAtMs = 0;
  }

  async init() {
    const migrations = await runMigrations(this.pool, { requireTreasuryRow: this._moneyReadOnlyEnsure() }); // the treasury row every charge credits; see assertTreasuryRow in migrator.js
    return { ok: true, mode: this.mode, migrations, platformRevenueSnapshot: this._startPlatformRevenueSnapshot() };
  }

  async _withTx(fn) {
    // A deadlock or serialization failure rolls the transaction back cleanly, so the whole
    // body can run again. Without this, a busy ledger surfaces 40P01 straight to the app.
    return withPgRetry(() => this._withTxOnce(fn), {
      retries: 2,
      delayMs: 20, retryLockTimeouts: String(this.env?.LEDGER_RETRY_LOCK_TIMEOUT ?? '').trim().toLowerCase() === 'true', // off by default; see LOCK_TIMEOUT_PG_CODE in pgResilience.js for what a retry does and does not buy
      onRetry: (err, attempt) => {
        if (this.env?.NODE_ENV !== 'test') {
          console.warn(`[ledger] retrying transaction after ${err?.code || 'error'} (attempt ${attempt})`);
        }
      }
    });
  }

  /**
   * A read that needs no transaction.
   *
   * BEGIN/COMMIT around a single SELECT costs a round trip, holds a transaction id, and - the part
   * that matters at the concurrency this platform is sized for - keeps the connection checked out of
   * the pool for the whole round trip instead of returning it between statements. At the 1,000
   * concurrent calls the capacity target names, that is the difference between a pool of 20 serving
   * the read traffic and a pool of 20 queueing it.
   *
   * It runs on a checked-out client so the `_...Tx` helpers it reuses see exactly the interface they
   * already expect. Anything that writes, locks a row, or reads more than one statement that must
   * agree with itself stays on _withTx.
   */
  async _read(fn) {
    const client = await this.pool.connect();
    try {
      return await fn(client);
    } finally {
      client.release();
    }
  }

  async _withTxOnce(fn) {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * Serialises two calls that carry the same idempotency key. Without it both read "not done yet",
   * and the loser of the race hits the unique index: the debit still happens once, but the caller
   * gets a raw 23505 (a 500) instead of the original result.
   */
  async _lockIdempotencyKeyTx(client, key) {
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [String(key)]);
  }

  async _ensureUserTx(client, { uid, displayName = '', email = '', phoneNumber = '', phoneVerified = false, emailVerified = false }) {
    const safeUid = String(uid || '').trim();
    if (!safeUid) throw new CallEngineError('INVALID_UID', 'معرف المستخدم مطلوب', 400);
    const isTreasury = safeUid === PLATFORM_TREASURY_UID;
    // A rename has to reach the record: this was first-write-wins, so every screen that reads the
    // name kept the one from the first sync. $8 is the name this call actually supplied, and a blank
    // one never overwrites a real name - the insert still falls back to the default for a new row.
    const providedName = isTreasury ? 'خزينة المنصة' : String(displayName || '').trim();
    // `xmax = 0` is true only for a row this statement inserted: an upsert that hit an existing row
    // reports the id of the transaction that last wrote it, which is never 0. That is the honest
    // answer to "did this call create the account", and the memory ledger reports the same fact from
    // its own map, so the two implementations agree because both are right
    // (docs/PRODUCT_ANALYTICS.md, `signup_completed`). It is null on the read-only path below, where
    // the DO UPDATE can match nothing, and null is read as "not created".
    const upsert = await client.query(
      `INSERT INTO users (uid, display_name, email, email_verified, phone_number, phone_verified, referral_code, is_admin, admin_role)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       ON CONFLICT (uid) DO UPDATE SET
         display_name = CASE WHEN users.deleted_at IS NOT NULL THEN users.display_name WHEN $10 <> '' THEN EXCLUDED.display_name ELSE users.display_name END,
         -- An empty email in the request means "not supplied", not "erase the address": the account
         -- gate and the money routes call this with a uid and nothing else, so without this branch
         -- every one of those calls set email to '' on a user who has one (with email_verified still
         -- true). The phone case below always had the guard; this one did not.
         email = CASE WHEN users.deleted_at IS NOT NULL THEN users.email WHEN EXCLUDED.email = '' THEN users.email WHEN EXCLUDED.email <> users.email THEN EXCLUDED.email ELSE users.email END,
         -- The same rule as contactVerification.js, in SQL: a different value carries the incoming
         -- flag, the same value keeps the verified one it already had, and a deleted account keeps
         -- what it has.
         email_verified = CASE
           WHEN users.deleted_at IS NOT NULL THEN users.email_verified
           WHEN EXCLUDED.email = '' THEN users.email_verified
           WHEN EXCLUDED.email <> users.email THEN EXCLUDED.email_verified
           ELSE (users.email_verified OR EXCLUDED.email_verified) END,
         phone_number = CASE WHEN users.deleted_at IS NOT NULL THEN users.phone_number WHEN EXCLUDED.phone_number <> '' THEN EXCLUDED.phone_number ELSE users.phone_number END,
         phone_verified = CASE
           WHEN users.deleted_at IS NOT NULL THEN users.phone_verified
           WHEN EXCLUDED.phone_number = '' THEN users.phone_verified
           WHEN EXCLUDED.phone_number <> users.phone_number THEN EXCLUDED.phone_verified
           ELSE (users.phone_verified OR EXCLUDED.phone_verified) END,
         updated_at = NOW()${this._moneyReadOnlyEnsure() ? `
       WHERE users.display_name IS DISTINCT FROM EXCLUDED.display_name
          OR users.email IS DISTINCT FROM EXCLUDED.email
          OR users.email_verified IS DISTINCT FROM EXCLUDED.email_verified
          OR users.phone_number IS DISTINCT FROM EXCLUDED.phone_number
          OR users.phone_verified IS DISTINCT FROM EXCLUDED.phone_verified` : ''}
       RETURNING (xmax = 0) AS inserted`,
      [
        safeUid,
        providedName || 'مستخدم HUH',
        email || '',
        Boolean(emailVerified && email),
        sanitizePhoneNumber(phoneNumber),
        Boolean(phoneVerified && sanitizePhoneNumber(phoneNumber)),
        generateReferralCode(safeUid),
        isTreasury,
        isTreasury ? 'SUPER_ADMIN' : 'NONE',
        providedName
      ]
    );
    await client.query(
      `INSERT INTO wallet_accounts (uid) VALUES ($1) ON CONFLICT (uid) DO NOTHING`,
      [safeUid]
    );
    const userRes = await client.query(`SELECT * FROM users WHERE uid = $1 FOR UPDATE`, [safeUid]);
    const walletRes = await client.query(`SELECT * FROM wallet_accounts WHERE uid = $1 FOR UPDATE`, [safeUid]);
    const created = upsert.rows[0]?.inserted === true;
    return { user: this._mapUser(userRes.rows[0]), wallet: this._mapWallet(walletRes.rows[0]), created };
  }

  /**
   * Whether a charge may only read the rows it touches, or may still create them.
   *
   * `MONEY_ACCOUNT_READONLY`, off by default. A money route never creates accounts, and any account a
   * charge touches must already exist: minting a user row while holding money locks was the bug, not a
   * feature. The account gate (`accountGate.js`) is what creates a row, once, on a user's first request,
   * and it runs before the money transaction begins; inside the transaction there is nothing left to
   * create.
   */
  _moneyReadOnlyEnsure() {
    // One parse for the charge and for the boot check: sharedLedgerHelpers.moneyAccountReadOnly.
    return moneyAccountReadOnly(this.env);
  }

  /**
   * The rows a charge needs, read and locked, with nothing written.
   *
   * The same two locks in the same order as `_ensureUserTx`, so a transaction that uses this cannot
   * deadlock against one that uses the old path: only the two INSERTs are gone. The result is memoised
   * on the client, which is one connection inside one transaction, so ensuring the same uid twice in a
   * transaction costs one read.
   */
  async _requireUserTx(client, { uid }) {
    const safeUid = String(uid || '').trim();
    if (!safeUid) throw new CallEngineError('INVALID_UID', 'معرف المستخدم مطلوب', 400);
    const cache = client.__requiredUsers || (client.__requiredUsers = new Map());
    if (cache.has(safeUid)) return cache.get(safeUid);
    const userRes = await client.query(`SELECT * FROM users WHERE uid = $1 FOR UPDATE`, [safeUid]);
    if (userRes.rowCount === 0) {
      throw new CallEngineError('ACCOUNT_NOT_FOUND', 'لا يوجد حساب لهذا المستخدم، والعملية المالية لا تنشئ حساباً.', 409);
    }
    const walletRes = await client.query(`SELECT * FROM wallet_accounts WHERE uid = $1 FOR UPDATE`, [safeUid]);
    if (walletRes.rowCount === 0) {
      throw new CallEngineError('WALLET_NOT_FOUND', 'لا توجد محفظة لهذا الحساب، والعملية المالية لا تنشئ محفظة.', 409);
    }
    const out = { user: this._mapUser(userRes.rows[0]), wallet: this._mapWallet(walletRes.rows[0]) };
    cache.set(safeUid, out);
    return out;
  }

  /** The ensure a money transaction uses: a read when the flag is on, the old upsert when it is off. */
  _moneyEnsure(c, args) {
    return this._moneyReadOnlyEnsure() ? this._requireUserTx(c, args) : this._ensureUserTx(c, args);
  }

  async _getEconomyConfigTx(client) {
    const res = await client.query(`SELECT * FROM economy_config WHERE id = 1`);
    if (res.rowCount === 0) {
      return {
        ...DEFAULT_ECONOMY_CONFIG,
        payoutHoldHours: Math.round(resolvePayoutHoldMs({ env: this.env }) / 3600000),
        payoutHoldHoursOverride: null
      };
    }
    const r = res.rows[0];
    return {
      hostCommissionPercent: Number(r.host_commission_percent ?? DEFAULT_ECONOMY_CONFIG.hostCommissionPercent),
      agentCommissionPercent: Number(r.agent_commission_percent ?? DEFAULT_ECONOMY_CONFIG.agentCommissionPercent),
      platformCommissionPercent: Number(r.platform_commission_percent ?? DEFAULT_ECONOMY_CONFIG.platformCommissionPercent),
      // The published floor is the enforced one: a row below the code's floor (written before
      // migration 019's CHECK, or by an edit that predates it) reads as the floor.
      minPlatformPercent: normalizeMinPlatformPercent(r.min_platform_percent),
      coinsPerUsd: Number(r.coins_per_usd ?? COINS_PER_USD),
      // Nullable, and null is the answer when the operator has not priced the option yet.
      coinTransferCoinsPerUsd: r.coin_transfer_coins_per_usd === null || r.coin_transfer_coins_per_usd === undefined
        ? null
        : Number(r.coin_transfer_coins_per_usd),
      minPayoutCoins: Number(r.min_payout_coins ?? MIN_PAYOUT_COINS),
      // The settlement hold. `payout_hold_hours` is the operator's setting; a row that has never
      // carried one holds NULL (migration 018 drops the 24 default) and the hold falls back to
      // PAYOUT_SETTLEMENT_HOLD_HOURS. The published number is the one the money path applies.
      payoutHoldHoursOverride: r.payout_hold_hours === undefined || r.payout_hold_hours === null
        ? null
        : Number(r.payout_hold_hours),
      payoutHoldHours: Math.round(resolvePayoutHoldMs({ overrideHours: r.payout_hold_hours, env: this.env }) / 3600000),
      dailyFreeRewardCapCoins: Number(r.daily_free_reward_cap_coins ?? DAILY_FREE_REWARD_CAP_COINS)
    };
  }

  async _creditPlatformRevenueTx(client, { amount, idempotencyKey, referenceId = null, description, metadata = {}, allowNegative = false }) {
    // See _creditPlatformRevenueSync: a reversal has to move the number the other way.
    if (amount === 0 || (amount < 0 && !allowNegative)) return null;
    const flag = String(this.env?.PLATFORM_REVENUE_SNAPSHOT_ENABLED ?? '').trim().toLowerCase();
    // With PLATFORM_REVENUE_SNAPSHOT_ENABLED the charge stops touching the treasury row: it cannot
    // know the running total without the lock it is dropping, so it records NULL and the total is
    // materialised from the ledger (platformRevenueSnapshot.js).
    if (flag === 'true' || flag === '1') {
      await client.query(`INSERT INTO ledger_entries (entry_uuid, uid, entry_type, bucket, delta, balance_after, idempotency_key, reference_id, description, metadata, created_at)
         VALUES ($1,$2,'PLATFORM_REVENUE','PLATFORM_REVENUE',$3,NULL,$4,$5,$6,$7, to_timestamp($8::double precision/1000)) ON CONFLICT (idempotency_key) DO NOTHING`,
        [crypto.randomUUID(), PLATFORM_TREASURY_UID, amount, idempotencyKey, referenceId, description, JSON.stringify(metadata), this.now()]
      );
      return null;
    }
    // The treasury is a single row every charge touches, so it is the last row to rewrite per gift.
    const { wallet: platWallet } = await this._moneyEnsure(client, { uid: PLATFORM_TREASURY_UID });
    const nextBalance = Number(platWallet.platformRevenueCoins || 0) + Number(amount);
    // The ledger row is the record of the move, so the balance moves only when a row was actually
    // inserted. Moving first meant a repeated key credited the treasury again while the ledger
    // kept one row: the drift was invisible until a reconciliation ran.
    const ins = await client.query(
      `INSERT INTO ledger_entries (entry_uuid, uid, entry_type, bucket, delta, balance_after, idempotency_key, reference_id, description, metadata, created_at)
       VALUES ($1,$2,'PLATFORM_REVENUE','PLATFORM_REVENUE',$3,$4,$5,$6,$7,$8, to_timestamp($9::double precision/1000))
       ON CONFLICT (idempotency_key) DO NOTHING
       RETURNING entry_uuid`,
      [crypto.randomUUID(), PLATFORM_TREASURY_UID, amount, nextBalance, idempotencyKey, referenceId, description, JSON.stringify(metadata), this.now()]
    );
    if (ins.rowCount === 0) return Number(platWallet.platformRevenueCoins || 0);
    const upd = await client.query(`UPDATE wallet_accounts SET platform_revenue_coins = platform_revenue_coins + $1, updated_at = NOW() WHERE uid = $2 RETURNING *`, [amount, PLATFORM_TREASURY_UID]);
    return Number(upd.rows[0].platform_revenue_coins);
  }

  async _recordActivityTx(client, { uid, activityType, count = 1 }) {
    const dayKey = new Date(this.now()).toISOString().slice(0, 10);
    const res = await client.query(
      `INSERT INTO daily_activity_counters (uid, day_key, activity_type, activity_count)
       VALUES ($1,$2,$3,$4)
       ON CONFLICT (uid, day_key, activity_type) DO UPDATE SET
         activity_count = daily_activity_counters.activity_count + EXCLUDED.activity_count,
         updated_at = NOW()
       RETURNING activity_count`,
      [uid, dayKey, activityType, Number(count || 1)]
    );
    return Number(res.rows[0]?.activity_count || count);
  }

  _mapUser(r) {
    const adminRole = resolveAdminRoleSync(r.admin_role);
    return {
      uid: r.uid,
      displayName: r.display_name,
      email: r.email,
      // Written at sign-out; the gate refuses a token whose auth_time is older than this.
      sessionsValidAfterMs: Number(r.sessions_valid_after_ms || 0),
      emailVerified: r.email_verified === true,
      // The send-coins switch, read from the account row and never from a request.
      coinTransferEnabled: r.coin_transfer_enabled === true,
      phoneNumber: r.phone_number || '',
      phoneVerified: r.phone_verified === true,
      photoUrl: r.photo_url,
      bio: r.bio,
      country: r.country,
      countryCode: r.country_code,
      gender: r.gender,
      dob: r.dob,
      ageYears: Number(r.age_years || 0),
      ageVerified: Boolean(r.age_verified),
      ageVerificationStatus: r.age_verification_status,
      // Derived from the resolved role only: a legacy row whose is_admin is true and whose role is
      // NONE produced an object whose boolean said admin and whose role said none.
      isAdmin: adminRole !== 'NONE', adminPermissions: Array.isArray(r.admin_permissions) ? r.admin_permissions : null, // net-zero line: this file is cited by address, so a new line here would move every citation below it
      adminRole,
      // Deletion only sets `deleted_at`: `users.status` is CHECK (ACTIVE, SUSPENDED, BANNED), so a
      // deleted account read ACTIVE from here while the Firestore document said DELETED, and every
      // consumer of this field - the revocation retry, the admin screens, the client gate - was told
      // the account was fine. The flag is the record and the status is derived from it, so the two
      // cannot disagree and no migration has to rewrite a row.
      status: r.deleted_at ? 'DELETED' : (r.status || 'ACTIVE'),
      statusReason: r.status_reason || null,
      accessRevokePendingMs: r.access_revoke_pending_ms == null ? null : Number(r.access_revoke_pending_ms),
      statusUpdatedAtMs: r.status_updated_at ? Number(r.status_updated_at) : null,
      statusUpdatedBy: r.status_updated_by || null,
      underageLockPendingMs: r.underage_lock_pending_ms == null ? null : Number(r.underage_lock_pending_ms),
      underageLocked: Boolean(r.underage_locked),
      underageLockedReason: r.underage_locked_reason || null,
      underageLockedAtMs: r.underage_locked_at ? Number(r.underage_locked_at) : null,
      isAgent: Boolean(r.is_agent),
      isHost: Boolean(r.is_host),
      hostStatus: r.host_status,
      agentCommissionPercent: Number(r.agent_commission_percent ?? 20),
      primaryCutPercent: readPrimaryCutPercent(r.primary_cut_percent),
      hostCommissionPercent: Number(r.host_commission_percent ?? 50),
      agencyId: r.agency_id || '',
      agencyName: r.agency_name || '',
      subAgentUid: r.sub_agent_uid || null,
      referralCode: r.referral_code || '',
      profileVisibility: r.profile_visibility || 'PUBLIC',
      directMessagePermission: r.direct_message_permission || 'EVERYONE',
      acceptedTermsAt: r.accepted_terms_at ? Number(r.accepted_terms_at) : null,
      acceptedPrivacyAt: r.accepted_privacy_at ? Number(r.accepted_privacy_at) : null,
      updatedAtMs: r.updated_at ? new Date(r.updated_at).getTime() : null,
      deletedAt: r.deleted_at ? Number(r.deleted_at) : null
    };
  }

  _mapWallet(r) {
    return {
      uid: r.uid,
      pointsBalance: Number(r.points_balance),
      debtCoins: Number(r.debt_coins || 0),
      heldCoins: Number(r.held_coins || 0),
      hostEarningsCoins: Number(r.host_earnings_coins),
      subAgentsEarningsCoins: Number(r.sub_agents_earnings_coins),
      // Provenance subsets (migration 021). The part of each balance that came from free coins, and
      // the part of each earnings bucket a payout may draw. Zero until step 1b starts writing them.
      freeCoinsRemaining: Number(r.free_coins_remaining || 0),
      hostEarningsWithdrawableCoins: Number(r.host_earnings_withdrawable_coins || 0),
      subAgentsEarningsWithdrawableCoins: Number(r.sub_agents_earnings_withdrawable_coins || 0),
      reservedPayoutCoins: Number(r.reserved_payout_coins),
      platformRevenueCoins: Number(r.platform_revenue_coins || 0),
      totalAccumulatedPoints: Number(r.total_accumulated_points),
      totalPointsSpent: Number(r.total_points_spent),
      lastDailyClaimMs: Number(r.last_daily_claim_ms)
    };
  }

  _mapHold(r) {
    return {
      holdId: r.hold_id,
      uid: r.uid,
      purpose: r.purpose,
      referenceId: r.reference_id || null,
      amountCoins: Number(r.amount_coins),
      freeCoinsHeld: Number(r.free_coins_held || 0),
      capturedCoins: Number(r.captured_coins || 0),
      releasedCoins: Number(r.released_coins || 0),
      status: r.status,
      idempotencyKey: r.idempotency_key,
      createdAtMs: r.created_at ? new Date(r.created_at).getTime() : this.now(),
      settledAtMs: r.settled_at ? new Date(r.settled_at).getTime() : null
    };
  }

  _mapAgeVerification(r) {
    return {
      uid: r.uid,
      displayName: r.display_name || '',
      email: r.email || '',
      dob: r.dob,
      ageYears: Number(r.age_years || 0),
      status: r.status,
      reviewerUid: r.reviewer_uid || null,
      approvedByUid: r.approved_by || null,
      rejectionReason: r.rejection_reason || null,
      acceptedTermsAt: r.accepted_terms_at ? Number(r.accepted_terms_at) : null,
      acceptedPrivacyAt: r.accepted_privacy_at ? Number(r.accepted_privacy_at) : null,
      submittedAtMs: r.submitted_at ? new Date(r.submitted_at).getTime() : this.now(),
      reviewedAtMs: r.reviewed_at ? new Date(r.reviewed_at).getTime() : null
    };
  }

  _mapPayoutRequest(r) {
    return {
      id: r.id,
      uid: r.uid,
      // True when the requester's account is deleted. Only the queries that join users carry the
      // column; everywhere else the flag is false rather than absent, so a caller can read it.
      // Three states, not two. A query that did not join users has no deleted_at column at all, and
      // reporting false there would tell a reviewer "live account" about a row nobody looked up.
      // null means "not looked up", false means "looked up, live", true means deleted.
      accountDeleted: Object.prototype.hasOwnProperty.call(r, 'deleted_at') ? Boolean(r.deleted_at) : null,
      displayName: r.display_name || '',
      amountCoins: Number(r.amount_coins),
      freeCoinsHeld: Number(r.free_coins_held || 0),
      usdEquivalentCents: Number(r.usd_equivalent_cents),
      payoutMethod: r.payout_method,
      fromSubAgentsCoins: Number(r.from_sub_agents_coins || 0),
      fromHostCoins: Number(r.from_host_coins || 0),
      earliestReviewAtMs: r.earliest_review_at ? new Date(r.earliest_review_at).getTime() : (this.now() + this.payoutHoldMs),
      status: r.status,
      reviewerUid: r.reviewer_uid || null,
      // approved_by is recorded on the row and this mapper dropped it, so the admin row shape
      // depended on which store was live. A recorded fact is returned, not filtered by the view.
      approvedByUid: r.approved_by || null,
      reviewerNote: r.reviewer_note || null,
      paymentReference: r.payment_reference || null,
      createdAtMs: r.created_at ? new Date(r.created_at).getTime() : this.now(),
      reviewedAtMs: r.reviewed_at ? new Date(r.reviewed_at).getTime() : null,
      cancelledAtMs: r.cancelled_at ? new Date(r.cancelled_at).getTime() : null,
      refundAdjustments: Array.isArray(r.refund_adjustments) ? r.refund_adjustments : []
    };
  }

  _mapModerationReport(r) {
    return {
      id: r.id,
      reportType: r.report_type,
      targetUserId: r.target_user_id || null,
      streamId: r.stream_id || null,
      chatId: r.chat_id || null,
      messageId: r.message_id || null,
      reporterUid: r.reporter_uid,
      reason: r.reason,
      details: r.details || '',
      lowTrust: r.low_trust === true,
      // Whether this row counts toward the automatic ban, and why not when it does not.
      countsTowardBan: r.counts_toward_ban === true,
      trustEvidence: r.trust_evidence || null,
      status: r.status,
      actionTaken: r.action_taken || null,
      reviewerUid: r.reviewer_uid || null,
      createdAtMs: r.created_at ? new Date(r.created_at).getTime() : this.now(),
      reviewedAtMs: r.reviewed_at ? new Date(r.reviewed_at).getTime() : null,
      priority: r.priority || 'NORMAL',
      contentHiddenAtMs: r.content_hidden_at ? new Date(r.content_hidden_at).getTime() : null,
      evidenceNotedAtMs: r.evidence_noted_at ? new Date(r.evidence_noted_at).getTime() : null,
      externalReportRef: r.external_report_ref || null,
      externalReportedAtMs: r.external_reported_at ? new Date(r.external_reported_at).getTime() : null
    };
  }

  async recordServerActivity({ uid, activityType, count = 1 }) {
    return this._withTx(async (c) => {
      // The counter row has a foreign key to the account, so the account exists on every call that
      // reaches this line except the first one for a brand-new uid. `_ensureUserTx` answered that by
      // upserting the user, creating a wallet and taking two row locks on every completed match and
      // call - four statements to increment a counter, and two of them locks that queue behind a
      // charge on the same account. One existence check is the whole cost in the common case, and
      // the creating path stays for the case it was written for.
      const exists = await c.query(`SELECT 1 FROM users WHERE uid = $1`, [uid]);
      if (exists.rowCount === 0) await this._ensureUserTx(c, { uid });
      const countToday = await this._recordActivityTx(c, { uid, activityType, count });
      return { uid, activityType, countToday };
    });
  }

  async getEconomyConfig() {
    // A read: no transaction (see _read).
    return this._read((c) => this._getEconomyConfigTx(c));
  }
  // ---------------------------------------------------------------------------
  // Paid gift catalog, gift feed and account ranks (Postgres store)
  // ---------------------------------------------------------------------------

  async _loadGiftCatalogTx(c) {
    const res = await c.query(
      `SELECT gift_id, name_ar, name_en, emoji, coins_cost, tier, animation_key, sound_key, sort_order, is_active
       FROM gift_catalog ORDER BY sort_order, gift_id`
    );
    const map = new Map();
    for (const r of res.rows) {
      map.set(r.gift_id, {
        giftId: r.gift_id,
        name: r.name_ar,
        nameEn: r.name_en || '',
        emoji: r.emoji || '',
        coinsCost: Number(r.coins_cost),
        tier: r.tier,
        animationKey: r.animation_key || '',
        soundKey: r.sound_key || '',
        sortOrder: Number(r.sort_order) || 0,
        isActive: Boolean(r.is_active)
      });
    }
    // A database without the seed rows still has to be able to price a gift.
    if (map.size === 0) for (const g of DEFAULT_GIFT_CATALOG) map.set(g.giftId, { ...g });
    return map;
  }

  async _giftCatalogTx(c) {
    // Read on every use, inside the caller's own transaction. The catalog is admin-edited data, and a
    // copy memoized on the instance meant a second instance kept pricing gifts from the catalog it
    // loaded at boot: an admin raised a gift to 300 in one process and the other went on selling it
    // at 250 until it restarted. One small indexed SELECT per read is the price of being right across
    // instances, and the table is a few dozen rows.
    return this._loadGiftCatalogTx(c);
  }

  async _resolveGiftForPriceTx(c, { giftId, coinsCost, allowMediaUnlock = false }) {
    if (allowMediaUnlock && String(giftId || '').trim().startsWith('media_')) {
      const price = Number(coinsCost);
      if (!Number.isInteger(price) || price <= 0 || price > MAX_PAID_MEDIA_COINS) {
        throw new CallEngineError('INVALID_MEDIA_PRICE', 'سعر فتح المحتوى المدفوع غير صالح', 400);
      }
      return { giftId: String(giftId).trim(), name: 'فتح محتوى خاص 🔓', coinsCost: price };
    }
    const catalog = await this._giftCatalogTx(c);
    const resolved = resolveGiftPrice(catalog, { giftId, coinsCost });
    if (resolved.error === 'UNKNOWN_GIFT_ID') {
      throw new CallEngineError('UNKNOWN_GIFT_ID', 'معرف الهدية غير معتمد في كتالوج الخادم', 400);
    }
    if (resolved.error === 'GIFT_UNAVAILABLE') {
      throw new CallEngineError('GIFT_UNAVAILABLE', 'هذه الهدية غير متاحة حالياً', 400);
    }
    if (resolved.error === 'GIFT_PRICE_MISMATCH') {
      throw new CallEngineError('GIFT_PRICE_MISMATCH', 'سعر الهدية لا يطابق السعر الرسمي المعتمد على الخادم', 400, {
        expectedCoinsCost: resolved.expectedCoinsCost,
        receivedCoinsCost: resolved.receivedCoinsCost
      });
    }
    return resolved.gift;
  }

  async getGiftCatalog({ includeInactive = false, discountPercent = 0 } = {}) {
    return this._withTx(async (c) => {
      const catalog = await this._giftCatalogTx(c);
      const gifts = Array.from(catalog.values())
        .filter((g) => includeInactive || g.isActive !== false)
        .sort((a, b) => (a.sortOrder || 0) - (b.sortOrder || 0) || a.giftId.localeCompare(b.giftId));
      if (includeInactive) return gifts.map((g) => ({ ...g }));
      // `coinsCost` stays the list price; `userCoinsCost` is what this caller is charged, from
      // the same function the send path charges with.
      return gifts.map((g) => ({
        ...publicGiftView(g),
        userCoinsCost: giftPriceForUser({ listCoinsCost: g.coinsCost, discountPercent })
      }));
    });
  }

  async getGiftDiscountPercent(uid) {
    // Two reads that do not have to agree with each other to be useful: a tier that changes between
    // them changes a discount by one step, and the price still comes from the server.
    return this._read((c) => this._giftDiscountPercentTx(c, uid));
  }

  async replaceGiftCatalog(entries, { actorUid = 'system' } = {}) {
    const normalized = normalizeGiftCatalog(entries);
    return this._withTx(async (c) => {
      // Serialize replaces against each other. The DELETE below only takes row locks on rows that
      // exist, so on an empty catalog two concurrent replaces both reach the INSERT and the second
      // one dies on the primary key (23505) instead of writing the other catalog. A table lock is
      // the guarantee the reader is promised: one of the two saves, never a mixture and never a
      // rejection. EXCLUSIVE still lets plain SELECTs read the catalog while a replace runs.
      await c.query('LOCK TABLE gift_catalog IN EXCLUSIVE MODE');
      // Read what is about to be deleted inside the same transaction, so the audit row can name the
      // ids this replace removes and how many past gifts point at each of them.
      const kept = new Set(normalized.map((g) => g.giftId));
      const existing = await c.query('SELECT gift_id FROM gift_catalog');
      const removedGiftIds = existing.rows.map((r) => r.gift_id).filter((id) => !kept.has(id)).sort();
      const removedGiftEventCounts = {};
      for (const id of removedGiftIds) removedGiftEventCounts[id] = 0;
      if (removedGiftIds.length > 0) {
        const counts = await c.query(
          `SELECT gift_id, COUNT(*)::int AS n FROM gift_events WHERE gift_id = ANY($1::text[]) GROUP BY gift_id`,
          [removedGiftIds]
        );
        for (const row of counts.rows) removedGiftEventCounts[row.gift_id] = Number(row.n) || 0;
      }
      await c.query('DELETE FROM gift_catalog');
      for (const g of normalized) {
        await c.query(
          `INSERT INTO gift_catalog (gift_id, name_ar, name_en, emoji, coins_cost, tier, animation_key, sound_key, sort_order, is_active, updated_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
          [g.giftId, g.name, g.nameEn, g.emoji, g.coinsCost, g.tier, g.animationKey, g.soundKey, g.sortOrder, g.isActive, actorUid]
        );
      }
      await c.query(
        `INSERT INTO audit_logs (actor_uid, action, target_id, details) VALUES ($1,'GIFT_CATALOG_REPLACED','gift_catalog',$2)`,
        [actorUid, JSON.stringify({
          gifts: normalized.map((g) => ({ giftId: g.giftId, coinsCost: g.coinsCost, isActive: g.isActive })),
          removedGiftIds,
          removedGiftEventCounts
        })]
      );
      // No local copy to refresh: every read loads the rows, so there is nothing here that can go
      // stale against another instance.
      return normalized.map((g) => ({ ...g }));
    });
  }

  async listGiftFeedPage({ limit = 20, streamId = null, before = null } = {}) {
    const cursor = normalizeGiftFeedCursor(before);
    // A first page is bounded exactly as it was; a paging caller may ask for more.
    const safeLimit = Math.max(1, Math.min(cursor ? MAX_GIFT_FEED_PAGE : MAX_GIFT_FEED_LIMIT, Number(limit) || 20));
    const streamKey = String(streamId || '').trim() || null;
    return this._withTx(async (c) => {
      // One row over the page size, so the caller is told whether there is another page without a
      // second count query. The cursor compares the whole (created_at, id) key, the same key the
      // ORDER BY uses, so rows recorded in the same millisecond page cleanly.
      const res = await c.query(
        `SELECT id, sender_uid, sender_name, recipient_uid, recipient_name, gift_id, gift_name, coins_cost, stream_id, created_at
         FROM gift_events
         WHERE ${GIFT_EVENT_PUBLIC_SQL}
           AND ($1::text IS NULL OR stream_id = $1)
           AND ($2::bigint IS NULL OR (created_at, id) < (to_timestamp($2::double precision/1000), $3::text))
         ORDER BY created_at DESC, id DESC LIMIT $4`,
        [streamKey, cursor ? cursor.createdAtMs : null, cursor ? cursor.id : null, safeLimit + 1]
      );
      const gifts = res.rows.slice(0, safeLimit).map((r) => ({
        id: r.id,
        senderUid: r.sender_uid,
        senderName: r.sender_name,
        recipientUid: r.recipient_uid,
        recipientName: r.recipient_name,
        giftId: r.gift_id,
        giftName: r.gift_name,
        coinsCost: Number(r.coins_cost),
        streamId: r.stream_id,
        createdAtMs: new Date(r.created_at).getTime()
      }));
      const nextCursor = res.rows.length > gifts.length && gifts.length
        ? `${gifts[gifts.length - 1].createdAtMs}:${gifts[gifts.length - 1].id}`
        : null;
      return { gifts, nextCursor };
    });
  }

  async listGiftFeed({ limit = 20 } = {}) {
    const page = await this.listGiftFeedPage({ limit });
    return page.gifts;
  }

  /**
   * What a broadcast's gifts came to, read off `gift_events.stream_id` - the column every gift has
   * been filed against since the wallet route started resolving the live room, and which nothing
   * read back until now. The realtime engine's `diamondsReceived` is a display counter that starts
   * at zero on a restart and disappears with the room; this is the same question asked of the rows
   * the ledger wrote, so it survives both.
   */
  async getStreamGiftTotals({ streamId } = {}) {
    const key = String(streamId || '').trim();
    const empty = {
      streamId: key, complete: true, coinsTotal: 0, giftCount: 0, uniqueSenders: 0,
      firstGiftAtMs: null, lastGiftAtMs: null, topGifts: [], recipients: []
    };
    if (!key) return empty;
    return this._withTx(async (c) => {
      const [totals, top, recipients] = await Promise.all([
        c.query(
          `SELECT COALESCE(SUM(coins_cost), 0)::bigint AS coins_total,
                  COUNT(*)::int AS gift_count,
                  COUNT(DISTINCT sender_uid)::int AS unique_senders,
                  MIN(created_at) AS first_at,
                  MAX(created_at) AS last_at
             FROM gift_events WHERE ${GIFT_EVENT_PUBLIC_SQL} AND stream_id = $1`,
          [key]
        ),
        c.query(
          `SELECT gift_id,
                  (ARRAY_AGG(gift_name ORDER BY created_at DESC))[1] AS gift_name,
                  COUNT(*)::int AS gift_count,
                  COALESCE(SUM(coins_cost), 0)::bigint AS coins
             FROM gift_events WHERE ${GIFT_EVENT_PUBLIC_SQL} AND stream_id = $1
            GROUP BY gift_id
            ORDER BY coins DESC, gift_count DESC, gift_id ASC
            LIMIT $2`,
          [key, TOP_GIFTS_IN_STREAM_TOTALS]
        ),
        c.query(
          `SELECT recipient_uid,
                  (ARRAY_AGG(recipient_name ORDER BY created_at DESC))[1] AS recipient_name,
                  COUNT(*)::int AS gift_count,
                  COALESCE(SUM(coins_cost), 0)::bigint AS coins
             FROM gift_events WHERE ${GIFT_EVENT_PUBLIC_SQL} AND stream_id = $1
            GROUP BY recipient_uid
            ORDER BY coins DESC, recipient_uid ASC`,
          [key]
        )
      ]);
      const row = totals.rows[0] || {};
      return {
        streamId: key,
        // Always true here: this store reads the whole gift_events history, so the only store that can
        // answer with a partial total is the memory one, and it says so itself.
        complete: true,
        coinsTotal: Number(row.coins_total || 0),
        giftCount: Number(row.gift_count || 0),
        uniqueSenders: Number(row.unique_senders || 0),
        firstGiftAtMs: row.first_at ? new Date(row.first_at).getTime() : null,
        lastGiftAtMs: row.last_at ? new Date(row.last_at).getTime() : null,
        topGifts: top.rows.map((r) => ({
          giftId: r.gift_id,
          giftName: r.gift_name || '',
          count: Number(r.gift_count),
          coins: Number(r.coins)
        })),
        recipients: recipients.rows.map((r) => ({
          uid: r.recipient_uid,
          name: r.recipient_name || '',
          gifts: Number(r.gift_count),
          coins: Number(r.coins)
        }))
      };
    });
  }

  /** The host a recorded broadcast session belongs to, for a stream that is no longer live. */
  async getBroadcastSessionHost({ streamId } = {}) {
    const key = String(streamId || '').trim();
    if (!key) return null;
    return this._withTx(async (c) => {
      const res = await c.query(`SELECT host_uid FROM broadcast_sessions WHERE stream_id = $1`, [key]);
      return res.rows[0]?.host_uid || null;
    });
  }

  async getRankTiers() {
    return this._read((c) => this._getRankTiersTx(c));
  }

  /**
   * Read the tiers on a transaction the caller already holds. Calling getRankTiers() from inside a
   * transaction asks the pool for a second connection while the first is still checked out; with
   * concurrency at or above PG_POOL_MAX every slot is held by an outer transaction waiting for a
   * free one, and the pool deadlocks until the connect timeout (measured: 500s at 50 concurrent
   * requests with a pool of 20, clean at a pool of 100).
   */
  async _getRankTiersTx(c) {
    const res = await c.query(`SELECT tier, name_ar, name_en, min_score FROM rank_tiers ORDER BY min_score`);
    if (res.rows.length === 0) return DEFAULT_RANK_TIERS.map((t) => ({ ...t }));
    return res.rows.map((r) => ({ tier: r.tier, name: r.name_ar, nameEn: r.name_en || '', minScore: Number(r.min_score) }));
  }

  async setRankTiers(tiers, { actorUid = 'system' } = {}) {
    const normalized = validateRankTiers(tiers);
    return this._withTx(async (c) => {
      // Serialize replaces against each other, the same way replaceGiftCatalog does and for the same
      // reason: the DELETE only locks rows that exist, so two concurrent saves both reach the INSERT
      // and the second dies on the primary key (23505) instead of writing its catalog. An admin got a
      // refused save for saving at the same time as another admin. EXCLUSIVE still lets plain
      // SELECTs read the tiers while a replace runs.
      await c.query('LOCK TABLE rank_tiers IN EXCLUSIVE MODE');
      await c.query('DELETE FROM rank_tiers');
      for (const t of normalized) {
        await c.query(
          `INSERT INTO rank_tiers (tier, name_ar, name_en, min_score, updated_by) VALUES ($1,$2,$3,$4,$5)`,
          [t.tier, t.name, t.nameEn, t.minScore, actorUid]
        );
      }
      await c.query(
        `INSERT INTO audit_logs (actor_uid, action, target_id, details) VALUES ($1,'RANK_TIERS_REPLACED','rank_tiers',$2)`,
        [actorUid, JSON.stringify({ tiers: normalized.map((t) => ({ tier: t.tier, minScore: t.minScore })) })]
      );
      return normalized.map((t) => ({ ...t }));
    });
  }

  async _rankInputsTx(c, uid) {
    // purchasedCoins is money spent, not total_accumulated_points: that counter also carries every
    // free grant, so reading it let a never-paying account reach a paying tier and take the discount
    // off the host's and the platform's share. See _purchasedCoinsSync for the same rule in memory.
    const paidRes = await c.query(
      `SELECT
         COALESCE((SELECT SUM(coins_credited) FROM iap_transactions
                    WHERE uid = $1 AND NOT is_voided), 0)::bigint AS packs,
         COALESCE((SELECT SUM(g.coins_credited) FROM subscription_grants g
                    WHERE g.uid = $1
                      AND NOT EXISTS (SELECT 1 FROM ledger_entries e
                                       WHERE e.uid = $1
                                         AND e.idempotency_key = 'sub_clawback_' || g.grant_key)), 0)::bigint AS grants`,
      [uid]
    );
    const walletRes = await c.query(
      `SELECT total_accumulated_points, total_points_spent FROM wallet_accounts WHERE uid = $1`,
      [uid]
    );
    const activityRes = await c.query(
      `SELECT activity_type, COALESCE(SUM(activity_count), 0)::bigint AS total
       FROM daily_activity_counters WHERE uid = $1 GROUP BY activity_type`,
      [uid]
    );
    const counts = { GIFT_SENT: 0, GIFT_RECEIVED: 0, MATCH_COMPLETED: 0, STREAM_WATCHED: 0 };
    for (const row of activityRes.rows) {
      if (counts[row.activity_type] !== undefined) counts[row.activity_type] = Number(row.total);
    }
    return {
      purchasedCoins: Number(paidRes.rows[0]?.packs || 0) + Number(paidRes.rows[0]?.grants || 0),
      spentCoins: Number(walletRes.rows[0]?.total_points_spent || 0),
      giftsSent: counts.GIFT_SENT,
      giftsReceived: counts.GIFT_RECEIVED,
      callsCompleted: counts.MATCH_COMPLETED
    };
  }

  /** How much this account's rank takes off a gift price. 0 for the first tier. */
  async _giftDiscountPercentTx(c, uid) {
    if (!this.rankGiftDiscountEnabled) return 0;
    const inputs = await this._rankInputsTx(c, uid);
    const tiers = await this._getRankTiersTx(c);
    const score = computeRankScore(inputs, this.rankWeights || DEFAULT_RANK_WEIGHTS);
    const resolved = resolveRankTier(score, tiers);
    const index = tiers.findIndex((t) => t.tier === resolved.tier);
    return giftDiscountPercentForIndex(index);
  }

  async getUserRank(uid) {
    return this._withTx(async (c) => {
      const inputs = await this._rankInputsTx(c, uid);
      const tiers = await this._getRankTiersTx(c);
      const score = computeRankScore(inputs, this.rankWeights || DEFAULT_RANK_WEIGHTS);
      const resolved = resolveRankTier(score, tiers);
      const index = tiers.findIndex((t) => t.tier === resolved.tier);
      return {
        ...resolved,
        giftDiscountPercent: this.rankGiftDiscountEnabled ? giftDiscountPercentForIndex(index) : 0,
        inputs
      };
    });
  }

  /**
   * The creator leaderboard in one statement. The score is the same arithmetic as
   * `computeRankScore`, spelled out in SQL so the ordering and the positions are the database's
   * and a page does not depend on how many rows the process happens to hold. Only the page and
   * the viewer's own row come back, and the viewer's row comes back even when it is far outside
   * the page, so the card can say where the account stands.
   */
  async getCreatorLeaderboard({ limit, viewerUid = null } = {}) {
    const safeLimit = clampLeaderboardLimit(limit);
    return this._withTx(async (c) => {
      const tiers = await this._getRankTiersTx(c);
      // The snapshot path. LEADERBOARD_SNAPSHOT_ENABLED is on by default since 2026-12-22; the
      // aggregate below runs in the background once per interval (src/leaderboardSnapshot.js) and
      // this reads its table instead. Set the flag to false to serve the live query again. A missing, empty or stale snapshot is not served: the reason
      // is logged and the live query below answers, so a recompute that dies costs latency rather
      // than correctness.
      if (this.leaderboardSnapshot?.enabled) {
        const snapshot = await readLeaderboardSnapshot(c, {
          limit: safeLimit,
          viewerUid,
          maxAgeMs: this.leaderboardSnapshot.maxAgeMs,
          nowMs: this.now()
        });
        if (snapshot.ok) return this._shapeSnapshotBoard(snapshot, tiers, safeLimit);
        this._noteLeaderboardSnapshotFallback(snapshot);
      }
      const w = this.rankWeights || DEFAULT_RANK_WEIGHTS;
      // The statement is the one this method has always run, character for character: it lives in
      // src/leaderboardSnapshot.js as CREATOR_LEADERBOARD_SQL so a test can hold it still.
      const res = await c.query(
        CREATOR_LEADERBOARD_SQL,
        [
          Number(w.purchasedCoins) || 0,
          Number(w.spentCoins) || 0,
          Number(w.giftSent) || 0,
          Number(w.giftReceived) || 0,
          Number(w.callCompleted) || 0,
          RANK_LIMITS.maxScore,
          PLATFORM_TREASURY_UID,
          safeLimit,
          viewerUid || ''
        ]
      );
      const rows = res.rows || [];
      const totalRanked = rows.length ? Number(rows[0].total_ranked) || 0 : 0;
      const entries = [];
      let me = null;
      for (const row of rows) {
        const shaped = shapeLeaderboardEntry({
          uid: row.uid,
          displayName: row.display_name,
          countryCode: row.country_code,
          score: Number(row.score) || 0,
          position: Number(row.position) || 0
        }, tiers);
        if (shaped.position <= safeLimit) entries.push(shaped);
        if (viewerUid && row.uid === viewerUid) me = shaped;
      }
      return shapeLeaderboardResponse({ entries, totalRanked, me });
    });
  }

  /**
   * The snapshot's rows, shaped exactly as the live query's rows are.
   *
   * Same function, same tiers, same page rule: a row is in the page when its position is inside the
   * limit, and the caller's own row comes back beside the page when it is not. Anything else would
   * make the two paths disagree on a screen that is supposed to look identical either way.
   */
  _shapeSnapshotBoard(snapshot, tiers, safeLimit) {
    const entries = [];
    let me = null;
    for (const row of snapshot.rows || []) {
      const shaped = shapeLeaderboardEntry({
        uid: row.uid,
        displayName: row.display_name,
        countryCode: row.country_code,
        score: Number(row.score) || 0,
        position: Number(row.rank_position) || 0
      }, tiers);
      if (shaped.position <= safeLimit) entries.push(shaped);
    }
    if (snapshot.meRow) {
      me = shapeLeaderboardEntry({
        uid: snapshot.meRow.uid,
        displayName: snapshot.meRow.display_name,
        countryCode: snapshot.meRow.country_code,
        score: Number(snapshot.meRow.score) || 0,
        position: Number(snapshot.meRow.rank_position) || 0
      }, tiers);
    }
    return shapeLeaderboardResponse({ entries, totalRanked: snapshot.totalRanked, me });
  }

  /**
   * Say once a minute that the snapshot could not be served.
   *
   * The fallback is correct but slow, and a recompute that stops is exactly the failure a log has to
   * make visible. One line per request would bury it instead, so the note is rate limited; the first
   * one after a quiet minute is the one that matters.
   */
  _noteLeaderboardSnapshotFallback(snapshot) {
    const nowMs = this.now();
    if (nowMs - Number(this.leaderboardSnapshotFallbackNotedAtMs || 0) < 60_000) return;
    this.leaderboardSnapshotFallbackNotedAtMs = nowMs;
    console.warn(JSON.stringify({
      level: 'warn',
      msg: 'leaderboard_snapshot_fallback',
      reason: snapshot?.reason || 'unknown',
      ageMs: snapshot?.ageMs ?? null,
      maxAgeMs: this.leaderboardSnapshot?.maxAgeMs ?? null
    }));
  }

  /** The Postgres twin of `recordAuthAudit`: one audit row, then the caller sees its 403. */
  /** The call-config audit row, Postgres side. Same diff and same action name as the memory store. */
  async recordCallConfigChange({ actorUid, previous = {}, next = {} }) {
    const keys = [...new Set([...Object.keys(previous || {}), ...Object.keys(next || {})])]
      .filter((k) => !sameConfigValue((previous || {})[k], (next || {})[k]));
    if (keys.length === 0) return { ok: true, changed: [] };
    const changed = {};
    for (const k of keys) changed[k] = { from: (previous || {})[k] ?? null, to: (next || {})[k] ?? null };
    return this._withTx(async (c) => {
      await c.query(
        `INSERT INTO audit_logs (actor_uid, action, target_id, details) VALUES ($1, 'UPDATE_CALL_CONFIG', 'call_config', $2)`,
        [actorUid, JSON.stringify({ changed })]
      );
      return { ok: true, changed: keys };
    });
  }

  async recordAuthAudit({ actorUid = '', action = 'ADMIN_AUTH_REFUSED', targetId = 'admin_auth', details = {} } = {}) {
    return this._withTx(async (c) => {
      await c.query(
        `INSERT INTO audit_logs (actor_uid, action, target_id, details) VALUES ($1, $2, $3, $4)`,
        [actorUid || 'unknown', action, targetId || 'admin_auth', JSON.stringify(details || {})]
      );
      return { ok: true };
    });
  }

  /** The stream-end audit row, Postgres side. Same refusal and same key as the memory store. */
  async recordStreamEndedAudit({ actorUid = '', streamId = '', details = {}, dedupeKey = null } = {}) {
    const actor = String(actorUid || '').trim();
    if (!actor) {
      throw new CallEngineError('AUDIT_ACTOR_REQUIRED', 'سجل إغلاق البث يحتاج فاعلاً', 500);
    }
    const target = String(streamId || '').trim();
    if (!target) {
      throw new CallEngineError('AUDIT_TARGET_REQUIRED', 'سجل إغلاق البث يحتاج معرّف البث', 500);
    }
    return this._withTx(async (c) => {
      const key = dedupeKey ? String(dedupeKey) : `stream-ended:${target}`;
      // One insert, and the partial unique index (migration 041) decides what a duplicate is. A
      // read-then-insert let two processes ending the same stream both see nothing and both write,
      // so the trail could carry two lines for one end; the conflict is now resolved by the
      // database, which is the only place it can be resolved once two transactions are involved.
      const inserted = await c.query(
        `INSERT INTO audit_logs (actor_uid, action, target_id, details)
         VALUES ($1,'STREAM_ENDED',$2,$3)
         ON CONFLICT ((details->>'dedupeKey')) WHERE action = 'STREAM_ENDED' DO NOTHING
         RETURNING id`,
        [actor, target, JSON.stringify({ ...(details || {}), dedupeKey: key })]
      );
      return { ok: true, duplicate: inserted.rowCount === 0 };
    });
  }

  async getPublicProfile(uid, { viewerUid = null, viewerIsStaff = false } = {}) {
    return this._withTx(async (c) => {
      const userRes = await c.query(
        `SELECT uid, display_name, profile_visibility, is_agent, deleted_at FROM users WHERE uid = $1`,
        [uid]
      );
      const profileRow = userRes.rows[0];
      if (isProfileHiddenFrom(profileRow && { uid: profileRow.uid, profileVisibility: profileRow.profile_visibility }, { viewerUid, viewerIsStaff })) {
        throw new CallEngineError('PROFILE_HIDDEN', 'هذا الحساب اختار إخفاء ملفه الشخصي', 403);
      }
      const inputs = await this._rankInputsTx(c, uid);
      const tiers = await this._getRankTiersTx(c);
      const rank = resolveRankTier(computeRankScore(inputs, this.rankWeights || DEFAULT_RANK_WEIGHTS), tiers);
      const countRes = await c.query(
        `SELECT COUNT(*)::int AS n FROM gift_events WHERE recipient_uid = $1 AND ${GIFT_EVENT_PUBLIC_SQL}`,
        [uid]
      );
      const recentRes = await c.query(
        `SELECT gift_id, gift_name, coins_cost, sender_name, created_at
         FROM gift_events WHERE recipient_uid = $1 AND ${GIFT_EVENT_PUBLIC_SQL} ORDER BY created_at DESC LIMIT 10`,
        [uid]
      );
      // The same derivation the memory store publishes: one badge per account, computed from the
      // account row and the program flag, so a screen never matches on a display string.
      const badge = resolveAccountBadge(
        profileRow && { isAgent: profileRow.is_agent === true, deletedAt: profileRow.deleted_at },
        { enabled: this._agentRewardsEnabledSync() }
      );
      return {
        uid,
        displayName: userRes.rows[0]?.display_name || '',
        ...(badge ? { badge } : {}),
        rank: {
          tier: rank.tier,
          name: rank.name,
          nameEn: rank.nameEn,
          score: rank.score,
          progress: rank.progress,
          nextTier: rank.nextTier
        },
        giftsReceivedCount: Number(countRes.rows[0]?.n || 0),
        recentGifts: recentRes.rows.map((r) => ({
          giftId: r.gift_id,
          giftName: r.gift_name,
          coinsCost: Number(r.coins_cost),
          senderName: r.sender_name,
          createdAtMs: new Date(r.created_at).getTime()
        }))
      };
    });
  }


  /**
   * The same projection as the memory store's, for the same reason (H48): the identity line under
   * a ban or a role change, and nothing beyond it. Read straight off the users row - not through
   * _ensureUserTx, which inserts a missing account and would turn a mistyped uid into a 200.
   */
  async getAdminAccountSummary(uid) {
    const res = await this.pool.query(
      `SELECT uid, display_name, status, is_host, agency_name
         FROM users
        WHERE uid = $1 AND deleted_at IS NULL`,
      [String(uid || '').trim()]
    );
    const row = res.rows[0];
    if (!row) return null;
    return {
      uid: row.uid,
      displayName: row.display_name || '',
      status: row.status || 'ACTIVE',
      isHost: Boolean(row.is_host),
      agencyName: row.agency_name || null
    };
  }

  async updateEconomyConfig({ reviewerUid, hostCommissionPercent, agentCommissionPercent, payoutHoldHours, coinTransferCoinsPerUsd }) {
    return this._withTx(async (c) => {
      const current = await this._getEconomyConfigTx(c);
      // The transfer rate: undefined leaves it, null clears it, a number has to be a positive
      // integer so the coin-to-cent answer does not depend on rounding.
      let rate = current.coinTransferCoinsPerUsd ?? null;
      if (coinTransferCoinsPerUsd !== undefined) {
        if (coinTransferCoinsPerUsd === null) rate = null;
        else {
          const next = Number(coinTransferCoinsPerUsd);
          if (!Number.isInteger(next) || next <= 0) {
            throw new CallEngineError('INVALID_COIN_TRANSFER_RATE', 'سعر تحويل العملات يجب أن يكون رقماً صحيحاً أكبر من صفر', 400);
          }
          rate = next;
        }
      }
      const holdHours = payoutHoldHours !== undefined && payoutHoldHours !== null
        ? normalizePayoutHoldHours(payoutHoldHours)
        : current.payoutHoldHoursOverride;
      const nextHost = hostCommissionPercent !== undefined ? hostCommissionPercent : current.hostCommissionPercent;
      const nextAgent = agentCommissionPercent !== undefined ? agentCommissionPercent : current.agentCommissionPercent;
      const split = validateCommissionPair(nextHost, nextAgent, current.minPlatformPercent);

      // Every field this call does not edit is written back with the value that was already in
      // force. Leaving them out made the row take the column defaults instead, so saving the
      // commission split silently reset the daily free cap (25 in the table against the code's 30)
      // and would have reset the payout rate and floor the same way.
      await c.query(
        `INSERT INTO economy_config (id, host_commission_percent, agent_commission_percent, platform_commission_percent,
                                     daily_free_reward_cap_coins, coins_per_usd, min_payout_coins, payout_hold_hours,
                                     coin_transfer_coins_per_usd, updated_by, updated_at)
         VALUES (1,$1,$2,$3,$4,$5,$6,$7,$8,$9,NOW())
         ON CONFLICT (id) DO UPDATE SET
           host_commission_percent = EXCLUDED.host_commission_percent,
           agent_commission_percent = EXCLUDED.agent_commission_percent,
           platform_commission_percent = EXCLUDED.platform_commission_percent,
           daily_free_reward_cap_coins = EXCLUDED.daily_free_reward_cap_coins,
           coins_per_usd = EXCLUDED.coins_per_usd,
           min_payout_coins = EXCLUDED.min_payout_coins,
           payout_hold_hours = EXCLUDED.payout_hold_hours,
           coin_transfer_coins_per_usd = EXCLUDED.coin_transfer_coins_per_usd,
           updated_by = EXCLUDED.updated_by,
           updated_at = NOW()`,
        [
          split.hostCommissionPercent,
          split.agentCommissionPercent,
          split.platformCommissionPercent,
          current.dailyFreeRewardCapCoins,
          current.coinsPerUsd,
          current.minPayoutCoins,
          holdHours,
          rate,
          reviewerUid
        ]
      );

      await c.query(
        `INSERT INTO audit_logs (actor_uid, action, target_id, details) VALUES ($1,'UPDATE_ECONOMY_CONFIG','economy_config',$2)`,
        [reviewerUid, JSON.stringify(split)]
      );

      return this._getEconomyConfigTx(c);
    });
  }

  // ==========================================================
  // Broadcast badges (Postgres store)
  // ==========================================================
  async _getBadgeLevelsTx(client) {
    const res = await client.query(`SELECT level, name_ar, name_en, min_broadcast_seconds, min_total_views FROM badge_levels ORDER BY level`);
    if (res.rowCount === 0) return DEFAULT_BADGE_LEVELS.map((l) => ({ ...l }));
    return res.rows.map((r) => ({
      level: Number(r.level),
      nameAr: r.name_ar,
      nameEn: r.name_en || '',
      minBroadcastSeconds: Number(r.min_broadcast_seconds),
      minTotalViews: Number(r.min_total_views)
    }));
  }

  async getBadgeLevels() {
    return this._read((c) => this._getBadgeLevelsTx(c));
  }

  async updateBadgeLevels({ reviewerUid, levels }) {
    return this._withTx(async (c) => {
      const validated = validateBadgeLevels(levels);
      // Same serialization as the other two replaces: without it, two admins saving badge levels at
      // once leave one of them with a 23505 on badge_levels_pkey, because the DELETE locks only the
      // rows that exist and both inserts then write the same levels. This one is reachable from the
      // admin screen, so the refusal lands in front of an admin as "تعذر حفظ مستويات الشارات".
      await c.query('LOCK TABLE badge_levels IN EXCLUSIVE MODE');
      await c.query(`DELETE FROM badge_levels`);
      for (const l of validated) {
        await c.query(
          `INSERT INTO badge_levels (level, name_ar, name_en, min_broadcast_seconds, min_total_views, updated_by, updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,NOW())`,
          [l.level, l.nameAr, l.nameEn, l.minBroadcastSeconds, l.minTotalViews, reviewerUid]
        );
      }
      // Re-derive every stored level from the new config so levels always match totals + config.
      const statsRes = await c.query(`SELECT uid, total_broadcast_seconds, total_views, current_level FROM broadcaster_stats FOR UPDATE`);
      for (const row of statsRes.rows) {
        const next = computeBadgeLevel(
          { totalBroadcastSeconds: Number(row.total_broadcast_seconds), totalViews: Number(row.total_views) },
          validated
        );
        if (next !== Number(row.current_level)) {
          await c.query(`UPDATE broadcaster_stats SET current_level=$2, updated_at=NOW() WHERE uid=$1`, [row.uid, next]);
        }
      }
      await c.query(
        `INSERT INTO audit_logs (actor_uid, action, target_id, details) VALUES ($1,'UPDATE_BADGE_LEVELS','badge_levels',$2)`,
        [reviewerUid, JSON.stringify({ levels: validated })]
      );
      return validated.map((l) => ({ ...l }));
    });
  }

  async _badgeStatusForTx(client, uid) {
    const levels = await this._getBadgeLevelsTx(client);
    const res = await client.query(
      `SELECT total_broadcast_seconds, total_views, current_level FROM broadcaster_stats WHERE uid = $1`,
      [uid]
    );
    const r = res.rows[0];
    const stats = {
      uid,
      totalBroadcastSeconds: r ? Number(r.total_broadcast_seconds) : 0,
      totalViews: r ? Number(r.total_views) : 0,
      currentLevel: r ? Number(r.current_level) : 0
    };
    return { stats, ...badgeProgress(stats, levels) };
  }

  async getMyBadgeStatus(uid) {
    return this._withTx(async (c) => {
      if (this._readNoLockEnabled()) await this._readUserTx(c, { uid }); else await this._ensureUserTx(c, { uid }); // a GET must not take a write lock: see _readUserTx
      return this._badgeStatusForTx(c, uid);
    });
  }

  async recordBroadcastSession({ streamId, hostUid, startedAtMs, endedAtMs, totalJoins = 0, peakViewers = 0 }) {
    return this._withTx(async (c) => {
      const safeStreamId = String(streamId || '').trim();
      const safeHost = String(hostUid || '').trim();
      if (!safeStreamId || !safeHost) {
        throw new CallEngineError('INVALID_BROADCAST_SESSION', 'بيانات جلسة البث غير مكتملة', 400);
      }
      const start = Number(startedAtMs);
      const end = Number(endedAtMs);
      let durationSeconds = Math.floor((end - start) / 1000);
      if (!Number.isFinite(durationSeconds) || durationSeconds < 0) durationSeconds = 0;
      if (durationSeconds > MAX_BROADCAST_SESSION_SECONDS) durationSeconds = MAX_BROADCAST_SESSION_SECONDS;
      const joins = Math.max(0, Math.min(Math.floor(Number(totalJoins) || 0), MAX_SESSION_JOINS));
      const peak = Math.max(0, Math.min(Math.floor(Number(peakViewers) || 0), MAX_SESSION_JOINS));

      await this._ensureUserTx(c, { uid: safeHost });
      const ins = await c.query(
        `INSERT INTO broadcast_sessions (id, stream_id, host_uid, started_at_ms, ended_at_ms, duration_seconds, total_joins, peak_viewers)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (stream_id) DO NOTHING RETURNING id`,
        [`bs_${crypto.randomUUID()}`, safeStreamId, safeHost, Number.isFinite(start) ? start : 0, Number.isFinite(end) ? end : 0, durationSeconds, joins, peak]
      );
      if (ins.rowCount === 0) {
        return { duplicate: true, levelUp: null, ...(await this._badgeStatusForTx(c, safeHost)) };
      }

      const levels = await this._getBadgeLevelsTx(c);
      const up = await c.query(
        `INSERT INTO broadcaster_stats (uid, total_broadcast_seconds, total_views, current_level, updated_at)
         VALUES ($1,$2,$3,0,NOW())
         ON CONFLICT (uid) DO UPDATE SET
           total_broadcast_seconds = broadcaster_stats.total_broadcast_seconds + EXCLUDED.total_broadcast_seconds,
           total_views = broadcaster_stats.total_views + EXCLUDED.total_views,
           updated_at = NOW()
         RETURNING total_broadcast_seconds, total_views, current_level`,
        [safeHost, durationSeconds, joins]
      );
      const prevLevel = Number(up.rows[0].current_level);
      const totals = {
        totalBroadcastSeconds: Number(up.rows[0].total_broadcast_seconds),
        totalViews: Number(up.rows[0].total_views)
      };
      const newLevel = computeBadgeLevel(totals, levels);
      if (newLevel !== prevLevel) {
        await c.query(`UPDATE broadcaster_stats SET current_level=$2, updated_at=NOW() WHERE uid=$1`, [safeHost, newLevel]);
      }
      const levelUp = newLevel > prevLevel ? { fromLevel: prevLevel, toLevel: newLevel } : null;
      if (levelUp) {
        await c.query(
          `INSERT INTO audit_logs (actor_uid, action, target_id, details) VALUES ('system_badges','BADGE_LEVEL_UP',$1,$2)`,
          [safeHost, JSON.stringify({ fromLevel: prevLevel, toLevel: newLevel, streamId: safeStreamId })]
        );
      }
      return { duplicate: false, levelUp, ...(await this._badgeStatusForTx(c, safeHost)) };
    });
  }

  /** Every account's two entitlement values, one page at a time, for the claims backfill. */
  // Postgres twin of the memory store's listUserStatuses: the column carries a CHECK, so a row is
  // always one of the three words the client parses.
  async listUserStatuses({ limit = 500, offset = 0 } = {}) {
    return this._withTx(async (c) => {
      // `deleted_at` comes back rather than filtering the row out: the row is exactly the one whose
      // document has to be repaired to DELETED, and the status column cannot say so.
      const res = await c.query(
        `SELECT uid, status, deleted_at FROM users WHERE uid <> $1 ORDER BY uid LIMIT $2 OFFSET $3`,
        [PLATFORM_TREASURY_UID, Number(limit) || 500, Number(offset) || 0]
      );
      return res.rows.map((r) => ({
        uid: r.uid,
        status: String(r.status || 'ACTIVE').toUpperCase(),
        deletedAt: r.deleted_at ? Number(r.deleted_at) : null
      }));
    });
  }

  async listEntitlementSnapshot({ limit = 500, offset = 0 } = {}) {
    return this._withTx(async (c) => {
      const res = await c.query(
        `SELECT u.uid,
                COALESCE(sb.active_until > NOW(), FALSE) AS vip_active,
                COALESCE(st.current_level, 0) AS lvl
         FROM users u
         LEFT JOIN subscriptions sb ON sb.uid = u.uid
         LEFT JOIN broadcaster_stats st ON st.uid = u.uid
         WHERE u.uid <> $1
         ORDER BY u.uid
         LIMIT $2 OFFSET $3`,
        [PLATFORM_TREASURY_UID, Number(limit) || 500, Number(offset) || 0]
      );
      return res.rows.map((r) => ({
        uid: r.uid,
        vipActive: r.vip_active === true,
        broadcastLevel: Number(r.lvl) || 0
      }));
    });
  }

  async listBadgeUsers({ phoneOnly = true } = {}) {
    return this._withTx(async (c) => {
      const res = await c.query(
        `SELECT u.uid, u.display_name, u.phone_number, u.phone_verified, u.email_verified,
                COALESCE(s.total_broadcast_seconds, 0) AS tbs,
                COALESCE(s.total_views, 0) AS tv,
                COALESCE(s.current_level, 0) AS lvl
         FROM users u
         LEFT JOIN broadcaster_stats s ON s.uid = u.uid
         WHERE u.uid <> $1 AND ($2::boolean = false OR u.phone_number <> '')
         ORDER BY tbs DESC, tv DESC
         LIMIT $3`,
        [PLATFORM_TREASURY_UID, Boolean(phoneOnly), BADGE_ADMIN_USERS_LIMIT]
      );
      return res.rows.map((r) => ({
        uid: r.uid,
        displayName: r.display_name,
        phoneNumber: r.phone_number || '',
        // A super admin reading this list has to be able to tell a proved number from a typed one.
        phoneVerified: r.phone_verified === true,
        emailVerified: r.email_verified === true,
        totalBroadcastSeconds: Number(r.tbs),
        totalViews: Number(r.tv),
        currentLevel: Number(r.lvl)
      }));
    });
  }

  async ensureUser(input) {
    return this._withTx((c) => this._ensureUserTx(c, input));
  }

  async getUserGateState(uid) {
    return this._withTx((c) => this._ensureUserTx(c, { uid }));
  }

  /**
   * The same gate state without a write transaction: two plain SELECTs, no upsert, no row locks.
   * Null when the user has no row yet, so the caller can fall back to the creating path once.
   */
  async getUserGateStateReadOnly(uid) {
    const safeUid = String(uid || '').trim();
    if (!safeUid) throw new CallEngineError('INVALID_UID', 'معرف المستخدم مطلوب', 400);
    const userRes = await this.pool.query('SELECT * FROM users WHERE uid = $1', [safeUid]);
    if (userRes.rowCount === 0) return null;
    const walletRes = await this.pool.query('SELECT * FROM wallet_accounts WHERE uid = $1', [safeUid]);
    return {
      user: this._mapUser(userRes.rows[0]),
      wallet: walletRes.rowCount ? this._mapWallet(walletRes.rows[0]) : null
    };
  }

  async markAccessRevokePending({ uid, atMs = Date.now() } = {}) {
    const safeUid = String(uid || '').trim();
    if (!safeUid) throw new CallEngineError('INVALID_UID', 'معرف المستخدم مطلوب', 400);
    await this.pool.query('UPDATE users SET access_revoke_pending_ms = $2 WHERE uid = $1', [safeUid, Number(atMs)]);
    return { uid: safeUid, accessRevokePendingMs: Number(atMs) };
  }

  async clearAccessRevokePending({ uid } = {}) {
    const safeUid = String(uid || '').trim();
    if (!safeUid) throw new CallEngineError('INVALID_UID', 'معرف المستخدم مطلوب', 400);
    await this.pool.query('UPDATE users SET access_revoke_pending_ms = NULL WHERE uid = $1', [safeUid]);
    return { uid: safeUid, accessRevokePendingMs: null };
  }

  /** The same mark on the database path: one UPDATE, no token work. */
  async markSessionsValidAfter({ uid, atMs = Date.now() } = {}) {
    const safeUid = String(uid || '').trim();
    if (!safeUid) throw new CallEngineError('INVALID_UID', 'معرف المستخدم مطلوب', 400);
    // GREATEST for the same reason as the memory twin: a smaller write must not lower a mark that
    // already refused tokens.
    const res = await this.pool.query(
      'UPDATE users SET sessions_valid_after_ms = GREATEST(sessions_valid_after_ms, $2), updated_at = NOW() WHERE uid = $1 RETURNING *',
      [safeUid, Number(atMs)]
    );
    // No row means nothing was marked: say so instead of answering with a 0 that reads like a mark.
    if (res.rowCount === 0) return { uid: safeUid, sessionsValidAfterMs: null, matched: false };
    return { uid: res.rows[0].uid, sessionsValidAfterMs: Number(res.rows[0].sessions_valid_after_ms || 0), matched: true };
  }

  async markUnderageLockPending({ uid, atMs = Date.now() } = {}) {
    const safeUid = String(uid || '').trim();
    if (!safeUid) throw new CallEngineError('INVALID_UID', 'معرف المستخدم مطلوب', 400);
    await this.pool.query('UPDATE users SET underage_lock_pending_ms = $2 WHERE uid = $1', [safeUid, Number(atMs)]);
    return { uid: safeUid, underageLockPendingMs: Number(atMs) };
  }

  async clearUnderageLockPending({ uid } = {}) {
    const safeUid = String(uid || '').trim();
    if (!safeUid) throw new CallEngineError('INVALID_UID', 'معرف المستخدم مطلوب', 400);
    await this.pool.query('UPDATE users SET underage_lock_pending_ms = NULL WHERE uid = $1', [safeUid]);
    return { uid: safeUid, underageLockPendingMs: null };
  }

  async assertUserCanOperate(uid, { requireAgeVerified = true } = {}) {
    return this._withTx(async (c) => {
      const { user, wallet } = await this._ensureUserTx(c, { uid });
      if (requireAgeVerified) {
        assertAdultVerified(user);
      } else {
        assertAccountActive(user);
      }
      return { user, wallet };
    });
  }

  async getIapTransaction(purchaseToken) {
    return this._withTx(async (c) => {
      const res = await c.query(`SELECT * FROM iap_transactions WHERE purchase_token = $1`, [purchaseToken]);
      if (res.rowCount === 0) return null;
      const r = res.rows[0];
      return {
        purchaseToken: r.purchase_token,
        orderId: r.order_id,
        uid: r.uid,
        packageId: r.package_id,
        productId: r.product_id,
        coinsCredited: Number(r.coins_credited),
        amountMicros: Number(r.amount_micros),
        currencyCode: r.currency_code,
        amountSource: r.amount_source || 'catalog_usd',
        purchaseState: r.purchase_state,
        acknowledged: r.acknowledged,
        obfuscatedExternalAccountId: r.obfuscated_external_account_id,
        isVoided: Boolean(r.is_voided),
        voidedAt: r.voided_at,
        voidedReason: r.voided_reason,
        verificationSource: r.verification_source,
        verifiedAt: r.verified_at
      };
    });
  }

  async markIapAcknowledged(purchaseToken) {
    const res = await this.pool.query(
      `UPDATE iap_transactions SET acknowledged = TRUE WHERE purchase_token = $1`,
      [purchaseToken]
    );
    return res.rowCount > 0;
  }

  async getActiveBoostUntil(uid) {
    const res = await this.pool.query(
      `SELECT max(created_at) AS latest FROM ledger_entries WHERE uid = $1 AND entry_type = ANY($2)`,
      [uid, BOOST_ENTRY_TYPES]
    );
    const latest = res.rows[0]?.latest ? new Date(res.rows[0].latest).getTime() : 0;
    return boostExpiryFrom(latest);
  }


  async _subscriptionViewTx(c, uid) {
    const res = await c.query(`SELECT * FROM subscriptions WHERE uid = $1`, [uid]);
    const row = res.rows[0] || null;
    const plan = row ? resolveSubscriptionPlan(row.plan_id) : null;
    const until = row?.active_until ? new Date(row.active_until).getTime() : 0;
    const active = until > this.now();
    return {
      active,
      planId: row?.plan_id || null,
      productId: row?.product_id || null,
      activeUntilMs: until,
      autoRenewing: Boolean(row?.auto_renewing),
      badge: active && plan ? plan.badge : null,
      coinsPerPeriod: plan ? plan.coinsPerPeriod : 0,
      includesMonthlyBoost: Boolean(plan?.includesMonthlyBoost)
    };
  }

  async grantSubscriptionPeriod({
    uid,
    displayName = '',
    email = '',
    planId,
    productId,
    purchaseToken,
    orderId = null,
    activeUntilMs,
    autoRenewing = false,
    priceUsd = 0,
    verificationSource = 'google_play_androidpublisher_v3'
  }) {
    return this._withTx(async (c) => {
      if (!uid || !purchaseToken) {
        throw new CallEngineError('INVALID_SUBSCRIPTION_PAYLOAD', 'بيانات الاشتراك غير مكتملة', 400);
      }
      const until = Number(activeUntilMs) || 0;
      if (until <= 0) {
        throw new CallEngineError('INVALID_SUBSCRIPTION_PERIOD', 'تاريخ انتهاء الاشتراك غير صالح', 400);
      }
      const plan = resolveSubscriptionPlan(planId || productId);
      if (!plan) {
        throw new CallEngineError('UNKNOWN_SUBSCRIPTION_ID', 'خطة الاشتراك غير معروفة في كتالوج الخادم', 400);
      }
      const grantKey = `${purchaseToken}:${orderId || until}`;
      const otherOwner = await c.query(
        `SELECT 1 FROM subscription_grants WHERE purchase_token = $1 AND uid <> $2 LIMIT 1`,
        [purchaseToken, uid]
      );
      if (otherOwner.rowCount > 0) {
        throw new CallEngineError('DUPLICATE_PURCHASE_TOKEN_OTHER_USER', 'رمز الاشتراك مسجل لحساب مستخدم آخر', 409);
      }
      // A period that does not end later than one already granted on this token is the same
      // period. The grant key alone cannot decide that: it carries the order id, and a period
      // replayed under a different order id would insert a second row and credit the coins twice.
      const samePeriod = await c.query(
        `SELECT coins_credited FROM subscription_grants
          WHERE purchase_token = $1 AND grant_key <> $2 AND period_end >= to_timestamp(($3::bigint - 60000) / 1000.0)
          LIMIT 1`,
        [purchaseToken, grantKey, until]
      );
      if (samePeriod.rowCount > 0) {
        const { wallet } = await this._ensureUserTx(c, { uid, displayName, email });
        return {
          wallet,
          creditedCoins: Number(samePeriod.rows[0].coins_credited) || 0,
          duplicate: true,
          duplicatePeriod: true,
          subscription: await this._subscriptionViewTx(c, uid)
        };
      }
      const insGrant = await c.query(
        `INSERT INTO subscription_grants (grant_key, uid, plan_id, purchase_token, order_id, coins_credited, period_end)
         VALUES ($1,$2,$3,$4,$5,$6,to_timestamp($7::bigint / 1000.0))
         ON CONFLICT (grant_key) DO NOTHING
         RETURNING *`,
        [grantKey, uid, plan.planId, purchaseToken, orderId, Number(plan.coinsPerPeriod) || 0, until]
      );
      if (insGrant.rowCount === 0) {
        const existing = await c.query(`SELECT * FROM subscription_grants WHERE grant_key = $1`, [grantKey]);
        const exRow = existing.rows[0];
        if (exRow && exRow.uid === uid) {
          const { wallet } = await this._ensureUserTx(c, { uid, displayName, email });
          return {
            wallet,
            creditedCoins: Number(exRow.coins_credited),
            duplicate: true,
            subscription: await this._subscriptionViewTx(c, uid)
          };
        }
        throw new CallEngineError('DUPLICATE_SUBSCRIPTION_TOKEN_OTHER_USER', 'رمز الاشتراك مسجل لحساب مستخدم آخر', 409);
      }
      const { user, wallet } = await this._ensureUserTx(c, { uid, displayName, email });
      assertAccountActive(user);
      const coins = Number(plan.coinsPerPeriod) || 0;
      const upd = await c.query(
        `UPDATE wallet_accounts
         SET points_balance = points_balance + $1,
             total_accumulated_points = total_accumulated_points + $1,
             updated_at = NOW()
         WHERE uid = $2
         RETURNING *`,
        [coins, uid]
      );
      const updatedWallet = this._mapWallet(upd.rows[0]);
      await c.query(
        `INSERT INTO ledger_entries (entry_uuid, uid, entry_type, bucket, delta, balance_after, idempotency_key, reference_id, description, metadata, created_at)
         VALUES ($1,$2,'SUBSCRIPTION_GRANT','POINTS',$3,$4,$5,$6,$7,$8, to_timestamp($9::double precision/1000))`,
        [
          crypto.randomUUID(),
          uid,
          coins,
          updatedWallet.pointsBalance,
          `sub_grant_${grantKey}`,
          orderId || purchaseToken,
          `نقاط العضوية الشهرية (+${coins} نقطة)`,
          JSON.stringify({ planId: plan.planId, productId: plan.productId, orderId, purchaseToken, activeUntilMs: until, paidCoins: coins }),
          this.now()
        ]
      );
      await c.query(
        `INSERT INTO subscriptions (uid, plan_id, product_id, active_until, auto_renewing, last_order_id, last_purchase_token, price_usd, verification_source, updated_at)
         VALUES ($1,$2,$3,to_timestamp($4::bigint / 1000.0),$5,$6,$7,$8,$9,NOW())
         ON CONFLICT (uid) DO UPDATE SET
           plan_id = EXCLUDED.plan_id,
           product_id = EXCLUDED.product_id,
           active_until = GREATEST(subscriptions.active_until, EXCLUDED.active_until),
           auto_renewing = EXCLUDED.auto_renewing,
           last_order_id = EXCLUDED.last_order_id,
           last_purchase_token = EXCLUDED.last_purchase_token,
           price_usd = EXCLUDED.price_usd,
           verification_source = EXCLUDED.verification_source,
           updated_at = NOW()`,
        [uid, plan.planId, plan.productId, until, Boolean(autoRenewing), orderId, purchaseToken, Number(priceUsd) || 0, verificationSource]
      );
      if (plan.includesMonthlyBoost) {
        await c.query(
          `INSERT INTO ledger_entries (entry_uuid, uid, entry_type, bucket, delta, balance_after, idempotency_key, reference_id, description, metadata, created_at)
           VALUES ($1,$2,'SUBSCRIPTION_BOOST','POINTS',0,$3,$4,$5,$6,$7, to_timestamp($8::double precision/1000))`,
          [
            crypto.randomUUID(),
            uid,
            updatedWallet.pointsBalance,
            `sub_boost_${grantKey}`,
            orderId || purchaseToken,
            'تعزيز مجاني ضمن العضوية (24 ساعة)',
            JSON.stringify({ planId: plan.planId, purchaseToken, orderId }),
            this.now()
          ]
        );
      }
      await c.query(
        `INSERT INTO audit_logs (actor_uid, action, target_id, details)
         VALUES ($1, 'SUBSCRIPTION_GRANTED', $2, $3)`,
        [uid, plan.planId, JSON.stringify({ coins, activeUntilMs: until, orderId, autoRenewing })]
      );
      return {
        wallet: updatedWallet,
        creditedCoins: coins,
        duplicate: false,
        subscription: await this._subscriptionViewTx(c, uid)
      };
    });
  }

  async getSubscription(uid) {
    return this._read((c) => this._subscriptionViewTx(c, uid));
  }

  /** Which account already redeemed this Play purchase token, or null. See the memory store's. */
  async getSubscriptionUidByPurchaseToken(purchaseToken) {
    if (!purchaseToken) return null;
    return this._read(async (c) => {
      const res = await c.query(
        `SELECT uid FROM subscription_grants WHERE purchase_token = $1 LIMIT 1`,
        [purchaseToken]
      );
      return res.rowCount > 0 ? res.rows[0].uid : null;
    });
  }

  async endSubscription(uid, { reason = 'EXPIRED' } = {}) {
    return this._withTx(async (c) => {
      const res = await c.query(
        `UPDATE subscriptions
         SET auto_renewing = FALSE, active_until = LEAST(active_until, NOW()), updated_at = NOW()
         WHERE uid = $1
         RETURNING *`,
        [uid]
      );
      const ended = res.rowCount > 0;
      if (ended) {
        await c.query(
          `INSERT INTO audit_logs (actor_uid, action, target_id, details)
           VALUES ($1, 'SUBSCRIPTION_ENDED', $2, $3)`,
          [uid, reason, JSON.stringify({ reason })]
        );
      }
      return { ended, subscription: await this._subscriptionViewTx(c, uid) };
    });
  }

  async voidSubscription({ purchaseToken, reason = 'RTDN_SUBSCRIPTION_REVOKED', clawback = true }) {
    return this._withTx(async (c) => {
      const gres = await c.query(`SELECT * FROM subscription_grants WHERE purchase_token = $1`, [purchaseToken]);
      if (gres.rowCount === 0) {
        throw new CallEngineError('SUBSCRIPTION_NOT_FOUND', 'الاشتراك غير موجود', 404);
      }
      const uid = gres.rows[0].uid;
      await this._ensureUserTx(c, { uid });
      let coinsClawedBack = 0;
      let addedDebt = 0;
      if (clawback) {
        for (const g of gres.rows) {
          const key = `sub_clawback_${g.grant_key}`;
          const seen = await c.query(`SELECT delta FROM ledger_entries WHERE idempotency_key = $1`, [key]);
          if (seen.rowCount > 0) continue;
          const { wallet } = await this._ensureUserTx(c, { uid });
          const coins = Number(g.coins_credited) || 0;
          const paidAvailable = Math.max(0, wallet.pointsBalance - (wallet.freeCoinsRemaining || 0));
          const clawedPaid = Math.min(paidAvailable, coins);
          const clawedFree = Math.min(wallet.freeCoinsRemaining || 0, coins - clawedPaid);
          const deducted = clawedPaid + clawedFree;
          const debt = coins - deducted;
          const upd = await c.query(
            `UPDATE wallet_accounts
             SET points_balance = points_balance - $1,
                 free_coins_remaining = GREATEST(0, free_coins_remaining - $2),
                 debt_coins = debt_coins + $3,
                 updated_at = NOW()
             WHERE uid = $4 RETURNING *`,
            [deducted, clawedFree, debt, uid]
          );
          const after = this._mapWallet(upd.rows[0]);
          await c.query(
            `INSERT INTO ledger_entries (entry_uuid, uid, entry_type, bucket, delta, balance_after, idempotency_key, reference_id, description, metadata, created_at)
             VALUES ($1,$2,'SUBSCRIPTION_CLAWBACK','POINTS',$3,$4,$5,$6,$7,$8, to_timestamp($9::double precision/1000))`,
            [crypto.randomUUID(), uid, -deducted, after.pointsBalance, key, purchaseToken, `استرداد اشتراك (-${coins} نقطة)`, JSON.stringify({ purchaseToken, reason, coins, deducted, clawedPaid, clawedFree, debt }),
              this.now()
            ]
          );
          coinsClawedBack += coins;
          addedDebt += debt;
        }
      }
      await c.query(
        `UPDATE subscriptions SET auto_renewing = FALSE, active_until = LEAST(active_until, NOW()), updated_at = NOW() WHERE uid = $1`,
        [uid]
      );
      await c.query(
        `INSERT INTO audit_logs (actor_uid, action, target_id, details) VALUES ('system', 'SUBSCRIPTION_VOIDED', $1, $2)`,
        [uid, JSON.stringify({ purchaseToken, reason, clawback, coinsClawedBack, addedDebt })]
      );
      return { ok: true, uid, coinsClawedBack, addedDebt, subscription: await this._subscriptionViewTx(c, uid) };
    });
  }

  /**
   * The same availability the memory store computes, against Postgres.
   *
   * One helper, called by the wallet summary and by the payout check, so the number a user is shown
   * and the number the payout is refused against cannot drift apart.
   */
  /**
   * @param {object|null} configInput the economy config the caller already read on this transaction.
   *   Passed in so a route that needs the config for its own answer does not make the same
   *   transaction read the same one-row table a second time.
   */
  async _earningsAvailabilityTx(c, uid, wallet, configInput = null) {
    // Only the withdrawable part of each earnings bucket is money, and only the withdrawable part of
    // a recent credit can be unsettled: subtracting a non-withdrawable credit from a withdrawable
    // total would under-report what the host can actually take.
    const earningsCoins = (wallet.hostEarningsWithdrawableCoins || 0) + (wallet.subAgentsEarningsWithdrawableCoins || 0);
    const config = configInput || (await this._getEconomyConfigTx(c));
    const holdMs = resolvePayoutHoldMs({ overrideHours: config.payoutHoldHoursOverride, env: this.env });
    let unsettledCoins = 0;
    if (holdMs > 0) {
      const cutoffIso = new Date(this.now() - holdMs).toISOString();
      const uRes = await c.query(
        `SELECT COALESCE(SUM(COALESCE(NULLIF(metadata->>'withdrawableCoins', '')::int, 0)), 0) AS unsettled FROM ledger_entries
         WHERE uid = $1 AND bucket IN ('HOST_EARNINGS','AGENCY_EARNINGS') AND delta > 0
           AND entry_type <> 'WITHDRAWAL_REFUND' AND created_at > $2`,
        [uid, cutoffIso]
      );
      unsettledCoins = Number(uRes.rows[0]?.unsettled || 0);
    }
    return {
      availableEarningsCoins: Math.max(0, earningsCoins - unsettledCoins),
      unsettledCoins,
      settlementHoldHours: Math.round(holdMs / 3600000)
    };
  }

  async setCoinTransferSwitch({ actorUid, uid, enabled, reason = null }) {
    const next = enabled === true;
    const why = String(reason || '').trim();
    if (next && !why) {
      throw new CallEngineError('COIN_TRANSFER_REASON_REQUIRED', 'تشغيل تحويل العملات يحتاج سبباً مسجلاً', 400);
    }
    // The same refusal as the memory store: the rate is set before the first account is opened, so
    // no account can end up with the payout route closed and no rate to transfer at.
    if (next) {
      const rateRes = await this.pool.query(`SELECT coin_transfer_coins_per_usd FROM economy_config LIMIT 1`);
      const rate = rateRes.rowCount ? rateRes.rows[0].coin_transfer_coins_per_usd : null;
      if (rate === null || rate === undefined) {
        throw new CallEngineError(
          'COIN_TRANSFER_RATE_REQUIRED',
          'لازم تحدد سعر تحويل العملات قبل ما تفتح الخيار للحساب.',
          409
        );
      }
    }
    return this._withTx(async (c) => {
      const res = await c.query(
        `UPDATE users
            SET coin_transfer_enabled = $2,
                coin_transfer_enabled_at = CASE WHEN $2 THEN NOW() ELSE NULL END,
                coin_transfer_enabled_by = CASE WHEN $2 THEN $3 ELSE NULL END
          WHERE uid = $1
          RETURNING uid, coin_transfer_enabled`,
        [uid, next, String(actorUid || '')]
      );
      if (res.rowCount === 0) throw new CallEngineError('USER_NOT_FOUND', 'لا يوجد حساب بهذا المعرّف.', 404);
      await c.query(
        `INSERT INTO audit_logs (actor_uid, action, target_id, details) VALUES ($1,$2,$3,$4)`,
        [String(actorUid || ''), next ? 'COIN_TRANSFER_ENABLED' : 'COIN_TRANSFER_DISABLED', uid, JSON.stringify({ reason: why || null })]
      );
      return { uid, enabled: next };
    });
  }

  async isCoinTransferEnabled({ uid }) {
    const res = await this.pool.query(`SELECT coin_transfer_enabled FROM users WHERE uid = $1`, [uid]);
    return res.rowCount > 0 && res.rows[0].coin_transfer_enabled === true;
  }

  /**
   * The transfer, in one transaction: the earned debit, the treasury credit, both ledger rows and
   * the transfer row commit together or not at all, so a half-move cannot exist. The unique index on
   * (uid, client_request_key) is what settles two racing resends: the loser reads the winner's row.
   */
  async createCoinTransfer({ uid, coins, clientRateCoinsPerUsd, idempotencyKey = null }) {
    const key = String(idempotencyKey || '').trim();
    if (!key) throw new CallEngineError('IDEMPOTENCY_KEY_REQUIRED', 'طلب التحويل يحتاج مفتاح إعادة محاولة', 400);
    const readTransfer = async (q) => {
      const prior = await q(`SELECT * FROM coin_transfers WHERE uid = $1 AND client_request_key = $2 LIMIT 1`, [uid, key]);
      if (prior.rowCount === 0) return null;
      const row = prior.rows[0];
      if (Number(row.coins) !== Number(coins)) {
        throw new CallEngineError('IDEMPOTENCY_KEY_REUSED', 'مفتاح إعادة المحاولة استُخدم بمبلغ مختلف', 409, {
          transferId: row.id,
          coins: Number(row.coins)
        });
      }
      return { transfer: this._mapCoinTransfer(row), duplicate: true };
    };
    const already = await readTransfer((sql, params) => this.pool.query(sql, params));
    if (already) return already;
    try {
      return await this._withTx(async (c) => {
        const replay = await readTransfer((sql, params) => c.query(sql, params));
        if (replay) return replay;
        const userRes = await c.query(`SELECT coin_transfer_enabled FROM users WHERE uid = $1`, [uid]);
        if (userRes.rowCount === 0) throw new CallEngineError('USER_NOT_FOUND', 'لا يوجد حساب بهذا المعرّف.', 404);
        if (userRes.rows[0].coin_transfer_enabled !== true) {
          throw new CallEngineError('COIN_TRANSFER_DISABLED', 'خيار تحويل العملات غير مفعّل لهذا الحساب', 403);
        }
        const config = await this._getEconomyConfigTx(c);
        const rate = Number(config.coinTransferCoinsPerUsd);
        if (!Number.isFinite(rate) || rate <= 0) {
          throw new CallEngineError('COIN_TRANSFER_RATE_UNSET', 'سعر تحويل العملات غير محدد بعد', 409);
        }
        const shown = Number(clientRateCoinsPerUsd);
        if (!Number.isFinite(shown) || shown !== rate) {
          throw new CallEngineError('COIN_TRANSFER_RATE_CHANGED', 'سعر التحويل تغيّر، حدّث الشاشة وأعد المحاولة', 409, {
            rateCoinsPerUsd: rate
          });
        }
        const amount = Number(coins);
        if (!Number.isInteger(amount) || amount <= 0) {
          throw new CallEngineError('INVALID_COIN_TRANSFER_AMOUNT', 'مبلغ التحويل يجب أن يكون عدداً صحيحاً أكبر من صفر', 400);
        }
        const { wallet } = await this._ensureUserTx(c, { uid });
        const availability = await this._earningsAvailabilityTx(c, uid, wallet);
        if (availability.availableEarningsCoins < amount) {
          throw new CallEngineError('INSUFFICIENT_EARNINGS', 'رصيد الأرباح القابل للتحويل غير كافٍ', 402, {
            availableEarnings: availability.availableEarningsCoins,
            unsettledCoins: availability.unsettledCoins,
            settlementHoldHours: availability.settlementHoldHours,
            requested: amount
          });
        }
        // The row is locked before it is read, so two transfers on one account serialise here rather
        // than both reading the same balance and both believing it is enough.
        const lockedRes = await c.query(
          `SELECT host_earnings_coins, sub_agents_earnings_coins,
                  host_earnings_withdrawable_coins, sub_agents_earnings_withdrawable_coins
             FROM wallet_accounts WHERE uid = $1 FOR UPDATE`,
          [uid]
        );
        const locked = lockedRes.rows[0];
        const fromAgency = Math.min(Number(locked.sub_agents_earnings_withdrawable_coins || 0), amount);
        const fromHost = amount - fromAgency;
        if (fromHost > Number(locked.host_earnings_withdrawable_coins || 0)) {
          // The availability read and the locked row disagree: refuse rather than debit a bucket
          // past zero, and say which number moved.
          throw new CallEngineError('INSUFFICIENT_EARNINGS', 'رصيد الأرباح القابل للتحويل غير كافٍ', 402, {
            availableEarnings: availability.availableEarningsCoins,
            requested: amount
          });
        }
        const upd = await c.query(
          `UPDATE wallet_accounts
              SET sub_agents_earnings_coins = sub_agents_earnings_coins - $2,
                  sub_agents_earnings_withdrawable_coins = sub_agents_earnings_withdrawable_coins - $2,
                  host_earnings_coins = host_earnings_coins - $3,
                  host_earnings_withdrawable_coins = host_earnings_withdrawable_coins - $3,
                  updated_at = NOW()
            WHERE uid = $1
            RETURNING *`,
          [uid, fromAgency, fromHost]
        );
        const after = this._mapWallet(upd.rows[0]);
        const transferId = `cointx_${crypto.randomUUID()}`;
        const usdCents = Math.floor((amount * 100) / rate);
        for (const debit of coinTransferDebits({ uid, key, fromHost, fromAgency, wallet: after, rate, usdCents })) {
          await c.query(
            `INSERT INTO ledger_entries (entry_uuid, uid, entry_type, bucket, delta, balance_after, idempotency_key, reference_id, description, metadata, created_at)
             VALUES ($1,$2,'COIN_TRANSFER_DEBIT',$3,$4,$5,$6,$7,$8,$9, to_timestamp($10::double precision/1000))`,
            [crypto.randomUUID(), uid, debit.bucket, debit.delta, debit.balanceAfter, debit.idempotencyKey,
              transferId, 'تحويل أرباح إلى المنصة', JSON.stringify(debit.metadata), this.now()]
          );
        }
        await this._creditPlatformRevenueTx(c, {
          amount,
          idempotencyKey: `coin-transfer-credit:${uid}:${key}`,
          referenceId: transferId,
          description: 'تحويل أرباح من وكيل',
          metadata: { rateCoinsPerUsd: rate, usdCents, fromUid: uid }
        });
        const inserted = await c.query(
          `INSERT INTO coin_transfers (id, uid, coins, rate_coins_per_usd, usd_cents, from_host_coins, from_agency_coins, status, client_request_key)
           VALUES ($1,$2,$3,$4,$5,$6,$7,'COMPLETED',$8)
           RETURNING *`,
          [transferId, uid, amount, rate, usdCents, fromHost, fromAgency, key]
        );
        await c.query(
          `INSERT INTO audit_logs (actor_uid, action, target_id, details) VALUES ($1,'COIN_TRANSFER_SENT',$2,$3)`,
          [uid, transferId, JSON.stringify({ coins: amount, rateCoinsPerUsd: rate, usdCents })]
        );
        return { transfer: this._mapCoinTransfer(inserted.rows[0]), duplicate: false };
      });
    } catch (err) {
      // Two resends race past the replay read above; the unique index decides, and the loser is the
      // same attempt, so it answers with the winner's row instead of failing.
      if (err && (err.code === '23505' || err.code === 'IDEMPOTENCY_KEY_REUSED')) {
        const again = await readTransfer((sql, params) => this.pool.query(sql, params));
        if (again) return again;
      }
      throw err;
    }
  }

  _mapCoinTransfer(row) {
    return {
      id: row.id,
      uid: row.uid,
      coins: Number(row.coins),
      rateCoinsPerUsd: Number(row.rate_coins_per_usd),
      usdCents: Number(row.usd_cents),
      fromHostCoins: Number(row.from_host_coins || 0),
      fromAgencyCoins: Number(row.from_agency_coins || 0),
      status: row.status,
      createdAtMs: row.created_at ? new Date(row.created_at).getTime() : null
    };
  }

  // ---- the agent program, against Postgres ------------------------------------------------

  _agentRewardsEnabledSync() {
    return resolveAgentRewardsEnabled(this.env);
  }

  _mapGiftGrant(row) {
    return {
      id: row.id,
      agentUid: row.agent_uid,
      giftId: row.gift_id,
      giftName: row.gift_name || '',
      coinsValue: Number(row.coins_value || 0),
      status: row.status,
      issuanceId: row.issuance_id || null,
      transferredToUid: row.transferred_to_uid || null,
      transferredAtMs: row.transferred_at ? new Date(row.transferred_at).getTime() : null,
      transferKey: row.transfer_key || null,
      createdAtMs: row.created_at ? new Date(row.created_at).getTime() : null
    };
  }

  _mapRewardIssuance(row) {
    return {
      id: row.id,
      uid: row.uid,
      coins: Number(row.coins || 0),
      giftId: row.gift_id || null,
      giftName: row.gift_name || '',
      giftQuantity: Number(row.gift_quantity || 0),
      reasonCode: row.reason_code,
      note: row.note || '',
      actorUid: row.actor_uid || '',
      createdAtMs: row.created_at ? new Date(row.created_at).getTime() : null
    };
  }

  async issueAgentReward({ actorUid = '', uid, coins = 0, giftId = null, giftQuantity = 0, reasonCode, note = '', idempotencyKey }) {
    if (!this._agentRewardsEnabledSync()) {
      throw new CallEngineError('FEATURE_DISABLED', 'ميزة الوكلاء متوقفة مؤقتاً (AGENT_REWARDS_ENABLED) حتى يشغّلها المالك.', 503, { feature: 'AGENT_REWARDS_ENABLED' });
    }
    const targetUid = String(uid || '').trim();
    if (!targetUid) throw new CallEngineError('INVALID_UID', 'معرف المستخدم مطلوب', 400);
    const reason = normalizeRewardReason(reasonCode);
    if (!reason) {
      throw new CallEngineError('INVALID_REWARD_REASON', 'سبب المكافأة غير معروف', 400, { allowed: AGENT_REWARD_REASONS });
    }
    const amount = Number(coins || 0);
    if (!Number.isInteger(amount) || amount < 0) {
      throw new CallEngineError('INVALID_REWARD_COINS', 'عدد العملات يجب أن يكون عدداً صحيحاً غير سالب', 400);
    }
    if (amount > MAX_REWARD_COINS) {
      throw new CallEngineError('REWARD_TOO_LARGE', `أقصى مكافأة واحدة ${MAX_REWARD_COINS} عملة`, 400, { maxCoins: MAX_REWARD_COINS });
    }
    const quantity = Number(giftQuantity || 0);
    if (!Number.isInteger(quantity) || quantity < 0) {
      throw new CallEngineError('INVALID_REWARD_GIFT_QUANTITY', 'عدد الهدايا يجب أن يكون عدداً صحيحاً غير سالب', 400);
    }
    if (quantity > MAX_REWARD_GIFTS) {
      throw new CallEngineError('REWARD_GIFT_QUANTITY_TOO_LARGE', `أقصى عدد هدايا في مكافأة واحدة ${MAX_REWARD_GIFTS}`, 400, { maxGifts: MAX_REWARD_GIFTS });
    }
    const wantedGiftId = String(giftId || '').trim();
    if ((quantity > 0) !== Boolean(wantedGiftId)) {
      throw new CallEngineError('INVALID_REWARD_GIFT', 'الهدية ومعرّفها يُذكران معاً أو لا يُذكران', 400);
    }
    if (amount === 0 && quantity === 0) {
      throw new CallEngineError('EMPTY_REWARD', 'المكافأة تحتاج عملات أو هدايا', 400);
    }
    const key = String(idempotencyKey || '').trim();
    if (!key) throw new CallEngineError('IDEMPOTENCY_KEY_REQUIRED', 'طلب المكافأة يحتاج مفتاح إعادة محاولة', 400);
    const trimmedNote = normalizeRewardNote(note);

    return this._withTx(async (c) => {
      const replay = await c.query(
        `SELECT * FROM agent_reward_issuances WHERE uid = $1 AND client_request_key = $2 LIMIT 1`,
        [targetUid, key]
      );
      if (replay.rowCount > 0) {
        const row = replay.rows[0];
        if (Number(row.coins) !== amount || Number(row.gift_quantity) !== quantity || String(row.gift_id || '') !== wantedGiftId) {
          throw new CallEngineError('IDEMPOTENCY_KEY_REUSED', 'مفتاح إعادة المحاولة استُخدم بمكافأة مختلفة', 409, { issuanceId: row.id });
        }
        return { issuance: this._mapRewardIssuance(row), grants: [], duplicate: true };
      }
      const target = await c.query(`SELECT uid, is_agent, deleted_at FROM users WHERE uid = $1`, [targetUid]);
      if (target.rowCount === 0 || target.rows[0].deleted_at) {
        throw new CallEngineError('USER_NOT_FOUND', 'لا يوجد حساب بهذا المعرّف.', 404);
      }
      if (target.rows[0].is_agent !== true) {
        throw new CallEngineError('REWARD_TARGET_NOT_AGENT', 'المكافأة تُصرف لحساب وكيل فقط', 409);
      }
      // The catalog read goes through the same resolver the send path uses, so a gift id the
      // platform does not sell is refused here too.
      const catalogRes = await c.query(
        `SELECT gift_id, name_ar, coins_cost, is_active FROM gift_catalog WHERE gift_id = $1`,
        [wantedGiftId]
      );
      let gift = null;
      if (wantedGiftId) {
        const row = catalogRes.rows[0];
        if (!row) throw new CallEngineError('UNKNOWN_GIFT_ID', 'معرف الهدية غير معتمد في كتالوج الخادم', 400);
        if (row.is_active === false) throw new CallEngineError('GIFT_UNAVAILABLE', 'هذه الهدية غير متاحة حالياً', 400);
        gift = { giftId: row.gift_id, name: row.name_ar, coinsCost: Number(row.coins_cost) };
      }
      const issuanceId = `rew_${crypto.randomUUID()}`;
      const nowMs = this.now();
      if (amount > 0) {
        const upd = await c.query(
          `UPDATE wallet_accounts
              SET points_balance = points_balance + $2,
                  total_accumulated_points = total_accumulated_points + $2,
                  updated_at = NOW()
            WHERE uid = $1
            RETURNING *`,
          [targetUid, amount]
        );
        if (upd.rowCount === 0) {
          // A wallet row is created by the first credit; an agent with none gets one here so the
          // reward has somewhere to land instead of failing on a missing row.
          const { wallet } = await this._ensureUserTx(c, { uid: targetUid });
          const again = await c.query(
            `UPDATE wallet_accounts
                SET points_balance = points_balance + $2,
                    total_accumulated_points = total_accumulated_points + $2,
                    updated_at = NOW()
              WHERE uid = $1
              RETURNING *`,
            [targetUid, amount]
          );
          if (again.rowCount === 0) throw new CallEngineError('WALLET_NOT_FOUND', 'لا يوجد محفظة لهذا الحساب', 409, { balance: wallet.pointsBalance });
        }
        const after = this._mapWallet((upd.rowCount > 0 ? upd : await c.query(`SELECT * FROM wallet_accounts WHERE uid = $1`, [targetUid])).rows[0]);
        await c.query(
          `INSERT INTO ledger_entries (entry_uuid, uid, entry_type, bucket, delta, balance_after, idempotency_key, reference_id, description, metadata, created_at)
           VALUES ($1,$2,'PLATFORM_REWARD','POINTS',$3,$4,$5,$6,$7,$8, to_timestamp($9::double precision/1000))`,
          [crypto.randomUUID(), targetUid, amount, after.pointsBalance, `agent_reward:${targetUid}:${key}`, issuanceId,
            `مكافأة من المنصة (${reason}) +${amount} نقطة`,
            JSON.stringify({ issuanceId, reasonCode: reason, issuedBy: String(actorUid || ''), note: trimmedNote, freeCoins: 0 }),
            this.now()]
        );
      }
      const grants = [];
      for (let i = 0; i < quantity; i += 1) {
        const inserted = await c.query(
          `INSERT INTO agent_gift_grants (id, agent_uid, gift_id, gift_name, coins_value, issuance_id, status, created_at)
           VALUES ($1,$2,$3,$4,$5,$6,'HELD', to_timestamp($7::double precision/1000))
           RETURNING *`,
          [`agg_${crypto.randomUUID()}`, targetUid, gift.giftId, gift.name || '', Number(gift.coinsCost) || 0, issuanceId, nowMs]
        );
        grants.push(this._mapGiftGrant(inserted.rows[0]));
      }
      const ins = await c.query(
        `INSERT INTO agent_reward_issuances
           (id, uid, coins, gift_id, gift_quantity, reason_code, note, actor_uid, client_request_key, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9, to_timestamp($10::double precision/1000))
         RETURNING *`,
        [issuanceId, targetUid, amount, gift ? gift.giftId : null, quantity, reason, trimmedNote, String(actorUid || ''), key, nowMs]
      );
      await c.query(
        `INSERT INTO audit_logs (actor_uid, action, target_id, details) VALUES ($1,'AGENT_REWARD_ISSUED',$2,$3)`,
        [String(actorUid || ''), targetUid, JSON.stringify({ issuanceId, coins: amount, giftId: gift ? gift.giftId : null, giftQuantity: quantity, reasonCode: reason, note: trimmedNote })]
      );
      return { issuance: this._mapRewardIssuance(ins.rows[0]), grants, duplicate: false };
    });
  }

  async transferAgentCoins({ uid, recipientUid, coins, note = '', idempotencyKey }) {
    if (!this._agentRewardsEnabledSync()) {
      throw new CallEngineError('FEATURE_DISABLED', 'ميزة الوكلاء متوقفة مؤقتاً (AGENT_REWARDS_ENABLED) حتى يشغّلها المالك.', 503, { feature: 'AGENT_REWARDS_ENABLED' });
    }
    const fromUid = String(uid || '').trim();
    const toUid = String(recipientUid || '').trim();
    if (!toUid) throw new CallEngineError('INVALID_RECIPIENT', 'مستلم التحويل مطلوب', 400);
    if (toUid === fromUid) throw new CallEngineError('INVALID_RECIPIENT', 'لا يمكن تحويل العملات إلى الحساب نفسه', 400);
    if (toUid === PLATFORM_TREASURY_UID) {
      throw new CallEngineError('INVALID_RECIPIENT', 'استخدم خيار إرسال الكوينز للتحويل إلى المنصة', 400);
    }
    const amount = Number(coins);
    if (!Number.isInteger(amount) || amount <= 0) {
      throw new CallEngineError('INVALID_COIN_TRANSFER_AMOUNT', 'مبلغ التحويل يجب أن يكون عدداً صحيحاً أكبر من صفر', 400);
    }
    if (amount > MAX_TRANSFER_COINS) {
      throw new CallEngineError('TRANSFER_TOO_LARGE', `أقصى تحويل واحد ${MAX_TRANSFER_COINS} عملة`, 400, { maxCoins: MAX_TRANSFER_COINS });
    }
    const key = String(idempotencyKey || '').trim();
    if (!key) throw new CallEngineError('IDEMPOTENCY_KEY_REQUIRED', 'طلب التحويل يحتاج مفتاح إعادة محاولة', 400);
    const trimmedNote = normalizeRewardNote(note);

    const readTransfer = async (q) => {
      const prior = await q(`SELECT * FROM agent_coin_transfers WHERE from_uid = $1 AND client_request_key = $2 LIMIT 1`, [fromUid, key]);
      if (prior.rowCount === 0) return null;
      const row = prior.rows[0];
      if (Number(row.coins) !== amount || row.to_uid !== toUid) {
        throw new CallEngineError('IDEMPOTENCY_KEY_REUSED', 'مفتاح إعادة المحاولة استُخدم بتحويل مختلف', 409, { transferId: row.id });
      }
      return { transfer: publicAgentTransfer({ id: row.id, fromUid: row.from_uid, toUid: row.to_uid, coins: Number(row.coins), note: row.note || '', createdAtMs: row.created_at ? new Date(row.created_at).getTime() : null }), duplicate: true };
    };
    const already = await readTransfer((sql, params) => this.pool.query(sql, params));
    if (already) return already;

    try {
      return await this._withTx(async (c) => {
        const replay = await readTransfer((sql, params) => c.query(sql, params));
        if (replay) return replay;
        const senderRes = await c.query(`SELECT uid, is_agent, deleted_at FROM users WHERE uid = $1`, [fromUid]);
        if (senderRes.rowCount === 0 || senderRes.rows[0].deleted_at) {
          throw new CallEngineError('USER_NOT_FOUND', 'لا يوجد حساب بهذا المعرّف.', 404);
        }
        if (senderRes.rows[0].is_agent !== true) {
          throw new CallEngineError('AGENT_ONLY', 'هذه الميزة للحسابات الوكيلة فقط: عملات المستخدم تبقى داخل حسابه.', 403, { badge: null });
        }
        const recipientRes = await c.query(`SELECT uid, deleted_at FROM users WHERE uid = $1`, [toUid]);
        if (recipientRes.rowCount === 0 || recipientRes.rows[0].deleted_at) {
          throw new CallEngineError('RECIPIENT_NOT_FOUND', 'المستلم غير موجود', 404);
        }
        await this._ensureUserTx(c, { uid: fromUid });
        await this._ensureUserTx(c, { uid: toUid });
        // Both rows are locked in one statement, ordered by uid, so two transfers between the same
        // pair cannot deadlock and neither can read a balance the other is about to change.
        const locked = await c.query(
          `SELECT uid, points_balance, free_coins_remaining FROM wallet_accounts
            WHERE uid IN ($1,$2) ORDER BY uid FOR UPDATE`,
          [fromUid, toUid]
        );
        const senderRow = locked.rows.find((r) => r.uid === fromUid);
        const balance = Number(senderRow?.points_balance || 0);
        if (balance < amount) {
          throw new CallEngineError('INSUFFICIENT_COINS', 'رصيد النقاط غير كافٍ للتحويل', 402, { balance, requested: amount });
        }
        const fundedFree = Math.min(Number(senderRow?.free_coins_remaining || 0), amount);
        const outRes = await c.query(
          `UPDATE wallet_accounts
              SET points_balance = points_balance - $2,
                  free_coins_remaining = free_coins_remaining - $3,
                  updated_at = NOW()
            WHERE uid = $1 RETURNING *`,
          [fromUid, amount, fundedFree]
        );
        const inRes = await c.query(
          `UPDATE wallet_accounts
              SET points_balance = points_balance + $2,
                  free_coins_remaining = free_coins_remaining + $3,
                  updated_at = NOW()
            WHERE uid = $1 RETURNING *`,
          [toUid, amount, fundedFree]
        );
        const afterOut = this._mapWallet(outRes.rows[0]);
        const afterIn = this._mapWallet(inRes.rows[0]);
        const transferId = `agtx_${crypto.randomUUID()}`;
        const nowMs = this.now();
        await c.query(
          `INSERT INTO ledger_entries (entry_uuid, uid, entry_type, bucket, delta, balance_after, idempotency_key, reference_id, description, metadata, created_at)
           VALUES ($1,$2,'AGENT_TRANSFER_OUT','POINTS',$3,$4,$5,$6,$7,$8, to_timestamp($9::double precision/1000))`,
          [crypto.randomUUID(), fromUid, -amount, afterOut.pointsBalance, `agent_transfer_out:${fromUid}:${key}`, transferId,
            `تحويل عملات إلى حساب (+${amount} للمستلم)`, JSON.stringify({ transferId, toUid, freeCoins: fundedFree, note: trimmedNote }), this.now()]
        );
        await c.query(
          `INSERT INTO ledger_entries (entry_uuid, uid, entry_type, bucket, delta, balance_after, idempotency_key, reference_id, description, metadata, created_at)
           VALUES ($1,$2,'AGENT_TRANSFER_IN','POINTS',$3,$4,$5,$6,$7,$8, to_timestamp($9::double precision/1000))`,
          [crypto.randomUUID(), toUid, amount, afterIn.pointsBalance, `agent_transfer_in:${fromUid}:${key}`, transferId,
            `عملات محوّلة من وكيل (+${amount} نقطة)`, JSON.stringify({ transferId, fromUid, freeCoins: fundedFree, note: trimmedNote }), this.now()]
        );
        const ins = await c.query(
          `INSERT INTO agent_coin_transfers (id, from_uid, to_uid, coins, note, client_request_key, created_at)
           VALUES ($1,$2,$3,$4,$5,$6, to_timestamp($7::double precision/1000))
           RETURNING *`,
          [transferId, fromUid, toUid, amount, trimmedNote, key, nowMs]
        );
        await c.query(
          `INSERT INTO audit_logs (actor_uid, action, target_id, details) VALUES ($1,'AGENT_COINS_TRANSFERRED',$2,$3)`,
          [fromUid, toUid, JSON.stringify({ transferId, coins: amount, freeCoins: fundedFree })]
        );
        return {
          transfer: publicAgentTransfer({ id: ins.rows[0].id, fromUid, toUid, coins: amount, note: trimmedNote, createdAtMs: nowMs }),
          duplicate: false,
          senderWallet: afterOut
        };
      });
    } catch (err) {
      if (err && err.code === '23505') {
        const again = await readTransfer((sql, params) => this.pool.query(sql, params));
        if (again) return again;
      }
      throw err;
    }
  }

  async transferAgentGift({ uid, grantId, recipientUid, idempotencyKey }) {
    if (!this._agentRewardsEnabledSync()) {
      throw new CallEngineError('FEATURE_DISABLED', 'ميزة الوكلاء متوقفة مؤقتاً (AGENT_REWARDS_ENABLED) حتى يشغّلها المالك.', 503, { feature: 'AGENT_REWARDS_ENABLED' });
    }
    const fromUid = String(uid || '').trim();
    const toUid = String(recipientUid || '').trim();
    const key = String(idempotencyKey || '').trim();
    if (!key) throw new CallEngineError('IDEMPOTENCY_KEY_REQUIRED', 'طلب التحويل يحتاج مفتاح إعادة محاولة', 400);
    if (!toUid) throw new CallEngineError('INVALID_RECIPIENT', 'مستلم الهدية مطلوب', 400);
    if (toUid === fromUid) throw new CallEngineError('INVALID_RECIPIENT', 'لا يمكن إرسال الهدية إلى الحساب نفسه', 400);
    return this._withTx(async (c) => {
      const senderRes = await c.query(`SELECT uid, is_agent, deleted_at FROM users WHERE uid = $1`, [fromUid]);
      if (senderRes.rowCount === 0 || senderRes.rows[0].deleted_at) {
        throw new CallEngineError('USER_NOT_FOUND', 'لا يوجد حساب بهذا المعرّف.', 404);
      }
      if (senderRes.rows[0].is_agent !== true) {
        throw new CallEngineError('AGENT_ONLY', 'هذه الميزة للحسابات الوكيلة فقط: عملات المستخدم تبقى داخل حسابه.', 403, { badge: null });
      }
      const replay = await c.query(
        `SELECT * FROM agent_gift_grants WHERE agent_uid = $1 AND transfer_key = $2 LIMIT 1`,
        [fromUid, key]
      );
      if (replay.rowCount > 0) {
        const row = replay.rows[0];
        if (row.transferred_to_uid !== toUid) {
          throw new CallEngineError('IDEMPOTENCY_KEY_REUSED', 'مفتاح إعادة المحاولة استُخدم بتحويل مختلف', 409, { grantId: row.id });
        }
        return { grant: this._mapGiftGrant(row), duplicate: true };
      }
      const recipientRes = await c.query(`SELECT uid, deleted_at FROM users WHERE uid = $1`, [toUid]);
      if (recipientRes.rowCount === 0 || recipientRes.rows[0].deleted_at) {
        throw new CallEngineError('RECIPIENT_NOT_FOUND', 'المستلم غير موجود', 404);
      }
      const grantRes = await c.query(
        `SELECT * FROM agent_gift_grants WHERE id = $1 AND agent_uid = $2 FOR UPDATE`,
        [String(grantId || '').trim(), fromUid]
      );
      if (grantRes.rowCount === 0) {
        throw new CallEngineError('GIFT_GRANT_NOT_FOUND', 'لا توجد هدية بهذا المعرّف في حسابك', 404);
      }
      const grant = grantRes.rows[0];
      if (grant.status !== 'HELD') {
        throw new CallEngineError('GIFT_GRANT_ALREADY_TRANSFERRED', 'هذه الهدية أُرسلت بالفعل', 409, { transferredToUid: grant.transferred_to_uid });
      }
      const upd = await c.query(
        `UPDATE agent_gift_grants
            SET status = 'TRANSFERRED', transferred_to_uid = $2, transferred_at = NOW(), transfer_key = $3
          WHERE id = $1 AND status = 'HELD'
          RETURNING *`,
        [grant.id, toUid, key]
      );
      if (upd.rowCount === 0) {
        throw new CallEngineError('GIFT_GRANT_ALREADY_TRANSFERRED', 'هذه الهدية أُرسلت بالفعل', 409);
      }
      await c.query(
        `INSERT INTO audit_logs (actor_uid, action, target_id, details) VALUES ($1,'AGENT_GIFT_TRANSFERRED',$2,$3)`,
        [fromUid, toUid, JSON.stringify({ grantId: grant.id, giftId: grant.gift_id, issuanceId: grant.issuance_id })]
      );
      return { grant: this._mapGiftGrant(upd.rows[0]), duplicate: false };
    });
  }

  /** The program's view of one wallet, against Postgres. Null while the flag is off. */
  async _agentRewardsViewTx(c, uid, user) {
    if (!this._agentRewardsEnabledSync()) return null;
    const held = await c.query(
      `SELECT * FROM agent_gift_grants WHERE agent_uid = $1 AND status = 'HELD' ORDER BY created_at DESC LIMIT 20`,
      [uid]
    );
    const heldCount = await c.query(
      `SELECT COUNT(*)::int AS n FROM agent_gift_grants WHERE agent_uid = $1 AND status = 'HELD'`,
      [uid]
    );
    const received = await c.query(
      `SELECT * FROM agent_gift_grants WHERE transferred_to_uid = $1 AND status = 'TRANSFERRED' ORDER BY transferred_at DESC LIMIT 20`,
      [uid]
    );
    const receivedCount = await c.query(
      `SELECT COUNT(*)::int AS n FROM agent_gift_grants WHERE transferred_to_uid = $1 AND status = 'TRANSFERRED'`,
      [uid]
    );
    return {
      canTransfer: user.isAgent === true,
      heldGiftCount: Number(heldCount.rows[0]?.n || 0),
      heldGifts: held.rows.map((r) => publicGiftGrant(this._mapGiftGrant(r))),
      receivedGiftCount: Number(receivedCount.rows[0]?.n || 0),
      receivedGifts: received.rows.map((r) => publicGiftGrant(this._mapGiftGrant(r)))
    };
  }

  async getWalletSummary(uid, limit = 50) {
    return this._withTx(async (c) => {
      const { user, wallet } = await (this._readNoLockEnabled() ? this._readUserTx(c, { uid }) : this._ensureUserTx(c, { uid })); // a GET must not take a write lock: see _readUserTx
      const txRes = await c.query(
        `SELECT * FROM ledger_entries WHERE uid = $1 ORDER BY created_at DESC, id DESC LIMIT $2`,
        [uid, Math.max(1, Math.min(200, Number(limit) || 50))]
      );
      // One read of the config for the whole summary: the earnings availability and the transfer
      // rate both come from this row, and asking for it twice in one transaction bought nothing.
      const config = await this._getEconomyConfigTx(c);
      const availability = await this._earningsAvailabilityTx(c, uid, wallet, config);
      const rate = Number(config.coinTransferCoinsPerUsd);
      const badge = resolveAccountBadge(user, { enabled: this._agentRewardsEnabledSync() });
      const agentRewards = await this._agentRewardsViewTx(c, uid, user);
      return {
        user,
        wallet,
        ...(badge ? { badge } : {}),
        // Absent while the program is off, so an old client sees exactly today's payload.
        ...(agentRewards ? { agentRewards } : {}),
        // Absent, not false: an account without the switch gets no key at all.
        ...(user.coinTransferEnabled === true
          ? {
              coinTransfer: {
                rateCoinsPerUsd: Number.isFinite(rate) && rate > 0 ? rate : null,
                availableCoins: availability.availableEarningsCoins,
                unsettledCoins: availability.unsettledCoins,
                settlementHoldHours: availability.settlementHoldHours
              }
            }
          : {}),
        // The number createPayoutRequest checks: earnings out of the settlement hold.
        earningsAvailability: availability,
        subscription: await this._subscriptionViewTx(c, uid),
        transactions: txRes.rows.map((e) => ({
          id: Number(e.id),
          entryUuid: e.entry_uuid,
          uid: e.uid,
          type: e.entry_type,
          entryType: e.entry_type,
          bucket: e.bucket,
          amount: Number(e.delta),
          delta: Number(e.delta),
          balanceAfter: e.balance_after === null ? null : Number(e.balance_after), // null on a PLATFORM_REVENUE row: see migration 058
          idempotencyKey: e.idempotency_key,
          referenceId: e.reference_id || null,
          description: e.description,
          metadata: typeof e.metadata === 'string' ? JSON.parse(e.metadata) : (e.metadata || {}),
          timestamp: e.created_at ? new Date(e.created_at).getTime() : this.now(),
          createdAtMs: e.created_at ? new Date(e.created_at).getTime() : this.now()
        }))
      };
    });
  }

  async creditPlayPurchase({
    uid,
    displayName = '',
    email = '',
    packageId,
    productId,
    coinsCredited,
    priceUsd = 0,
    purchaseToken,
    orderId = null,
    purchaseState = 0,
    acknowledged = true,
    obfuscatedExternalAccountId = null,
    verificationSource = 'google_play_androidpublisher_v3',
    amountMicros = null,
    currencyCode = null
  }) {
    return this._withTx(async (c) => {
      const coins = Number(coinsCredited);
      if (!purchaseToken || !Number.isInteger(coins) || coins <= 0) {
        throw new CallEngineError('INVALID_IAP_PAYLOAD', 'بيانات شراء Google Play غير صالحة', 400);
      }
      const { user, wallet } = await this._ensureUserTx(c, { uid, displayName, email });
      assertAccountActive(user);

      const charge = resolveIapAmount({ priceUsd, amountMicros, currencyCode });
      const insTx = await c.query(
        `INSERT INTO iap_transactions
          (purchase_token, order_id, uid, package_id, product_id, coins_credited, amount_micros, currency_code, amount_source, purchase_state, acknowledged, obfuscated_external_account_id, verification_source)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
         ON CONFLICT (purchase_token) DO NOTHING
         RETURNING *`,
        [purchaseToken, orderId, uid, packageId, productId, coins, charge.amountMicros, charge.currencyCode, charge.amountSource, purchaseState, acknowledged, obfuscatedExternalAccountId, verificationSource]
      );
      if (insTx.rowCount === 0) {
        const existing = await c.query(`SELECT * FROM iap_transactions WHERE purchase_token = $1`, [purchaseToken]);
        const exRow = existing.rows[0];
        if (exRow && exRow.uid === uid) {
          return { wallet, creditedCoins: Number(exRow.coins_credited), duplicate: true, alreadyCredited: true };
        }
        throw new CallEngineError('DUPLICATE_PURCHASE_TOKEN_OTHER_USER', 'رمز الشراء مسجل لحساب مستخدم آخر', 409);
      }

      const currentDebt = wallet.debtCoins || 0;
      const debtSettled = Math.min(currentDebt, coins);
      const coinsToCredit = coins - debtSettled;

      // The row for this token is already inserted above, so "first" means no other row.
      // With the bonus switched off there is no query at all, so nothing else has to know.
      let firstPurchaseBonusCoins = 0;
      if (this.firstPurchaseBonusPercent > 0) {
        const prior = await c.query(
          `SELECT 1 FROM iap_transactions WHERE uid = $1 AND purchase_token <> $2 LIMIT 1`,
          [uid, purchaseToken]
        );
        if (prior.rowCount === 0) {
          firstPurchaseBonusCoins = Math.min(
            FIRST_PURCHASE_BONUS_MAX_COINS,
            Math.floor((coins * this.firstPurchaseBonusPercent) / 100)
          );
        }
      }

      const upd = await c.query(
        `UPDATE wallet_accounts
         SET points_balance = points_balance + $1,
             debt_coins = debt_coins - $2,
             total_accumulated_points = total_accumulated_points + $3,
             updated_at = NOW()
         WHERE uid = $4
         RETURNING *`,
        [coinsToCredit, debtSettled, coins, uid]
      );
      let updatedWallet = this._mapWallet(upd.rows[0]);

      if (debtSettled > 0) {
        await c.query(
          `INSERT INTO ledger_entries (entry_uuid, uid, entry_type, bucket, delta, balance_after, idempotency_key, reference_id, description, metadata, created_at)
           VALUES ($1,$2,'PURCHASE_DEBT_SETTLEMENT','DEBT',$3,$4,$5,$6,$7,$8, to_timestamp($9::double precision/1000))`,
          [crypto.randomUUID(), uid, -debtSettled, updatedWallet.debtCoins, `debt_settle_${purchaseToken}`, orderId || purchaseToken, `سداد مديونية سابقة من شحن Google Play (-${debtSettled} نقطة دين)`, JSON.stringify({ purchaseToken, debtSettled }),
            this.now()
          ]
        );
      }

      await c.query(
        `INSERT INTO ledger_entries (entry_uuid, uid, entry_type, bucket, delta, balance_after, idempotency_key, reference_id, description, metadata, created_at)
         VALUES ($1,$2,'PURCHASE','POINTS',$3,$4,$5,$6,$7,$8, to_timestamp($9::double precision/1000))`,
        [crypto.randomUUID(), uid, coinsToCredit, updatedWallet.pointsBalance, `iap_${purchaseToken}`, orderId || purchaseToken, debtSettled > 0 ? `شحن Google Play (+${coins} نقطة، سدد منها ${debtSettled} دين، والمضاف ${coinsToCredit})` : `شحن Google Play (+${coins} نقطة)`, JSON.stringify({ packageId, productId, verificationSource, debtSettled, paidCoins: coinsToCredit }),
          this.now()
        ]
      );

      if (firstPurchaseBonusCoins > 0) {
        const bonusUpd = await c.query(
          `UPDATE wallet_accounts
           SET points_balance = points_balance + $1,
               free_coins_remaining = free_coins_remaining + $1,
               total_accumulated_points = total_accumulated_points + $1,
               updated_at = NOW()
           WHERE uid = $2
           RETURNING *`,
          [firstPurchaseBonusCoins, uid]
        );
        updatedWallet = this._mapWallet(bonusUpd.rows[0]);
        await c.query(
          `INSERT INTO ledger_entries (entry_uuid, uid, entry_type, bucket, delta, balance_after, idempotency_key, reference_id, description, metadata, created_at)
           VALUES ($1,$2,'FIRST_PURCHASE_BONUS','POINTS',$3,$4,$5,$6,$7,$8, to_timestamp($9::double precision/1000))`,
          [
            crypto.randomUUID(),
            uid,
            firstPurchaseBonusCoins,
            updatedWallet.pointsBalance,
            `iap_bonus_${purchaseToken}`,
            orderId || purchaseToken,
            `مكافأة أول شحنة (+${firstPurchaseBonusCoins} نقطة، ${this.firstPurchaseBonusPercent}%)`,
            JSON.stringify({ purchaseToken, packageId, percent: this.firstPurchaseBonusPercent, freeCoins: firstPurchaseBonusCoins }),
            this.now()
          ]
        );
      }

      await c.query(
        `INSERT INTO audit_logs (actor_uid, action, target_id, details)
         VALUES ($1, 'IAP_PURCHASE_CREDITED', $2, $3)`,
        [uid, packageId, JSON.stringify({ coinsCredited: coins, debtSettled, orderId, firstPurchaseBonusCoins })]
      );

      return { wallet: updatedWallet, creditedCoins: coins, debtSettled, firstPurchaseBonusCoins, duplicate: false, alreadyCredited: false };
    });
  }

  async holdCoins({ uid, amount, purpose = 'MATCH_HOLD', referenceId = null, idempotencyKey }) {
    return this._withTx(async (c) => {
      const holdAmount = Number(amount);
      if (!Number.isInteger(holdAmount) || holdAmount <= 0) {
        throw new CallEngineError('INVALID_AMOUNT', 'قيمة الحجز يجب أن تكون عدداً صحيحاً موجباً', 400);
      }
      const key = String(idempotencyKey || `hold_${uid}_${crypto.randomUUID()}`);
      await this._lockIdempotencyKeyTx(c, key);
      const existingHold = await c.query(`SELECT * FROM ledger_holds WHERE idempotency_key = $1`, [key]);
      if (existingHold.rowCount > 0) {
        const h = this._mapHold(existingHold.rows[0]);
        const { wallet } = await this._ensureUserTx(c, { uid: h.uid });
        return { hold: h, wallet, duplicate: true };
      }

      const { user, wallet } = await this._ensureUserTx(c, { uid });
      assertAdultVerified(user);
      if ((wallet.debtCoins || 0) > 0) {
        throw new CallEngineError('ACCOUNT_HAS_DEBT', 'لا يمكن حجز النقاط لوجود مديونية مستردات على الحساب.', 403, {
          debtCoins: wallet.debtCoins
        });
      }
      if (wallet.pointsBalance < holdAmount) {
        throw new CallEngineError('INSUFFICIENT_COINS', 'رصيد النقاط غير كافٍ لحجز العملية', 402, {
          balance: wallet.pointsBalance,
          required: holdAmount
        });
      }

      // Free coins are spent first, and the hold records how much of it was free so a release can
      // put it back on that side even if a purchase lands while it is held.
      const freeHeld = Math.min(wallet.freeCoinsRemaining || 0, holdAmount);
      const upd = await c.query(
        `UPDATE wallet_accounts
         SET points_balance = points_balance - $1,
             free_coins_remaining = free_coins_remaining - $3,
             held_coins = held_coins + $1,
             updated_at = NOW()
         WHERE uid = $2 AND points_balance >= $1 AND free_coins_remaining >= $3
         RETURNING *`,
        [holdAmount, uid, freeHeld]
      );
      if (upd.rowCount === 0) {
        throw new CallEngineError('INSUFFICIENT_COINS', 'رصيد النقاط غير كافٍ', 402);
      }
      const updatedWallet = this._mapWallet(upd.rows[0]);
      const holdId = `hold_${crypto.randomUUID()}`;
      const ins = await c.query(
        `INSERT INTO ledger_holds (hold_id, uid, purpose, reference_id, amount_coins, idempotency_key, free_coins_held)
         VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
        [holdId, uid, String(purpose || 'MATCH_HOLD'), referenceId, holdAmount, key, freeHeld]
      );

      await c.query(
        `INSERT INTO ledger_entries (entry_uuid, uid, entry_type, bucket, delta, balance_after, idempotency_key, reference_id, description, metadata, created_at)
         VALUES ($1,$2,'HOLD_RESERVE','POINTS',$3,$4,$5,$6,$7,$8, to_timestamp($9::double precision/1000))`,
        [crypto.randomUUID(), uid, -holdAmount, updatedWallet.pointsBalance, `hold_res_${key}`, holdId, `حجز مؤقت (${purpose}) (-${holdAmount} نقطة)`, JSON.stringify({ holdId, purpose, referenceId, freeCoins: freeHeld }),
          this.now()
        ]
      );

      return { hold: this._mapHold(ins.rows[0]), wallet: updatedWallet, duplicate: false };
    });
  }

  async captureHold(args) {
    return this._withTx((c) => this._captureHoldTx(c, args));
  }

  async _captureHoldTx(c, {
    holdId,
    captureAmount = null,
    entryType = 'MATCH_SPEND',
    description = null,
    creditPlatformRevenue = true,
    idempotencyKey = null
  }) {
    const hRes = await c.query(`SELECT * FROM ledger_holds WHERE hold_id = $1 FOR UPDATE`, [holdId]);
    if (hRes.rowCount === 0) throw new CallEngineError('HOLD_NOT_FOUND', 'سجل الحجز غير موجود', 404);
    const hold = this._mapHold(hRes.rows[0]);
    const capKey = String(idempotencyKey || `capture_${holdId}`);

    if (hold.status !== 'ACTIVE') {
      const existingCap = await c.query(`SELECT 1 FROM ledger_entries WHERE idempotency_key IN ($1, $2)`, [`${capKey}_cap`, `${capKey}_rel`]);
      if (hold.status === 'CAPTURED' && existingCap.rowCount > 0) {
        const { wallet } = await this._ensureUserTx(c, { uid: hold.uid });
        return { hold, wallet, duplicate: true };
      }
      throw new CallEngineError('HOLD_ALREADY_SETTLED', 'تمت تسوية هذا الحجز مسبقاً', 409);
    }

    const remaining = hold.amountCoins - hold.capturedCoins - hold.releasedCoins;
    const toCapture = captureAmount === null || captureAmount === undefined ? remaining : Number(captureAmount);
    if (!Number.isInteger(toCapture) || toCapture < 0 || toCapture > remaining) {
      throw new CallEngineError('INVALID_CAPTURE_AMOUNT', 'مبلغ الالتقاط يتجاوز الرصيد المحجوز', 400);
    }
    const toRelease = remaining - toCapture;

    await this._ensureUserTx(c, { uid: hold.uid });
    // The captured coins are spent, so their free part leaves the hold without coming back; the
    // released part returns to the wallet on the side it was taken from.
    const freeOfCaptured = Math.min(hold.freeCoinsHeld || 0, toCapture);
    const freeOfReleased = Math.min((hold.freeCoinsHeld || 0) - freeOfCaptured, toRelease);
    const upd = await c.query(
      `UPDATE wallet_accounts
       SET held_coins = held_coins - $1,
           points_balance = points_balance + $2,
           total_points_spent = total_points_spent + $3,
           free_coins_remaining = free_coins_remaining + $5,
           updated_at = NOW()
       WHERE uid = $4 AND held_coins >= $1
       RETURNING *`,
      [remaining, toRelease, toCapture, hold.uid, freeOfReleased]
    );
    if (upd.rowCount === 0) throw new CallEngineError('HELD_BALANCE_CORRUPT', 'رصيد الحجز غير متطابق', 409);
    const updatedWallet = this._mapWallet(upd.rows[0]);

    const hUpd = await c.query(
      `UPDATE ledger_holds
       SET captured_coins = captured_coins + $1,
           released_coins = released_coins + $2,
           free_coins_held = GREATEST(0, free_coins_held - $4),
           status = 'CAPTURED',
           settled_at = NOW()
       WHERE hold_id = $3 RETURNING *`,
      [toCapture, toRelease, holdId, freeOfCaptured + freeOfReleased]
    );

    if (toRelease > 0) {
      await c.query(
        `INSERT INTO ledger_entries (entry_uuid, uid, entry_type, bucket, delta, balance_after, idempotency_key, reference_id, description, metadata, created_at)
         VALUES ($1,$2,'HOLD_RELEASE','POINTS',$3,$4,$5,$6,$7,$8, to_timestamp($9::double precision/1000))`,
        [crypto.randomUUID(), hold.uid, toRelease, updatedWallet.pointsBalance, `${capKey}_rel`, holdId, `فك جزء غير مستخدم من الحجز (+${toRelease} نقطة)`, JSON.stringify({ holdId, freeCoins: freeOfReleased }),
          this.now()
        ]
      );
    }
    if (toCapture > 0) {
      await c.query(
        `INSERT INTO ledger_entries (entry_uuid, uid, entry_type, bucket, delta, balance_after, idempotency_key, reference_id, description, metadata, created_at)
         VALUES ($1,$2,$3,'HELD_POINTS',$4,$5,$6,$7,$8,$9, to_timestamp($10::double precision/1000))`,
        [crypto.randomUUID(), hold.uid, entryType, -toCapture, updatedWallet.heldCoins, `${capKey}_cap`, hold.referenceId || holdId, description || `تأكيد خصم محجوز (${toCapture} نقطة)`, JSON.stringify({ holdId, purpose: hold.purpose, freeCoins: freeOfCaptured }),
          this.now()
        ]
      );
      if (creditPlatformRevenue) {
        await this._creditPlatformRevenueTx(c, {
          amount: toCapture,
          idempotencyKey: `${capKey}_plat`,
          referenceId: hold.referenceId || holdId,
          description: `إيراد منصة من التزام محجوز (${entryType}) (+${toCapture} نقطة)`,
          metadata: { uid: hold.uid, holdId, entryType }
        });
      }
    }

    return { hold: this._mapHold(hUpd.rows[0]), wallet: updatedWallet, duplicate: false };
  }

  /**
   * Give back coins that were already captured for a match that never started.
   * Used when the second capture of a pair fails after the first one took money.
   */
  async refundMatchCapture(args) {
    return this._withTx((c) => this._refundMatchCaptureTx(c, args));
  }

  async _refundMatchCaptureTx(c, { uid, amount, matchId, reason = 'MATCH_FAILED', description = null }) {
    const safeAmount = Number(amount);
    if (!Number.isInteger(safeAmount) || safeAmount <= 0) {
      throw new CallEngineError('INVALID_REFUND_AMOUNT', 'مبلغ الاسترداد غير صالح', 400);
    }
    const key = `match_refund_${matchId}_${uid}`;
    await this._lockIdempotencyKeyTx(c, key);
    const dupRes = await c.query(`SELECT * FROM ledger_entries WHERE idempotency_key = $1`, [key]);
    if (dupRes.rowCount > 0) {
      const { wallet } = await this._ensureUserTx(c, { uid });
      return { wallet, duplicate: true };
    }
    const upd = await c.query(
      `UPDATE wallet_accounts SET points_balance = points_balance + $1, free_coins_remaining = free_coins_remaining + $1, total_points_spent = GREATEST(0, total_points_spent - $1), updated_at = NOW() WHERE uid = $2 RETURNING *`,
      [safeAmount, uid]
    );
    await c.query(
      `INSERT INTO ledger_entries (entry_uuid, uid, entry_type, bucket, delta, balance_after, idempotency_key, reference_id, description, metadata, created_at)
       VALUES ($1,$2,'MATCH_REFUND','POINTS',$3,$4,$5,$6,$7,$8, to_timestamp($9::double precision/1000))`,
      [
        crypto.randomUUID(),
        uid,
        safeAmount,
        Number(upd.rows[0].points_balance),
        key,
        matchId,
        description || `استرداد نقاط مطابقة لم تبدأ (+${safeAmount} نقطة)`,
        JSON.stringify({ matchId, reason, freeCoins: safeAmount }),
        this.now()
      ]
    );
    // Clamp the reversal to what the treasury actually holds; wallet_accounts.platform_revenue_coins
    // has CHECK (platform_revenue_coins >= 0), so reversing more than that used to violate the
    // CHECK, roll the whole transaction back and leave the user charged for a match that never
    // started. The uncovered part is minted as PLATFORM_ABSORBED_REFUND, which reconcileLedger
    // already counts as a mint, so conservation stays exact.
    // What the treasury holds, for the clamp: the wallet column the charge still moves, or, with the
    // snapshot flag on, the sum of the ledger, because the charge no longer maintains that column and
    // a stale zero would absorb a refund the treasury could have covered.
    // The uncovered part is minted as PLATFORM_ABSORBED_REFUND, which reconcileLedger counts as a mint.
    const held = await this._reversablePlatformRevenueTx(c);
    const reversable = Math.min(safeAmount, Math.max(0, held));
    const absorbed = safeAmount - reversable;
    if (reversable > 0) {
      await this._creditPlatformRevenueTx(c, {
        amount: -reversable,
        idempotencyKey: `${key}_plat`,
        referenceId: matchId,
        description: `تسوية إيراد منصة بعد استرداد مطابقة (-${reversable} نقطة)`,
        metadata: { uid, matchId, reason, absorbedByPlatform: absorbed },
        allowNegative: true
      });
    }
    if (absorbed > 0) {
      const tot = await c.query(
        `SELECT COALESCE(SUM(delta), 0) AS total FROM ledger_entries WHERE uid = $1 AND bucket = 'PLATFORM_ABSORBED_REFUNDS'`,
        [PLATFORM_TREASURY_UID]
      );
      await c.query(
        `INSERT INTO ledger_entries (entry_uuid, uid, entry_type, bucket, delta, balance_after, idempotency_key, reference_id, description, metadata, created_at)
         VALUES ($1,$2,'PLATFORM_ABSORBED_REFUND','PLATFORM_ABSORBED_REFUNDS',$3,$4,$5,$6,$7,$8, to_timestamp($9::double precision/1000))`,
        [crypto.randomUUID(), PLATFORM_TREASURY_UID, absorbed, Number(tot.rows[0].total) + absorbed, `${key}_absorbed`, matchId,
          `المنصة تحملت فرق استرداد مطابقة (${absorbed} نقطة)`, JSON.stringify({ uid, matchId, reason, absorbedByPlatform: absorbed }),
          this.now()
          ]
      );
    }
    return { wallet: this._mapWallet(upd.rows[0]), duplicate: false, absorbedByPlatform: absorbed };
  }

  async settleMatchHolds({ captures, refunds }) {
    return this._withTx(async (c) => {
      let callerCapture;
      for (const capture of captures) callerCapture = await this._captureHoldTx(c, capture);
      const filterRefunds = [];
      for (const refund of refunds) filterRefunds.push(await this._refundMatchCaptureTx(c, refund));
      return { callerCapture, filterRefunds };
    });
  }

  async releaseHold({ holdId, reason = 'HOLD_RELEASED', idempotencyKey = null }) {
    return this._withTx(async (c) => {
      const hRes = await c.query(`SELECT * FROM ledger_holds WHERE hold_id = $1 FOR UPDATE`, [holdId]);
      if (hRes.rowCount === 0) throw new CallEngineError('HOLD_NOT_FOUND', 'سجل الحجز غير موجود', 404);
      const hold = this._mapHold(hRes.rows[0]);
      if (hold.status === 'RELEASED') {
        const { wallet } = await this._ensureUserTx(c, { uid: hold.uid });
        return { hold, wallet, duplicate: true };
      }
      if (hold.status !== 'ACTIVE') {
        throw new CallEngineError('HOLD_ALREADY_SETTLED', 'لا يمكن فك حجز تم التقاطه مسبقاً', 409);
      }

      const remaining = hold.amountCoins - hold.capturedCoins - hold.releasedCoins;
      // Computed before the row goes in so the row can record which side comes back.
      const freeRestored = Math.min(hold.freeCoinsHeld || 0, remaining);
      const { wallet: preWallet } = await this._ensureUserTx(c, { uid: hold.uid });
      const relKey = String(idempotencyKey || `rel_${holdId}`);

      // The ledger row goes in before the wallet moves. The ledger is append-only, so a release that
      // credited the wallet with no row behind it could never be repaired, and ON CONFLICT DO
      // NOTHING let exactly that happen on a key collision. A collision now leaves the wallet
      // untouched and reports the duplicate; a hold short of its own release throws, as captureHold
      // does for the same corruption, instead of clamping to zero.
      const ins = await c.query(
        `INSERT INTO ledger_entries (entry_uuid, uid, entry_type, bucket, delta, balance_after, idempotency_key, reference_id, description, metadata, created_at)
         VALUES ($1,$2,'HOLD_RELEASE','POINTS',$3,$4,$5,$6,$7,$8, to_timestamp($9::double precision/1000))
         ON CONFLICT (idempotency_key) DO NOTHING
         RETURNING entry_uuid`,
        [crypto.randomUUID(), hold.uid, remaining, preWallet.pointsBalance + remaining, relKey, holdId, `استرجاع حجز غير مستخدم (${reason}) (+${remaining} نقطة)`, JSON.stringify({ holdId, reason, freeCoins: freeRestored }),
          this.now()
        ]
      );
      if (ins.rowCount === 0) {
        const { wallet } = await this._ensureUserTx(c, { uid: hold.uid });
        return { hold, wallet, duplicate: true };
      }

      const upd = await c.query(
        `UPDATE wallet_accounts
         SET held_coins = held_coins - $1,
             points_balance = points_balance + $1,
             free_coins_remaining = free_coins_remaining + $3,
             updated_at = NOW()
         WHERE uid = $2 AND held_coins >= $1 RETURNING *`,
        [remaining, hold.uid, freeRestored]
      );
      if (upd.rowCount === 0) throw new CallEngineError('HELD_BALANCE_CORRUPT', 'رصيد الحجز غير متطابق', 409);
      const updatedWallet = this._mapWallet(upd.rows[0]);
      const hUpd = await c.query(
        `UPDATE ledger_holds SET released_coins = released_coins + $1, free_coins_held = GREATEST(0, free_coins_held - $3), status = 'RELEASED', settled_at = NOW() WHERE hold_id = $2 RETURNING *`,
        [remaining, holdId, freeRestored]
      );

      return { hold: this._mapHold(hUpd.rows[0]), wallet: updatedWallet, duplicate: false };
    });
  }

  async spendCoins({ uid, amount, entryType = 'MATCH_SPEND', description, idempotencyKey, referenceId = null, metadata = {}, fromClient = true }) {
    return this._withTx(async (c) => {
      const entryTypeAllowed = fromClient
        ? ALLOWED_CLIENT_SPEND_ENTRY_TYPES.has(entryType)
        : (ALLOWED_CLIENT_SPEND_ENTRY_TYPES.has(entryType) || SERVER_ONLY_SPEND_ENTRY_TYPES.has(entryType));
      if (!entryTypeAllowed) {
        throw new CallEngineError('INVALID_ENTRY_TYPE', 'نوع عملية الخصم غير مسموح به', 400, { entryType });
      }
      const spendAmount = Number(amount);
      if (!Number.isInteger(spendAmount) || spendAmount <= 0) {
        throw new CallEngineError('INVALID_AMOUNT', 'قيمة الخصم غير صالحة', 400);
      }
      const key = String(idempotencyKey || `spend_${uid}_${crypto.randomUUID()}`);
      await this._lockIdempotencyKeyTx(c, key);
      const existing = await c.query(`SELECT * FROM ledger_entries WHERE idempotency_key = $1`, [key]);
      if (existing.rowCount > 0) {
        const { wallet } = await this._moneyEnsure(c, { uid });
        return { wallet, duplicate: true };
      }

      const { user, wallet } = await this._moneyEnsure(c, { uid });
      assertAdultVerified(user);
      if ((wallet.debtCoins || 0) > 0) {
        throw new CallEngineError('ACCOUNT_HAS_DEBT', 'لا يمكن استخدام النقاط لوجود مديونية مستردات على الحساب. يرجى سداد المديونية أولاً.', 403, {
          debtCoins: wallet.debtCoins
        });
      }
      if (wallet.pointsBalance < spendAmount) {
        throw new CallEngineError('INSUFFICIENT_COINS', 'رصيد النقاط غير كافٍ لإتمام العملية', 402);
      }

      const freeSpent = Math.min(wallet.freeCoinsRemaining || 0, spendAmount);
      const upd = await c.query(
        `UPDATE wallet_accounts
         SET points_balance = points_balance - $1,
             free_coins_remaining = free_coins_remaining - $3,
             total_points_spent = total_points_spent + $1,
             updated_at = NOW()
         WHERE uid = $2 AND points_balance >= $1 AND free_coins_remaining >= $3
         RETURNING *`,
        [spendAmount, uid, freeSpent]
      );
      const updatedWallet = this._mapWallet(upd.rows[0]);
      const safeDescription = sanitizeSpendDescription(entryType, description);
      await c.query(
        `INSERT INTO ledger_entries (entry_uuid, uid, entry_type, bucket, delta, balance_after, idempotency_key, reference_id, description, metadata, created_at)
         VALUES ($1,$2,$3,'POINTS',$4,$5,$6,$7,$8,$9, to_timestamp($10::double precision/1000))`,
        [crypto.randomUUID(), uid, entryType, -spendAmount, updatedWallet.pointsBalance, key, referenceId, safeDescription, JSON.stringify({ ...metadata, freeCoins: freeSpent, paidCoins: spendAmount - freeSpent }),
          this.now()
        ]
      );

      await this._creditPlatformRevenueTx(c, {
        amount: spendAmount,
        idempotencyKey: `${key}_plat`,
        referenceId,
        description: `إيراد منصة (${entryType}) (+${spendAmount} نقطة)`,
        metadata: { uid, entryType }
      });

      return { wallet: updatedWallet, duplicate: false };
    });
  }

  async claimDailyBonus({ uid, deviceId = null }) {
    return this._withTx(async (c) => {
      const { user, wallet } = await this._ensureUserTx(c, { uid });
      assertAccountActive(user);
      const nowMs = this.now();
      if (wallet.lastDailyClaimMs > 0 && nowMs - wallet.lastDailyClaimMs < DAILY_CLAIM_COOLDOWN_MS) {
        throw new CallEngineError('DAILY_BONUS_COOLDOWN', 'تم استلام المكافأة اليومية بالفعل. حاول بعد 24 ساعة.', 429);
      }

      const config = await this._getEconomyConfigTx(c);
      const dayKey = new Date(nowMs).toISOString().slice(0, 10);
      const deviceHash = requireDeviceHash(deviceId);

      if (deviceHash) {
        const dRes = await c.query(
          `SELECT * FROM daily_device_claims WHERE device_hash = $1 AND day_key = $2 FOR UPDATE`,
          [deviceHash, dayKey]
        );
        const dRow = dRes.rows[0];
        if (dRow) {
          const lastDevMs = Number(dRow.last_daily_claim_ms || 0);
          if (lastDevMs > 0 && nowMs - lastDevMs < DAILY_CLAIM_COOLDOWN_MS) {
            throw new CallEngineError('DAILY_BONUS_DEVICE_COOLDOWN', 'تم استلام المكافأة اليومية على هذا الجهاز بالفعل اليوم.', 429);
          }
          if (Number(dRow.free_coins_claimed || 0) + DAILY_BONUS_COINS > config.dailyFreeRewardCapCoins) {
            throw new CallEngineError('DAILY_REWARD_CAP_REACHED', 'تم بلوغ الحد الأقصى اليومي للنقاط المجانية على هذا الجهاز.', 429);
          }
        }
      }

      const freeRes = await c.query(
        `SELECT COALESCE(SUM(delta), 0)::bigint AS total_free
         FROM ledger_entries
         WHERE uid = $1 AND entry_type IN ('DAILY_FREE', 'MISSION_REWARD')
           AND (
             metadata->>'dayKey' = $2
             OR (metadata->>'dayKey' IS NULL AND created_at >= ($2 || 'T00:00:00Z')::timestamptz AND created_at < (($2::date + INTERVAL '1 day')::timestamptz))
           )`,
        [uid, dayKey]
      );
      const userFreeToday = Number(freeRes.rows[0]?.total_free || 0);
      if (userFreeToday + DAILY_BONUS_COINS > config.dailyFreeRewardCapCoins) {
        throw new CallEngineError('DAILY_REWARD_CAP_REACHED', 'تم بلوغ الحد الأقصى اليومي للنقاط المجانية لهذا الحساب.', 429);
      }

      const upd = await c.query(
        `UPDATE wallet_accounts
         SET points_balance = points_balance + $1,
             free_coins_remaining = free_coins_remaining + $1,
             total_accumulated_points = total_accumulated_points + $1,
             last_daily_claim_ms = $2,
             updated_at = NOW()
         WHERE uid = $3 RETURNING *`,
        [DAILY_BONUS_COINS, nowMs, uid]
      );
      const updatedWallet = this._mapWallet(upd.rows[0]);

      if (deviceHash) {
        await c.query(
          `INSERT INTO daily_device_claims (device_hash, day_key, last_daily_claim_ms, free_coins_claimed)
           VALUES ($1,$2,$3,$4)
           ON CONFLICT (device_hash, day_key) DO UPDATE SET
             last_daily_claim_ms = EXCLUDED.last_daily_claim_ms,
             free_coins_claimed = daily_device_claims.free_coins_claimed + $4,
             updated_at = NOW()`,
          [deviceHash, dayKey, nowMs, DAILY_BONUS_COINS]
        );
      }

      await c.query(
        `INSERT INTO ledger_entries (entry_uuid, uid, entry_type, bucket, delta, balance_after, idempotency_key, description, metadata, created_at)
         VALUES ($1,$2,'DAILY_FREE','POINTS',$3,$4,$5,$6,$7, to_timestamp($8::double precision/1000))`,
        [crypto.randomUUID(), uid, DAILY_BONUS_COINS, updatedWallet.pointsBalance, `daily_${uid}_${dayKey}_${nowMs}`, `مكافأة الدخول اليومي (+${DAILY_BONUS_COINS} نقطة)`, JSON.stringify({ dayKey, freeCoins: DAILY_BONUS_COINS }),
          this.now()
        ]
      );
      return { wallet: updatedWallet, creditedCoins: DAILY_BONUS_COINS };
    });
  }

  async claimMissionReward({ uid, missionId, deviceId = null }) {
    return this._withTx(async (c) => {
      const cleanId = String(missionId || '').trim();
      const mission = SERVER_MISSION_CATALOG[cleanId];
      if (!mission) {
        throw new CallEngineError('INVALID_MISSION', 'معرف المهمة غير صالح أو غير موثق من الخادم', 400);
      }
      const { user } = await this._ensureUserTx(c, { uid });
      assertAccountActive(user);

      const nowMs = this.now();
      const dayKey = new Date(nowMs).toISOString().slice(0, 10);
      const idempotencyKey = `mission_${uid}_${dayKey}_${cleanId}`;
      await this._lockIdempotencyKeyTx(c, idempotencyKey);
      const existing = await c.query(`SELECT * FROM ledger_entries WHERE idempotency_key = $1`, [idempotencyKey]);
      if (existing.rowCount > 0) {
        throw new CallEngineError('MISSION_ALREADY_CLAIMED', 'تم استلام مكافأة هذه المهمة اليوم بالفعل.', 409);
      }

      const actRes = await c.query(
        `SELECT activity_count FROM daily_activity_counters WHERE uid = $1 AND day_key = $2 AND activity_type = $3`,
        [uid, dayKey, mission.requiredActivity]
      );
      const activityCount = Number(actRes.rows[0]?.activity_count || 0);
      if (activityCount < mission.minCount) {
        throw new CallEngineError(
          'MISSION_NOT_VERIFIED',
          `لم يتم تسجيل نشاط فعلي كافٍ على الخادم لإكمال مهمة (${mission.description}).`,
          403
        );
      }

      const config = await this._getEconomyConfigTx(c);
      const rewardCoins = mission.rewardCoins;
      const freeRes = await c.query(
        `SELECT COALESCE(SUM(delta), 0)::bigint AS total_free
         FROM ledger_entries
         WHERE uid = $1 AND entry_type IN ('DAILY_FREE', 'MISSION_REWARD')
           AND (
             metadata->>'dayKey' = $2
             OR (metadata->>'dayKey' IS NULL AND created_at >= ($2 || 'T00:00:00Z')::timestamptz AND created_at < (($2::date + INTERVAL '1 day')::timestamptz))
           )`,
        [uid, dayKey]
      );
      const userFreeToday = Number(freeRes.rows[0]?.total_free || 0);
      if (userFreeToday + rewardCoins > config.dailyFreeRewardCapCoins) {
        throw new CallEngineError('DAILY_REWARD_CAP_REACHED', 'تم بلوغ الحد الأقصى اليومي للنقاط المجانية لهذا الحساب.', 429);
      }

      // Required, not optional: the route already refuses a request with no device id, and a store
      // that skipped its own ceiling when the id was missing was the hole the route was covering.
      const deviceHash = requireDeviceHash(deviceId);
      const dRes = await c.query(
        `SELECT free_coins_claimed FROM daily_device_claims WHERE device_hash = $1 AND day_key = $2 FOR UPDATE`,
        [deviceHash, dayKey]
      );
      const claimedOnDevice = Number(dRes.rows[0]?.free_coins_claimed || 0);
      if (claimedOnDevice + rewardCoins > config.dailyFreeRewardCapCoins) {
        throw new CallEngineError('DAILY_REWARD_CAP_REACHED', 'تم بلوغ الحد الأقصى اليومي للنقاط المجانية على هذا الجهاز.', 429);
      }
      await c.query(
        `INSERT INTO daily_device_claims (device_hash, day_key, last_daily_claim_ms, free_coins_claimed)
         VALUES ($1,$2,0,$3)
         ON CONFLICT (device_hash, day_key) DO UPDATE SET
           free_coins_claimed = daily_device_claims.free_coins_claimed + $3,
           updated_at = NOW()`,
        [deviceHash, dayKey, rewardCoins]
      );

      const upd = await c.query(
        `UPDATE wallet_accounts
         SET points_balance = points_balance + $1,
             free_coins_remaining = free_coins_remaining + $1,
             total_accumulated_points = total_accumulated_points + $1,
             updated_at = NOW()
         WHERE uid = $2 RETURNING *`,
        [rewardCoins, uid]
      );
      const updatedWallet = this._mapWallet(upd.rows[0]);
      await c.query(
        `INSERT INTO ledger_entries (entry_uuid, uid, entry_type, bucket, delta, balance_after, idempotency_key, reference_id, description, metadata, created_at)
         VALUES ($1,$2,'MISSION_REWARD','POINTS',$3,$4,$5,$6,$7,$8, to_timestamp($9::double precision/1000))`,
        [crypto.randomUUID(), uid, rewardCoins, updatedWallet.pointsBalance, idempotencyKey, cleanId, `مكافأة مهمة يومية موثقة (${cleanId}) (+${rewardCoins} نقطة)`, JSON.stringify({ dayKey, missionId: cleanId, freeCoins: rewardCoins }),
          this.now()
        ]
      );
      return { wallet: updatedWallet, creditedCoins: rewardCoins };
    });
  }

  /** The rate an agent will actually be paid: its primary's live rate, or its own when it has none. */
  async _liveAgentRateTx(c, agentUid) {
    const mem = await c.query(`SELECT parent_agent_uid FROM agency_memberships WHERE uid = $1`, [agentUid]);
    const parentUid = mem.rows[0]?.parent_agent_uid || null;
    const holderUid = parentUid || agentUid;
    const holder = await c.query(`SELECT agent_commission_percent, deleted_at FROM users WHERE uid = $1`, [holderUid]);
    if (holder.rowCount === 0 || holder.rows[0].deleted_at) {
      const own = await c.query(`SELECT agent_commission_percent FROM users WHERE uid = $1`, [agentUid]);
      const config = await this._getEconomyConfigTx(c);
      return Number(own.rows[0]?.agent_commission_percent ?? config.agentCommissionPercent);
    }
    return Number(holder.rows[0].agent_commission_percent);
  }

  /**
   * Every host rate below an agent, at any depth.
   *
   * The memory store has the same walk as `_attributedHostRatesSync`. A primary's rate applies to the
   * hosts of the agents under it, so the ceiling it must respect is set by the whole subtree; a
   * direct-children scan would read no hosts for a primary that works through secondaries and would
   * let it set any rate it liked. `role` is filtered at the end, not on the way down, because a host
   * can hang below a host and its rate clips a gift to it like any other.
   */
  async _attributedHostRatesTx(client, agentUid) {
    const res = await client.query(
      `WITH RECURSIVE below AS (
         SELECT uid, role FROM agency_memberships WHERE parent_agent_uid = $1
         UNION
         SELECT m.uid, m.role FROM agency_memberships m JOIN below ON m.parent_agent_uid = below.uid
       )
       SELECT u.host_commission_percent FROM below
         JOIN users u ON u.uid = below.uid
        WHERE below.role = 'HOST'`,
      [agentUid]
    );
    return res.rows.map((r) => Number(r.host_commission_percent));
  }

  /**
   * The highest agent rate this primary can offer without the split clipping it.
   *
   * One rule, three callers now: the admin rate change, the invite, and the accept. A second copy of
   * this arithmetic that disagreed by one point would be the defect it exists to prevent.
   */
  async _agentRateCeilingForPrimaryTx(client, primaryUid, config = null) {
    const ceilingConfig = config || await this._getEconomyConfigTx(client);
    const rates = await this._attributedHostRatesTx(client, primaryUid);
    // With no hosts yet the economy default stands in, exactly as the admin path does it: a rate set
    // before attribution cannot be the one that clips later, because attribution checks the pair.
    const maxHostRate = rates.length > 0 ? Math.max(...rates) : ceilingConfig.hostCommissionPercent;
    return { maxHostRate, ceiling: agentRateCeiling(maxHostRate, ceilingConfig.minPlatformPercent) };
  }

  /**
   * Expire one stale offer BEFORE the transaction that is about to refuse it opens.
   *
   * The refusal throws and the transaction rolls back with it, so a state written inside that
   * transaction is rolled back too - which leaves a row reading PENDING for ever while every attempt
   * to use it is refused. The transition is therefore its own autocommitted statement, with its audit
   * row. No lock is held here, so it cannot deadlock against the `FOR UPDATE` the accept takes next.
   */
  async _expireStaleInviteBeforeTx(inviteId) {
    const id = String(inviteId || '');
    if (!id) return;
    const upd = await this.pool.query(
      `UPDATE agency_invites SET state = 'EXPIRED', decided_at = NOW()
        WHERE id = $1 AND state = 'PENDING' AND expires_at <= to_timestamp($2::double precision/1000)
        RETURNING inviter_uid, expires_at`,
      [id, this.now()]
    );
    if (upd.rowCount > 0) {
      await this.pool.query(
        `INSERT INTO audit_logs (actor_uid, action, target_id, details) VALUES ('system','AGENCY_INVITE_EXPIRED',$1,$2)`,
        [id, JSON.stringify({
          inviterUid: upd.rows[0].inviter_uid,
          expiresAtMs: new Date(upd.rows[0].expires_at).getTime()
        })]
      );
    }
  }

  _mapAgencyInviteRow(row) {
    return {
      id: row.id,
      agencyId: row.agency_id,
      inviterUid: row.inviter_uid,
      inviteePhone: row.invitee_phone || '',
      inviteeEmail: row.invitee_email || '',
      commissionPercent: Number(row.commission_percent),
      state: row.state,
      createdAtMs: new Date(row.created_at).getTime(),
      expiresAtMs: new Date(row.expires_at).getTime(),
      decidedAtMs: row.decided_at ? new Date(row.decided_at).getTime() : null,
      acceptedUid: row.accepted_uid || null
    };
  }

  /**
   * An invite past its expiry is expired, not pending.
   *
   * The transition is written on the read that noticed it, because there is no scheduler: an accept
   * path that only compared timestamps would leave a row reading PENDING for ever while refusing
   * every attempt to use it. `FOR UPDATE` is not needed here - the UPDATE is guarded on the state it
   * read, so a racing accept either wins the row first or is refused by that guard.
   */
  async _expireInviteIfStaleTx(c, invite) {
    if (invite.state !== 'PENDING' || invite.expiresAtMs > this.now()) return invite;
    const upd = await c.query(
      `UPDATE agency_invites SET state = 'EXPIRED', decided_at = NOW()
        WHERE id = $1 AND state = 'PENDING' RETURNING decided_at`,
      [invite.id]
    );
    if (upd.rowCount > 0) {
      invite.state = 'EXPIRED';
      invite.decidedAtMs = new Date(upd.rows[0].decided_at).getTime();
      await c.query(
        `INSERT INTO audit_logs (actor_uid, action, target_id, details) VALUES ('system','AGENCY_INVITE_EXPIRED',$1,$2)`,
        [invite.id, JSON.stringify({ inviterUid: invite.inviterUid, expiresAtMs: invite.expiresAtMs })]
      );
    }
    return invite;
  }

  async assignHostToSubAgent({ actorUid, hostUid, subAgentUid = null, isAdmin = false }) {
    return this._withTx(async (c) => {
      let membership = null;
      if (subAgentUid) {
        const m = await c.query(`SELECT uid, agency_id, parent_agent_uid, role FROM agency_memberships WHERE uid = $1`, [subAgentUid]);
        // A host's attribution row lives in the same table, and re-pricing it is not a sub-agent
      // operation: it would let an agent change what a host's row pays them.
      if (m.rowCount === 0 || ['HOST', 'AGENT'].includes(m.rows[0].role)) throw new CallEngineError('SUB_AGENT_NOT_FOUND', 'الوكيل الفرعي غير موجود', 404);
        membership = m.rows[0];
      }
      const before = await c.query(`SELECT sub_agent_uid FROM users WHERE uid = $1`, [hostUid]);
      if (before.rowCount === 0) throw new CallEngineError('USER_NOT_FOUND', 'المستخدم غير موجود', 404);
      const previous = before.rows[0].sub_agent_uid || null;
      let ownsAgency = Boolean(membership) && membership.parent_agent_uid === actorUid;
      if (!membership && previous) {
        const cur = await c.query(`SELECT parent_agent_uid FROM agency_memberships WHERE uid = $1`, [previous]);
        ownsAgency = cur.rowCount > 0 && cur.rows[0].parent_agent_uid === actorUid;
      }
      if (!isAdmin && !ownsAgency) {
        throw new CallEngineError('NOT_AGENCY_OWNER', 'إسناد المضيف متاح لمالك الوكالة أو الإدارة فقط', 403);
      }
      // Moment three: attribution puts two independently set rates into the same arithmetic, so it is
      // refused here rather than clamped. Same rule and same code as the memory store.
      if (membership && resolveAgenciesEnabled(this.env)) {
        const hostRow = await c.query(`SELECT host_commission_percent FROM users WHERE uid = $1`, [hostUid]);
        const cfg = await this._getEconomyConfigTx(c);
        const hostRate = Number(hostRow.rows[0]?.host_commission_percent ?? cfg.hostCommissionPercent);
        const agentRate = await this._liveAgentRateTx(c, membership.uid);
        const ceiling = agentRateCeiling(hostRate, cfg.minPlatformPercent);
        if (agentRate > ceiling) {
          throw new CallEngineError('ATTRIBUTION_RATES_CLIP',
            `لا يمكن إسناد هذا المضيف: نسبة الوكيل ${agentRate}% مع نسبة المضيف ${hostRate}% تتجاوز الحد ${ceiling}% فتُقتطع عمولته بلا إشعار. عدّل إحدى النسبتين أولاً.`,
            409, { hostUid, agentUid: membership.uid, hostRate, agentRate, ceiling });
        }
      }
      // An agent's own row is not a host row: moving it would re-home the agency itself.
      const hostRowBefore = await c.query(`SELECT role FROM agency_memberships WHERE uid = $1`, [hostUid]);
      if (hostRowBefore.rowCount > 0 && hostRowBefore.rows[0].role === 'AGENT') {
        throw new CallEngineError('NOT_A_HOST', 'هذا الحساب وكيل ولا يمكن إسناده كمضيف', 409);
      }
      const res = await c.query(
        `UPDATE users SET sub_agent_uid = $1, agency_id = COALESCE($2, agency_id), updated_at = NOW()
          WHERE uid = $3 RETURNING *`,
        [subAgentUid || null, membership ? membership.agency_id : null, hostUid]
      );
      // The row follows the profile, because the row is what the split pays on. Only a HOST row is
      // touched: a sub-agent's own row is not this route's to move or delete.
      if (subAgentUid) {
        await c.query(
          `INSERT INTO agency_memberships (uid, agency_id, role, parent_agent_uid, commission_percent)
           SELECT $1, m.agency_id, 'HOST', m.uid, m.commission_percent
             FROM agency_memberships m WHERE m.uid = $2
           ON CONFLICT (uid) DO UPDATE
             SET parent_agent_uid = EXCLUDED.parent_agent_uid,
                 agency_id = EXCLUDED.agency_id
             WHERE agency_memberships.role = 'HOST'`,
          [hostUid, subAgentUid]
        );
      } else {
        await c.query(`DELETE FROM agency_memberships WHERE uid = $1 AND role = 'HOST'`, [hostUid]);
      }
      await c.query(
        `INSERT INTO audit_logs (actor_uid, action, target_id, details) VALUES ($1,'HOST_SUB_AGENT_REASSIGNED',$2,$3)`,
        [actorUid, hostUid, JSON.stringify({ from: previous, to: subAgentUid || null })]
      );
      return { user: this._mapUser(res.rows[0]), previousSubAgentUid: previous };
    });
  }

  async applyForHost({ uid, agencyName = '', agentCode = '' }) {
    return this._withTx(async (c) => {
      const { user } = await this._ensureUserTx(c, { uid });
      assertAdultVerified(user);
      const cleanAgency = String(agencyName || '').trim();
      const code = String(agentCode || '').trim();
      // A recruiting code only attributes the host when it belongs to an actual sub-agent, and the
      // agency of that sub-agent is the agency the host joins. An unknown code attributes nobody.
      let attributedSubAgent = null;
      let recruiterAgencyId = null;
      if (code) {
        const r = await c.query(
          `SELECT u.uid, m.agency_id
             FROM users u JOIN agency_memberships m ON m.uid = u.uid
            WHERE u.referral_code = $1 AND u.uid <> $2
            LIMIT 1`,
          [code, uid]
        );
        if (r.rowCount > 0) {
          attributedSubAgent = r.rows[0].uid;
          recruiterAgencyId = r.rows[0].agency_id;
        }
      }
      const res = await c.query(
        `UPDATE users
         SET host_status = CASE WHEN is_host = FALSE AND host_status <> 'APPROVED' THEN 'PENDING' ELSE host_status END,
             agency_name = CASE WHEN $1 <> '' THEN $1 ELSE agency_name END,
             agency_id = COALESCE($3, agency_id),
             sub_agent_uid = COALESCE(sub_agent_uid, $4),
             updated_at = NOW()
         WHERE uid = $2 RETURNING *`,
        [cleanAgency, uid, recruiterAgencyId, attributedSubAgent]
      );
      // The row records the attribution that was KEPT, not the one the code pointed at: when the host
      // already had one, COALESCE kept it and the code changed nothing.
      const keptAttribution = res.rows[0].sub_agent_uid || null;
      if (keptAttribution) {
        // Attribution has to exist as a membership row: that row is what the gift split reads when
        // the host is paid, and what the agency dashboard counts. First binding wins (COALESCE on
        // the existing parent) and an existing row keeps its role and its rate, so a sub-agent who
        // becomes a host is not demoted or re-priced by their own application.
        await c.query(
          `INSERT INTO agency_memberships (uid, agency_id, role, parent_agent_uid, commission_percent)
           SELECT $1, m.agency_id, 'HOST', m.uid, m.commission_percent
             FROM agency_memberships m WHERE m.uid = $2
           ON CONFLICT (uid) DO UPDATE
             SET parent_agent_uid = COALESCE(agency_memberships.parent_agent_uid, EXCLUDED.parent_agent_uid)`,
          [uid, keptAttribution]
        );
      }
      const agentCodeOutcome = !code
        ? 'NO_CODE'
        : attributedSubAgent && keptAttribution === attributedSubAgent ? 'APPLIED'
          : attributedSubAgent ? 'KEPT_EXISTING' : 'UNKNOWN_CODE';
      await c.query(
        `INSERT INTO audit_logs (actor_uid, action, target_id, details) VALUES ($1,'HOST_APPLICATION_SUBMITTED',$2,$3)`,
        [uid, uid, JSON.stringify({ agencyName: cleanAgency, subAgentUid: keptAttribution, agentCode: code || null, agentCodeOutcome })]
      );
      return { user: this._mapUser(res.rows[0]), agentCodeOutcome };
    });
  }

  async sendGiftAtomic({ senderUid, recipientUid, giftId, giftName = null, coinsCost = null, idempotencyKey, streamId = null, allowMediaUnlock = false, mediaRecovery = null }) {
    return this._withTx(async (c) => {
      if (!recipientUid || senderUid === recipientUid) {
        throw new CallEngineError('INVALID_RECIPIENT', 'لا يمكن إرسال الهدية لهذا المستلم', 400);
      }

      const batched = this._batchedMoneyReadsEnabled(); if (batched) await this._requireUsersTx(c, [senderUid, recipientUid]); const sender = await this._moneyEnsure(c, { uid: senderUid }); // sender and recipient only: the treasury keeps its own lock at the revenue credit, or it would be held for the whole charge
      assertAdultVerified(sender.user);
      if ((sender.wallet.debtCoins || 0) > 0) {
        throw new CallEngineError('ACCOUNT_HAS_DEBT', 'لا يمكن إرسال الهدايا لوجود مديونية مستردات على الحساب.', 403, {
          debtCoins: sender.wallet.debtCoins
        });
      }

      const catalogGift = await this._resolveGiftForPriceTx(c, { giftId, coinsCost, allowMediaUnlock });
      const listCost = catalogGift.coinsCost;
      // Rank is a real benefit: each tier above the first takes 2% off the list price. A paid
      // image is another user's price, so the platform's discount never applies to it.
      const giftDiscountPercent = allowMediaUnlock ? 0 : (batched ? await this._giftDiscountPercentBatchedTx(c, senderUid) : await this._giftDiscountPercentTx(c, senderUid));
      // The same function the gift list publishes with: the number shown is the number charged.
      const cost = giftPriceForUser({ listCoinsCost: listCost, discountPercent: giftDiscountPercent });
      const authoritativeGiftName = catalogGift.name;

      const key = String(idempotencyKey || `gift_${senderUid}_${crypto.randomUUID()}`); // a caller with no key gets a fresh one per call and therefore per retry: the duplicate protection only holds when the key comes from outside, which the HTTP route enforces (MISSING_IDEMPOTENCY_KEY) and a direct store caller may not
      await this._lockIdempotencyKeyTx(c, key);
      const existing = await c.query(`SELECT * FROM ledger_entries WHERE idempotency_key = $1`, [key]);
      if (existing.rowCount > 0) {
        const { wallet } = await this._moneyEnsure(c, { uid: senderUid });
        return { senderWallet: wallet, duplicate: true, coinsCost: cost, listCoinsCost: listCost, giftDiscountPercent };
      }

      // A gift to a uid that does not exist used to create a user row, which parked coins on a
      // ghost account and let a suspended or blocked recipient keep earning. A paid-media unlock is
      // the exception: its recipient is the seller of the media, and a seller who has never been
      // paid has no row yet. A deleted seller is still refused there, before the charge.
      if (allowMediaUnlock) {
        const deletedSeller = await c.query(`SELECT 1 FROM users WHERE uid = $1 AND deleted_at IS NOT NULL`, [recipientUid]);
        if (deletedSeller.rowCount > 0) {
          throw new CallEngineError('SELLER_ACCOUNT_DELETED', 'لا يمكن شراء محتوى من حساب محذوف', 409);
        }
      } else {
        const recipientRow = await c.query(`SELECT 1 FROM users WHERE uid = $1 AND deleted_at IS NULL`, [recipientUid]);
        if (recipientRow.rowCount === 0) {
          throw new CallEngineError('RECIPIENT_NOT_FOUND', 'المستلم غير موجود', 404);
        }
      }
      const recipient = await this._moneyEnsure(c, { uid: recipientUid });
      const blockRes = await c.query(
        `SELECT 1 FROM user_blocks
          WHERE (blocker_uid = $1 AND blocked_uid = $2) OR (blocker_uid = $2 AND blocked_uid = $1)
          LIMIT 1`,
        [recipientUid, senderUid]
      );
      assertGiftRecipientEligible({ recipient: recipient.user, blocked: blockRes.rowCount > 0 });
      if (sender.wallet.pointsBalance < cost) {
        throw new CallEngineError('INSUFFICIENT_COINS', 'رصيد النقاط غير كافٍ لإرسال هذه الهدية', 402);
      }

      const config = await this._getEconomyConfigTx(c);
      const agMemRes = await c.query(`SELECT parent_agent_uid, commission_percent FROM agency_memberships WHERE uid = $1`, [recipientUid]);
      const parentUid = agMemRes.rows[0]?.parent_agent_uid || null;
      // A deleted agent earns nothing: the same rule as the memory store. The membership row stays
      // as the record of the contract; the host's share is untouched because a sale with no agent
      // sends the agent's cut to the platform instead.
      const parentGone = parentUid
        ? (await c.query(`SELECT 1 FROM users WHERE uid = $1 AND deleted_at IS NOT NULL`, [parentUid])).rowCount > 0
        : false;
      const agent = parentUid && !parentGone ? await this._moneyEnsure(c, { uid: parentUid }) : null;

      // The rate that pays is read live from the primary above this host's agent, not from the copy
      // taken at attribution. Same walk as the memory store, one query per hop.
      const agenciesOn = resolveAgenciesEnabled(this.env);
      const agentParentRes = agent && agenciesOn
        ? await c.query(`SELECT parent_agent_uid FROM agency_memberships WHERE uid = $1`, [agent.user.uid])
        : { rows: [] };
      const primaryUid = agentParentRes.rows[0]?.parent_agent_uid || null;
      const primaryGone = primaryUid
        ? (await c.query(`SELECT 1 FROM users WHERE uid = $1 AND deleted_at IS NOT NULL`, [primaryUid])).rowCount > 0
        : false;
      const primary = primaryUid && !primaryGone ? await this._moneyEnsure(c, { uid: primaryUid }) : null;
      // Same rule as the memory store: flag off keeps the frozen rate off the host's membership row.
      const liveAgentRate = agent
        ? (agenciesOn
          ? Number((primary ? primary.user : agent.user).agentCommissionPercent ?? config.agentCommissionPercent)
          : Number(agMemRes.rows[0]?.commission_percent ?? agent.user.agentCommissionPercent
            ?? config.agentCommissionPercent))
        : 0;

      const split = computeRevenueSplit({
        cost,
        hostCommissionPercent: recipient.user.hostCommissionPercent || config.hostCommissionPercent,
        agentCommissionPercent: liveAgentRate,
        hasAgent: Boolean(agent),
        minPlatformPercent: config.minPlatformPercent
      });
      // A paid image is a direct sale between two users, not a stream gift: the seller
      // receives the whole price and the platform takes no cut.
      const hostShare = allowMediaUnlock ? cost : split.hostShare;
      const agentShare = allowMediaUnlock ? 0 : split.agentShare;
      const platformShare = allowMediaUnlock ? 0 : split.platformShare;

      // Free-first, with the withdrawable share proportional to the paid part of the payment and
      // floored on the withdrawable side so the two sides always sum to the share.
      const fundedFreeCoins = Math.min(sender.wallet.freeCoinsRemaining || 0, cost);
      const fundedPaidCoins = cost - fundedFreeCoins;
      const hostWithdrawable = cost > 0 ? Math.floor((hostShare * fundedPaidCoins) / cost) : 0;
      const agentWithdrawable = cost > 0 ? Math.floor((agentShare * fundedPaidCoins) / cost) : 0;

      // Same rule as the memory store: a pair that clips is paid at the ceiling's rate and recorded,
      // never refused and never silent.
      if (split.clipped) {
        await c.query(
          `INSERT INTO audit_logs (actor_uid, action, target_id, details) VALUES ($1,'AGENCY_RATE_CLIPPED',$2,$3)`,
          [senderUid, recipientUid, JSON.stringify({
            hostUid: recipientUid,
            agentUid: agent ? agent.user.uid : null,
            primaryUid: primary ? primary.user.uid : null,
            hostRate: Number(recipient.user.hostCommissionPercent || config.hostCommissionPercent),
            agentRateRequested: split.agentRateRequested,
            agentRateApplied: split.agentRateApplied,
            minPlatformPercent: config.minPlatformPercent
          })]
        );
      }
      const sUpd = await c.query(
        `UPDATE wallet_accounts SET points_balance = points_balance - $1, free_coins_remaining = free_coins_remaining - $3, total_points_spent = total_points_spent + $1, updated_at = NOW() WHERE uid = $2 AND points_balance >= $1 AND free_coins_remaining >= $3 RETURNING *`,
        [cost, senderUid, fundedFreeCoins]
      );
      const rUpd = await c.query(
        `UPDATE wallet_accounts SET host_earnings_coins = host_earnings_coins + $1, host_earnings_withdrawable_coins = host_earnings_withdrawable_coins + $3, updated_at = NOW() WHERE uid = $2 RETURNING *`,
        [hostShare, recipientUid, hostWithdrawable]
      );

      await c.query(
        `INSERT INTO ledger_entries (entry_uuid, uid, entry_type, bucket, delta, balance_after, idempotency_key, reference_id, description, metadata, created_at)
         VALUES ($1,$2,'GIFT_SENT','POINTS',$3,$4,$5,$6,$7,$8, to_timestamp($9::double precision/1000))`,
        [crypto.randomUUID(), senderUid, -cost, Number(sUpd.rows[0].points_balance), key, streamId || recipientUid, giftDiscountPercent > 0 ? `إرسال هدية ${authoritativeGiftName} (-${cost} نقطة، خصم رتبة ${giftDiscountPercent}% من ${listCost})` : `إرسال هدية ${authoritativeGiftName} (-${cost} نقطة)`, JSON.stringify({ recipientUid, giftId: catalogGift.giftId, streamId, listCoinsCost: listCost, giftDiscountPercent, fundedFreeCoins, fundedPaidCoins, ...(allowMediaUnlock && mediaRecovery ? { mediaRecovery } : {}) }),
          this.now()
        ]
      );
      await c.query(
        `INSERT INTO ledger_entries (entry_uuid, uid, entry_type, bucket, delta, balance_after, idempotency_key, reference_id, description, metadata, created_at)
         VALUES ($1,$2,'GIFT_RECEIVE','HOST_EARNINGS',$3,$4,$5,$6,$7,$8, to_timestamp($9::double precision/1000))`,
        [crypto.randomUUID(), recipientUid, hostShare, Number(rUpd.rows[0].host_earnings_coins), `${key}_rx`, streamId || senderUid, `أرباح هدية ${authoritativeGiftName} (+${hostShare} نقطة أرباح)`, JSON.stringify({ senderUid, giftId: catalogGift.giftId, streamId, withdrawableCoins: hostWithdrawable }),
          this.now()
        ]
      );

      if (agent && agentShare > 0) {
        const primarySplit = primary
          ? splitAgentShare({
            agentShare,
            withdrawableShare: agentWithdrawable,
            primaryCutPercent: primary.user.primaryCutPercent
          })
          : null;
        const aUpd = await c.query(
          `UPDATE wallet_accounts SET sub_agents_earnings_coins = sub_agents_earnings_coins + $1, sub_agents_earnings_withdrawable_coins = sub_agents_earnings_withdrawable_coins + $3, updated_at = NOW() WHERE uid = $2 RETURNING *`,
          [primarySplit ? primarySplit.agentShare : agentShare, parentUid,
            primarySplit ? primarySplit.agentWithdrawable : agentWithdrawable]
        );
        await c.query(
          `INSERT INTO ledger_entries (entry_uuid, uid, entry_type, bucket, delta, balance_after, idempotency_key, reference_id, description, metadata, created_at)
           VALUES ($1,$2,'AGENT_COMMISSION','AGENCY_EARNINGS',$3,$4,$5,$6,$7,$8, to_timestamp($9::double precision/1000))`,
          [crypto.randomUUID(), parentUid, primarySplit ? primarySplit.agentShare : agentShare,
            Number(aUpd.rows[0].sub_agents_earnings_coins), `${key}_ag`, recipientUid,
            `عمولة وكالة على هدية مضيف (+${primarySplit ? primarySplit.agentShare : agentShare} نقطة)`,
            JSON.stringify({
              hostUid: recipientUid,
              giftId: catalogGift.giftId,
              giftKey: key,
              commissionRole: 'AGENT',
              agentRateRequested: split.agentRateRequested,
              agentRateApplied: split.agentRateApplied,
              clipped: split.clipped,
              primaryCutPercent: primarySplit ? readPrimaryCutPercent(primary.user.primaryCutPercent) : null,
              withdrawableCoins: primarySplit ? primarySplit.agentWithdrawable : agentWithdrawable
            }),
            this.now()
            ]
        );
        if (primarySplit && primarySplit.primaryShare > 0) {
          const pUpd = await c.query(
            `UPDATE wallet_accounts SET sub_agents_earnings_coins = sub_agents_earnings_coins + $1, sub_agents_earnings_withdrawable_coins = sub_agents_earnings_withdrawable_coins + $3, updated_at = NOW() WHERE uid = $2 RETURNING *`,
            [primarySplit.primaryShare, primaryUid, primarySplit.primaryWithdrawable]
          );
          await c.query(
            `INSERT INTO ledger_entries (entry_uuid, uid, entry_type, bucket, delta, balance_after, idempotency_key, reference_id, description, metadata, created_at)
             VALUES ($1,$2,'AGENT_COMMISSION','AGENCY_EARNINGS',$3,$4,$5,$6,$7,$8, to_timestamp($9::double precision/1000))`,
            [crypto.randomUUID(), primaryUid, primarySplit.primaryShare, Number(pUpd.rows[0].sub_agents_earnings_coins),
              `${key}_agp`, recipientUid, `حصة الوكيل الأول من عمولة وكيل تابع (+${primarySplit.primaryShare} نقطة)`,
              JSON.stringify({
                hostUid: recipientUid,
                giftId: catalogGift.giftId,
                giftKey: key,
                commissionRole: 'PRIMARY',
                agentUid: parentUid,
                primaryCutPercent: readPrimaryCutPercent(primary.user.primaryCutPercent),
                withdrawableCoins: primarySplit.primaryWithdrawable
              }),
              this.now()
              ]
          );
        }
      }

      // The treasury is one row every charge touches, and its lock is held from this statement to
      // COMMIT. TREASURY_CREDIT_LAST moves the credit to the end of the transaction, so the lock is
      // held across the return instead of across the activity counters and the gift event: the same
      // statements in the same transaction, in a different order, and no guarantee moves. Off by
      // default. Measured on the load harness: 897 to 1,145 gift transactions per second at 200
      // concurrent, p95 210 to 157 ms.
      const creditTreasury = async () => {
        if (!(platformShare > 0)) return;
        await this._creditPlatformRevenueTx(c, {
          amount: platformShare,
          idempotencyKey: `${key}_plat`,
          referenceId: streamId || recipientUid,
          description: `حصة المنصة من هدية ${authoritativeGiftName} (+${platformShare} نقطة)`,
          metadata: { senderUid, recipientUid, giftId: catalogGift.giftId }
        });
      };
      const treasuryCreditLast = this._treasuryCreditLastEnabled();
      if (!treasuryCreditLast) await creditTreasury();

      // A private paid-content unlock is a purchase, not a gift: no activity and no gift event, for
      // the same reason as the memory store. The purchase keeps its own ledger rows.
      if (!allowMediaUnlock) {
        await this._recordActivityTx(c, { uid: senderUid, activityType: 'GIFT_SENT', count: 1 });
        await this._recordActivityTx(c, { uid: recipientUid, activityType: 'GIFT_RECEIVED', count: 1 });
        await c.query(
          // The visibility column is named with the value its default gave it until now, so this path
          // keeps publishing exactly what it published before; the default moves to private, so a
          // writer that forgets the column is private rather than public.
          `INSERT INTO gift_events (id, sender_uid, sender_name, recipient_uid, recipient_name, gift_id, gift_name, coins_cost, stream_id, is_public)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
          [
            `gift_evt_${crypto.randomUUID()}`,
            senderUid,
            sender.user.displayName || '',
            recipientUid,
            recipient.user.displayName || '',
            catalogGift.giftId,
            authoritativeGiftName,
            cost,
            streamId,
            true
          ]
        );
      }

      // With TREASURY_CREDIT_LAST on, the credit is the last statement before COMMIT: everything
      // above it (the activity counters and the gift event) is what the treasury lock used to cover.
      if (treasuryCreditLast) await creditTreasury();

      return {
        senderWallet: this._mapWallet(sUpd.rows[0]),
        recipientEarningsAdded: hostShare,
        agentCommissionAdded: agentShare,
        platformRevenueAdded: platformShare,
        coinsCost: cost,
        listCoinsCost: listCost,
        giftDiscountPercent,
        giftName: authoritativeGiftName,
        duplicate: false
      };
    });
  }

  // One open submission per account, no resubmission after an approval, and a cooldown after a
  // rejection. It takes the runner so the same rule can be read before phase 1 (the pool) and
  // re-asserted inside the transaction that writes (the client), with one copy of it.
  async _assertAgeSubmissionAllowedVia(query, uid, nowMs) {
    const priorRes = await query(
      `SELECT status, submitted_at, reviewed_at FROM age_verifications WHERE uid = $1`,
      [uid]
    );
    if (priorRes.rowCount === 0) return;
    const prior = priorRes.rows[0];
    const priorStatus = String(prior.status || '').toUpperCase();
    if (priorStatus === 'PENDING_REVIEW') {
      throw new CallEngineError('AGE_VERIFICATION_PENDING', 'يوجد طلب تحقق قيد المراجعة بالفعل.', 409, {
        submittedAtMs: prior.submitted_at ? new Date(prior.submitted_at).getTime() : null
      });
    }
    if (priorStatus === 'APPROVED') {
      throw new CallEngineError('AGE_ALREADY_VERIFIED', 'هذا الحساب موثّق بالفعل.', 409);
    }
    if (priorStatus === 'REJECTED') {
      const reviewedAtMs = prior.reviewed_at ? new Date(prior.reviewed_at).getTime() : 0;
      const nextAvailableAtMs = reviewedAtMs + AGE_VERIFICATION_RESUBMIT_COOLDOWN_MS;
      if (nextAvailableAtMs > nowMs) {
        throw new CallEngineError('AGE_VERIFICATION_COOLDOWN', ageCooldownSentence(nextAvailableAtMs - nowMs), 429, {
          nextAvailableAtMs
        });
      }
    }
  }

  async _ageProviderAttemptTimes(uid, windowMs) {
    const res = await this.pool.query(
      `SELECT created_at FROM audit_logs
       WHERE action = 'AGE_PROVIDER_ATTEMPT' AND target_id = $1 AND created_at > NOW() - ($2::bigint * INTERVAL '1 millisecond')
       ORDER BY created_at ASC`,
      [uid, windowMs]
    );
    return res.rows.map((r) => new Date(r.created_at).getTime());
  }

  // The memory store's twin: short and forgiving, then long and absolute. Both windows are counted in
  // the database's own clock, so the bound cannot drift with the process's.
  async _assertAgeProviderAttemptAllowed(uid, nowMs = this.now()) {
    const shortAttempts = await this._ageProviderAttemptTimes(uid, AGE_PROVIDER_ATTEMPT_WINDOW_MS);
    const dayAttempts = await this._ageProviderAttemptTimes(uid, AGE_PROVIDER_ATTEMPT_DAY_MS);
    const shortFull = shortAttempts.length >= AGE_PROVIDER_MAX_ATTEMPTS_PER_WINDOW;
    const dayFull = dayAttempts.length >= AGE_PROVIDER_MAX_ATTEMPTS_PER_DAY;
    if (!shortFull && !dayFull) return;
    const nextAvailableAtMs = Math.max(
      shortFull ? shortAttempts[0] + AGE_PROVIDER_ATTEMPT_WINDOW_MS : 0,
      dayFull ? dayAttempts[0] + AGE_PROVIDER_ATTEMPT_DAY_MS : 0
    );
    throw new CallEngineError(
      'AGE_VERIFICATION_RATE_LIMITED',
      ageRateLimitedSentence(nextAvailableAtMs - nowMs),
      429,
      { nextAvailableAtMs }
    );
  }

  async submitAgeVerification({ uid, displayName = '', email = '', dob, acceptedTermsAt, acceptedPrivacyAt, deviceId = null }) {
    const nowMs = this.now();
    // `deviceId` stays in the signature because callers pass it, and it is deliberately unused: a
    // birth-date error never touches a device. The device lock belongs to an admin ban and to the
    // report threshold, so the age path neither writes one nor is refused by one.
    void deviceId;

    // The ban is the more important fact and costs nothing to establish, so it comes first: a banned
    // account hears ACCOUNT_BANNED, never a rate limit it should not be able to probe. A row that
    // does not exist yet is left to phase 1, which creates it and runs the same check.
    const knownUser = await this.pool.query('SELECT * FROM users WHERE uid = $1', [uid]);
    if (knownUser.rowCount > 0) assertAccountActive(this._mapUser(knownUser.rows[0]));

    // The submission rules and the date itself are read before the paid-call bound: see the memory
    // store's twin for why, and neither writes, so neither can move the clear.
    await this._assertAgeSubmissionAllowedVia((sql, params) => this.pool.query(sql, params), uid, nowMs);
    computeExactAgeFromDob(dob, nowMs);

    // Before phase 1, so a rate-limited attempt clears nothing. Same rule as the memory store's.
    if (this.ageVerificationProvider && typeof this.ageVerificationProvider.verify === 'function') {
      await this._assertAgeProviderAttemptAllowed(uid, nowMs);
    }

    const preCheck = await this._withTx(async (c) => {
      const { user } = await this._ensureUserTx(c, { uid, displayName, email });
      // The account row is locked for the rest of this transaction, so two submissions at the same
      // instant cannot interleave their checks. This is not enough on its own: the write below runs
      // in a later transaction, so the decision that matters is re-asserted there, on the row itself.
      await c.query(`SELECT 1 FROM users WHERE uid = $1 FOR UPDATE`, [uid]);
      assertAccountActive(user);
      // Same rule as the memory store: the birth-date lock is neither permanent nor a device rule. A
      // lock set for an underage submission may be corrected, and the device lock - which belongs to
      // an admin ban and to the report threshold - is not consulted on this path at all.
      const lockedForAge = Boolean(user.underageLocked)
        && String(user.underageLockedReason || '') === 'UNDERAGE_SUBMISSION';
      if (user.underageLocked && !lockedForAge) {
        throw new CallEngineError(
          'UNDERAGE_LOCKED',
          'عذراً، هذا الحساب مقيد لعدم استيفاء شرط العمر (+18 سنة).',
          403
        );
      }
      if (lockedForAge) {
        const attemptsRes = await c.query(
          `SELECT created_at FROM audit_logs
           WHERE action = 'UNDERAGE_ATTEMPT_LOCKED' AND target_id = $1 AND created_at > NOW() - ($2::bigint * INTERVAL '1 millisecond')
           ORDER BY created_at ASC`,
          [uid, AGE_CORRECTION_WINDOW_MS]
        );
        if (attemptsRes.rowCount >= AGE_CORRECTION_MAX_ATTEMPTS_PER_WINDOW) {
          const oldestMs = new Date(attemptsRes.rows[0].created_at).getTime();
          throw new CallEngineError(
            'AGE_CORRECTION_RATE_LIMITED',
            ageCorrectionLimitedSentence(oldestMs + AGE_CORRECTION_WINDOW_MS - nowMs),
            429,
            { nextAvailableAtMs: oldestMs + AGE_CORRECTION_WINDOW_MS }
          );
        }
      }

      const ageCheck = computeExactAgeFromDob(dob, nowMs);
      if (!ageCheck.isAdult) {
        await c.query(
          `UPDATE users
           SET underage_locked = TRUE,
               underage_locked_reason = 'UNDERAGE_SUBMISSION',
               underage_locked_at = $1,
               age_verified = FALSE,
               age_verification_status = 'REJECTED_UNDERAGE',
               dob = $2,
               age_years = $3,
               updated_at = NOW()
           WHERE uid = $4`,
          [nowMs, ageCheck.normalizedDob, ageCheck.ageYears, uid]
        );
        await c.query(
          `INSERT INTO age_verifications (uid, display_name, email, dob, age_years, status, reviewer_uid, rejection_reason, accepted_terms_at, accepted_privacy_at, reviewed_at)
           VALUES ($1,$2,$3,$4,$5,'REJECTED_UNDERAGE','system_age_gate','العمر المحسوب أقل من 18 عاماً',$6,$7,NOW())
           ON CONFLICT (uid) DO UPDATE SET
             dob = EXCLUDED.dob,
             age_years = EXCLUDED.age_years,
             status = 'REJECTED_UNDERAGE',
             reviewer_uid = 'system_age_gate',
             rejection_reason = 'العمر المحسوب أقل من 18 عاماً',
             reviewed_at = NOW()`,
          [uid, user.displayName, user.email, ageCheck.normalizedDob, ageCheck.ageYears, Number(acceptedTermsAt || nowMs), Number(acceptedPrivacyAt || nowMs)]
        );
        // No date of birth in the details, for the reason the memory store gives: audit_logs has no
        // retention job, so this row is what survives the account, and the age in years is the part
        // the row needs.
        await c.query(
          `INSERT INTO audit_logs (actor_uid, action, target_id, details)
           VALUES ($1,'UNDERAGE_ATTEMPT_LOCKED',$2,$3)`,
          [uid, uid, JSON.stringify({ ageYears: ageCheck.ageYears, deviceLocked: false })]
        );
        return { underageLockedNow: true, ageYears: ageCheck.ageYears };
      }

      // A corrected date that makes the person 18 or over clears the birth-date lock, in the same
      // transaction that would otherwise have refused them, so the correction cannot half-apply.
      if (lockedForAge) {
        await c.query(
          `UPDATE users
           SET underage_locked = FALSE, underage_locked_reason = NULL, underage_locked_at = NULL, updated_at = NOW()
           WHERE uid = $1`,
          [uid]
        );
        await c.query(
          `INSERT INTO audit_logs (actor_uid, action, target_id, details)
           VALUES ($1,'UNDERAGE_LOCK_CLEARED_BY_CORRECTION',$2,$3)`,
          [uid, uid, JSON.stringify({ ageYears: ageCheck.ageYears })]
        );
      }

      if (!acceptedTermsAt || !acceptedPrivacyAt) {
        throw new CallEngineError('LEGAL_CONSENT_REQUIRED', 'الموافقة على الشروط وسياسة الخصوصية مطلوبة', 400);
      }
      // The same rule as the memory store, in the transaction the Postgres path runs.
      await this._assertAgeSubmissionAllowedVia((sql, params) => c.query(sql, params), uid, nowMs);
      return { underageLockedNow: false, ageCheck };
    });

    if (preCheck.underageLockedNow) {
      throw new CallEngineError(
        'UNDERAGE_FORBIDDEN',
        'التطبيق مخصص للبالغين (+18) فقط. إذا كان تاريخ الميلاد غير صحيح يمكنك تصحيحه ثم المحاولة مرة أخرى.',
        403,
        { underageLocked: true, ageYears: preCheck.ageYears }
      );
    }

    const { ageCheck } = preCheck;
    let providerOutcome = { status: 'PENDING_REVIEW', provider: 'manual_admin_review', rejectionReason: null };
    if (this.ageVerificationProvider && typeof this.ageVerificationProvider.verify === 'function') {
      // Written before the call, so an attempt that throws is counted and the bound above advances.
      await this.pool.query(
        `INSERT INTO audit_logs (actor_uid, action, target_id, details) VALUES ($1,'AGE_PROVIDER_ATTEMPT',$2,$3)`,
        [uid, uid, JSON.stringify({ ageYears: ageCheck.ageYears })]
      );
      let ext;
      try {
        ext = await this.ageVerificationProvider.verify({
          uid,
          dob: ageCheck.normalizedDob,
          ageYears: ageCheck.ageYears
        });
      } catch (providerError) {
        // A provider that is down is not the applicant's mistake. The code says so, so the client can
        // say verification is unavailable instead of refusing the person as underage. The provider's
        // own words stay on this side: they are not the client's to read.
        console.error(`[ledger] age verification provider failed for ${uid}: ${providerError?.message || providerError}`);
        throw new CallEngineError(
          'AGE_VERIFICATION_UNAVAILABLE',
          'تعذر إكمال التحقق من العمر الآن. يمكنك المحاولة مرة أخرى بعد قليل.',
          503
        );
      }
      if (ext?.status) {
        providerOutcome = {
          status: String(ext.status).toUpperCase(),
          provider: ext.provider || 'external_idv',
          rejectionReason: ext.rejectionReason || null
        };
      }
    }

    return this._withTx(async (c) => {
      const { user } = await this._ensureUserTx(c, { uid, displayName, email });
      const isApproved = providerOutcome.status === 'APPROVED';
      const reviewerUid = providerOutcome.status === 'PENDING_REVIEW' ? null : `provider:${providerOutcome.provider}`;
      // The pending check above runs in an earlier transaction, so between that check and this write
      // a second submission can pass the same check. The row decides instead: this insert only
      // overwrites a row that is REJECTED, which is the one state a resubmission may replace. A
      // concurrent submission that finds a PENDING_REVIEW row changes nothing, gets no row back, and
      // is refused below - which is what stops the second write from silently replacing the first.
      const res = await c.query(
        `INSERT INTO age_verifications (uid, display_name, email, dob, age_years, status, reviewer_uid, rejection_reason, accepted_terms_at, accepted_privacy_at, reviewed_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
         ON CONFLICT (uid) DO UPDATE SET
           dob = EXCLUDED.dob,
           age_years = EXCLUDED.age_years,
           status = EXCLUDED.status,
           reviewer_uid = EXCLUDED.reviewer_uid,
           rejection_reason = EXCLUDED.rejection_reason,
           accepted_terms_at = EXCLUDED.accepted_terms_at,
           accepted_privacy_at = EXCLUDED.accepted_privacy_at,
           submitted_at = NOW(),
           reviewed_at = EXCLUDED.reviewed_at
         WHERE age_verifications.status = 'REJECTED'
         RETURNING *`,
        [
          uid,
          user.displayName,
          user.email,
          ageCheck.normalizedDob,
          ageCheck.ageYears,
          providerOutcome.status,
          reviewerUid,
          providerOutcome.rejectionReason,
          Number(acceptedTermsAt),
          Number(acceptedPrivacyAt),
          providerOutcome.status === 'PENDING_REVIEW' ? null : new Date(nowMs).toISOString()
        ]
      );
      const written = Array.isArray(res.rows) ? res.rows[0] : null;
      if (!written) {
        // Another submission got there first, or the account is already verified. Read the row that
        // won and say which it is, rather than reporting a success that overwrote it.
        const current = await c.query(`SELECT status, submitted_at FROM age_verifications WHERE uid = $1`, [uid]);
        const row = Array.isArray(current.rows) ? current.rows[0] : null;
        if (String(row?.status || '').toUpperCase() === 'APPROVED') {
          throw new CallEngineError('AGE_ALREADY_VERIFIED', 'هذا الحساب موثّق بالفعل.', 409);
        }
        throw new CallEngineError('AGE_VERIFICATION_PENDING', 'يوجد طلب تحقق قيد المراجعة بالفعل.', 409, {
          submittedAtMs: row?.submitted_at ? new Date(row.submitted_at).getTime() : null
        });
      }
      await c.query(
        `UPDATE users
         SET dob = $1,
             age_years = $2,
             accepted_terms_at = $3,
             accepted_privacy_at = $4,
             age_verified = $5,
             age_verification_status = $6,
             updated_at = NOW()
         WHERE uid = $7`,
        [ageCheck.normalizedDob, ageCheck.ageYears, Number(acceptedTermsAt), Number(acceptedPrivacyAt), isApproved, providerOutcome.status, uid]
      );
      return { ...this._mapAgeVerification(written), provider: providerOutcome.provider };
    });
  }

  async listAgeVerifications(status = 'PENDING_REVIEW', { limit = ADMIN_PAGE_DEFAULT, cursor = null } = {}) {
    const target = String(status || '').toUpperCase();
    const params = [];
    const where = [];
    if (target && target !== 'ALL') {
      params.push(target);
      where.push(`status = $${params.length}`);
    }
    if (cursor) {
      params.push(new Date(cursor.ts).toISOString());
      const tsIdx = params.length;
      params.push(String(cursor.id));
      where.push(`(submitted_at, uid) < ($${tsIdx}::timestamptz, $${params.length})`);
    }
    params.push(Math.max(1, Math.min(200, Number(limit) || ADMIN_PAGE_DEFAULT)));
    const sql = `SELECT * FROM age_verifications ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY submitted_at DESC, uid DESC LIMIT $${params.length}`;
    const res = await this.pool.query(sql, params);
    return res.rows.map((r) => this._mapAgeVerification(r));
  }

  async reviewAgeVerification({ reviewerUid, targetUid, decision, reason = null }) {
    return this._withTx(async (c) => {
      const norm = String(decision || '').toUpperCase();
      if (norm !== 'APPROVED' && norm !== 'REJECTED') throw new CallEngineError('INVALID_DECISION', 'قرار غير صالح', 400);
      const rejReason = norm === 'REJECTED' ? (reason || 'يرجى مراجعة البيانات') : null;
      const res = await c.query(
        `UPDATE age_verifications SET status=$1, reviewer_uid=$2, rejection_reason=$3, reviewed_at=NOW() WHERE uid=$4 RETURNING *`,
        [norm, reviewerUid, rejReason, targetUid]
      );
      if (res.rowCount === 0) throw new CallEngineError('SUBMISSION_NOT_FOUND', 'طلب غير موجود', 404);
      const uRes = await c.query(
        `UPDATE users SET age_verified=$1, age_verification_status=$2, updated_at=NOW() WHERE uid=$3 RETURNING *`,
        [norm === 'APPROVED', norm, targetUid]
      );
      await c.query(
        `INSERT INTO audit_logs (actor_uid, action, target_id, details) VALUES ($1,'REVIEW_AGE_VERIFICATION',$2,$3)`,
        [reviewerUid, targetUid, JSON.stringify({ decision: norm, reason: rejReason })]
      );
      return { submission: this._mapAgeVerification(res.rows[0]), user: this._mapUser(uRes.rows[0]) };
    });
  }

  async createPayoutRequest({ uid, amountCoins, payoutMethod = 'BANK_TRANSFER', idempotencyKey = null }) {
    // The second layer, the same one the memory store carries: the route refuses first, and this
    // refuses for every caller that never reaches the route.
    if (await this.isCoinTransferEnabled({ uid })) {
      throw new CallEngineError(
        'PAYOUT_MOVED_TO_COIN_TRANSFER',
        'سحب الأرباح لهذا الحساب صار عبر تحويل العملات داخل التطبيق. استخدم خيار تحويل العملات.',
        409
      );
    }
    const clientKey = idempotencyKey ? String(idempotencyKey) : null;
    const replay = async (q) => {
      const prior = await q(`SELECT *, (SELECT display_name FROM users WHERE users.uid = payout_requests.uid) AS display_name FROM payout_requests WHERE uid = $1 AND client_request_key = $2 LIMIT 1`, [uid, clientKey]);
      if (prior.rowCount === 0) return null;
      const row = prior.rows[0];
      assertSamePayoutAttempt({
        same: Number(amountCoins) === Number(row.amount_coins) &&
          String(payoutMethod) === row.payout_method
      });
      const wRes = await q(`SELECT * FROM wallet_accounts WHERE uid = $1`, [uid]);
      return {
        request: this._mapPayoutRequest(row),
        wallet: wRes.rowCount ? this._mapWallet(wRes.rows[0]) : null,
        duplicate: true
      };
    };
    if (clientKey) {
      const already = await replay((sql, params) => this.pool.query(sql, params));
      if (already) return already;
    }
    try {
      return await this._withTx(async (c) => {
      if (clientKey) {
        // Checked inside the transaction too: two resends racing each other both pass the read
        // above, and the partial unique index decides which one wins.
        const already = await replay((sql, params) => c.query(sql, params));
        if (already) return already;
      }
      const coins = Number(amountCoins);
      const terms = payoutTerms(await this._getEconomyConfigTx(c));
      if (!Number.isInteger(coins) || coins < terms.minPayoutCoins) {
        throw new CallEngineError('MIN_PAYOUT_NOT_MET', `الحد الأدنى لسحب الأرباح هو ${terms.minPayoutCoins} نقطة`, 400);
      }
      const { user, wallet } = await this._ensureUserTx(c, { uid });
      assertAdultVerified(user);
      if ((wallet.debtCoins || 0) > 0) {
        throw new CallEngineError('ACCOUNT_HAS_DEBT', 'لا يمكن طلب سحب الأرباح لوجود مديونية مستردات على الحساب.', 403, {
          debtCoins: wallet.debtCoins
        });
      }
      if (!user.isAgent && !user.isHost) throw new CallEngineError('PAYOUT_ROLE_REQUIRED', 'متاح للمضيفين والوكلاء فقط', 403);

      const activeRes = await c.query(
        `SELECT id FROM payout_requests WHERE uid = $1 AND status IN ('PENDING_REVIEW', 'APPROVED') LIMIT 1`,
        [uid]
      );
      if (activeRes.rowCount > 0) {
        // A resend racing the attempt it belongs to: the winner committed between this
        // transaction's replay read and this guard, so what the guard is looking at may be the
        // caller's own request. Ask again by key before calling it a second withdrawal - the
        // guard exists to stop two attempts, not to refuse the same one twice.
        if (clientKey) {
          const already = await replay((sql, params) => c.query(sql, params));
          if (already) return already;
        }
        throw new CallEngineError('ACTIVE_PAYOUT_EXISTS', 'لديك طلب سحب نشط قيد المراجعة بالفعل. انتظر البت فيه أولاً.', 409);
      }

      const total = (wallet.hostEarningsWithdrawableCoins || 0) + (wallet.subAgentsEarningsWithdrawableCoins || 0);
      const availability = await this._earningsAvailabilityTx(c, uid, wallet);
      const unsettled = availability.unsettledCoins;
      const avail = availability.availableEarningsCoins;
      if (avail < coins) {
        const settling = unsettled > 0 && total >= coins;
        throw new CallEngineError(settling ? 'EARNINGS_SETTLING' : 'INSUFFICIENT_EARNINGS',
          settling ? `جزء من أرباحك لا يزال في فترة التسوية (${availability.settlementHoldHours} ساعة). المتاح للسحب الآن أقل من المطلوب.` : 'رصيد الأرباح غير كافٍ', 402,
          { availableEarnings: avail, unsettledCoins: unsettled, settlementHoldHours: availability.settlementHoldHours, requested: coins });
      }

      // Draw only from the withdrawable subsets, taking the same amount out of the bucket so the two
      // stay consistent. A rejection puts it back on the same side.
      let rem = coins;
      const fromSub = Math.min(wallet.subAgentsEarningsWithdrawableCoins || 0, rem);
      rem -= fromSub;
      const upd = await c.query(
        `UPDATE wallet_accounts
         SET sub_agents_earnings_coins = sub_agents_earnings_coins - $1,
             sub_agents_earnings_withdrawable_coins = sub_agents_earnings_withdrawable_coins - $1,
             host_earnings_coins = host_earnings_coins - $2,
             host_earnings_withdrawable_coins = host_earnings_withdrawable_coins - $2,
             reserved_payout_coins = reserved_payout_coins + $3,
             updated_at = NOW()
         WHERE uid = $4 RETURNING *`,
        [fromSub, rem, coins, uid]
      );
      const updatedWallet = this._mapWallet(upd.rows[0]);

      const reqId = `payout_${crypto.randomUUID()}`;
      const usdCents = Math.floor((coins * 100) / terms.coinsPerUsd);
      const nowMs = this.now();
      const earliestIso = new Date(nowMs + this.payoutHoldMs).toISOString();

      const ins = await c.query(
        `INSERT INTO payout_requests (id, uid, amount_coins, usd_equivalent_cents, payout_method, from_sub_agents_coins, from_host_coins, earliest_review_at, status, client_request_key)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'PENDING_REVIEW',$9)
         RETURNING *, (SELECT display_name FROM users WHERE users.uid = payout_requests.uid) AS display_name`,
        [reqId, uid, coins, usdCents, payoutMethod, fromSub, rem, earliestIso, clientKey]
      );

      await c.query(
        `INSERT INTO ledger_entries (entry_uuid, uid, entry_type, bucket, delta, balance_after, idempotency_key, reference_id, description, metadata, created_at)
         VALUES ($1,$2,'WITHDRAWAL_RESERVE','RESERVED_PAYOUT',$3,$4,$5,$6,$7,$8, to_timestamp($9::double precision/1000))`,
        [crypto.randomUUID(), uid, coins, updatedWallet.reservedPayoutCoins, `payout_req_${reqId}`, reqId, `طلب سحب أرباح قيد المراجعة (-${coins} نقطة أرباح)`, JSON.stringify({ fromSubAgentsCoins: fromSub, fromHostCoins: rem, withdrawableCoins: coins }),
          this.now()
        ]
      );

      await c.query(
        `INSERT INTO audit_logs (actor_uid, action, target_id, details) VALUES ($1,'CREATE_PAYOUT_REQUEST',$2,$3)`,
        // Where the money goes is not on this row, because the platform does not hold it.
        [uid, reqId, JSON.stringify({ amountCoins: coins, usdEquivalentCents: usdCents })]
      );

      return { request: this._mapPayoutRequest(ins.rows[0]), wallet: updatedWallet };
      });
    } catch (err) {
      // Two unique indexes live on this insert, and a resend of a live request violates both at
      // once, in which case Postgres names the one-active index, not the client-key one. So the
      // constraint name cannot decide replay vs conflict. Look the key up first:
      //   found    - the same attempt arrived twice. Answer with the row the winner wrote.
      //   not found - a different attempt is already in review: the 409 a caller gets without a race.
      // (_ensureUserTx locks the user and wallet rows first, so this catch is a defensive net.)
      if (err && err.code === '23505') {
        const constraint = String(err.constraint || '');
        if (clientKey) {
          const already = await replay((sql, params) => this.pool.query(sql, params));
          if (already) return already;
        }
        if (constraint === 'uniq_payout_request_client_key' || constraint === 'payout_requests_one_active_per_uid' || constraint === '') {
          throw new CallEngineError('ACTIVE_PAYOUT_EXISTS', 'لديك طلب سحب نشط قيد المراجعة بالفعل. انتظر البت فيه أولاً.', 409);
        }
      }
      throw err;
    }
  }

  async listLedgerEntriesSince({ sinceMs, entryTypes, limit = 20000 } = {}) {
    const res = await this.pool.query(
      `SELECT uid, entry_type, delta, created_at, metadata FROM ledger_entries
       WHERE created_at >= $1 AND entry_type = ANY($2::text[])
       ORDER BY created_at DESC LIMIT $3`,
      [new Date(sinceMs).toISOString(), entryTypes || [], limit]
    );
    return res.rows.map((r) => ({
      uid: r.uid, entryType: r.entry_type, delta: Number(r.delta),
      createdAtMs: new Date(r.created_at).getTime(), metadata: r.metadata || {}
    }));
  }

  async listPayoutRequests({ uid, isAdmin = false, status = null, limit = ADMIN_PAGE_DEFAULT, cursor = null } = {}) {
    const params = [];
    const where = [];
    if (!isAdmin) {
      params.push(uid);
      where.push(`p.uid = $${params.length}`);
    }
    const targetStatus = status ? String(status).toUpperCase() : null;
    if (targetStatus && targetStatus !== 'ALL') {
      // Filter in SQL: filtering after LIMIT silently dropped the older rows.
      params.push(targetStatus);
      where.push(`p.status = $${params.length}`);
    }
    if (cursor) {
      params.push(new Date(cursor.ts).toISOString());
      const tsIdx = params.length;
      params.push(String(cursor.id));
      where.push(`(p.created_at, p.id) < ($${tsIdx}::timestamptz, $${params.length})`);
    }
    params.push(Math.max(1, Math.min(200, Number(limit) || ADMIN_PAGE_DEFAULT)));
    const sql = `SELECT p.*, u.display_name, u.deleted_at
      FROM payout_requests p LEFT JOIN users u ON u.uid = p.uid ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY p.created_at DESC, p.id DESC LIMIT $${params.length}`;
    const res = await this.pool.query(sql, params);
    return res.rows.map((r) => this._mapPayoutRequest(r));
  }

  async reviewPayoutRequest({ reviewerUid, requestId, decision, note = null, paymentReference = null }) {
    return this._withTx(async (c) => {
      const norm = String(decision || '').toUpperCase();
      if (!['APPROVED', 'PAID', 'REJECTED'].includes(norm)) throw new CallEngineError('INVALID_DECISION', 'قرار غير صالح', 400);
      // The requester's current name travels with the row, LEFT so a payout whose requester row is
      // gone still comes back, and FOR UPDATE OF p because Postgres refuses FOR UPDATE on the
      // nullable side of an outer join.
      const rRes = await c.query(
        `SELECT p.*, u.display_name FROM payout_requests p LEFT JOIN users u ON u.uid = p.uid WHERE p.id = $1 FOR UPDATE OF p`,
        [requestId]
      );
      if (rRes.rowCount === 0) throw new CallEngineError('PAYOUT_NOT_FOUND', 'طلب السحب غير موجود', 404);
      const reqRow = rRes.rows[0];
      const requesterState = await c.query(`SELECT deleted_at FROM users WHERE uid = $1`, [reqRow.uid]);
      reqRow.deleted_at = requesterState.rows[0]?.deleted_at ?? null;
      if (reviewerUid === reqRow.uid) {
        throw new CallEngineError('SELF_APPROVAL_FORBIDDEN', 'لا يمكن للمستخدم مراجعة أو اعتماد طلب السحب الخاص به', 403);
      }
      if (reqRow.status === 'PAID' || reqRow.status === 'REJECTED') {
        throw new CallEngineError('PAYOUT_ALREADY_FINALIZED', 'تم البت في هذا الطلب مسبقاً', 409);
      }
      // Approving twice used to be accepted: it overwrote the payment reference and wrote another
      // audit row. An approval is a decision, so repeating it returns the same request unchanged.
      if (reqRow.status === 'APPROVED' && norm === 'APPROVED') {
        const wRes = await c.query(`SELECT * FROM wallet_accounts WHERE uid = $1`, [reqRow.uid]);
        return { request: this._mapPayoutRequest(reqRow), wallet: this._mapWallet(wRes.rows[0]), duplicate: true };
      }

      const earliestMs = reqRow.earliest_review_at ? new Date(reqRow.earliest_review_at).getTime() : 0;
      if ((norm === 'APPROVED' || norm === 'PAID') && this.now() < earliestMs) {
        throw new CallEngineError('PAYOUT_HOLD_ACTIVE', 'طلب السحب لا يزال ضمن فترة الحجز الأمني (24 ساعة) قبل الاعتماد أو الصرف.', 409, {
          earliestReviewAtMs: earliestMs
        });
      }
      // PAID needs the bank's own reference. The hold above is checked first so an approval inside
      // the hold is refused for the hold, not for a missing field.
      if (norm === 'PAID' && !String(paymentReference || '').trim()) {
        throw new CallEngineError('PAYMENT_REFERENCE_REQUIRED', 'لا يمكن تسجيل السحب كمدفوع بدون رقم مرجعي للتحويل.', 400);
      }

      // Same rule as the memory store: PAID is only reachable from APPROVED, so the approval
      // decision and its audit row cannot be skipped. After the hold and the reference check, so
      // those keep their precedence; this one holds whatever the clock says.
      if (norm === 'PAID' && reqRow.status !== 'APPROVED') {
        throw new CallEngineError('PAYOUT_NOT_APPROVED', 'لا يمكن تسجيل السحب كمدفوع قبل اعتماده', 409);
      }

      // Same two-person rule as the memory store, read off the row inside this transaction.
      // Same fallback as the memory store: an APPROVED row whose approved_by is null was approved by
      // reviewer_uid, which is the last decision on it. Migration 037 backfills those rows, and this
      // covers any that arrive another way.
      const approverUid = reqRow.approved_by || (reqRow.status === 'APPROVED' ? reqRow.reviewer_uid : null);
      // Same as the memory store: a PAID row with no approver anywhere has broken provenance, and
      // absence is not permission. Refused before the comparison rather than skipped by it.
      if (norm === 'PAID' && !approverUid) {
        throw new CallEngineError(
          'PAYOUT_TWO_PERSON_REQUIRED',
          'طلب السحب لا يحمل اسم من اعتمده، فلا يمكن تأكيد صرفه: يلزم اعتماد مسجل باسم معتمده أولاً.',
          409,
          { approvedByUid: null }
        );
      }
      if (norm === 'PAID' && approverUid === reviewerUid) {
        throw new CallEngineError(
          'PAYOUT_TWO_PERSON_REQUIRED',
          'لا يمكن اعتماد طلب السحب وتأكيد صرفه من نفس المراجع: يلزم مراجع آخر لتأكيد التحويل.',
          409,
          // The row's own value, not the derived one.
          { approvedByUid: reqRow.approved_by || null }
        );
      }

      // Same two rules as the memory store, read inside this transaction: the wallet's debt as it
      // stands now, and a bank reference that no other PAID request already claims.
      const debtRes = await c.query(`SELECT debt_coins FROM wallet_accounts WHERE uid = $1`, [reqRow.uid]);
      const debtCoins = Number(debtRes.rows[0]?.debt_coins || 0);
      if (norm !== 'REJECTED' && debtCoins > 0) {
        throw new CallEngineError('PAYOUT_BLOCKED_BY_DEBT', 'لا يمكن اعتماد أو صرف طلب السحب لوجود مديونية مستردات على الحساب.', 409, {
          debtCoins
        });
      }
      if (norm === 'PAID') {
        const ref = String(paymentReference || '').trim();
        const clash = await c.query(
          `SELECT id FROM payout_requests WHERE status = 'PAID' AND payment_reference = $1 AND id <> $2 LIMIT 1`,
          [ref, requestId]
        );
        if (clash.rowCount > 0) {
          throw new CallEngineError('PAYMENT_REFERENCE_ALREADY_USED', 'رقم المرجع التحويلي مسجل على طلب سحب آخر', 409, {
            requestId: clash.rows[0].id
          });
        }
      }

      const amountCoins = Number(reqRow.amount_coins);
      // Capped at what the request still holds, sub-agents first: a refund clawback shrinks
      // amount_coins and leaves the original split on the row, so the original split would hand the
      // host back coins the platform already paid a buyer.
      const fromSub = Math.min(Number(reqRow.from_sub_agents_coins || 0), amountCoins);
      const fromHost = amountCoins - fromSub;

      if (norm === 'REJECTED') {
        const wUpd = await c.query(
          `UPDATE wallet_accounts
           SET reserved_payout_coins = GREATEST(0, reserved_payout_coins - $1),
               sub_agents_earnings_coins = sub_agents_earnings_coins + $2,
               sub_agents_earnings_withdrawable_coins = sub_agents_earnings_withdrawable_coins + $2,
               host_earnings_coins = host_earnings_coins + $3,
               host_earnings_withdrawable_coins = host_earnings_withdrawable_coins + $3,
               updated_at = NOW()
           WHERE uid = $4 RETURNING *`,
          [amountCoins, fromSub, fromHost, reqRow.uid]
        );
        const wAfter = this._mapWallet(wUpd.rows[0]);
        if (fromSub > 0) {
          await c.query(
            `INSERT INTO ledger_entries (entry_uuid, uid, entry_type, bucket, delta, balance_after, idempotency_key, reference_id, description, metadata, created_at)
             VALUES ($1,$2,'WITHDRAWAL_REFUND','AGENCY_EARNINGS',$3,$4,$5,$6,$7,$8, to_timestamp($9::double precision/1000))`,
            [crypto.randomUUID(), reqRow.uid, fromSub, wAfter.subAgentsEarningsCoins, `payout_refund_ag_${requestId}`, requestId, `استرداد طلب سحب مرفوض إلى أرباح الوكالة (+${fromSub} نقطة)`, JSON.stringify({ withdrawableCoins: fromSub }),
              this.now()
            ]
          );
        }
        if (fromHost > 0) {
          await c.query(
            `INSERT INTO ledger_entries (entry_uuid, uid, entry_type, bucket, delta, balance_after, idempotency_key, reference_id, description, metadata, created_at)
             VALUES ($1,$2,'WITHDRAWAL_REFUND','HOST_EARNINGS',$3,$4,$5,$6,$7,$8, to_timestamp($9::double precision/1000))`,
            [crypto.randomUUID(), reqRow.uid, fromHost, wAfter.hostEarningsCoins, `payout_refund_host_${requestId}`, requestId, `استرداد طلب سحب مرفوض إلى أرباح المضيف (+${fromHost} نقطة)`, JSON.stringify({ withdrawableCoins: fromHost }),
              this.now()
            ]
          );
        }
      } else if (norm === 'PAID') {
        const wUpd = await c.query(
          `UPDATE wallet_accounts
           SET reserved_payout_coins = GREATEST(0, reserved_payout_coins - $1),
               updated_at = NOW()
           WHERE uid = $2 RETURNING *`,
          [amountCoins, reqRow.uid]
        );
        const wAfter = this._mapWallet(wUpd.rows[0]);
        await c.query(
          `INSERT INTO ledger_entries (entry_uuid, uid, entry_type, bucket, delta, balance_after, idempotency_key, reference_id, description, created_at)
           VALUES ($1,$2,'WITHDRAWAL','RESERVED_PAYOUT',$3,$4,$5,$6,$7, to_timestamp($8::double precision/1000))`,
          [crypto.randomUUID(), reqRow.uid, -amountCoins, wAfter.reservedPayoutCoins, `payout_paid_${requestId}`, paymentReference || requestId, `صرف أرباح معتمد (${amountCoins} نقطة)`,
            this.now()
          ]
        );
      }

      let upd;
      try {
        upd = await c.query(
          `UPDATE payout_requests SET status=$1, reviewer_uid=$2, reviewer_note=$3, payment_reference=COALESCE($4, payment_reference), reviewed_at=NOW(), approved_by = CASE WHEN $1 = 'APPROVED' THEN $2 ELSE approved_by END WHERE id=$5 RETURNING *`,
          [norm, reviewerUid, note, paymentReference, requestId]
        );
      } catch (err) {
        // The partial unique index is the race-proof backstop for the check above: two reviewers
        // paying different requests with the same reference at the same moment both pass the
        // SELECT, and only the index stops the second.
        if (err?.code === '23505' && String(err?.constraint || '').includes('payment_reference')) {
          throw new CallEngineError('PAYMENT_REFERENCE_ALREADY_USED', 'رقم المرجع التحويلي مسجل على طلب سحب آخر', 409);
        }
        throw err;
      }
      await c.query(
        `INSERT INTO audit_logs (actor_uid, action, target_id, details) VALUES ($1,$2,$3,$4)`,
        [reviewerUid, `PAYOUT_${norm}`, requestId, JSON.stringify({ uid: reqRow.uid, amountCoins, note, paymentReference })]
      );
      const wRes = await c.query(`SELECT * FROM wallet_accounts WHERE uid = $1`, [reqRow.uid]);
      upd.rows[0].deleted_at = reqRow.deleted_at;
      upd.rows[0].display_name = reqRow.display_name ?? '';
      return { request: this._mapPayoutRequest(upd.rows[0]), wallet: this._mapWallet(wRes.rows[0]) };
    });
  }

  /**
   * Postgres twin of the host's own cancel. The request row is locked and matched on uid in one
   * statement, so a cancelled request cannot be paid from a decision that was already in flight.
   */
  async cancelPayoutRequest({ uid, requestId }) {
    return this._withTx(async (c) => {
      const rRes = await c.query(
        `SELECT p.*, u.display_name FROM payout_requests p LEFT JOIN users u ON u.uid = p.uid WHERE p.id = $1 AND p.uid = $2 FOR UPDATE OF p`,
        [requestId, uid]
      );
      if (rRes.rowCount === 0) throw new CallEngineError('PAYOUT_NOT_FOUND', 'طلب السحب غير موجود', 404);
      const reqRow = rRes.rows[0];
      if (reqRow.status !== 'PENDING_REVIEW' && reqRow.status !== 'APPROVED') {
        throw new CallEngineError('PAYOUT_ALREADY_FINALIZED', 'تم البت في طلب السحب هذا مسبقاً', 409);
      }
      const held = Number(reqRow.amount_coins) || 0;
      // The wallet is read for update before the restore, for the same reason the memory store caps
      // it: the credit is what the reservation can pay, never more than the request's own figure.
      const wRes = await c.query(`SELECT reserved_payout_coins FROM wallet_accounts WHERE uid = $1 FOR UPDATE`, [uid]);
      const reserved = Math.max(0, Number(wRes.rows[0]?.reserved_payout_coins || 0));
      const restore = Math.min(held, reserved);
      const backToSubAgents = Math.min(Number(reqRow.from_sub_agents_coins) || 0, restore);
      const backToHost = restore - backToSubAgents;

      const wUpd = await c.query(
        `UPDATE wallet_accounts
         SET reserved_payout_coins = GREATEST(0, reserved_payout_coins - $1),
             sub_agents_earnings_coins = sub_agents_earnings_coins + $2,
             sub_agents_earnings_withdrawable_coins = sub_agents_earnings_withdrawable_coins + $2,
             host_earnings_coins = host_earnings_coins + $3,
             host_earnings_withdrawable_coins = host_earnings_withdrawable_coins + $3,
             updated_at = NOW()
         WHERE uid = $4 RETURNING *`,
        [restore, backToSubAgents, backToHost, uid]
      );
      // The request row carries the uid, so the wallet exists; a missing one is a broken account, not
      // a crash inside the mapper. Refuse it plainly instead.
      if (wUpd.rowCount === 0) {
        throw new CallEngineError('WALLET_NOT_FOUND', 'محفظة الحساب غير موجودة', 404);
      }
      const wAfter = this._mapWallet(wUpd.rows[0]);

      if (backToSubAgents > 0) {
        await c.query(
          `INSERT INTO ledger_entries (entry_uuid, uid, entry_type, bucket, delta, balance_after, idempotency_key, reference_id, description, metadata, created_at)
           VALUES ($1,$2,'WITHDRAWAL_REFUND','AGENCY_EARNINGS',$3,$4,$5,$6,$7,$8, to_timestamp($9::double precision/1000))`,
          [crypto.randomUUID(), uid, backToSubAgents, wAfter.subAgentsEarningsCoins, `payout_cancel_ag_${requestId}`, requestId, `إلغاء طلب سحب من صاحبه: عودة أرباح الوكالة (+${backToSubAgents} نقطة)`, JSON.stringify({ withdrawableCoins: backToSubAgents }),
            this.now()
          ]
        );
      }
      if (backToHost > 0) {
        await c.query(
          `INSERT INTO ledger_entries (entry_uuid, uid, entry_type, bucket, delta, balance_after, idempotency_key, reference_id, description, metadata, created_at)
           VALUES ($1,$2,'WITHDRAWAL_REFUND','HOST_EARNINGS',$3,$4,$5,$6,$7,$8, to_timestamp($9::double precision/1000))`,
          [crypto.randomUUID(), uid, backToHost, wAfter.hostEarningsCoins, `payout_cancel_host_${requestId}`, requestId, `إلغاء طلب سحب من صاحبه: عودة أرباح المضيف (+${backToHost} نقطة)`, JSON.stringify({ withdrawableCoins: backToHost }),
            this.now()
          ]
        );
      }

      const upd = await c.query(
        `UPDATE payout_requests SET status = 'CANCELLED', cancelled_at = NOW() WHERE id = $1 RETURNING *`,
        [requestId]
      );
      await c.query(
        `INSERT INTO audit_logs (actor_uid, action, target_id, details) VALUES ($1,'PAYOUT_CANCELLED',$2,$3)`,
        [uid, String(requestId), JSON.stringify({ uid, amountCoins: restore })]
      );

      upd.rows[0].display_name = reqRow.display_name ?? '';
      return { request: this._mapPayoutRequest(upd.rows[0]), wallet: wAfter };
    });
  }

  async setUserStatus({ reviewerUid, targetUid, status, reason = '' }) {
    return this._withTx(async (c) => {
      const normalized = String(status || '').trim().toUpperCase();
      if (!VALID_USER_STATUSES.has(normalized)) {
        throw new CallEngineError('INVALID_STATUS', 'الحالة يجب أن تكون ACTIVE أو SUSPENDED أو BANNED', 400);
      }
      return this._applyUserStatusTx(c, { reviewerUid, targetUid, status: normalized, reason });
    });
  }

  /**
   * Postgres twin of `_applyUserStatusSync`: the one place a status changes, the moderation report
   * path included, with the same guard from adminAuthority.js.
   */
  async _applyUserStatusTx(c, { reviewerUid, targetUid, status, reason = '' }) {
    {
      const { user } = await this._ensureUserTx(c, { uid: targetUid });
      // Same rule as the memory store: the reviewer is read, and only a named system actor - which
      // has no account by design - is answered without a row.
      const reviewer = isSystemReviewer(reviewerUid)
        ? { uid: String(reviewerUid).trim(), adminRole: 'NONE' }
        : this._mapUser(await requireUserRowTx(c, reviewerUid));
      assertCanChangeUserStatus({
        reviewerUid,
        reviewerAdminRole: reviewer.adminRole,
        targetUid,
        targetAdminRole: user.adminRole
      });
      const normalized = status;
      const nowMs = this.now();
      // An account whose status was never recorded is not ACTIVE: the audit row says unknown
      // rather than filling in the status the change is meant to be measured against.
      const prevStatus = user.status ? String(user.status).toUpperCase() : null;
      const nextReason = normalized === 'ACTIVE' ? null : (String(reason || '').trim() || 'إجراء إداري');

      const res = await c.query(
        `UPDATE users
         SET status = $1,
             status_reason = $2,
             status_updated_at = $3,
             status_updated_by = $4,
             updated_at = NOW()
         WHERE uid = $5
         RETURNING *`,
        [normalized, nextReason, nowMs, reviewerUid, targetUid]
      );
      await c.query(
        `INSERT INTO audit_logs (actor_uid, action, target_id, details) VALUES ($1,'USER_STATUS_UPDATED',$2,$3)`,
        [reviewerUid, targetUid, JSON.stringify({
          previousStatus: prevStatus,
          status: normalized,
          reason: nextReason,
          // Same mark as the memory store: an automatic ban says so in the row itself.
          ...(isSystemReviewer(reviewerUid) ? { actorKind: 'SYSTEM' } : {})
        })]
      );
      return { user: this._mapUser(res.rows[0]) };
    }
  }

  async listHostApplications(status = 'PENDING', { limit = ADMIN_PAGE_DEFAULT, cursor = null } = {}) {
    const target = String(status || 'PENDING').toUpperCase();
    const params = [];
    const where = ['deleted_at IS NULL'];
    if (target === 'ALL') {
      where.push("host_status <> 'NONE'");
    } else {
      params.push(target);
      where.push(`host_status = $${params.length}`);
    }
    if (cursor) {
      params.push(new Date(cursor.ts).toISOString());
      const tsIdx = params.length;
      params.push(String(cursor.id));
      where.push(`(updated_at, uid) < ($${tsIdx}::timestamptz, $${params.length})`);
    }
    params.push(Math.max(1, Math.min(200, Number(limit) || ADMIN_PAGE_DEFAULT)));
    const res = await this.pool.query(
      `SELECT * FROM users WHERE ${where.join(' AND ')} ORDER BY updated_at DESC, uid DESC LIMIT $${params.length}`,
      params
    );
    return res.rows.map((r) => this._mapUser(r));
  }

  async reviewHostApplication({ reviewerUid, targetUid, decision, hostCommissionPercent = null, reason = null }) {
    return this._withTx(async (c) => {
      const normalized = String(decision || '').trim().toUpperCase();
      if (normalized !== 'APPROVED' && normalized !== 'REJECTED') {
        throw new CallEngineError('INVALID_DECISION', 'القرار يجب أن يكون APPROVED أو REJECTED', 400);
      }
      const { user } = await this._ensureUserTx(c, { uid: targetUid });
      if (hostCommissionPercent !== null && hostCommissionPercent !== undefined) {
        const hostCommissionConfig = await this._getEconomyConfigTx(c);
        validateCommissionPair(hostCommissionPercent, user.agentCommissionPercent, hostCommissionConfig.minPlatformPercent);
      }
      const nextIsHost = normalized === 'APPROVED';
      const res = await c.query(
        `UPDATE users
         SET is_host = $1,
             host_status = $2,
             host_commission_percent = COALESCE($3, host_commission_percent),
             updated_at = NOW()
         WHERE uid = $4
         RETURNING *`,
        [nextIsHost, normalized, hostCommissionPercent ?? null, targetUid]
      );
      const updatedUser = this._mapUser(res.rows[0]);
      await c.query(
        `INSERT INTO audit_logs (actor_uid, action, target_id, details) VALUES ($1,'REVIEW_HOST_APPLICATION',$2,$3)`,
        [
          reviewerUid,
          targetUid,
          JSON.stringify({
            decision: normalized,
            hostCommissionPercent: updatedUser.hostCommissionPercent,
            agencyName: updatedUser.agencyName,
            reason: reason || null
          })
        ]
      );
      return { user: updatedUser };
    });
  }

  /**
   * Postgres twin of `adoptConfiguredAdminRole`: one conditional UPDATE, so a role that already
   * exists is never replaced by configuration, and the audit row names the source.
   */
  async adoptConfiguredAdminRole({ uid, adminRole, source = 'ADMIN_ROLE_MAP' }) {
    const normalized = resolveAdminRoleSync(adminRole);
    if (normalized === 'NONE') return { adopted: false, user: null };
    return this._withTx(async (c) => {
      const { user: ensured } = await this._ensureUserTx(c, { uid });
      // Same once-only rule as the memory twin, read from the audit trail inside the same tx.
      const prior = await c.query(
        `SELECT 1 FROM audit_logs WHERE action = 'ADMIN_ROLE_ADOPTED_FROM_CONFIGURATION' AND target_id = $1 LIMIT 1`,
        [uid]
      );
      if (Array.isArray(prior.rows) && prior.rows.length > 0) return { adopted: false, user: ensured };
      const res = await c.query(
        `UPDATE users SET admin_role = $2, is_admin = TRUE, updated_at = NOW()
         WHERE uid = $1 AND COALESCE(admin_role, 'NONE') = 'NONE' RETURNING *`,
        [uid, normalized]
      );
      const row = Array.isArray(res.rows) ? res.rows[0] : null;
      if (!row) {
        const current = await c.query(`SELECT * FROM users WHERE uid = $1`, [uid]);
        const existing = Array.isArray(current.rows) ? current.rows[0] : null;
        return { adopted: false, user: existing ? this._mapUser(existing) : null };
      }
      await c.query(
        `INSERT INTO audit_logs (actor_uid, action, target_id, details)
         VALUES ('system_role_bootstrap','ADMIN_ROLE_ADOPTED_FROM_CONFIGURATION',$1,$2)`,
        [uid, JSON.stringify({ role: normalized, source, note: 'configuration bootstrap, not a reviewer action' })]
      );
      return { adopted: true, user: this._mapUser(row) };
    });
  }

  async adminSetUserRolesAndCommission({
    reviewerUid,
    // Required: a default here made a caller that forgot it an admin by omission.
    reviewerAdminRole,
    targetUid,
    isAgent,
    isHost,
    isAdmin,
    adminRole,
    agentCommissionPercent,
    hostCommissionPercent,
    primaryCutPercent,
    agencyName
  }) {
    return this._withTx(async (c) => {
      const isModifyingAdminPrivileges = typeof isAdmin === 'boolean' || adminRole !== undefined; if (isModifyingAdminPrivileges && String(targetUid).trim() !== PLATFORM_TREASURY_UID) await requireUserRowTx(c, targetUid); // unknown uid is a 404 here, never an account minted by the write below. Same single treasury exception as the memory store
      if (isModifyingAdminPrivileges && reviewerAdminRole !== 'SUPER_ADMIN') {
        throw new CallEngineError(
          'FORBIDDEN_SUPER_ADMIN_REQUIRED',
          'تعيين أو تعديل الأدوار الإدارية محصور بالمشرف الأعلى (SUPER_ADMIN) فقط.',
          403
        );
      }

      const { user } = await this._ensureUserTx(c, { uid: targetUid }); await c.query('SELECT pg_advisory_xact_lock(9102441)'); // admin last-holder guard; one key shared by both calls, and see the PR for why not FOR UPDATE
      // Same two refusals as the memory store, counted inside the transaction so two demotions
      // running at once cannot both see a second admin. The platform treasury is excluded: it is a
      // system row with no sign-in, so it can never be the admin that is left.
      const losesSuperAdmin = user.adminRole === 'SUPER_ADMIN'
        && ((adminRole !== undefined && String(adminRole).toUpperCase() !== 'SUPER_ADMIN') || isAdmin === false);
      if (losesSuperAdmin) {
        if (String(targetUid).trim() === String(reviewerUid).trim()) {
          throw new CallEngineError(
            'ADMIN_SELF_DEMOTION_REFUSED',
            'لا يمكنك إزالة صلاحية المشرف الأعلى عن حسابك: اطلب من مشرف أعلى آخر أن يغيّرها.',
            409
          );
        }
        const others = await c.query(
          `SELECT count(*)::int AS n FROM users WHERE admin_role = 'SUPER_ADMIN' AND uid <> $1 AND uid <> $2`,
          [String(targetUid).trim(), PLATFORM_TREASURY_UID]
        );
        if (Number(others.rows[0].n) === 0) {
          throw new CallEngineError(
            'LAST_ADMIN_REFUSED',
            'لا يمكن إزالة صلاحية المشرف الأعلى عن آخر حساب يحملها: عيّن مشرفًا أعلى آخر أولًا.',
            409
          );
        }
      }
      // Same rule as the memory store: the target has to be inside the reviewer's own agency before
      // its contract terms - a commission, a host approval, an agency name - can be written.
      const isOwnershipSensitive = agentCommissionPercent !== undefined || hostCommissionPercent !== undefined
        || primaryCutPercent !== undefined || typeof isHost === 'boolean' || agencyName !== undefined;
      if (isOwnershipSensitive && reviewerAdminRole !== 'SUPER_ADMIN') {
        // Read, never create: an unknown reviewer is not a scope problem, and the ensure here
        // answered FORBIDDEN_AGENCY_SCOPE for a uid that has no row at all. Same lookup and same
        // code as the memory store.
        const reviewer = this._mapUser(await requireUserRowTx(c, reviewerUid));
        if (!reviewer.agencyId || !user.agencyId || reviewer.agencyId !== user.agencyId) {
          throw new CallEngineError(
            'FORBIDDEN_AGENCY_SCOPE',
            'لا يمكن تعديل شروط وكالة أخرى: الحساب المستهدف ليس داخل وكالتك.',
            403,
            { reviewerAgencyId: reviewer.agencyId || null, targetAgencyId: user.agencyId || null }
          );
        }
      }
      if (agentCommissionPercent !== undefined || hostCommissionPercent !== undefined) {
        const nextHost = hostCommissionPercent !== undefined ? hostCommissionPercent : user.hostCommissionPercent;
        const nextAgent = agentCommissionPercent !== undefined ? agentCommissionPercent : user.agentCommissionPercent;
        const commissionConfig = await this._getEconomyConfigTx(c);
        validateCommissionPair(nextHost, nextAgent, commissionConfig.minPlatformPercent);
      }
      // Moments one and two of the ceiling, same rule and same codes as the memory store: the pair
      // check compares two rates on one account, while the split compares this account's rate with a
      // different account's, so a rate that passes there can still be clipped when a gift is paid.
      if (resolveAgenciesEnabled(this.env)) {
        const ceilingConfig = await this._getEconomyConfigTx(c);
        if (agentCommissionPercent !== undefined) {
          // The whole subtree, not the direct children: a primary works through secondaries, and a
          // direct-children scan would read no hosts and then let it set any rate it liked. One
          // function answers it, shared with the invite paths.
          const { maxHostRate, ceiling } = await this._agentRateCeilingForPrimaryTx(c, targetUid, ceilingConfig);
          if (Number(agentCommissionPercent) > ceiling) {
            throw new CallEngineError('AGENT_RATE_EXCEEDS_HOST_CEILING',
              `نسبة الوكيل ${agentCommissionPercent}% تتجاوز الحد ${ceiling}% لمضيف بنسبة ${maxHostRate}%، فتُقتطع بلا إشعار.`,
              409, { agentCommissionPercent: Number(agentCommissionPercent), maxHostRate, ceiling });
          }
        }
        if (hostCommissionPercent !== undefined) {
          const hm = await c.query(`SELECT parent_agent_uid FROM agency_memberships WHERE uid = $1`, [targetUid]);
          const agentUid = hm.rows[0]?.parent_agent_uid || null;
          if (agentUid) {
            const agentRate = await this._liveAgentRateTx(c, agentUid);
            const ceiling = 100 - normalizeMinPlatformPercent(ceilingConfig.minPlatformPercent) - agentRate;
            if (Number(hostCommissionPercent) > ceiling) {
              throw new CallEngineError('HOST_RATE_EXCEEDS_AGENT_CEILING',
                `نسبة المضيف ${hostCommissionPercent}% مع نسبة الوكيل ${agentRate}% تتجاوز الحد ${ceiling}%، فتُقتطع عمولة الوكيل بلا إشعار.`,
                409, { hostCommissionPercent: Number(hostCommissionPercent), agentRate, ceiling });
            }
          }
        }
      }
      let nextPrimaryCut = null;
      if (primaryCutPercent !== undefined) {
        const cut = Number(primaryCutPercent);
        if (!Number.isInteger(cut) || cut < 0 || cut > MAX_PRIMARY_CUT_PERCENT) {
          throw new CallEngineError('INVALID_PRIMARY_CUT',
            `حصة الوكيل الأول يجب أن تكون بين 0% و ${MAX_PRIMARY_CUT_PERCENT}%`, 400);
        }
        nextPrimaryCut = cut;
      }

      let nextIsAdmin = null;
      let nextAdminRole = null;
      if (adminRole !== undefined) {
        const upperRole = String(adminRole || 'NONE').trim().toUpperCase();
        if (!VALID_ADMIN_ROLES.has(upperRole)) {
          throw new CallEngineError('INVALID_ADMIN_ROLE', 'الدور الإداري غير معروف', 400);
        }
        nextAdminRole = upperRole;
        nextIsAdmin = upperRole !== 'NONE';
      } else if (typeof isAdmin === 'boolean') {
        // Same rule as the memory store: the boolean can take a role away, it cannot grant one.
        if (isAdmin && (!user.adminRole || user.adminRole === 'NONE')) {
          throw new CallEngineError('INVALID_ADMIN_ROLE', 'منح صلاحية إدارية يتطلب دوراً محدداً', 400);
        }
        nextIsAdmin = isAdmin;
        nextAdminRole = isAdmin ? user.adminRole : 'NONE';
      }

      const nextIsAgent = typeof isAgent === 'boolean' ? isAgent : user.isAgent;
      const resolvedAgencyId = nextIsAgent && !user.agencyId
        ? `ag_${targetUid.slice(0, 8)}`
        : user.agencyId;
      let resolvedAgencyName = agencyName !== undefined ? String(agencyName).trim() : null;
      if (nextIsAgent && !user.agencyId && !resolvedAgencyName) {
        resolvedAgencyName = user.agencyName || `وكالة ${user.displayName}`;
      }

      const res = await c.query(
        `UPDATE users SET
           is_agent = COALESCE($1, is_agent),
           is_host = COALESCE($2, is_host),
           host_status = CASE WHEN $2 = TRUE THEN 'APPROVED' WHEN $2 = FALSE THEN 'NONE' ELSE host_status END,
           is_admin = COALESCE($3, is_admin),
           admin_role = COALESCE($9, admin_role), admin_permissions = CASE WHEN COALESCE($9, admin_role) IS DISTINCT FROM admin_role THEN NULL ELSE admin_permissions END, -- $9 is the NEW role and NULL means "leave the role alone", so a null $9 must not clear the list
           agent_commission_percent = COALESCE($4, agent_commission_percent),
           primary_cut_percent = COALESCE($10, primary_cut_percent),
           host_commission_percent = COALESCE($5, host_commission_percent),
           agency_id = CASE WHEN $6 <> '' THEN $6 ELSE agency_id END,
           agency_name = COALESCE($8, agency_name),
           updated_at = NOW()
         WHERE uid = $7 RETURNING *`,
        [
          typeof isAgent === 'boolean' ? isAgent : null,
          typeof isHost === 'boolean' ? isHost : null,
          nextIsAdmin,
          agentCommissionPercent ?? null,
          hostCommissionPercent ?? null,
          resolvedAgencyId,
          targetUid,
          resolvedAgencyName,
          nextAdminRole,
          nextPrimaryCut
        ]
      );
      const updatedUser = this._mapUser(res.rows[0]);
      if (updatedUser.isAgent && resolvedAgencyId) {
        await c.query(
          `INSERT INTO agencies (id, owner_uid, name, country, commission_percent)
           VALUES ($1,$2,$3,$4,$5)
           ON CONFLICT (id) DO UPDATE SET commission_percent=EXCLUDED.commission_percent, name=CASE WHEN $3 <> '' THEN $3 ELSE agencies.name END`,
          [resolvedAgencyId, targetUid, updatedUser.agencyName || `وكالة ${updatedUser.displayName}`, updatedUser.country || '', updatedUser.agentCommissionPercent]
        );
      }
      // The agent's own row, so their referral code resolves the way a sub-agent's does. No parent:
      // the row is theirs. An existing row is left alone (a sub-agent promoted to agent keeps the
      // row they were recruited on and its parent).
      if (updatedUser.isAgent) {
        await c.query(
          `INSERT INTO agency_memberships (uid, agency_id, role, parent_agent_uid, commission_percent)
           VALUES ($1, $2, 'AGENT', NULL, $3)
           ON CONFLICT (uid) DO NOTHING`,
          [targetUid, resolvedAgencyId || `ag_${targetUid}`, updatedUser.agentCommissionPercent ?? null]
        );
      }
      await c.query(
        `INSERT INTO audit_logs (actor_uid, action, target_id, details) VALUES ($1,'ADMIN_UPDATE_USER_ROLES',$2,$3)`,
        [
          reviewerUid,
          targetUid,
          JSON.stringify({
            previous: roleAuditSnapshot(user), isAgent: updatedUser.isAgent,
            isHost: updatedUser.isHost,
            isAdmin: updatedUser.isAdmin,
            adminRole: updatedUser.adminRole,
            agentCommissionPercent: updatedUser.agentCommissionPercent,
            hostCommissionPercent: updatedUser.hostCommissionPercent,
            agencyName: updatedUser.agencyName
          })
        ]
      );
      return updatedUser;
    });
  }

  async getAgencyDashboard(uid) {
    return this._withTx(async (c) => {
      const { user, wallet } = await this._ensureUserTx(c, { uid });
      const subs = await c.query(
        `SELECT m.*, u.display_name, u.country FROM agency_memberships m LEFT JOIN users u ON u.uid = m.uid WHERE m.parent_agent_uid = $1 AND (m.role IS NULL OR m.role NOT IN ('HOST','AGENT'))`,
        [uid]
      );
      const payouts = await c.query(
        `SELECT p.*, u.deleted_at FROM payout_requests p LEFT JOIN users u ON u.uid = p.uid
          WHERE p.uid = $1 ORDER BY p.created_at DESC LIMIT 50`,
        [uid]
      );
      const figures = await c.query(
        `WITH attributed AS (
           SELECT m.parent_agent_uid AS sub_agent_uid, m.uid
             FROM agency_memberships m WHERE m.parent_agent_uid = ANY($1::text[])
         ),
         month_revenue AS (
           SELECT a.sub_agent_uid, COALESCE(SUM(l.delta), 0)::bigint AS revenue
           FROM attributed a
           JOIN ledger_entries l ON l.uid = a.uid
           WHERE l.delta > 0 AND l.bucket IN ('HOST_EARNINGS','AGENCY_EARNINGS')
             AND l.entry_type <> 'WITHDRAWAL_REFUND'
             AND l.created_at >= (date_trunc('month', to_timestamp($2::double precision/1000) AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')
           GROUP BY a.sub_agent_uid
         ),
         month_commission AS (
           SELECT l.uid AS sub_agent_uid, COALESCE(SUM(l.delta), 0)::bigint AS credited,
                  COUNT(*)::int AS entries
           FROM ledger_entries l
           WHERE l.entry_type = 'AGENT_COMMISSION' AND l.uid = ANY($1::text[])
             AND l.created_at >= (date_trunc('month', to_timestamp($2::double precision/1000) AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')
           GROUP BY l.uid
         )
         SELECT s.uid AS sub_agent_uid, h.hosts_count,
                COALESCE(m.revenue, 0)::bigint AS revenue,
                COALESCE(k.credited, 0)::bigint AS credited,
                COALESCE(k.entries, 0)::int AS commission_entries
         FROM unnest($1::text[]) AS s(uid)
         LEFT JOIN (
           SELECT a.sub_agent_uid, COUNT(DISTINCT a.uid)::int AS hosts_count
             FROM attributed a GROUP BY a.sub_agent_uid
         ) h ON h.sub_agent_uid = s.uid
         LEFT JOIN month_revenue m ON m.sub_agent_uid = s.uid
         LEFT JOIN month_commission k ON k.sub_agent_uid = s.uid`,
        // The caller is in the list on purpose: its own attributed hosts are the figures the card
        // list cannot show, and one query answers both.
        [[...subs.rows.map((r) => r.uid), uid], this.now()]
      );
      const bySubAgent = new Map(figures.rows.map((r) => [r.sub_agent_uid, r]));
      // A membership row with no rate has no commission figure: 0 would be a number somebody could
      // act on, and this one was never computed.
      const rateOf = (row) => {
        const raw = row.commission_percent;
        if (raw === null || raw === undefined || raw === '') return null;
        const n = Number(raw);
        return Number.isFinite(n) ? n : null;
      };
      // Same rule as the memory twin: with the flag on and a primary above this agent, the split
      // pays the primary's live rate, so the card reports that number and not the frozen row.
      const liveRates = new Map();
      if (resolveAgenciesEnabled(this.env)) {
        for (const r of subs.rows) {
          if (r.parent_agent_uid) liveRates.set(r.uid, await this._liveAgentRateTx(c, r.uid));
        }
      }
      return {
        user,
        wallet,
        subAgents: subs.rows.map((r) => {
          const f = bySubAgent.get(r.uid);
          // A sub-agent with no attributed host has no revenue base: 0 would read as "computed, and
          // it is zero". The commission is a different question and is answered from the ledger
          // whatever the roster says - see the memory twin for why.
          const hasHosts = Boolean(f) && f.hosts_count !== null && f.hosts_count !== undefined;
          return {
            id: r.uid,
            uid: r.uid,
            name: r.display_name || r.uid,
            country: r.country || '',
            agencyId: r.agency_id,
            parentAgentUid: r.parent_agent_uid,
            commissionPercent: liveRates.has(r.uid) ? liveRates.get(r.uid) : rateOf(r),
            hostsCount: hasHosts ? Number(f.hosts_count) : null,
            monthlyRevenueCoins: hasHosts ? Number(f.revenue || 0) : null,
            agentCommissionEarned: Number(f?.commission_entries || 0) > 0 ? Number(f.credited || 0) : null,
            // A row this server minted is an attribution record with no account behind it, and the
            // card says so: nothing on the screen may offer to sign in, notify or pay it.
            legacyMinted: isLegacyMintedUid(r.uid),
            status: 'نشط'
          };
        }),
        // The hosts this account recruited itself: the same figures, for the same reason as the
        // memory twin.
        ownHosts: (() => {
          const f = bySubAgent.get(uid);
          const hasHosts = Boolean(f) && f.hosts_count !== null && f.hosts_count !== undefined;
          return {
            hostsCount: hasHosts ? Number(f.hosts_count) : null,
            monthlyRevenueCoins: hasHosts ? Number(f.revenue || 0) : null,
            agentCommissionEarned: Number(f?.commission_entries || 0) > 0 ? Number(f.credited || 0) : null
          };
        })(),
        // The offers still standing, so the primary's screen shows what it is waiting on without a
        // second request. Expiry is applied on this read too, on the rows it notices are past it.
        invites: await (async () => {
          const rows = await c.query(
            `SELECT * FROM agency_invites WHERE inviter_uid = $1 ORDER BY created_at DESC`,
            [uid]
          );
          const invites = [];
          for (const row of rows.rows) {
            invites.push(publicAgencyInvite(await this._expireInviteIfStaleTx(c, this._mapAgencyInviteRow(row))));
          }
          return invites;
        })(),
        payouts: payouts.rows.map((r) => this._mapPayoutRequest(r))
      };
    });
  }

  /**
   * DEPRECATED: the mint path this defect was about.
   *
   * It creates a uid nothing can sign in as, so the account it attributes commission to can never set
   * a payout destination, withdraw, be notified, or have agreed to anything. No route calls it any
   * more: `POST /api/agency/sub-agents` creates an invite, and the invite is accepted by a real
   * account. It is kept only because the split fixtures build their attribution through it, and the
   * rows it writes carry the legacy marker, so nothing downstream treats one as an account.
   *
   * Every new sub-agent comes from `createSubAgentInvite` + `acceptSubAgentInvite`.
   */
  async recruitSubAgent({ agentUid, subAgentName, country = '', subAgentUid = null }) {
    return this._withTx(async (c) => {
      const { user } = await this._ensureUserTx(c, { uid: agentUid });
      if (!user.isAgent && resolveAdminRoleSync(user.adminRole) === 'NONE') {
        throw new CallEngineError('AGENT_REQUIRED', 'هذه الميزة مخصصة للوكلاء المعتمدين فقط', 403);
      }
      if (!subAgentName || !String(subAgentName).trim()) {
        throw new CallEngineError('INVALID_NAME', 'اسم الوكيل الفرعي مطلوب', 400);
      }
      const agencyId = user.agencyId || `ag_${agentUid.slice(0, 8)}`;
      await c.query(
        `INSERT INTO agencies (id, owner_uid, name, country, commission_percent)
         VALUES ($1,$2,$3,$4,$5) ON CONFLICT (id) DO NOTHING`,
        [agencyId, agentUid, `وكالة ${user.displayName}`, user.country || '', user.agentCommissionPercent || 20]
      );
      const targetUid = subAgentUid || `sub_${crypto.randomUUID().slice(0, 10)}`;
      // A sub-agent is an identity this agency creates. Naming an existing account would adopt that
      // person: the old INSERT ... ON CONFLICT DO UPDATE renamed their profile, and the membership
      // upsert moved them under this agency. Both are refused now, and the INSERTs below cannot
      // update an existing row even if two requests race past this check.
      if (subAgentUid) {
        const existingUser = await c.query(`SELECT 1 FROM users WHERE uid = $1`, [targetUid]);
        const existingMembership = await c.query(`SELECT 1 FROM agency_memberships WHERE uid = $1`, [targetUid]);
        if (existingUser.rowCount > 0 || existingMembership.rowCount > 0) {
          throw new CallEngineError('SUB_AGENT_UID_TAKEN', 'هذا المعرف يخص حساباً قائماً ولا يمكن توظيفه كوكيل فرعي', 409);
        }
      }
      const insertedUser = await c.query(
        `INSERT INTO users (uid, display_name, country, referral_code)
         VALUES ($1,$2,$3,$4)
         ON CONFLICT (uid) DO NOTHING`,
        [targetUid, String(subAgentName).trim(), String(country || '').trim(), generateReferralCode(targetUid)]
      );
      if (!insertedUser.rowCount) {
        throw new CallEngineError('SUB_AGENT_UID_TAKEN', 'هذا المعرف يخص حساباً قائماً ولا يمكن توظيفه كوكيل فرعي', 409);
      }
      const insertedMembership = await c.query(
        `INSERT INTO agency_memberships (uid, agency_id, role, parent_agent_uid, commission_percent)
         VALUES ($1,$2,'SUB_AGENT',$3,$4)
         ON CONFLICT (uid) DO NOTHING`,
        [targetUid, agencyId, agentUid, user.agentCommissionPercent || 20]
      );
      if (!insertedMembership.rowCount) {
        throw new CallEngineError('SUB_AGENT_UID_TAKEN', 'هذا المعرف يخص حساباً قائماً ولا يمكن توظيفه كوكيل فرعي', 409);
      }
      const countRes = await c.query(`SELECT COUNT(*)::int AS cnt FROM agency_memberships WHERE parent_agent_uid=$1 AND (role IS NULL OR role NOT IN ('HOST','AGENT'))`, [agentUid]);
      return {
        membership: {
          id: targetUid,
          uid: targetUid,
          name: String(subAgentName).trim(),
          country: String(country || '').trim(),
          agencyId,
          parentAgentUid: agentUid,
          commissionPercent: user.agentCommissionPercent || 20,
          hostsCount: null,
          monthlyRevenueCoins: null,
          agentCommissionEarned: null,
          status: 'قيد التفعيل'
        },
        subAgentsCount: countRes.rows[0].cnt
      };
    });
  }


  /** The Postgres twin of the memory store's `setSubAgentCommission`. */
  async setSubAgentCommission({ actorUid, subAgentUid, commissionPercent, isAdmin = false }) {
    return this._withTx(async (c) => {
      // FOR UPDATE: two rate changes landing together must not both read the same previous value,
      // which would record a `from` that was never true and lose one of the changes.
      const m = await c.query(`SELECT uid, agency_id, parent_agent_uid, commission_percent, role FROM agency_memberships WHERE uid = $1 FOR UPDATE`, [subAgentUid]);
      if (m.rowCount === 0) {
        throw new CallEngineError('SUB_AGENT_NOT_FOUND', 'الوكيل الفرعي غير موجود', 404);
      }
      if (!isAdmin && m.rows[0].parent_agent_uid !== actorUid) {
        throw new CallEngineError('NOT_AGENCY_OWNER', 'تعديل نسبة الوكيل متاح لمالك الوكالة أو الإدارة فقط', 403);
      }
      const rate = Number(commissionPercent);
      // Whole percentages: the admin control is a slider in whole points, and a fractional rate
      // would not survive the client's integer field on the way back.
      if (!Number.isFinite(rate) || !Number.isInteger(rate) || rate < 0 || rate > 100) {
        throw new CallEngineError('INVALID_COMMISSION_RATE', 'نسبة العمولة يجب أن تكون رقماً بين 0 و100', 400);
      }
      const raw = m.rows[0].commission_percent;
      const previous = raw === null || raw === undefined ? null : Number(raw);
      await c.query(`UPDATE agency_memberships SET commission_percent = $1 WHERE uid = $2`, [rate, subAgentUid]);
      await c.query(
        `INSERT INTO audit_logs (actor_uid, action, target_id, details) VALUES ($1,'SUB_AGENT_COMMISSION_CHANGED',$2,$3)`,
        [actorUid, subAgentUid, JSON.stringify({ from: previous, to: rate, agencyId: m.rows[0].agency_id || null, ownerUid: m.rows[0].parent_agent_uid || null })]
      );
      return { membership: { id: subAgentUid, uid: subAgentUid, commissionPercent: rate }, previousCommissionPercent: previous };
    });
  }

  // -------------------------------------------------------------------------------------------
  // Agency invites (migration 051)
  //
  // The shape is the same in both stores: an offer row with a state, decided by the invitee in an
  // account they can sign in to, and a membership written at accept time. Nothing here mints a uid.
  // -------------------------------------------------------------------------------------------

  /** Every open invite this account holds that is past its expiry becomes EXPIRED, in one statement. */
  async _expireStaleInvitesTx(c, inviterUid) {
    await c.query(
      `UPDATE agency_invites SET state = 'EXPIRED', decided_at = NOW()
        WHERE inviter_uid = $1 AND state = 'PENDING' AND expires_at <= to_timestamp($2::double precision/1000)`,
      [inviterUid, this.now()]
    );
  }

  /**
   * Offer a real account a place under this agency. No uid is created, and no user row: the person is
   * not a user yet, and the only thing stored about them is the contact the offer has to reach.
   */
  async createSubAgentInvite({ agentUid, inviteePhone = '', inviteeEmail = '', commissionPercent = null }) {
    return this._withTx(async (c) => {
      const { user } = await this._ensureUserTx(c, { uid: agentUid });
      if (!user.isAgent && resolveAdminRoleSync(user.adminRole) === 'NONE') {
        throw new CallEngineError('AGENT_REQUIRED', 'هذه الميزة مخصصة للوكلاء المعتمدين فقط', 403);
      }
      const contact = normalizeInviteContact({ inviteePhone, inviteeEmail });
      const rate = normalizeInviteRate(
        commissionPercent === null || commissionPercent === undefined ? user.agentCommissionPercent : commissionPercent
      );
      // The rate is a money term of this agency's book, so the ceiling is this agency's, checked where
      // the offer is made rather than discovered at accept time.
      const { maxHostRate, ceiling } = await this._agentRateCeilingForPrimaryTx(c, agentUid);
      if (rate > ceiling) {
        throw new CallEngineError('AGENT_RATE_EXCEEDS_HOST_CEILING',
          `نسبة الوكيل ${rate}% تتجاوز الحد ${ceiling}% لمضيف بنسبة ${maxHostRate}%، فتُقتطع بلا إشعار.`,
          409, { agentCommissionPercent: rate, maxHostRate, ceiling });
      }
      const selfPhone = normalizeInvitePhone(user.phoneNumber);
      const selfEmail = normalizeInviteEmail(user.email);
      if ((contact.phone && contact.phone === selfPhone) || (contact.email && contact.email === selfEmail)) {
        throw new CallEngineError('SUB_AGENT_SELF_INVITE', 'لا يمكنك دعوة حسابك إلى وكالتك', 400);
      }
      // The stale ones are closed first, so the duplicate check below reads the state the inviter's
      // screen will show rather than a PENDING row that is already past its date.
      await this._expireStaleInvitesTx(c, agentUid);
      const open = await c.query(
        `SELECT invitee_phone, invitee_email FROM agency_invites WHERE inviter_uid = $1 AND state = 'PENDING'`,
        [agentUid]
      );
      const duplicate = open.rows.some((r) =>
        (contact.phone && r.invitee_phone === contact.phone)
        || (contact.email && String(r.invitee_email || '').toLowerCase() === contact.email));
      if (duplicate) {
        throw new CallEngineError('SUB_AGENT_INVITE_DUPLICATE', 'هناك دعوة معلّقة لهذا الشخص بالفعل', 409);
      }
      if (open.rowCount >= MAX_OPEN_AGENCY_INVITES) {
        throw new CallEngineError('SUB_AGENT_INVITE_LIMIT',
          `لا يمكن أن يكون لديك أكثر من ${MAX_OPEN_AGENCY_INVITES} دعوة معلّقة في وقت واحد`, 429,
          { limit: MAX_OPEN_AGENCY_INVITES });
      }
      const agencyId = user.agencyId || `ag_${agentUid.slice(0, 8)}`;
      // The agency row the membership will point at exists before the offer does, so accepting it
      // cannot fail on a missing agency.
      await c.query(
        `INSERT INTO agencies (id, owner_uid, name, country, commission_percent)
         VALUES ($1,$2,$3,$4,$5) ON CONFLICT (id) DO NOTHING`,
        [agencyId, agentUid, user.agencyName || `وكالة ${user.displayName}`, user.country || '', user.agentCommissionPercent || 20]
      );
      const id = `agin_${crypto.randomUUID()}`;
      const expiresAtMs = this.now() + resolveAgencyInviteTtlMs(this.env);
      let inserted;
      try {
        inserted = await c.query(
          `INSERT INTO agency_invites
             (id, agency_id, inviter_uid, invitee_phone, invitee_email, commission_percent, state, created_at, expires_at)
           VALUES ($1,$2,$3,$4,$5,$6,'PENDING', NOW(), to_timestamp($7::double precision/1000))
           RETURNING *`,
          [id, agencyId, agentUid, contact.phone, contact.email, rate, expiresAtMs]
        );
      } catch (err) {
        // The partial unique index is what holds when two creates race past the duplicate read above.
        if (err && err.code === '23505') {
          throw new CallEngineError('SUB_AGENT_INVITE_DUPLICATE', 'هناك دعوة معلّقة لهذا الشخص بالفعل', 409);
        }
        throw err;
      }
      await c.query(
        `INSERT INTO audit_logs (actor_uid, action, target_id, details) VALUES ($1,'SUB_AGENT_INVITED',$2,$3)`,
        // The contact is not copied into the audit row: it is the one piece of somebody else's
        // personal data this flow holds, and a second copy in a log is a second place to delete it.
        [agentUid, id, JSON.stringify({ agencyId, commissionPercent: rate, expiresAtMs })]
      );
      return {
        invite: publicAgencyInvite(this._mapAgencyInviteRow(inserted.rows[0])),
        openInvitesCount: open.rowCount + 1
      };
    });
  }

  /** The invites this account has sent, newest first. The primary's view of their pending offers. */
  async listSubAgentInvites({ agentUid }) {
    return this._withTx(async (c) => {
      await this._expireStaleInvitesTx(c, agentUid);
      const rows = await c.query(
        `SELECT * FROM agency_invites WHERE inviter_uid = $1 ORDER BY created_at DESC`,
        [agentUid]
      );
      const invites = rows.rows.map((r) => publicAgencyInvite(this._mapAgencyInviteRow(r)));
      return { invites, pendingCount: invites.filter((i) => i.state === 'PENDING').length };
    });
  }

  /**
   * The invites addressed to this account, which is what the invitee's screen lists.
   *
   * Matched on a contact the account has verified. An invite sent to a number the account has not
   * proved it owns is not shown, because showing it is the same claim the accept route refuses.
   */
  async listMySubAgentInvites({ uid }) {
    return this._withTx(async (c) => {
      const row = await c.query(
        `SELECT phone_number, phone_verified, email, email_verified, deleted_at FROM users WHERE uid = $1`,
        [uid]
      );
      if (row.rowCount === 0 || row.rows[0].deleted_at) return { invites: [] };
      const ownPhone = row.rows[0].phone_verified ? normalizeInvitePhone(row.rows[0].phone_number) : '';
      const ownEmail = row.rows[0].email_verified ? normalizeInviteEmail(row.rows[0].email) : '';
      if (!ownPhone && !ownEmail) return { invites: [] };
      await c.query(
        `UPDATE agency_invites SET state = 'EXPIRED', decided_at = NOW()
          WHERE state = 'PENDING' AND expires_at <= to_timestamp($1::double precision/1000)
            AND (($2 <> '' AND invitee_phone = $2) OR ($3 <> '' AND invitee_email = $3))`,
        [this.now(), ownPhone, ownEmail]
      );
      const rows = await c.query(
        `SELECT i.*, a.name AS agency_name, u.display_name AS inviter_name
           FROM agency_invites i
           LEFT JOIN agencies a ON a.id = i.agency_id
           LEFT JOIN users u ON u.uid = i.inviter_uid
          WHERE i.state = 'PENDING'
            AND ((i.invitee_phone <> '' AND i.invitee_phone = $1) OR (i.invitee_email <> '' AND i.invitee_email = $2))
          ORDER BY i.created_at DESC`,
        [ownPhone, ownEmail]
      );
      return {
        invites: rows.rows.map((r) => ({
          ...publicAgencyInvite(this._mapAgencyInviteRow(r)),
          // Who is asking. The invitee has to be able to tell an agency they know from one they do
          // not before they bind their earnings to it.
          invitingAgencyName: r.agency_name || '',
          inviterName: r.inviter_name || ''
        }))
      };
    });
  }

  /**
   * The account that has proved it holds this contact, or null.
   *
   * The same answer the memory store gives, from one query: a uid, never a name. `regexp_replace`
   * mirrors `normalizeInvitePhone`, so a number stored as `0020...` and the same number stored as
   * `+20...` are the one number they are; only a verified contact matches, which is the rule the
   * accept route and the invitee's own list apply.
   */
  async findVerifiedAccountByContact({ phone = '', email = '' } = {}) {
    const targetPhone = normalizeInvitePhone(phone);
    const targetEmail = normalizeInviteEmail(email);
    if (!targetPhone && !targetEmail) return null;
    const digits = targetPhone.replace(/^\+/, '');
    return this._withTx(async (c) => {
      const rows = await c.query(
        `SELECT uid FROM users
          WHERE deleted_at IS NULL
            AND (
              ($1 <> '' AND phone_verified = true
                AND regexp_replace(regexp_replace(phone_number, '[^0-9]', '', 'g'), '^00', '') = $1)
              OR ($2 <> '' AND email_verified = true AND lower(email) = $2)
            )
          ORDER BY created_at ASC
          LIMIT 1`,
        [digits, targetEmail]
      );
      if (rows.rowCount === 0) return null;
      return { uid: rows.rows[0].uid };
    });
  }

  /**
   * Erase the contact on every invite that has stopped needing one.
   *
   * Expire first, then clear: an offer nobody answered past its expiry is a decided row, and the
   * window runs from the decision. `sha256` of the contact itself, so two offers to one person carry
   * the same digest - which is what makes it usable in a dispute and useless as a contact list.
   */
  async clearDecidedInviteContacts({ olderThanMs = 0 } = {}) {
    return this._withTx(async (c) => {
      await c.query(
        `UPDATE agency_invites SET state = 'EXPIRED', decided_at = NOW()
          WHERE state = 'PENDING' AND expires_at <= NOW()`
      );
      const res = await c.query(
        `UPDATE agency_invites
            SET invitee_contact_hash = encode(sha256(convert_to(
                  CASE WHEN invitee_phone <> '' THEN 'phone:' || invitee_phone
                       ELSE 'email:' || lower(invitee_email) END, 'UTF8')), 'hex'),
                invitee_phone = '',
                invitee_email = '',
                contact_cleared_at = NOW()
          WHERE state <> 'PENDING'
            AND contact_cleared_at IS NULL
            AND decided_at <= to_timestamp($1::double precision/1000)`,
        [Number(olderThanMs) || 0]
      );
      return { cleared: Number(res?.rowCount || 0) };
    });
  }

  /**
   * Accept an offer: this is the only place a sub-agent membership is written for a real account.
   *
   * The checks are the ones the offer cannot make for itself: that the account is the one the offer
   * was addressed to, that it is not already somebody's, that it is an adult (the same gate every
   * earning account passes), and that the rate offered is still inside this agency's ceiling.
   */
  async acceptSubAgentInvite({ inviteId, uid }) {
    await this._expireStaleInviteBeforeTx(inviteId);
    return this._withTx(async (c) => {
      // FOR UPDATE: two accepts of the same invite must not both read PENDING and both write a row.
      const found = await c.query(`SELECT * FROM agency_invites WHERE id = $1 FOR UPDATE`, [String(inviteId || '')]);
      if (found.rowCount === 0) {
        throw new CallEngineError('SUB_AGENT_INVITE_NOT_FOUND', 'الدعوة غير موجودة', 404);
      }
      const invite = this._mapAgencyInviteRow(found.rows[0]);
      await this._expireInviteIfStaleTx(c, invite);
      if (invite.state === 'EXPIRED') {
        throw new CallEngineError('SUB_AGENT_INVITE_EXPIRED', 'انتهت صلاحية هذه الدعوة، اطلب دعوة جديدة', 410,
          { expiresAtMs: invite.expiresAtMs });
      }
      if (invite.state !== 'PENDING') {
        throw new CallEngineError('SUB_AGENT_INVITE_NOT_PENDING', 'لم تعد هذه الدعوة قابلة للقبول', 409,
          { state: invite.state });
      }
      const user = this._mapUser(await requireUserRowTx(c, uid));
      // A minted uid is an attribution record, not an account: it cannot be the thing that accepts.
      // Checked before the age gate, because "this is not an account" is the true reason and an age
      // refusal would send the reader looking at the wrong thing.
      if (isLegacyMintedUid(uid)) {
        throw new CallEngineError('SUB_AGENT_LEGACY_NOT_AN_ACCOUNT',
          'هذا المعرّف سجل إسناد قديم ولا يمثل حساباً', 409);
      }
      // Anyone who earns passes this gate, and it is the predicate assertUserCanOperate applies - not a
      // second standard written for sub-agents.
      assertAdultVerified(user);
      const ownPhone = user.phoneVerified ? normalizeInvitePhone(user.phoneNumber) : '';
      const ownEmail = user.emailVerified ? normalizeInviteEmail(user.email) : '';
      const addressed = (invite.inviteePhone && invite.inviteePhone === ownPhone)
        || (invite.inviteeEmail && invite.inviteeEmail === ownEmail);
      if (!addressed) {
        throw new CallEngineError('SUB_AGENT_INVITE_NOT_ADDRESSED',
          'هذه الدعوة ليست لحسابك، أو لم توثّق الرقم أو البريد الذي أُرسلت إليه', 403);
      }
      if (invite.inviterUid === uid) {
        throw new CallEngineError('SUB_AGENT_SELF_INVITE', 'لا يمكنك دعوة حسابك إلى وكالتك', 400);
      }
      const existing = await c.query(
        `SELECT uid, parent_agent_uid, role FROM agency_memberships WHERE uid = $1`,
        [uid]
      );
      if (existing.rowCount > 0) {
        const row = existing.rows[0];
        if (row.parent_agent_uid) {
          throw new CallEngineError('SUB_AGENT_ALREADY_PARENTED',
            'هذا الحساب تابع لوكيل بالفعل، ولا يمكن نقله بدعوة', 409,
            { parentAgentUid: row.parent_agent_uid });
        }
        throw new CallEngineError('SUB_AGENT_ALREADY_AN_AGENT',
          'هذا الحساب وكيل بنفسه، ولا يمكن أن يصبح وكيلاً فرعياً', 409, { role: row.role || null });
      }
      // The ceiling can move between the offer and the acceptance (a host rate changes, the platform
      // floor changes). Paying the offered rate would clip it silently, so the accept is refused
      // instead and the primary re-offers at a rate the split will actually pay.
      const { maxHostRate, ceiling } = await this._agentRateCeilingForPrimaryTx(c, invite.inviterUid);
      if (invite.commissionPercent > ceiling) {
        throw new CallEngineError('SUB_AGENT_INVITE_RATE_TOO_HIGH',
          `النسبة المعروضة ${invite.commissionPercent}% تجاوزت الحد ${ceiling}% لمضيف بنسبة ${maxHostRate}%`, 409,
          { commissionPercent: invite.commissionPercent, maxHostRate, ceiling });
      }
      const inviter = await c.query(
        `SELECT display_name, country, agency_name, agent_commission_percent FROM users WHERE uid = $1`,
        [invite.inviterUid]
      );
      const inviterRow = inviter.rows[0] || {};
      await c.query(
        `INSERT INTO agencies (id, owner_uid, name, country, commission_percent)
         VALUES ($1,$2,$3,$4,$5) ON CONFLICT (id) DO NOTHING`,
        [invite.agencyId, invite.inviterUid, inviterRow.agency_name || `وكالة ${inviterRow.display_name || ''}`,
          inviterRow.country || '', inviterRow.agent_commission_percent || 20]
      );
      const inserted = await c.query(
        `INSERT INTO agency_memberships (uid, agency_id, role, parent_agent_uid, commission_percent)
         VALUES ($1,$2,'SUB_AGENT',$3,$4)
         ON CONFLICT (uid) DO NOTHING`,
        [uid, invite.agencyId, invite.inviterUid, invite.commissionPercent]
      );
      if (!inserted.rowCount) {
        throw new CallEngineError('SUB_AGENT_ALREADY_PARENTED',
          'هذا الحساب تابع لوكيل بالفعل، ولا يمكن نقله بدعوة', 409);
      }
      const decided = await c.query(
        `UPDATE agency_invites SET state = 'ACCEPTED', decided_at = NOW(), accepted_uid = $2
          WHERE id = $1 AND state = 'PENDING' RETURNING *`,
        [invite.id, uid]
      );
      if (!decided.rowCount) {
        // Lost the race to another accept of the same invite; the membership above rolls back with it.
        throw new CallEngineError('SUB_AGENT_INVITE_NOT_PENDING', 'لم تعد هذه الدعوة قابلة للقبول', 409,
          { state: 'DECIDED' });
      }
      await c.query(
        `INSERT INTO audit_logs (actor_uid, action, target_id, details) VALUES ($1,'SUB_AGENT_INVITE_ACCEPTED',$2,$3)`,
        [uid, invite.id, JSON.stringify({ inviterUid: invite.inviterUid, agencyId: invite.agencyId, commissionPercent: invite.commissionPercent })]
      );
      return {
        invite: publicAgencyInvite(this._mapAgencyInviteRow(decided.rows[0])),
        membership: {
          id: uid,
          uid,
          name: user.displayName || '',
          country: user.country || '',
          agencyId: invite.agencyId,
          parentAgentUid: invite.inviterUid,
          commissionPercent: invite.commissionPercent,
          hostsCount: null,
          monthlyRevenueCoins: null,
          agentCommissionEarned: null,
          legacyMinted: false,
          status: 'نشط'
        }
      };
    });
  }

  /** Refuse an offer. Only the account it was addressed to may, and only while it stands. */
  async declineSubAgentInvite({ inviteId, uid }) {
    await this._expireStaleInviteBeforeTx(inviteId);
    return this._withTx(async (c) => {
      const found = await c.query(`SELECT * FROM agency_invites WHERE id = $1 FOR UPDATE`, [String(inviteId || '')]);
      if (found.rowCount === 0) {
        throw new CallEngineError('SUB_AGENT_INVITE_NOT_FOUND', 'الدعوة غير موجودة', 404);
      }
      const invite = this._mapAgencyInviteRow(found.rows[0]);
      await this._expireInviteIfStaleTx(c, invite);
      if (invite.state === 'EXPIRED') {
        throw new CallEngineError('SUB_AGENT_INVITE_EXPIRED', 'انتهت صلاحية هذه الدعوة', 410);
      }
      if (invite.state !== 'PENDING') {
        throw new CallEngineError('SUB_AGENT_INVITE_NOT_PENDING', 'لم تعد هذه الدعوة قابلة للرفض', 409,
          { state: invite.state });
      }
      const user = this._mapUser(await requireUserRowTx(c, uid));
      const ownPhone = user.phoneVerified ? normalizeInvitePhone(user.phoneNumber) : '';
      const ownEmail = user.emailVerified ? normalizeInviteEmail(user.email) : '';
      const addressed = (invite.inviteePhone && invite.inviteePhone === ownPhone)
        || (invite.inviteeEmail && invite.inviteeEmail === ownEmail);
      if (!addressed) {
        throw new CallEngineError('SUB_AGENT_INVITE_NOT_ADDRESSED', 'هذه الدعوة ليست لحسابك', 403);
      }
      const decided = await c.query(
        `UPDATE agency_invites SET state = 'DECLINED', decided_at = NOW()
          WHERE id = $1 AND state = 'PENDING' RETURNING *`,
        [invite.id]
      );
      if (!decided.rowCount) {
        throw new CallEngineError('SUB_AGENT_INVITE_NOT_PENDING', 'لم تعد هذه الدعوة قابلة للرفض', 409,
          { state: 'DECIDED' });
      }
      await c.query(
        `INSERT INTO audit_logs (actor_uid, action, target_id, details) VALUES ($1,'SUB_AGENT_INVITE_DECLINED',$2,$3)`,
        [uid, invite.id, JSON.stringify({ inviterUid: invite.inviterUid })]
      );
      return { invite: publicAgencyInvite(this._mapAgencyInviteRow(decided.rows[0])) };
    });
  }

  /** Withdraw an offer. The agency that made it, or a platform admin. */
  async cancelSubAgentInvite({ inviteId, actorUid, isAdmin = false }) {
    await this._expireStaleInviteBeforeTx(inviteId);
    return this._withTx(async (c) => {
      const found = await c.query(`SELECT * FROM agency_invites WHERE id = $1 FOR UPDATE`, [String(inviteId || '')]);
      if (found.rowCount === 0) {
        throw new CallEngineError('SUB_AGENT_INVITE_NOT_FOUND', 'الدعوة غير موجودة', 404);
      }
      const invite = this._mapAgencyInviteRow(found.rows[0]);
      if (!isAdmin && invite.inviterUid !== actorUid) {
        throw new CallEngineError('NOT_AGENCY_OWNER', 'سحب الدعوة متاح للوكيل الذي أرسلها أو الإدارة فقط', 403);
      }
      await this._expireInviteIfStaleTx(c, invite);
      if (invite.state !== 'PENDING') {
        throw new CallEngineError('SUB_AGENT_INVITE_NOT_PENDING', 'لم تعد هذه الدعوة قابلة للسحب', 409,
          { state: invite.state });
      }
      const decided = await c.query(
        `UPDATE agency_invites SET state = 'CANCELLED', decided_at = NOW()
          WHERE id = $1 AND state = 'PENDING' RETURNING *`,
        [invite.id]
      );
      if (!decided.rowCount) {
        throw new CallEngineError('SUB_AGENT_INVITE_NOT_PENDING', 'لم تعد هذه الدعوة قابلة للسحب', 409,
          { state: 'DECIDED' });
      }
      await c.query(
        `INSERT INTO audit_logs (actor_uid, action, target_id, details) VALUES ($1,'SUB_AGENT_INVITE_CANCELLED',$2,$3)`,
        [actorUid, invite.id, JSON.stringify({ inviterUid: invite.inviterUid })]
      );
      return { invite: publicAgencyInvite(this._mapAgencyInviteRow(decided.rows[0])) };
    });
  }

  /**
   * File a report. `countsTowardBan` is the caller's verdict (src/reportTrust.js) on whether this
   * filing may move the automatic ban threshold, and it defaults to false so a caller that has not
   * established a relationship files a report that bans nobody.
   */
  async createModerationReport({ reportType, targetUserId = null, streamId = null, reporterUid, reason, details = '', chatId = null, messageId = null, lowTrust = false, countsTowardBan = false, trustEvidence = null }) {
    const id = `rep_${crypto.randomUUID()}`;
    const priority = isChildSafetyReport({ reportType, reason }) ? 'URGENT' : 'NORMAL';
    // Dedupe and insert in one statement, and no cap: the spam cap lives in the report route, so the
    // emergency stream stop and the automated moderation block are never refused. The NOT EXISTS is
    // evaluated by the database in the same statement as the insert, so two filings of the same thing
    // cannot both pass the way a read-then-write can.
    const res = await this.pool.query(
      `INSERT INTO moderation_reports (id, report_type, target_user_id, stream_id, chat_id, message_id, reporter_uid, reason, details, priority, low_trust, counts_toward_ban, trust_evidence)
       SELECT $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13
       WHERE NOT EXISTS (
         SELECT 1 FROM moderation_reports
         WHERE status = 'PENDING_REVIEW'
           AND reporter_uid = $7
           AND COALESCE(target_user_id,'') = COALESCE($3,'')
           AND COALESCE(chat_id,'') = COALESCE($5,'')
           AND COALESCE(message_id,'') = COALESCE($6,'')
           AND COALESCE(stream_id,'') = COALESCE($4,'')
       )
       RETURNING *`,
      [id, reportType || 'USER_PROFILE', targetUserId, streamId, chatId, messageId, reporterUid, reason, details, priority, Boolean(lowTrust), Boolean(countsTowardBan), trustEvidence ? String(trustEvidence) : null]
    );
    const inserted = Array.isArray(res.rows) ? res.rows[0] : null;
    if (inserted) {
      const report = this._mapModerationReport(inserted);
      // Same rule as the memory store: the filing that reaches the threshold bans the account and
      // marks the devices it has been seen on, and the audit row says which and why. A filing that
      // does not count cannot reach the threshold, so it does not run the check at all.
      if (report.targetUserId && report.countsTowardBan) {
        const thresholdBan = await this.applyReportThresholdBan({ targetUid: report.targetUserId, reportId: report.id });
        if (thresholdBan.applied || thresholdBan.refused || thresholdBan.alreadyBanned) report.thresholdBan = thresholdBan;
      }
      return report;
    }
    // The open report won the race: hand it back so a double tap is still one queue entry.
    const existing = await this.pool.query(
      `SELECT * FROM moderation_reports
       WHERE status = 'PENDING_REVIEW' AND reporter_uid = $1
         AND COALESCE(target_user_id,'') = COALESCE($2,'')
         AND COALESCE(chat_id,'') = COALESCE($3,'')
         AND COALESCE(message_id,'') = COALESCE($4,'')
         AND COALESCE(stream_id,'') = COALESCE($5,'')
       ORDER BY created_at DESC LIMIT 1`,
      [reporterUid, targetUserId, chatId, messageId, streamId]
    );
    const open = Array.isArray(existing.rows) ? existing.rows[0] : null;
    if (open) return { ...this._mapModerationReport(open), duplicate: true };
    throw new CallEngineError('REPORT_WRITE_FAILED', 'تعذر حفظ البلاغ', 500);
  }

  /**
   * Distinct people who reported this account inside the window, not counting dismissed reports and
   * not counting a filing that was never allowed to count. The Postgres twin of the memory count;
   * the threshold that acts on it is `applyReportThresholdBan`.
   */
  async countDistinctReportersAgainst({ targetUid, sinceMs = 0 } = {}) {
    const res = await this.pool.query(
      `SELECT count(DISTINCT reporter_uid)::int AS n FROM moderation_reports
        WHERE target_user_id = $1 AND status <> 'DISMISSED' AND counts_toward_ban = TRUE
          AND created_at >= to_timestamp($2::double precision / 1000)`,
      [String(targetUid || ''), Number(sinceMs) || 0]
    );
    return Number((res.rows || [])[0]?.n) || 0;
  }

  /**
   * How long ago this account was created, from its row. No row is 0, which reads as a brand-new
   * account: the report is still filed, it just does not count toward a ban.
   */
  async getReporterAccountAgeMs({ uid, nowMs = null } = {}) {
    const res = await this.pool.query(`SELECT created_at FROM users WHERE uid = $1`, [String(uid || '').trim()]);
    const created = (res.rows || [])[0]?.created_at;
    if (!created) return 0;
    const at = nowMs === null ? this.now() : Number(nowMs);
    return Math.max(0, at - new Date(created).getTime());
  }

  /** One row per device, upserted on last_seen_ms, hash only - the same hashing the age path uses. */
  async recordDeviceForUser({ uid, deviceId = null, atMs = null } = {}) {
    const deviceHash = hashDeviceId(deviceId);
    if (!deviceHash || !uid) return { recorded: false };
    const nowMs = atMs === null ? this.now() : Number(atMs);
    await this.pool.query(
      `INSERT INTO user_devices (device_hash, uid, last_seen_ms) VALUES ($1,$2,$3)
       ON CONFLICT (device_hash, uid) DO UPDATE SET last_seen_ms = EXCLUDED.last_seen_ms`,
      [deviceHash, String(uid), nowMs]
    );
    return { recorded: true, deviceHash };
  }

  /** The ban is a mark on one account's use of one device, so it asks about the pair. */
  async isDeviceBanned({ uid, deviceId = null } = {}) {
    const deviceHash = hashDeviceId(deviceId);
    if (!deviceHash || !uid) return false;
    const res = await this.pool.query(
      `SELECT 1 FROM moderation_device_bans WHERE device_hash = $1 AND uid = $2 AND lifted_at IS NULL LIMIT 1`,
      [deviceHash, String(uid)]
    );
    return Boolean((res.rows || []).length);
  }

  /**
   * The threshold, applied: the account is banned and every device it has been seen on is marked for
   * that account. Nothing expires; only a granted appeal lifts it.
   */
  async applyReportThresholdBan({ targetUid, reportId = null, atMs = null } = {}) {
    const nowMs = atMs === null ? this.now() : Number(atMs);
    const distinctReporters = await this.countDistinctReportersAgainst({ targetUid, sinceMs: nowMs - REPORT_THRESHOLD_BAN.windowMs });
    if (distinctReporters < REPORT_THRESHOLD_BAN.distinctReporters) return { applied: false, distinctReporters };
    const target = String(targetUid || '');
    const before = await this.pool.query(`SELECT status FROM users WHERE uid = $1`, [target]);
    const currentStatus = String((before.rows || [])[0]?.status || '').toUpperCase();
    if (currentStatus === 'BANNED') return { applied: false, distinctReporters, alreadyBanned: true };
    try {
      await this.setUserStatus({ reviewerUid: 'system_report_threshold', targetUid: target, status: 'BANNED', reason: 'AUTO_REPORT_THRESHOLD' });
    } catch (err) {
      await this.pool.query(
        `INSERT INTO audit_logs (actor_uid, action, target_id, details) VALUES ($1,'REPORT_THRESHOLD_BAN_REFUSED',$2,$3)`,
        ['system_report_threshold', target, JSON.stringify({ distinctReporters, windowMs: REPORT_THRESHOLD_BAN.windowMs, reportId, error: err?.code || String(err?.message || err) })]
      );
      return { applied: false, distinctReporters, refused: err?.code || 'REFUSED' };
    }
    const marked = await this.pool.query(
      `INSERT INTO moderation_device_bans (device_hash, uid, reason, report_id, banned_at)
       SELECT device_hash, uid, 'AUTO_REPORT_THRESHOLD', $2, NOW() FROM user_devices WHERE uid = $1
       ON CONFLICT (device_hash, uid) DO UPDATE
         SET reason = EXCLUDED.reason, report_id = EXCLUDED.report_id, banned_at = NOW(), lifted_at = NULL, lifted_by = NULL
       RETURNING device_hash`,
      [target, reportId]
    );
    const devicesBanned = (marked.rows || []).length;
    await this.pool.query(
      `INSERT INTO audit_logs (actor_uid, action, target_id, details) VALUES ($1,'REPORT_THRESHOLD_BAN',$2,$3)`,
      ['system_report_threshold', target, JSON.stringify({ distinctReporters, windowMs: REPORT_THRESHOLD_BAN.windowMs, reportId, devicesBanned })]
    );
    return { applied: true, distinctReporters, devicesBanned };
  }

  /** An appeal is the only way back: nothing lifts the ban on its own. */
  async fileBanAppeal({ uid, statement = '' } = {}) {
    const nowMs = this.now();
    const target = String(uid || '');
    const open = await this.pool.query(`SELECT * FROM moderation_appeals WHERE uid = $1 AND status = 'PENDING' LIMIT 1`, [target]);
    const existing = (open.rows || [])[0];
    if (existing) return { ...this._mapBanAppeal(existing), duplicate: true };
    const id = `apl_${crypto.randomUUID()}`;
    const res = await this.pool.query(
      `INSERT INTO moderation_appeals (id, uid, kind, statement, status, created_at) VALUES ($1,$2,'REPORT_THRESHOLD_BAN',$3,'PENDING',NOW()) RETURNING *`,
      [id, target, String(statement || '').slice(0, 4000)]
    );
    await this.pool.query(
      `INSERT INTO audit_logs (actor_uid, action, target_id, details) VALUES ($1,'MODERATION_APPEAL_FILED',$2,$3)`,
      [target, target, JSON.stringify({ appealId: id, kind: 'REPORT_THRESHOLD_BAN' })]
    );
    return this._mapBanAppeal((res.rows || [])[0]);
  }

  async listBanAppeals({ status = 'PENDING' } = {}) {
    const res = status === 'ALL'
      ? await this.pool.query(`SELECT * FROM moderation_appeals ORDER BY created_at ASC LIMIT 200`)
      : await this.pool.query(`SELECT * FROM moderation_appeals WHERE status = $1 ORDER BY created_at ASC LIMIT 200`, [status]);
    return (res.rows || []).map((r) => this._mapBanAppeal(r));
  }

  async decideBanAppeal({ appealId, reviewerUid, grant, note = '' } = {}) {
    const current = await this.pool.query(`SELECT * FROM moderation_appeals WHERE id = $1`, [appealId]);
    const appeal = (current.rows || [])[0];
    if (!appeal) throw new CallEngineError('APPEAL_NOT_FOUND', 'الطلب غير موجود', 404);
    if (String(appeal.status) !== 'PENDING') throw new CallEngineError('APPEAL_ALREADY_DECIDED', 'تم البت في الطلب', 409);
    const decided = await this.pool.query(
      `UPDATE moderation_appeals SET status = $1, decided_at = NOW(), decided_by = $2, decision_note = $3
        WHERE id = $4 AND status = 'PENDING' RETURNING *`,
      [grant ? 'GRANTED' : 'REFUSED', String(reviewerUid || ''), String(note || ''), appealId]
    );
    let devicesLifted = 0;
    if (grant) {
      await this.pool.query(
        `UPDATE users SET status = 'ACTIVE', status_reason = NULL, status_updated_at = $2, status_updated_by = $3, updated_at = NOW()
          WHERE uid = $1 AND status = 'BANNED'`,
        [appeal.uid, this.now(), String(reviewerUid || '')]
      );
      // Exactly what the threshold ban set: the marks it created for this account. An underage lock,
      // a suspension for another reason, or another account's mark on the same phone stay as they are.
      const lifted = await this.pool.query(
        `UPDATE moderation_device_bans SET lifted_at = NOW(), lifted_by = $2
          WHERE uid = $1 AND lifted_at IS NULL AND reason = 'AUTO_REPORT_THRESHOLD' RETURNING device_hash`,
        [appeal.uid, String(reviewerUid || '')]
      );
      devicesLifted = (lifted.rows || []).length;
    }
    await this.pool.query(
      `INSERT INTO audit_logs (actor_uid, action, target_id, details) VALUES ($1,$2,$3,$4)`,
      [String(reviewerUid || ''), grant ? 'MODERATION_APPEAL_GRANTED' : 'MODERATION_APPEAL_REFUSED', appeal.uid,
        JSON.stringify({ appealId, devicesLifted, note: String(note || '') })]
    );
    return { ...this._mapBanAppeal((decided.rows || [])[0] || appeal), devicesLifted };
  }

  _mapBanAppeal(row) {
    if (!row) return null;
    return {
      id: row.id,
      uid: row.uid,
      kind: row.kind,
      statement: row.statement,
      status: row.status,
      createdAtMs: row.created_at ? new Date(row.created_at).getTime() : null,
      decidedAtMs: row.decided_at ? new Date(row.decided_at).getTime() : null,
      decidedBy: row.decided_by || null,
      decisionNote: row.decision_note || null
    };
  }

  async countReporterReportsToday({ reporterUid, nowMs = null } = {}) {
    const dayStartMs = startOfUtcDay(nowMs === null ? this.now() : nowMs);
    const res = await this.pool.query(
      `SELECT priority, count(*)::int AS n FROM moderation_reports WHERE reporter_uid = $1 AND created_at >= $2 GROUP BY priority`,
      [reporterUid, new Date(dayStartMs)]
    );
    let normal = 0;
    let urgent = 0;
    for (const row of res.rows || []) {
      const n = Number(row.n) || 0;
      if (String(row.priority || 'NORMAL') === 'URGENT') urgent += n;
      else normal += n;
    }
    return { normal, urgent, dayStartMs };
  }

  async countUrgentTargetsSince({ reporterUid, sinceMs } = {}) {
    const res = await this.pool.query(
      `SELECT count(DISTINCT target_user_id)::int AS n FROM moderation_reports WHERE reporter_uid = $1 AND priority = 'URGENT' AND created_at >= $2`,
      [reporterUid, new Date(Number(sinceMs) || 0)]
    );
    const row = Array.isArray(res.rows) ? res.rows[0] : null;
    return Number(row?.n) || 0;
  }

  /**
   * Postgres twin of `flagMediaQuota`: one open MEDIA_QUOTA report per account, filed by the
   * sweep, so a reviewer sees the account in the queue they already read.
   */
  async flagMediaQuota({ uid, objects = 0, bytes = 0, limitObjects = null, limitBytes = null, deletedObjects = 0, deletedBytes = 0, atMs = null }) {
    const targetUid = String(uid || '').trim();
    if (!targetUid) throw new CallEngineError('MISSING_UID', 'معرف الحساب مطلوب', 400);
    const openReportSql = `SELECT * FROM moderation_reports WHERE report_type = 'MEDIA_QUOTA' AND target_user_id = $1 AND status = 'PENDING_REVIEW' LIMIT 1`;
    const existing = await this.pool.query(openReportSql, [targetUid]);
    const open = Array.isArray(existing.rows) ? existing.rows[0] : null;
    if (open) return { flagged: false, report: open };
    const id = `rep_${crypto.randomUUID()}`;
    const details = JSON.stringify({ objects, bytes, limitObjects, limitBytes, deletedObjects, deletedBytes });
    // The read above is a fast path, not the guard: two sweeps that read at the same instant both see
    // nothing. `moderation_reports_open_media_quota_idx` is what decides, so the second insert writes
    // no row and its caller is handed the report the first one filed instead of filing a duplicate a
    // reviewer has to dismiss.
    const res = await this.pool.query(
      `INSERT INTO moderation_reports (id, report_type, target_user_id, reporter_uid, reason, details, priority)
       VALUES ($1,'MEDIA_QUOTA',$2,'system','MEDIA_QUOTA',$3,'NORMAL')
       ON CONFLICT (target_user_id) WHERE report_type = 'MEDIA_QUOTA' AND status = 'PENDING_REVIEW' DO NOTHING
       RETURNING *`,
      [id, targetUid, details]
    );
    const row = Array.isArray(res.rows) ? res.rows[0] : null;
    if (row) return { flagged: true, report: row };
    const after = await this.pool.query(openReportSql, [targetUid]);
    const raced = Array.isArray(after.rows) ? after.rows[0] : null;
    if (raced) return { flagged: false, report: raced };
    // A conflict with no visible open row means the other writer resolved it between these two
    // statements. Nothing was filed by this call, and the caller is told so.
    return { flagged: false, report: { id, reportType: 'MEDIA_QUOTA', targetUserId: targetUid, details } };
  }

  async listModerationReports(status = 'PENDING_REVIEW', { limit = ADMIN_PAGE_DEFAULT, cursor = null } = {}) {
    const target = String(status || '').toUpperCase();
    const params = [];
    const where = [];
    if (target && target !== 'ALL') {
      params.push(target || 'PENDING_REVIEW');
      where.push(`status = $${params.length}`);
    }
    if (cursor) {
      // The cursor carries the band as well as the timestamp, because the order is low-trust first
      // and then newest: a keyset on (created_at, id) alone would skip or repeat rows at the band
      // boundary.
      // A cursor minted before this change carries no band; it keeps the plain timestamp keyset
      // instead of being read as band 0, which would match every row on every page.
      const cursorTier = cursor.tier === null || cursor.tier === undefined ? null : Number(cursor.tier);
      if (cursorTier !== null) {
        params.push(cursorTier);
      }
      const tierIdx = params.length;
      params.push(new Date(cursor.ts).toISOString());
      const tsIdx = params.length;
      params.push(String(cursor.id));
      const idIdx = params.length;
      where.push(
        cursorTier === null
          ? `(created_at, id) < ($${tsIdx}::timestamptz, $${idIdx})`
          : `((CASE WHEN low_trust THEN 0 ELSE 1 END) > $${tierIdx} OR ((CASE WHEN low_trust THEN 0 ELSE 1 END) = $${tierIdx} AND (created_at, id) < ($${tsIdx}::timestamptz, $${idIdx})))`
      );
    }
    params.push(Math.max(1, Math.min(200, Number(limit) || ADMIN_PAGE_DEFAULT)));
    const res = await this.pool.query(
      `SELECT * FROM moderation_reports ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY low_trust DESC, created_at DESC, id DESC LIMIT $${params.length}`,
      params
    );
    return res.rows.map((r) => this._mapModerationReport(r));
  }

  async resolveModerationReport({ reviewerUid, reportId, status, actionTaken }) {
    return this._withTx(async (c) => {
      const existing = await c.query(`SELECT * FROM moderation_reports WHERE id = $1 FOR UPDATE`, [reportId]);
      if (existing.rowCount === 0) throw new CallEngineError('REPORT_NOT_FOUND', 'البلاغ غير موجود', 404);
      const before = this._mapModerationReport(existing.rows[0]);
      const resolution = normalizeModerationResolution({ status, actionTaken });
      assertCanResolveReport({ reviewerUid, targetUid: before.targetUserId, reporterUid: before.reporterUid });
      // Same guard as the memory store: a storage scope is not an account to suspend or ban.
      assertActionAppliesToReport(before, resolution.actionTaken);
      // The status change runs first: a refusal rolls the whole transaction back, so a decision that
      // could not be carried out is never recorded as one.
      if (before.targetUserId && BAN_OR_SUSPEND_ACTIONS.has(resolution.actionTaken)) {
        await this._applyUserStatusTx(c, {
          reviewerUid,
          targetUid: before.targetUserId,
          status: statusForModerationAction(resolution.actionTaken),
          reason: `بلاغ رقابي: ${before.reason}`
        });
      }
      const res = await c.query(
        `UPDATE moderation_reports SET status=$1, action_taken=$2, reviewer_uid=$3, reviewed_at=NOW() WHERE id=$4 RETURNING *`,
        [resolution.status, resolution.actionTaken, reviewerUid, reportId]
      );
      const mapped = this._mapModerationReport(res.rows[0]);
      await c.query(
        `INSERT INTO audit_logs (actor_uid, action, target_id, details) VALUES ($1,'RESOLVE_MODERATION_REPORT',$2,$3)`,
        [reviewerUid, reportId, JSON.stringify({ status: resolution.status, actionTaken: resolution.actionTaken, targetUserId: mapped.targetUserId })]
      );
      return mapped;
    });
  }

  async listSafetyCases({ limit = ADMIN_PAGE_DEFAULT, cursor = null } = {}) {
    const params = ['URGENT'];
    const where = ['priority = $1'];
    if (cursor) {
      params.push(new Date(cursor.ts).toISOString());
      const tsIdx = params.length;
      params.push(String(cursor.id));
      where.push(`(created_at, id) < ($${tsIdx}::timestamptz, $${params.length})`);
    }
    params.push(Math.max(1, Math.min(200, Number(limit) || ADMIN_PAGE_DEFAULT)));
    const res = await this.pool.query(
      `SELECT * FROM moderation_reports WHERE ${where.join(' AND ')} ORDER BY created_at DESC, id DESC LIMIT $${params.length}`,
      params
    );
    return res.rows.map((r) => this._mapModerationReport(r));
  }

  async recordSafetyCaseStep({ reviewerUid, reportId, step, reference = null }) {
    if (!SAFETY_CASE_STEPS.includes(step)) throw new CallEngineError('INVALID_STEP', 'Unknown safety case step', 400);
    const ref = cleanSafetyReference(reference);
    if (step === 'EXTERNAL_REPORT_FILED' && !ref) throw new CallEngineError('REFERENCE_REQUIRED', 'The report reference is required', 400);
    return this._withTx(async (c) => {
      const sets = {
        CONTENT_HIDDEN: 'content_hidden_at = NOW()',
        EVIDENCE_NOTED: 'evidence_noted_at = NOW()',
        EXTERNAL_REPORT_FILED: 'external_report_ref = $3, external_reported_at = NOW()'
      };
      const params = [reportId, 'URGENT'];
      if (step === 'EXTERNAL_REPORT_FILED') params.push(ref);
      const res = await c.query(`UPDATE moderation_reports SET ${sets[step]} WHERE id = $1 AND priority = $2 RETURNING *`, params);
      if (res.rowCount === 0) throw new CallEngineError('SAFETY_CASE_NOT_FOUND', 'Safety case not found', 404);
      await c.query(
        `INSERT INTO audit_logs (actor_uid, action, target_id, details) VALUES ($1,'SAFETY_CASE_STEP',$2,$3)`,
        [reviewerUid, reportId, JSON.stringify({ step })]
      );
      return this._mapModerationReport(res.rows[0]);
    });
  }

  _mapModerationSample(r) {
    return {
      id: r.id,
      streamId: r.stream_id || null,
      userUid: r.user_uid,
      sampleType: r.sample_type,
      provider: r.provider,
      status: r.status,
      riskScore: Number(r.risk_score || 0),
      labels: typeof r.labels_json === 'string' ? JSON.parse(r.labels_json) : (r.labels_json || []),
      estimatedCostUsd: Number(r.estimated_cost_usd || 0),
      actionTaken: r.action_taken || 'NONE',
      reviewerUid: r.reviewer_uid || null,
      details: r.details || '',
      createdAtMs: r.created_at ? new Date(r.created_at).getTime() : this.now(),
      reviewedAtMs: r.reviewed_at ? new Date(r.reviewed_at).getTime() : null,
      refundAdjustments: Array.isArray(r.refund_adjustments) ? r.refund_adjustments : []
    };
  }

  async getModerationDailyUsage(dayKey) {
    const res = await this.pool.query(
      `SELECT * FROM moderation_daily_usage WHERE day_key = $1`,
      [dayKey]
    );
    if (res.rowCount === 0) {
      return { dayKey, sampleCount: 0, estimatedCostUsd: 0 };
    }
    const r = res.rows[0];
    return {
      dayKey: r.day_key,
      sampleCount: Number(r.sample_count || 0),
      estimatedCostUsd: Number(r.estimated_cost_usd || 0)
    };
  }

  async getModerationDailyUsageForUser(dayKey, userUid) {
    const res = await this.pool.query(
      `SELECT * FROM moderation_daily_usage_by_user WHERE day_key = $1 AND user_uid = $2`,
      [dayKey, userUid]
    );
    if (res.rowCount === 0) {
      return { dayKey, userUid, sampleCount: 0, estimatedCostUsd: 0 };
    }
    const r = res.rows[0];
    return {
      dayKey: r.day_key,
      userUid: r.user_uid,
      sampleCount: Number(r.sample_count || 0),
      estimatedCostUsd: Number(r.estimated_cost_usd || 0)
    };
  }

  async createModerationSample({
    id,
    streamId = null,
    userUid,
    sampleType = 'STREAM_FRAME',
    provider = 'heuristic_local',
    status = 'CLEAN',
    riskScore = 0,
    labels = [],
    estimatedCostUsd = 0,
    actionTaken = 'NONE',
    details = '',
    dayKey = null,
    incrementUsage = true
  }) {
    return this._withTx(async (c) => {
      const sampleId = id || `mod_${crypto.randomUUID()}`;
      const res = await c.query(
        `INSERT INTO moderation_samples
          (id, stream_id, user_uid, sample_type, provider, status, risk_score, labels_json, estimated_cost_usd, action_taken, details)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
         RETURNING *`,
        [
          sampleId,
          streamId,
          userUid,
          sampleType,
          provider,
          status,
          Number(riskScore || 0),
          JSON.stringify(Array.isArray(labels) ? labels : []),
          Number(estimatedCostUsd || 0),
          actionTaken,
          String(details || '')
        ]
      );
      if (incrementUsage && dayKey) {
        await c.query(
          `INSERT INTO moderation_daily_usage (day_key, sample_count, estimated_cost_usd)
           VALUES ($1, 1, $2)
           ON CONFLICT (day_key) DO UPDATE SET
             sample_count = moderation_daily_usage.sample_count + 1,
             estimated_cost_usd = moderation_daily_usage.estimated_cost_usd + EXCLUDED.estimated_cost_usd,
             updated_at = NOW()`,
          [dayKey, Number(estimatedCostUsd || 0)]
        );
        await c.query(
          `INSERT INTO moderation_daily_usage_by_user (day_key, user_uid, sample_count, estimated_cost_usd)
           VALUES ($1, $2, 1, $3)
           ON CONFLICT (day_key, user_uid) DO UPDATE SET
             sample_count = moderation_daily_usage_by_user.sample_count + 1,
             estimated_cost_usd = moderation_daily_usage_by_user.estimated_cost_usd + EXCLUDED.estimated_cost_usd,
             updated_at = NOW()`,
          [dayKey, userUid, Number(estimatedCostUsd || 0)]
        );
      }
      return this._mapModerationSample(res.rows[0]);
    });
  }

  async listModerationSamples(status = 'QUEUE', { limit = ADMIN_PAGE_DEFAULT, cursor = null } = {}) {
    const target = String(status || 'QUEUE').toUpperCase();
    const params = [];
    const where = [];
    if (target === 'QUEUE') {
      where.push("status IN ('PENDING_MANUAL_REVIEW', 'FLAGGED', 'BLOCKED')");
    } else if (target !== 'ALL') {
      params.push(target);
      where.push(`status = $${params.length}`);
    }
    if (cursor) {
      params.push(new Date(cursor.ts).toISOString());
      const tsIdx = params.length;
      params.push(String(cursor.id));
      where.push(`(created_at, id) < ($${tsIdx}::timestamptz, $${params.length})`);
    }
    params.push(Math.max(1, Math.min(200, Number(limit) || ADMIN_PAGE_DEFAULT)));
    const res = await this.pool.query(
      `SELECT * FROM moderation_samples ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY created_at DESC, id DESC LIMIT $${params.length}`,
      params
    );
    return res.rows.map((r) => this._mapModerationSample(r));
  }

  async reviewModerationSample({ reviewerUid, sampleId, decision, note = null }) {
    return this._withTx(async (c) => {
      const norm = String(decision || '').trim().toUpperCase();
      if (norm !== 'APPROVED' && norm !== 'CONFIRMED') {
        throw new CallEngineError('INVALID_DECISION', 'القرار يجب أن يكون APPROVED أو CONFIRMED', 400);
      }
      const nextStatus = norm === 'APPROVED' ? 'REVIEWED_APPROVED' : 'REVIEWED_CONFIRMED';
      const noteSuffix = note ? ` | ${note}` : '';
      const res = await c.query(
        `UPDATE moderation_samples
         SET status = $1,
             reviewer_uid = $2,
             details = TRIM(BOTH FROM (details || $3)),
             reviewed_at = NOW()
         WHERE id = $4
         RETURNING *`,
        [nextStatus, reviewerUid, noteSuffix, sampleId]
      );
      if (res.rowCount === 0) {
        throw new CallEngineError('MODERATION_SAMPLE_NOT_FOUND', 'عينة الفحص غير موجودة', 404);
      }
      const mapped = this._mapModerationSample(res.rows[0]);
      await c.query(
        `INSERT INTO audit_logs (actor_uid, action, target_id, details) VALUES ($1,'REVIEW_MODERATION_SAMPLE',$2,$3)`,
        [reviewerUid, sampleId, JSON.stringify({ decision: norm, streamId: mapped.streamId, userUid: mapped.userUid, note })]
      );
      return mapped;
    });
  }

  async blockUser({ blockerUid, blockedUid }) {
    await this.pool.query(`INSERT INTO user_blocks (blocker_uid, blocked_uid) VALUES ($1,$2) ON CONFLICT DO NOTHING`, [blockerUid, blockedUid]);
    return { blockedUsers: await this.getBlockedUsers(blockerUid) };
  }

  /** The same read on the Postgres side: one row in user_blocks, either direction. */
  async hasBlockBetween({ a, b }) {
    const first = String(a || '');
    const second = String(b || '');
    if (!first || !second || first === second) return false;
    const res = await this.pool.query(
      `SELECT 1 FROM user_blocks WHERE (blocker_uid = $1 AND blocked_uid = $2) OR (blocker_uid = $2 AND blocked_uid = $1) LIMIT 1`,
      [first, second]
    );
    return res.rowCount > 0;
  }

  async unblockUser({ blockerUid, blockedUid }) {
    await this.pool.query(`DELETE FROM user_blocks WHERE blocker_uid=$1 AND blocked_uid=$2`, [blockerUid, blockedUid]);
    return { blockedUsers: await this.getBlockedUsers(blockerUid) };
  }

  async getBlockedUsers(uid) {
    const res = await this.pool.query(`SELECT blocked_uid FROM user_blocks WHERE blocker_uid=$1`, [uid]);
    return res.rows.map((r) => r.blocked_uid);
  }

  /** The same summary on the Postgres side: wallet, open payouts and pending media refunds. */
  async getAccountDeletionMoneySummary({ uid }) {
    return this._withTx(async (c) => {
      const wRes = await c.query(`SELECT * FROM wallet_accounts WHERE uid = $1`, [uid]);
      const pRes = await c.query(
        `SELECT count(*)::int AS n, COALESCE(SUM(amount_coins), 0)::bigint AS coins
           FROM payout_requests WHERE uid = $1 AND status IN ('PENDING_REVIEW','APPROVED')`,
        [uid]
      );
      const rRes = await c.query(
        `SELECT count(*)::int AS n FROM media_refund_requests WHERE buyer_uid = $1 AND status = 'PENDING'`,
        [uid]
      );
      const wallet = wRes.rowCount ? this._mapWallet(wRes.rows[0]) : {};
      const payout = pRes.rows[0] || {};
      const refunds = rRes.rows[0] || {};
      return {
        pointsBalance: Number(wallet.pointsBalance || 0),
        heldCoins: Number(wallet.heldCoins || 0),
        freeCoinsRemaining: Number(wallet.freeCoinsRemaining || 0),
        hostEarningsCoins: Number(wallet.hostEarningsCoins || 0),
        subAgentsEarningsCoins: Number(wallet.subAgentsEarningsCoins || 0),
        withdrawableEarningsCoins:
          Number(wallet.hostEarningsWithdrawableCoins || 0) + Number(wallet.subAgentsEarningsWithdrawableCoins || 0),
        reservedPayoutCoins: Number(wallet.reservedPayoutCoins || 0),
        debtCoins: Number(wallet.debtCoins || 0),
        openPayoutRequests: Number(payout.n || 0),
        pendingRefundRequests: Number(refunds.n || 0)
      };
    });
  }

  async deleteUserAccount({ uid }) {
    return this._withTx(async (c) => {
      // Read before the row is anonymised: after this the account no longer knows which contact it
      // held, and the invites addressed to it are the ones that have to be erased.
      const contactRes = await c.query(
        `SELECT phone_number, phone_verified, email, email_verified FROM users WHERE uid = $1`,
        [uid]
      );
      const contact = contactRes.rowCount ? contactRes.rows[0] : null;
      const ownPhone = contact?.phone_verified ? normalizeInvitePhone(contact.phone_number) : '';
      const ownEmail = contact?.email_verified ? normalizeInviteEmail(contact.email) : '';
      // A standing offer cannot outlive its sender or its addressee, so the deletion withdraws it and
      // then erases its contact - the row's own rule allows a contact to be absent only once decided.
      await c.query(
        `UPDATE agency_invites SET state = 'CANCELLED', decided_at = NOW()
          WHERE state = 'PENDING'
            AND (inviter_uid = $1 OR ($2 <> '' AND lower(invitee_phone) = $2)
                 OR ($3 <> '' AND lower(invitee_email) = $3))`,
        [uid, ownPhone, ownEmail]
      );
      await c.query(
        `UPDATE agency_invites
            SET invitee_contact_hash = encode(sha256(convert_to(
                  CASE WHEN invitee_phone <> '' THEN 'phone:' || invitee_phone
                       ELSE 'email:' || lower(invitee_email) END, 'UTF8')), 'hex'),
                invitee_phone = '',
                invitee_email = '',
                contact_cleared_at = NOW()
          WHERE contact_cleared_at IS NULL
            AND (inviter_uid = $1 OR ($2 <> '' AND lower(invitee_phone) = $2)
                 OR ($3 <> '' AND lower(invitee_email) = $3))`,
        [uid, ownPhone, ownEmail]
      );
      await c.query(
        // phone_number is the identifier a person is known by: a deleted account keeps none of it,
        // along with the rest of the profile text. Money rows (wallet, ledger, payouts) stay for the
        // financial record, and they are keyed by uid, not by anything that identifies the person.
        `UPDATE users SET deleted_at=$1, display_name='حساب محذوف', email='', phone_number='', dob=NULL,
                bio='', photo_url=NULL, gender='', country='', country_code='', updated_at=NOW() WHERE uid=$2`,
        [this.now(), uid]
      );
      await c.query(`DELETE FROM age_verifications WHERE uid=$1`, [uid]);
      await c.query(`DELETE FROM user_blocks WHERE blocker_uid=$1 OR blocked_uid=$1`, [uid]);
      await c.query(
        `INSERT INTO audit_logs (actor_uid, action, target_id, details) VALUES ($1,'ACCOUNT_DELETED',$1,'{}')`,
        [uid]
      );
      return { deleted: true, uid };
    });
  }

  /** Records what the account-deletion content cleanup did, after the account row is gone. */
  async recordAccountDeletionCleanup({ uid, details = {} }) {
    await this.pool.query(
      `INSERT INTO audit_logs (actor_uid, action, target_id, details) VALUES ('system','ACCOUNT_CONTENT_CLEANUP',$1,$2)`,
      [uid, JSON.stringify(details)]
    );
    return { ok: true };
  }

  async recordModerationTakedownAudit({ actorUid = '', targetId = '', details = {}, dedupeKey = null } = {}) {
    const actor = String(actorUid || '').trim();
    if (!actor) {
      throw new CallEngineError('AUDIT_ACTOR_REQUIRED', 'سجل إزالة المحتوى يحتاج فاعلاً', 500);
    }
    const key = dedupeKey ? String(dedupeKey) : null;
    // Read-then-insert rather than a unique index: two simultaneous takedowns of the same message
    // could still write two rows, and that is a duplicate line in an audit trail, not a second
    // removal. The index would need a migration of its own for a case this narrow.
    if (key) {
      const seen = await this.pool.query(
        `SELECT 1 FROM audit_logs WHERE action = 'MODERATION_CONTENT_TAKEN_DOWN' AND details->>'dedupeKey' = $1 LIMIT 1`,
        [key]
      );
      if (seen.rowCount > 0) return { ok: true, duplicate: true };
    }
    await this.pool.query(
      `INSERT INTO audit_logs (actor_uid, action, target_id, details) VALUES ($1,'MODERATION_CONTENT_TAKEN_DOWN',$2,$3)`,
      [actor, String(targetId || ''), JSON.stringify({ ...(details || {}), dedupeKey: key })]
    );
    return { ok: true, duplicate: false };
  }

  async getAuditLogs({ actorUid = null, action = null, targetId = null, limit = 100 } = {}) {
    const safeLimit = Math.max(1, Math.min(500, Number(limit) || 100));
    const clauses = [];
    const params = [];
    if (actorUid) {
      params.push(actorUid);
      clauses.push(`actor_uid = $${params.length}`);
    }
    if (action) {
      params.push(action);
      clauses.push(`action = $${params.length}`);
    }
    if (targetId) {
      params.push(targetId);
      clauses.push(`target_id = $${params.length}`);
    }
    params.push(safeLimit);
    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const res = await this.pool.query(
      `SELECT * FROM audit_logs ${whereSql} ORDER BY id DESC LIMIT $${params.length}`,
      params
    );
    return res.rows.map((r) => ({
      id: Number(r.id),
      actorUid: r.actor_uid,
      action: r.action,
      targetId: r.target_id || null,
      details: typeof r.details === 'string' ? JSON.parse(r.details) : (r.details || {}),
      createdAtMs: r.created_at ? new Date(r.created_at).getTime() : this.now()
    }));
  }

  async refundTakenDownPaidMedia({ messageId, sellerUid = null, actorUid = 'system' }) {
    return this._withTx(async (c) => {
      const buyers = await this._takedownRefundBuyersTx(c, { messageId, sellerUid });
      const refunds = [];
      const skipped = [];
      for (const [buyerUid, { paid, sellerUid: seller }] of buyers) {
        const out = await this._refundOneBuyerTx(c, { buyerUid, paid, seller, messageId, actorUid, cause: 'TAKEDOWN' });
        if (out.ok) refunds.push(out.refund);
        else skipped.push({ buyerUid, coins: paid, reason: out.reason });
      }
      // What the sweep could not pay is money the platform still owes a buyer, so it is named as
      // owed rather than left as a skipped row somebody has to notice. Same rule as the memory half:
      // a buyer already paid back is not owed anything, so the figure cannot overstate.
      const owed = skipped.filter((row) => row.reason !== 'ALREADY_REFUNDED');
      const owedCoins = owed.reduce((total, row) => total + (Number(row.coins) || 0), 0);
      // Same rule as the memory half: a buyer who deleted their account is not owed anything, and
      // what the seller paid back is reported as recovered rather than as a refund paid out.
      const recovered = refunds.filter((r) => r.buyerDeleted === true);
      const recoveredCoins = recovered.reduce((total, row) => total + (Number(row.recoveredCoins) || 0), 0);
      return { messageId, refunds, recovered, recoveredCoins, skipped, owed, owedCoins };
    });
  }

  /** Postgres half of `queueTakedownRefundRequests`: one PENDING row per buyer, never two. */
  async queueTakedownRefundRequests({ messageId, sellerUid = null, note = 'TAKEDOWN_REFUND_SKIPPED' } = {}) {
    return this._withTx(async (c) => {
      const buyers = await this._takedownRefundBuyersTx(c, { messageId, sellerUid });
      const created = [];
      const existing = [];
      for (const [buyerUid, { paid, sellerUid: seller }] of buyers) {
        if (!(paid > 0) || !seller) continue;
        // Same rule as the memory half: only a buyer with the whole purchase back, or a purchase
        // with nothing payable left on it, is skipped.
        const state = await this._mediaRefundStateTx(c, { buyerUid, messageId });
        if (state.closed || state.refunded >= paid) continue;
        // A pending request for this buyer is found and named, not silently skipped: the caller
        // reports the queue state, and the memory half answers the same way.
        const pending = await c.query(
          `SELECT id FROM media_refund_requests WHERE message_id = $1 AND buyer_uid = $2 AND status = 'PENDING' LIMIT 1`,
          [messageId, buyerUid]
        );
        if (pending.rowCount > 0) {
          existing.push(pending.rows[0].id);
          continue;
        }
        const purchase = await this._paidMediaPurchaseTx(c, { buyerUid, messageId, sellerUid: seller });
        const id = `refund_${crypto.randomUUID()}`;
        // The partial unique index on (message_id, buyer_uid) WHERE status = 'PENDING' is the
        // decision, not a read-then-write: two confirmations landing together cannot both queue.
        const res = await c.query(
          `INSERT INTO media_refund_requests (id, message_id, buyer_uid, seller_uid, coins, paid_at, status, note)
           VALUES ($1,$2,$3,$4,$5,$6,'PENDING',$7)
           ON CONFLICT (message_id, buyer_uid) WHERE status = 'PENDING' DO NOTHING
           RETURNING id`,
          [id, messageId, buyerUid, seller, paid, new Date(purchase.paidAtMs).toISOString(), String(note || '')]
        );
        // The same shape the memory half returns (a request with an id), because the caller maps .id
        // over these and a bare string here would put null in the response.
        if (res.rowCount > 0) created.push({ id: res.rows[0].id });
      }
      return { messageId, created, existingRequestIds: existing, createdCount: created.length };
    });
  }

  /** Postgres twin of `_takedownRefundBuyersSync`: every buyer of one paid image and what each paid. */  /** Postgres twin of `_takedownRefundBuyersSync`: every buyer of one paid image and what each paid. */
  async _takedownRefundBuyersTx(c, { messageId, sellerUid = null }) {
    const rows = await c.query(
      `SELECT uid, delta, metadata FROM ledger_entries
       WHERE entry_type = 'GIFT_SENT' AND starts_with(COALESCE(metadata->>'giftId', ''), $1)`,
      [`media_${messageId}`]
    );
    const buyers = new Map();
    for (const r of rows.rows) {
      const meta = typeof r.metadata === 'string' ? JSON.parse(r.metadata) : (r.metadata || {});
      if (!giftIdBelongsToMedia(meta.giftId, messageId)) continue;
      if (sellerUid && meta.recipientUid !== sellerUid) continue;
      const rec = buyers.get(r.uid) || { paid: 0, sellerUid: meta.recipientUid || sellerUid };
      rec.paid += Math.abs(Number(r.delta) || 0);
      buyers.set(r.uid, rec);
    }
    return buyers;
  }

  /**
   * Postgres half of `previewTakenDownPaidMedia`: the same read-only answer, so the two stores
   * cannot disagree about what a confirmation would pay. No INSERT, no UPDATE, no idempotency key.
   */
  async previewTakenDownPaidMedia({ messageId, sellerUid = null } = {}) {
    return this._withTx(async (c) => {
      const buyers = await this._takedownRefundBuyersTx(c, { messageId, sellerUid });
      const rows = [];
      for (const [buyerUid, { paid, sellerUid: seller }] of buyers) {
        const existing = await this._existingMediaRefundTx(c, { buyerUid, messageId });
        const payable = !existing && paid > 0 && Boolean(seller);
        rows.push({
          buyerUid,
          sellerUid: seller || null,
          paidCoins: paid,
          alreadyRefunded: Boolean(existing),
          refundedCoins: existing ? existing.refundedCoins : 0,
          wouldRefundCoins: payable ? paid : 0
        });
      }
      const payable = rows.filter((row) => row.wouldRefundCoins > 0);
      return {
        messageId,
        buyers: rows,
        wouldRefundBuyers: payable.length,
        wouldRefundCoins: payable.reduce((total, row) => total + row.wouldRefundCoins, 0),
        alreadyRefundedBuyers: rows.filter((row) => row.alreadyRefunded).length,
        alreadyRefundedCoins: rows.reduce((total, row) => total + row.refundedCoins, 0)
      };
    });
  }

  /**
   * Postgres twin of `_mediaPurchaseProvenanceSync`: the free/paid split of one buyer's purchase of
   * one message, read back from the GIFT_SENT rows. A row written before provenance existed carries
   * neither field; there are none in practice because there are no users yet, and the default counts
   * them as paid on purpose, to protect the buyer on a refund rather than guess at history.
   */
  async _mediaPurchaseProvenanceTx(c, { buyerUid, seller, messageId, paid }) {
    const rows = await c.query(
      `SELECT delta, metadata FROM ledger_entries
       WHERE uid = $1 AND entry_type = 'GIFT_SENT' AND starts_with(COALESCE(metadata->>'giftId', ''), $2)`,
      [buyerUid, `media_${messageId}`]
    );
    let freePart = 0;
    let paidPart = 0;
    for (const r of rows.rows) {
      const meta = typeof r.metadata === 'string' ? JSON.parse(r.metadata) : (r.metadata || {});
      if (!giftIdBelongsToMedia(meta.giftId, messageId)) continue;
      if (seller && meta.recipientUid && meta.recipientUid !== seller) continue;
      const free = Number(meta.fundedFreeCoins);
      const paidCoins = Number(meta.fundedPaidCoins);
      if (Number.isFinite(free) || Number.isFinite(paidCoins)) {
        freePart += Number.isFinite(free) ? free : 0;
        paidPart += Number.isFinite(paidCoins) ? paidCoins : 0;
      } else {
        paidPart += Math.abs(Number(r.delta) || 0);
      }
    }
    if (freePart + paidPart <= 0) return { freePart: 0, paidPart: paid };
    freePart = Math.min(freePart, paid);
    paidPart = Math.min(paidPart, paid - freePart);
    return { freePart, paidPart };
  }

  /** Postgres twin of `_refundOneBuyerSync`: one purchase, one buyer, paid once, whoever asks. */
  /** The refund the ledger already holds for this buyer and this message, or null. */
  /** The Postgres half of `mediaRefundFor`. */
  async paidMediaRecoveryCharges({ buyerUid, chatId, messageId }) {
    const rows = await this.pool.query(
      `SELECT uid, delta, metadata, entry_type AS "entryType" FROM ledger_entries
       WHERE uid = $1 AND entry_type = 'GIFT_SENT'
         AND metadata->'mediaRecovery'->>'messageId' = $2 AND metadata->'mediaRecovery'->>'chatId' = $3`,
      [buyerUid, messageId, chatId]
    );
    return mediaRecoveryCharges(rows.rows, { buyerUid, chatId, messageId });
  }

  /**
   * The Postgres half of `paidMediaChargedPurchases`.
   *
   * The purchase list is chosen first and its rows read after, so a purchase whose stages sit on
   * both sides of a row limit is never half-answered: half its stages is half the money a refund
   * would pay. Both halves read `uid = $1`, which is the whole of the buyer scoping.
   */
  async paidMediaChargedPurchases({ buyerUid, limit = PAID_MEDIA_RECOVERY_LIST_LIMIT } = {}) {
    const bounded = Math.max(1, Math.min(PAID_MEDIA_RECOVERY_LIST_LIMIT, Number(limit) || PAID_MEDIA_RECOVERY_LIST_LIMIT));
    const rows = await this.pool.query(
      `WITH mine AS (
         SELECT metadata->'mediaRecovery'->>'chatId' AS chat_id,
                metadata->'mediaRecovery'->>'messageId' AS message_id,
                metadata->'mediaRecovery'->>'stage' AS stage,
                delta,
                created_at
           FROM ledger_entries
          WHERE uid = $1 AND entry_type = 'GIFT_SENT' AND metadata->'mediaRecovery' IS NOT NULL
       ), recent AS (
         SELECT chat_id, message_id, MAX(created_at) AS last_at FROM mine GROUP BY 1, 2
          ORDER BY last_at DESC LIMIT $2
       )
       SELECT m.chat_id AS "chatId", m.message_id AS "messageId", m.stage, m.delta,
              EXISTS (
                SELECT 1 FROM ledger_entries r
                 WHERE r.uid = $1 AND r.reference_id = m.message_id
                   AND r.entry_type IN ('MEDIA_REFUND','MEDIA_TAKEDOWN_REFUND')
              ) AS refunded
         FROM mine m JOIN recent USING (chat_id, message_id)
        ORDER BY m.created_at DESC`,
      [buyerUid, bounded]
    );
    return groupPaidMediaCharges(rows.rows.map((row) => ({
      chatId: row.chatId,
      messageId: row.messageId,
      stage: Number(row.stage) || 0,
      coins: -Number(row.delta),
      refunded: row.refunded === true
    })), { limit: bounded });
  }

  async mediaRefundFor({ buyerUid, messageId } = {}) {
    return this._withTx((c) => this._existingMediaRefundTx(c, { buyerUid, messageId }));
  }

  /** Postgres half of `_mediaRefundStateSync`: the sum, and whether anything is still payable. */
  async _mediaRefundStateTx(c, { buyerUid, messageId }) {
    const res = await c.query(
      `SELECT COUNT(*)::int AS entries, COALESCE(SUM(ABS(delta)), 0)::int AS refunded FROM ledger_entries
       WHERE uid = $1 AND reference_id = $2 AND entry_type IN ('MEDIA_REFUND','MEDIA_TAKEDOWN_REFUND')`,
      [buyerUid, messageId]
    );
    const entries = Number(res.rows[0]?.entries || 0);
    const refunded = Number(res.rows[0]?.refunded || 0);
    return { entries, refunded, closed: entries > 0 && refunded === 0 };
  }

  /** Postgres half of `_refundedSoFarSync`: every coin this buyer has had back for this message. */
  async _refundedSoFarTx(c, { buyerUid, messageId }) {
    return (await this._mediaRefundStateTx(c, { buyerUid, messageId })).refunded;
  }

  /** Postgres half of `_refundedPurchasesInWindowSync`: distinct purchases, same cap rule. */
  async _refundedPurchasesInWindowTx(c, { buyerUid, nowMs = this.now() }) {
    const res = await c.query(
      `SELECT COUNT(DISTINCT (reference_id, uid))::int AS n FROM ledger_entries
       WHERE uid = $1 AND entry_type IN ('MEDIA_TAKEDOWN_REFUND','MEDIA_REFUND') AND created_at > $2`,
      [buyerUid, new Date(nowMs - this.refundPolicy.monthDays * 86_400_000).toISOString()]
    );
    return Number(res.rows[0]?.n || 0);
  }

  async _existingMediaRefundTx(c, { buyerUid, messageId }) {
    const res = await c.query(
      `SELECT entry_type, delta, reference_id, metadata FROM ledger_entries
       WHERE uid = $1 AND reference_id = $2 AND entry_type IN ('MEDIA_REFUND','MEDIA_TAKEDOWN_REFUND')
       ORDER BY created_at ASC`,
      [buyerUid, messageId]
    );
    if (res.rowCount === 0) return null;
    const row = res.rows[res.rowCount - 1];
    const metadata = typeof row.metadata === 'string' ? JSON.parse(row.metadata) : (row.metadata || {});
    return {
      buyerUid,
      sellerUid: metadata.sellerUid || null,
      // Every refund this purchase has had, not only the last row, same as the memory half.
      refundedCoins: res.rows.reduce((total, r) => total + Math.abs(Number(r.delta) || 0), 0),
      recoveredFromSeller: Number(metadata.recoveredFromSeller) || 0,
      absorbedByPlatform: Number(metadata.absorbedByPlatform) || 0,
      referenceId: row.reference_id,
      alreadyRefunded: true
    };
  }

  /**
   * Postgres twin of `_takeFromReservedPayoutSync`: a refund that lands after the earnings were
   * reserved reaches the reserved payout instead of being absorbed by the platform. The request row is
   * locked first, so two refunds landing together cannot both spend the same reserved coins.
   */
  async _takeFromReservedPayoutTx(c, { uid, shortfall, messageId, buyerUid, cause, actorUid = 'system' }) {
    const empty = { taken: 0, request: null, rejected: false, returned: 0, previousAmount: 0 };
    if (!(shortfall > 0)) return empty;
    const res = await c.query(
      `SELECT * FROM payout_requests WHERE uid = $1 AND status IN ('PENDING_REVIEW','APPROVED')
       ORDER BY created_at ASC LIMIT 1 FOR UPDATE`,
      [uid]
    );
    if (res.rowCount === 0) return empty;
    const request = res.rows[0];
    const previousAmount = Number(request.amount_coins) || 0;
    const wRes = await c.query(`SELECT reserved_payout_coins FROM wallet_accounts WHERE uid = $1 FOR UPDATE`, [uid]);
    const reserved = Math.max(0, Number(wRes.rows[0]?.reserved_payout_coins || 0));
    const taken = Math.min(shortfall, previousAmount, reserved);
    if (taken <= 0) return empty;
    const previousStatus = request.status;
    const approvedByUid = previousStatus === 'APPROVED' ? (request.reviewer_uid || null) : null;
    const reduced = previousAmount - taken;
    const terms = payoutTerms(this.economyConfig);
    const minCoins = terms.minPayoutCoins;
    const rejected = reduced < minCoins;
    const returned = rejected ? reduced : 0;
    const newAmount = rejected ? 0 : reduced;
    // The bank transfer is computed from usd_equivalent_cents, so it shrinks with the amount.
    const newUsdCents = Math.floor((newAmount * 100) / terms.coinsPerUsd);
    let newStatus = previousStatus;
    if (rejected) {
      newStatus = 'REJECTED';
      const backToSubAgents = Math.min(Number(request.from_sub_agents_coins) || 0, returned);
      const backToHost = returned - backToSubAgents;
      const wUpd = await c.query(
        `UPDATE wallet_accounts
         SET sub_agents_earnings_coins = sub_agents_earnings_coins + $1,
             sub_agents_earnings_withdrawable_coins = sub_agents_earnings_withdrawable_coins + $1,
             host_earnings_coins = host_earnings_coins + $2,
             host_earnings_withdrawable_coins = host_earnings_withdrawable_coins + $2,
             reserved_payout_coins = GREATEST(0, reserved_payout_coins - $3),
             updated_at = NOW()
         WHERE uid = $4 RETURNING *`,
        [backToSubAgents, backToHost, taken + returned, uid]
      );
      // Same reason as the memory store: the wallet moved, so the ledger has to carry an entry, with
      // its own keys so a minimum rejection is distinguishable from a reviewer's rejection. The
      // request row carries the uid, so a missing wallet here is a broken account, not a crash in
      // the mapper: refuse it plainly, before anything is written.
      if (wUpd.rowCount === 0) {
        throw new CallEngineError('WALLET_NOT_FOUND', 'محفظة الحساب غير موجودة', 404);
      }
      const wAfterMin = this._mapWallet(wUpd.rows[0]);
      if (backToSubAgents > 0) {
        await c.query(
          `INSERT INTO ledger_entries (entry_uuid, uid, entry_type, bucket, delta, balance_after, idempotency_key, reference_id, description, metadata, created_at)
           VALUES ($1,$2,'WITHDRAWAL_REFUND','AGENCY_EARNINGS',$3,$4,$5,$6,$7,$8, to_timestamp($9::double precision/1000))`,
          [crypto.randomUUID(), uid, backToSubAgents, wAfterMin.subAgentsEarningsCoins, `payout_minreject_ag_${request.id}`, request.id, `رفض تلقائي: المبلغ أقل من الحد الأدنى بعد استرداد، عودة أرباح الوكالة (+${backToSubAgents} نقطة)`, JSON.stringify({ withdrawableCoins: backToSubAgents }),
            this.now()
          ]
        );
      }
      if (backToHost > 0) {
        await c.query(
          `INSERT INTO ledger_entries (entry_uuid, uid, entry_type, bucket, delta, balance_after, idempotency_key, reference_id, description, metadata, created_at)
           VALUES ($1,$2,'WITHDRAWAL_REFUND','HOST_EARNINGS',$3,$4,$5,$6,$7,$8, to_timestamp($9::double precision/1000))`,
          [crypto.randomUUID(), uid, backToHost, wAfterMin.hostEarningsCoins, `payout_minreject_host_${request.id}`, request.id, `رفض تلقائي: المبلغ أقل من الحد الأدنى بعد استرداد، عودة أرباح المضيف (+${backToHost} نقطة)`, JSON.stringify({ withdrawableCoins: backToHost }),
            this.now()
          ]
        );
      }
    } else {
      await c.query(
        `UPDATE wallet_accounts SET reserved_payout_coins = GREATEST(0, reserved_payout_coins - $1), updated_at = NOW() WHERE uid = $2`,
        [taken, uid]
      );
      if (previousStatus === 'APPROVED') newStatus = 'PENDING_REVIEW';
    }
    const backToReview = previousStatus === 'APPROVED' && newStatus === 'PENDING_REVIEW';
    const adjustment = {
      messageId, buyerUid, cause, amountRemoved: taken, previousAmount, newAmount,
      rejected, returnedToEarnings: returned, previousStatus, approvedByUid, atMs: this.now()
    };
    await c.query(
      `UPDATE payout_requests
       SET amount_coins = $1,
           usd_equivalent_cents = $9,
           status = $2,
           reviewer_uid = $3,
           reviewer_note = $4,
           reviewed_at = $5,
           earliest_review_at = $6,
           refund_adjustments = refund_adjustments || $7::jsonb
       WHERE id = $8`,
      [newAmount, newStatus,
        rejected ? actorUid : null,
        rejected ? 'REFUND_CLAWBACK_BELOW_MINIMUM' : null,
        rejected ? new Date(this.now()).toISOString() : (backToReview ? null : request.reviewed_at),
        backToReview ? new Date(this.now()).toISOString() : request.earliest_review_at,
        JSON.stringify([adjustment]), request.id, newUsdCents]
    );
    await c.query(
      `INSERT INTO audit_logs (actor_uid, action, target_id, details) VALUES ($1,'PAYOUT_REQUEST_REFUND_CLAWBACK',$2,$3)`,
      [actorUid, request.id, JSON.stringify({ uid, ...adjustment })]
    );
    return { taken, request: { ...request, amount_coins: newAmount, status: newStatus }, rejected, returned, previousAmount };
  }

  async _refundOneBuyerTx(c, { buyerUid, paid, seller, messageId, actorUid = 'system', cause = 'BUYER_APPROVED' }) {
    // Same target arithmetic as the memory half: `paid` is the cumulative total this purchase should
    // have refunded once this call is done, and only the difference moves. The key carries the
    // target, so a retried sweep computes the same key and pays nothing twice.
    const target = Number(paid) || 0;
    const key = `media_refund_${messageId}_${buyerUid}_${target}`;
    const dup = await c.query(`SELECT 1 FROM ledger_entries WHERE idempotency_key = $1`, [key]);
    if (dup.rowCount > 0) return { ok: false, reason: 'ALREADY_REFUNDED' };
    if (target <= 0 || !seller) return { ok: false, reason: 'NOTHING_TO_REFUND' };
    const payable = target - await this._refundedSoFarTx(c, { buyerUid, messageId });
    if (payable <= 0) return { ok: false, reason: 'ALREADY_REFUNDED' };
    return this._payOneBuyerRefundTx(c, { buyerUid, amount: payable, seller, messageId, actorUid, cause, key, target });
  }

  /** Postgres half of `_payOneBuyerRefundSync`: the money side, once the caller knows what is owed. */
  async _payOneBuyerRefundTx(c, { buyerUid, amount, seller, messageId, actorUid = 'system', cause = 'BUYER_APPROVED', key, target }) {
    const paid = amount;
    // Coins paid back to a deleted account are coins nobody can spend, so the refund is refused
    // rather than credited into a wallet whose owner is gone.
    const buyerRow = await c.query(`SELECT deleted_at FROM users WHERE uid = $1`, [buyerUid]);
    // Same rule as the memory half: a buyer-initiated refund has nowhere to land once the buyer is
    // gone and stays refused, while a takedown still claws the seller back and books what it
    // recovers to platform revenue instead of leaving the purchase reported as owed.
    const buyerDeleted = buyerRow.rowCount > 0 && Boolean(buyerRow.rows[0].deleted_at);
    if (buyerDeleted && cause !== 'TAKEDOWN') return { ok: false, reason: 'BUYER_DELETED' };
    if (buyerDeleted) {
      // Same reason as the memory half, and it has to be a ledger row here because the dedupe check
      // above is a SELECT on idempotency_key. Zero delta: this row records the decision, it does not
      // move a coin.
      const markerWallet = await c.query(`SELECT points_balance FROM wallet_accounts WHERE uid = $1`, [buyerUid]);
      await c.query(
        `INSERT INTO ledger_entries (entry_uuid, uid, entry_type, bucket, delta, balance_after, idempotency_key, reference_id, description, metadata, created_at)
         VALUES ($1,$2,'MEDIA_TAKEDOWN_REFUND','POINTS',0,$3,$4,$5,$6,$7, to_timestamp($8::double precision/1000))
         ON CONFLICT (idempotency_key) DO NOTHING`,
        [
          crypto.randomUUID(),
          buyerUid,
          Number(markerWallet.rows[0]?.points_balance || 0),
          key,
          messageId,
          'استرداد محتوى مدفوع أُزيل الإشراف (صاحب الحساب محذوف، لم يُضف رصيد)',
          JSON.stringify({ messageId, sellerUid: seller, cause, buyerDeleted: true, marker: true }),
          this.now()
        ]
      );
    }
    // Same rule as the memory half: the cap is about buyer-initiated refunds, not about content the
    // platform removed, and it counts purchases rather than instalments of one.
    // Same backstop as the memory half, counting the same way the verdict does.
    const topUp = await this._refundedSoFarTx(c, { buyerUid, messageId }) > 0;
    if (!topUp && cause !== 'TAKEDOWN'
      && await this._refundedPurchasesInWindowTx(c, { buyerUid }) >= this.refundPolicy.perBuyerPerMonth) {
      return { ok: false, reason: 'MONTHLY_LIMIT' };
    }

    await this._ensureUserTx(c, { uid: seller });
    await this._ensureUserTx(c, { uid: buyerUid });
    const sellerRow = await c.query(
      `SELECT host_earnings_coins, host_earnings_withdrawable_coins FROM wallet_accounts WHERE uid = $1 FOR UPDATE`,
      [seller]
    );
    // What the buyer paid with decides which side of the seller's earnings pays it back: free-funded
    // coins became non-withdrawable earnings, paid coins became withdrawable ones.
    const provenance = await this._mediaPurchaseProvenanceTx(c, { buyerUid, seller, messageId, paid });
    const sellerEarnings = Math.max(0, Number(sellerRow.rows[0]?.host_earnings_coins || 0));
    const sellerWithdrawable = Math.max(0, Number(sellerRow.rows[0]?.host_earnings_withdrawable_coins || 0));
    const fromNonWithdrawable = Math.min(provenance.freePart, Math.max(0, sellerEarnings - sellerWithdrawable));
    // Never convert: a free-funded refund does not reach into earnings that are cash.
    const fromWithdrawableEarnings = Math.min(provenance.paidPart, sellerWithdrawable);
    const reservation = provenance.paidPart > fromWithdrawableEarnings
      ? await this._takeFromReservedPayoutTx(c, {
        uid: seller,
        shortfall: provenance.paidPart - fromWithdrawableEarnings,
        messageId,
        buyerUid,
        cause,
        actorUid
      })
      : { taken: 0, request: null, rejected: false, returned: 0, previousAmount: 0 };
    const fromWithdrawable = fromWithdrawableEarnings + reservation.taken;
    const fromEarningsBuckets = fromNonWithdrawable + fromWithdrawableEarnings;
    const recovered = fromNonWithdrawable + fromWithdrawable;
    const absorbed = paid - recovered;
    const entryType = cause === 'TAKEDOWN' ? 'MEDIA_TAKEDOWN_REFUND' : 'MEDIA_REFUND';
    const label = cause === 'TAKEDOWN'
      ? 'استرداد ثمن محتوى مدفوع أُزيل بالإشراف'
      : cause === 'BUYER_AUTO'
        ? 'استرداد ثمن محتوى مدفوع لم يصل'
        : 'استرداد ثمن محتوى مدفوع بموافقة الإدارة';

    if (!buyerDeleted) {
      const bUpd = await c.query(
        // Same rule as the memory half: the free part of the refund goes back to the free pool, so a
        // refunded free coin cannot be gifted on and withdrawn as cash.
        `UPDATE wallet_accounts
           SET points_balance = points_balance + $1,
               free_coins_remaining = free_coins_remaining + $2,
               updated_at = NOW()
         WHERE uid = $3 RETURNING points_balance`,
        [paid, provenance.freePart, buyerUid]
      );
      await c.query(
        `INSERT INTO ledger_entries (entry_uuid, uid, entry_type, bucket, delta, balance_after, idempotency_key, reference_id, description, metadata, created_at)
         VALUES ($1,$2,$3,'POINTS',$4,$5,$6,$7,$8,$9, to_timestamp($10::double precision/1000))`,
        [crypto.randomUUID(), buyerUid, entryType, paid, Number(bUpd.rows[0].points_balance), key, messageId,
          `${label} (+${paid} نقطة)`,
          JSON.stringify({
            messageId, sellerUid: seller, recoveredFromSeller: recovered, absorbedByPlatform: absorbed, cause,
            freePart: provenance.freePart, paidPart: provenance.paidPart,
            recoveredFromNonWithdrawable: fromNonWithdrawable, recoveredFromWithdrawable: fromWithdrawableEarnings,
            recoveredFromReservation: reservation.taken,
            payoutRequestId: reservation.request?.id || null
          }),
          this.now()
          ]
      );
    }
    if (recovered > 0) {
      const sUpd = await c.query(
        `UPDATE wallet_accounts
         SET host_earnings_coins = host_earnings_coins - $1,
             host_earnings_withdrawable_coins = GREATEST(0, host_earnings_withdrawable_coins - $2),
             updated_at = NOW()
         WHERE uid = $3 RETURNING host_earnings_coins`,
        [fromEarningsBuckets, fromWithdrawableEarnings, seller]
      );
      await c.query(
        `INSERT INTO ledger_entries (entry_uuid, uid, entry_type, bucket, delta, balance_after, idempotency_key, reference_id, description, metadata, created_at)
         VALUES ($1,$2,'MEDIA_TAKEDOWN_CLAWBACK','HOST_EARNINGS',$3,$4,$5,$6,$7,$8, to_timestamp($9::double precision/1000))`,
        [crypto.randomUUID(), seller, -recovered, Number(sUpd.rows[0].host_earnings_coins), `${key}_seller`, messageId,
          `استرداد أرباح محتوى مدفوع (-${recovered} نقطة)`,
          JSON.stringify({
            messageId, buyerUid, cause, freePart: provenance.freePart, paidPart: provenance.paidPart,
            recoveredFromNonWithdrawable: fromNonWithdrawable, recoveredFromWithdrawable: fromWithdrawableEarnings,
            recoveredFromReservation: reservation.taken,
            payoutRequestId: reservation.request?.id || null,
            payoutRequestStatusAfter: reservation.request?.status || null
          }),
          this.now()
          ]
      );
    }
    if (absorbed > 0) {
      await this._ensureUserTx(c, { uid: PLATFORM_TREASURY_UID });
      const tot = await c.query(
        `SELECT COALESCE(SUM(delta), 0) AS total FROM ledger_entries WHERE uid = $1 AND bucket = 'PLATFORM_ABSORBED_REFUNDS'`,
        [PLATFORM_TREASURY_UID]
      );
      await c.query(
        `INSERT INTO ledger_entries (entry_uuid, uid, entry_type, bucket, delta, balance_after, idempotency_key, reference_id, description, metadata, created_at)
         VALUES ($1,$2,'PLATFORM_ABSORBED_REFUND','PLATFORM_ABSORBED_REFUNDS',$3,$4,$5,$6,$7,$8, to_timestamp($9::double precision/1000))`,
        [crypto.randomUUID(), PLATFORM_TREASURY_UID, absorbed, Number(tot.rows[0].total) + absorbed, `${key}_platform`, messageId,
          `المنصة تحملت فرق استرداد محتوى مدفوع (${absorbed} نقطة)`, JSON.stringify({ messageId, buyerUid, sellerUid: seller, cause }),
          this.now()
          ]
      );
    }
    if (buyerDeleted && recovered > 0) {
      // The coins came out of the seller's earnings for content the platform removed and there is no
      // buyer wallet to pay them into, so they land in platform revenue instead of vanishing.
      await this._creditPlatformRevenueTx(c, {
        amount: recovered,
        idempotencyKey: `${key}_recovered`,
        referenceId: messageId,
        description: `محتوى مدفوع أُزيل الإشراف واستُرد من البائع (${recovered} نقطة)`,
        metadata: { messageId, buyerUid, sellerUid: seller, cause, buyerDeleted: true }
      });
    }
    await c.query(
      `INSERT INTO audit_logs (actor_uid, action, target_id, details) VALUES ($1,$2,$3,$4)`,
      [actorUid, cause === 'TAKEDOWN' ? 'PAID_MEDIA_TAKEDOWN_REFUND' : 'PAID_MEDIA_BUYER_REFUND', buyerUid,
        JSON.stringify({ messageId, sellerUid: seller, refunded: buyerDeleted ? 0 : paid, recoveredFromSeller: recovered, absorbedByPlatform: absorbed, cause, buyerDeleted })]
    );
    return {
      ok: true,
      refund: {
        buyerUid, sellerUid: seller,
        refundedCoins: buyerDeleted ? 0 : paid,
        ...(buyerDeleted ? { buyerDeleted: true, recoveredCoins: recovered } : {}),
        recoveredFromSeller: recovered, absorbedByPlatform: absorbed,
        ...(reservation.request
          ? { recoveredFromReservation: reservation.taken, payoutRequestId: reservation.request.id }
          : {})
      }
    };
  }

  async _paidMediaPurchaseTx(c, { buyerUid, messageId, sellerUid = null }) {
    const rows = await c.query(
      `SELECT delta, metadata, created_at FROM ledger_entries
       WHERE uid = $1 AND entry_type = 'GIFT_SENT' AND starts_with(COALESCE(metadata->>'giftId', ''), $2)`,
      [buyerUid, `media_${messageId}`]
    );
    let paid = 0;
    let paidAtMs = null;
    let seller = sellerUid;
    for (const r of rows.rows) {
      const meta = typeof r.metadata === 'string' ? JSON.parse(r.metadata) : (r.metadata || {});
      if (!giftIdBelongsToMedia(meta.giftId, messageId)) continue;
      paid += Math.abs(Number(r.delta) || 0);
      const at = new Date(r.created_at).getTime();
      if (paidAtMs === null || at < paidAtMs) paidAtMs = at;
      seller = seller || meta.recipientUid || null;
    }
    return {
      paid,
      paidAtMs: paidAtMs ?? this.now(),
      seller,
      // Same rule as the memory half: anything back is not everything back, and a purchase closed
      // by an entry with no credit has nothing payable left on it.
      alreadyRefunded: paid > 0 && (await this._refundedSoFarTx(c, { buyerUid, messageId }) >= paid
        || (await this._mediaRefundStateTx(c, { buyerUid, messageId })).closed)
    };
  }

  async requestPaidMediaRefund({ buyerUid, messageId, sellerUid = null, deliveryFailed = false, undeliveredCoins = null, recoveryTargetCoins = null }) {
    return this._withTx(async (c) => {
      const purchase = await this._paidMediaPurchaseTx(c, { buyerUid, messageId, sellerUid });
      // Same arithmetic as the memory store: refund what was not delivered, capped at what is still
      // unrefunded, and hand the cumulative target to the refund path.
      const refundedSoFar = await this._refundedSoFarTx(c, { buyerUid, messageId });
      const owedCoins = Number(undeliveredCoins);
      const owed = deliveryFailed && Number.isFinite(owedCoins) && owedCoins > 0
        ? Math.min(owedCoins, Math.max(0, purchase.paid - refundedSoFar))
        : null;
      const refundTarget = recoveryTargetCoins === null
        ? (owed === null ? purchase.paid : refundedSoFar + owed)
        : Math.min(purchase.paid, Math.max(0, Number(recoveryTargetCoins) || 0));
      const refundState = await this._mediaRefundStateTx(c, { buyerUid, messageId });
      // A purchase nobody paid for is not "already refunded": it is refused as nothing to refund.
      const fullyRefunded = purchase.paid > 0 && (refundState.closed || refundedSoFar >= (recoveryTargetCoins ?? purchase.paid));
      const nowMs = this.now();
      // Distinct purchases, not refund entries, same as the memory half.
      const refundsInWindow = await this._refundedPurchasesInWindowTx(c, { buyerUid, nowMs });
      const verdict = refundEligibility({
        paidCoins: purchase.paid,
        paidAtMs: purchase.paidAtMs,
        nowMs,
        refundsInWindow,
        alreadyRefunded: fullyRefunded,
        purchaseAlreadyRefunded: refundedSoFar > 0 || refundState.closed,
        windowHours: this.refundPolicy.windowHours,
        perBuyerPerMonth: this.refundPolicy.perBuyerPerMonth,
        deliveryFailed
      });
      if (!verdict.eligible) {
        // Same answer as the memory store: a refund that already happened is reported, not refused.
        if (verdict.reason === 'ALREADY_REFUNDED') {
          const credited = await this._existingMediaRefundTx(c, { buyerUid, messageId });
          return {
            messageId,
            status: 'ALREADY_REFUNDED',
            reason: verdict.reason,
            refundedCoins: credited ? credited.refundedCoins : 0,
            message: PAID_MEDIA_REFUND_MESSAGES.ALREADY_REFUNDED
          };
        }
        return { messageId, status: 'REFUSED', reason: verdict.reason, message: PAID_MEDIA_REFUND_MESSAGES[verdict.reason] };
      }
      if (verdict.auto) {
        const out = await this._refundOneBuyerTx(c, {
          buyerUid, paid: refundTarget, seller: purchase.seller, messageId, actorUid: buyerUid, cause: 'BUYER_AUTO'
        });
        if (!out.ok) {
          return { messageId, status: 'REFUSED', reason: out.reason, message: PAID_MEDIA_REFUND_MESSAGES[out.reason] };
        }
        return { messageId, status: 'REFUNDED', reason: verdict.reason, refund: out.refund, message: PAID_MEDIA_REFUND_MESSAGES.DELIVERY_FAILED };
      }
      const pending = await c.query(
        `SELECT id FROM media_refund_requests WHERE message_id = $1 AND buyer_uid = $2 AND status = 'PENDING' LIMIT 1`,
        [messageId, buyerUid]
      );
      if (pending.rowCount > 0) {
        return { messageId, status: 'PENDING', requestId: pending.rows[0].id, message: PAID_MEDIA_REFUND_MESSAGES.NEEDS_REVIEW };
      }
      const id = `refund_${crypto.randomUUID()}`;
      await c.query(
        `INSERT INTO media_refund_requests (id, message_id, buyer_uid, seller_uid, coins, paid_at, status)
         VALUES ($1,$2,$3,$4,$5,$6,'PENDING')`,
        // The cumulative target, not a delta: the decision pays what is still owed when it runs.
        [id, messageId, buyerUid, purchase.seller, refundTarget, new Date(purchase.paidAtMs).toISOString()]
      );
      return { messageId, status: 'PENDING', requestId: id, message: PAID_MEDIA_REFUND_MESSAGES.NEEDS_REVIEW };
    });
  }

  _mapMediaRefundRequest(r) {
    return {
      id: r.id,
      messageId: r.message_id,
      buyerUid: r.buyer_uid,
      sellerUid: r.seller_uid,
      coins: Number(r.coins),
      paidAtMs: r.paid_at ? new Date(r.paid_at).getTime() : null,
      status: r.status,
      createdAtMs: new Date(r.created_at).getTime(),
      decidedAtMs: r.decided_at ? new Date(r.decided_at).getTime() : null,
      reviewerUid: r.reviewer_uid,
      note: r.note || ''
    };
  }

  async getPaidMediaRefundRequest({ requestId } = {}) {
    const id = String(requestId || '').trim();
    if (!id) return null;
    return this._withTx(async (c) => {
      const res = await c.query(`SELECT * FROM media_refund_requests WHERE id = $1`, [id]);
      return res.rowCount === 0 ? null : this._mapMediaRefundRequest(res.rows[0]);
    });
  }

  async listPaidMediaRefundRequests(status = 'PENDING', { limit = ADMIN_PAGE_DEFAULT } = {}) {
    // The limit has to be a bound parameter, not a number pasted into the text: sending it as a
    // second parameter to a statement with one placeholder makes Postgres refuse the whole query
    // ("bind message supplies 2 parameters, but prepared statement requires 1"), so the admin
    // refund queue answered 500 every time it was asked for a status.
    const safeLimit = Math.max(1, Math.min(200, Number(limit) || ADMIN_PAGE_DEFAULT));
    const params = status ? [status, safeLimit] : [safeLimit];
    const res = await this._withTx(async (c) => c.query(
      `SELECT * FROM media_refund_requests ${status ? 'WHERE status = $1' : ''} ORDER BY created_at DESC LIMIT $${status ? 2 : 1}`,
      params
    ));
    return { rows: res.rows.map((r) => this._mapMediaRefundRequest(r)), status };
  }

  async decidePaidMediaRefund({ requestId, reviewerUid, approve = false, note = '', auditDetails = null }) {
    return this._withTx(async (c) => {
      const res = await c.query(`SELECT * FROM media_refund_requests WHERE id = $1 FOR UPDATE`, [requestId]);
      if (res.rowCount === 0) throw new CallEngineError('REFUND_REQUEST_NOT_FOUND', 'طلب الاسترداد غير موجود', 404);
      const request = res.rows[0];
      if (request.status !== 'PENDING') return { duplicate: true, request: this._mapMediaRefundRequest(request) };
      let refund = null;
      let status = approve ? 'APPROVED' : 'REJECTED';
      let storedNote = String(note || '');
      if (approve) {
        const out = await this._refundOneBuyerTx(c, {
          buyerUid: request.buyer_uid,
          paid: Number(request.coins),
          seller: request.seller_uid,
          messageId: request.message_id,
          actorUid: reviewerUid,
          cause: 'BUYER_APPROVED'
        });
        if (!out.ok) {
          // Already refunded is not a failure when the ledger holds that refund: a policy removal
          // sweeps every buyer first, so the buyer whose request this is was paid by the sweep.
          const existing = out.reason === 'ALREADY_REFUNDED'
            ? await this._existingMediaRefundTx(c, { buyerUid: request.buyer_uid, messageId: request.message_id })
            : null;
          if (existing) {
            refund = existing;
          } else {
            // A buyer who deleted their account cannot be paid back into it, and the request must
            // not sit in the queue: it closes as cancelled with the reason on it.
            status = out.reason === 'BUYER_DELETED' ? 'CANCELLED' : 'FAILED';
            storedNote = String(note || out.reason);
          }
        } else {
          refund = out.refund;
        }
      }
      const upd = await c.query(
        `UPDATE media_refund_requests SET status = $1, note = $2, reviewer_uid = $3, decided_at = NOW() WHERE id = $4 RETURNING *`,
        [status, storedNote, reviewerUid, requestId]
      );
      if (auditDetails) {
        await c.query(
          `INSERT INTO audit_logs (actor_uid, action, target_id, details) VALUES ($1,$2,$3,$4)`,
          [reviewerUid, 'PAID_MEDIA_REFUND_DECISION', request.buyer_uid,
            JSON.stringify({ requestId, messageId: request.message_id, approve: Boolean(approve), ...auditDetails })]
        );
      }
      // Same shape the queue returns, so the caller reads one contract whichever store answered.
      return { request: this._mapMediaRefundRequest(upd.rows[0]), refund };
    });
  }

  async processVoidedPurchase({ purchaseToken, reason = 'PLAY_STORE_REFUND', actorUid = 'system' }) {
    return this._withTx(async (c) => {
      const res = await c.query(`SELECT * FROM iap_transactions WHERE purchase_token = $1 FOR UPDATE`, [purchaseToken]);
      if (res.rowCount === 0) {
        throw new CallEngineError('IAP_NOT_FOUND', 'عملية الشراء غير موجودة', 404);
      }
      const tx = res.rows[0];
      if (tx.is_voided) {
        return { duplicate: true, alreadyVoided: true, purchaseToken, uid: tx.uid };
      }

      await c.query(
        `UPDATE iap_transactions SET is_voided = TRUE, voided_at = NOW(), voided_reason = $1 WHERE purchase_token = $2`,
        [reason, purchaseToken]
      );

      const { wallet } = await this._ensureUserTx(c, { uid: tx.uid });
      const bonusRes = await c.query(`SELECT delta FROM ledger_entries WHERE idempotency_key = $1`, [`iap_bonus_${purchaseToken}`]);
      const coinsToClawback = Number(tx.coins_credited) + Number(bonusRes.rows[0]?.delta || 0);
      // Paid coins come out first, then free ones, and only what neither pool can cover becomes debt.
      const paidAvailable = Math.max(0, wallet.pointsBalance - (wallet.freeCoinsRemaining || 0));
      const clawedPaid = Math.min(paidAvailable, coinsToClawback);
      const clawedFree = Math.min(wallet.freeCoinsRemaining || 0, coinsToClawback - clawedPaid);
      const deductedFromBalance = clawedPaid + clawedFree;
      const addedDebt = coinsToClawback - deductedFromBalance;

      const upd = await c.query(
        `UPDATE wallet_accounts
         SET points_balance = points_balance - $1,
             free_coins_remaining = GREATEST(0, free_coins_remaining - $2),
             debt_coins = debt_coins + $3,
             updated_at = NOW()
         WHERE uid = $4
         RETURNING *`,
        [deductedFromBalance, clawedFree, addedDebt, tx.uid]
      );
      const updatedWallet = this._mapWallet(upd.rows[0]);

      await c.query(
        `INSERT INTO ledger_entries (entry_uuid, uid, entry_type, bucket, delta, balance_after, idempotency_key, reference_id, description, metadata, created_at)
         VALUES ($1,$2,'REFUND_CLAWBACK','POINTS',$3,$4,$5,$6,$7,$8, to_timestamp($9::double precision/1000))`,
        [
          crypto.randomUUID(),
          tx.uid,
          -deductedFromBalance,
          updatedWallet.pointsBalance,
          `clawback_${purchaseToken}`,
          purchaseToken,
          `استرداد مشتريات Google Play (-${coinsToClawback} نقطة)`,
          JSON.stringify({ purchaseToken, reason, coinsToClawback, deductedFromBalance, clawedPaid, clawedFree, addedDebt, totalDebtCoins: updatedWallet.debtCoins }),
          this.now()
        ]
      );

      await c.query(
        `INSERT INTO audit_logs (actor_uid, action, target_id, details)
         VALUES ($1, 'IAP_PURCHASE_VOIDED', $2, $3)`,
        [actorUid, purchaseToken, JSON.stringify({ subjectUid: tx.uid, coinsClawedBack: coinsToClawback, deductedFromBalance, addedDebt, reason })]
      );

      if (addedDebt > 0) {
        await c.query(
          `INSERT INTO audit_logs (actor_uid, action, target_id, details)
           VALUES ('system', 'REFUND_CLAWBACK_DEBT', $1, $2)`,
          [tx.uid, JSON.stringify({ debtCoins: updatedWallet.debtCoins, addedDebt, purchaseToken })]
        );
      }

      const gifts = await c.query(
        `SELECT DISTINCT COALESCE(metadata->>'recipientUid', reference_id) AS recipient_uid FROM ledger_entries WHERE uid = $1 AND entry_type = 'GIFT_SENT'`,
        [tx.uid]
      );
      for (const row of gifts.rows) {
        if (row.recipient_uid) {
          await c.query(
            `INSERT INTO audit_logs (actor_uid, action, target_id, details)
             VALUES ('system', 'HOST_EARNINGS_REVIEW_FLAGGED', $1, $2)`,
            [row.recipient_uid, JSON.stringify({ buyerUid: tx.uid, reason: 'PURCHASE_REFUNDED_BY_BUYER', purchaseToken })]
          );
        }
      }

      return {
        ok: true,
        uid: tx.uid,
        purchaseToken,
        coinsClawedBack: coinsToClawback,
        deductedFromBalance,
        addedDebt,
        debtCoins: updatedWallet.debtCoins
      };
    });
  }

  /**
   * The same snapshot, read in pages instead of all at once.
   *
   * exportReconciliationSnapshot reads every wallet, every ledger row, every hold and every payout
   * into one array in one statement, under PG_STATEMENT_TIMEOUT_MS (5 s by default). That is the only
   * path that detects ledger drift, and at the size this platform is aimed at it is an out-of-memory
   * risk - the one control that proves the books balance is the one that stops working first.
   *
   * This reads the same four tables through server-side cursors, one batch at a time, inside a
   * READ ONLY REPEATABLE READ transaction: every page is the same instant, so a gift that lands
   * mid-pass cannot be read as drift, and memory is one batch instead of the whole ledger. Each FETCH
   * is its own statement, so the 5 s statement timeout still applies per batch rather than being
   * lifted for the whole pass.
   *
   * It holds one connection for the duration of the pass. That is the deliberate trade: the daily
   * reconcile is one long-lived reader against many small writers, which is cheaper for the pool than
   * the same work in a single query that cannot be paged.
   */
  async streamReconciliationSnapshot({ batchSize = 500, onBatch } = {}) {
    if (typeof onBatch !== 'function') {
      throw new Error('streamReconciliationSnapshot needs onBatch(kind, rows)');
    }
    const size = Math.min(5000, Math.max(1, Math.floor(Number(batchSize) || 500)));
    const client = await this.pool.connect();
    const declared = [];
    try {
      await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      // Order matters to the verifier: the wallet check replays the ledger, so the ledger tables are
      // streamed first and wallets last. Each table is still one pass with one cursor.
      const sources = [
        {
          kind: 'ledgerEntries',
          // Ordered by the serial key the table already has: the cursor needs a stable order, and
          // entry_uuid's unique index would mean a second index scan for no benefit.
          sql: 'SELECT * FROM ledger_entries ORDER BY id',
          map: (e) => ({
            entryUuid: e.entry_uuid,
            uid: e.uid,
            entryType: e.entry_type,
            bucket: e.bucket,
            delta: Number(e.delta),
            balanceAfter: e.balance_after === null ? null : Number(e.balance_after), // null on a PLATFORM_REVENUE row: see migration 058
            metadata: e.metadata ?? null
          })
        },
        { kind: 'holds', sql: 'SELECT * FROM ledger_holds ORDER BY hold_id', map: (r) => this._mapHold(r) },
        // Wallets last: see the note above the sources.
        {
          kind: 'payoutRequests',
          sql: `SELECT p.*, u.deleted_at FROM payout_requests p LEFT JOIN users u ON u.uid = p.uid ORDER BY p.id`,
          map: (r) => this._mapPayoutRequest(r)
        },
        { kind: 'wallets', sql: 'SELECT * FROM wallet_accounts ORDER BY uid', map: (r) => this._mapWallet(r) }
      ];
      let rows = 0;
      for (const source of sources) {
        const cursor = `recon_${source.kind}`;
        await client.query(`DECLARE ${cursor} NO SCROLL CURSOR FOR ${source.sql}`);
        declared.push(cursor);
        for (;;) {
          const page = await client.query(`FETCH FORWARD ${size} FROM ${cursor}`);
          const pageRows = page.rows || [];
          if (pageRows.length === 0) break;
          await onBatch(source.kind, pageRows.map(source.map));
          rows += pageRows.length;
          if (pageRows.length < size) break;
        }
        await client.query(`CLOSE ${cursor}`);
      }
      await client.query('COMMIT');
      return { ok: true, rows, batchSize: size, tables: sources.map((s) => s.kind) };
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      // The caller must see this as "the pass did not finish", never as "nothing to report": a
      // reconcile that silently reads as a pass is worse than one that fails loudly.
      throw err;
    } finally {
      client.release();
    }
  }

  async exportReconciliationSnapshot() {
    return this._withTx(async (c) => {
      const wRes = await c.query(`SELECT * FROM wallet_accounts`);
      const lRes = await c.query(`SELECT * FROM ledger_entries`);
      const hRes = await c.query(`SELECT * FROM ledger_holds`);
      const pRes = await c.query(
        `SELECT p.*, u.deleted_at FROM payout_requests p LEFT JOIN users u ON u.uid = p.uid`
      );
      return {
        wallets: wRes.rows.map((w) => this._mapWallet(w)),
        ledgerEntries: lRes.rows.map((e) => ({
          entryUuid: e.entry_uuid,
          uid: e.uid,
          entryType: e.entry_type,
          bucket: e.bucket,
          delta: Number(e.delta),
          balanceAfter: e.balance_after === null ? null : Number(e.balance_after), // null on a PLATFORM_REVENUE row: see migration 058
          // The provenance replays read the metadata of each row; without it a Postgres snapshot
          // could never agree with its own wallets.
          metadata: e.metadata ?? null
        })),
        holds: hRes.rows.map((h) => this._mapHold(h)),
        payoutRequests: pRes.rows.map((p) => this._mapPayoutRequest(p))
      };
    });
  }
  // Appended at the end of the class on purpose: this file is cited by line number in docs/, and an
  // insertion in the middle moves every address below it. Nothing above this point changes.
  /**
   * Whether the money path reads its inputs in one round trip instead of a dozen.
   *
   * `MONEY_BATCHED_GIFT_READS`, off by default. Every round trip is a network round trip once the
   * database is not on the same host as the process, and a gift made about a dozen of them before it
   * decided anything. The statements below read exactly the rows the separate reads read, in the same
   * transaction, and nothing about a lock, an ordering or a guarantee changes: only the number of trips.
   */
  /**
   * Whether the platform revenue credit is taken at the end of the gift transaction instead of in
   * the middle. Same statements, same transaction, same ledger rows; only the order changes, so the
   * single treasury row is not locked while the activity counters and the gift event are written.
   */
  _treasuryCreditLastEnabled() {
    const flag = String(this.env?.TREASURY_CREDIT_LAST ?? '').trim().toLowerCase();
    return flag === 'true' || flag === '1';
  }

  _batchedMoneyReadsEnabled() {
    const flag = String(this.env?.MONEY_BATCHED_GIFT_READS ?? '').trim().toLowerCase();
    return flag === 'true' || flag === '1';
  }

  /**
   * The sender's rank inputs and the tier table in one statement.
   *
   * The same three reads as `_rankInputsTx` plus the same read as `_getRankTiersTx`, as scalar
   * subqueries, so the row shape and the arithmetic downstream are unchanged. Nothing here locks: the
   * rank inputs are a snapshot of counters, and the money decision that depends on them is taken after
   * the wallet locks, as before.
   */
  async _rankInputsAndTiersTx(client, uid) {
    const res = await client.query(
      `SELECT
         COALESCE((SELECT SUM(coins_credited) FROM iap_transactions
                    WHERE uid = $1 AND NOT is_voided), 0)::bigint AS packs,
         COALESCE((SELECT SUM(g.coins_credited) FROM subscription_grants g
                    WHERE g.uid = $1
                      AND NOT EXISTS (SELECT 1 FROM ledger_entries e
                                       WHERE e.uid = $1
                                         AND e.idempotency_key = 'sub_clawback_' || g.grant_key)), 0)::bigint AS grants,
         (SELECT total_accumulated_points FROM wallet_accounts WHERE uid = $1) AS total_accumulated_points,
         (SELECT total_points_spent FROM wallet_accounts WHERE uid = $1) AS total_points_spent,
         COALESCE((SELECT json_object_agg(activity_type, total) FROM (
             SELECT activity_type, COALESCE(SUM(activity_count), 0)::bigint AS total
               FROM daily_activity_counters WHERE uid = $1 GROUP BY activity_type) a), '{}'::json) AS activity,
         COALESCE((SELECT json_agg(t ORDER BY t.min_score) FROM rank_tiers t), '[]'::json) AS tiers`,
      [uid]
    );
    const row = res.rows[0] || {};
    const activity = row.activity && typeof row.activity === 'object' ? row.activity : {};
    const counts = { GIFT_SENT: 0, GIFT_RECEIVED: 0, MATCH_COMPLETED: 0, STREAM_WATCHED: 0 };
    for (const [type, total] of Object.entries(activity)) {
      if (counts[type] !== undefined) counts[type] = Number(total);
    }
    return {
      inputs: {
        purchasedCoins: Number(row.packs || 0) + Number(row.grants || 0),
        spentCoins: Number(row.total_points_spent || 0),
        giftsSent: counts.GIFT_SENT,
        giftsReceived: counts.GIFT_RECEIVED,
        callsCompleted: counts.MATCH_COMPLETED
      },
      // The same shape `_getRankTiersTx` returns, including its fallback: an empty table means the
      // built-in tiers, not "no tiers", and `resolveRankTier` depends on that.
      tiers: Array.isArray(row.tiers) && row.tiers.length > 0
        ? row.tiers.map((t) => ({ tier: t.tier, name: t.name_ar, nameEn: t.name_en || '', minScore: Number(t.min_score) }))
        : DEFAULT_RANK_TIERS.map((t) => ({ ...t }))
    };
  }

  /** `_giftDiscountPercentTx`, with its four reads in one. */
  async _giftDiscountPercentBatchedTx(client, uid) {
    if (!this.rankGiftDiscountEnabled) return 0;
    const { inputs, tiers } = await this._rankInputsAndTiersTx(client, uid);
    const score = computeRankScore(inputs, this.rankWeights || DEFAULT_RANK_WEIGHTS);
    const resolved = resolveRankTier(score, tiers);
    const index = tiers.findIndex((t) => t.tier === resolved.tier);
    return giftDiscountPercentForIndex(index);
  }

  /**
   * Lock every account a charge touches in two statements instead of two per account.
   *
   * Same rows, same order as `_requireUserTx` one account at a time (users first, then wallets), and
   * the same locks: `FOR UPDATE` on each. The only difference is that the caller names them together,
   * so a gift locks sender, recipient and treasury in one trip each for users and wallets instead of
   * six. Rows that do not exist are reported back rather than created.
   */
  async _requireUsersTx(client, uids) {
    const wanted = [...new Set(uids.map((u) => String(u || '').trim()).filter(Boolean))];
    if (wanted.length === 0) return new Map();
    const users = await client.query(`SELECT * FROM users WHERE uid = ANY($1) FOR UPDATE`, [wanted]);
    const wallets = await client.query(`SELECT * FROM wallet_accounts WHERE uid = ANY($1) FOR UPDATE`, [wanted]);
    const byUid = new Map();
    for (const row of users.rows) byUid.set(row.uid, { user: this._mapUser(row), wallet: null });
    for (const row of wallets.rows) {
      const entry = byUid.get(row.uid) || { user: null, wallet: null };
      entry.wallet = this._mapWallet(row);
      byUid.set(row.uid, entry);
    }
    const missingUser = wanted.filter((uid) => !byUid.has(uid) || !byUid.get(uid).user);
    if (missingUser.length > 0) {
      throw new CallEngineError('ACCOUNT_NOT_FOUND', 'لا يوجد حساب لهذا المستخدم، والعملية المالية لا تنشئ حساباً.', 409, { uids: missingUser });
    }
    const missingWallet = wanted.filter((uid) => !byUid.get(uid).wallet);
    if (missingWallet.length > 0) {
      throw new CallEngineError('WALLET_NOT_FOUND', 'لا توجد محفظة لهذا الحساب، والعملية المالية لا تنشئ محفظة.', 409, { uids: missingWallet });
    }
    const cache = client.__requiredUsers || (client.__requiredUsers = new Map());
    for (const [uid, entry] of byUid) cache.set(uid, entry);
    return byUid;
  }
  /**
   * Whether a read route may skip the ensure entirely.
   *
   * `MONEY_READ_NO_LOCK`, off by default. `_ensureUserTx` is an upsert that also takes `SELECT ... FOR
   * UPDATE` on the user row and the wallet row, and read routes were calling it: a GET /api/wallet/summary
   * queued behind a gift charge holding the same account's row and gave up after `PG_LOCK_TIMEOUT_MS` with
   * `55P03`, which the user saw as a 500. A read that only needs the numbers must not take a write lock.
   */
  _readNoLockEnabled() {
    const flag = String(this.env?.MONEY_READ_NO_LOCK ?? '').trim().toLowerCase();
    return flag === 'true' || flag === '1';
  }

  /**
   * The user and wallet rows, read without locking and without creating anything.
   *
   * What it does not do is the point: no INSERT, and no `FOR UPDATE`. A read route that finds no account
   * gets `ACCOUNT_NOT_FOUND` (409) rather than minting one; the account gate creates a row on a user's
   * first authenticated request, before any handler runs.
   *
   * What it changes: a read taken while a charge is in flight can see the balance from before that charge
   * commits, where the locking read would have waited for it. That is the documented behaviour of this
   * flag rather than a surprise: a wallet summary is a snapshot, and a client that wants the number after
   * a charge should read it after the charge answers.
   */
  async _readUserTx(client, { uid }) {
    const safeUid = String(uid || '').trim();
    if (!safeUid) throw new CallEngineError('INVALID_UID', 'معرف المستخدم مطلوب', 400);
    const userRes = await client.query(`SELECT * FROM users WHERE uid = $1`, [safeUid]);
    if (userRes.rowCount === 0) {
      throw new CallEngineError('ACCOUNT_NOT_FOUND', 'لا يوجد حساب لهذا المستخدم، والقراءة لا تنشئ حساباً.', 409);
    }
    const walletRes = await client.query(`SELECT * FROM wallet_accounts WHERE uid = $1`, [safeUid]);
    if (walletRes.rowCount === 0) {
      throw new CallEngineError('WALLET_NOT_FOUND', 'لا توجد محفظة لهذا الحساب، والقراءة لا تنشئ محفظة.', 409);
    }
    return { user: this._mapUser(userRes.rows[0]), wallet: this._mapWallet(walletRes.rows[0]) };
  }

  /**
   * What the treasury actually holds, for a reversal to clamp against.
   *
   * Flag off: the wallet column, read under the row lock the charge still takes. Flag on: the sum of
   * the ledger, because the charge no longer maintains that column.
   */
  async _reversablePlatformRevenueTx(client) {
    const flag = String(this.env?.PLATFORM_REVENUE_SNAPSHOT_ENABLED ?? '').trim().toLowerCase();
    if (flag === 'true' || flag === '1') {
      const { rows } = await client.query(
        `SELECT COALESCE(SUM(delta), 0)::bigint AS held FROM ledger_entries WHERE entry_type = 'PLATFORM_REVENUE'`
      );
      return Number(rows[0].held);
    }
    await this._ensureUserTx(client, { uid: PLATFORM_TREASURY_UID });
    const { rows } = await client.query(
      `SELECT platform_revenue_coins FROM wallet_accounts WHERE uid = $1 FOR UPDATE`,
      [PLATFORM_TREASURY_UID]
    );
    return Number(rows[0]?.platform_revenue_coins || 0);
  }

  /**
   * The reconcile inputs for the treasury total: nothing while the snapshot flag is off, so the pass
   * is the pass it always was; with it on, the materialised total, so the pass compares the cache
   * against the ledger sum it computes for itself rather than folding a stale column in as fact.
   */
  async reconcilePlatformRevenueOptions() {
    const flag = String(this.env?.PLATFORM_REVENUE_SNAPSHOT_ENABLED ?? '').trim().toLowerCase();
    if (!(flag === 'true' || flag === '1')) return {};
    const { rows } = await this.pool.query(`SELECT total_coins FROM platform_revenue_totals WHERE id = 'treasury'`);
    return { platformRevenueFromLedger: true, materialisedPlatformRevenue: rows[0] ? Number(rows[0].total_coins) : null };
  }

  /**
   * Starts the treasury-total pass when PLATFORM_REVENUE_SNAPSHOT_ENABLED is on, and does nothing at
   * all when it is off, so the boot of an unflagged server is the boot it always was.
   */
  _startPlatformRevenueSnapshot() {
    if (this._platformRevenueSnapshot) return true;
    const flag = String(this.env?.PLATFORM_REVENUE_SNAPSHOT_ENABLED ?? '').trim().toLowerCase();
    if (!(flag === 'true' || flag === '1')) return false;
    this._platformRevenueSnapshot = createPlatformRevenueSnapshot({ pool: this.pool, env: this.env });
    return this._platformRevenueSnapshot.start();
  }
}

/**
 * A user row that must already exist, read without creating one.
 *
 * The admin call's reviewer is the authenticated caller, so the row should be there; the ensure
 * that used to read it created one for a uid that was never seen, before a refusal that then threw
 * FORBIDDEN_AGENCY_SCOPE. The target cannot use this - an admin call still creates its target on
 * first touch, which is why that one is resolved by `adminTargetRow` and created in the write
 * phase - but a reviewer is never something this call brings into existence.
 */
// The Postgres half of requireUserRow: the reviewer is the authenticated caller, and a call that
// reads it must not bring it into existence. The twin used _ensureUserTx here, so the same refused
// call answered FORBIDDEN_AGENCY_SCOPE on this store and wrote a users row that only the rollback
// took back - a refusal that depends on a rollback is not the same thing as a refusal.
async function requireUserRowTx(client, uid) {
  const safeUid = String(uid || '').trim();
  if (!safeUid) throw new CallEngineError('INVALID_UID', 'معرف المستخدم مطلوب', 400);
  const res = await client.query(`SELECT * FROM users WHERE uid = $1`, [safeUid]);
  if (res.rowCount === 0) throw new CallEngineError('USER_NOT_FOUND', 'لا يوجد حساب بهذا المعرّف.', 404);
  return res.rows[0];
}
