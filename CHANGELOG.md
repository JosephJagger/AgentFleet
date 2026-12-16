# AgentFleets

## 2026-12-16 · Local Agent 0.30.242

- The panel batches streaming updates, reuses conversation history and loads infrequently used views on demand.
- Projects can appear under multiple available agents on one host. Conversation search and worktree selection have mobile layout fixes.
- The control plane reduces redundant writes and the host agent limits repeated catalog synchronization.
- For self-hosting, follow [the setup guide](README.md#self-host) and fill in a local copy of `.env.example`. Source builds use Node.js 24.
- The optional web build variable `VITE_MASK_DISPLAY_TERMS` accepts comma-separated display labels. All values are public in the browser bundle. Never put sensitive data there.

## 2026-12-16 · 连接服务 0.30.242

- 面板合并流式更新、复用会话历史，低频页面按需加载。
- 同一主机的项目可在多个可用智能体下显示。移动端改进了会话搜索和工作树选择。
- 控制面减少重复写入，主机端减少重复同步目录。
- 自托管请按[部署说明](README.zh-CN.md)复制并填写本地环境配置。源码构建使用 Node.js 24。
- 可选的网页构建变量 `VITE_MASK_DISPLAY_TERMS` 只用于显示名称遮罩，多个名称用逗号分隔。变量值会公开在浏览器代码中，请勿填写敏感信息。
