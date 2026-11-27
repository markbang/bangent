import { openWorkspace } from '../../server/workspace'

const args = JSON.parse(process.argv[2]!) as {
  data: string
  project: string
  op: 'checkpoint' | 'rewind' | 'hold'
  point: string
  index?: number
  seq?: number
  switchMode?: 'auto' | 'two-step'
  /** A live failure injected first, so the kill lands inside the rollback. */
  fail?: string
}

const ws = await openWorkspace({
  dataDir: args.data,
  switchMode: args.switchMode,
  onPoint(point, detail) {
    if (point === args.fail) throw new Error('injected')
    if (point === args.point && (args.index === undefined || detail.index === args.index)) process.kill(process.pid, 'SIGKILL')
  },
})
if (args.op === 'hold') {
  console.log('ready')
  setInterval(() => {}, 1000)
} else {
  const binding = await ws.bind('ws', args.project, 's1')
  if (args.op === 'checkpoint') await ws.checkpoint(binding, 'manual')
  else await ws.rewind(binding, args.seq!)
  console.error(`child finished without reaching ${args.point}`)
  process.exit(3)
}
