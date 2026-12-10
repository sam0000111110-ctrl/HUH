// One place that answers "is there a Postgres to test against, and if there is not, what did this
// file's green actually cover?"
//
// The variable is AUDIT_PG_URL in CI, but a local run usually has DATABASE_URL, and a file that
// gates on AUDIT_PG_URL alone skips its Postgres cases silently in that case: the file reports
// green while its Postgres half never ran. That is how accessRevokeConvergence passed locally and
// failed the postgres-money job on #904.
//
// It skips rather than fails when neither variable is set, because the backend job in CI runs with
// no database at all and failing there would turn every non-Postgres job red. The loudness is in the
// reason string: it names both variables and says what a green run without them means.
export function pgTestUrl() {
  return process.env.AUDIT_PG_URL || process.env.DATABASE_URL || '';
}

export function pgSkipReason() {
  if (pgTestUrl()) return false;
  return 'no Postgres configured: set AUDIT_PG_URL (or DATABASE_URL). Without one these cases skip, so this file reads green while its Postgres half never ran.';
}
