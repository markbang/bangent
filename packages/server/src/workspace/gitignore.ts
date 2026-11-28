/** One compiled `.gitignore` file, with patterns relative to the directory that holds it (gitignore(5)). */
export type GitignoreFile = { base: string; rules: GitignoreRule[] }

type GitignoreRule = { regex: RegExp; negate: boolean; dirOnly: boolean }

export function parseGitignore(base: string, text: string): GitignoreFile {
  const rules: GitignoreRule[] = []
  for (const rawLine of text.split(/\r?\n/)) {
    const rule = compileLine(rawLine)
    if (rule) rules.push(rule)
  }
  return { base, rules }
}

/**
 * Applies the files from the root down; the last matching pattern wins, so lower files override higher ones.
 * Paths are relative to the project root, with `/` separators.
 */
export function isGitignored(files: readonly GitignoreFile[], path: string, isDirectory: boolean): boolean {
  for (let f = files.length - 1; f >= 0; f--) {
    const file = files[f]!
    const relative = file.base === '' ? path : path.slice(file.base.length + 1)
    for (let r = file.rules.length - 1; r >= 0; r--) {
      const rule = file.rules[r]!
      if (rule.dirOnly && !isDirectory) continue
      if (rule.regex.test(relative)) return !rule.negate
    }
  }
  return false
}

function compileLine(rawLine: string): GitignoreRule | undefined {
  let line = stripTrailingSpaces(rawLine)
  if (line === '' || line.startsWith('#')) return undefined
  let negate = false
  if (line.startsWith('!')) {
    negate = true
    line = line.slice(1)
  } else if (line.startsWith('\\!') || line.startsWith('\\#')) {
    line = line.slice(1)
  }
  let dirOnly = false
  if (line.endsWith('/') && !line.endsWith('\\/')) {
    dirOnly = true
    line = line.replace(/\/+$/, '')
  }
  if (line === '') return undefined
  const anchored = line.includes('/')
  if (line.startsWith('/')) line = line.slice(1)
  const body = globToRegex(line)
  const regex = new RegExp(anchored ? `^${body}$` : `(?:^|/)${body}$`)
  return { regex, negate, dirOnly }
}

function stripTrailingSpaces(line: string): string {
  let end = line.length
  while (end > 0 && line[end - 1] === ' ') {
    let backslashes = 0
    for (let i = end - 2; i >= 0 && line[i] === '\\'; i--) backslashes++
    if (backslashes % 2 === 1) break
    end--
  }
  return line.slice(0, end)
}

function globToRegex(glob: string): string {
  let out = ''
  let i = 0
  while (i < glob.length) {
    const c = glob[i]!
    if (c === '*') {
      let stars = 1
      while (glob[i + stars] === '*') stars++
      const atStart = i === 0 || glob[i - 1] === '/'
      const atEnd = i + stars === glob.length || glob[i + stars] === '/'
      if (stars >= 2 && atStart && atEnd) {
        if (i + stars === glob.length) {
          out += i === 0 ? '.*' : '.+'
          i += stars
        } else {
          out += '(?:.*/)?'
          i += stars + 1
        }
      } else {
        out += '[^/]*'
        i += stars
      }
      continue
    }
    if (c === '?') {
      out += '[^/]'
      i++
      continue
    }
    if (c === '[') {
      const cls = readClass(glob, i)
      if (cls) {
        out += cls.regex
        i = cls.end
        continue
      }
      out += '\\['
      i++
      continue
    }
    if (c === '\\' && i + 1 < glob.length) {
      out += escapeRegex(glob[i + 1]!)
      i += 2
      continue
    }
    out += escapeRegex(c)
    i++
  }
  return out
}

const posixClasses: Record<string, string> = {
  alnum: 'a-zA-Z0-9',
  alpha: 'a-zA-Z',
  blank: ' \\t',
  digit: '0-9',
  lower: 'a-z',
  punct: '!-\\/:-@\\[-`{-~',
  space: ' \\t\\n\\r\\f\\v',
  upper: 'A-Z',
  xdigit: '0-9a-fA-F',
}

function readClass(glob: string, start: number): { regex: string; end: number } | undefined {
  let i = start + 1
  let negate = false
  if (glob[i] === '!' || glob[i] === '^') {
    negate = true
    i++
  }
  let body = ''
  let first = true
  while (i < glob.length) {
    const c = glob[i]!
    if (c === ']' && !first) {
      return { regex: `[${negate ? '^/' : ''}${body}]`, end: i + 1 }
    }
    first = false
    if (c === '[' && glob[i + 1] === ':') {
      const close = glob.indexOf(':]', i + 2)
      const name = close === -1 ? undefined : glob.slice(i + 2, close)
      if (name !== undefined && posixClasses[name]) {
        body += posixClasses[name]
        i = close + 2
        continue
      }
    }
    if (c === '\\' && i + 1 < glob.length) {
      body += `\\${glob[i + 1]}`
      i += 2
      continue
    }
    body += c === '-' ? '-' : /[\]\\^]/.test(c) ? `\\${c}` : c
    i++
  }
  return undefined
}

function escapeRegex(c: string): string {
  return /[.*+?^${}()|[\]\\/]/.test(c) ? `\\${c}` : c
}
