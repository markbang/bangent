import type {
  ComputerInfo,
  Device,
  Devices,
  FileManifest,
  Pairing,
  Placement,
  ProjectBrief,
  WorkspaceInfo,
} from '@bangent/protocol'
import { Button, CheckItem, ChoiceSelect, Disclosure, Icon, IconButton, Textarea, TextInput, SegmentedControl } from '@bangent/ui'
import { color, radius, size, space, type } from '@bangent/ui/tokens.stylex'
import { create, props } from '@stylexjs/stylex'
import { useEffect, useState } from 'react'
import { api } from '../api'
import { useI18n } from '../i18n/locale'
import { NodeCpu } from '../node-cpu'
import { page } from '../page-styles'

const styles = create({
  stack: { display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: space.sm, overflowWrap: 'anywhere' },
  row: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: space.sm },
  name: { flexGrow: 1, textAlign: 'start', whiteSpace: 'normal', minWidth: 0, overflowWrap: 'anywhere' },
  item: { whiteSpace: 'normal', paddingBlock: space.md, color: color.ink, gap: space.md },
  title: { display: 'block', fontSize: type.bodySize, fontWeight: type.controlWeight },
  detail: { display: 'block', marginBlockStart: space.xs, fontWeight: 'normal' },
  status: { display: 'inline-flex', alignItems: 'center', flexShrink: 0, gap: space.sm },
  dot: { display: 'block', width: size.dot, height: size.dot, borderRadius: radius.pill, backgroundColor: color.ink3 },
  online: { backgroundColor: color.ok },
  running: { backgroundColor: color.ember },
  list: { margin: 0, display: 'grid', gap: space.lg, paddingBlock: space.lg },
  value: { margin: 0, textAlign: 'end' },
  tabs: { marginBottom: space.md },
  toolbar: { display: 'flex', gap: space.sm, alignItems: 'center', flexWrap: 'wrap', marginBottom: space.md },
  leading: { marginInlineEnd: 'auto' },
  note: {
    color: color.ink2,
    fontSize: type.captionSize,
    lineHeight: type.captionLineHeight,
    fontVariantNumeric: 'tabular-nums',
    margin: 0,
  },
  alert: { color: color.bad },
  code: { userSelect: 'all', overflowWrap: 'anywhere' },
  button: { justifySelf: 'start', minHeight: size.touchTarget },
  inset: { paddingBlock: space.md },
})
const { computer } = api
const platform = (item: Device) => [item.platform, item.arch, item.gpu && 'GPU'].filter(Boolean).join(' · ')
const label = (node: Device) => `${node.name} · ${node.id.slice(0, 6)}`
function bytes(n: number) {
  const unit = n < 1024 ? 0 : Math.min(4, Math.floor(Math.log2(n) / 10))
  return `${Number((n / 1024 ** unit).toFixed(1))} ${['B', 'KiB', 'MiB', 'GiB', 'TiB'][unit]}`
}
const capacity = (nodes: Array<Device>) =>
  bytes(nodes.flatMap((node) => node.storage).reduce((sum, s) => (s.kind === 'volume' ? sum + s.quotaBytes : sum), 0))

function useAction() {
  const { t } = useI18n()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function run(action: () => Promise<void>) {
    if (busy) {
      return
    }
    setError('')
    setBusy(true)
    try {
      await action()
    } catch (error) {
      setError(error instanceof Error && error.message ? error.message : t('computer.error'))
    } finally {
      setBusy(false)
    }
  }
  return {
    busy,
    run,
    alert: error && (
      <p role="alert" {...props(styles.note, styles.alert)}>
        {error}
      </p>
    ),
  }
}

