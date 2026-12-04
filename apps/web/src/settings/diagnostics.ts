import type { DiagnosticsReport } from '@bangent/protocol'
import type { Locale, Translate } from '../i18n/translate'

export type DiagnosticsTone = 'ok' | 'warn' | 'bad' | 'muted'

export type DiagnosticsRow = {
  id: 'server' | 'agent' | 'sandbox' | 'model'
  label: string
  status: string
  rawStatus: string
  tone: DiagnosticsTone
  detail: string
}

type StatusPresentation = { status: string; tone: DiagnosticsTone }

function agentStatus(report: DiagnosticsReport['agent'], t: Translate): StatusPresentation {
  switch (report.status) {
    case 'ok':
      return { status: t('diagnostics.statusOk'), tone: 'ok' }
    case 'needs-setup':
      return { status: t('diagnostics.statusNeedsSetup'), tone: 'warn' }
    case 'unreachable':
      return { status: t('diagnostics.statusUnreachable'), tone: 'bad' }
    case 'unknown':
      return { status: t('diagnostics.statusUnknown'), tone: 'muted' }
  }
}

function agentCodeReason(code: DiagnosticsReport['agent']['code'], t: Translate): string | undefined {
  switch (code) {
    case 'ready':
      return undefined
    case 'needs-setup':
      return t('diagnostics.codeNoModel')
    case 'pi-unavailable':
      return t('diagnostics.codePiUnavailable')
    case 'agent-unreachable':
      return t('diagnostics.codeAgentUnreachable')
    case 'timeout':
      return t('diagnostics.codeTimeout')
  }
}

function sandboxStatus(report: DiagnosticsReport['sandbox'], t: Translate): StatusPresentation {
  switch (report.status) {
    case 'ok':
      return { status: t('diagnostics.statusOk'), tone: 'ok' }
    case 'unreachable':
      return { status: t('diagnostics.statusUnreachable'), tone: 'bad' }
    case 'unknown':
      return { status: t('diagnostics.statusUnknown'), tone: 'muted' }
  }
}

function sandboxModeLabel(mode: DiagnosticsReport['sandbox']['mode'], t: Translate): string {
  switch (mode) {
    case 'remote':
      return t('diagnostics.modeRemote')
    case 'local':
      return t('diagnostics.modeLocal')
    case 'unknown':
      return t('diagnostics.modeUnknown')
  }
}

function sandboxCodeReason(code: DiagnosticsReport['sandbox']['code'], t: Translate): string | undefined {
  switch (code) {
    case 'remote':
    case 'local':
      return undefined
    case 'sandbox-unreachable':
      return t('diagnostics.codeSandboxUnreachable')
    case 'agent-unreachable':
      return t('diagnostics.codeAgentUnreachable')
    case 'timeout':
      return t('diagnostics.codeTimeout')
  }
}

function modelStatus(report: DiagnosticsReport['model'], t: Translate): StatusPresentation {
  switch (report.status) {
    case 'ready':
      return { status: t('diagnostics.statusReady'), tone: 'ok' }
    case 'needs-setup':
      return { status: t('diagnostics.statusNeedsSetup'), tone: 'warn' }
    case 'unavailable':
      return { status: t('diagnostics.statusUnavailable'), tone: 'bad' }
    case 'unknown':
      return { status: t('diagnostics.statusUnknown'), tone: 'muted' }
  }
}

function modelDetail(report: DiagnosticsReport['model'], t: Translate): string {
  if (report.status === 'ready' && report.provider && report.model) {
    return `${report.provider}/${report.model}`
  }
  switch (report.code) {
    case 'ready':
    case 'needs-setup':
      return t('diagnostics.codeNoModel')
    case 'pi-unavailable':
      return t('diagnostics.codePiUnavailable')
    case 'agent-unreachable':
      return t('diagnostics.codeAgentUnreachable')
  }
}

export function diagnosticsRows(report: DiagnosticsReport, t: Translate): Array<DiagnosticsRow> {
  const agentState = agentStatus(report.agent, t)
  const agentDetail = [agentCodeReason(report.agent.code, t), t('diagnostics.latency', { ms: report.agent.latencyMs })]
    .filter((part): part is string => part !== undefined)
    .join(' · ')

  const sandboxState = sandboxStatus(report.sandbox, t)
  const sandboxDetail = [
    sandboxModeLabel(report.sandbox.mode, t),
    sandboxCodeReason(report.sandbox.code, t),
    report.sandbox.mode === 'remote' ? t('diagnostics.latency', { ms: report.sandbox.latencyMs }) : undefined,
  ]
    .filter((part): part is string => part !== undefined)
    .join(' · ')

  const modelState = modelStatus(report.model, t)

  return [
    {
      id: 'server',
      label: t('diagnostics.server'),
      status: t('diagnostics.statusOk'),
      rawStatus: report.server.status,
      tone: 'ok',
      detail: t('diagnostics.latency', { ms: report.server.latencyMs }),
    },
    {
      id: 'agent',
      label: t('diagnostics.agent'),
      status: agentState.status,
      rawStatus: report.agent.status,
      tone: agentState.tone,
      detail: agentDetail,
    },
    {
      id: 'sandbox',
      label: t('diagnostics.sandbox'),
      status: sandboxState.status,
      rawStatus: report.sandbox.status,
      tone: sandboxState.tone,
      detail: sandboxDetail,
    },
    {
      id: 'model',
      label: t('diagnostics.model'),
      status: modelState.status,
      rawStatus: report.model.status,
      tone: modelState.tone,
      detail: modelDetail(report.model, t),
    },
  ]
}

export function formatCheckedAt(timestamp: number, locale: Locale): string {
  return new Intl.DateTimeFormat(locale === 'zh' ? 'zh-CN' : 'en-US', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).format(new Date(timestamp))
}
