import type { ImageContent } from '@bangent/sdk'
import { createContext } from 'react'
import type { FileIndex } from './file-index'

export type PreviewTarget = { path: string } | { image: ImageContent; label: string }
export const PreviewContext = createContext<{ cwd: string; files: FileIndex; open: (target: PreviewTarget) => void } | null>(null)
