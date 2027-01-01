# bangent-node

Run Docker jobs on your own machine from a [self-hosted Bangent Worker](https://github.com/markbang/bangent/blob/main/docs/cloudflare.md). The node connects outbound. No public port, separate Bun installation or checkout is required.

使用自己的设备为[自托管的 Bangent Worker](https://github.com/markbang/bangent/blob/main/docs/cloudflare.zh-CN.md) 执行 Docker 任务。节点主动连接，无需开放端口、单独安装 Bun 或克隆仓库。

## Install / 安装

- Linux, macOS or WSL2 (x64 / arm64). On Windows run everything inside WSL2.
- Node.js 22.19+ (22.x) or 24+ with npm; Docker 26+ running Linux containers. Run as a non-root user who can run `docker info` without `sudo`.
- 使用 Linux、macOS 或 WSL2（x64 / arm64），Windows 下请在 WSL2 内操作。需要 Node.js 22.19+（22.x）或 24+、npm 和运行 Linux 容器的 Docker 26+。请用非 root 账号，确认无需 `sudo` 即可运行 `docker info`。

```sh
npm install -g bangent-node
bangent-node setup
bangent-node pair https://your-worker.example.com
bangent-node start
```

`setup` builds the local sandbox image. Replace the example origin with your **own trusted Worker**. In **Settings → Devices and storage**, generate a one-time code and paste it at the hidden prompt, never on the command line. `start` runs in the foreground. Docker access is privileged; pair only with a Worker you trust to run jobs on this device.

`setup` 构建本地沙箱镜像。将示例地址换成**你自己信任的 Worker**，在「设置 → 设备与存储」生成一次性配对码，按隐藏提示粘贴，不要写入命令行。`start` 在前台运行。Docker 权限很高，只配对你信任、可以在此设备上运行任务的 Worker。

Run `bangent-node check` to verify configuration and image. To upgrade, stop the node, run `npm install -g bangent-node@latest`, then `bangent-node setup` and `bangent-node start`. Keep `~/.bangent-node` private. [Configuration, storage and revocation](https://github.com/markbang/bangent/blob/main/docs/node.md).

运行 `bangent-node check` 检查配置和镜像。升级时先停止节点，执行 `npm install -g bangent-node@latest`，再运行 `bangent-node setup` 和 `bangent-node start`。请妥善保管 `~/.bangent-node`。[配置、存储和撤销指南](https://github.com/markbang/bangent/blob/main/docs/node.zh-CN.md)。
