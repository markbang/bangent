import * as stylex from '@stylexjs/stylex'

export const surface = stylex.create({
  button: {
    appearance: 'none',
    display: 'inline-flex',
    alignItems: 'center',
    gap: 8,
    height: 36,
    paddingInline: 14,
    borderRadius: 8,
    borderWidth: 1,
    borderStyle: 'solid',
    borderColor: '#cfc4b4',
    backgroundColor: '#fffdf9',
    color: '#2b2621',
    font: 'inherit',
    cursor: 'pointer',
    outlineOffset: 2,
  },
  buttonPressed: {
    backgroundColor: '#efe6d8',
  },
  popup: {
    minWidth: 180,
    padding: 4,
    borderRadius: 10,
    borderWidth: 1,
    borderStyle: 'solid',
    borderColor: '#d9cfc0',
    backgroundColor: '#fffdf9',
    color: '#2b2621',
    boxShadow: '0 10px 30px rgba(43, 38, 33, 0.16)',
    outline: 'none',
  },
  item: {
    display: 'flex',
    alignItems: 'center',
    gap: 8,
    paddingBlock: 6,
    paddingInline: 10,
    borderRadius: 6,
    cursor: 'default',
    userSelect: 'none',
    outline: 'none',
  },
  itemHighlighted: {
    backgroundColor: '#2b2621',
    color: '#fffdf9',
  },
  itemDisabled: {
    opacity: 0.5,
  },
  input: {
    height: 36,
    paddingInline: 10,
    borderRadius: 8,
    borderWidth: 1,
    borderStyle: 'solid',
    borderColor: '#cfc4b4',
    backgroundColor: '#fffdf9',
    color: '#2b2621',
    font: 'inherit',
    outlineOffset: 2,
  },
  label: {
    fontSize: 13,
    fontWeight: 600,
    color: '#5c5247',
  },
})

export function cx(...styles: stylex.StyleXStyles[]): string {
  return stylex.props(...styles).className ?? ''
}
