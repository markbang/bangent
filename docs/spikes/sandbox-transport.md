# Agent–sandbox transport / 沙箱通信

| Primary source | Observed practice / 已核实做法 |
| --- | --- |
| [MCP transports, 2025-06-18](https://modelcontextprotocol.io/specification/2025-06-18/basic/transports) | JSON-RPC over stdio for a client-launched subprocess, or Streamable HTTP for an independent service. / 子进程可用标准输入输出，独立服务可用 HTTP。 |
| [Docker Engine](https://docs.docker.com/engine/security/protect-access/) | The local daemon defaults to a Unix socket; SSH and TLS are remote options. / 本地默认 Unix socket，远程可用 SSH 或 TLS。 |
| [E2B envd](https://github.com/e2b-dev/infra/tree/main/packages/envd), [SDK config](https://github.com/e2b-dev/E2B/blob/main/packages/js-sdk/src/connectionConfig.ts) | A daemon inside the sandbox serves SDK calls; the SDK defaults its envd port to 49983. / 沙箱内常驻服务使用专用端口。 |

Recommendation (not a protocol requirement): for the [single-host Compose deployment](../../deploy/docker-compose.yml), keep the tool API and use HTTP over a dedicated shared Unix socket to avoid reserving any workload TCP port. Keep authentication. Validate socket permissions, streaming and reconnection across sandbox restarts before adopting. This is a source comparison, not a runtime test.

建议（非协议要求）：当前单机 Compose 可保留工具 API 和鉴权，改用独立共享 Unix socket，不占项目 TCP 端口。落地前验证权限、流式输出与沙箱重启后的重连；本次仅核对资料，未做运行测试。
