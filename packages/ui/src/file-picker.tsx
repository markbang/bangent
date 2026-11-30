import { useRef } from 'react'
import { IconButton } from './icons'

export interface FilePickerProps {
  label: string
  onFiles: (files: Array<File>) => void
  multiple?: boolean
  testIds?: { button?: string; input?: string }
}

export function FilePicker({ label, onFiles, multiple = true, testIds = {} }: FilePickerProps) {
  const input = useRef<HTMLInputElement>(null)
  return (
    <>
      <IconButton name="paperclip" size={20} label={label} title={label} data-testid={testIds.button} onClick={() => input.current?.click()} />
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
          if (files.length > 0) {onFiles(files)}
        }}
      />
    </>
  )
}
