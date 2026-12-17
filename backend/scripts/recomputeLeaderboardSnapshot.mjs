#!/usr/bin/env node
/**
 * One leaderboard snapshot pass, from the command line.
 *
 * The server runs this on its own interval when LEADERBOARD_SNAPSHOT_ENABLED is on. This script is
 * for the two cases the timer does not cover: filling the table before a deploy that turns the flag
 * on, so the first request does not wait for the boot pass, and running one pass by hand to see what
 * it costs.
 *
 * It is the same function the timer calls, including the advisory lock, so running it while the
 * server is mid-pass is safe: one of the two skips.
 *
 * Usage:
 *   DATABASE_URL=postgres://... node scripts/recomputeLeaderboardSnapshot.mjs
 */
import pg from 'pg';
import { buildPostgresSsl } from '../src/postgresSsl.js';
import { recomputeLeaderboardSnapshot } from '../src/leaderboardSnapshot.js';

const { Pool } = pg;

async function main() {
  if (!process.env.DATABASE_URL) {
    console.error('DATABASE_URL is required to recompute the leaderboard snapshot.');
    process.exitCode = 1;
    return;
  }
  const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    ssl: buildPostgresSsl(process.env),
    max: 1
  });
  try {
    const result = await recomputeLeaderboardSnapshot({ pool });
    console.log(JSON.stringify({ ok: true, ...result }, null, 2));
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error('Snapshot failed:', err?.message || err);
  process.exitCode = 1;
});
