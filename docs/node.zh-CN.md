# 运行个人 Bangent Node

[English](node.md)

先部署自己的单 Owner Worker。Node 只向这个 Worker 的 HTTPS/WSS 地址**主动发起出站连接**。不需要公网端口、官方账号、中心中继或对外开放 Docker TCP。请仅配对可信的 Worker 和设备。**主机模式没有沙箱**：命令能以当前账号权限访问本地文件、凭据（包括节点配对信息）、网络和硬件。工作目录和选中的存储都不是权限边界。建议使用专用非 root 账号，或选择下文的 Docker 隔离。

## 安装与配对

支持 Linux、macOS 和 WSL2（x64 或 arm64），需要 `/bin/bash`、Node.js 22.19+（22.x）或 24+ 和 npm。[npm 包](https://www.npmjs.com/package/bangent-node) 自带适配平台的 Bun 运行时，不需要 Docker、`setup`、克隆仓库或全局安装 Bun。Windows 请在 WSL2 的 Linux 发行版内执行全部命令，状态目录放在 Linux 文件系统中，不要放在 `/mnt/c`。macOS 项目若含仅大小写不同的文件名，请使用区分大小写的文件系统。

```sh
npm install -g bangent-node
bangent-node pair https://your-worker.example.com
bangent-node start
```

将示例地址替换为你自己的 Worker HTTPS 地址，不含路径、参数和凭据。核对终端显示的地址后，输入 `host` 授予主机执行权限；非交互配对必须明确加 `--allow-host`。以 Owner 登录，在「设置 → 设备与存储」生成配对码，按 `pair` 提示粘贴，输入不会回显。配对码只能使用一次，十分钟过期，生成新码会使旧码失效。不要把配对码放入 URL、命令行参数、日志或工单。只有本机回环地址可以用 HTTP 调试。

**可选的 Docker 隔离**：安装 Docker 26+ 和本地 Linux 容器引擎，确认无需 `sudo` 即可运行 `docker info`。Desktop 需允许共享状态及导出目录，或开启 WSL2 集成。先运行 `bangent-node setup --docker`，再运行 `bangent-node pair https://your-worker.example.com --docker` 和 `bangent-node start`。仅 Docker 初始化需要构建 `bangent-node:local`，使用内置 Dockerfile，不发送当前目录。镜像包含 Bash、Git、Node.js、npm、Bun、Python 3 和 ripgrep。自定义镜像请提前在本地准备。Docker 权限很高。

**升级**：等任务结束后停止节点，执行 `npm install -g bangent-node@latest`，保留原账号与状态目录。**0.1 旧配对仍使用 Docker**，即使未安装 Docker 也不会自动切换。要切换，运行 `bangent-node mode host` 并在设备上确认。切回时先准备镜像，再运行 `bangent-node mode docker`。最后执行 `bangent-node start`。Worker 无权切换模式，建议同步升级 Worker 以显示执行模式和正确的目录路径。`npm uninstall -g bangent-node` 只卸载 CLI，停用设备前请先撤销。

**从源码安装**：准备 Bun 1.5.0+，在仓库根目录执行 `./deploy/node/install.sh`，将 `$HOME/.local/bin` 加入 `PATH`（可用 `BANGENT_NODE_BIN` 修改安装目录）。此方式安装独立可执行文件，不需要 npm 包。若 npm 跳过了可选依赖，请用 `npm install -g --include=optional bangent-node` 重新安装。可用 `command -v bangent-node` 和 `bangent-node --version` 确认当前使用的版本。

`start` 和 `check` 都会初始化 `~/.bangent-node/config.json` 并检查所选执行环境和本地存储配置。若要改变状态目录，请在**所有命令之前**统一设置 `BANGENT_NODE_HOME`。专用目录权限为 0700；Node 会拒绝不安全的 `credentials.json`（应为 0600）。Worker 仅保存配对码和设备令牌的哈希。不要复制凭据到其他机器或共享状态目录。每个状态目录只能运行一个前台进程，新连接会替换旧连接。如需自动启动，可用本机服务管理器在所需的引擎或 NAS 就绪后，以同一账号托管 `bangent-node start`。

## Runtime 1.0

npm 包包含启动器、Bun 1.5.0 和离线可用的运行时。Linux x64 glibc 默认使用 Bun AOT 预编译程序；设置 `BANGENT_NODE_NO_AOT=1` 可改用 JS。其他平台和独立更新使用可移植的 JS。源码安装为独立可执行文件，需重新构建升级。升级不会改变原来的执行权限。

```sh
bangent-node status          # 本地进程、配对、任务记录、版本和渠道
bangent-node capabilities    # 本机声明的能力及接口版本
bangent-node doctor          # 停止后检查配置和依赖
bangent-node update          # 空闲并停止后，手动安装新版稳定运行时
bangent-node channel stable  # 启用每六小时一次的自动检查
bangent-node rollback        # 停止后回到上个版本并锁定
```

`--version` 显示启动器版本。「设置 → 设备与存储」可核对连接中的运行时版本、协商后的能力、资源用量和更新策略。私密会话空闲时也可以查看节点摘要。Worker 依据协议 1 和能力版本协商，不靠 npm 版本猜测。旧节点保留原通信格式；缺少可选能力不阻止执行，未知指标忽略。空闲约每分钟采样一次，忙时约每两秒一次。

**默认手动更新**。`stable`、`preview` 分别订阅稳定或预览渠道，`manual` 关闭后台检查，`pinned` 禁止升级。切换前停止节点。更新依赖已登录且支持 `gh attestation verify` 的新版 GitHub CLI。仅设备所有者可以在本地设置 `BANGENT_NODE_RELEASE_REPO=owner/repo` 更换信任的 GitHub 发布方，切勿从项目读取此设置。启动器校验指定仓库 `main` 上由 GitHub 托管运行器执行的 `node-runtime.yml` 来源证明，核对版本、渠道、协议和摘要，再运行候选版本的健康检查。停止接单且所有任务完成后才原子切换；检查失败沿用原版。断网或缺少验证工具不会绕过验证。旧 Worker 不支持暂停接单时，请等空闲后重启。保护好配对目录和 `runtime/`。主机任务拥有同一账号的本地权限，不可信项目请使用 Docker。

仅更新运行时：通过 PR 修改 `packages/node/src/runtime.json`，等 main CI 全绿后运行 **Publish Node Runtime**，指定版本、渠道并勾选发布。工作流从同一份已测试的 npm 包提取可移植 JS，对清单生成来源证明，发布 `node-runtime-{stable|preview}-vX.Y.Z`，不替换 Web 最新版本。启动器或 Bun 升级仍走 npm 流程。

## 选择设备和运行任务

确认设备在线。自动模式优先选择能执行任务的空闲设备，其次选择运行任务较少的设备。任务数相同时，优先选择近期 CPU 和内存压力较低的设备，再按最久未派发的顺序轮转。自动任务出队时会重新选设备。项目设置可以覆盖全局选择；选择存储前必须先指定设备。指定设备的任务不会改派，已启动的任务不会迁移。

**并发和排队**：升级 Worker 并使用 `bangent-node` 0.7.0+ 后，不同项目在同一设备上默认没有并发数上限。若已有 `config.json` 中设置了 `maxConcurrentTasks`（正整数），仍会遵守这个限制；删除该字段，检查配置并重启，即可取消限制。旧客户端仍只有一个执行位。Docker 的 CPU、内存限制按容器计算；Host 共享本机资源。每个项目复用原工作区和缓存，跨设备同一项目也只能同时运行一个任务。同一设备上的 GPU 任务之间、使用同一导出存储的任务之间也会串行。

兼容设备暂时没有空位时，Relay 保存待执行命令（整个 Owner 最多排队 64 条），按入队顺序启动可运行的任务。被占用的项目不阻塞其他项目。排队不占用项目写租约，可从设备与存储设置停止任务。出队时删除暂存命令并重新读取环境变量和 Home 资源。不要在命令中写入密钥。未配对、离线或不兼容的设备不会接收新任务。

**会话监控**：私密会话的输入框上方显示排队位置或用量摘要，点开可查看运行任务数、CPU 和内存的最近一分钟曲线与峰值。约每 2 秒采样，曲线只保留在当前页面。任务 CPU 的 100% 表示占满一个核心，节点 CPU 的 100% 表示用满节点可用的全部算力。Linux 节点按逻辑核数、进程可用 CPU 列表和可见的 cgroup 配额取最小值，允许小数核。内存受限时显示 cgroup 上限，已用量扣除非活跃文件缓存；否则按系统总量减空闲量估算，含缓存。Host 通过 `ps` 和进程组估算 CPU 与常驻内存（共享页可能重复计算），Docker 读取 `docker stats`。任务数据暂不可用时只标示节点数据；不支持指标的节点只显示状态。

**设备在线却无法执行命令？** 在「设置 → 设备与存储」刷新设备状态。开启「执行命令时附带 Home 资源」需要 `bangent-node` 0.5.0+，保存了命令环境变量则需要 0.3.0+。等设备空闲后升级并重启客户端，或选择支持所需功能的可信设备。关闭[可选的 Home 挂载](pi-resources.zh-CN.md)不影响 Pi 读取全局资源。若提示无法确认派发结果，请先核对原任务和实际改动，不要直接重试。

在私密会话中运行以下 shell 任务：

```sh
pwd
printf 'hello\n' > example.txt
mkdir -p node_modules
printf 'only here\n' > node_modules/local
for i in 1 2 3; do echo "$i"; sleep 2; done
```

观察实时输出，关闭再打开会话。在原设备运行 `cat example.txt node_modules/local` 应看到两行。接着执行 `mv example.txt moved.txt`，切换至另一台新配对的设备，验证 `cat moved.txt; test ! -e example.txt; test ! -e node_modules/local`。再运行 `sleep 90` 并点击**停止**，验证取消。设备离线时停止请求会等待设备确认，直到恢复窗口结束。

### 跨项目的命令环境变量

仅在**所有项目及可能执行任务的设备都可信**时，才在 Owner 设置中保存变量。主机和 Docker 模式都会在选中的已配对设备上使用同一组变量，切换设备后无需重新配置。自动模式可能选中任意兼容设备。修改和删除只影响新任务，不影响运行中或断线恢复的任务。请升级 Worker，并将每台 Node 升级至 **0.3.0 或以上**后重启。已保存变量时，指定的旧节点无法接收新任务；请升级、改选其他可信设备或清空变量。未设置变量时旧节点照常工作。Worker 读取设置失败时不会启动新任务。

最多 32 个变量，名称须符合 `[A-Za-z_][A-Za-z0-9_]{0,127}`。每个值按原文传递，UTF-8 编码为 1–4,096 字节，不含 NUL、CR 或 LF。`PATH`、`HOME`、`BASH_ENV`、`LD_*`、`DOCKER_*`、`BANGENT_*` 等执行控制变量为保留名称。不要把值写进聊天、命令参数、`config.json` 或项目文件。在两台设备上分别执行 `test -n "${EXAMPLE_TOKEN:-}" && echo configured`，即可验证已保存的 `EXAMPLE_TOKEN` 是否生效，无需打印值。

Node 不会透传宿主机的任意环境变量，也不把已保存的值写入命令文本或任务记录。Docker 通过附加的标准输入接收变量，不写入容器配置，并对此次任务关闭引擎日志。管理进程会在保存或转发输出前，跨块遮盖标准输出和错误输出中完整匹配的值，断线期间也一样。**这只能防止意外回显。** 命令、依赖、子进程及设备管理员都能读取明文。编码、截取、变形后的输出和任务写入的文件不会被过滤。请使用最小权限的凭据，发生泄漏时及时轮换。

### 哪些状态会保留

- 命令从云端项目的本地副本（`$BANGENT_WORKSPACE`，Docker 下为 `/workspace`）开始执行，请使用相对路径。主机模式使用当前用户的 `HOME`、`PATH` 和非交互式 Bash，不加载交互式 shell 配置。首次拉取及后续检查都校验 SHA-256，只按需下载缺失或损坏的内容，每块不超过 1 MiB。正常结束（包括非零退出码）后，Node 分块暂存变化的文件、可执行位及删除记录；重命名按删除旧路径、新增新路径处理。Worker 根据取出时的版本提交，冲突时中断，不覆盖云端新内容。主动停止不会提交工作区。
- 云端只同步单个不超过 16 MiB 的普通文件，不同步空目录、所有者和时间戳。排除的缓存目录之外不支持链接和特殊文件。相对路径最长 4,096 字符，每段最长 255 字符，不得包含 `..` 路径段、反斜杠、冒号或控制字符。还需满足 Worker 的其他存储限制。
- Docker 模式下，`/cache` 是本机按项目持久化的主目录。同一设备会在仍存在的项目目录（包括子项目）内复用 `node_modules`、`.venv`、`__pycache__`、`.cache`。这些目录和 `.git` 不上传；下次拉取时**不保留** `.git`。切换设备或锁文件变更后按需重新安装依赖。复用缓存意味着信任同项目以前的任务，可在任务中清理缓存。
- 每条命令在主机上有独立的管理进程和进程组，或在 Docker 中有独立容器。「停止」会终止任务进程组，不会撤销对主机文件的修改，也无法保证终止另起会话的进程。请运行前台任务。Relay 增量转发输出，保留最近 100 个任务各约 64K 字符的末尾内容。设备状态不返回命令，但会返回**输出**，不要打印敏感信息。只有未设置变量的 Docker 任务才会在本地轮转日志。
- 关闭标签页不会取消任务。Node 断线后退避重连，按已确认的消息进度接回。客户端重启时根据本地记录接回原任务，重放留存输出，绝不重新执行命令。若客户端不再续期，管理进程会在约两分钟后终止仍在运行的主机任务和带有已保存变量的 Docker 任务。任务丢失、租约过期、任务分派丢失或同步未完成时可能显示 `interrupted`。提交**新任务**前先检查已有副作用。同一任务 ID 只会接回原任务或返回原结果。支持短时断网恢复，不是无限期离线队列。

## 本地策略与存储

停止 Node 后编辑 `config.json`，运行 `bangent-node check` 再启动。`image`、`network`、`cpus`、`memoryMiB` 仅对 Docker 生效。主机模式使用本机网络和操作系统限制，存储列表只是路径别名，不是访问限制。设备不支持 GPU 时移除 `gpu`。示例路径需替换为实际存在的规范化绝对目录。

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

只贡献可信的专用目录。路径必须是明确允许的根目录或其子目录，不允许符号链接、相互重叠、逗号或双引号。不要贡献 `/`、用户主目录、系统目录、Node 状态目录、含凭据、套接字或设备文件的目录。Node 每次访问前重新校验根目录。设备列表只显示存储 ID 和能力，不显示宿主路径，但命令输出可能包含路径。每个导出使用独立 ID，不要将旧 ID 改用于访问权限不同的数据。

- **贡献容量**：先把 NAS 挂载在宿主机上，每个导出由一台 Node 独占管理。文件系统需要支持正常权限及同一文件系统内的原子重命名。Node 只管理导出目录下的 `.bangent-volumes`。选中后每个项目在 `"$BANGENT_MOUNTS/scratch"` 得到独立的持久化目录。任务写入本地副本，Node 检查文件树和配额后在 NAS 上重命名发布；超额时保留原目录。配额统计该卷所有项目数据、冷文件和未完成上传的逻辑字节，**不是**运行时硬盘硬限制。本地和 NAS 均需为暂存、备份预留空间。需要硬限制时请使用文件系统配额。卷和云端工作区不是同一事务。
- **挂载已有目录**：在项目设置中选中设备和目录，主机模式下执行 `cd "$BANGENT_MOUNTS/photos"` 即可进入**原目录**，权限与本机账号一致。已有 Git 仓库可直接使用，无需上传、复制或自动同步。修改立即生效，失败或点击「停止」也不回滚。取消挂载不删除原文件。Docker 模式下同一变量指向 `/mnt`，已有目录只读挂载，不含嵌套挂载。两种模式下，任务都可能复制文件或通过输出披露内容。
- **冷文件**：Worker 可通过内部卷 RPC 将 `bangent-blobs/<sha256>` 存入贡献卷的隔离区。计入配额，不挂载给任务，主机模式仍受本机权限支配。设备忙碌时仍可为工作区拉取读取冷文件，写入和删除需要设备空闲。自行保留备份，在卸载、撤销或更换设备**之前**先把冷文件召回。切换执行设备不会迁移 NAS，也不能使离线冷文件变得可用。
- **GPU**：配置单个设备序号（如 `"0"`）、NVIDIA GPU UUID 或 `"all"`，然后在 Worker 中显式选择 GPU 运行。主机模式仅为调度声明 GPU 可用，不限制本机 GPU 访问。Docker 模式请使用 NVIDIA Container Toolkit 或兼容的 WSL2 引擎以及包含工作负载所需库的本地镜像。macOS 的 Docker Desktop 不提供 NVIDIA GPU。`check` 不执行 GPU 任务，请在兼容主机上选中 GPU 后运行 `nvidia-smi` 验证。

Docker 默认使用本机非 root UID/GID，禁用网络、镜像只读、移除 Linux capabilities、禁止提权、限制 CPU/内存/进程数、提供临时 `/tmp`，不挂载 Docker 套接字及宿主主目录。下载依赖时需显式配置 `"network": "bridge"`，或者将依赖预装到可信的本地镜像中。桥接网络可能访问外网和内网。Docker 不是虚拟机；处理不可信任务时请使用独立机器或虚拟机。Node 不提供入站 shell 接口。

## 撤销、恢复与验证

先召回冷文件、停止运行中的任务，再在 Owner 设备管理中撤销。撤销会断开连接并使设备令牌失效。离线或已撤销的机器仍可能有本地数据或运行中的任务。请检查本机进程或运行 `docker ps -a --filter name=bangent-`。不要删除 `active.json` 或 `active-*.json` 来强制重试，先重启原 Node。重新配对时先停止旧进程，**撤销后**删除原 `credentials.json` 并生成新码。不同 Owner 使用独立的状态目录和存储导出。

设备离线时检查 Worker 地址、系统时间、TLS 和反向代理是否透传 WebSocket 升级及 `Authorization` 请求头。设备一直忙碌时先检查原任务。Docker 启动失败时检查 `docker info`、`docker image inspect bangent-node:local`、文件共享权限和资源。配额或同步错误时检查可用空间、不支持的路径及所选卷。本地数据不能替代备份。

开发环境安装仓库依赖后运行 `bun test packages/node/test`，使用本机 workerd/Miniflare、真实 WebSocket、文件系统和 Bash，替代外部工作区服务。构建好镜像后，以非 root Docker 账号执行下列真实引擎验收。测试会启动容器、验证隔离及缓存/持久化卷复用、在任务中途终止并重启测试客户端，不使用生产 Worker 或生产凭据。

```sh
BANGENT_TEST_DOCKER=1 bun test packages/node/test -t 'CLI and real Docker'
```

Worker 集成：将 SQLite 型 `RelayDO` 绑定为 `RELAY.getByName('owner')`，按项目调用 `WORKSPACES.getByName(projectId)`。网关必须为 `/api/nodes` 和 `/api/nodes/*` 验证 Owner，写操作校验 CSRF。仅将 `/api/node/pair`、`/api/node/connect` 作为机器接入路径，保留升级与请求头。生产环境需绑定 `COMPUTER.getByName('owner')`，其私有 `commandEnvironment()` RPC 返回已保存的变量映射，无变量时返回 `{}`。设备列表的 `environment` 标志只表示支持能力，不表示是否已保存变量。执行命令、读取命令环境和访问卷的 RPC 只供内部使用，不得作为公开 HTTP 路由。
