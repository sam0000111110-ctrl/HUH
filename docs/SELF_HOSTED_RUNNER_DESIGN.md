# Local CI runner for HUH: current state and safe design

Status: design only. Nothing in this PR changes CI. Sam has not yet confirmed he wants it switched on.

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
2. No automatic fallback when the PC is off. With the variable at `1`, jobs wait in the queue (docs/local-ci.md says up to about 24 hours). Today the fallback is manual: set the variable back to `0`. A scheduled check that flips it automatically needs a workflow with permission to write repository variables, which means another token. Not designed in yet.
3. "Only my own PRs and pushes": the current expression allows any same-repo pull request. With a public repo, only collaborators can open those, so this holds as long as collaborator access stays limited. Keep "Require approval for all external contributors" enabled in Settings, Actions, General. I did not verify that setting (the API token may not read it).
4. A runner inside a container still runs workflow code from the branch. Anyone who can push a branch to the repo can run code on the PC. Keep the collaborator list to Sam only.

## Recommendation

Leave `HUH_USE_LOCAL_RUNNER=0` until Sam answers. If he wants it: use a typed registration token, keep fork/Dependabot/manual on GitHub-hosted, and keep the manual fallback of flipping the variable to `0`. Do not mount any host path, the keystore, or any other project's volumes.
