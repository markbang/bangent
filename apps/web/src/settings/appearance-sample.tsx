import { border, color, radius, space } from '@bangent/ui/tokens.stylex'
import { create, props } from '@stylexjs/stylex'

const styles = create({
  sample: {
    position: 'relative', width: '100%', height: 'clamp(4rem, 12vw, 7rem)', overflow: 'hidden',
    borderWidth: border.hairline, borderStyle: 'solid', borderColor: color.hairline, borderRadius: radius.sm,
  },
  canvas: { position: 'absolute', inset: 0, display: 'flex', backgroundColor: color.surface },
  half: { clipPath: 'inset(0 0 0 50%)' },
  rail: { width: '22%', backgroundColor: color.paper, padding: '5% 3%' },
  thread: { flexGrow: 1, padding: '6% 9%', display: 'flex', flexDirection: 'column', gap: '8%' },
  prompt: { alignSelf: 'flex-end', width: '56%', height: '21%', backgroundColor: color.surfacePressed, borderRadius: radius.sm },
  line: { display: 'block', height: '0.1875rem', width: '85%', borderRadius: radius.pill, backgroundColor: color.ink3, opacity: 0.45 },
  short: { width: '52%' },
  nav: { marginBlockEnd: space.xs },
  composer: { marginBlockStart: 'auto', height: '28%', display: 'flex', alignItems: 'center', justifyContent: 'flex-end', paddingInline: '5%', borderRadius: radius.sm, backgroundColor: color.surface2 },
  send: { height: '55%', aspectRatio: '1', borderRadius: radius.pill, backgroundColor: color.ink },
})

/** The reading plane, rail and composer at a glance, using the same paired palettes as chat. */
export function AppearanceSample({ mode }: { mode: 'light' | 'dark' | 'system' }) {
  return <span aria-hidden="true" {...props(styles.sample)}>
    {(mode === 'system' ? ['light', 'dark'] : [mode]).map((theme, index) => <span key={theme} data-theme={theme} {...props(styles.canvas, index === 1 && styles.half)}>
      <span {...props(styles.rail)}><span {...props(styles.line, styles.nav)} /><span {...props(styles.line, styles.short, styles.nav)} /><span {...props(styles.line)} /></span>
      <span {...props(styles.thread)}>
        <span {...props(styles.prompt)} />
        <span {...props(styles.line)} /><span {...props(styles.line, styles.short)} />
        <span {...props(styles.composer)}><span {...props(styles.send)} /></span>
      </span>
    </span>)}
  </span>
}