function PairCode({ pairing, close }: { pairing: Pairing; close: () => void }) {
  const { t, locale } = useI18n()
  const [status, setStatus] = useState('')
  async function copy() {
    try {
      await navigator.clipboard.writeText(pairing.code)
      setStatus(t('computer.copied'))
    } catch {
      setStatus(t('transcript.copyFailed'))
    }
  }
  return (
    <div {...props(styles.stack)}>
      <p {...props(styles.note)}>{t('computer.pairHelp')}</p>
      <code {...props(page.mono, styles.code)}>npm install -g bangent-node</code>
      <code {...props(page.mono, styles.code)}>bangent-node pair {window.location.origin}</code>
      <p {...props(styles.note)}>{t('computer.pairCode')}</p>
      <code {...props(page.mono, styles.code)}>{pairing.code}</code>
      <span {...props(styles.note)}>
        {t('computer.expires', { time: new Date(pairing.expiresAt).toLocaleTimeString(locale) })}
      </span>
      <div {...props(styles.row)}>
        <Button onClick={() => void copy()}>{t('computer.copy')}</Button>
        <span role="status" {...props(styles.note)}>
          {status}
        </span>
        <Button variant="quiet" onClick={close}>
          {t('common.close')}
        </Button>
      </div>
      <code {...props(page.mono, styles.code)}>bangent-node start</code>
    </div>
  )
}

