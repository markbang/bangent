import { formatCost } from '../chat/usage'

/** A cost, or a dash when the provider reported none, as the composer's usage panel shows it. */
export const costText = (cost: number) => (cost > 0 ? formatCost(cost) : '—')
