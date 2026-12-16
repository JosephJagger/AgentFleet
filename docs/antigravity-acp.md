# Antigravity through official ACP

AgentFleets provider ID: `antigravity`. Host connection service: **0.30.178+**.
The host launches `agy acp` and identifies the client honestly as `agentfleets`.
It does not launch the IDE, reuse Gemini API keys, impersonate supported IDEs,
start OAuth automatically, or alter native global configuration.

## Sign in later

1. Install the official [Antigravity CLI](https://antigravity.google/docs/cli/quickstart/)
   on each host you want to use, under the same OS account as the connection service.
   Confirm `agy --version` works. ACP is available from CLI 1.5.0;
   1.5.4 or newer includes fixes for saving sessions when the backend is still working.
2. When ready, run `agy acp --login` on that host. Choose the Google account with
   the subscription. This is a user-run command; AgentFleets never starts it in the background.
3. In host settings, open agent version management and click **重新扫描** beside
   Antigravity. This is an explicit, bounded discovery attempt, including after auth failures.
4. Choose **Antigravity** and create a panel session. With connection service
   0.30.189 or later, choose a model in session settings before sending the first message.
   Host discovery caches the native `agy models` listing for 30 minutes. An explicit
   rescan refreshes it. Once ACP opens the session, its configuration options take
   precedence. For a session started in a terminal, take control to load its history
   and settings. The host confirms selected options before sending the prompt.

Personal Google AI Pro authentication is separate from API-key billing. Available
models and quota come from the signed-in account. Third-party models restricted by
Google to particular IDE clients are not unlocked or imitated here.

## Implemented boundary

- Native executable detection, provider identity, discovery, new session, history load,
  session restoration, text streaming, tool activity, permission prompts and cancellation.
- `session/load` replays history. Writers use `session/resume` without replay when supported.
- Standard native `configOptions` provide model/thinking selectors; selections are stored
  per workspace/session and confirmed through `session/set_config_option` before prompt dispatch.
  A stale or unconfirmed choice prevents that prompt from being sent.
- On Linux with Agent 0.30.213 and Antigravity CLI 1.5.18 or later, a session can
  disable the terminal sandbox for its next turn. The host launches `agy acp
  --sandbox=false` and resets native `auto` mode to `default` because Auto enables
  sandboxing, while still allowing `default`, `accept-edits`, and `plan` task modes.
  Host settings that explicitly enable the sandbox take precedence. The native
  permission rules still apply. Restoring inheritance reopens the same native
  session with the usual launch arguments. On Agent 0.30.215 or later, users can
  also enable the panel's five-second approval for that session. The connector
  resets `auto` to `default` when needed and tags eligible active-turn requests in
  `default` and `accept-edits` modes that offer native `allow_once` (`plan` remains
  manual review). Terminal commands, verified ordinary file edits and reads within
  the project, and tracked ordinary file reads in a linked worktree of the same
  Git repository qualify. Outside the registered project, a linked branch worktree
  supports edits to existing tracked files and native creation of new, non-ignored
  files, including under new subdirectories. Each target in a batch must qualify
  in the same worktree. Detached worktrees, the main checkout, existing untracked
  files, and native delete or move requests use manual review. The connector checks
  the paths, file existence, and linked branch again before replying.
  Protected paths, unrelated directories, other tool types, and permissions after
  the managed turn ends use manual review. The panel rechecks the saved opt-in
  before deciding or redelivering. Disabling the sandbox alone uses manual review.
- Image input is enabled only if the host's ACP handshake advertises image support.
  Existing panel image size and transfer protections apply.
- In **Execution permissions**, Linux Agent 0.30.227+ exposes four Antigravity
  presets. **Inherit** removes the panel override. Host rules continue to apply.

  | Preset | Terminal sandbox | Default handling of commands |
  | --- | --- | --- |
  | Request Review | Off | Ask before execution |
  | Default | On | Allow inside the sandbox, ask before running outside |
  | Auto | On | Native risk evaluation outside the sandbox, followed by the existing panel five-second approval flow for eligible requests |
  | Turbo | Off | Native always-proceed policy |

  The host reports sandbox availability separately from the native Auto choice.
  ACP must advertise Auto for the account and session before it can be selected.
  Request Review and Default run with an owner-only CLI settings directory for
  the writer. The host derives its settings from the user's native settings,
  selects `request-review` or `proceed-in-sandbox`, and passes `--cli_dir_name`
  to ACP. The native conversation store, login and cache stay on the host.
  Changes to the source settings reopen the writer before the next turn.
  Turbo uses the ACP `--dangerously-skip-permissions` flag. See Google's
  [preset table](https://antigravity.google/docs/sandbox) and
  [CLI permissions](https://antigravity.google/docs/permissions?tab=cli).
- The model picker lists each native `Orchestrator (…)` variant alongside the
  other models in host order and saves its exact ID. The desktop app also
  supports planner-specific effort and role choices on eligible accounts.
  On the tested ACP 1.5.22 session the planner choices were Neon, Carbon and
  Argon, and switching to Orchestrator removed the standalone thinking option.
  A standalone Claude model in the catalog does not grant it a planner role.
  See [Google's model documentation](https://antigravity.google/docs/models).
- Agent 0.30.193 supports text steering for Antigravity ACP 1.5.x and later 1.x
  releases. The panel sends a second `session/prompt` on the active connection.
  On 1.5.11 the original RPC returned `end_turn` at handoff and the second
  returned `cancelled` after an explicit cancel in an isolated offline probe.
  Both requests belong to the same Fleet turn. Queue sends after the turn ends.
  Agent 0.30.195 also sends images in the active prompt when the session
  advertises image input. An isolated 1.5.12 CLI test confirmed that a second
  prompt delivered both the new text and the original PNG bytes to a local
  model endpoint. Older connectors can queue the message with its images. File attachments and native question forms are not
  advertised. Google's documented question fallback is normal chat.
- Existing ACP native-writer ownership checks apply; this integration does not change
  unrelated Codex, Claude or other provider behavior.

## Traffic and failure handling

No model calls are used to detect or list sessions. Native requests have bounded deadlines.
An Antigravity discovery/authentication failure pauses further background ACP launches until
an explicit rescan (or connection-service restart). Opening host settings does not start login
or install another CLI. Existing active session processes are retained during a rescan.

The panel reads small configuration metadata, never conversation/image bodies for model
selection. Idle metadata is not polled; new session events can trigger at most one refresh
per five seconds. Failed reads stop until the user retries, and hidden tabs skip refreshes.

## Verification boundary

Protocol tests use isolated synthetic peers: handshake identity, listing, history replay,
streaming, image capability, approval, cancel, option acknowledgement, auth failure and
paused retries. Database tests cover constraints, workspace/session isolation, revisions,
old host rejection and saved settings reaching the command. UI tests cover option editing,
stale requests and absence of idle/error polling.

Account-specific OAuth, actual available Gemini models and a paid-account task still need
verification after the user signs in. Do not label those as tested or report the feature as
published just because builds/tests pass.

Sources checked 2026-11-16:
- https://antigravity.google/docs/ide/extensions/acp/
- https://antigravity.google/docs/cli/acp/
- https://developers.googleblog.com/an-important-update-transitioning-gemini-cli-to-antigravity-cli/


## Readiness and account eligibility (0.30.180)

Protocol readiness means the native ACP service can be used. It does not certify
Google account region or subscription eligibility.

A successful connection stays selectable when a later native account-eligibility
request is rejected. A generic -32000 is not sufficient evidence that Antigravity
is logged out. Only explicit credential failures set login_required; an initial
handshake failure without such evidence remains unverified. Per-operation errors
are shown when the user opens/sends a session. A recognized account refusal from
session/prompt completes that turn as failed, preserving later manual use rather
than marking the writer outcome unknown. Transport loss retains the existing
recovery behavior; no failed prompt is replayed automatically.

The opt-in Antigravity error reader extracts only a bounded allowlisted reason
from structured RPC errors or that process's stderr. Raw diagnostics, tokens and
account identifiers are never reported to the panel. The existing pause on failed
background discovery remains; an explicit rescan can refresh a stale pre-login
report without starting login or inference. This change does not alter another
provider's auth handling and does not bypass Google's service restrictions.

## Native workspace discovery (0.30.181)

Running `cd <directory>` and `agy` is enough for the ordinary CLI workflow;
`--new-project` is not required by AgentFleets. Antigravity CLI 1.5.9 can persist
an empty conversation in `~/.gemini/antigravity-cli/conversation_summaries.db`
while returning an empty ACP `session/list`. Discovery now supplements ACP with
that default store's conversation ID, title and workspace URI. It reads neither
`raw_summary` nor conversation steps, images, credentials or prompt history.
The database is opened read-only with a bounded busy wait and catalog size.

A retained single local workspace and conversation database must both exist.
Subagents, malformed/remote URIs, missing directories, orphan summaries and
multi-folder records are excluded. Multi-folder native projects require further
mapping support; this change does not invent a common root. ACP entries take
precedence and duplicate IDs are merged; conflicting workspace identities fail
instead of silently moving a session. Locally discovered entries retain their
native IDs and use the existing official `session/load` path when opened.

Local metadata discovery continues after a paused ACP/network/account probe,
without restarting ACP or changing the account's reported readiness. Removed
local-only entries are removed from the fallback catalog. No new polling loop,
model call, login flow, native storage write or image/history download is added.
Existing Codex native catalog, Claude SDK discovery and Cursor terminal metadata
paths are unchanged; other ACP providers keep their native listing contracts.

## Discovery state versus task recovery (0.30.182)

The 0.30.181 local-summary fallback always returned `unknown`, even when the
native ownership check succeeded. It now uses that same check as ACP-listed
sessions: an owned turn is running, no native writer is idle, and an inconclusive
or occupied check remains unknown. No additional process scan or polling is added.

Across every provider, an unmanaged discovered session's unknown activity is not
itself evidence of an interrupted panel task. The web mapper no longer sets a
recovery freeze for that case, and the manual recovery menu is limited to managed
sessions. Explicit pending-result reservations and unknown command/queue receipts
still use recovery. The recovery API refuses an unmanaged session with no active
turn, reservation or pending command, directing the user to take control instead.

## Empty terminal workspaces (connection service 0.30.184)

CLI 1.5.10 may record visits to working directories in native
terminal startup logs, while `conversation_summaries` and `conversations/` were
empty. The earlier 0.30.181 summary-index fix cannot discover these visits.

Project discovery now independently reads exact terminal workspace startup markers
from the current account's `antigravity-cli/log/cli-YYYYMMDD_HHMMSS.log`. It scans
at most 4,096 directory entries, selects at most 64 recent terminal logs, and reads
at most 32 KiB of each startup prefix. Unchanged files are cached. ACP logs,
symlinks, relative paths, and missing directories are excluded. Log contents are
not sent to the panel. Only verified directories enter the normal provider-scoped
project catalog; no session IDs, ownership, or execution state are invented.

No CLI/model call, credential read, history/image read, or network request is added.
Projects with persisted sessions still use the existing native summary/ACP path.
Native log rotation or a changed startup format can limit discovery of visits
without conversations; the panel's existing New Project entry remains available.

## Native Auto and grouped quota (connection service 0.30.185)

Native ACP configuration is now published with Antigravity takeover, before a
prompt. Model and mode controls use only native-returned options. No mode is
selected automatically and no model task is replayed.

Auto may be unavailable if the host cannot start the native sandbox. Check the local security policy and CLI prerequisites.

Quota uses the official read-only `agy -p /usage --output-format json` built-in,
validated against CLI 1.5.10. Older versions are not probed. This command returned
an empty conversation ID, zero turns, and zero model tokens in the native check.
The reader validates that envelope and reports only the four recognized quota
windows, their observation/reset times, and remaining percentages. Gemini and
Claude/GPT weekly/five-hour pools remain distinct, including exact zero. Missing
or invalid data is never converted into an invented allowance.

Collection runs independently of catalog loading, with one in-flight read per
provider, a five-minute minimum successful interval, 15-minute failure backoff,
a 15-second child timeout, and 128 KiB output bound. Native CLI owns authentication;
the reader only stats the native credential file to invalidate account changes.
No credential contents, conversation history, images, or raw command output are
reported. Browser usage refresh reads the cached server snapshot and cannot launch
this command. Failed snapshots retain their original timestamp and a stale marker.

Official references:
- https://antigravity.google/docs/cli/modes
- https://antigravity.google/docs/cli/commands/usage
- https://antigravity.google/docs/cli/headless/
- https://antigravity.google/docs/sandbox?tab=cli

Validation: 221 local-agent tests, 59 control-plane tests, and 26 web tests passed;
web production build passed. Tests cover provider isolation, untrusted quota
metadata, two model groups, zero allowance, cache/backoff/account invalidation,
nonblocking catalog discovery, takeover options before prompting, and standard /
compact quota cards. The parser also accepted all four windows from the actual
native `/usage` response. No model inference was used by the quota probe.

## Native update from the panel (connection service 0.30.186)

Settings → Update Center and the host's version management now expose an explicit
Antigravity update action for ordinary owners. This updates the host's existing
native installation using its own `agy update`; it is not an independent managed
release channel and does not alter Codex/Claude/Grok targets. Rendering the page,
checking quota, and reconnecting never trigger an installation. Offline hosts and
connection services older than 0.30.186 cannot receive the new command.

The request contains only a fixed action/provider and the observed installed
version. The server checks workspace ownership, online state, capability version,
reported installation/version, idempotency and conflicting maintenance operations.
The host re-detects and rechecks the exact executable before invoking it. It accepts
no user-supplied command, executable path, URL or installation arguments.

While tasks or voice work are active, the request waits locally without taking a
maintenance drain. Once admitted, only Antigravity's idle ACP adapter is released;
external native clients are never terminated. External occupancy is reported as
waiting for the native client to close. The request expires within the existing
one-hour operation lifetime; the updater itself is bounded to ten minutes with
128 KiB output. Errors and replay do not automatically re-run the updater. Native
stdout/stderr and credentials are not returned to the panel.

The panel shows waiting, updating and verifying phases rather than an invented
percentage. Success requires the actual binary's version and an ACP initialize
handshake, without a session/prompt or login. The adapter is re-detected after the
operation, including a failed operation, so the host reports the actual version.
The native updater owns download and replacement behavior; the panel does not
claim it can roll back a native installation or select a pinned native target.

Validation: 162 local-agent tests, 9 server permission/request tests, and 18 web
upgrade tests passed. Coverage includes ordinary-user requests, cross-workspace
and CSRF rejection, old/offline/missing/changed-version hosts, replay, native
occupancy, cancellation/expiry, failure without retry, and adapter isolation.
A fixture CLI exercises the real subprocess/version/ACP path and confirms exactly
one updater invocation with no session prompt or login command.

## Approval expiry outcomes (connection service 0.30.187)

The panel's ACP approval bridge has a ten-minute deadline. A native
`session/prompt` response with `stopReason: end_turn` after the bridge cancels an
expired approval is not evidence that the requested work succeeded. A production
Antigravity turn on 2026-11-17 exhibited this exact sequence: the pending approval
expired at 20:09:28 UTC, followed by `end_turn` approximately 0.6 seconds later.

ACP writers now track approval expiry within the current turn. They preserve the
native stop reason, report an interrupted outcome with `APPROVAL_EXPIRED`, and
reset that marker only for a new user turn. Expired requests remain cancelled;
late approval responses are rejected and the original command is never replayed.
This applies to all providers using the shared ACP runtime. Claude's existing
approval-expiry callback also carries the explicit expiry reason to the timeline.
The deadline and native execution permissions are unchanged.

The web timeline displays the expiry and the incomplete outcome explicitly.
Normal `turn.completed` events are labelled "Turn ended", since an agent ending a
turn is not proof of business-task completion. Historical events without an expiry
reason are not retrospectively rewritten or inferred to have timed out.

## Native ACP 1.5.12 & Quota Stability Overhaul (connection service 0.30.199)

- **Quota stability & manual refresh**: `antigravityCredentialIdentity` derives a
  process-local SHA-256 identity from the immutable OAuth principal (`refresh_token` /
  `id_token` `sub` / `account`) with ADC fallback so hourly OAuth access-token
  refreshes inside `agy` no longer discard valid `/usage` snapshots. `/usage` exit code
  `2` (e.g. `GEMINI_API_KEY` without quota) clears quota cleanly, while transient
  errors retain prior snapshots with `refreshFailed: true` and exponential backoff
  (`2m -> 4m -> 8m -> 15m`). The control plane retains valid prior Antigravity quota
  and model catalogs across host reconnect `hello` frames when omitted (`undefined`),
  and the panel enables manual host quota refresh for Antigravity (`900_000ms` stale
  threshold) alongside nullable `resetsAt`.
- **Process tree ownership**: `assertAcpUnoccupied('antigravity', owned)` traverses
  owned child process trees (`ownedProcessTree`), preventing spawned `agy` child
  helpers from triggering false `PROVIDER_NATIVE_BUSY`.
- **ACP 1.5.12 lifecycle, wakeups & notifications**:
  - Sends bounded `session/close` before teardown when `sessionCapabilities.close` is
    advertised, reuses idle live connections for `session/list`, and keeps completed
    Antigravity session writers warm for a 90s idle TTL.
  - Streams post-turn native background wakeups (`session/update`, immediate
    `backgroundResultReceipt`, and non-auto post-turn `session/request_permission`)
    under the originating turn, and deduplicates `finishDelegatedTurn` continuations
    when the parent already woke natively.
  - Handles `usage_update`, `available_commands_update`, `current_mode_update`, and
    `session_info_update` (syncing native titles unless explicitly renamed).
  - Advertises `files` capability when `promptCapabilities.embeddedContext` is true,
    delivering bounded UTF-8 `resource` blocks and binary/large `resource_link` blocks.
  - Parses structured command (`rawInput.CommandLine`), paths, and diff previews for
    tool/approval cards, decouples `antigravity-settings.ts` from Cursor, extracts
    `acp-grok-manager.ts`, `acp-tool-details.ts`, and `antigravity-acp-adapter.ts`,
    and fixes Orchestrator thinking hiding for all `gemini-pro-orchestrator*` variants.

## Background command turn continuity & quota fixes (0.30.200–0.30.201)

- **Nested OAuth schema, `/usage` timeout & disabled buckets (0.30.200)**:
  - `antigravityCredentialIdentity` parses `agy 1.5.12`'s nested `{ token: { refresh_token, access_token, ... }, auth_method, id_token_email }` JSON layout and falls back to hashing non-empty token content rather than clearing quota on unrecognized keys.
  - `/usage` background command timeout is raised to 60s to accommodate cold language-server startup (~30s), and `disabled: true` buckets (e.g. `3p-5h` when `3p-weekly` is exhausted) are omitted.
- **Session title preservation (0.30.200)**:
  - Initial `turn.start` / `turn.queue` forwards user-defined `sessionTitle` to ACP providers; auto-generated `session_info_update` titles carry `titleSource: "preview"` and never overwrite existing panel-defined titles.
- **Single-turn continuity across background `run_command` chains (0.30.201)**:
  - When `agy` returns `end_turn` while non-daemon background `run_command` steps (`task_details IS NOT NULL`, `IsDaemon !== true`) are still active in SQLite, `AcpRuntime` keeps the current Fleet turn open, settles each command from SQLite, and waits for Antigravity's native reactive wakeup (`OnTaskCompleted` -> planner reply / chained commands) before emitting a single `turn.completed`.
  - Long-running `IsDaemon: true` commands are excluded so dev servers/watchers never hold a turn open, and `interruptTurn` / `steerTurn` remain responsive during the wait.
- **Idle-only self-updates, 5s Auto continuity & live background logs (0.30.203)**:
  - `StateStore.canSafelyRestart()` now blocks restarts while non-archived threads have active `backgroundCommands`, and `cli.ts` gates `AgentAutoUpdater.canUpdate` on `!runtime.hasActiveNativeWork()` so Antigravity never restarts mid-turn or mid-wakeup.
  - Background wakeup grace windows are widened (`wakeupGraceMs: 20s`, `handoffGraceMs: 45s`, `quietMs: 2s`) so High-thinking model wakeups stay in the original turn—keeping 5s Auto-mode approvals active across chained background steps.
  - `readAntigravityBackgroundLog` streams bounded, `\r`-cleaned tails of `~/.gemini/antigravity-cli/brain/<id>/.system_generated/tasks/task-<idx>.log` via `command_output.delta`, and `SessionProgressService` keeps `backgroundResultPending` items in `running` state so live build/deploy progress appears in real time.
