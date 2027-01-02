import { providerApis, providerBase, validProviderHeader, validProviderModel } from '@bangent/protocol'
import type { ManagedProvider, ProviderApi, ProviderDraft, SettingsView } from '@bangent/protocol'
import { ApiError } from '@bangent/sdk'
import { Button, ChoiceSelect, Combobox, Icon, Menu, Textarea, TextInput, focusRing } from '@bangent/ui'
import { border, breakpoint, color, space, type } from '@bangent/ui/tokens.stylex'
import { create, props } from '@stylexjs/stylex'
import { Link } from '@tanstack/react-router'
import { useId, useRef, useState } from 'react'
import { api } from '../api'
import { useI18n } from '../i18n/locale'
import { page } from '../page-styles'

const styles = create({
  stack: { display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: space.md, overflowWrap: 'anywhere' },
  field: { display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: space.xs },
  row: { display: 'flex', gap: space.sm, alignItems: 'center', flexWrap: 'wrap' },
  action: { flex: '1 1 12rem', gap: space.md, color: color.ink, whiteSpace: 'normal', overflowWrap: 'anywhere', paddingBlock: space.sm },
  between: { justifyContent: 'space-between' },
  entry: {
    borderBottomWidth: border.hairline,
    borderBottomColor: color.hairline,
    borderBottomStyle: 'solid',
    paddingBottom: space.md,
  },
  name: { minWidth: 0, flex: '1 1 12rem' },
  pair: {
    display: 'grid',
    gridTemplateColumns: { default: 'minmax(0, 1fr) minmax(0, 1fr) auto', [breakpoint.compact]: 'minmax(0, 1fr)' },
    alignItems: 'end',
    gap: space.sm,
  },
  compact: { justifySelf: 'start', marginInlineStart: `calc(${space.sm} * -1)` },
  label: { fontSize: type.controlSize, fontWeight: type.controlWeight },
  note: { color: color.ink2, fontSize: type.captionSize, lineHeight: type.captionLineHeight, margin: 0 },
  error: { color: color.bad },
})
const protocols = {
  'openai-responses': 'OpenAI Responses',
  'openai-completions': 'OpenAI Chat Completions',
  'anthropic-messages': 'Anthropic Messages',
  'google-generative-ai': 'Gemini',
}
const choices = providerApis.map((id) => protocols[id])
type Action = 'save' | 'test' | 'fetch'
type EditorProps = { existing?: ManagedProvider; settings: SettingsView; saved: (view: SettingsView) => void; cancel: () => void }
const idsOf = (text: string) => [
  ...new Set(
    text
      .split(/[,，\n]/)
      .map((id) => id.trim())
      .filter(Boolean),
  ),
]
const secret = (value: string) => /^[\u0020-\u007e]{1,4096}$/.test(value.trim())
const conflict = (error: unknown) => error instanceof ApiError && error.status === 409

