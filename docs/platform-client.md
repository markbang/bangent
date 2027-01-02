# Platform client / 平台客户端

Hosted Chats load the `bangent` Pi tool by default. Ask: “Open a Chat in this project with the same model, ask it to compare the two designs, and give me its link.” The new Chat appears in the normal session list. Anyone signed in as the owner can continue it there.

托管 Chat 默认加载 `bangent` 工具，无需安装或配置。可以直接说：「在当前项目用相同模型开一个 Chat，让它比较这两个设计，把链接给我。」新 Chat 会出现在网页会话列表，可以在网页里接着聊。

| Action | Example / 示例 |
| --- | --- |
| `platform.inspect` | Discover current IDs, projects and model catalog / 查看当前位置、项目与模型 |
| `session.start` | `{"action":"session.start","model":{"provider":"fake","id":"fake-1"},"thinking":"off","prompt":"Compare A and B"}` (example on the fake provider / 假模型示例) |
| `session.send` | `{"action":"session.send","sessionId":"session-…","text":"Continue with B"}` |
| `session.read` | `{"action":"session.read","sessionId":"session-…","history":6}` |

Omit `project` on start to inherit the caller's project. Omit `sessionId` on a targeted action to operate on the calling Chat. `session.start` returns a relative web link and does not wait for completion. Check `running` and `reply` with `session.read`. An error after creation names the existing Chat; inspect it before retrying to avoid a duplicate. A trust question or extension dialog is for the human in the Chat.

新建时省略 `project` 会沿用当前项目；操作已有 Chat 时省略 `sessionId` 表示当前 Chat。`session.start` 返回网页相对链接，不等待回答完成；用 `session.read` 查看 `running` 和 `reply`。如果新建后配置或发送失败，错误会给出已有 Chat 的 ID，重试前先查看它。项目信任和扩展弹窗仍在网页里确认。

## Cloudflare

Private Chats use the same SDK via internal Durable Object RPC, not a browser login or a public bearer key. Use Settings for provider changes. The separate `upload` tool, shell credentials and standalone connection instructions below apply to the Bun deployment, not the Worker.

Cloudflare 私聊通过内部 Durable Object RPC 调用同一套 SDK，不需要浏览器登录凭据或公开的 API Key。请在设置中管理提供商。以下独立 `upload` 工具、命令凭据和本地 Pi 连接说明适用于 Bun 部署，不适用于 Worker。

## Upload

Hosted Chats also load an `upload` tool: `{"path":"out/report.pdf","expire":86400}` stores the file on [tmpfiles.org](https://tmpfiles.org/) and returns a direct link to it. The link is public to anyone who has it. Files are deleted after `expire` seconds (default 3600, at most 172800) and may be at most 100 MB. In a hosted Chat the path is read from the sandbox.

## Standalone Pi / 本地 Pi

1. Set `BANGENT_API_KEY` for both `server` and `agent` (`openssl rand -hex 32`), restart both and complete owner setup in the browser. Without it hosted Chats use a key derived from `BANGENT_AGENT_TOKEN`. / 为两个服务配置相同的 key，重启后在网页完成 owner 初始化。不配置也能使用托管 Chat，默认 key 从 `BANGENT_AGENT_TOKEN` 派生。
2. In a checkout of this repository run `bun install --frozen-lockfile`. From that checkout load the extension with `pi -e ./packages/pi-extension-bangent/src/index.ts`. Supply the same `BANGENT_API_KEY` privately and set `BANGENT_BASE_URL` to the server origin (e.g. `https://chat.example.com`) in that process's environment. No npm publication is required. / 在本仓库安装依赖后，用上述命令加载扩展；通过环境变量提供服务地址和同一把 key，不要写进提示词。
3. A standalone Pi normally has no current Chat. Discover projects/models, then pass an explicit project or session ID. / 本地 Pi 默认没有当前 Chat，可查询项目和模型，再显式指定目标。

## Commands / 命令环境

Hosted `bash` and `!` receive `BANGENT_BASE_URL`, `BANGENT_SESSION_ID`, `BANGENT_PROJECT_ID` and `BANGENT_API_KEY`. This last value is a Chat credential for reading its snapshot, models or commands and posting prompts to it, not the extension's owner key. Do not print credentials. For a custom sandbox deployment choose a base URL reachable from both `agent` and `sandbox`. Compose uses `server`'s internal service name.

托管 `bash` 和 `!` 会获得上述四个变量。命令拿到的是当前 Chat 专用凭证，可读取当前 Chat、模型、命令或发送消息；跨 Chat 的平台操作使用 `bangent` 工具。不要打印 key。自定义部署的 URL 必须能从 `agent` 和 `sandbox` 访问。
