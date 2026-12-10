// The postgres-money job runs every file against one PostgreSQL, serially, and a catalog replace is
// destructive: giftCatalogReplaceGuard drops gift_car and gift_heart to prove that every id missing
// from a new list is deleted. Nothing put them back, so a later file that bought a gift got
// UNKNOWN_GIFT_ID depending on which file ran first. That is how streamGiftTotals.test.js passed on
// its own and failed in the job.
//
// Two halves, and both are needed:
//
// - A file that drops gifts puts the shipped list back when it is done, so the database it leaves
//   behind is the one the migrations created.
// - A file that needs the shipped prices asks for them at the start rather than inheriting whatever
//   it finds. Its own case then depends on the catalog it names, which is also what makes a parity
//   claim against the memory store mean anything: the memory store prices from this same list.
import { DEFAULT_GIFT_CATALOG } from '../../src/gifts.js';

export const SHIPPED_GIFT_IDS = DEFAULT_GIFT_CATALOG.map((g) => g.giftId);

/** Put the catalog the migrations seed back, whatever a previous file in this job left. */
export async function restoreShippedGiftCatalog(store, actorUid = 'test_restore_shipped_catalog') {
  await store.replaceGiftCatalog(DEFAULT_GIFT_CATALOG, { actorUid });
}

// What a green job does and does not prove about this: the parity test in streamGiftTotals also sets
// the catalog at its start, so the job would be green even if the restore in
// giftCatalogReplaceGuard were deleted. CI proves the guard's cases and the parity case pass in the
// order the job runs them, which is the thing that was broken. The restore itself is proved on one
// database by hand: run the guard, query gift_catalog and see the shipped six, then run the parity
// test behind it. Remove either half and the same sequence leaves four ids and the parity test dies
// on gift_heart.
