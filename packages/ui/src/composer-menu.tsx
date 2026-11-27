import { Popover } from '@base-ui/react/popover'
import * as stylex from '@stylexjs/stylex'
import { useEffect, type RefObject } from 'react'
import { Icon } from './icons'
import { border, color, size, space, type } from './tokens.stylex'

export interface ComposerMenuOption {
  id: string
  label: string
  /** Machine-written labels, such as paths and commands. */
  mono?: boolean
  /** The option's current value, such as the model in use. */
  checked?: boolean
  /** Starts a new group: one hairline above the option. */
  separated?: boolean
}

export interface ComposerMenuProps {
  id: string
  label: string
  open: boolean
  /** The popup aligns to this element's start edge and its bottom meets the element's top. */
  anchor: RefObject<HTMLElement | null>
  options: readonly ComposerMenuOption[]
  activeIndex: number
  emptyText: string
  onActiveChange: (index: number) => void
  onSelect: (index: number) => void
  onClose: () => void
}

/** Rows have a fixed height, so the list always ends on a whole row. */
const visibleRows = 8

export const composerOptionId = (menuId: string, index: number) => `${menuId}-option-${index}`

const styles = stylex.create({
  positioner: {
    width: `max(${size.menuMinWidth}, var(--anchor-width))`,
    maxWidth: 'var(--available-width)',
  },
  popup: {
    boxSizing: 'border-box',
    width: '100%',
    maxHeight: `min(calc(${size.control} * ${visibleRows} + ${border.hairline}), var(--available-height))`,
    overflowY: 'auto',
    margin: 0,
    padding: 0,
    borderWidth: 0,
    borderStyle: 'solid',
    borderTopWidth: border.hairline,
    borderTopColor: color.hairline,
    borderRadius: 0,
    backgroundColor: color.paper,
    color: color.ink,
    boxShadow: 'none',
    outline: 'none',
  },
  option: {
    display: 'flex',
    alignItems: 'center',
    gap: space.sm,
    boxSizing: 'border-box',
    height: size.control,
    minWidth: 0,
    paddingBlock: 0,
    paddingInline: space.sm,
    fontFamily: type.font,
    fontSize: type.controlSize,
    lineHeight: type.controlLineHeight,
    color: color.ink2,
    cursor: 'default',
    userSelect: 'none',
  },
  label: {
    flexGrow: 1,
    minWidth: 0,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  mono: {
    fontFamily: type.monoFont,
  },
  check: {
    display: 'inline-flex',
    flexShrink: 0,
    color: color.ink,
  },
  separated: {
    borderTopWidth: border.hairline,
    borderTopStyle: 'solid',
    borderTopColor: color.hairline,
  },
  active: {
    backgroundColor: color.surface2,
    color: color.ink,
  },
  empty: {
    margin: 0,
    paddingBlock: space.sm,
    paddingInline: space.sm,
    fontSize: type.captionSize,
    lineHeight: type.captionLineHeight,
    color: color.ink3,
  },
})

/**
 * A listbox driven from the composer's textarea: focus stays in the textarea,
 * which owns the keys and points at the active option with aria-activedescendant.
 */
export function ComposerMenu({
  id,
  label,
  open,
  anchor,
  options,
  activeIndex,
  emptyText,
  onActiveChange,
  onSelect,
  onClose,
}: ComposerMenuProps) {
  useEffect(() => {
    if (open) document.getElementById(composerOptionId(id, activeIndex))?.scrollIntoView({ block: 'nearest' })
  }, [open, id, activeIndex])

  return (
    <Popover.Root
      open={open}
      onOpenChange={(next, details) => {
        if (next) return
        const target = details.event?.target
        if (details.reason === 'outside-press' && target instanceof Node && anchor.current?.contains(target)) return
        onClose()
      }}
    >
      <Popover.Portal>
        <Popover.Positioner
          anchor={anchor}
          side="top"
          align="start"
          sideOffset={0}
          collisionPadding={0}
          collisionAvoidance={{ side: 'none', align: 'shift' }}
          {...stylex.props(styles.positioner)}
        >
          <Popover.Popup
            data-testid="composer-menu"
            initialFocus={false}
            finalFocus={false}
            onMouseDown={(event) => event.preventDefault()}
            {...stylex.props(styles.popup)}
          >
            {options.length === 0 ? (
              <p data-testid="composer-menu-empty" {...stylex.props(styles.empty)}>
                {emptyText}
              </p>
            ) : (
              <div role="listbox" id={id} aria-label={label}>
                {options.map((option, index) => (
                  <div
                    key={option.id}
                    id={composerOptionId(id, index)}
                    role="option"
                    aria-selected={index === activeIndex}
                    data-selected={index === activeIndex ? 'true' : undefined}
                    data-testid="composer-option"
                    data-separated={option.separated ? 'true' : undefined}
                    onPointerMove={() => {
                      if (index !== activeIndex) onActiveChange(index)
                    }}
                    onClick={() => onSelect(index)}
                    {...stylex.props(styles.option, option.separated && styles.separated, index === activeIndex && styles.active)}
                  >
                    <span {...stylex.props(styles.label, option.mono && styles.mono)}>{option.label}</span>
                    {index === activeIndex || option.checked ? (
                      <span data-testid="composer-option-check" aria-hidden="true" {...stylex.props(styles.check)}>
                        <Icon name="check" tone="inherit" />
                      </span>
                    ) : null}
                  </div>
                ))}
              </div>
            )}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  )
}
