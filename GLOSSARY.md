# Bangent personal computer · 个人电脑

One owner can use the same projects from several devices. / 一位使用者可以通过多台设备处理同一批项目。

## Language · 术语

**Computer · 个人电脑**: One owner's collection of projects, chats and connected resources. / 同一位使用者的项目、会话和已连接资源的整体。

**Project · 项目**: The boundary for a workspace, chats, preferences and memory. / 共享一个工作区、偏好和记忆的一组会话。
_Avoid_: host directory, 宿主目录

**Workspace · 工作区**: The project's authoritative files, independent of which device last ran a command. / 项目的正式文件，不依赖上一次执行命令的设备。
_Avoid_: cache, 缓存

**Node · 节点**: A paired device that contributes compute or storage to a computer. / 已配对、提供算力或存储的设备。
_Avoid_: client, 客户端

**Job · 任务**: One command dispatched to one node, independent of the connection that requested it. / 交给一台节点执行的一次命令，生命周期与发起请求的连接无关。
_Avoid_: chat, 会话

**Volume · 存储卷**: Dedicated storage a node contributes under a quota. / 节点按配额提供的专用存储空间。
_Avoid_: existing directory, 已有目录

**Directory mount · 目录挂载**: A reference to an existing device directory. Removing the reference does not delete the original files. / 对设备已有目录的引用；取消挂载不会删除原文件。
