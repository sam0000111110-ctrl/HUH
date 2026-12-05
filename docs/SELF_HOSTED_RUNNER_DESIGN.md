# Local CI runner for HUH: current state and safe design

Status: Sam said yes (2026-12-05). The runner image and compose already existed; this change adds the automatic GitHub-hosted fallback (`.github/workflows/ci-fallback.yml`) and ordered setup steps in `docs/local-ci.md`. The switch stays off (`HUH_USE_LOCAL_RUNNER=0`) until Sam registers the runner and flips it himself.

## Facts first (checked 2026-12-05 against the GitHub API and the repo)

- HUH is a public repository, so GitHub-hosted Actions minutes are free. A local runner saves no money. Its benefits are speed (warm Gradle cache) and keeping CI load off GitHub.
- A runner already exists. `runner/` holds a Dockerfile, a compose file and `start-runner.sh`, and `docs/local-ci.md` explains setup. GitHub lists one registered runner, `huh-wsl-runner`, status online and idle.
- The repository variable `HUH_USE_LOCAL_RUNNER` is `0`, so every job currently runs on GitHub-hosted `ubuntu-latest`. Setting it to `1` sends jobs to the local runner.
- `.github/workflows/ci.yml` already sends these to GitHub-hosted runners even when the variable is `1`: manual runs, Dependabot, and pull requests from forks. The `CI gate` job always runs on `ubuntu-latest`.

## What the existing setup already satisfies

| Safety requirement | State |
| --- | --- |
| Ephemeral: one job per container, then a fresh one | Yes (start-runner.sh, restart policy) |
| CPU and memory limits | Yes: 4 CPUs, 8 GB |
| Isolated from other projects | Own compose project `huh-ci`, own network `huh-ci-net`, own named volumes. No reference to oozox or classify-app anywhere in `runner/` |
| No host folders, no Docker socket, capabilities dropped | Yes: no host mounts, `cap_drop: ALL`, `no-new-privileges` |
| Keystore never available | No keystore is mounted. CI builds unsigned. Never add `keystore.properties` or secrets to the runner |
| Fork pull requests never reach the PC | Yes, by the `runs-on` expression |
| `CI gate` still required | Yes, it runs on GitHub-hosted and reads all job results |

## Gaps against Sam's rules

1. Registration uses a fine-grained token with Administration read/write on the repo, stored in `runner/.env` on his PC. That token can change repo settings, so it is stronger than a one-hour registration token. Safer: he types a fresh registration token (valid one hour) for each start, or stores the PAT in a Docker secret with a short expiry. Decision for Sam.
2. Fallback when the PC is off: added in `ci-fallback.yml`. Every 10 minutes, on GitHub-hosted, it looks for CI jobs that asked for the self-hosted runner and have waited over 10 minutes, cancels that run and dispatches the same CI on GitHub-hosted for the branch. It uses the built-in token only. NOT tested end to end: it only matters once the variable is `1`, and the first real test is turning the runner off during a PR. A cancelled run stays in the PR's check list next to the new one; how GitHub weighs them for a required check was not verified, so read the latest `CI gate` conclusion.
3. "Only my own PRs and pushes": the current expression allows any same-repo pull request. With a public repo, only collaborators can open those, so this holds as long as collaborator access stays limited. Keep "Require approval for all external contributors" enabled in Settings, Actions, General. I did not verify that setting (the API token may not read it).
4. A runner inside a container still runs workflow code from the branch. Anyone who can push a branch to the repo can run code on the PC. Keep the collaborator list to Sam only.

## Recommendation

Leave `HUH_USE_LOCAL_RUNNER=0` until Sam answers. If he wants it: use a typed registration token, keep fork/Dependabot/manual on GitHub-hosted, and keep the manual fallback of flipping the variable to `0`. Do not mount any host path, the keystore, or any other project's volumes.

## The scheduled fallback is unproven; the manual dispatch is the supported path

`ci-fallback.yml` is active, but GitHub has never fired its schedule: on 2026-12-05 at 03:56Z the workflow had been registered for 47 minutes on a `*/10` cron with zero scheduled runs. GitHub does not promise cron promptness, and a job that has already waited ten minutes cannot depend on it, so treat the schedule as best-effort only.

What is proven (2026-12-05, on a throwaway branch that was deleted afterwards):

- the job runs on `workflow_dispatch` without needing `HUH_USE_LOCAL_RUNNER=1`, and `dry_run` defaults to true, so a dispatch reports what it would move and changes nothing;
- a real dispatch cancelled a run whose self-hosted job had been queued past the threshold (run 47475800470) and re-dispatched it; the new run came back on `ubuntu-latest` and passed on the same commit (run 47475869199).

So keep `HUH_USE_LOCAL_RUNNER=0` permanently, and flip it to `1` only for a deliberate on-PC run. When it is flipped, trigger the watchdog by hand with `gh workflow run ci-fallback.yml -f dry_run=false` rather than waiting for the cron.
