// Only release text that cannot be part of a future match. Values never span a line.
export async function* redact(stream: ReadableStream<Uint8Array>, values: Array<string>): AsyncGenerator<string> {
  const decoder = new TextDecoder('utf-8', { ignoreBOM: true })
  const secrets = [...new Set(values)]
  const longest = Math.max(1, ...secrets.map((value) => value.length))
  let pending = ''
  let covered = 0

  function consume(chunk: string, final = false): string {
    if (!secrets.length) { return chunk }
    const text = pending + chunk
    const end = final ? text.length : Math.max(text.lastIndexOf('\n') + 1, text.length - longest + 1)
    pending = text.slice(end)
    if (!end) { return '' }

    // Find matches on the original text, including overlapping values and shared prefixes.
    const matches = new Uint16Array(end)
    for (const value of secrets) {
      for (let at = text.indexOf(value); at >= 0 && at < end; at = text.indexOf(value, at + 1)) {
        matches[at] = Math.max(matches[at], value.length)
      }
    }
    let result = ''
    for (let at = 0; at < end; at++) {
      if (!matches[at]) { continue }
      if (at >= covered) { result += text.slice(covered, at) + '[REDACTED]' }
      covered = Math.max(covered, at + matches[at])
    }
    result += text.slice(covered, end)
    covered = Math.max(0, covered - end)
    return result
  }

  for await (const data of stream) { yield consume(decoder.decode(data, { stream: true })) }
  yield consume(decoder.decode(), true)
}
