import { ApiError, createClient } from '@bangent/sdk'
import type { SharedSession } from '@bangent/sdk'
import { focusRing } from '@bangent/ui'
import { color, size, space, type } from '@bangent/ui/tokens.stylex'
import { create, props } from '@stylexjs/stylex'
import { useEffect, useState } from 'react'
import { useI18n } from '../i18n/locale'
import { page } from '../page-styles'
import { readablePrompt } from './memory-text'
import { SharedTranscript } from './message-list'

const { shared } = createClient()
const styles = create({
  document: { WebkitTapHighlightColor: 'transparent' },
  header: { display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: space.xs, paddingBlockEnd: space.xl },
  access: { color: color.ink2, fontSize: type.captionSize, lineHeight: type.captionLineHeight },
  title: { overflowWrap: 'anywhere', textWrap: 'balance' },
  signIn: { minWidth: size.touchTarget },
})
const pollIntervalMs = 1500
const retryIntervalMs = 5000
const requestTimeoutMs = 10_000

type SharedViewState = {
  sessionId: string
  session?: SharedSession
  status: 'loading' | 'ready' | 'retry' | 'unavailable'
}

const isHidden = () => typeof document !== 'undefined' && document.visibilityState === 'hidden'

export function SharedSessionPage({ sessionId }: { sessionId: string }) {
  const { locale, t } = useI18n()
  const [state, setState] = useState<SharedViewState>(() => ({ sessionId, status: 'loading' }))
  useEffect(() => {
    let disposed = false
    let stopped = false
    let inFlight: { cancel: () => void } | null = null
    let timer: ReturnType<typeof setTimeout> | undefined

    const clearPollTimer = () => {
      if (timer !== undefined) {
        clearTimeout(timer)
        timer = undefined
      }
    }
    const abortInFlight = () => {
      if (inFlight) {
        const active = inFlight
        inFlight = null
        active.cancel()
      }
    }
    const schedule = (delay: number) => {
      clearPollTimer()
      if (disposed || stopped || isHidden()) {return}
      timer = setTimeout(() => {
        timer = undefined
        void poll()
      }, delay)
    }
    const poll = async () => {
      if (disposed || stopped || isHidden() || inFlight) {return}
      clearPollTimer()
      const request = new AbortController()
      let timedOut = false
      const requestTimeout = setTimeout(() => {
        timedOut = true
        request.abort()
      }, requestTimeoutMs)
      const active = {
        cancel: () => {
          clearTimeout(requestTimeout)
          request.abort()
        },
      }
      inFlight = active
      let delay = pollIntervalMs
      try {
        const next = await shared.session(sessionId, { signal: request.signal })
        if (disposed || inFlight !== active || request.signal.aborted) {return}
        setState({ sessionId, session: next, status: 'ready' })
      } catch (error) {
        if (disposed || inFlight !== active || (request.signal.aborted && !timedOut)) {return}
        if (error instanceof ApiError && (error.status === 404 || error.status === 403)) {
          stopped = true
          setState({ sessionId, session: undefined, status: 'unavailable' })
          return
        }
        setState((prev) => ({
          sessionId,
          session: prev.sessionId === sessionId ? prev.session : undefined,
          status: 'retry',
        }))
        delay = retryIntervalMs
      } finally {
        clearTimeout(requestTimeout)
        if (inFlight === active) {inFlight = null}
      }
      schedule(delay)
    }
    const onVisibilityChange = () => {
      if (isHidden()) {
        clearPollTimer()
        abortInFlight()
      } else {
        void poll()
      }
    }
    const onOnline = () => {
      if (!isHidden()) {void poll()}
    }
    document.addEventListener('visibilitychange', onVisibilityChange)
    window.addEventListener('online', onOnline)
    void poll()
    return () => {
      disposed = true
      clearPollTimer()
      abortInFlight()
      document.removeEventListener('visibilitychange', onVisibilityChange)
      window.removeEventListener('online', onOnline)
    }
  }, [sessionId])
  const current = state.sessionId === sessionId ? state : { sessionId, session: undefined, status: 'loading' as const }
  const { session, status } = current
  const title = session ? readablePrompt(session.title) || t('memory.untitled') : (status === 'unavailable' ? t('shared.notShared') : status === 'retry' ? t('shared.reconnecting') : t('shared.loading'))
  useEffect(() => { document.title = `${title} · bangent` }, [title])
  return <main lang={locale === 'zh' ? 'zh-CN' : 'en'} {...props(page.column, page.document, styles.document)}>
    <header {...props(styles.header)}>
      {session && <span {...props(styles.access)}>{t('shared.readOnly')}</span>}
      <h1 {...props(page.title, styles.title)}>{title}</h1>
    </header>
    {session ? <SharedTranscript messages={session.messages} userLabel={t('common.user')} /> : null}
    {!session && status === 'unavailable' ? <a href={`/login?next=${encodeURIComponent(`/s/${sessionId}`)}`} {...props(page.link, styles.signIn, focusRing.ring)}>{t('shared.signIn')}</a> : null}
  </main>
}
