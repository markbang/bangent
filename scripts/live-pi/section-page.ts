import type { Locator } from '@playwright/test'
import { controls, fields } from './browser-actions'
import { clockPlan } from './clock'
import { sectionPlan } from './section'
import type { Area, Entry, Section } from './section'
import { requireThat } from './text'

// Keep the same visible control ordinals as controls(), including non-text siblings.
async function layout(sheet: Locator) {
  const outline = await sheet.or(fields(sheet)).evaluateAll(([root, ...nodes]) => {
    const areas: Array<Area> = []
    const tabs: Array<{ key: string; id: string; active: boolean; list: string; panel?: string }> = []
    const positions = new Map<Element, { key: string; path: Array<string>; row: string; label?: string }>()
    const panels = new Map<Element, Area>()
    const controlsInOrder = new Set<Element>(nodes)
    const labels = [...root?.querySelectorAll('label') ?? []]
    const visibility = { opacityProperty: true, visibilityProperty: true }
    let valid = !!root && nodes.every(node => root.contains(node))
    function visible(el: Element) {
      const box = el.getBoundingClientRect()
      return !el.closest('[hidden],[inert],[aria-hidden=true]') && box.width > 0 && box.height > 0 &&
        el.checkVisibility(visibility)
    }
    function caption(el: HTMLElement) {return visible(el) ? el.innerText.trim() : ''}
    function walk(parent: Element, prefix: string, ancestors: Array<string>) {
      const headings: Array<{ key: string; level: number }> = []
      const path = [...ancestors]
      for (const [i, child] of [...parent.querySelectorAll<HTMLElement>(':scope > *')].entries()) {
        const key = `${prefix}.${i}`
        const heading = child.matches('h1,h2,h3,h4,h5,h6,[role=heading]')
        if (child.matches('hr,[role=separator]')) {headings.length = 0}
        if (heading) {
          const level = Number(child.getAttribute('aria-level') ?? child.tagName.slice(1)) || 1
          while (headings.length && (headings.at(-1)?.level ?? 0) >= level) {headings.pop()}
          if (visible(child)) {
            areas.push({ key, kind: 'heading', label: caption(child), parents: [...path, ...headings.map(h => h.key)] })
            headings.push({ key, level })
          }
          continue
        }
        if (!visible(child) && !controlsInOrder.has(child)) {continue}
        const parents = [...path, ...headings.map(h => h.key)]
        if (child.matches('li > div > strong:first-child,fieldset > legend')) {
          areas.push({ key, kind: child.matches('strong') ? 'item' : 'group', label: caption(child), parents })
          path.push(key)
          continue
        }
        if (child.matches('[role=tablist]')) {
          const buttons = [...child.querySelectorAll<HTMLElement>('[role=tab]')].filter(visible)
          valid &&= buttons.filter(el => el.getAttribute('aria-selected') === 'true').length === 1
          for (const [j, button] of buttons.entries()) {
            const active = button.getAttribute('aria-selected') === 'true'
            const tab = { key: `${key}.${j}`, id: button.id, active, list: key,
              panel: active ? button.getAttribute('aria-controls') ?? '' : undefined }
            tabs.push(tab)
            valid &&= !!tab.id && !!caption(button) && !button.closest(':disabled,[aria-disabled=true]')
            if (!active) {continue}
            const panel = document.getElementById(button.getAttribute('aria-controls') ?? '')
            if (!panel || !root.contains(panel) || !visible(panel) || !panel.matches('[role=tabpanel]') ||
              panel.getAttribute('aria-labelledby') !== button.id) {valid = false; continue}
            panels.set(panel, { key: tab.key, kind: 'tab', label: caption(button), parents, list: key })
          }
          continue
        }
        if (child.matches('[role=tabpanel]')) {
          const tab = panels.get(child)
          if (!tab) {valid = false; continue}
          areas.push(tab)
          parents.push(tab.key)
        }
        if (child.matches('[role=group][aria-labelledby],section[aria-labelledby]')) {
          const label = document.getElementById(child.getAttribute('aria-labelledby') ?? '')
          if (label && root.contains(label) && caption(label)) {
            areas.push({ key, kind: 'group', label: caption(label), parents: [...parents] })
            parents.push(key)
          }
        }
        if (controlsInOrder.has(child)) {
          const label = visible(child) && labels.find(item => item.control === child)
          positions.set(child, { key, path: parents, row: prefix.slice(0, prefix.lastIndexOf('.')), label: label ? caption(label) : undefined })
        } else {walk(child, key, parents)}
      }
    }
    if (valid) {walk(root, 'sheet', [])}
    return { valid: valid && areas.filter(a => a.kind === 'tab').length === panels.size, areas, tabs,
      positions: nodes.map(node => positions.get(node)) }
  })
  const readings = await controls(sheet)
  requireThat(outline.valid && readings.length === outline.positions.length, 'section-layout')
  const entries = readings.map((field, i) => {
    const position = outline.positions[i]
    requireThat(!!position, 'section-control')
    const { key, path, row } = position
    const { kind, label, value } = field
    const editable = (kind === 'text' || kind === 'textarea') && !!label && position.label === label && !field.group &&
      !field.disabled && !field.unavailable && field.width > 0 && field.height > 0
    return { key, path, row, kind, label, value, editable }
  })
  return { entries, areas: outline.areas, tabs: outline.tabs }
}

