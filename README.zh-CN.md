<h1 align="center"><img src="apps/web/public/favicon.svg" width="38" valign="middle" alt=""> AgentFleets</h1>

<p align="center"><strong>一个开源工作台，管理多台主机上的编程智能体</strong></p>

<p align="center">
  <a href="https://agentfleets.cn/workbench"><strong>打开工作台</strong></a> ·
  <a href="#快速安装">快速开始</a> ·
  <a href="#自行部署">自行部署</a> ·
  <a href="README.md">English</a>
</p>

<p align="center">
  <a href="https://github.com/JosephJagger/AgentFleet/actions/workflows/ci.yml"><img src="https://github.com/JosephJagger/AgentFleet/actions/workflows/ci.yml/badge.svg" alt="构建与测试状态"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-55def2?labelColor=111e35" alt="MIT 许可证"></a>
  <a href="https://www.npmjs.com/package/agentfleets"><img src="https://img.shields.io/npm/v/agentfleets?label=npm&labelColor=111e35" alt="npm 安装工具版本"></a>
</p>

Claude Code 在 Mac 上改界面，Codex 在 Linux 服务器上跑测试。用手机打开 AgentFleets，就能查看两边的改动、批准命令，也能回到原会话继续追问。

![AgentFleets 工作台左侧列出三台主机和项目，右侧是 Claude Code 对移动结账页的复核结果](docs/assets/workspace-zh.png)

<p align="center"><sub>图中为实际运行的网页工作台，使用模拟项目和会话数据。</sub></p>

## 特色功能

- **接续已有会话。** 退出终端里的 Codex 或 Claude Code，在浏览器里接着聊。智能体仍在原来的机器上运行，沿用你的账号、项目环境和会话上下文。
- **让不同智能体接力。** 点 Codex 回复旁的[纸飞机](docs/assets/features/reply-zh.png)，补一句「检查访客改地址后能否付款」，确认后交给同一主机、同一项目里的 Claude Code 复核。
- **一个仓库，多条分支并行。** 用独立的 [Git 工作树](docs/worktrees.md)让一个智能体改接口、另一个补测试。合并前查看双方都改过的文件，或带着 Codex 的对话上下文开新分支，试试另一种实现。
- **直接回看结论。** 结论时间轴按日期列出每轮最终回复。收藏常用会话，或按 **⌘ K / Ctrl K** [跨主机搜索](docs/global-session-search.md)提问和回复。即使主机离线，已同步且未过期的内容仍可搜索。
- **用语音派发任务。** 「在服务器上跑 API 测试，在 Mac 上检查网站导航。」两个项目可以同时开工，挂断后任务继续执行。[语音总控](docs/panel-voice-status.md)为实验功能，需要兼容的 Codex 语音主机。
- **定时运行，回来看结果。** 让智能体每个工作日早上检查前一晚的提交。你可以直接读报告，也可以按主机、项目和会话[查看 token 用量](docs/usage.md)。

<p align="center">
  <a href="docs/assets/features/handoff-zh.png"><img src="docs/assets/features/handoff-zh.png" width="414" alt="将一条回复编辑成复核任务，转交给 Claude Code"></a>
  <a href="docs/assets/features/timeline-zh.png"><img src="docs/assets/features/timeline-zh.png" width="296" alt="结论时间轴按日期汇总每轮回复，保留表格和复制入口"></a>
</p>

<details>
<summary>查看会话收藏、手机搜索和纸飞机转交入口</summary>

<p align="center">
  <a href="docs/assets/features/favorites-zh.png"><img src="docs/assets/features/favorites-zh.png" width="396" alt="不同主机和智能体的收藏会话"></a>
  <a href="docs/assets/features/search-zh.png"><img src="docs/assets/features/search-zh.png" width="286" alt="手机搜索按标题和正文找回会话"></a>
</p>

收藏期间，工作台会保留该会话尚未过期及后续同步的正文。取消收藏后，正文恢复项目的保留期限。

![Codex 回复右上角时间旁的纸飞机图标](docs/assets/features/reply-zh.png)

转交时可以选择主目录或工作树，发给已有会话或新建会话。目标收到的是你确认过的任务文本。要让新安装的智能体看到这个项目，打开「配置项目 → 同步已激活 Agent」。

</details>

## 支持的智能体

Codex、[Claude Code](docs/claude-code.md)、[Antigravity](docs/antigravity-acp.md)、Grok Build、Kimi Code、Qwen Code、CodeBuddy Code、Devin CLI 等。请先在主机上登录相应工具。模型和额度来自你的账号，会话恢复、审批和追加消息等功能取决于工具及其版本。

## 快速安装