export function ComputerSettings({ section, target, select, needsEnvironment, needsHome, onHomeUnsupported }: {
  section: string
  target: string | undefined
  select: (id?: string) => void
  needsEnvironment: boolean
  needsHome: boolean
  onHomeUnsupported: (unsupported: boolean) => void
}) {
  const { t } = useI18n()
  const { run, busy, alert } = useAction()
  const [data, setData] = useState<{ info: ComputerInfo; nodes: Array<Device> }>()
  const [pairing, setPairing] = useState<Pairing>()
  const [query, setQuery] = useState('')
  const [remove, setRemove] = useState('')
  const [refresh, setRefresh] = useState(0)
  const [notice, setNotice] = useState('')
  const { nodes = [], info } = data ?? {}
  useEffect(() => {
    const abort = new AbortController()
    const options = { signal: abort.signal }
    void Promise.all([computer.info(options), computer.devices(undefined, options)])
      .then(([next, devices]) => {
        if (!abort.signal.aborted) {
          setData({ info: next, nodes: devices.nodes })
          const online = devices.nodes.filter(node => node.online)
          onHomeUnsupported(online.length > 0 && !online.some(node => node.piHome))
          setNotice('')
        }
      })
      .catch(() => {
        if (!abort.signal.aborted) {
          setNotice(t('computer.error'))
        }
      })
    return () => abort.abort()
  }, [refresh, t, onHomeUnsupported])
  useEffect(() => {
    if (!pairing) {
      return
    }
    const abort = new AbortController()
    const timer = setInterval(() => {
      if (pairing.expiresAt <= Date.now()) {
        setNotice(t('computer.expired'))
        setPairing(undefined)
        return
      }
      if (document.hidden) {
        return
      }
      void computer
        .devices(undefined, { signal: abort.signal })
        .then(({ nodes: current }) => {
          if (
            !abort.signal.aborted &&
            current.some((device) => device.online && !nodes.some((n) => n.id === device.id && n.online))
          ) {
            setPairing(undefined)
            setRefresh((n) => n + 1)
          }
        })
        .catch(() => {})
    }, 4000)
    return () => {
      clearInterval(timer)
      abort.abort()
    }
  }, [pairing, nodes, t])
  function revoke(id: string) {
    void run(async () => {
      await computer.revoke(id)
      select()
      setRemove('')
      setRefresh((n) => n + 1)
    })
  }
  const refreshAction = <IconButton name="rotate-ccw" label={t('follow.refresh')} onClick={() => setRefresh(n => n + 1)} />
  const messages = <>{notice && <p role="status" {...props(styles.note)}>{notice}</p>}{alert}</>
  if (!info) {return <div {...props(styles.row)}>{notice ? messages : t('common.loading')}{refreshAction}</div>}
  const node = section === 'devices' ? nodes.find(item => item.id === target) : undefined
  const storage = section === 'storage'
  const project = section === 'projects' || storage ? info.projects.find(item => item.id === target) : undefined
  const back = <Button variant="quiet" style={styles.leading} onClick={() => {setRemove(''); select()}}>
    <Icon name="arrow-left" />{t(node ? 'settings.devices' : storage ? 'settings.storage' : 'settings.projects')}
  </Button>
  const status = (item: Device) => <span {...props(styles.status, styles.note)}>
    <span {...props(styles.dot, item.online && (item.busy ? styles.running : styles.online))} />
    {t(!item.online ? 'computer.offline' : item.busy ? 'computer.busy' : 'computer.online')}
  </span>
  const mode = (item: Device) => item.executor === 'host' ? t('computer.host') : item.executor && 'Docker'
  const upgradeFor = (item: Device) => needsHome && !item.piHome ? 'computer.homeUpgrade'
    : needsEnvironment && !item.environment ? 'environment.upgrade' : undefined
  const support = (flag: boolean | undefined) => t(flag ? 'settings.supported' : 'settings.unsupported')
  if (node) {
    const placed = info.projects.some(item => item.tiers.some(tier => tier.node === node.id))
    const upgrade = upgradeFor(node)
    const facts = [
      [t('settings.platform'), platform(node)], [t('settings.access'), mode(node)],
      [t('settings.tasks'), node.online && node.running !== undefined && (node.slots === null || node.slots === undefined
        ? t('activity.count', { used: node.running }) : t('activity.slots', { used: node.running, total: node.slots }))],
      ['Runtime', node.runtime ? `v${node.runtime.version} · ${node.runtime.build.toUpperCase()} · ${node.runtime.channel}` : t('activity.legacy')],
      [t('settings.capacity'), capacity([node])], [t('settings.environment'), support(node.environment)],
      [t('pi.mount'), support(node.piHome)],
    ] as const
    return <div {...props(styles.stack)}>
      <div {...props(styles.toolbar)}>{back}{refreshAction}</div>
      <div {...props(styles.row)}><h3 {...props(page.heading)}>{label(node)}</h3>{status(node)}</div>
      <dl {...props(styles.list)}>{facts.map(([title, value]) => value && <div key={title} {...props(styles.row)}>
        <dt {...props(styles.note)}>{title}</dt><dd {...props(styles.value)}>{value}</dd>
      </div>)}</dl>
      {node.runtime && <p {...props(styles.note)}>
        {node.runtime.launcher && `CLI ${node.runtime.launcher} · `}Protocol {node.runtime.protocol} · {t('activity.capabilities')}: {Object.entries(node.runtime.capabilities).map(([key, revision]) => `${key} v${revision}`).join(', ')}
      </p>}
      {node.metrics && <p {...props(styles.note)}><NodeCpu sample={node.metrics} /> · {t('activity.memory')} {bytes(node.metrics.used)} / {bytes(node.metrics.total)}</p>}
      {upgrade && node.platform && <p role="status" {...props(styles.note, styles.alert)}>{t(upgrade)}</p>}
      {placed && <p {...props(styles.note)}>{t('computer.inUse')}</p>}
      {remove === node.id && (
        <div {...props(styles.row)}>
          <span>{t('computer.revokeCheck', { name: node.name })}</span>
          <Button variant="quiet" onClick={() => setRemove('')}>
            {t('common.cancel')}
          </Button>
          <Button disabled={busy || node.busy || placed} onClick={() => revoke(node.id)}>
            {t('computer.revoke')}
          </Button>
        </div>
      )}
      {remove !== node.id && <Button variant="quiet" style={[styles.button, styles.alert]} disabled={busy || node.busy || placed} onClick={() => setRemove(node.id)}>
        {t('computer.revoke')}
      </Button>}
      {messages}
    </div>
  }
  if (section === 'devices') {
    return <div {...props(styles.stack)}>
      <div {...props(styles.toolbar)}>
        <span {...props(styles.note, styles.leading)}>{t('settings.devicesCount', { online: nodes.filter(item => item.online).length, total: nodes.length })}</span>
        {refreshAction}
        {!pairing && <Button variant="fill" disabled={busy} onClick={() => void run(async () => {
          setNotice('')
          setPairing(await computer.pair())
        })}><Icon name="plus" tone="inherit" />{t('computer.pair')}</Button>}
      </div>
      {pairing && <PairCode pairing={pairing} close={() => setPairing(undefined)} />}
      {!nodes.length && <p {...props(styles.note)}>{t('computer.empty')}</p>}
      {nodes.map(item => {
        const upgrade = upgradeFor(item)
        return <Button key={item.id} block variant="quiet" style={styles.item} onClick={() => select(item.id)}>
        <Icon name="monitor" size={20} />
        <span {...props(styles.name)}>
          <span {...props(styles.title)}>{item.name}</span>
          <span {...props(styles.note, styles.detail)}>{[platform(item), mode(item), item.runtime && `v${item.runtime.version}`].filter(Boolean).join(' · ')}</span>
          {item.platform && upgrade && <span {...props(styles.detail, styles.note, styles.alert)}>{t(upgrade)}</span>}
        </span>
        {status(item)}<Icon name="chevron-right" />
      </Button>})}
      {messages}
    </div>
  }
  if (project) {
    return <div {...props(styles.stack)}>
      <div {...props(styles.toolbar)}>{back}{refreshAction}</div>
      <h3 {...props(page.heading)}>{project.name}</h3>
      <ProjectSettings key={project.id} project={project} storage={storage} s3={info.s3} refresh={refresh} changed={() => setRefresh(n => n + 1)} />
      {messages}
    </div>
  }
  const projects = info.projects.filter(item => item.name.toLowerCase().includes(query.trim().toLowerCase()))
  return <div {...props(styles.stack)}>
    {storage && <>
      <p {...props(styles.note)}>{t('computer.storage', {
        files: bytes(info.projects.reduce((sum, item) => sum + item.bytes, 0)), attachments: bytes(info.attachments),
      })}</p>
      <p {...props(styles.note)}>{t('computer.capacity', { online: capacity(nodes.filter(item => item.online)), total: capacity(nodes) })}</p>
      {nodes.some(item => item.storage.length > 0) && <Disclosure trigger={t('settings.volumes')}>
        {nodes.flatMap(item => item.storage.map(store => <p key={`${item.id}:${store.id}`} {...props(styles.note)}>
          {item.name} · {store.id} · {store.kind === 'volume' ? bytes(store.quotaBytes) : t(store.readOnly ? 'computer.read' : 'computer.write')}
        </p>))}
      </Disclosure>}
      <h3 {...props(page.heading, styles.inset)}>{t('settings.projectStorage')}</h3>
    </>}
    <div {...props(styles.toolbar)}>
      <div {...props(styles.name)}><TextInput hideLabel label={t('nav.searchProjects')} placeholder={t('nav.searchProjects')} value={query} onChange={event => setQuery(event.target.value)} /></div>
      {refreshAction}
    </div>
    {!projects.length && <p {...props(styles.note)}>{t(query ? 'nav.noMatchingProjects' : 'settings.noProjects')}</p>}
    {projects.map(item => <Button key={item.id} block variant="quiet" style={styles.item} onClick={() => select(item.id)}>
      <Icon name={item.isHome ? 'home' : 'folder'} size={20} />
      <span {...props(styles.name)}><span {...props(styles.title)}>{item.name}</span>
        <span {...props(styles.note, styles.detail)}>{t('computer.workspace', { files: item.files, bytes: bytes(item.bytes), version: item.version })}</span>
      </span>
      <Icon name="chevron-right" />
    </Button>)}
    {messages}
  </div>
}

