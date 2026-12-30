import { requireThat } from './text'

export type Area = { key: string; kind: 'heading' | 'item' | 'group' | 'tab'; label: string; parents: Array<string>; list?: string }
export type Entry = { key: string; path: Array<string>; row: string; label: string; kind: string; value: string; editable: boolean }

export function sectionPlan(areas: Array<Area>, entries: Array<Entry>, target: Array<string>) {
  const terms = target.map(t => t.toLowerCase())
  const matches = (label: string) => terms.some(term => label.toLowerCase().includes(term))
  const sections = areas.filter(area => matches(area.label))
  // A repeated title inside the named tab is not a second section. Sibling matches are ambiguous.
  const tabs = sections.filter(area => area.kind === 'tab')
  const owners = tabs.length ? tabs : sections.filter(area => !sections.some(child => child.parents.includes(area.key)))
  const [owner] = owners
  requireThat(owners.length <= 1 && sections.every(area => area === owner || owner.parents.includes(area.key) ||
    area.parents.includes(owner.key)), 'ambiguous-section')
  const candidates = entries.filter(entry => entry.editable && (owner ? entry.path.includes(owner.key) : matches(entry.label)))
  const [first] = candidates
  requireThat(!!first, 'no-section-field')
  const panels = (entry: Entry) => entry.path.filter(key => areas.some(area => area.key === key && area.kind === 'tab'))
  requireThat(candidates.every(entry => Bun.deepEquals(panels(entry), panels(first))), 'ambiguous-section')
  if (!owner && candidates.length > 1) {
    const start = entries.indexOf(first)
    requireThat(terms.some(term => candidates.every((entry, i) => entry.label.toLowerCase().startsWith(term) &&
      entry.row === first.row && Bun.deepEquals(first.path, entry.path) && entries[start + i] === entry)), 'ambiguous-section')
  }
  requireThat(!!first.label && entries.filter(entry => entry.label === first.label).length === 1, 'section-label')
  return { owner: owner?.key ?? 'inline', candidates: candidates.map(entry => entry.key), key: first.key }
}

export type Section = {
  areas: Array<Area>
  entries: Array<Entry>
  visits: Array<{ tap?: string; active: Array<string>; visible: Array<string> }>
  pick: ReturnType<typeof sectionPlan> & { index: number; label: string; kind: string; value: string }
}

export function verifySection(before: Section, current: Section, value: string) {
  const entries = before.entries.map(entry => entry.key === before.pick.key ? { ...entry, value } : entry)
  requireThat(Bun.deepEquals(before.areas, current.areas) && Bun.deepEquals(entries, current.entries) &&
    Bun.deepEquals({ ...before.pick, value }, current.pick), 'section-drift')
}
