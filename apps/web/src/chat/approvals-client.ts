import type { AgentApprovalRef } from './approvals'
import { apiFetch } from '../api-fetch'

/** Sends the user's answer to the agent run that is waiting for it. */
export async function answerApproval({ runId, requestId }: AgentApprovalRef, confirmed: boolean): Promise<void> {
  const response = await apiFetch(`/api/chat/${encodeURIComponent(runId)}/approvals/${encodeURIComponent(requestId)}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ confirmed }),
  })
  if (!response.ok) throw new Error(`Answering approval ${requestId} of run ${runId} failed with HTTP ${response.status}: ${await response.text()}`)
}