function ProjectSettings({
  project,
  storage,
  s3,
  refresh,
  changed,
}: {
  project: WorkspaceInfo
  storage: boolean
  s3: boolean
  refresh: number
  changed: () => void
}) {
  const { t, locale } = useI18n()
  const { busy, run, alert } = useAction()
  const [devices, setDevices] = useState<Devices>()
  const [brief, setBrief] = useState<ProjectBrief>()
  const [failed, setFailed] = useState(false)
  const [saved, setSaved] = useState(false)
  const [tab, setTab] = useState(storage ? 'storage' : 'general')
  const { id } = project
  useEffect(() => {
    const abort = new AbortController()
    const options = { signal: abort.signal }
    void Promise.all([computer.devices(id, options), computer.brief(id, options)])
      .then(([next, current]) => {
        if (abort.signal.aborted) {
          return
        }
        setDevices(next)
        setBrief(current)
        setFailed(false)
      })
      .catch(() => {
        if (!abort.signal.aborted) {
          setFailed(true)
        }
      })
    return () => abort.abort()
  }, [id, refresh])
  if (failed) {
    return (
      <p role="alert" {...props(styles.note, styles.alert)}>
        {t('computer.error')}
      </p>
    )
  }
  if (!devices || !brief) {
    return <p {...props(styles.note)}>{t('common.loading')}</p>
  }
  const { nodes, selection } = devices
  const selected = nodes.find((node) => node.id === selection.nodeId)
  const update = (changes: Partial<typeof selection>) => {
    setDevices({ ...devices, selection: { ...selection, ...changes } })
    setSaved(false)
  }
  return (
    <div {...props(styles.stack, styles.inset)}>
      <span id="project-settings" {...props(page.mono, styles.note)}>{id}</span>
      <SegmentedControl labelledBy="project-settings" style={styles.tabs} wrap value={tab} onChange={value => { setTab(value); setSaved(false) }}
        options={[{ value: 'general', label: t('settings.general') }, { value: 'runtime', label: t('settings.devices') }, { value: 'storage', label: t('settings.storage') }]} />
      {tab === 'runtime' && !nodes.length && <p {...props(styles.note)}>{t('computer.empty')}</p>}
      {tab === 'runtime' && nodes.length > 0 && (
        <>
          <ChoiceSelect
            label={t('computer.device')}
            value={selected ? label(selected) : t('computer.auto')}
            options={[t('computer.auto'), ...nodes.map(label)]}
            onChange={(value) => update({ nodeId: nodes.find((n) => label(n) === value)?.id ?? null, storage: [], gpu: false })}
          />
          {(selected ? selected.executor === 'host' : nodes.some((n) => n.executor === 'host')) && (
            <p {...props(styles.note)}>{t('computer.hostAccess')}</p>
          )}
          <CheckItem
            label={t('computer.gpu')}
            checked={selection.gpu}
            lineThrough={false}
            disabled={busy || (selected && !selected.gpu)}
            onChange={(gpu) => update({ gpu })}
          />
          {selected?.storage.map((store) => (
            <CheckItem
              key={store.id}
              lineThrough={false}
              disabled={busy}
              label={t('computer.mount', {
                path: `${selected.executor === 'host' ? '$BANGENT_MOUNTS' : '/mnt'}/${store.id}`,
                mode: t(store.readOnly ? 'computer.read' : store.kind === 'directory' ? 'computer.live' : 'computer.write'),
              })}
              checked={selection.storage.includes(store.id)}
              onChange={(on) =>
                update({
                  storage: on ? [...selection.storage, store.id] : selection.storage.filter((value) => value !== store.id),
                })
              }
            />
          ))}
        </>
      )}
      {tab === 'runtime' && devices.jobs
        .filter((job) => ['queued', 'starting', 'running', 'stopping'].includes(job.state))
        .map((job) => (
          <div key={job.jobId} {...props(styles.row)}>
            <span>
              {job.state === 'queued' && `${t('activity.waiting')} · `}{nodes.find((n) => n.id === job.nodeId)?.name} · {new Date(job.createdAt).toLocaleTimeString(locale)}
            </span>
            <Button
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  await computer.stop(job.jobId)
                  changed()
                })
              }
            >
              {t('computer.stop')}
            </Button>
          </div>
        ))}
      {tab === 'general' && <>
      <span>{t('computer.brief')}</span>
      <Textarea
        aria-label={t('computer.brief')}
        rows={3}
        value={brief.body}
        disabled={busy}
        onChange={(event) => {
          setBrief({ ...brief, body: event.target.value })
          setSaved(false)
        }}
      />
      </>}
      {(tab === 'general' || (tab === 'runtime' && nodes.length > 0)) && <div {...props(styles.row)}>
        <Button variant="fill"
          disabled={busy}
          onClick={() =>
            void run(async () => {
              if (tab === 'runtime') {await computer.select(id, selection)}
              else {setBrief(await computer.saveBrief(id, brief))}
              setSaved(true)
            })
          }
        >
          {t('common.save')}
        </Button>
        {saved && (
          <span role="status" {...props(styles.note)}>
            {t('computer.saved')}
          </span>
        )}
      </div>}
      {alert}
      {tab === 'storage' && <>
      <p {...props(styles.note)}>{t('computer.workspace', { files: project.files, bytes: bytes(project.bytes), version: project.version })}</p>
      {project.tiers.map(tier => <div key={`${tier.kind}:${tier.node}:${tier.storage}`} {...props(styles.row)}>
        <span>{[tier.kind, nodes.find(n => n.id === tier.node)?.name, tier.storage].filter(Boolean).join(' · ')}</span>
        <span {...props(page.mono)}>{bytes(tier.bytes)}</span>
      </div>)}
      {project.files > 0 && (
        <Disclosure inline trigger={t('computer.move')}>
          <MoveFiles project={id} nodes={nodes} s3={s3} changed={changed} refresh={refresh} />
        </Disclosure>
      )}
      {project.revisions.length > 0 && (
        <Disclosure inline trigger={t('computer.history')}>
          {project.revisions.map((r) => (
            <div key={r.version} {...props(styles.row, styles.note)}>
              <span>
                v{r.version} · {new Date(r.at).toLocaleString(locale)}
              </span>
              <span>
                +{r.changed} −{r.removed}
              </span>
            </div>
          ))}
        </Disclosure>
      )}
      </>}
    </div>
  )
}

