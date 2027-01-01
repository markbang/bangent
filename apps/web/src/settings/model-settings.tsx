import { contextWindowLimits, modelKey, modelThinkingLevels } from '@bangent/protocol'
import type { CatalogModel, ModelTuning, SettingsView } from '@bangent/protocol'
import { ApiError } from '@bangent/sdk'
import { Button, CheckItem, ChoiceSelect, Combobox, Disclosure, Icon, TextInput } from '@bangent/ui'
import { breakpoint, color, space, type } from '@bangent/ui/tokens.stylex'
import { create, props } from '@stylexjs/stylex'
import { useRef, useState } from 'react'
import { api } from '../api'
import { useI18n } from '../i18n/locale'

const styles = create({
  section: { marginBlockStart: space.sm },
  stack: { display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: space.md, overflowWrap: 'anywhere' },
  inset: { paddingBlock: space.sm },
  fields: { gridTemplateColumns: { default: 'minmax(0, 1fr) minmax(0, 1fr)', [breakpoint.compact]: 'minmax(0, 1fr)' } },
  row: { display: 'flex', gap: space.sm, alignItems: 'center', flexWrap: 'wrap' },
  levels: { columnGap: space.lg, rowGap: 0 },
  label: { fontSize: type.controlSize, fontWeight: type.controlWeight },
  note: {
    color: color.ink2,
    fontSize: type.captionSize,
    lineHeight: type.captionLineHeight,
    margin: 0,
    fontVariantNumeric: 'tabular-nums',
  },
  error: { color: color.bad },
})

type Notice = 'tuning.saved' | 'tuning.restored' | undefined
type Props = { settings: SettingsView; onChange: (settings: SettingsView) => void }

export function ModelSettings({ settings, onChange }: Props) {
  const { locale, t } = useI18n()
  const [selected, setSelected] = useState(settings.model)
  const [notice, setNotice] = useState<Notice>()
  const [busy, setBusy] = useState(false)
  const model =
    selected === null ? undefined : (settings.models.find((item) => modelKey(item) === selected) ?? settings.models[0])
  const key = model && modelKey(model)
  const options = settings.models.map((item) => ({
    label: `${item.providerName ?? item.provider} / ${item.id}`,
    value: modelKey(item),
  }))
  return (
    <div {...props(styles.section)}>
      <Disclosure
        inline
        trigger={
          <>
            <Icon name="chevron-down" />
            {t('tuning.title')}
            {model && (
              <span {...props(styles.note)}>
                {[model.thinkingLevel, model.contextWindow?.toLocaleString(locale)].filter(Boolean).join(' · ')}
              </span>
            )}
          </>
        }
      >
        <div {...props(styles.stack, styles.inset)}>
          <div inert={busy}>
            <Combobox
              key={settings.modelRevision}
              label={t('tuning.model')}
              clearLabel={t('settings.clearModel')}
              showOptionsLabel={t('settings.showModels')}
              placeholder={t('model.search')}
              emptyText={t('model.noMatch')}
              options={options}
              defaultValue={options.find((item) => item.value === key)}
              onValueChange={(option) => {
                setSelected(option?.value ?? null)
                setNotice(undefined)
              }}
            />
          </div>
          {model && (
            <ModelEditor
              key={`${key}:${settings.modelRevision}`}
              settings={settings}
              model={model}
              onChange={onChange}
              busy={busy}
              setBusy={setBusy}
              setNotice={setNotice}
            />
          )}
          {notice && (
            <p role="status" {...props(styles.note)}>
              {t(notice)}
            </p>
          )}
        </div>
      </Disclosure>
    </div>
  )
}

type EditorProps = Props & {
  model: CatalogModel
  busy: boolean
  setBusy: (busy: boolean) => void
  setNotice: (notice?: Notice) => void
}

