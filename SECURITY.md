# Security / 安全

Please [report a vulnerability privately](https://github.com/markbang/bangent/security/advisories/new). If that form is unavailable, contact the maintainer via the website on [their GitHub profile](https://github.com/markbang). Include the affected version, impact and a minimal example with synthetic data. Never attach `.env`, provider credentials, cookies, Pi sessions or backups to an issue.

请使用上面的 GitHub 私密报告入口；如暂不可用，请通过维护者 GitHub 主页列出的网站私下联系。说明受影响的版本、影响和使用模拟数据的最小示例。请勿在公开工单中附上 `.env`、密钥、Cookie、会话或备份。

Bangent is for one trusted owner. Complete setup on loopback before exposing the server. In Compose, tool commands have root inside a persistent sandbox and can read and write the shared workspace. Keep provider keys in the agent environment and install only trusted extensions. Without a sandbox, development tools run on the host.

Bangent 面向单个受信任的使用者。请先在本机创建管理员，再对外开放。Compose 中的工具命令在持久化沙箱里有 root 权限，能读写共享工作区；密钥只放在 agent 环境，只安装信任的扩展。不使用沙箱的本地开发命令会在宿主机执行。

On [Cloudflare](docs/cloudflare.md), set the owner and strong random password as Worker secrets. Trust your Cloudflare account, the model provider and every paired device with the data they process. Connections use TLS, not end-to-end encryption. Do not expose the R2 bucket. Use a dedicated Docker account, only export directories jobs may read and move files back before removing storage. Revoking a device cannot erase its local copies or undo a dispatched command. Protect private archives separately.

使用 [Cloudflare](docs/cloudflare.zh-CN.md) 时，在 Worker Secrets 中设置唯一使用者和高强度随机密码。Cloudflare、模型服务和已配对设备都能接触各自处理的数据；传输使用 TLS，并非端到端加密。不要公开 R2 桶。Docker 使用专用账号，只导出允许任务读取的目录，移除存储前先迁回文件。撤销不会抹除本地副本或撤回已分派的命令。请独立保护备份。

A shared session link shows current and future user and assistant text until you revoke it. It does not grant access to tool logs, attachments or project files. / 分享链接在撤销前可阅读已有和后续的用户及助手文本，但不能访问工具日志、附件或项目文件。
