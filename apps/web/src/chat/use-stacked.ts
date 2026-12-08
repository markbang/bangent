import { breakpoint } from '@bangent/ui/tokens.stylex'
import { useSyncExternalStore } from 'react';

export const stackQuery = breakpoint.stack.replace(/^@media\s+/, '')

function subscribeStack(onChange: () => void): () => void {
  const media = window.matchMedia(stackQuery)
  media.addEventListener('change', onChange)
  return () => media.removeEventListener('change', onChange)
}

/** Whether the layout is stacked (mobile); desktop until hydration, so the server draws the rail it hides on a phone by CSS. */
export function useStacked(): boolean {
  return useSyncExternalStore(
    subscribeStack,
    () => window.matchMedia(stackQuery).matches,
    () => false,
  )
}