function ModelEditor({ settings, model, onChange, busy, setBusy, setNotice }: EditorProps) {
  const { t, locale } = useI18n()
  const form = useRef<HTMLFormElement>(null)
  const [context, setContext] = useState(String(model.contextWindow ?? ''))
  const [output, setOutput] = useState(String(model.maxTokens ?? ''))
  const [levels, setLevels] = useState(model.thinkingLevels ?? [])
  const [level, setLevel] = useState(model.thinkingLevel ?? levels[0])
  const [attempt, setAttempt] = useState(false)
  const [error, setError] = useState<'provider.conflict' | 'tuning.failed'>()
  const key = modelKey(model)
  const { min, max } = contextWindowLimits
  const invalidWindow = !Number.isInteger(Number(context)) || Number(context) < min || Number(context) > max
  const invalidOutput = !Number.isInteger(Number(output)) || Number(output) < 1 || Number(output) > Number(context)

  async function save(reset: boolean) {
    if (busy) {
      return
    }
    setError(undefined)
    setNotice()
    if (!reset && (invalidWindow || invalidOutput || !levels.length)) {
      setAttempt(true)
      requestAnimationFrame(() => form.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus())
      return
    }
    const overrides = { ...settings.modelOverrides }
    if (reset) {
      delete overrides[key]
    } else {
      const tuning: ModelTuning = {
        contextWindow: Number(context),
        maxTokens: Number(output),
        thinkingLevels: levels,
        thinkingLevel: level,
      }
      overrides[key] = tuning
    }
    setBusy(true)
    try {
      onChange(await api.settings.saveModelOverrides(overrides, settings.modelRevision))
      setNotice(reset ? 'tuning.restored' : 'tuning.saved')
    } catch (error) {
      setError(error instanceof ApiError && error.status === 409 ? 'provider.conflict' : 'tuning.failed')
    } finally {
      setBusy(false)
    }
  }
  return (
    <form
      ref={form}
      method="post"
      aria-label={t('tuning.title')}
      aria-busy={busy}
      noValidate
      onSubmit={(event) => {
        event.preventDefault()
        void save(false)
      }}
      {...props(styles.stack)}
    >
      <div {...props(styles.stack, styles.fields)}>
        <TextInput
          type="number"
          label={t('tuning.context')}
          value={context}
          required
          disabled={busy}
          onChange={(event) => {
            setContext(event.target.value)
            setNotice()
          }}
          error={
            attempt && invalidWindow
              ? t('tuning.invalidWindow', { min: min.toLocaleString(locale), max: max.toLocaleString(locale) })
              : undefined
          }
        />
        <TextInput
          type="number"
          label={t('tuning.output')}
          value={output}
          required
          disabled={busy}
          onChange={(event) => {
            setOutput(event.target.value)
            setNotice()
          }}
          error={attempt && invalidOutput ? t('tuning.invalidOutput') : undefined}
        />
      </div>
      <div role="group" aria-label={t('tuning.levels')}>
        <span {...props(styles.label)}>{t('tuning.levels')}</span>
        <div {...props(styles.row, styles.levels)}>
          {modelThinkingLevels.map((item) => (
            <CheckItem
              key={item}
              label={item}
              checked={levels.includes(item)}
              lineThrough={false}
              disabled={busy}
              onChange={(checked) => {
                setNotice()
                const next = modelThinkingLevels.filter((value) => (value === item ? checked : levels.includes(value)))
                setLevels(next)
                if (next.length && !next.some((value) => value === level)) {
                  setLevel(next[0])
                }
              }}
            />
          ))}
        </div>
        {!levels.length && (
          <p role="alert" {...props(styles.note, styles.error)}>
            {t('tuning.invalidLevels')}
          </p>
        )}
      </div>
      {levels.length > 0 && (
        <div inert={busy}>
          <ChoiceSelect
            label={t('tuning.default')}
            options={levels}
            value={level}
            onChange={(value) => {
              setLevel(value)
              setNotice()
            }}
          />
        </div>
      )}
      <p {...props(styles.note)}>{t('tuning.hint')}</p>
      {error && (
        <p role="alert" {...props(styles.note, styles.error)}>
          {t(error)}
        </p>
      )}
      <div {...props(styles.row)}>
        <Button type="submit" variant="fill" disabled={busy}>
          {t(busy ? 'defaults.saving' : 'common.save')}
        </Button>
        {settings.modelOverrides[key] !== undefined && (
          <Button variant="quiet" disabled={busy} onClick={() => void save(true)}>
            {t('tuning.restore')}
          </Button>
        )}
      </div>
    </form>
  )
}
