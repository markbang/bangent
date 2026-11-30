import { VERSION } from '@earendil-works/pi-coding-agent'

export const piVersion = '1.6.1'

/** The Pi SDK in the server is the pinned one: what the docs, the record format and the tests describe. */
export function assertPiVersion(): void {
  if (VERSION !== piVersion) {throw new Error(`installed Pi is ${VERSION}; bangent is pinned to ${piVersion}. Run \`bun install --frozen-lockfile\`.`)}
}