const order = new Intl.Collator('en', { numeric: true })
const byKey = (a: { key: string }, b: { key: string }) => order.compare(a.key, b.key)

// Visit each panel through its tab. No lookup of a hidden panel's fields, text or value.
export async function survey(sheet: Locator, target: Array<string>, restore?: Array<string>, afternoon?: Array<string>): Promise<Section> {
  const sections = new Map<string, Area>(), fieldsSeen = new Map<string, Entry>()
  const visits: Section['visits'] = []
  const selected = new Map<string, string>()
  async function read(tap?: string) {
    const view = await layout(sheet)
    const active = view.tabs.filter(tab => tab.active).map(tab => tab.key)
    visits.push({ tap, active, visible: view.entries.map(entry => entry.key) })
    requireThat(!tap || active.includes(tap), 'section-tab')
    for (const area of view.areas) {
      requireThat(!sections.has(area.key) || Bun.deepEquals(sections.get(area.key), area), 'section-layout')
      sections.set(area.key, area)
      if (area.list && !selected.has(area.list)) {selected.set(area.list, area.key)}
    }
    for (const entry of view.entries) {
      requireThat(!fieldsSeen.has(entry.key) || Bun.deepEquals(fieldsSeen.get(entry.key), entry), 'section-switch')
      fieldsSeen.set(entry.key, entry)
    }
    return view
  }
  let view = await read()
  async function activate(tab: typeof view.tabs[number]) {
    const button = sheet.getByRole('tab').nth(view.tabs.indexOf(tab))
    const previous = view.tabs.find(item => item.list === tab.list && item.active)?.panel
    requireThat(!!previous && await button.getAttribute('id') === tab.id, 'section-tab')
    await button.tap()
    // The outgoing panel can still occupy space while the UI SDK finishes its exit.
    await sheet.page().waitForFunction(({ id, previous }) => {
      const next = document.getElementById(id)
      return next?.getAttribute('aria-selected') === 'true' && !document.getElementById(previous)?.getClientRects().length &&
        !!document.getElementById(next.getAttribute('aria-controls') ?? '')?.getClientRects().length
    }, { id: tab.id, previous })
    view = await read(tab.key)
  }
  // Finish nested tab lists before leaving their containing panel.
  for (;;) {
    const next = view.tabs.filter(tab => !sections.has(tab.key)).sort((a, b) => b.key.split('.').length - a.key.split('.').length)[0]
    if (!next) {break}
    await activate(next)
  }
  const areas = [...sections.values()].sort(byKey), entries = [...fieldsSeen.values()].sort(byKey)
  const plan = afternoon ? clockPlan(areas, entries, { morning: target, afternoon }, visits) : sectionPlan(areas, entries, target)
  async function show(keys: Array<string>) {
    for (const area of areas) {
      if (area.list && keys.includes(area.key)) {selected.set(area.list, area.key)}
    }
    for (const area of areas) {
      if (area.list && selected.get(area.list) === area.key) {
        const tab = view.tabs.find(item => item.key === area.key)
        if (tab && !tab.active) {await activate(tab)}
      }
    }
  }
  const chosen = fieldsSeen.get(plan.key)
  requireThat(!!chosen, 'section-field')
  await show(chosen.path)
  const index = view.entries.findIndex(item => item.key === plan.key)
  requireThat(index >= 0, 'section-inactive')
  const { label, kind, value } = view.entries[index]
  const pick = { ...plan, index, label, kind, value }
  if (restore) {await show(restore)}
  return { areas, entries, visits, pick }
}
