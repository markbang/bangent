import { useEffect } from 'react'

export function StylexDevRuntime() {
  useEffect(() => {
    if (import.meta.env.DEV) {void import('virtual:stylex:runtime')}
  }, [])
  return null
}
