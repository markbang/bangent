import type { Rejection } from '../../relay/src/wire'
import type { Command, Relay } from './contracts'

// Tool output and terminal history are shared across clients, not tied to a browser locale.
const reasons: Record<Rejection['rejected'], string> = {
  capability: 'No compatible node provides the required capabilities. · 没有支持所需能力的在线节点。',
  'invalid-input': 'Invalid command or job parameters. · 命令或任务参数无效，请检查命令长度和设备选择。',
  'job-conflict': 'Job ID already in use. Check the original job. · 任务编号已被占用，请检查原任务。',
  unpaired: 'Pair a node in Settings → Devices and storage. · 请先在「设置 → 设备与存储」配对设备。',
  selection: 'Selected node no longer paired. Select another device. · 指定设备已解除配对，请重新选择设备。',
  offline: 'No selected node is online. Check bangent-node and its connection. · 没有符合选择的在线设备，请检查 bangent-node 进程和网络连接。',
  busy: 'The job queue is full. Wait for a slot. · 任务队列已满，请稍后再试。',
  gpu: 'No online node matches the GPU requirement. · 在线设备不满足 GPU 要求，请检查项目的 GPU 设置。',
  storage: 'Selected storage is unavailable on this node. · 所选存储在该设备上不可用，请检查项目的挂载设置。',
  'home-version': 'Home mounting requires bangent-node 0.5.0+. Upgrade and restart the client. · 挂载 Home 资源需要 bangent-node 0.5.0 或更高版本，请升级并重启客户端。',
  'environment-version': 'Command variables require bangent-node 0.3.0+. Upgrade and restart the client. · 命令环境变量需要 bangent-node 0.3.0 或更高版本，请升级并重启客户端。',
  'home-unavailable': 'Cannot load Home resources. Check file availability and mount limits. · 无法加载 Home 资源，请检查文件是否可读、数量和大小是否超限。',
  'environment-unavailable': 'Cannot load command variables. Check owner settings. · 无法加载命令环境变量，请检查所有者设置。',
}

export const unconfirmed = 'Dispatch unconfirmed. The command may have run. Check job status before retrying. · 无法确认派发结果，命令可能已执行。请先检查任务状态，避免重复执行。'

export async function startCommand(relay: Relay, input: Command) {
  try {
    const reply = await relay.start(input)
    if (!('rejected' in reply)) {return reply}
    if (!Object.hasOwn(reasons, reply.rejected)) {return null}
    return { rejected: `Command not started. 未启动命令。${reasons[reply.rejected]}` }
  } catch {
    // An acknowledgement may have been lost after launch. Recover only by the original ID.
    return relay.status(input.jobId).catch(() => null)
  }
}

export function commandOutput(job: { state: string; output: string; error?: string }) {
  // Relay stores fixed interruption reasons, never raw exceptions or device-supplied text.
  return job.state === 'interrupted' && job.error ? [job.output, job.error].filter(Boolean).join('\n') : job.output
}
