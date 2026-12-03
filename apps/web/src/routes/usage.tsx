import { createFileRoute } from '@tanstack/react-router'
import { UsagePage } from '../usage/usage-page'

export const Route = createFileRoute('/usage')({
  head: () => ({ meta: [{ title: 'Usage · bangent' }] }),
  component: UsagePage,
})
