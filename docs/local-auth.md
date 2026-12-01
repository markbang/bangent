# Model configuration / 模型配置

For a built-in provider, put its standard variable (e.g. `ANTHROPIC_API_KEY`) in `deploy/.env`. No `models.json` entry is needed. From `deploy/`, run `docker compose up -d agent` after editing `.env` so the container receives the new environment. For local development, set the variable in the environment that starts `BANGENT_PROVIDER=pi bun dev`.

内置服务商只需在 `deploy/.env` 中设置标准变量，例如 `ANTHROPIC_API_KEY`，不必再写 `models.json`。更改后在 `deploy/` 运行 `docker compose up -d agent` 以重新创建容器；本地开发时把变量提供给启动 `BANGENT_PROVIDER=pi bun dev` 的进程。

Pi reads its configuration from the `platform` project under `BANGENT_WORKSPACE_ROOT`, or `PI_CODING_AGENT_DIR` if set. The default is `/workspace/platform` in Compose, `~/.local/share/bangent/workspaces/platform` on Linux and `~/Library/Application Support/bangent/workspaces/platform` on macOS, never `~/.pi/agent`.

| File / 文件 | Contents / 用途 |
| --- | --- |
| `settings.json` | Default provider and model (`defaultProvider`, `defaultModel`) / 新会话的默认服务商和模型 |
| `models.json` | Custom endpoints, model definitions and key **references** / 自定义端点、模型及密钥的**变量引用** |
| `auth.json` | Pi login credentials; do not keep in the shared workspace / Pi 登录凭据，不要放在共享工作区 |

For a custom provider, set `MY_PROVIDER_KEY` in the agent environment and reference it as `"apiKey": "$MY_PROVIDER_KEY"` in `models.json`. See [Pi's model configuration](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/models-configuration.md). Configure the default in `settings.json`; the model picker in a chat changes only that session.

自定义服务商的真实密钥也只放在 agent 环境变量中，在 `models.json` 里用 `"apiKey": "$MY_PROVIDER_KEY"` 引用。`settings.json` 控制默认模型，聊天里的模型选择器只影响当前会话。

The sandbox can read and write the entire shared workspace, including `platform`. Never put literal keys in its files, paste them into chats or share a backup. Only install extensions you trust: extensions run inside the agent. / 沙箱能读写整个共享工作区，包括 `platform`；不要把密钥明文写入文件、贴进聊天或公开备份。扩展在 agent 内运行，只安装你信任的扩展。