function ProviderEditor({ existing, settings, saved, cancel }: EditorProps) {
  const { t } = useI18n()
  const id = useId()
  const form = useRef<HTMLFormElement>(null)
  const [name, setName] = useState(existing?.config.name ?? '')
  const [protocol, setProtocol] = useState<ProviderApi>(existing?.config.api ?? 'openai-responses')
  const [url, setUrl] = useState(existing?.config.baseUrl ?? '')
  const [key, setKey] = useState('')
  const [headers, setHeaders] = useState(() => existing?.headerNames.map((name) => ({ id: name, name, value: '' })) ?? [])
  const [modelText, setModelText] = useState(existing?.config.models.join('\n') ?? '')
  const [found, setFound] = useState<Array<string>>([])
  const [busy, setBusy] = useState<Action>()
  const [attempt, setAttempt] = useState<Action>()
  const [error, setError] = useState('')
  const [connected, setConnected] = useState('')
  const baseUrl = providerBase(url)
  const keep = existing?.config.api === protocol && existing.config.baseUrl === baseUrl
  const models = idsOf(modelText)
  const available = found.filter((model) => !models.includes(model))
  const cleanName = name.trim().toLowerCase()
  const invalidName =
    !cleanName ||
    cleanName.length > 80 ||
    settings.providers.some(
      (item) => item.id !== existing?.id && (item.managed ? item.config.name : item.id).toLowerCase() === cleanName,
    )
  const invalidKey = !(keep && !key) && !secret(key)
  const names = headers.map((h) => h.name.trim().toLowerCase())
  const invalidHeader = headers.findIndex(
    (h, i) =>
      !validProviderHeader(names[i]) ||
      names.indexOf(names[i]) !== i ||
      (!secret(h.value) && !(keep && !h.value && existing.headerNames.includes(names[i]))),
  )
  const invalidModels = !models.length || models.length > 256 || !models.every(validProviderModel)
  const modelError = attempt && attempt !== 'fetch' && invalidModels
  function reset(credentials = true) {
    setError('')
    setConnected('')
    if (credentials) {
      setFound([])
    }
  }
  function updateHeader(index: number, change: { name?: string; value?: string }) {
    reset()
    setHeaders(headers.map((h, i) => (index === i ? { ...h, ...change } : h)))
  }
  async function run(action: Action) {
    if (busy) {
      return
    }
    setAttempt(action)
    reset(action === 'fetch')
    if (invalidName || !baseUrl || invalidKey || invalidHeader >= 0 || (invalidModels && action !== 'fetch')) {
      requestAnimationFrame(() => form.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus())
      return
    }
    if (action === 'save' && !existing && settings.providers.filter((p) => p.managed).length >= 32) {
      setError(t('provider.limit'))
      return
    }
    const draft: ProviderDraft = {
      ...(existing && { id: existing.id, revision: existing.revision }),
      name: name.trim(),
      api: protocol,
      baseUrl,
      ...(key && { apiKey: key.trim() }),
      headers: headers.map(({ name, value }) => ({ name: name.trim(), ...(value && { value: value.trim() }) })),
      models: action === 'fetch' ? [] : models,
    }
    setBusy(action)
    try {
      if (action === 'save') {
        saved(await api.settings.saveManagedProvider(draft))
      } else if (action === 'test') {
        await api.settings.testProvider(draft)
        setConnected(models[0])
      } else {
        const result = await api.settings.discoverModels(draft)
        setFound(result.models)
        if (!models.length && result.models.length === 1) {
          setModelText(result.models[0])
        }
      }
    } catch (error) {
      setError(
        t(
          conflict(error)
            ? 'provider.conflict'
            : action === 'fetch'
              ? 'provider.manual'
              : action === 'test'
                ? 'provider.failed'
                : 'provider.error',
        ),
      )
    } finally {
      setBusy(undefined)
    }
  }
  return (
    <form
      ref={form}
      aria-labelledby="settings-providers"
      aria-busy={!!busy}
      autoComplete="off"
      autoCapitalize="none"
      spellCheck={false}
      autoCorrect="off"
      noValidate
      method="post"
      onSubmit={(event) => {
        event.preventDefault()
        void run('save')
      }}
      {...props(styles.stack)}
    >
      <TextInput
        label={t('provider.name')}
        required
        maxLength={80}
        value={name}
        disabled={!!busy}
        error={attempt && invalidName ? t('provider.invalidName') : undefined}
        onChange={(e) => {
          reset(false)
          setName(e.target.value)
        }}
      />
      <div inert={!!busy}>
        <ChoiceSelect
          label={t('provider.protocol')}
          value={protocols[protocol]}
          options={choices}
          onChange={(value) => {
            reset()
            setProtocol(providerApis[choices.indexOf(value)])
          }}
        />
      </div>
      <TextInput
        label={t('provider.url')}
        value={url}
        maxLength={1024}
        autoComplete="off"
        placeholder={
          protocol === 'google-generative-ai'
            ? 'https://generativelanguage.googleapis.com/v1beta'
            : protocol === 'anthropic-messages'
              ? 'https://api.anthropic.com/v1'
              : 'https://api.openai.com/v1'
        }
        required
        disabled={!!busy}
        error={attempt && !baseUrl ? t('provider.invalidUrl') : undefined}
        onChange={(e) => {
          reset()
          setUrl(e.target.value)
        }}
      />
      <div {...props(styles.field)}>
        <TextInput
          label={t('provider.key')}
          type="password"
          value={key}
          required={!keep}
          maxLength={4096}
          autoComplete="off"
          placeholder={keep ? t('provider.keep') : undefined}
          disabled={!!busy}
          error={attempt && invalidKey ? t('provider.invalidKey') : undefined}
          onChange={(e) => {
            reset()
            setKey(e.target.value)
          }}
        />
        {existing && !keep && <p {...props(styles.note)}>{t('provider.changed')}</p>}
        {headers.map((header, index) => (
          <div key={header.id} {...props(styles.pair)}>
            <TextInput
              label={t('provider.header')}
              value={header.name}
              autoComplete="off"
              disabled={!!busy}
              maxLength={80}
              error={attempt && invalidHeader === index ? t('provider.invalidHeaders') : undefined}
              onChange={(e) => updateHeader(index, { name: e.target.value })}
            />
            <TextInput
              label={t('provider.value')}
              type="password"
              value={header.value}
              autoComplete="off"
              disabled={!!busy}
              maxLength={4096}
              placeholder={keep && existing.headerNames.includes(names[index]) ? t('provider.keep') : undefined}
              onChange={(e) => updateHeader(index, { value: e.target.value })}
            />
            <Button
              variant="quiet"
              disabled={!!busy}
              onClick={() => {
                reset()
                setHeaders(headers.filter((item) => item.id !== header.id))
              }}
            >
              {t('common.remove')}
            </Button>
          </div>
        ))}
        {headers.length < 12 && (
          <Button
            variant="quiet"
            style={styles.compact}
            disabled={!!busy}
            onClick={() => {
              reset()
              setHeaders([...headers, { id: crypto.randomUUID(), name: '', value: '' }])
            }}
          >
            {t('provider.addHeader')}
          </Button>
        )}
      </div>
      <div {...props(styles.field)}>
        <div {...props(styles.row, styles.between)}>
          <label htmlFor={id} {...props(styles.label)}>
            {t('provider.models')}
          </label>
          <Button disabled={!!busy} onClick={() => void run('fetch')}>
            {busy === 'fetch' ? t('common.loading') : t('provider.fetch')}
          </Button>
        </div>
        {available.length > 0 && (
          <div inert={!!busy}>
            <Combobox
              key={available.length}
              label={t('provider.found', { count: available.length })}
              clearLabel={t('settings.clearModel')}
              showOptionsLabel={t('settings.showModels')}
              placeholder={t('model.search')}
              emptyText={t('model.noMatch')}
              options={available.map((value) => ({ label: value, value }))}
              onValueChange={(item) => {
                if (item) {
                  reset(false)
                  setModelText([...models, item.value].join('\n'))
                }
              }}
            />
          </div>
        )}
        <Textarea
          id={id}
          aria-label={t('provider.models')}
          aria-describedby={`${id}-help`}
          aria-invalid={!!modelError}
          mono
          rows={3}
          disabled={!!busy}
          autoComplete="off"
          value={modelText}
          onChange={(e) => {
            reset(false)
            setModelText(e.target.value)
          }}
        />
        <p id={`${id}-help`} {...props(styles.note, modelError && styles.error)}>
          {modelError ? t('provider.invalidModels') : t('provider.ids')}
        </p>
      </div>
      <div {...props(styles.field)}>
        {error && (
          <p role="alert" {...props(styles.note, styles.error)}>
            {error}
          </p>
        )}
        <p role="status" {...props(styles.note)}>
          {connected ? t('provider.connected', { model: connected }) : t('provider.cost')}
        </p>
        <div {...props(styles.row)}>
          <Button variant="fill" type="submit" disabled={!!busy}>
            {busy === 'save' ? t('defaults.saving') : t('common.save')}
          </Button>
          <Button disabled={!!busy} onClick={() => void run('test')}>
            {busy === 'test' ? t('diagnostics.running') : t('provider.test')}
          </Button>
          {settings.models.length > 0 && (
            <Button variant="quiet" disabled={!!busy} onClick={cancel}>
              {t('common.cancel')}
            </Button>
          )}
        </div>
      </div>
    </form>
  )
}

