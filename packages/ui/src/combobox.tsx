import {
  Combobox as SdkCombobox,
  ComboboxClear,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxItemIndicator,
  ComboboxLabel,
  ComboboxList,
  ComboboxTrigger,
} from '@ui-sdk/react/combobox'
import type { ListData, ListItem } from '@ui-sdk/react/combobox'
import { create, props as stylexProps } from '@stylexjs/stylex'
import { fuzzyScore, matchRanges, matchSegments } from '@ui-sdk/core/text-match'
import { useId, useMemo, useRef, useState } from 'react'
import type { ReactElement, RefObject } from 'react'
import { Icon } from './icons'
import { cx, focusRing, surface, visuallyHidden } from './styles'
import { border, breakpoint, color, focus, pointer, radius, size, space, type } from './tokens.stylex'

export interface ComboboxOption {
  value: string
  label: string
  detail?: string
  figure?: { text: string; description: string }
}

export interface ComboboxProps {
  label: string
  hideLabel?: boolean
  placeholder: string
  options: ReadonlyArray<ComboboxOption>
  emptyText: string
  onValueChange: (option: ComboboxOption | null) => void
  defaultValue?: ComboboxOption
  clearLabel?: string
  showOptionsLabel?: string
  inputTestId?: string
}

const styles = create({
  field: {
    position: 'relative',
    width: '100%',
    display: 'flex',
    flexDirection: 'column',
    gap: space.xs,
  },
  triggerSlot: {
    display: 'inline-flex',
    flexShrink: 0,
    /** Holds the trigger's square while the SDK mounts it, so the clear button beside it never slides. */
    inlineSize: { default: size.iconButton, [breakpoint.compact]: size.touchTarget, [breakpoint.stack]: size.touchTarget, [pointer.coarse]: size.touchTarget },
    blockSize: { default: size.iconButton, [breakpoint.compact]: size.touchTarget, [breakpoint.stack]: size.touchTarget, [pointer.coarse]: size.touchTarget },
  },
  inputGroup: {
    display: 'flex',
    alignItems: 'center',
    gap: space.xs,
    paddingInlineEnd: space.xs,
  },
  popup: {
    maxHeight: 'var(--available-height)',
    overflowY: 'auto',
  },
  picker: {
    width: `min(${size.modelPicker}, calc(100vw - ${space.lg} * 2), var(--available-width))`,
    display: 'flex',
    flexDirection: 'column',
    minWidth: 0,
    maxHeight: `min(55dvh, calc(${size.touchTarget} * 7 + ${space.sm}), calc(var(--available-height) - ${space.xs}))`,
    boxSizing: 'border-box',
    padding: space.xs,
  },
  search: {
    display: 'flex',
    alignItems: 'center',
    gap: space.sm,
    flexShrink: 0,
    marginInline: space.xs,
    paddingInline: space.sm,
    borderBlockEndWidth: focus.width,
    borderBlockEndStyle: 'solid',
    borderBlockEndColor: { default: 'transparent', ':has(input:focus-visible)': color.ink3 },
  },
  searchInput: { flex: 1, paddingInline: 0 },
  caption: { flexShrink: 0, maxWidth: '45%', overflow: 'hidden', textOverflow: 'ellipsis', fontSize: type.captionSize, color: color.ink3, whiteSpace: 'nowrap' },
  pickerList: { minHeight: 0, overflowY: 'auto', overscrollBehavior: 'contain', paddingBlockStart: space.xs },
  pickerRow: {
    justifyContent: 'flex-start',
    gap: space.sm,
    paddingInlineEnd: space.md,
    borderRadius: radius.sm,
  },
  cursor: {
    backgroundColor: color.surface2,
    outlineStyle: { default: 'none', '@media (forced-colors: active)': 'solid' },
    outlineWidth: border.rule,
    outlineColor: 'Highlight',
    outlineOffset: `calc(-1 * ${border.rule})`,
  },
  tick: { width: size.icon, flexShrink: 0, display: 'flex', alignItems: 'center', color: color.iris },
  figure: { flexShrink: 0, color: color.ink3, fontFamily: type.monoFont, fontSize: type.captionSize, fontVariantNumeric: 'tabular-nums' },
  name: { flexGrow: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  match: { color: color.ink, backgroundColor: 'transparent', fontWeight: type.headingWeight },
  indicator: {
    display: 'inline-flex',
    color: color.iris,
  },
  empty: {
    paddingBlock: { default: space.sm, ':empty': 0 },
    paddingInline: { default: space.sm, ':empty': 0 },
    fontSize: type.captionSize,
    lineHeight: type.captionLineHeight,
    color: color.ink3,
  },
})

export function Combobox({
  label,
  hideLabel = false,
  placeholder,
  options,
  emptyText,
  onValueChange,
  defaultValue,
  clearLabel = 'Clear',
  showOptionsLabel = 'Show options',
  inputTestId,
}: ComboboxProps) {
  const items = useMemo(() => options.map(toItem), [options])
  return (
    <SdkCombobox
      items={items}
      defaultValue={defaultValue?.value ?? null}
      onValueChange={(value) => onValueChange(options.find((option) => option.value === value) ?? null)}
    >
      <div {...stylexProps(styles.field)}>
        <ComboboxLabel {...stylexProps(hideLabel ? visuallyHidden.root : surface.label)}>{label}</ComboboxLabel>
        <div {...stylexProps(surface.field, styles.inputGroup, focusRing.field)}>
          <ComboboxInput placeholder={placeholder} data-testid={inputTestId} {...stylexProps(surface.input, surface.embedded)} />
          <ComboboxClear aria-label={clearLabel} data-icon-only="" {...stylexProps(surface.iconButton, focusRing.ring)}>
            <Icon name="x" tone="inherit" />
          </ComboboxClear>
          <span {...stylexProps(styles.triggerSlot)}>
            <ComboboxTrigger aria-label={showOptionsLabel} data-icon-only="" {...stylexProps(surface.iconButton, focusRing.ring)}>
              <Icon name="chevron-down" tone="inherit" />
            </ComboboxTrigger>
          </span>
        </div>
      </div>
      <ComboboxContent sideOffset={8} align="start" {...stylexProps(surface.popup, styles.popup)}>
        <ComboboxEmpty {...stylexProps(styles.empty)}>{emptyText}</ComboboxEmpty>
        <ComboboxList>
          {({ items: shown }) => shown.map((item) => {
            const option = options.find((entry) => entry.value === valueOf(item))
            return option ? <OptionRow key={option.value} option={option} /> : null
          })}
        </ComboboxList>
      </ComboboxContent>
    </SdkCombobox>
  )
}

function toItem(option: ComboboxOption): ListItem {
  return { value: option.value, label: option.label, keywords: [option.value] }
}

function valueOf(item: ListData<unknown>[number]): string | null {
  if (typeof item === 'string') {return item}
  return 'value' in item && typeof item.value === 'string' ? item.value : null
}

function OptionRow({ option, query, picker = false }: { option: ComboboxOption; query?: string; picker?: boolean }) {
  const descriptionId = useId()
  const parts = query ? matchSegments(option.label, matchRanges(option.label, query, 'fuzzy')) : null
  const check = <ComboboxItemIndicator {...stylexProps(styles.indicator)}><Icon name="check" tone="inherit" /></ComboboxItemIndicator>
  return (
    <ComboboxItem
      value={option.value}
      label={option.label}
      aria-describedby={option.figure ? descriptionId : undefined}
      className={(state) => cx(surface.item, picker && styles.pickerRow, state.highlighted && (picker ? styles.cursor : surface.itemHighlighted), state.disabled && surface.itemDisabled)}
    >
      {picker && <span aria-hidden="true" {...stylexProps(styles.tick)}>{check}</span>}
      <span {...stylexProps(styles.name)} title={picker && option.figure ? `${option.value} · ${option.figure.description}` : picker ? option.value : option.label}>
        {parts?.map((part, i) => part.match ? <mark key={i} {...stylexProps(styles.match)}>{part.text}</mark> : part.text) ?? option.label}
      </span>
      {option.detail && <span {...stylexProps(styles.caption)}>{option.detail}</span>}
      {option.figure && <span aria-hidden="true" title={option.figure.description} {...stylexProps(styles.figure)}>{option.figure.text}</span>}
      {option.figure && <span id={descriptionId} hidden>{option.figure.description}</span>}
      {!picker && check}
    </ComboboxItem>
  )
}

export interface SearchPickerProps {
  trigger: ReactElement
  anchor: RefObject<HTMLElement | null>
  returnFocus: RefObject<HTMLElement | null>
  open: boolean
  onOpenChange: (open: boolean) => void
  options: ReadonlyArray<ComboboxOption>
  value: string
  onValueChange: (value: string) => void
  label: string
  lang?: string
  searchLabel: string
  scope?: string
  align?: 'start' | 'end'
  figureLabel?: string
  emptyText: string
  noMatchText: string
}

export function SearchPicker({
  trigger, anchor, returnFocus, open, onOpenChange, options, value, onValueChange, label, lang, searchLabel, scope, align = 'start', figureLabel, emptyText, noMatchText,
}: SearchPickerProps) {
  const [query, setQuery] = useState('')
  const [touch, setTouch] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const items = useMemo(() => options.map(toItem), [options])
  const byValue = useMemo(() => new Map(options.map((option) => [option.value, option])), [options])
  const anchorRect = useMemo(() => ({
    getBoundingClientRect: () => anchor.current?.getBoundingClientRect() ?? new DOMRect(),
  }), [anchor])
  return (
    <SdkCombobox
      items={items}
      filter={(item, text) => Math.max(fuzzyScore(item.label, text), fuzzyScore(item.value, text))}
      autoHighlight
      open={open}
      onOpenChange={(next, details) => {
        if (next) {setTouch(details.source === 'touch')}
        else {setQuery('')}
        onOpenChange(next)
      }}
      onOpenChangeComplete={(next) => {
        if (touch) {return}
        (next ? input : returnFocus).current?.focus()
      }}
      query={query}
      onQueryChange={(text, { reason }) => setQuery(reason === 'input-change' ? text : '')}
      value={value}
      onValueChange={(next) => { if (next !== null) {onValueChange(next)} }}
    >
      <ComboboxTrigger lang={lang} aria-haspopup="dialog" render={trigger} />
      <ComboboxContent
        anchor={anchorRect}
        side="top"
        align={align}
        sideOffset={0}
        lang={lang}
        role="dialog"
        aria-label={label}
        {...stylexProps(surface.popup, styles.picker)}
      >
        <div {...stylexProps(styles.search)}>
          <Icon name="search" />
          <ComboboxInput
            ref={input}
            aria-label={searchLabel}
            placeholder={scope && figureLabel ? `${searchLabel} · ${scope}` : searchLabel}
            autoComplete="off"
            spellCheck={false}
            {...stylexProps(surface.input, surface.embedded, styles.searchInput)}
          />
          {(figureLabel || scope) && <span {...stylexProps(styles.caption)}>{figureLabel || scope}</span>}
        </div>
        <ComboboxEmpty {...stylexProps(styles.empty)}>{options.length ? noMatchText : emptyText}</ComboboxEmpty>
        <ComboboxList aria-label={label} {...stylexProps(styles.pickerList)}>
          {({ items: shown }) => shown.map((item) => {
            const option = byValue.get(valueOf(item) ?? '')
            return option ? <OptionRow key={option.value} option={option} picker query={query} /> : null
          })}
        </ComboboxList>
      </ComboboxContent>
    </SdkCombobox>
  )
}
