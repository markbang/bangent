import { expect, test } from 'bun:test'
import { checkEntry } from '../e2e/home-entry'

// Synthetic observations: the text and the fixed parts need 91px before selection and 100.625px after.
function entry(minWidth = 94.25, initial = 94.25, ready = 100.625): Window['homeEntry'] {
  const frames = [initial, ready].map((width, at) => {
    const targets = Object.fromEntries(['project-picker', 'empty-state', '记忆与偏好', 'composer-input', 'attach-button', 'model-button', 'send-button']
      .map((hit, index) => [hit, {
        x: index * 120, y: 40, width: 36, height: 36, hit, visible: true, ownsCenter: true, clear: true, enabled: hit !== 'send-button',
        node: index + 1, probes: Array<'direct'>(3).fill('direct'), available: hit !== 'send-button',
        ...(hit === 'model-button' && {
          width, label: at ? 'Fake 1 · fake' : '未选择模型', labelWidth: at ? 67.625 : 58,
          chrome: { minWidth, borderLeft: 1, paddingLeft: 6, gap: 5, iconWidth: 14, paddingRight: 6, borderRight: 1 },
        }),
      }]))
    return { at, targets, issues: [], typed: '', focus: 'BODY', loadingProject: false, popup: false, location: '/', overflow: 0 }
  })
  const pixels = Math.round(initial) * 36
  const modelHits = frames.map(({ at }) => ({ at, pixels, original: pixels - 4, retained: pixels - 4, covered: 0, foreign: 0 }))
  return { actions: [], frames, modelHits }
}

test('the minimum absorbs none, part or all of a longer label', () => {
  checkEntry(entry(88, 91, 100.625), '/')
  checkEntry(entry(), '/')
  checkEntry(entry(108, 108, 108), '/')
})

test('both boxes need independent evidence, even when the two deltas match', () => {
  for (const width of [100.5, 100.75, 103.875]) {
    expect(() => checkEntry(entry(94.25, 94.25, width), '/')).toThrow()
  }
  expect(() => checkEntry(entry(94.25, 95, 100.625), '/')).toThrow()
  const missing = entry()
  for (const frame of missing.frames) {delete frame.targets['model-button'].chrome}
  expect(() => checkEntry(missing, '/')).toThrow()
})

test('a reserve cannot hide label shrinkage or more than a glyph of growth', () => {
  for (const labelWidth of [57, 72.125]) {
    const log = entry(108, 108, 108)
    log.frames[1].targets['model-button'].labelWidth = labelWidth
    expect(() => checkEntry(log, '/')).toThrow()
  }
})

const violations: Array<[string, (log: Window['homeEntry']) => void]> = [
  ['extra padding', ({ frames }) => {
    const button = frames[1].targets['model-button']
    button.chrome!.paddingRight += 0.25
    button.width += 0.25
  }],
  ['changed minimum', ({ frames }) => {frames[1].targets['model-button'].chrome!.minWidth++}],
  ['shrinking button', ({ frames }) => {frames[1].targets['model-button'].width = 94}],
  ['moved anchor', ({ frames }) => {frames[1].targets['model-button'].x++}],
  ['displaced neighbour', ({ frames }) => {frames[1].targets['send-button'].y++}],
  ['overlap with a stationary neighbour', ({ frames }) => {
    for (const { targets } of frames) {targets['send-button'].x = targets['model-button'].x + 100}
  }],
  ['lost hot pixel', ({ modelHits }) => {modelHits[1].retained--}],
  ['foreign hit', ({ modelHits }) => {modelHits[1].foreign++}],
]

test.each(violations)('rejects %s despite genuine label growth', (_, violate) => {
  const log = entry()
  violate(log)
  expect(() => checkEntry(log, '/')).toThrow()
})

type Entry = Window['homeEntry']
type Picker = NonNullable<NonNullable<Entry['frames'][number]['layer']>['picker']>

const search = { node: 12, owner: 10, id: 'ui-sdk-a-input' }

