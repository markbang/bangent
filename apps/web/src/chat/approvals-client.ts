import type { AgentApprovalRef } from './approvals'
import { api } from '../api'

/** Sends the user's answer to the agent run that is waiting for it. */
export const answerApproval = ({ runId, requestId }: AgentApprovalRef, confirmed: boolean) => api.chat.answerApproval(runId, requestId, confirmed)
