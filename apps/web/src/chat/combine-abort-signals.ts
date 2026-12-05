export function combineAbortSignals(...signals: Array<AbortSignal>) {
  if (typeof AbortSignal.any === 'function') {
    return { signal: AbortSignal.any(signals), dispose: () => {} }
  }

  const controller = new AbortController()
  const dispose = () => {
    for (const signal of signals) {signal.removeEventListener('abort', forwardAbort)}
  }
  const forwardAbort = () => {
    const source = signals.find((signal) => signal.aborted)
    if (!source) {return}
    dispose()
    controller.abort(source.reason)
  }
  forwardAbort()
  if (!controller.signal.aborted) {
    for (const signal of signals) {signal.addEventListener('abort', forwardAbort)}
  }
  return { signal: controller.signal, dispose }
}
