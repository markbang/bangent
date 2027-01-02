import { piAdapters } from '@bangent/protocol'
import type { PiChange, PiPreferences, Project } from '@bangent/protocol'
import { Button, CheckItem, ChoiceSelect, Disclosure, TextInput } from '@bangent/ui'
import { color, space, type } from '@bangent/ui/tokens.stylex'
import { create, props } from '@stylexjs/stylex'
import { useEffect, useState } from 'react'
import { api } from '../api'
import { useI18n } from '../i18n/locale'
import { forget } from '../request-cache'

const styles = create({
  stack: { display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: space.md, overflowWrap: 'anywhere' },
  row: { display: 'flex', gap: space.sm, alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap' },
  note: { color: color.ink2, fontSize: type.captionSize, lineHeight: type.captionLineHeight, margin: 0 },
  error: { color: color.bad },
})
const upstream = {
  'pi-web-access': 'nicobailon/pi-web-access',
  'pi-background-tasks': 'ismailsaleekh/pi-background-tasks',
  'billion-context': 'ranxianglei/billion-context',
}

export function PiSettings({ onMountChange, homeUnsupported }: {
  onMountChange: (mount: boolean) => void
  homeUnsupported: boolean
}) {
  const { t } = useI18n()
  const [projects, setProjects] = useState<Array<Project>>([])
  const [project, setProject] = useState<string>()
  const [state, setState] = useState<PiPreferences>()
  const [query, setQuery] = useState('')
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const [changed, setChanged] = useState(false)
  const [reload, setReload] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    void Promise.all([api.projects({ signal }), api.settings.pi(project, { signal })]).then(([list, data]) => {
      if (signal.aborted) {return}
      setProjects(list.projects)
      setState(data)
      onMountChange(data.mount)
    }).catch(() => {if (!signal.aborted) {setFailed(true)}})
    return () => controller.abort()
  }, [project, reload, onMountChange])

  async function save(change: PiChange) {
    if (busy) {return}
    setBusy(true)
    setChanged(false)
    try {
      const saved = await api.settings.changePi(change)
      setState(saved)
      onMountChange(saved.mount)
      setChanged(true)
      forget('session:')
    } catch {setFailed(true)} finally {setBusy(false)}
  }
  if (failed) {return <div {...props(styles.row)}>
    <span role="alert" {...props(styles.error)}>{t('pi.failed')}</span>
    <Button onClick={() => {setFailed(false); setState(undefined); setChanged(false); setProject(undefined); setReload(n => n + 1)}}>{t('common.retry')}</Button>
  </div>}
  if (!state || state.project !== project) {return <span role="status">{t('common.loading')}</span>}
  const { revision, hash, trusted } = state
  const scope = (id?: string) => projects.find(item => item.id === id)?.path ?? t('pi.global')
  const matches = piAdapters.filter(name => `${name} ${t(`pi.${name}`)}`.toLowerCase().includes(query.trim().toLowerCase()))
  return <div aria-busy={busy} {...props(styles.stack)}>
    <ChoiceSelect label={t('pi.scope')} value={scope(project)} options={[scope(), ...projects.map(p => p.path)]}
      onChange={value => {if (!busy) {setChanged(false); setProject(projects.find(p => p.path === value)?.id)}}} />
    {project ? <>
      <CheckItem label={t('pi.trust')} checked={trusted} disabled={busy} lineThrough={false}
        onChange={value => void save({ revision, project, trusted: value })} />
      <p {...props(styles.note)}>{t('pi.projectHint')}</p>
    </> : <>
      <p {...props(styles.note)}>{t('pi.homeHint')}</p>
      <Disclosure trigger={t('pi.mount')}>
        <p {...props(styles.note)}>{t('pi.mountHint')}</p>
        <CheckItem label={t('pi.share')} checked={state.mount} disabled={busy} lineThrough={false}
          onChange={mount => void save({ revision, mount })} />
      </Disclosure>
      {state.mount && homeUnsupported && <p role="status" {...props(styles.note, styles.error)}>{t('pi.mountUnsupported')}</p>}
    </>}
    {state.invalid && <p role="alert" {...props(styles.note, styles.error)}>{t('pi.invalid')}</p>}
    <TextInput label={t('pi.search')} value={query} onChange={event => setQuery(event.target.value)} />
    {!matches.length && <p role="status" {...props(styles.note)}>{t('pi.none')}</p>}
    {matches.map(adapter => {
      const override = state.switches[adapter]
      const enabled = (project && !trusted ? undefined : override) ?? state.inherited[adapter] ?? false
      const disabled = busy || state.invalid || (!!project && !trusted)
      return <div key={adapter}>
        <div {...props(styles.row)}>
          <CheckItem label={adapter} checked={enabled} disabled={disabled} lineThrough={false} describedBy={`hint-${adapter}`}
            onChange={value => void save({ revision, hash, project, adapter, enabled: value })} />
          {project && (override === undefined || !trusted ? <span {...props(styles.note)}>{t('pi.inherited')}</span> :
            <Button variant="quiet" disabled={disabled} onClick={() => void save({ revision, hash, project, adapter, enabled: null })}>{t('pi.reset')}</Button>)}
        </div>
        <p id={`hint-${adapter}`} {...props(styles.note)}>{t(`pi.${adapter}`)}{' '}
          <a href={`https://github.com/${upstream[adapter]}`} target="_blank" rel="noreferrer">{t('pi.upstream')}</a>
        </p>
      </div>
    })}
    {changed && <span role="status" {...props(styles.note)}>{t('pi.saved')}</span>}
    {!!state.detected.length && <p {...props(styles.note)}>{t('pi.detected')} {state.detected.join(', ')}</p>}
    {!!state.skipped.length && <p {...props(styles.note)}>{t('pi.skipped')} {state.skipped.join(', ')}</p>}
  </div>
}
