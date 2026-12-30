import type { TrustChoice, TrustQuestion } from '@bangent/protocol'
import { dirname, resolve } from 'node:path'

import type { PiSettingsFile } from './agent-dir'

const loadPi = () => import('@earendil-works/pi-coding-agent')
let loaded: ReturnType<typeof loadPi> | undefined
const pi = () => (loaded ??= loadPi())

/**
 * Pi's project trust (`pi docs/security.md`), asked the way the CLI asks it. Pi cannot ask in RPC mode, so bangent asks before
 * it starts Pi in a folder with trust-gated resources and no saved decision, and saves the answer in Pi's own `trust.json`,
 * where the CLI would.
 */
export class ProjectTrust {
  constructor(
    readonly agentDir: string,
    readonly defaultTrust: () => PiSettingsFile[string] | undefined,
  ) {}

  /** The question to ask before Pi starts in `cwd`, or undefined when Pi already knows what to do there. */
  async question(cwd: string): Promise<TrustQuestion | undefined> {
    const { hasTrustRequiringProjectResources, ProjectTrustStore } = await pi()
    const setting = this.defaultTrust()
    if (setting === 'always' || setting === 'never') {return undefined}
    if (!hasTrustRequiringProjectResources(cwd)) {return undefined}
    if (new ProjectTrustStore(this.agentDir).get(cwd) !== null) {return undefined}
    const parent = dirname(resolve(cwd))
    return { cwd, ...(parent !== resolve(cwd) && { parent }) }
  }

  /** A saved refusal is not a pending question, but it still bars project memory. */
  async allowsMemory(cwd: string): Promise<boolean> {
    const { hasTrustRequiringProjectResources, ProjectTrustStore } = await pi()
    const decision = new ProjectTrustStore(this.agentDir).get(cwd)
    if (decision !== null) {return decision}
    const setting = this.defaultTrust()
    return setting === 'always' || (setting !== 'never' && !hasTrustRequiringProjectResources(cwd))
  }

  async forget(cwd: string): Promise<void> {
    const { ProjectTrustStore } = await pi()
    new ProjectTrustStore(this.agentDir).set(cwd, null)
  }

  async decide(cwd: string, choice: TrustChoice): Promise<void> {
    const { ProjectTrustStore } = await pi()
    const store = new ProjectTrustStore(this.agentDir)
    const path = resolve(cwd)
    if (choice === 'trust') {store.set(path, true)}
    else if (choice === 'distrust') {store.set(path, false)}
    else {store.setMany([{ path: dirname(path), decision: true }, { path, decision: null }])}
  }
}
