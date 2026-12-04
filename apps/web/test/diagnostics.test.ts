import { describe, expect, test } from 'bun:test'
import type { DiagnosticsReport } from '@bangent/protocol'
import { translator } from '../src/i18n/translate'
import { diagnosticsRows, formatCheckedAt } from '../src/settings/diagnostics'

describe('diagnostics presentation', () => {
  test('formats healthy remote-sandbox report in English and Chinese without leaking sensitive data', () => {
    const report: DiagnosticsReport = {
      checkedAt: 1_733_328_000_000,
      server: { status: 'ok', latencyMs: 2, code: 'ready' },
      agent: { status: 'ok', latencyMs: 5, code: 'ready' },
      sandbox: { status: 'ok', mode: 'remote', latencyMs: 3, code: 'remote' },
      model: { status: 'ready', provider: 'anthropic', model: 'claude-sonnet-4', code: 'ready' },
    }

    const enRows = diagnosticsRows(report, translator('en'))
    expect(enRows).toEqual([
      { id: 'server', label: 'Server', status: 'Healthy', rawStatus: 'ok', tone: 'ok', detail: '2 ms' },
      { id: 'agent', label: 'Agent', status: 'Healthy', rawStatus: 'ok', tone: 'ok', detail: '5 ms' },
      { id: 'sandbox', label: 'Sandbox', status: 'Healthy', rawStatus: 'ok', tone: 'ok', detail: 'Remote · 3 ms' },
      { id: 'model', label: 'Default model', status: 'Ready', rawStatus: 'ready', tone: 'ok', detail: 'anthropic/claude-sonnet-4' },
    ])

    const zhRows = diagnosticsRows(report, translator('zh'))
    expect(zhRows).toEqual([
      { id: 'server', label: '服务端', status: '正常', rawStatus: 'ok', tone: 'ok', detail: '2 ms' },
      { id: 'agent', label: 'Agent', status: '正常', rawStatus: 'ok', tone: 'ok', detail: '5 ms' },
      { id: 'sandbox', label: '沙箱', status: '正常', rawStatus: 'ok', tone: 'ok', detail: '远端模式 · 3 ms' },
      { id: 'model', label: '默认模型', status: '就绪', rawStatus: 'ready', tone: 'ok', detail: 'anthropic/claude-sonnet-4' },
    ])

    const serialized = JSON.stringify({ enRows, zhRows })
    expect(serialized).not.toContain('http://')
    expect(serialized).not.toContain('Bearer')
    expect(serialized).not.toContain('apiKey')
  })

  test('formats local sandbox, needs-setup, and degraded unreachable states clearly', () => {
    const needsSetup: DiagnosticsReport = {
      checkedAt: 1_733_328_000_000,
      server: { status: 'ok', latencyMs: 1, code: 'ready' },
      agent: { status: 'needs-setup', latencyMs: 6, code: 'needs-setup' },
      sandbox: { status: 'ok', mode: 'local', latencyMs: 0, code: 'local' },
      model: { status: 'needs-setup', provider: null, model: null, code: 'needs-setup' },
    }
    expect(diagnosticsRows(needsSetup, translator('en'))).toEqual([
      { id: 'server', label: 'Server', status: 'Healthy', rawStatus: 'ok', tone: 'ok', detail: '1 ms' },
      { id: 'agent', label: 'Agent', status: 'Needs setup', rawStatus: 'needs-setup', tone: 'warn', detail: 'Not configured · 6 ms' },
      { id: 'sandbox', label: 'Sandbox', status: 'Healthy', rawStatus: 'ok', tone: 'ok', detail: 'Local' },
      { id: 'model', label: 'Default model', status: 'Needs setup', rawStatus: 'needs-setup', tone: 'warn', detail: 'Not configured' },
    ])

    const agentDown: DiagnosticsReport = {
      checkedAt: 1_733_328_000_000,
      server: { status: 'ok', latencyMs: 12, code: 'ready' },
      agent: { status: 'unreachable', latencyMs: 11, code: 'timeout' },
      sandbox: { status: 'unknown', mode: 'unknown', latencyMs: 0, code: 'timeout' },
      model: { status: 'unknown', provider: null, model: null, code: 'agent-unreachable' },
    }
    expect(diagnosticsRows(agentDown, translator('zh'))).toEqual([
      { id: 'server', label: '服务端', status: '正常', rawStatus: 'ok', tone: 'ok', detail: '12 ms' },
      { id: 'agent', label: 'Agent', status: '不可达', rawStatus: 'unreachable', tone: 'bad', detail: '请求超时 · 11 ms' },
      { id: 'sandbox', label: '沙箱', status: '未知', rawStatus: 'unknown', tone: 'muted', detail: '未知模式 · 请求超时' },
      { id: 'model', label: '默认模型', status: '未知', rawStatus: 'unknown', tone: 'muted', detail: '无法连接 Agent' },
    ])
  })

  test('formats checkedAt timestamp in HH:MM:SS format', () => {
    expect(formatCheckedAt(1_733_328_000_000, 'en')).toMatch(/^\d{2}:\d{2}:\d{2}$/)
    expect(formatCheckedAt(1_733_328_000_000, 'zh')).toMatch(/^\d{2}:\d{2}:\d{2}$/)
  })
})
