export function noticeLine(raw: string) {
  return raw.replaceAll(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, ' ')
    .replaceAll(/(?:[a-z][\w+.-]{0,15}:\/\/|gh[pousr]_|github_pat_|(?:token|password|secret|api[_-]?key)\s*[:=]\s*|bearer\s+)\S+/gi, '[redacted]').trim()
}