function MoveFiles({
  project,
  nodes,
  s3,
  refresh,
  changed,
}: {
  project: string
  nodes: Array<Device>
  s3: boolean
  refresh: number
  changed: () => void
}) {
  const { t } = useI18n()
  const { run, busy, alert } = useAction()
  const [manifest, setManifest] = useState<FileManifest>()
  const [failed, setFailed] = useState(false)
  const [path, setPath] = useState('')
  const [target, setTarget] = useState('')
  useEffect(() => {
    const abort = new AbortController()
    void computer
      .manifest(project, { signal: abort.signal })
      .then((next) => {
        if (!abort.signal.aborted) {
          setFailed(false)
          setManifest(next)
        }
      })
      .catch(() => {
        if (!abort.signal.aborted) {
          setFailed(true)
        }
      })
    return () => abort.abort()
  }, [project, refresh])
  const file = manifest?.files.find((f) => f.path === path) ?? manifest?.files[0]
  if (failed) {
    return (
      <p role="alert" {...props(styles.note, styles.alert)}>
        {t('computer.error')}
      </p>
    )
  }
  if (!manifest || !file) {
    return null
  }
  const places: Array<Placement> = [{ kind: 'cloud' }]
  if (s3) {
    places.push({ kind: 's3' })
  }
  for (const node of nodes) {
    for (const store of node.storage) {
      if (node.online && store.kind === 'volume') {
        places.push({ kind: 'volume', nodeId: node.id, storage: store.id })
      }
    }
  }
  function name(place: Placement) {
    if (place.kind !== 'volume') {
      return place.kind === 's3' ? 'S3' : 'Cloudflare'
    }
    const node = nodes.find((n) => n.id === place.nodeId)
    return `${node ? label(node) : place.nodeId} / ${place.storage}`
  }
  const destinations = places.filter((p) => name(p) !== name(file.location))
  const destination = destinations.find((p) => name(p) === target) ?? destinations[0]
  return (
    <div {...props(styles.stack, styles.inset)}>
      <ChoiceSelect
        label={t('computer.file')}
        value={file.path}
        options={manifest.files.map((f) => f.path)}
        onChange={(value) => {
          setPath(value)
          setTarget('')
        }}
      />
      <span {...props(styles.note)}>
        {t('computer.current', { place: name(file.location) })} · {bytes(file.size)}
      </span>
      {destination && (
        <>
          <ChoiceSelect
            label={t('computer.destination')}
            value={name(destination)}
            options={destinations.map(name)}
            onChange={setTarget}
          />
          <p {...props(styles.note)}>{t('computer.offload')}</p>
          <Button
            disabled={busy}
            style={styles.button}
            onClick={() =>
              void run(async () => {
                await computer.relocate(project, file.path, file.hash, destination)
                changed()
              })
            }
          >
            {t('computer.confirm')}
          </Button>
        </>
      )}
      {alert}
    </div>
  )
}
