export type CollectionItem = { text: string; checked: boolean }
export const collectionLimit = 24
export type ViewScalar = string | number | boolean
export type ViewValue = ViewScalar | Array<CollectionItem>
export type ViewValues = ReadonlyMap<string, ViewValue | null>
export type ViewField = { id: string; name: string; label: string } & (
  | { kind: 'Input'; type: 'text'; initial: string }
  | { kind: 'Input'; type: 'number'; initial: number }
  | { kind: 'Checkbox'; initial: boolean; lineThrough: boolean }
  | { kind: 'RadioGroup' | 'SegmentedControl' | 'Select'; initial: string; options: Array<string> }
  | { kind: 'Collection'; initial: Array<CollectionItem> }
  | { kind: 'TextArea' | 'DatePicker'; initial: string }
  | { kind: 'Slider'; min: number; max: number; step: number; unit?: string; initial: number }
)

export function check<T>(condition: T): asserts condition {
  if (!condition) {throw new Error('Invalid answer view')}
}

export function validText(value: unknown, length = 160): value is string {
  return typeof value === 'string' && value.length <= length && !!value.trim() &&
    !/[<>⟪⟫\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]|\/\/|\b(?:javascript|data|mailto):/iu.test(value) &&
    !(value.includes(':/') && /[a-z][\w+.-]*:\//iu.test(value))
}

export function validBlock(text: string) {
  return text.length <= 2048 && validText(text.replaceAll('\n', ' '), 2048) && !/\]\s*[([:]|\bwww\./iu.test(text)
}

function validNumber(value: unknown): value is number {
  return typeof value === 'number' && Math.abs(value) <= 1_000_000_000
}

export function number(value: unknown) {
  check(validNumber(value))
  return value
}

export function validCollection(value: unknown): value is Array<CollectionItem> {
  if (!Array.isArray(value) || value.length > collectionLimit) {return false}
  for (const item of value as Array<unknown>) {
    if (!item || typeof item !== 'object' || Array.isArray(item) || Object.keys(item).length !== 2 ||
      !('text' in item) || !validText(item.text) || item.text !== item.text.trim() || !('checked' in item) || typeof item.checked !== 'boolean') {return false}
  }
  return true
}

export function sameViewValue(a: ViewValue, b: ViewValue): boolean {
  return a === b || (Array.isArray(a) && Array.isArray(b) && a.length === b.length &&
    a.every(({ text, checked }, i) => text === b[i].text && checked === b[i].checked))
}

export function validViewValue(field: ViewField, value: unknown): boolean {
  switch (field.kind) {
    case 'Collection': return validCollection(value)
    case 'RadioGroup': case 'SegmentedControl': case 'Select': return typeof value === 'string' && field.options.includes(value)
    case 'Checkbox': return typeof value === 'boolean'
    case 'Input': return field.type === 'number' ? validNumber(value) : validText(value) || (field.initial === '' && value === '')
    case 'TextArea': return typeof value === 'string' && (value === '' || validBlock(value))
    case 'DatePicker': {
      if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000')) {return false}
      const date = new Date(`${value}T00:00:00Z`)
      return Number.isFinite(date.getTime()) && date.toISOString().startsWith(value)
    }
    case 'Slider': {
      if (!validNumber(value) || value < field.min || value > field.max) {return false}
      const steps = (value - field.min) / field.step
      return Math.abs(steps - Math.round(steps)) <= 1e-8
    }
  }
}
