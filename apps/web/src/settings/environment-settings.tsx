import type { CommandVariable, SettingsView } from '@bangent/protocol'
import { ApiError } from '@bangent/sdk'
import { Button, TextInput } from '@bangent/ui'
import { border, breakpoint, color, space, type } from '@bangent/ui/tokens.stylex'
import { create, props } from '@stylexjs/stylex'
import { useRef, useState } from 'react'
import { api } from '../api'
import { useI18n } from '../i18n/locale'
import { page } from '../page-styles'

const styles = create({
  stack: { display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: space.sm, overflowWrap: 'anywhere' },
  fields: { gridTemplateColumns: { default: 'minmax(0, 1fr) minmax(0, 1fr)', [breakpoint.compact]: 'minmax(0, 1fr)' } },
  row: { display: 'flex', gap: space.sm, alignItems: 'center', flexWrap: 'wrap' },
  entry: {
    borderBottomWidth: border.hairline,
    borderBottomStyle: 'solid',
    borderBottomColor: color.hairline,
    paddingBottom: space.sm,
  },
  name: { flexGrow: 1, minWidth: 0 },
  note: { color: color.ink2, fontSize: type.captionSize, lineHeight: type.captionLineHeight, margin: 0 },
  error: { color: color.bad },
})

type Props = { variables: Array<CommandVariable>; onChange: (settings: SettingsView) => void }

export function EnvironmentSettings({ variables, onChange }: Props) {
  const { t } = useI18n()
  const [edit, setEdit] = useState<CommandVariable | 'new'>()
  const [remove, setRemove] = useState<CommandVariable>()
  const [name, setName] = useState('')
  const [value, setValue] = useState('')
  const [attempt, setAttempt] = useState(false)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<{ key: 'environment.removed' | 'environment.saved'; name: string }>()
  const [error, setError] = useState<'provider.conflict' | 'environment.failed'>()
  const [reserved, setReserved] = useState(false)
  const form = useRef<HTMLFormElement>(null)
  const existing = edit === 'new' ? undefined : edit
  const invalidName = reserved || !/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(name)
  const duplicate = !existing && variables.some((item) => item.name === name)
  const invalidValue = !value || /[\0\r\n\p{Cs}]/u.test(value) || new TextEncoder().encode(value).length > 4096

  function open(next?: CommandVariable | 'new') {
    setEdit(next)
    setRemove(undefined)
    setName(next && next !== 'new' ? next.name : '')
    setValue('')
    setAttempt(false)
    setReserved(false)
    setNotice(undefined)
    setError(undefined)
  }

  async function submit() {
    if (busy) {
      return
    }
    if (!remove && (invalidName || duplicate || invalidValue)) {
      setAttempt(true)
      requestAnimationFrame(() => form.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus())
      return
    }
    setBusy(true)
    setError(undefined)
    try {
      const saved = remove
        ? await api.settings.removeVariable(remove)
        : await api.settings.saveVariable({ name, value, revision: existing?.revision })
      onChange(saved)
      open()
      setNotice({ key: remove ? 'environment.removed' : 'environment.saved', name: remove?.name ?? name })
    } catch (error) {
      if (!remove && error instanceof ApiError && error.status === 400) {
        setReserved(true)
        setAttempt(true)
      } else {
        setError(error instanceof ApiError && error.status === 409 ? 'provider.conflict' : 'environment.failed')
      }
    } finally {
      setBusy(false)
    }
  }

  return (
    <div {...props(styles.stack)}>
      {variables.map((item) => (
        <div key={item.name} {...props(styles.row, styles.entry)}>
          {remove?.name === item.name ? (
            <>
              <span {...props(styles.name)}>{t('environment.confirm', { name: item.name })}</span>
              <Button variant="quiet" disabled={busy} onClick={() => open()}>
                {t('common.cancel')}
              </Button>
              <Button disabled={busy} onClick={() => void submit()}>
                {t('common.remove')}
              </Button>
            </>
          ) : (
            <>
              <code {...props(page.mono, styles.name)}>{item.name}</code>
              <Button
                variant="quiet"
                aria-label={`${t('environment.replace')} ${item.name}`}
                disabled={!!edit || !!remove}
                onClick={() => open(item)}
              >
                {t('environment.replace')}
              </Button>
              <Button
                variant="quiet"
                aria-label={`${t('common.remove')} ${item.name}`}
                disabled={!!edit || !!remove}
                onClick={() => {
                  open()
                  setRemove(item)
                }}
              >
                {t('common.remove')}
              </Button>
            </>
          )}
        </div>
      ))}
      {edit ? (
        <form
          ref={form}
          method="post"
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="none"
          spellCheck={false}
          noValidate
          aria-labelledby="settings-environment"
          aria-busy={busy}
          onSubmit={(event) => {
            event.preventDefault()
            void submit()
          }}
          {...props(styles.stack)}
        >
          <div {...props(styles.stack, styles.fields)}>
            <TextInput
              label={t('environment.name')}
              value={name}
              placeholder="GH_TOKEN"
              required
              disabled={busy || !!existing}
              maxLength={128}
              error={
                attempt && (invalidName || duplicate)
                  ? t(duplicate ? 'environment.duplicate' : 'environment.invalidName')
                  : undefined
              }
              onChange={(event) => {
                setName(event.target.value)
                setReserved(false)
              }}
            />
            <TextInput
              type="password"
              label={t(existing ? 'environment.newValue' : 'environment.value')}
              value={value}
              autoComplete="off"
              required
              disabled={busy}
              error={attempt && invalidValue ? t('environment.invalidValue') : undefined}
              onChange={(event) => setValue(event.target.value)}
            />
          </div>
          <p {...props(styles.note)}>{t('environment.help')}</p>
          <div {...props(styles.row)}>
            <Button type="submit" variant="fill" disabled={busy}>
              {t(busy ? 'defaults.saving' : 'common.save')}
            </Button>
            <Button variant="quiet" disabled={busy} onClick={() => open()}>
              {t('common.cancel')}
            </Button>
          </div>
        </form>
      ) : (
        !remove && (
          <div {...props(styles.row)}>
            {variables.length < 32 ? (
              <Button onClick={() => open('new')}>{t('environment.add')}</Button>
            ) : (
              <span {...props(styles.note)}>{t('environment.limit')}</span>
            )}
            {notice && (
              <span role="status" {...props(styles.note)}>
                {t(notice.key, { name: notice.name })}
              </span>
            )}
          </div>
        )
      )}
      {error && (
        <p role="alert" {...props(styles.note, styles.error)}>
          {t(error)}
        </p>
      )}
    </div>
  )
}
