# Local Devin CLI through native ACP

Provider ID: `devin`. Connection service: **0.30.183+**.

This adapter runs the user's installed Devin CLI locally. It does not create
Devin Cloud tasks, install another copy, migrate credentials, or change native
model/permission defaults. Update Devin itself using its native updater.

## Setup

1. Install the official CLI on the machine connected to AgentFleets:
   <https://docs.devin.ai/cli/index> (Linux, macOS, Windows).
2. In the host terminal run `devin auth login`, then `devin auth status`.
   For SSH-only hosts the native login command supports
   `--force-manual-token-flow`; credentials stay on the host.
3. Update the connection service and explicitly **check again / refresh the
   project catalog**. A failed background probe stays paused until this action.
4. Select **Devin CLI**, open a discovered local project/session or create one,
   and take control. Native model/mode choices are available after creation or
   takeover, without sending a model prompt first.

The executable is detected in PATH and common native install directories.
The verified launch command is:

```sh
devin acp --process-model in-process
```

The process mode keeps lifecycle ownership with the connection service instead
of starting a shared daemon during discovery. `ACP_BACKEND`, when inherited from
Devin Desktop, is removed only from the child environment so the native CLI uses
its own login. No credential values are read, copied, or reported by this adapter.

## Behavior and traffic

- `initialize` negotiates ACP 1 using the actual `agentfleets` client identity.
  No unsupported filesystem/terminal callbacks or another editor's identity are
  advertised. Devin performs its native filesystem and command operations.
- Successful `auth status` checks are coalesced and cached for five minutes.
  Failed authentication/protocol/catalog checks pause background probes. An
  explicit rescan or user operation can retry; no model request is used to test
  readiness. A successful handshake alone does not prove login.
- Discovery uses bounded `session/list` metadata (at most 20 pages), never
  `session/new`, `session/load`, or `session/prompt` for every listed session.
- Taking control uses the original `session/load` ID and cwd. Concurrent loads
  are coalesced; history is cached while the owned connection remains alive.
- Each explicitly submitted turn sends one `session/prompt`. No prompt replay
  occurs after timeout/disconnect or during recovery. Transport delivery uses
  the existing durable command deduplication.
- Models and modes come from native `configOptions`; opaque model IDs are never
  replaced with Codex/Claude catalogs. Changes are applied and confirmed before
  the next prompt. Model changes clear dependent saved overrides in the UI.
- Permissions follow native rules. Standard ACP permission requests reach the
  existing one-time approve/deny UI. No bypass flags are added at startup.
- Text, native streamed tools/thoughts/plans, cancellation and advertised images
  use the existing bounded ACP pipeline. Usage is shown only when returned by
  the native protocol; there is no inferred quota or synthetic usage probe.
- External native processes remain subject to the existing conservative ACP
  ownership check; another live Devin CLI may require exiting before takeover.
  Proven descendants of the owned ACP process are not treated as external.

## Verified scope and limits

Official Linux x64 CLI **3000.13.4** (`d9a56503ce88`), downloaded from the official
manifest and SHA-256 verified, was probed in isolated XDG data/config/cache
folders on 2026-11-17. No login or `session/prompt` was performed.

Observed: ACP 1 handshake, `loadSession`, session listing, image support,
`devin-browser` authentication method, and native model/mode config shape.
Unauthenticated `session/new` can succeed while returning **zero model choices**;
the adapter treats this as unavailable, not as a usable model catalog. An empty
probe session was created only inside the isolated test directory, not a user
project. The development binary is not bundled into AgentFleets artifacts.

Synthetic protocol tests cover create/load, exact native IDs, model confirmation,
permission approval, image capability gating, cancellation, no task replay,
auth caching, and failure latching. SQLite and disposable PostgreSQL tests cover
provider persistence and isolated preferences. Authenticated end-to-end model
execution and Windows/macOS binaries still require verification with a logged-in
host; protocol documentation is not evidence that those tasks have passed.

This version does not expose Devin Cloud, vendor-specific mid-turn interjection,
cloud Playbooks/Knowledge/Secrets, native file attachments, or unsupported client
extensions. It does not claim ACP history item IDs remain stable after reload.

## Sources

- <https://docs.devin.ai/cli/reference/commands#devin-acp>
- <https://docs.devin.ai/cli/acp/zed>
- <https://docs.devin.ai/cli/acp/jetbrains>
- <https://static.devin.ai/cli/current/manifest.json>
