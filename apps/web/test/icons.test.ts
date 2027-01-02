import { describe, expect, test } from 'bun:test'
import { iconLabels, iconNames } from '../../../packages/ui/src/icon-names'

const expected = [
  'plus',
  'search',
  'panel-left',
  'panel-right',
  'arrow-left',
  'pencil',
  'trash',
  'sun',
  'moon',
  'loader',
  'check',
  'x',
  'chevron-down',
  'copy',
  'download',
  'rotate-ccw',
  'play',
  'arrow-up-right',
  'square',
  'paperclip',
  'arrow-up',
  'arrow-down',
  'more-horizontal',
  'sliders',
  'folder',
  'share',
  'archive',
  'archive-restore',
  'chart',
  'command',
  'chevron-right',
  'file',
  'file-code',
  'image',
  'expand',
  'collapse',
  'monitor',
  'database',
  'box',
  'plug',
  'puzzle',
  'terminal',
  'pulse',
  'home',
  'history',
]

describe('icon set', () => {
  test('exports exactly the product icons, each once', () => {
    expect<Array<string>>([...iconNames].sort()).toEqual([...expected].sort())
    expect(new Set(iconNames).size).toBe(iconNames.length)
  })

  test('every icon has one short, unique label', () => {
    expect<Array<string>>(Object.keys(iconLabels).sort()).toEqual([...iconNames].sort())
    const labels = iconNames.map((name) => iconLabels[name].trim())
    for (const label of labels) {expect(label.length).toBeGreaterThan(0)}
    expect(new Set(labels).size).toBe(labels.length)
  })
})
