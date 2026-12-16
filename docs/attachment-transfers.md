# Session attachment transfers

New browser uploads use a separate authenticated binary transfer. Commands carry
`attachmentRefs` IDs; the control plane resolves these to immutable `fileReferences`
metadata after checking workspace, user, session, completion, and expiry. Neither
command history nor WebSocket replay includes file bytes. Existing inline files
(including generated reference-session Markdown) remain supported at the original
4 MiB/file and 8 MiB/batch limits for backwards compatibility.

## Limits and lifecycle

- New uploads: 50 MiB per file, 200 MiB per message, 32 files.
- 1 MiB chunks, SHA-256 and format verification before dispatch and on the host.
- Original bytes are preserved. Native Codex still receives file/folder mentions;
  Claude Code still receives host file paths. Native permission handling is unchanged.
- The workspace staging budget is 500 MiB / 256 uploads, including queued files.
- Incomplete/unbound uploads expire after 24 hours; bound uploads after 7 days.
  Cleanup runs every five minutes, at most 10 uploads per sweep. Pending command
  states protect their files from cleanup. Host files follow existing attachment
  cleanup rules; deleting a browser draft cannot delete a sent file.
- Files are in `file-transfers/` alongside the configured database path, inside the
  existing private data volume. Include this directory when migrating or backing
  up outstanding transfers. Metadata uses an additive SQLite/PostgreSQL schema.
- Completed chunks are atomically published and acknowledged. Reselecting the same
  original file in the same session resumes the existing upload. The browser keeps
  no file content in localStorage. A page reload requires reselecting the file.
- Network requests time out at 30 seconds; at most two automatic retries per file.
  Browser offline/cancel and non-transient HTTP errors stop retries. No polling.
- Agent downloads require both a valid host credential and an Ed25519 signature
  bound to upload, command, offset and timestamp. Redirects are refused. Verified
  files are published without overwriting existing files and reused on retry.

## Rollout

Deploy the panel and make connection service **0.30.177** available together.
Hosts must update to 0.30.177 before using the new upload transport. The control
plane rejects references for older hosts rather than silently sending an empty
message or falling back to large base64 command payloads. Unsupported providers
retain their current capability checks. This does not change image uploads or
native CLI file access.

Validation covers binary HTTP routes and CSRF, cross-session/user access,
checksums, resume/duplicate chunks, bounded retries, native-turn ordering,
command idempotency, queued retention and both SQLite and PostgreSQL schemas.
