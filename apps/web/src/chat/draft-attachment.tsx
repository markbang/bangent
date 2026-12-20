import { maxAttachmentBytes } from '@bangent/sdk'
import { Button, Dialog, focusRing, Icon } from '@bangent/ui'
import { border, color, focus, radius, size, space, type } from '@bangent/ui/tokens.stylex'
import { create, props } from '@stylexjs/stylex'
import { useLayoutEffect, useRef, useState } from 'react'
import { useI18n } from '../i18n/locale'
import { isPreviewImage } from './static-preview'

const styles = create({
  name: {
    minWidth: 0,
    maxWidth: '100%',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    fontSize: type.captionSize,
    lineHeight: type.captionLineHeight,
    color: color.ink2,
  },
  preview: {
    flexDirection: 'column',
    gap: space.xs,
    paddingBlock: 0,
    paddingInline: 0,
    marginBlockEnd: space.xs,
    borderWidth: 0,
    width: '8rem',
    cursor: 'zoom-in',
  },
  thumbnail: {
    width: '100%',
    height: `clamp(${size.touchTarget}, 20dvh - 2.25rem, 5rem)`,
    objectFit: 'contain',
    backgroundColor: color.paper,
    borderStyle: 'solid',
    borderWidth: border.hairline,
    borderColor: color.hairline,
    borderRadius: radius.sm,
  },
  fit: { width: '100%', height: '100%', minHeight: 0, objectFit: 'contain' },
  scroll: { overflow: 'auto', outlineOffset: `calc(-1 * ${focus.width})` },
  natural: { display: 'block', maxWidth: 'none' },
})

export function DraftAttachment({ file, label, onRemove }: { file: File; label: string; onRemove: () => void }) {
  const { t } = useI18n()
  const trigger = useRef<HTMLButtonElement>(null)
  const thumbnail = useRef<HTMLImageElement>(null)
  const [failed, setFailed] = useState(false)
  const [open, setOpen] = useState<string>()
  const [natural, setNatural] = useState(false)
  const [previous, setPrevious] = useState(file)
  if (previous !== file) {
    setPrevious(file)
    setFailed(false)
    setOpen(undefined)
  }
  const preview = !failed && isPreviewImage(file.type) && file.size <= maxAttachmentBytes
  useLayoutEffect(() => {
    const image = thumbnail.current
    if (!preview || !image) {return}
    const url = URL.createObjectURL(file)
    image.src = url
    return () => {
      image.removeAttribute('src')
      URL.revokeObjectURL(url)
    }
  }, [file, preview])

  const name = <span data-testid="attachment-name" title={file.name} {...props(styles.name)}>{file.name}</span>
  return <>
    {preview ? <Button ref={trigger} variant="quiet" style={styles.preview} data-testid="attachment-preview"
      aria-haspopup="dialog" aria-label={`${t('compose.previewImage')}: ${label}`}
      onClick={() => { setNatural(false); setOpen(thumbnail.current?.src) }}>
      <img ref={thumbnail} width={128} height={80} alt="" onError={() => setFailed(true)} {...props(styles.thumbnail)} />
      {name}
    </Button> : name}
    <Button variant="quiet" data-testid="attachment-remove" aria-label={t('compose.removeFile', { name: label })} onClick={onRemove}>
      <Icon name="x" />
    </Button>
    {preview && open ? <Dialog fullScreen open title={t('compose.previewImage')} closeLabel={t('common.close')}
      actions={<Button variant="quiet" aria-pressed={natural} onClick={() => setNatural(!natural)}>1:1</Button>}
      onOpenChange={show => {
        if (show) {return}
        setOpen(undefined)
        trigger.current?.focus()
      }}>
      {natural ? <div role="group" tabIndex={0} aria-label={label} {...props(focusRing.ring, styles.scroll)}>
        <img alt={label} src={open} {...props(styles.natural)} />
      </div> : <img alt={label} src={open} {...props(styles.fit)} />}
    </Dialog> : null}
  </>
}