export function ProviderSettings({ settings, onChange }: { settings: SettingsView; onChange: (view: SettingsView) => void }) {
  const { t } = useI18n()
  const [editor, setEditor] = useState<ManagedProvider | 'new' | undefined>(() => (settings.models.length ? undefined : 'new'))
  const [confirm, setConfirm] = useState('')
  const [removing, setRemoving] = useState(false)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  function edit(value?: ManagedProvider | 'new') {
    setError('')
    setNotice('')
    setConfirm('')
    setEditor(value)
  }
  async function remove(provider: ManagedProvider) {
    setRemoving(true)
    setError('')
    setNotice('')
    try {
      const next = await api.settings.removeProvider(provider.id, provider.revision)
      edit(next.models.length ? undefined : 'new')
      onChange(next)
    } catch (error) {
      setError(t(conflict(error) ? 'provider.conflict' : 'provider.error'))
    } finally {
      setRemoving(false)
    }
  }
  if (editor) {
    return (
      <ProviderEditor
        settings={settings}
        existing={editor === 'new' ? undefined : editor}
        cancel={() => edit()}
        saved={(view) => {
          edit()
          setNotice(t('provider.saved'))
          onChange(view)
        }}
      />
    )
  }
  return (
    <div {...props(styles.stack)}>
      <div {...props(styles.row, styles.between)}>
        <Button variant="fill" disabled={removing} onClick={() => edit('new')}><Icon name="plus" tone="inherit" />{t('provider.add')}</Button>
      </div>
      {settings.providers.map(provider => {
        const name = provider.managed ? provider.config.name : provider.id
        const description = <span {...props(styles.name)}>
          <span {...props(styles.label)}>{name}</span>
          <span {...props(styles.note)}>{provider.managed ? ` · ${protocols[provider.config.api]}` : ` · ${t('provider.secret')}`}</span>
        </span>
        return <div key={provider.id} {...props(styles.row, styles.entry)}>
          {provider.managed ? <>
            <Button block variant="quiet" style={styles.action} aria-label={`${t('common.edit')} ${name}`}
              disabled={removing} onClick={() => edit(provider)}>
              <Icon name="plug" />{description}
              <span {...props(styles.note)}>{t('settings.providerCount', { count: provider.config.models.length })}</span>
              <Icon name="chevron-right" />
            </Button>
            <Menu align="end" trigger={<Button variant="quiet" disabled={removing} aria-label={`${t('settings.more')}: ${name}`}><Icon name="more-horizontal" /></Button>}
              items={[{ label: t('common.delete'), icon: 'trash', tone: 'danger' }]}
              onSelect={() => {setNotice(''); setConfirm(provider.id)}} />
            {confirm === provider.id && <div {...props(styles.field)}>
              <p {...props(styles.note)}>{t('provider.confirm', { name })}</p>
              <div {...props(styles.row)}>
                <Button disabled={removing} onClick={() => setConfirm('')}>{t('common.cancel')}</Button>
                <Button variant="quiet" style={styles.error} disabled={removing} onClick={() => void remove(provider)}>{t('common.delete')}</Button>
              </div>
            </div>}
          </> : description}
        </div>
      })}
      {error && (
        <p role="alert" {...props(styles.note, styles.error)}>
          {error}
        </p>
      )}
      <div {...props(styles.row, styles.between)}>
        {notice && (
          <div role="status" {...props(styles.row)}>
            <span {...props(styles.note)}>{notice}</span>
            <Link to="/" {...props(page.link, focusRing.ring)}>
              {t('provider.chat')}
            </Link>
          </div>
        )}
      </div>
    </div>
  )
}