function modelPicker(trigger: number, editor: number): Picker {
  return {
    trigger, controlsId: 'ui-sdk-a-content', expanded: [trigger, 12],
    contentId: 'ui-sdk-a-content', role: 'listbox', roots: [10],
    searchId: search.id, searchControls: 'ui-sdk-a-content', inputs: [{ node: editor, owner: 0, id: '' }, { ...search }],
    listId: 'ui-sdk-a-list', lists: [13], controllers: [trigger, 12], roles: [10, 13],
  }
}

function covered(modal = false) {
  const log = entry()
  const frame = structuredClone(log.frames[1])
  const target = modal ? '记忆与偏好' : 'model-button'
  const node = frame.targets[target].node
  log.actions.push({ at: 2, kind: 'pointerdown', target, node }, { at: 2.1, kind: 'click', target, node, opened: 10 })
  frame.at = 3
  frame.intent = 'tools'
  frame.popup = true
  frame.layer = { click: 1, root: 10, backdrop: modal ? 11 : undefined, frozen: modal ? [12] : [] }
  const title = frame.targets['empty-state']
  title.clear = false
  title.probes[2] = { front: 10, under: title.node, hit: 'DIV' }
  const button = frame.targets['attach-button']
  button.clear = button.ownsCenter = false
  button.hit = null
  if (modal) {
    button.enabled = false
    button.inert = 12
    button.probes = [10, 11, 11].map(front => ({ front, under: 0, frozen: 12, hit: 'DIV' }))
  } else {
    log.actions[1].search = 12
    log.actions[1].list = 13
    frame.layer.picker = modelPicker(node, frame.targets['composer-input'].node)
    button.probes[1] = { front: 10, under: button.node, hit: 'INPUT' }
  }
  log.frames.push(frame, { ...structuredClone(log.frames[1]), at: 4 })
  log.modelHits.push({ ...log.modelHits[1], at: 3 }, { ...log.modelHits[1], at: 4 })
  return log
}

test('independent edge and centre hits survive the verified picker and a modal freeze, then restore directly', () => {
  const picker = covered()
  picker.modelHits[2].retained--
  picker.modelHits[2].covered++
  checkEntry(picker, '/')
  checkEntry(covered(true), '/')
})

test('the independent composer combobox stays a checked background target while the picker owns its search', () => {
  const log = covered()
  const editor = log.frames[2].targets['composer-input']
  checkEntry(log, '/')
  editor.clear = false
  editor.probes[0] = { front: 10, under: search.node, hit: 'INPUT' }
  expect(() => checkEntry(log, '/')).toThrow()
})

test('both controls may switch to the registered list without changing the witnessed picker instance', () => {
  const log = covered()
  const next = structuredClone(log.frames[2])
  next.at = 3.5
  const picker = next.layer?.picker
  if (!picker) {throw new Error('Missing picker')}
  picker.role = 'presentation'
  picker.roles = [13]
  picker.controlsId = picker.searchControls = picker.listId
  log.frames.splice(3, 0, next)
  log.modelHits.splice(3, 0, { ...log.modelHits[2], at: next.at })
  checkEntry(log, '/')
  picker.lists = picker.roles = [20]
  expect(() => checkEntry(log, '/')).toThrow()
})

const pickerViolations: Array<[string, Partial<Picker>]> = [
  ['duplicate content ID or another open root', { roots: [10, 20] }],
  ['a foreign listbox', { roles: [10, 13, 20] }],
  ['only an unrelated nested listbox', { roles: [10, 20] }],
  ['a duplicate list', { lists: [13, 20] }],
  ['a duplicate search in the layer', { inputs: [search, { node: 20, owner: 10, id: '' }] }],
  ['a duplicate search ID outside the layer', { inputs: [search, { ...search, node: 20, owner: 0 }] }],
  ['a detached search', { inputs: [{ ...search, owner: 0 }] }],
  ['a search in another layer', { inputs: [{ ...search, owner: 20 }] }],
  ['another expanded combobox', { expanded: [4, 6, 12] }],
  ['the background editor controlling the picker', { controllers: [4, 6, 12] }],
  ['a list from another instance', { listId: 'ui-sdk-b-list' }],
  ['a search from another instance', { searchId: 'ui-sdk-b-input' }],
  ['an unrelated controller', { controllers: [6, 12, 20] }],
  ['a different expanded trigger', { trigger: 20, expanded: [20, 12], controllers: [20, 12] }],
  ['a collapsed trigger', { expanded: [12] }],
  ['a missing control relation', { controlsId: null, searchControls: null }],
  ['a search controlling another root', { searchControls: 'ui-sdk-b-content' }],
  ['list controls with the wrong root role', { controlsId: 'ui-sdk-a-list', searchControls: 'ui-sdk-a-list' }],
]

