<h1 align="center"><img src="apps/web/public/favicon.svg" width="38" valign="middle" alt=""> AgentFleets</h1>

<p align="center"><strong>An open-source workspace for coding agents across your machines.</strong></p>

<p align="center">
  <a href="https://agentfleets.cn/workbench"><strong>Open app</strong></a> ·
  <a href="#get-started">Get started</a> ·
  <a href="#self-host">Self-host</a> ·
  <a href="README.zh-CN.md">简体中文</a>
</p>

<p align="center">
  <a href="https://github.com/JosephJagger/AgentFleet/actions/workflows/ci.yml"><img src="https://github.com/JosephJagger/AgentFleet/actions/workflows/ci.yml/badge.svg" alt="Build and test status"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-55def2?labelColor=111e35" alt="MIT license"></a>
  <a href="https://www.npmjs.com/package/agentfleets"><img src="https://img.shields.io/npm/v/agentfleets?label=npm&labelColor=111e35" alt="npm installer version"></a>
</p>

Run Claude Code on your Mac and Codex on a Linux server. Open AgentFleets on your phone to review changes, approve commands and pick up either conversation where you left off.

![AgentFleets showing three connected machines, a project list and a mobile checkout review by Claude Code](docs/assets/workspace-en.png)

<p align="center"><sub>Captured in the running web app with sample projects and conversations.</sub></p>

## Features

- **Resume a terminal session.** Exit Codex or Claude Code in the terminal and pick up the same conversation in your browser. Your agent keeps its context, account and working directory.
- **Hand work to another agent.** Turn a Codex reply into a review request for Claude Code with the [paper plane](docs/assets/features/reply-en.png). Edit the text and choose a session in the same project on that host.
- **Work in parallel in one repo.** Give agents separate [Git worktrees](docs/worktrees.md) and see which files they both touched before merging. Fork a Codex session into a new worktree to try a different approach with the same context.
- **Go straight to the results.** The conclusion timeline groups each turn’s final reply by date. Star sessions or press **⌘ K / Ctrl K** to [search across machines](docs/global-session-search.md). Synced messages stay searchable until they expire, even if the host is offline.
- **Dispatch tasks by voice.** “Run the API tests on the server and check the site navigation on my Mac.” Both projects can run in parallel and keep going after you hang up. [Voice control](docs/panel-voice-status.md) is experimental and requires a voice-capable Codex host.
- **Schedule recurring work.** Have an agent review overnight commits every weekday morning. Read the report when you sit down and [compare token usage](docs/usage.md) across machines, projects and sessions.

<p align="center">
  <a href="docs/assets/features/handoff-en.png"><img src="docs/assets/features/handoff-en.png" width="414" alt="Editing a reply before handing it to Claude Code for review"></a>
  <a href="docs/assets/features/timeline-en.png"><img src="docs/assets/features/timeline-en.png" width="296" alt="Conclusion timeline with dated replies, a test table and copy controls"></a>
</p>

<details>
<summary>See favorites, mobile search and the handoff shortcut</summary>

<p align="center">
  <a href="docs/assets/features/favorites-en.png"><img src="docs/assets/features/favorites-en.png" width="396" alt="Favorite sessions across machines and agents"></a>
  <a href="docs/assets/features/search-en.png"><img src="docs/assets/features/search-en.png" width="286" alt="Search results on a phone with title and message matches"></a>
</p>

While a session is starred, the workspace keeps its unexpired synced messages and any messages synced afterward. Removing the star restores the project's retention period.

![Paper plane beside the timestamp on a Codex reply](docs/assets/features/reply-en.png)

Send the edited text to a new or existing session in the main directory or a worktree. To make the project available to a newly installed agent, choose **Configure project → Sync active agents**.

</details>

## Supported agents

AgentFleets works with Codex, [Claude Code](docs/claude-code.md), [Antigravity](docs/antigravity-acp.md), Grok Build, Kimi Code, Qwen Code, CodeBuddy Code and Devin CLI, among others. Sign in to each tool on its host. Your account determines the available models and quota. Session recovery, approvals and mid-turn input vary by agent and version.

## Get started

