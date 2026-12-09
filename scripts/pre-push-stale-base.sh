#!/usr/bin/env bash
# Refuse to push from a branch that does not contain origin/main.
#
# Twice in one night a force-push went out from a branch cut before another agent's merge. The
# branch then carried a tree that lacked the newer commits, and merged it would have reverted them -
# the only warning is someone else's files showing up in `git diff --stat origin/main`, which is
# exactly the check a person skips when they are in a hurry.
#
# Usage, before any push and especially before a force-push:
#
#   scripts/pre-push-stale-base.sh
#
# Exits 0 when origin/main is an ancestor of HEAD, 1 with the missing commits named when it is not.
# Nothing else: it does not rebase, build, or install a hook.
set -euo pipefail

git fetch --quiet origin main

if git merge-base --is-ancestor origin/main HEAD; then
  echo "ok: origin/main is an ancestor of HEAD"
  exit 0
fi

echo "REFUSED: origin/main is not an ancestor of HEAD." >&2
echo "Rebase onto origin/main before pushing - this branch is missing:" >&2
git log --oneline HEAD..origin/main | sed 's/^/  /' >&2
exit 1
