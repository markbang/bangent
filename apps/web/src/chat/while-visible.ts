/** A foreground lifetime for background reads, independent of the editor, writes and the agent's run. */
export function whileVisible(start: (signal: AbortSignal) => void) {
  const events = new AbortController()
  const options = { signal: events.signal }
  let active: AbortController | undefined
  const stop = () => {
    active?.abort()
    active = undefined
  }
  const update = () => {
    if (document.visibilityState === 'hidden') {stop(); return}
    if (active) {return}
    active = new AbortController()
    start(active.signal)
  }
  document.addEventListener('visibilitychange', update, options)
  window.addEventListener('pagehide', stop, options)
  window.addEventListener('pageshow', update, options)
  update()
  return () => {
    events.abort()
    stop()
  }
}
