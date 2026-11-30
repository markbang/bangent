export function warn(message: string, error: unknown): void {
  // oxlint-disable-next-line no-console -- Browser failures remain visible in developer tools.
  console.warn(message, error)
}
