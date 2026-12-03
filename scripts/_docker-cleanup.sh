# Sourced by ci-local.sh and build-release.sh.
# prune_new_dangling BEFORE removes ONLY dangling images that appeared after
# the BEFORE snapshot was taken (i.e. layers our own rebuild orphaned this
# run). It never touches tagged images, named volumes, or anything another
# project created.
prune_new_dangling() {
  local before="$1" after
  after="$(docker images -f dangling=true -q | sort -u)"
  comm -13 <(printf '%s\n' "$before") <(printf '%s\n' "$after") \
    | xargs -r docker rmi >/dev/null 2>&1 || true
}
