# Security / 安全

Please [report a vulnerability privately](https://github.com/markbang/bangent/security/advisories/new). If that form is unavailable, contact the maintainer via the website on [their GitHub profile](https://github.com/markbang). Include the affected version, impact and a minimal example with synthetic data. Never attach `.env`, provider credentials, cookies, Pi sessions or backups to an issue.

请使用上面的 GitHub 私密报告入口；如暂不可用，请通过维护者 GitHub 主页列出的网站私下联系。说明受影响的版本、影响和使用模拟数据的最小示例。请勿在公开工单中附上 `.env`、密钥、Cookie、会话或备份。

Bangent is for one trusted owner. In Compose, complete setup on loopback before exposing the server. Tool commands have root inside a persistent sandbox and can read and write the shared workspace. Keep provider keys in the agent environment and install only trusted extensions. Without a sandbox, development tools run on the host.

Bangent 面向单个受信任的使用者。使用 Compose 时，请先在本机创建管理员，再对外开放。工具命令在持久化沙箱里有 root 权限，能读写共享工作区；密钥只放在 agent 环境，只安装信任的扩展。不使用沙箱的本地开发命令会在宿主机执行。

On [Cloudflare](docs/cloudflare.md), use a random one-time `BANGENT_SETUP_TOKEN` on a fresh installation or keep your deployment owner secrets. Never send a setup token, password or API key in chat. Only connect trusted HTTPS providers: they receive prompts and may see private history and tool results. Custom API keys and header values are encrypted with AES-GCM in the Computer's SQLite database; the separate key lives in private R2. This protects a database export alone, not against an operator with access to both stores or the running Worker. Trust your Cloudflare account, the model provider and every paired device with the data they process. Connections use TLS, not end-to-end encryption. Do not expose the R2 bucket. **Only authorize host execution on a Worker you trust as your local account.** Commands can access that account's files, credentials (including the node pairing) and network, regardless of the checkout or selected directories. Prefer a dedicated account. Use Docker mode or a separate VM for isolation. Move files back before removing storage. Revoking a device cannot erase its local copies or undo a dispatched command. Protect private archives separately.

使用 [Cloudflare](docs/cloudflare.zh-CN.md) 时，新部署用随机的一次性 `BANGENT_SETUP_TOKEN` 初始化，已有实例保留原登录密钥。不要在对话中发送初始化凭证、密码或 API Key。仅接入可信的 HTTPS 供应商，它会收到提示词，也可能看到私有历史和工具结果。自定义 API Key 和请求头值使用 AES-GCM 加密存入 Computer 的 SQLite，密钥另存于私有 R2。这能保护单独导出的数据库，不能防范能访问两处存储或运行中 Worker 的管理员。Cloudflare、模型服务和已配对设备都能接触各自处理的数据；传输使用 TLS，并非端到端加密。不要公开 R2 桶。**只向你愿意授予本机账号权限的 Worker 授权主机执行。** 命令可访问该账号的文件、凭据（包括节点配对信息）和网络，不限于工作区或勾选的目录。建议使用专用账号，需要隔离时选用 Docker 模式或独立虚拟机。移除存储前先迁回文件。撤销不会抹除本地副本或撤回已分派的命令。请独立保护备份。

Global command variables are an explicit grant to **all projects**. Their values are encrypted in SQLite with a separate private R2 key, but the assigned device, commands and child processes can read them in both host and Docker modes. Literal output masking is not isolation: files, transformed output or network requests may disclose values. Use narrowly scoped tokens and revoke them at the issuer if exposed. Never put Worker or provider credentials in command variables.

全局命令变量是对**所有项目**的显式授权。变量值加密保存在 SQLite，密钥独立存于私有 R2，但无论主机还是 Docker 模式，接单设备、命令和子进程都能读取明文。输出中的原文遮盖不等于隔离，文件、变形后的输出或网络请求仍可能泄露变量。请使用权限最小的专用令牌，泄露后到签发方撤销。不要把 Worker 或模型供应商凭据填入命令变量。

A shared session link shows current and future user and assistant text until you revoke it. It does not grant access to tool logs, attachments or project files. / 分享链接在撤销前可阅读已有和后续的用户及助手文本，但不能访问工具日志、附件或项目文件。
