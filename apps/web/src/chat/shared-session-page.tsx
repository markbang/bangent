import { ApiError, createClient } from '@bangent/sdk'
import type { SharedSession } from '@bangent/sdk'
import { create, props } from '@stylexjs/stylex'
import { useEffect, useState } from 'react'
import { page } from '../page-styles'
import { SharedTranscript } from './message-list'

const { shared } = createClient()
const styles = create({ title: { overflowWrap: 'anywhere' } })

export function SharedSessionPage({ sessionId }: { sessionId: string }) {
  const zh = navigator.language.startsWith('zh')
  const [session, setSession] = useState<SharedSession>()
  const [status, setStatus] = useState<'loading' | 'retry' | 'unavailable'>('loading')
  useEffect(() => {
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    const refresh = async () => {
      let delay = 1500
      try {
        const next = await shared.session(sessionId, { signal: controller.signal })
        if (!controller.signal.aborted) {setSession(next)}
      } catch (error) {
        if (controller.signal.aborted) {return}
        setSession(undefined)
        if (error instanceof ApiError && (error.status === 404 || error.status === 403)) {setStatus('unavailable'); return}
        setStatus('retry')
        delay = 5000
      }
      if (!controller.signal.aborted) {timer = setTimeout(() => void refresh(), delay)}
    }
    void refresh()
    return () => { controller.abort(); clearTimeout(timer) }
  }, [sessionId])
  const title = session?.title ?? (status === 'unavailable' ? (zh ? '此会话未分享' : 'Session not shared') : status === 'retry' ? (zh ? '正在重新连接…' : 'Reconnecting…') : (zh ? '正在载入…' : 'Loading…'))
  useEffect(() => { document.title = `${title} · bangent` }, [title])
  return <main lang={zh ? 'zh' : 'en'} {...props(page.column, page.document)}>
    <header {...props(page.header)}><h1 {...props(page.title, styles.title)}>{title}</h1></header>
    {session ? <SharedTranscript messages={session.messages} userLabel={zh ? '用户' : 'User'} /> : null}
    {!session && status === 'unavailable' ? <a href={`/login?next=${encodeURIComponent(`/s/${sessionId}`)}`} {...props(page.link)}>{zh ? '登录' : 'Sign in'}</a> : null}
  </main>
}
