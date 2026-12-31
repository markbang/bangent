const segmenter = new Intl.Segmenter('zh', { granularity: 'word' })

export function terms(text: string) {
  const words = new Set<string>()
  const sample = text.slice(0, 1000)
  for (const { segment, isWordLike } of segmenter.segment(sample)) {
    if (isWordLike && segment.length >= 2 && segment.length <= 80 && /[\p{L}\p{N}]/u.test(segment)) {words.add(segment)}
  }
  // ICU can split Chinese names and compounds into individual characters.
  for (const match of sample.matchAll(/(?=(\p{Script=Han}{2}))/gu)) {words.add(match[1])}
  return [...words].sort((a, b) => b.length - a.length).slice(0, 8)
}
