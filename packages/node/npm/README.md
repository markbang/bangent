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

## Upgrade or isolate / 升级或隔离

Stop the node when idle. Run `npm install -g bangent-node@latest`. Existing 0.1 pairings stay in Docker mode. To switch, run `bangent-node mode host`, confirm locally, then `bangent-node start`. For a new isolated pairing, run `bangent-node setup --docker` first, then append `--docker` to the `pair` command above. Keep `~/.bangent-node` private. [Configuration, storage and revocation](https://github.com/markbang/bangent/blob/main/docs/node.md).

等任务结束后停止节点，执行 `npm install -g bangent-node@latest`。0.1 的旧配对继续使用 Docker；如需切换，运行 `bangent-node mode host` 并在设备上确认，再运行 `bangent-node start`。新配对如需隔离，先运行 `bangent-node setup --docker`，再在上面的 `pair` 命令后加 `--docker`。请妥善保管 `~/.bangent-node`。[配置、存储和撤销指南](https://github.com/markbang/bangent/blob/main/docs/node.zh-CN.md)。
