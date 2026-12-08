/**
 * Writes the moderation clearance document for paid chat images that were uploaded before the gate
 * existed.
 *
 * `POST /api/paid-media/unlock` refuses an image with no clearance document while
 * CHAT_MEDIA_MODERATION_ENABLED is on, so turning the flag on with inventory already present would
 * make every existing paid image unsellable. The documented launch rule is that the flag may only
 * be turned on while the `paid_media/` inventory is empty. This script exists so that rule is not
 * the only protection: it scores each listed upload through the same `verifyChatMediaUpload` the
 * upload route uses and writes the same document.
 *
 * The inventory comes from a file rather than from a collection-group walk of this script's own
 * making, because the operator's inventory query is the thing that has to be right: a walk that
 * silently returns nothing looks exactly like an empty inventory, and this is the pass that decides
 * what is for sale. Export the protected documents whose `mediaStoragePath` starts with
 * `paid_media/` (Firestore console, collection group `protected`), and pass their paths:
 *
 *   node scripts/backfillPaidMediaClearance.mjs --inventory inventory.json --dry-run
 *   node scripts/backfillPaidMediaClearance.mjs --inventory inventory.json
 *
 * `inventory.json` is a JSON array of document paths, `private_chats/{chatId}/protected/{messageId}`,
 * or of objects `{ chatId, messageId }`. Safe to run more than once: an image that is already
 * cleared is skipped, and scoring the same bytes again produces the same verdict.
 */
import { readFile } from 'node:fs/promises';
import { createLedgerStore } from '../src/ledgerStore.js';
import { FirebaseAdminBridge } from '../src/firebaseAdminBridge.js';
import { ModerationService } from '../src/moderationService.js';
import { verifyChatMediaUpload, isChatMediaCleared } from '../src/chatMediaClearance.js';

const PATH_PATTERN = /^private_chats\/([^/]+)\/protected\/([^/]+)$/;

function argValue(flag) {
  const index = process.argv.indexOf(flag);
  return index >= 0 ? process.argv[index + 1] : null;
}

function normaliseEntry(entry) {
  if (typeof entry === 'string') {
    const match = PATH_PATTERN.exec(entry.trim());
    return match ? { chatId: match[1], messageId: match[2] } : null;
  }
  if (entry && typeof entry === 'object' && entry.chatId && entry.messageId) {
    return { chatId: String(entry.chatId), messageId: String(entry.messageId) };
  }
  return null;
}

async function main() {
  const inventoryPath = argValue('--inventory');
  if (!inventoryPath) {
    console.error('Usage: node scripts/backfillPaidMediaClearance.mjs --inventory inventory.json [--dry-run]');
    process.exit(2);
  }
  const dryRun = process.argv.includes('--dry-run');
  const raw = JSON.parse(await readFile(inventoryPath, 'utf8'));
  const entries = (Array.isArray(raw) ? raw : raw.documents || raw.paths || [])
    .map(normaliseEntry)
    .filter(Boolean);

  const adminBridge = new FirebaseAdminBridge({ env: process.env });
  const ledger = await createLedgerStore(process.env);
  const modService = new ModerationService({ env: process.env });
  const bucket = typeof adminBridge.getStorageBucket === 'function' ? adminBridge.getStorageBucket() : '';
  const signer = typeof adminBridge.getStorageSigner === 'function' ? adminBridge.getStorageSigner() : null;

  const summary = {
    mode: ledger.mode,
    dryRun,
    listed: Array.isArray(raw) ? raw.length : entries.length,
    seen: 0,
    alreadyCleared: 0,
    cleared: 0,
    blocked: 0,
    refused: 0,
    failed: 0,
    failures: []
  };

  for (const { chatId, messageId } of entries) {
    summary.seen += 1;
    try {
      if (await isChatMediaCleared({ adminBridge, chatId, messageId })) {
        summary.alreadyCleared += 1;
        continue;
      }
      const protectedDoc = await adminBridge.getDocument({ path: `private_chats/${chatId}/protected/${messageId}` });
      if (!protectedDoc?.exists) {
        summary.failed += 1;
        if (summary.failures.length < 20) summary.failures.push({ chatId, messageId, reason: 'PROTECTED_NOT_FOUND' });
        continue;
      }
      const fields = protectedDoc.fields || {};
      if (dryRun) {
        // The score itself is what a dry run cannot do without spending the moderation budget, so
        // a dry run reports the work, not the verdicts.
        summary.refused += 1;
        if (summary.failures.length < 20) {
          summary.failures.push({ chatId, messageId, reason: 'DRY_RUN_WOULD_SCORE', objectPath: String(fields.mediaStoragePath || '') });
        }
        continue;
      }
      const result = await verifyChatMediaUpload({
        modService,
        ledger,
        adminBridge,
        fetchImpl: globalThis.fetch,
        chatId,
        messageId,
        fields,
        bucket,
        signer,
        sellerUid: String(fields.senderId || '')
      });
      if (result.cleared) {
        summary.cleared += 1;
      } else if (result.code === 'CHAT_MEDIA_MODERATION_BLOCKED') {
        summary.blocked += 1;
      } else {
        summary.refused += 1;
        if (summary.failures.length < 20) summary.failures.push({ chatId, messageId, reason: result.code || 'REFUSED' });
      }
    } catch (err) {
      summary.failed += 1;
      if (summary.failures.length < 20) summary.failures.push({ chatId, messageId, reason: String(err?.message || err) });
    }
  }

  console.log(JSON.stringify(summary, null, 2));
  if (ledger.pool && typeof ledger.pool.end === 'function') await ledger.pool.end();
}

main().catch((err) => {
  console.error(String(err?.stack || err));
  process.exit(1);
});
