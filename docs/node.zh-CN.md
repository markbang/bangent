# 运行个人 Bangent Node

[English](node.md)

先部署自己的单 Owner Worker。Node 只向这个 Worker 的 HTTPS/WSS 地址**主动发起出站连接**。不需要公网端口、官方账号、中心中继或对外开放 Docker TCP。只配对你信任、可以接触项目的设备。Worker 能在配置好的沙箱中运行代码，并能访问你明确贡献的存储。

## 安装与配对

使用 x64 或 arm64 设备上的非 root 账号，准备 Node.js 22.19+（22.x）或 24+、npm，以及本地运行 **Linux 容器**的 Docker 26+。[npm 包](https://www.npmjs.com/package/bangent-node) 会安装与平台匹配的 Bun 运行时，无需克隆仓库或全局安装 Bun。

- **Linux**：安装 Docker Engine 和 CLI，确认无需 `sudo` 即可执行 `docker info`，且该账号可写入自己的绑定挂载目录。Docker 权限很高，建议使用专用账号或虚拟机。
- **macOS**：启动 Docker Desktop，在设置中允许共享 Node 状态目录及只读数据目录。项目中若有仅大小写不同的文件名，请使用区分大小写的文件系统。
- **Windows**：启用 WSL2 并安装 Linux 发行版，在 Docker Desktop → Resources 中启用该发行版的 WSL 集成。下列命令**全部在 WSL 内**执行，不在 PowerShell 中执行。状态目录应位于 Linux 文件系统（例如 `~` 下），不要放在 `/mnt/c`。运行期间保持 WSL 和 Docker Desktop 开启。

```sh
npm install -g bangent-node
bangent-node setup
bangent-node pair https://your-worker.example.com
bangent-node start
```

将示例地址替换为你自己的 Worker HTTPS 地址，不含路径、参数和凭据。以 Owner 登录，在「设置 → 设备与存储」生成配对码，按 `pair` 提示粘贴，输入不会回显。配对码只能使用一次，十分钟过期，生成新码会使旧码失效。不要把配对码放入 URL、命令行参数、日志或工单。只有本机回环地址可以用 HTTP 调试。

`npm install` 不会调用 Docker。`setup` 使用内置 Dockerfile 构建本地镜像 `bangent-node:local`，不会把当前目录发送给 Docker，构建后自动检查。镜像包含 Bash、Git、Node.js、npm、Bun、Python 3 和 ripgrep。如果已配置自定义镜像，`setup` 只检查、不构建，请提前准备好镜像。若 npm 跳过了可选依赖，请用 `npm install -g --include=optional bangent-node` 重新安装。

升级时先停止节点，执行 `npm install -g bangent-node@latest`，再运行 `bangent-node setup` 和 `bangent-node start`。使用原账号和状态目录即可保留配对。`npm uninstall -g bangent-node` 只卸载 CLI，不删除数据、Docker 镜像或配对，停用设备前请先撤销。

**从源码安装**：准备 Bun 1.5.0+ 和 Docker，在仓库根目录执行 `./deploy/node/install.sh`，将 `$HOME/.local/bin` 加入 `PATH`（可用 `BANGENT_NODE_BIN` 修改安装目录）。此方式安装独立可执行文件并执行 `setup`，不需要 npm 包。可用 `command -v bangent-node` 和 `bangent-node --version` 确认当前使用的版本。

`setup` 和 `check` 都会初始化 `~/.bangent-node/config.json` 并检查 Docker 和本地存储配置。若要改变状态目录，请在**所有命令之前**统一设置 `BANGENT_NODE_HOME`。专用目录权限为 0700；Node 会拒绝不安全的 `credentials.json`（应为 0600）。Worker 仅保存配对码和设备令牌的哈希。不要复制凭据到其他机器或共享状态目录。每个状态目录只能运行一个前台进程，新连接会替换旧连接。如需自动启动，可用本机服务管理器在 Docker 和 NAS 就绪后，以同一账号托管 `bangent-node start`。

## 选择设备和运行任务

确认设备在线。自动模式选择兼容的空闲设备，项目设置可以覆盖全局选择。选择存储前必须先指定设备，指定后不会自动切换到其他机器。每台设备一次运行一个任务，同一项目一次只有一个写租约。切换设备只影响**新任务**。

在私密会话中运行以下 shell 任务：

```sh
pwd
printf 'hello\n' > example.txt
mkdir -p node_modules
printf 'only here\n' > node_modules/local
for i in 1 2 3; do echo "$i"; sleep 2; done
```

观察实时输出，关闭再打开会话。在原设备运行 `cat example.txt node_modules/local` 应看到两行。接着执行 `mv example.txt moved.txt`，切换至另一台新配对的设备，验证 `cat moved.txt; test ! -e example.txt; test ! -e node_modules/local`。再运行 `sleep 90` 并点击**停止**，验证取消。设备离线时停止请求会等待设备确认，直到恢复窗口结束。

### 哪些状态会保留

- `/workspace` 是云端项目。首次拉取及后续检查都校验 SHA-256，只按需下载缺失或损坏的内容，每块不超过 1 MiB。正常结束（包括非零退出码）后，Node 分块暂存变化的文件、可执行位及删除记录；重命名按删除旧路径、新增新路径处理。Worker 根据取出时的版本提交，冲突时中断，不覆盖云端新内容。主动停止不会提交工作区。
- 云端只同步单个不超过 16 MiB 的普通文件，不同步空目录、所有者和时间戳。排除的缓存目录之外不支持链接和特殊文件。相对路径最长 4,096 字符，每段最长 255 字符，不得包含 `..` 路径段、反斜杠、冒号或控制字符。还需满足 Worker 的其他存储限制。
- `/cache` 是本机按项目持久化的主目录。同一设备会在仍存在的项目目录（包括子项目）内复用 `node_modules`、`.venv`、`__pycache__`、`.cache`。这些目录和 `.git` 不上传；下次拉取时**不保留** `.git`。切换设备或锁文件变更后按需重新安装依赖。复用缓存意味着信任同项目以前的任务，可在任务中清理缓存。
- 每条命令运行在独立命名的容器中。脚本以私有临时文件只读挂载，不作为 Docker 命令行参数。Relay 增量转发输出，保留最近 100 个任务各约 64K 字符的末尾内容。设备状态不返回命令，但会返回**输出**，不要打印敏感信息。Docker 日志在本地轮转。
- 关闭标签页不会取消任务。Node 断线后退避重连，按已确认的消息进度接回。进程重启时根据本地记录重新连接原容器，重放留存日志，绝不重新执行命令。容器丢失、租约过期、任务分派丢失或同步未完成时可能显示 `interrupted`。提交**新任务**前先检查已有副作用。同一任务 ID 只会接回原任务或返回原结果。支持短时断网恢复，不是无限期离线队列。

## 本地策略与存储

停止 Node 后编辑 `config.json`，运行 `bangent-node check` 再启动。机器和镜像不支持 GPU 时移除 `gpu`。示例路径需替换为实际存在的规范化绝对目录。

```json
{
  "name": "Studio",
  "image": "bangent-node:local",
  "network": "none",
  "cpus": 2,
  "memoryMiB": 2048,
  "gpu": "0",
  "roots": ["/srv/bangent-data"],
  "storage": [
    { "id": "scratch", "kind": "volume", "path": "/srv/bangent-data/nas", "quotaBytes": 10737418240 },
    { "id": "photos", "kind": "directory", "path": "/srv/bangent-data/photos" }
  ]
}
```

只贡献可信的专用目录。路径必须是明确允许的根目录或其子目录，不允许符号链接、相互重叠、逗号或双引号。不要贡献 `/`、用户主目录、系统目录、Node 状态目录、含凭据、套接字或设备文件的目录。Node 每次访问前重新校验根目录。Owner 只能看到存储 ID 和能力，**看不到宿主路径**。每个导出使用独立 ID，不要将旧 ID 改用于访问权限不同的数据。

- **贡献容量**：先把 NAS 挂载在宿主机上，每个导出由一台 Node 独占管理。文件系统需要支持正常权限及同一文件系统内的原子重命名。Node 只管理导出目录下的 `.bangent-volumes`。选中后每个项目在 `/mnt/scratch` 得到独立的持久化目录。任务写入本地副本，Node 检查文件树和配额后在 NAS 上重命名发布；超额时保留原目录。配额统计该卷所有项目数据、冷文件和未完成上传的逻辑字节，**不是**运行时硬盘硬限制。本地和 NAS 均需为暂存、备份预留空间。需要硬限制时请使用文件系统配额。卷和云端工作区不是同一事务。
- **挂载已有目录**：`/mnt/photos` 是指定目录的只读绑定挂载。选中它的项目读取相同的现有内容，不上传、不计入贡献容量、不回写，排除嵌套挂载。只选择允许任务读取的内容；只读并不能防止复制或泄露。
- **冷文件**：Worker 可通过内部卷 RPC 将 `bangent-blobs/<sha256>` 存入贡献卷的隔离区。计入配额，永不挂载给任务。设备忙碌时仍可为工作区拉取读取冷文件，写入和删除需要设备空闲。自行保留备份，在卸载、撤销或更换设备**之前**先把冷文件召回。切换执行设备不会迁移 NAS，也不能使离线冷文件变得可用。
- **GPU**：配置单个设备序号（如 `"0"`）、NVIDIA GPU UUID 或 `"all"`，然后在 Worker 中显式选择 GPU 运行。使用 NVIDIA Container Toolkit 或兼容的 WSL2 引擎以及包含工作负载所需库的本地镜像。macOS 的 Docker Desktop 不提供 NVIDIA GPU。`check` 不执行 GPU 任务，请在兼容主机上选中 GPU 后运行 `nvidia-smi` 验证。

Docker 默认使用本机非 root UID/GID，禁用网络、镜像只读、移除 Linux capabilities、禁止提权、限制 CPU/内存/进程数、提供临时 `/tmp`，不挂载 Docker 套接字及宿主主目录。下载依赖时需显式配置 `"network": "bridge"`，或者将依赖预装到可信的本地镜像中。桥接网络可能访问外网和内网。Docker 不是虚拟机；处理不可信任务时请使用独立机器或虚拟机。Node 不提供入站 shell 接口。

## 撤销、恢复与验证

先召回冷文件、停止运行中的任务，再在 Owner 设备管理中撤销。撤销会断开连接并使设备令牌失效。离线或已撤销的机器仍可能有本地数据或独立容器，可在本机执行 `docker ps -a --filter name=bangent-` 检查。不要删除 `active.json` 来强制重试，先修复 Docker 并重启原 Node。重新配对时先停止旧进程，**撤销后**删除原 `credentials.json` 并生成新码。不同 Owner 使用独立的状态目录和存储导出。

设备离线时检查 Worker 地址、系统时间、TLS 和反向代理是否透传 WebSocket 升级及 `Authorization` 请求头。设备一直忙碌时先检查原任务。Docker 启动失败时检查 `docker info`、`docker image inspect bangent-node:local`、文件共享权限和资源。配额或同步错误时检查可用空间、不支持的路径及所选卷。本地数据不能替代备份。

开发环境安装仓库依赖后运行 `bun test packages/node/test`，使用本机 workerd/Miniflare、真实 WebSocket 和文件系统，替代外部 Docker 与工作区服务。构建好镜像后，以非 root Docker 账号执行下列真实引擎验收。测试会启动容器、验证隔离及缓存/持久化卷复用、在任务中途终止并重启测试客户端，不使用生产 Worker 或生产凭据。

```sh
BANGENT_TEST_DOCKER=1 bun test packages/node/test -t 'CLI and real Docker'
```

Worker 集成：将 SQLite 型 `RelayDO` 绑定为 `RELAY.getByName('owner')`，按项目调用 `WORKSPACES.getByName(projectId)`。网关必须为 `/api/nodes` 和 `/api/nodes/*` 验证 Owner，写操作校验 CSRF。仅将 `/api/node/pair`、`/api/node/connect` 作为机器接入路径，保留升级与请求头。执行命令和访问卷的 RPC 只供内部使用，不得作为公开 HTTP 路由。
