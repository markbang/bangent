import { useEffect, useState } from 'react'
import type { NodeActivity, NodeSummary, ResourceSample } from '@bangent/protocol'
import { Button, Popover } from '@bangent/ui'
import { color, size, space, type } from '@bangent/ui/tokens.stylex'
import { create, props } from '@stylexjs/stylex'
import { api } from '../api'
import { useI18n } from '../i18n/locale'
import { NodeCpu } from '../node-cpu'
import { cached } from '../request-cache'
import { whileVisible } from './while-visible'

const styles = create({
  trigger: {
    maxWidth: '100%', minWidth: 0, alignSelf: 'start', justifySelf: 'start', minHeight: size.touchTarget,
    color: color.ink2, paddingInline: space.xs, fontSize: type.captionSize, lineHeight: type.captionLineHeight,
    fontVariantNumeric: 'tabular-nums', whiteSpace: 'normal', flexWrap: 'wrap', gap: space.sm,
  },
  panel: {
    display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: space.sm, width: 'min(19rem, 78vw)', padding: space.sm,
    fontSize: type.captionSize, lineHeight: type.captionLineHeight, overflowWrap: 'anywhere',
  },
  row: { display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', justifyContent: 'space-between', gap: space.xs },
  number: { fontFamily: type.monoFont, fontVariantNumeric: 'tabular-nums', color: color.ink },
  note: { color: color.ink3 },
  plot: { width: '100%', height: '3rem', display: 'block' },
  mini: { width: '3rem', height: '1.25rem', display: 'block' },
  cpu: { color: color.chart1 },
  used: { color: color.chart2 },
  axis: { color: color.fieldEdge },
})

function bytes(n: number) {
  const unit = n < 1024 ** 3 ? 2 : 3
  return `${Number((n / 1024 ** unit).toFixed(1))} ${unit === 2 ? 'MiB' : 'GiB'}`
}
const percent = (n: number) => `${n}%`
type Trend = { job: NodeActivity; history: Array<ResourceSample> }
function update(jobs: Array<NodeActivity>, previous: Array<Trend>): Array<Trend> {
  return jobs.map(job => {
    const sample = job.task ?? job.metrics
    const last = previous.find(item => item.job.jobId === job.jobId)
    // Never join a machine series to a process group, or draw over a long gap.
    const prior = last && !!last.job.task === !!job.task ? last.history : []
    if (!sample) { return { job, history: [] } }
    const end = prior.at(-1)
    const history = end && sample.at - end.at < 8000 ? prior.filter(p => sample.at - p.at < 60_000 && p.at < sample.at) : []
    return { job, history: [...history.slice(-30), sample] }
  })
}

function Plot({ history, field, mini }: { history: Array<ResourceSample>; field: 'cpu' | 'used'; mini?: boolean }) {
  const { t } = useI18n()
  const last = history.at(-1)
  if (!last) { return null }
  const label = field === 'cpu' ? 'CPU' : t('activity.memory')
  const format = field === 'cpu' ? percent : bytes
  const peak = Math.max(...history.map(p => p[field]))
  const top = Math.max(peak, field === 'cpu' ? 100 : 1)
  const y = (p: ResourceSample) => 43 - 39 * p[field] / top
  const line = history.map(p => `${236 - (last.at - p.at) * 232 / 60_000},${y(p)}`).join(' ')
  const trend = t('activity.trend', { peak: format(peak) })
  return <>
    {!mini && <div {...props(styles.row)}><span>{label} <span {...props(styles.number)}>{format(last[field])}</span></span><span {...props(styles.note)}>{trend}</span></div>}
    <svg viewBox="0 0 240 48" preserveAspectRatio="none" role={mini ? undefined : 'img'} aria-hidden={mini} aria-label={mini ? undefined : `${label} · ${trend}`}
      {...props(mini ? styles.mini : styles.plot, styles[field])}>
      <path d="M3 44 H237" stroke="currentColor" vectorEffect="non-scaling-stroke" {...props(styles.axis)} />
      <polyline points={line} fill="none" stroke="currentColor" strokeWidth="2" vectorEffect="non-scaling-stroke" />
      <circle cx="236" cy={y(last)} r="3" fill="currentColor" />
    </svg>
  </>
}

function Activity({ rows }: { rows: Array<Trend> }) {
  const { t } = useI18n()
  const { job, history } = rows[0]
  const current = job.task ?? job.metrics
  const status = (item: NodeActivity) => !item.online ? t('computer.offline') : item.state === 'queued'
    ? t('activity.queued', { position: item.position }) : t(`activity.${item.state}`)
  const source = t(job.task ? 'activity.task' : 'activity.node')
  return <Popover label={t('activity.title')} triggerTestId="node-activity" trigger={
    <Button variant="quiet" style={styles.trigger} title={t('activity.title')}>
      {job.state !== 'running' || !current ? <span>{status(job)}</span> : null}
      {current && <><span>{source} CPU {percent(current.cpu)}</span><Plot field="cpu" history={history} mini />
        <span>{t('activity.memory')} {bytes(current.used)}</span></>}
      {rows.length > 1 && <span>+{rows.length - 1}</span>}
    </Button>
  }>
    <div {...props(styles.panel)}>
      {rows.map(({ job: item }) => <div key={item.jobId} {...props(styles.row)}>
        <strong>{item.node} · {status(item)}</strong>
        <span {...props(styles.note)}>{item.slots === null
          ? t('activity.count', { used: item.running })
          : t('activity.slots', { used: item.running, total: item.slots })}</span>
      </div>)}
      {current && <>
        <span>{job.task ? t('activity.core') : source}</span>
        <Plot history={history} field="cpu" />
        <Plot history={history} field="used" />
      </>}
      {job.metrics && <div {...props(styles.row, styles.note)}><span>{t('activity.node')} <NodeCpu sample={job.metrics} /></span>
        <span>{bytes(job.metrics.used)} / {bytes(job.metrics.total)}</span></div>}
    </div>
  </Popover>
}

function NodeSummaryPanel({ nodes, open, setOpen }: { nodes: Array<NodeSummary>; open: boolean; setOpen: (next: boolean) => void }) {
  const { t } = useI18n()
  const online = nodes.filter(node => node.online)
  const label = t('activity.devices', { online: online.length, total: nodes.length })
  return <Popover label={label} open={open} onOpenChange={setOpen} triggerTestId="node-summary" trigger={
    <Button variant="quiet" style={styles.trigger}>{label}
      {online.length === 1 && online[0].metrics && <span>CPU {percent(online[0].metrics.cpu)} · {bytes(online[0].metrics.used)}</span>}
    </Button>
  }>
    <div {...props(styles.panel)}>
      {nodes.map(node => <div key={node.id}>
        <div {...props(styles.row)}><strong>{node.name}</strong>{node.version ? `v${node.version}` : t('activity.legacy')}</div>
        <div {...props(styles.row, styles.note)}>
          <span>{node.online ? t('activity.count', { used: node.running }) : t('computer.offline')}</span>
          {node.queued > 0 && <span>{t('activity.queuedCount', { count: node.queued })}</span>}
        </div>
        {node.metrics && <div {...props(styles.row, styles.number)}><span><NodeCpu sample={node.metrics} /></span>
          <span>{bytes(node.metrics.used)} / {bytes(node.metrics.total)}</span></div>}
      </div>)}
    </div>
  </Popover>
}

export function SessionActivity({ session, running, computer }: { session: string; running: boolean; computer?: boolean }) {
  const [nodes, setNodes] = useState<Array<NodeSummary>>([])
  const [open, setOpen] = useState(false)
  const [rows, setRows] = useState<Array<Trend>>([])
  useEffect(() => whileVisible(signal => {
    let timer: ReturnType<typeof setTimeout>
    let retries = 2
    const poll = async () => {
      let delay = 0
      try {
        const enabled = computer ?? (await cached('node-config', () => api.config(), 300_000)).computer
        if (!enabled || signal.aborted) { return }
        const { jobs, nodes: current } = await api.computer.activity(session, { signal: AbortSignal.any([signal, AbortSignal.timeout(6500)]) })
        if (signal.aborted) { return }
        retries = 2
        setNodes(current ?? [])
        if (jobs.length) { setOpen(false) }
        setRows(previous => update(jobs, previous))
        // A background job outlives its turn. Idle nodes report only once a minute.
        delay = jobs.length ? 2000 : running ? 1500 : open ? 4000 : current?.length ? 60_000 : 0
      } catch {
        if (signal.aborted) { return }
        setRows([])
        setNodes([])
        if (running || retries > 0) { delay = 3000; retries-- }
      }
      if (delay && !signal.aborted) { timer = setTimeout(() => void poll(), delay) }
    }
    void poll()
    signal.addEventListener('abort', () => { clearTimeout(timer) }, { once: true })
  }), [session, running, computer, open])
  if (rows.length) { return <Activity rows={rows} /> }
  return nodes.length ? <NodeSummaryPanel nodes={nodes} open={open} setOpen={setOpen} /> : null
}