在运行智能体的电脑上安装连接服务。支持 **Linux x64、macOS（Apple Silicon 和 Intel）、Windows x64**。手机或其他电脑只需浏览器。

1. 用邮箱登录[在线工作台](https://agentfleets.cn/workbench)或[自行部署](#自行部署)的面板，选择 **添加主机 → 直接安装**。
2. 在目标主机上，用平时运行智能体的系统账号执行生成的命令。Windows 请用 PowerShell。命令含短期连接票据，请勿转发。直接安装无需预装 Node.js。
3. 主机上线后，选择智能体和项目，接管已有会话或新建会话。要回到终端继续，请先在工作台取消接管。

已有 **Node.js 22+** 的用户也可以在目标主机上运行下面的命令，按提示在浏览器中确认连接。自行部署时请替换面板地址。

```sh
npx agentfleets@latest connect --url https://agentfleets.cn
```

[npm 安装工具](docs/npm-installation.md)会安装后台连接服务。后续通过面板管理服务更新。Windows 用户还可以使用[桌面客户端](apps/desktop-windows/README.md)。

## 自行部署

每台主机主动连接面板，无需为各台电脑开放入站端口。智能体登录凭据留在主机上。面板会保存同步的会话正文、附件和任务记录。你可以按项目设置正文同步和保留期限，也可以用 Docker Compose 把面板和数据库部署到自己的服务器上。

<details>
<summary>用 Docker Compose 首次部署和更新</summary>

准备一台装有 Git、Docker 和 Docker Compose 的 Linux 服务器、支持 WebSocket 的 HTTPS 反向代理，以及用于[邮箱登录](apps/identity/README.md)的 Resend 账号和已验证发信域名。

```sh
git clone https://github.com/JosephJagger/AgentFleet.git
cd AgentFleet
cp .env.example .env
```

在 `.env` 中填写以下配置，保留模板中的邮箱认证设置、`COOKIE_SECURE=true` 和 `PUBLISH_HOST=127.0.0.1`。请勿提交或分享 `.env`。

| 配置项 | 填写内容 |
| --- | --- |
| `ADMIN_EMAIL` | 管理员邮箱 |
| `PUBLIC_ORIGIN`、`ALLOWED_ORIGINS` | 同一个面板地址，例如 `https://panel.example.com`，不带路径或末尾斜杠 |
| `DJANGO_AUTH_SERVICE_TOKEN`、`DJANGO_SECRET_KEY` | 分别运行一次 `openssl rand -hex 48` 生成两个独立密钥 |
| `RESEND_API_KEY`、`RESEND_FROM_EMAIL` | Resend API 密钥和已验证域名下的发信地址 |

首次启动并检查服务是否就绪。

```sh
docker compose up -d --build
curl --fail http://127.0.0.1:3215/ready
```

返回 `"status":"ok"` 后，将面板域名反向代理到本机 3215 端口。例如使用 Caddy 时，在 Caddyfile 中添加以下配置并替换域名。

```caddyfile
panel.example.com {
    reverse_proxy 127.0.0.1:3215
}
```

登录自己的面板，按[快速安装](#快速安装)连接主机。若启动失败，可用 `docker compose ps` 和 `docker compose logs --tail=100 control-plane` 排查。

升级前备份 `.env` 以及 `agentfleet-data`、`agentfleet-identity`、`agentfleet-runtime-releases` 三个数据卷，保留原管理员邮箱。请按[安全升级流程](docs/voice-safe-deployment.md)等待通话和 SSH 连接结束。`docker compose down -v` 会删除数据卷。

</details>

## 文档与贡献

- **日常使用** · [会话导航](docs/host-session-navigation.md) · [工作树](docs/worktrees.md) · [文件传输](docs/file-delivery.md) · [账号额度与用量](docs/usage.md) · [主题画廊](docs/themes.zh-CN.md)
- **主机管理** · [安装与连接](docs/npm-installation.md) · [版本更新](docs/managed-runtime-updates.md) · [账号管理](docs/administration.md)
- **参与开发** · [更新日志](CHANGELOG.md) · [贡献指南](CONTRIBUTING.md) · [构建与打包](packaging/README.md) · [报告安全问题](SECURITY.md)

<details>
<summary>从源码构建和测试（Node.js 24）</summary>

```sh
npm ci --prefix apps/control-plane
npm ci --prefix apps/local-agent
npm ci --prefix apps/web
npm run check
npm test
npm run build
```

</details>

[MIT 许可证](LICENSE) · [第三方声明](THIRD_PARTY_NOTICES.md) · 本项目独立开发，与 OpenAI 和 Anthropic 无官方关联。
