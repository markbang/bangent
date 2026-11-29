import { Combobox as BaseCombobox } from '@base-ui/react/combobox'
import * as stylex from '@stylexjs/stylex'
import { fuzzyScore, matchRanges, matchSegments } from '@ui-sdk/core/text-match'
import { useId, useMemo, useRef, useState, type ReactElement, type RefObject } from 'react'
import { Icon } from './icons'
import { cx, focusRing, surface } from './styles'
import { usePortalHost } from './theme-scope'
import { border, color, focus, radius, size, space, type } from './tokens.stylex'

export interface ComboboxOption {
  value: string
  label: string
  detail?: string
  figure?: { text: string; description: string }
}

export interface ComboboxProps {
  label: string
  placeholder: string
  options: readonly ComboboxOption[]
  emptyText: string
  onValueChange: (option: ComboboxOption | null) => void
  defaultValue?: ComboboxOption
  clearLabel?: string
  showOptionsLabel?: string
  inputTestId?: string
}

const styles = stylex.create({
  field: {
    width: '100%',
    display: 'flex',
    flexDirection: 'column',
    gap: space.xs,
  },
  inputGroup: {
    display: 'flex',
    alignItems: 'center',
    gap: space.xs,
    paddingInlineEnd: space.xs,
  },
  list: {
    maxHeight: 'var(--available-height)',
    overflowY: 'auto',
  },
  positioner: {
    width: `min(${size.modelPicker}, calc(100vw - ${space.lg} * 2), var(--available-width))`,
    zIndex: 1,
    paddingBlock: space.xs,
  },
  picker: {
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
  placeholder,
  options,
  emptyText,
  onValueChange,
  defaultValue,
  clearLabel = 'Clear',
  showOptionsLabel = 'Show options',
  inputTestId,
}: ComboboxProps) {
  const inputId = useId()
  const host = usePortalHost()
  return (
    <BaseCombobox.Root
      items={options}
      defaultValue={defaultValue}
      itemToStringLabel={(option: ComboboxOption) => option.label}
      onValueChange={(option: ComboboxOption | null) => onValueChange(option)}
    >
      <div {...stylex.props(styles.field)}>
        <label htmlFor={inputId} {...stylex.props(surface.label)}>
          {label}
        </label>
        <BaseCombobox.InputGroup {...stylex.props(surface.field, styles.inputGroup, focusRing.field)}>
          <BaseCombobox.Input
            id={inputId}
            placeholder={placeholder}
            data-testid={inputTestId}
            {...stylex.props(surface.input, surface.embedded)}
          />
          <BaseCombobox.Clear aria-label={clearLabel} data-icon-only="" {...stylex.props(surface.iconButton, focusRing.ring)}>
            <Icon name="x" tone="inherit" />
          </BaseCombobox.Clear>
          <BaseCombobox.Trigger
            aria-label={showOptionsLabel}
            data-icon-only=""
            {...stylex.props(surface.iconButton, focusRing.ring)}
          >
            <Icon name="chevron-down" tone="inherit" />
          </BaseCombobox.Trigger>
        </BaseCombobox.InputGroup>
      </div>
      <BaseCombobox.Portal container={host}>
        <BaseCombobox.Positioner sideOffset={8} align="start">
          <BaseCombobox.Popup {...stylex.props(surface.popup)}>
            <BaseCombobox.Empty {...stylex.props(styles.empty)}>{emptyText}</BaseCombobox.Empty>
            <BaseCombobox.List {...stylex.props(styles.list)}>
              {(option: ComboboxOption) => <OptionRow key={option.value} option={option} />}
            </BaseCombobox.List>
          </BaseCombobox.Popup>
        </BaseCombobox.Positioner>
      </BaseCombobox.Portal>
    </BaseCombobox.Root>
  )
}

function OptionRow({ option, query, picker = false }: { option: ComboboxOption; query?: string; picker?: boolean }) {
  const descriptionId = useId()
  const parts = query ? matchSegments(option.label, matchRanges(option.label, query, 'fuzzy')) : null
  const check = <BaseCombobox.ItemIndicator {...stylex.props(styles.indicator)}><Icon name="check" tone="inherit" /></BaseCombobox.ItemIndicator>
  return (
    <BaseCombobox.Item
      value={option}
      aria-describedby={option.figure ? descriptionId : undefined}
      className={(state) => cx(surface.item, picker && styles.pickerRow, state.highlighted && (picker ? styles.cursor : surface.itemHighlighted), state.disabled && surface.itemDisabled)}
    >
      {picker && <span aria-hidden="true" {...stylex.props(styles.tick)}>{check}</span>}
      <span {...stylex.props(styles.name)} title={picker && option.figure ? `${option.value} · ${option.figure.description}` : picker ? option.value : option.label}>
        {parts?.map((part, i) => part.match ? <mark key={i} {...stylex.props(styles.match)}>{part.text}</mark> : part.text) ?? option.label}
      </span>
      {option.detail && <span {...stylex.props(styles.caption)}>{option.detail}</span>}
      {option.figure && <span aria-hidden="true" title={option.figure.description} {...stylex.props(styles.figure)}>{option.figure.text}</span>}
      {option.figure && <span id={descriptionId} hidden>{option.figure.description}</span>}
      {!picker && check}
    </BaseCombobox.Item>
  )
}

export interface SearchPickerProps {
  trigger: ReactElement
  anchor: RefObject<HTMLElement | null>
  returnFocus: RefObject<HTMLElement | null>
  open: boolean
  onOpenChange: (open: boolean) => void
  options: readonly ComboboxOption[]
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
  const host = usePortalHost()
  const input = useRef<HTMLInputElement>(null)
  const popup = useRef<HTMLDivElement>(null)
  const [query, setQuery] = useState('')
  const filtered = useMemo(() => {
    if (!query.trim()) return options
    return options
      .map((option) => ({ option, score: Math.max(fuzzyScore(option.label, query), fuzzyScore(option.value, query)) }))
      .filter(({ score }) => score > 0)
      .sort((a, b) => b.score - a.score)
      .map(({ option }) => option)
  }, [options, query])
  return (
    <BaseCombobox.Root
      items={options}
      filteredItems={filtered}
      autoHighlight
      open={open}
      onOpenChange={(next) => {
        if (!next) setQuery('')
        onOpenChange(next)
      }}
      inputValue={query}
      onInputValueChange={(text, { reason }) => {
        if (reason === 'input-change' || reason === 'input-clear') setQuery(text)
      }}
      value={options.find((item) => item.value === value) ?? null}
      isItemEqualToValue={(a, b) => a.value === b.value}
      onValueChange={(item) => { if (item) onValueChange(item.value) }}
    >
      <BaseCombobox.Trigger lang={lang} render={trigger} />
      <BaseCombobox.Portal container={host}>
        <BaseCombobox.Positioner anchor={anchor} side="top" align={align} {...stylex.props(styles.positioner)}>
          <BaseCombobox.Popup
            ref={popup}
            lang={lang}
            aria-label={label}
            initialFocus={(kind) => kind === 'touch' ? popup.current : input.current}
            finalFocus={(kind) => kind === 'touch' ? true : returnFocus.current}
            {...stylex.props(surface.popup, styles.picker)}
          >
            <div {...stylex.props(styles.search)}>
              <Icon name="search" />
              <BaseCombobox.Input
                ref={input}
                aria-label={searchLabel}
                placeholder={scope && figureLabel ? `${searchLabel} · ${scope}` : searchLabel}
                autoComplete="off"
                spellCheck={false}
                onKeyDown={(event) => {
                  if (event.key !== 'Enter') return
                  if (event.nativeEvent.isComposing || event.keyCode === 229) return event.preventBaseUIHandler()
                  if (filtered.length === 0) {
                    event.preventDefault()
                    event.preventBaseUIHandler()
                  }
                }}
                {...stylex.props(surface.input, surface.embedded, styles.searchInput)}
              />
              {(figureLabel || scope) && <span {...stylex.props(styles.caption)}>{figureLabel || scope}</span>}
            </div>
            <BaseCombobox.Empty {...stylex.props(styles.empty)}>{options.length ? noMatchText : emptyText}</BaseCombobox.Empty>
            <BaseCombobox.List aria-label={label} {...stylex.props(styles.pickerList)}>
              {(option: ComboboxOption) => <OptionRow key={option.value} option={option} picker query={query} />}
            </BaseCombobox.List>
          </BaseCombobox.Popup>
        </BaseCombobox.Positioner>
      </BaseCombobox.Portal>
    </BaseCombobox.Root>
  )
}
