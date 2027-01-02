# bangent-node

Connect a device to your [own Bangent Worker](https://github.com/markbang/bangent/blob/main/docs/cloudflare.md). Use the tools installed on the host. No Docker, public port, checkout or separate Bun installation is required.

将设备连接到[自己的 Bangent Worker](https://github.com/markbang/bangent/blob/main/docs/cloudflare.zh-CN.md)，直接使用本机工具。无需 Docker、开放端口、克隆仓库或单独安装 Bun。

## Install / 安装

Use a non-root account on Linux, macOS or WSL2 (x64 / arm64) with `/bin/bash`, Node.js 22.19+ (22.x) or 24+ and npm. On Windows run everything inside WSL2.

请在 Linux、macOS 或 WSL2（x64 / arm64）中使用非 root 账号，准备 `/bin/bash`、Node.js 22.19+（22.x）或 24+ 和 npm。Windows 下请全程在 WSL2 内操作。

```sh
npm install -g bangent-node
bangent-node pair https://your-worker.example.com
bangent-node start
```

**Host mode is not a sandbox.** Check the Worker address before typing `host`. Commands run with your account’s access to local files, credentials and networks. Paste the single-use code from **Settings → Devices and storage** at the hidden prompt, never in arguments. `start` runs in the foreground.

**主机模式没有沙箱。** 将示例地址换成自己的 Worker，核对地址后输入 `host` 授权。命令以当前账号权限运行，可访问本地文件、凭据和网络。在「设置 → 设备与存储」生成一次性配对码，按隐藏提示粘贴，不要写入命令行参数。`start` 在前台运行。

## Runtime 1.0 / 独立运行时

`bangent-node status`, `capabilities`, and `doctor` show local runtime details. The npm launcher includes an offline runtime (Linux x64 glibc: Bun AOT; `BANGENT_NODE_NO_AOT=1` selects portable JS). Updates default to manual. With an authenticated recent GitHub CLI, stop the idle node and use `bangent-node update` or `bangent-node channel stable` to opt into verified runtime updates. `bangent-node rollback` restores the previous runtime and pins it. See the guide below for trust and release details.

用 `bangent-node status`、`capabilities`、`doctor` 检查本机。npm 包内置离线运行时；Linux x64 glibc 默认使用 Bun AOT，可用 `BANGENT_NODE_NO_AOT=1` 切回 JS。默认手动更新。准备已登录的新版 GitHub CLI 后，等空闲停止节点，再执行 `bangent-node update`，或通过 `bangent-node channel stable` 启用带来源验证的自动更新。`bangent-node rollback` 恢复上个版本并锁定。信任策略和发布说明见下方指南。

## Concurrent jobs / 并发任务

With an updated Worker, Node 0.7.0 has no default concurrency cap across projects. Automatic routing spreads jobs across compatible devices. To remove an existing limit, omit `maxConcurrentTasks` in `~/.bangent-node/config.json`, run `bangent-node check`, then restart. Jobs sharing a project queue for the same checkout. Open the summary above the chat composer to view job CPU, memory and node totals. Docker limits are per container.

配合新版 Worker，0.7.0 节点默认不限制不同项目的并发数。自动模式会在兼容设备间分配任务。若要取消已有上限，停止节点后从 `~/.bangent-node/config.json` 删除 `maxConcurrentTasks`，运行 `bangent-node check` 并重启。同一项目的任务排队复用原工作区。点开会话输入框上方的摘要可查看任务 CPU、内存和整机用量。Docker 资源限制按容器计算。

## Command environment / 命令环境变量

With an updated Worker and Node **0.3.0+**, variables explicitly saved in owner settings follow new host and Docker jobs across **all projects** and device switches. Upgrade older devices before saving variables; they remain usable when none are saved. Trust every eligible device, project and dependency. Commands can read and disclose the values. Exact echoes are masked before output is retained, but transformed output and files are not filtered. Never paste secrets into chat or command arguments.

升级 Worker 并使用 **0.3.0+** 节点后，Owner 在设置中明确保存的变量会应用于**所有项目**的新任务，切换设备后仍生效，主机和 Docker 模式均支持。请先升级旧设备；未设置变量时旧设备仍可用。仅在所有候选设备、项目及依赖都可信时使用。命令能读取并泄露明文。完整回显会在留存输出前被遮盖，但变形后的输出和文件不会被过滤。不要把密钥粘贴到聊天或命令参数中。

## Upgrade or isolate / 升级或隔离

Stop the node when idle. Run `npm install -g bangent-node@latest`. Existing 0.1 pairings stay in Docker mode. To switch, run `bangent-node mode host`, confirm locally, then `bangent-node start`. For a new isolated pairing, run `bangent-node setup --docker` first, then append `--docker` to the `pair` command above. Keep `~/.bangent-node` private. [Configuration, storage and revocation](https://github.com/markbang/bangent/blob/main/docs/node.md).

等任务结束后停止节点，执行 `npm install -g bangent-node@latest`。0.1 的旧配对继续使用 Docker；如需切换，运行 `bangent-node mode host` 并在设备上确认，再运行 `bangent-node start`。新配对如需隔离，先运行 `bangent-node setup --docker`，再在上面的 `pair` 命令后加 `--docker`。请妥善保管 `~/.bangent-node`。[配置、存储和撤销指南](https://github.com/markbang/bangent/blob/main/docs/node.zh-CN.md)。
