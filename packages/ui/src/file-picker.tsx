import { useRef, type ReactNode } from 'react'
import { Button } from './button'

export interface FilePickerProps {
  children: ReactNode
  label?: string
  onFiles: (files: File[]) => void
  multiple?: boolean
  testIds?: { button?: string; input?: string }
}

/** A text action that opens the system file picker; the native input stays hidden. */
export function FilePicker({ children, label, onFiles, multiple = true, testIds = {} }: FilePickerProps) {
  const input = useRef<HTMLInputElement>(null)
  return (
    <>
      <Button variant="quiet" aria-label={label} title={label} data-testid={testIds.button} onClick={() => input.current?.click()}>
        {children}
      </Button>
      <input
        ref={input}
        type="file"
        multiple={multiple}
        hidden
        tabIndex={-1}
        aria-hidden="true"
        data-testid={testIds.input}
        onChange={(event) => {
          const files = Array.from(event.currentTarget.files ?? [])
          event.currentTarget.value = ''
          if (files.length > 0) onFiles(files)
        }}
      />
    </>
  )
}