test.each(pickerViolations)('rejects %s despite a verified model press', (_, change) => {
  const log = covered()
  const picker = log.frames[2].layer?.picker
  if (!picker) {throw new Error('Missing picker')}
  Object.assign(picker, change)
  expect(() => checkEntry(log, '/')).toThrow()
})

test('the scenario must witness the same root, search and list, not just a combobox', () => {
  for (const key of ['opened', 'search', 'list'] as const) {
    const log = covered()
    log.actions[1][key] = 20
    expect(() => checkEntry(log, '/')).toThrow()
  }
})

const layerViolations: Array<[string, (frame: Entry['frames'][number], log: Entry) => void]> = [
  ['incidental cover during tools', (frame, log) => {
    log.frames[1].intent = 'tools'
    log.frames[1].targets['empty-state'] = frame.targets['empty-state']
  }],
  ['popup without an observed layer', frame => {delete frame.layer}],
  ['intent without a witnessed click', (_, log) => {delete log.actions[1].opened}],
  ['press on a different node', (_, log) => {log.actions[0].node = 20}],
  ['different dialog than the one verified', (_, log) => {log.actions[1].opened = 20}],
  ['swapped layer during review', (frame, log) => {
    log.frames.splice(3, 0, { ...frame, at: 3.5, layer: { ...frame.layer!, root: 20 } })
    log.modelHits.splice(3, 0, { ...log.modelHits[2], at: 3.5 })
  }],
  ['unrelated foreground on just one edge', frame => {
    frame.targets['empty-state'].probes[0] = { front: 20, under: frame.targets['empty-state'].node, hit: 'DIV' }
  }],
  ['neighbour behind the real foreground', frame => {
    frame.targets['empty-state'].probes[2] = { front: 10, under: frame.targets['attach-button'].node, hit: 'DIV' }
  }],
  ['missing background hit', frame => {frame.targets['empty-state'].probes[2] = { front: 10, under: 0, hit: 'DIV' }}],
  ['unpaired backdrop', frame => {delete frame.layer!.backdrop}],
  ['inert outside the modal freeze', frame => {frame.layer!.frozen = [20]}],
  ['freeze with no exposed ancestor', frame => {
    frame.targets['attach-button'].probes[0] = { front: 10, under: 0, hit: 'DIV' }
  }],
  ['neighbour taking over a frozen point', frame => {
    frame.targets['attach-button'].probes[1] = { front: 11, under: frame.targets['model-button'].node, frozen: 12, hit: 'DIV' }
  }],
  ['native disable during freeze', frame => {frame.targets['attach-button'].available = false}],
  ['hidden under the backdrop', frame => {frame.targets['attach-button'].visible = false}],
  ['movement under the backdrop', frame => {frame.targets['attach-button'].x++}],
  ['loss of model pixel under cover', (_, log) => {log.modelHits[2].retained--}],
  ['claim of covered pixels without a layer', (_, log) => {
    log.modelHits[3].retained--
    log.modelHits[3].covered++
  }],
  ['missing model sweep', (_, log) => {log.modelHits.splice(2, 1)}],
  ['still covered after dismissal', (frame, log) => {log.frames[3].targets['empty-state'] = frame.targets['empty-state']}],
  ['replacement on dismissal', (_, log) => {log.frames[3].targets['attach-button'].node++}],
  ['no restoration frame', (_, log) => {log.frames.pop(); log.modelHits.pop()}],
]

test.each(layerViolations)('rejects %s even with a deliberate opening', (_, violate) => {
  const log = covered(true)
  violate(log.frames[2], log)
  expect(() => checkEntry(log, '/')).toThrow()
})
