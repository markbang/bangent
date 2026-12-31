import type { Workbench, WorkbenchQuestion } from '@bangent/sdk'

type Expected = Pick<WorkbenchQuestion, 'sessionId' | 'project' | 'title'>
type Receipt = { generation: number; live: boolean; transferred: boolean; decoded: boolean }

declare global {
  interface Window { workReceipt?: () => Receipt }
}

// Follow the page's own read through the login guard's pipe. Never clone or drain the body for the test.
export function observeWorkRead({ scope, expected }: { scope?: string; expected: Expected | null }) {
  const path = scope === undefined ? '/api/workbench' : `/api/workbench?project=${encodeURIComponent(scope)}`
  const url = new URL(path, location.href).href
  const sources = new WeakMap<object, Receipt>()
  let generation = 0
  const browser: Window = window
  const send = browser.fetch.bind(browser)
  browser.fetch = (input, init) => {
    const sent = send(input, init)
    if (input !== path || (init?.method ?? 'GET') !== 'GET') {return sent}
    const id = ++generation
    let bytes = 0
    const receipt: Receipt = {
      generation: id, decoded: false,
      get live() {return init?.signal?.aborted === false},
      get transferred() {
        const entries = performance.getEntriesByName(url, 'resource')
        const entry = entries[id - 1]
        return entries.length === id && 'responseStatus' in entry && entry.responseStatus === 200 &&
          'encodedBodySize' in entry && bytes > 0 && entry.encodedBodySize === bytes
      },
    }
    window.workReceipt = () => receipt
    void sent.then(response => {
      const body = response.body
      if (!body || response.url !== url || response.status !== 200 || response.redirected || response.bodyUsed) {return}
      bytes = Number(response.headers.get('content-length'))
      const pipe = body.pipeThrough.bind(body)
      body.pipeThrough = (pair, options) => {
        Reflect.deleteProperty(body, 'pipeThrough')
        const output = pipe(pair, options)
        sources.set(output, receipt)
        return output
      }
    }, () => {})
    return sent
  }
  const reader: { json: (this: Response) => ReturnType<Response['json']> } = Response.prototype
  const json = reader.json
  reader.json = function () {
    const receipt = this.body && sources.get(this.body)
    const decoded = json.call(this)
    if (receipt) {
      void decoded.then((value: Workbench) => {
        if (!this.bodyUsed || this.status !== 200 || !Array.isArray(value?.waiting) || !Array.isArray(value.followUps)) {return}
        receipt.decoded = expected ? value.waiting.some(row => row.sessionId === expected.sessionId &&
          row.project === expected.project && row.title === expected.title) : !value.waiting.length && !value.followUps.length
      }, () => {})
    }
    return decoded
  }
}
