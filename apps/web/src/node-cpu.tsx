import type { NodeSample } from '@bangent/protocol'
import { useI18n } from './i18n/locale'

export function NodeCpu({ sample: { cpu, cores } }: { sample: NodeSample }) {
  const { t } = useI18n()
  return cores ? t('activity.capacity', { cpu, cores: Number(cores.toPrecision(4)) }) : `CPU ${cpu}%`
}