Install the connection service on each machine that runs your agents. It supports **Linux x64, macOS (Apple Silicon and Intel) and Windows x64**. All you need on your phone or another computer is a browser.

1. Sign in to the [hosted workspace](https://agentfleets.cn/workbench) or [your own instance](#self-host) by email. Select **Add host → Direct installation**.
2. Run the generated command on the target machine as the user who runs the agent. Use PowerShell on Windows. Keep the command private because it contains a short-lived ticket. You don’t need Node.js for this method.
3. Once the host is online, choose an agent and project. Take control of an existing session or start a new one. Release control before returning to that session in the terminal.

Already have **Node.js 22+**? You can instead run the following on the target machine and confirm the connection in your browser. Substitute your own panel URL if you self-host.

```sh
npx agentfleets@latest connect --url https://agentfleets.cn
```

The [npm installer](docs/npm-installation.md) sets up the background service. Manage service updates in the panel. Windows users can also open the workspace in the [desktop client](apps/desktop-windows/README.md).

## Self-host

Each host connects outbound to the panel, so you don't need to open an inbound port on every machine. Agent credentials stay on the host. The panel stores synced conversations, attachments and task records. You can control message syncing and retention per project and run the panel and database on your own server with Docker Compose.

<details>
<summary>First deployment and updates with Docker Compose</summary>

You'll need a Linux server with Git, Docker and Docker Compose, an HTTPS reverse proxy with WebSocket support, and a Resend account with a verified sending domain for [email sign-in](apps/identity/README.md).

```sh
git clone https://github.com/JosephJagger/AgentFleet.git
cd AgentFleet
cp .env.example .env
```

Set the following values in `.env`. Keep the template's email authentication settings, `COOKIE_SECURE=true` and `PUBLISH_HOST=127.0.0.1`. Keep `.env` out of version control.

| Setting | Value |
| --- | --- |
| `ADMIN_EMAIL` | Administrator email address |
| `PUBLIC_ORIGIN`, `ALLOWED_ORIGINS` | The same panel URL, such as `https://panel.example.com`, without a path or trailing slash |
| `DJANGO_AUTH_SERVICE_TOKEN`, `DJANGO_SECRET_KEY` | Generate two separate secrets by running `openssl rand -hex 48` once for each |
| `RESEND_API_KEY`, `RESEND_FROM_EMAIL` | Resend API key and sender address on your verified domain |

Start the panel for the first time and check readiness.

```sh
docker compose up -d --build
curl --fail http://127.0.0.1:3215/ready
```

Once the response includes `"status":"ok"`, proxy your domain to port 3215 on the server. For example, add the following to your Caddyfile with your own domain.

```caddyfile
panel.example.com {
    reverse_proxy 127.0.0.1:3215
}
```

Sign in to your panel and [connect a machine](#get-started). If startup fails, check `docker compose ps` and `docker compose logs --tail=100 control-plane`.

Before upgrading, back up `.env` and the `agentfleet-data`, `agentfleet-identity` and `agentfleet-runtime-releases` volumes. Keep the original administrator email. Follow the [upgrade procedure](docs/voice-safe-deployment.md) to let active calls and SSH streams finish. Running `docker compose down -v` deletes the volumes.

</details>

## Documentation and contributing

- **Using the workspace** · [Session navigation](docs/host-session-navigation.md) · [Worktrees](docs/worktrees.md) · [File transfers](docs/file-delivery.md) · [Usage and quotas](docs/usage.md) · [Theme gallery](docs/themes.md)
- **Administration** · [Host installation](docs/npm-installation.md) · [Managed updates](docs/managed-runtime-updates.md) · [User accounts](docs/administration.md)
- **Development** · [Changelog](CHANGELOG.md) · [Contributing](CONTRIBUTING.md) · [Packaging](packaging/README.md) · [Report a security issue](SECURITY.md)

<details>
<summary>Build and test from source (Node.js 24)</summary>

```sh
npm ci --prefix apps/control-plane
npm ci --prefix apps/local-agent
npm ci --prefix apps/web
npm run check
npm test
npm run build
```

</details>

[MIT license](LICENSE) · [Third-party notices](THIRD_PARTY_NOTICES.md) · AgentFleets is an independent project with no official affiliation with OpenAI or Anthropic.
