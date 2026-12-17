// The account naming scheme shared by the seeder and the load client.
//
// Both sides have to agree on it or the load client authenticates as accounts that do not exist,
// and `_ensureUserTx` quietly creates them one by one - a load test that spends its first seconds
// inserting users is measuring something else.

export const SEED_UID_PREFIX = 'load_u';

/** `load_u000123` for 123. Fixed width, so the ordering of the strings is the ordering of the ids. */
export function seedUid(index) {
  return `${SEED_UID_PREFIX}${String(index).padStart(6, '0')}`;
}

/** True when a uid was made by the seeder. Used to scope every cleanup query to our own rows. */
export function isSeedUid(uid) {
  return typeof uid === 'string' && uid.startsWith(SEED_UID_PREFIX);
}

/**
 * A deterministic PRNG (mulberry32).
 *
 * The seed and the client both need "random-looking but the same every run": a seed whose row
 * distribution changes between runs makes two measurements of the same code incomparable, which is
 * the whole point of putting the harness in the repository.
 */
export function seededRandom(seed = 0x9e3779b9) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
