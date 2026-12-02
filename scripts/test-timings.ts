/**
 * Merge the per-shard `bun test --timings` files a CI run leaves behind into one file, so the next run fills its shards
 * by recorded file time instead of by order. Usage: `bun scripts/test-timings.ts <out.json> <in.json>...`.
 */
type Timings = { version: 1; files: Record<string, number> }

export function mergeTimings(inputs: Array<Timings>): Timings {
  const files: Record<string, number> = {}
  for (const input of inputs) {Object.assign(files, input.files)}
  return {
    version: 1,
    files: Object.fromEntries(Object.entries(files).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))),
  }
}

export function readTimings(value: unknown): Timings {
  if (typeof value !== 'object' || value === null) {throw new Error('test-timings: expected a JSON object')}
  const version = 'version' in value ? value.version : undefined
  if (version !== 1) {throw new Error(`unknown timings version ${String(version)}`)}
  const raw = 'files' in value ? value.files : undefined
  if (typeof raw !== 'object' || raw === null) {throw new Error('test-timings: expected a files object')}
  const files: Record<string, number> = {}
  for (const [path, ms] of Object.entries(raw)) {
    if (typeof ms !== 'number') {throw new Error(`test-timings: ${path} has no duration in milliseconds`)}
    files[path] = ms
  }
  return { version: 1, files }
}

if (import.meta.main) {
  const [out, ...paths] = process.argv.slice(2)
  if (!out || paths.length === 0) {throw new Error('usage: bun scripts/test-timings.ts <out.json> <in.json>...')}
  const inputs: Array<Timings> = []
  for (const path of paths) {
    const file = Bun.file(path)
    if (await file.exists()) {
      inputs.push(readTimings(await file.json()))
    } else {
      process.stderr.write(`test-timings: ${path} is missing, skipped\n`)
    }
  }
  await Bun.write(out, `${JSON.stringify(mergeTimings(inputs), null, 2)}\n`)
}
