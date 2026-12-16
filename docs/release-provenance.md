# Release provenance across worktrees

A worktree protects source edits from another worktree. It does not protect a shared production deployment. A web-only Docker build replaces the entire web bundle, even when it inherits the live backend image.

## Supported path

1. Commit the task, integrate the latest `main`, run relevant tests, and merge into `main`. Resolve integration issues before building.
2. In the canonical main worktree, run:

   ```sh
   python3 packaging/prepare-panel-release.py --mode web
   # Or --mode control-plane for backend + web, --mode full for a full application build.
   ```

   This requires a completely clean main worktree (including untracked files), exports the exact full commit with `git archive` into a temporary build directory, pins the current live image, and writes a receipt only after a successful build and recheck. Ignored local secrets and generated files never enter the archive. The receipt binds the source SHA/tree, base image, build mode and resulting immutable image digest. Full builds preserve the pinned live image’s versioned downloads, reject conflicting immutable filenames, and replace only the two mutable manifests (`manifest.json` and `codex-manifest.json`). Application changes outside the chosen build mode are rejected. For a paired release, `--with-identity` builds both services from that same archive and records both immutable images and live base images. Publish the pair through the initial engine cutover or the PostgreSQL identity workflow below.

3. Publish the printed image tag/digest from the same canonical worktree:

   ```sh
   python3 packaging/deploy-control-plane.py --database /actual/volume/control-plane.sqlite \
     --image agentfleet:prepared-PRINTED-TAG --wait-seconds 60
   ```

   Under the existing database publication lock, the publisher validates the receipt, exact main HEAD, full source SHA in the image, live source ancestry, build mode and live base image. It repeats validation after calls/SSH streams drain and database backup finishes, immediately before retagging/recreation. Another successful deployment or main change makes an older build stale. Rebuild rather than relabel or retry the old build. Contending publishers fail the lock and can retry later; they cannot switch concurrently through this entrypoint.

The receipts live in `$(git rev-parse --git-common-dir)/agentfleet-releases/images/`, shared by every worktree. Receipt files are immutable once written. Keep this directory when backing up the repository. Missing or corrupted records block publication rather than guessing from a short build string. Existing voice/SSH fences, backups, readiness and public installer verification remain mandatory.

## Existing worktrees and the canonical entrypoint

Run `python3 packaging/install-release-entrypoints.py` from canonical main after merging this workflow. It installs small forwarding entrypoints in other registered worktrees (including old branches predating the publisher), and a local `AGENTS.md` deployment note where missing. Existing clean historical publisher/preparer files are backed up under the shared registry before replacement. Modified entrypoint files and existing non-managed notes are not overwritten; the installer reports them and fails for manual reconciliation. Application source, branches and other uncommitted work are not modified. New worktrees from current main already contain the rule and fail closed if publication is attempted outside main.

A forwarding file is a **local operational modification**, not a change to merge from an old task branch. Leave it in place, or update that worktree to current main. Removing/resetting it removes that compatibility protection.

## One-time legacy reconciliation

A live image previously built from uncommitted overlays has no truthful clean-build receipt. First identify every overlay, commit and integrate all its application source into main, and verify the resulting source against the running application/artifacts. Save reviewed JSON containing `source` (full main SHA), `image` (exact live Docker digest), `reconciliation` and `verification` evidence. Then run:

```sh
python3 packaging/adopt-live-release.py --expected-image sha256:EXACT_DIGEST --evidence /private/reconciliation.json
```

Adoption records an explicitly **reconciled legacy baseline**, not a claim that the old image was built from a clean commit. It is available only before any baseline or build receipt exists. It does not rebuild, retag, restart, change the database or grant a candidate permission to publish. The first normal release must still be built from clean main and pass every check. Do not delete the registry to re-enable adoption. Incomplete reconciliation means publication stays blocked.

## Recovery and boundary

There is intentionally no `--force`, automatic rollback, or arbitrary baseline reset. For a normal application rollback, revert the unwanted commits on main, test, and build a new descendant release. A failed switch can retain the existing admission fence; follow `voice-safe-deployment.md`. An unknown out-of-band live image must be investigated, not blessed by changing its version string.

These are enforced checks in the supported tooling, not protection from an administrator who can edit the receipt store or invoke Docker directly. Root/Docker-equivalent sessions can bypass scripts, reset old worktrees, or use old copied scripts. To make bypass technically impossible, run a dedicated deployment service under a separate identity, remove Docker/socket and receipt-store write access from development Agents, and admit releases through that service. Do not claim that AGENTS.md or local forwarding wrappers provide that permission boundary.

## PostgreSQL publications after engine cutover

Once the live control plane already uses PostgreSQL, the **same canonical publisher** accepts `--postgres-config /private/publication.json` instead of `--database`. Install `packaging/requirements-postgres.txt` in the publisher's Python environment. The mode-0600 JSON contains `url`, `schema`, `backupDirectory`, and `databaseIdentity` copied from the verified live `/ready` response. `pgDump` can select a host `pg_dump` executable; alternatively `dumpContainer` names the existing PostgreSQL container. Use a client version compatible with the server. Passwords go through the process environment or container stdin, never command-line arguments.

This backend holds a database advisory publication lock, creates the durable voice admission fence under the same writer lock as application transactions, and waits for both voice kinds and SSH relay streams. It verifies that live readiness observes the exact newly acquired fence, backs up the application schema to a private custom-format `pg_dump`, and rechecks provenance and database identity before switching. The new readiness must report the same database and fence before admission reopens. Only matching `control-plane.postgres.predeploy-<32 hex>.dump` backups are pruned. Restore a dump into an empty, separate database and verify contents before relying on it for recovery.

`--check` and `--release` support the PostgreSQL config as well. A PostgreSQL config against a live SQLite service is rejected: initial engine migration needs a coordinated panel/identity maintenance window and final snapshots after **all** writers stop. Voice admission fencing alone does not stop history synchronization, authentication or scheduled-task writes. This publication option is not an initial engine-cutover command or permission to bypass the clean-main/build-receipt workflow. The existing host-migration workflow continues to require SQLite.

## Initial SQLite-to-PostgreSQL cutover

The initial cutover also runs through the canonical `deploy-control-plane.py`. Prepare with `--mode control-plane --with-identity`. Provision separate empty PostgreSQL databases owned by ordinary application roles; keep the URLs in mode-0600 files and use a mode-0700 working directory outside tracked source. Both application containers must be able to join the existing database network. The supported initial layout uses the canonical Compose file without an existing `COMPOSE_FILE` override; reconcile other layouts first.

The private engine inventory contains `directory`, `schema`, `postgresNetwork`, `postgresContainer`, `controlConnection` and `identityConnection` (host connection-file paths), `controlRuntimeConnection` (a connection-file path for the container network), and `identityRuntimeUrl`. Optional `controllerSession` and `controllerWorktree` identify only the on-host migration controller whose own work survives reconnection. Other running/approval-waiting sessions and pending commands are never excluded. No user passwords belong in command arguments or Git.

```sh
python3 packaging/deploy-control-plane.py --database /actual/control-plane.sqlite \
  --image PRINTED_PREPARED_IMAGE --engine-config /private/engine.json --engine-phase check
python3 packaging/deploy-control-plane.py --database /actual/control-plane.sqlite \
  --image PRINTED_PREPARED_IMAGE --engine-config /private/engine.json --engine-phase cutover
```

Active work returns exit 75 without stopping services or installing a fence. The cutover repeats the task/voice/SSH checks under a SQLite writer lock before stopping both source services, closing the check/stop race. It snapshots both databases, preserves encryption keys and identity secrets, imports and verifies every application record using the prepared images, writes a PostgreSQL backup, and rechecks both image receipts. A private Compose override adds the database network and pins the identity image; the existing volumes remain mounted. The canonical environment switches atomically. Both services must report the prepared commit and PostgreSQL readiness before public installer verification and voice-admission reopening.

Every phase is recorded in `cutover.json`. A failure leaves the sources stopped and admission fenced. `--engine-phase abort-before-traffic` can explicitly restart the unchanged original containers only before either new service was started, with an unchanged or recognized cutover environment. Once `trafficAttempted` is recorded, no SQLite rollback is allowed. Repair PostgreSQL or reconcile its new writes. The shared `database-owner.json` marker prevents normal publishers from reopening retired SQLite files; use the generated `publication.json` for future panel releases. Never clear the journal or owner marker to bypass a failed check.

## Paired identity publication on PostgreSQL

For an existing PostgreSQL deployment, prepare with `--mode control-plane
--with-identity` and publish with `--postgres-config /private/publication.json
--image PREPARED_TAG --with-identity --wait-seconds 60`. This is limited to
`accounts/email.py` and its tests since the live identity commit.

For schema maintenance, review the full identity diff, then rehearse upgrading
the live identity build to the prepared build on an isolated PostgreSQL
database. Pass each reviewed pending Django migration in order as
`--identity-migration app.migration_name` alongside `--with-identity`.
The prepared image checks the actual pending sequence in PostgreSQL read-only
mode before fencing and again after backups. This mode permits only forward,
atomic migrations that add fields or create models. The identity entrypoint
applies them during recreation before serving requests. Identity may be briefly
unavailable during startup. A failed switch may have applied schema changes, so
inspect both services and the migration history before reopening admission.

The canonical publisher validates both receipts and live base images, drains voice
and SSH streams under the shared fence, backs up both databases and the private
Compose environment, preserves the database URL and authentication secrets, and
persists an immutable identity-image Compose override for future panel releases.
It reopens admission only after both services report the prepared commit and
PostgreSQL readiness. Failure during switching retains the fence; inspect both
services before explicit recovery. Never manually retag or restart to bypass it.
