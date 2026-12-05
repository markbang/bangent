import { describe, expect, test } from 'bun:test'
import { createSessionView } from '@bangent/sdk'
import type { AgentMessage, SessionView } from '@bangent/sdk'
import {
  closeUnclosedFence,
  exportMarkdownFilename,
  fenceCode,
  formatSessionMarkdown,
  sanitizeMarkdownText,
} from '../src/chat/export-markdown'
import { translator } from '../src/i18n/translate'

function viewOf(messages: Array<AgentMessage>, extras: Partial<SessionView> = {}): SessionView {
  return { ...createSessionView(), ...extras, messages }
}

describe('exportMarkdownFilename', () => {
  test('builds clean ASCII and bilingual slugs ending in .md', () => {
    expect(exportMarkdownFilename('Fix Login Timeout!')).toBe('fix-login-timeout.md')
    expect(exportMarkdownFilename('修复登录超时与导出')).toBe('修复登录超时与导出.md')
    expect(exportMarkdownFilename('Round 7A: 导出 Markdown / Search')).toBe('round-7a-导出-markdown-search.md')
    expect(exportMarkdownFilename('release-notes.md')).toBe('release-notes.md')
  })

  test('strips path traversal, special characters, and falls back safely', () => {
    expect(exportMarkdownFilename('../../etc/passwd?a=1<script>*')).toBe('etc-passwd-a-1-script.md')
    expect(exportMarkdownFilename(String.raw`a/b\c:d*e?f"g<h>i|j`)).toBe('a-b-c-d-e-f-g-h-i-j.md')
    expect(exportMarkdownFilename('')).toBe('conversation.md')
    expect(exportMarkdownFilename('   \n\t  ')).toBe('conversation.md')
    expect(exportMarkdownFilename('!!! /// ...')).toBe('conversation.md')
    expect(exportMarkdownFilename('CON')).toBe('conversation.md')
    expect(exportMarkdownFilename(undefined)).toBe('conversation.md')
  })

  test('caps excessively long titles to a bounded filename', () => {
    const filename = exportMarkdownFilename('word '.repeat(40))
    expect(filename.endsWith('.md')).toBe(true)
    expect(filename.length).toBeLessThanOrEqual(83)
    expect(filename.endsWith('-.md')).toBe(false)
  })
})

describe('code fence safety', () => {
  test('uses a fence strictly longer than any backtick run inside the content', () => {
    const inner = 'Example:\n```ts\nconst ok = true\n```'
    const fenced = fenceCode(inner, 'md')
    expect(fenced.startsWith('````md\n')).toBe(true)
    expect(fenced.endsWith('\n````')).toBe(true)
    expect(fenced).toContain(inner)

    const fourTicks = '````\nnested\n````'
    const deeper = fenceCode(fourTicks)
    expect(deeper.startsWith('`````\n')).toBe(true)
    expect(deeper.endsWith('\n`````')).toBe(true)
  })

  test('closes unclosed code fences while preserving already-valid nested fences', () => {
    expect(closeUnclosedFence('```ts\nconst x = 1')).toBe('```ts\nconst x = 1\n```')
    expect(closeUnclosedFence('````md\n```js\nalert(1)\n```\n````')).toBe('````md\n```js\nalert(1)\n```\n````')
  })
})

describe('formatSessionMarkdown', () => {
  test('formats title, multi-turn conversation, code blocks, and concise tool summaries', () => {
    const view = viewOf(
      [
        {
          role: 'user',
          content: [
            { type: 'text', text: 'Please inspect packages/server/src/app.ts and run tests.' },
            { type: 'image', data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB', mimeType: 'image/png' },
          ],
          timestamp: 1,
        },
        {
          role: 'assistant',
          content: [
            { type: 'thinking', thinking: 'Internal reasoning that should stay omitted.' },
            { type: 'toolCall', id: 'tc-1', name: 'read', arguments: { path: 'packages/server/src/app.ts' } },
            { type: 'toolCall', id: 'tc-2', name: 'edit', arguments: { path: 'packages/server/src/app.ts' } },
            { type: 'toolCall', id: 'tc-3', name: 'bash', arguments: { command: 'bun test' } },
            {
              type: 'text',
              text: 'I updated the timeout handling.\n\n```ts\nconst timeoutMs = 5000\n```',
            },
          ],
          provider: 'fake',
          model: 'fake-1',
          stopReason: 'stop',
          timestamp: 2,
        },
        {
          role: 'toolResult',
          toolCallId: 'tc-1',
          toolName: 'read',
          content: [{ type: 'text', text: 'file content' }],
          isError: false,
          timestamp: 3,
        },
        {
          role: 'toolResult',
          toolCallId: 'tc-2',
          toolName: 'edit',
          content: [{ type: 'text', text: 'edited' }],
          details: { patch: '--- a/app.ts\n+++ b/app.ts\n@@ -1,2 +1,2 @@\n-old\n+new\n+added' },
          isError: false,
          timestamp: 4,
        },
        {
          role: 'toolResult',
          toolCallId: 'tc-3',
          toolName: 'bash',
          content: [{ type: 'text', text: '1 failed' }],
          isError: true,
          timestamp: 5,
        },
        {
          role: 'user',
          content: 'Show an unclosed snippet:\n```js\nconsole.log("hi")',
          timestamp: 6,
        },
        {
          role: 'assistant',
          content: [{ type: 'text', text: 'All good now.' }],
          provider: 'fake',
          model: 'fake-1',
          stopReason: 'stop',
          timestamp: 7,
        },
      ],
      {
        tools: {
          'tc-1': { toolCallId: 'tc-1', toolName: 'read', args: { path: 'packages/server/src/app.ts' }, running: false, durationMs: 12 },
          'tc-2': { toolCallId: 'tc-2', toolName: 'edit', args: { path: 'packages/server/src/app.ts' }, running: false, durationMs: 45 },
          'tc-3': { toolCallId: 'tc-3', toolName: 'bash', args: { command: 'bun test' }, running: false, isError: true, durationMs: 1500 },
        },
      },
    )

    const md = formatSessionMarkdown({ title: 'Diagnostics timeout fix', view, t: translator('en') })

    expect(md).toContain('# Diagnostics timeout fix')
    expect(md).toContain('## You')
    expect(md).toContain('_1 image attached_')
    expect(md).not.toContain('iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB')
    expect(md).toContain('## Assistant')
    expect(md).toContain('**Tools**')
    expect(md).toContain('- `read` `packages/server/src/app.ts` (Done, 12ms)')
    expect(md).toContain('- `edit` `packages/server/src/app.ts` (Done, +2 / -1, 45ms)')
    expect(md).toContain('- `bash` `bun test` (Failed, 1.5s)')
    expect(md).not.toContain('Internal reasoning that should stay omitted.')
    expect(md).toContain('```ts\nconst timeoutMs = 5000\n```')
    // Unclosed fence in the second user turn is closed before the following assistant heading.
    expect(md).toContain('```js\nconsole.log("hi")\n```\n\n## Assistant\n\nAll good now.')

    const zhMd = formatSessionMarkdown({ title: '', view, t: translator('zh') })
    expect(zhMd).toContain('# 未命名对话')
    expect(zhMd).toContain('## 你')
    expect(zhMd).toContain('## 助手')
    expect(zhMd).toContain('**工具调用**')
    expect(zhMd).toContain('_已附 1 张图片_')
  })

  test('safely fences bash output containing triple backticks', () => {
    const view = viewOf([
      {
        role: 'bashExecution',
        command: 'cat README.md',
        output: 'Usage:\n```sh\nbun test\n```\n',
        exitCode: 0,
        cancelled: false,
        truncated: false,
        timestamp: 1,
      },
    ])

    const md = formatSessionMarkdown({ title: 'Fence check', view, t: translator('en') })
    expect(md).toContain('```sh\ncat README.md\n```')
    expect(md).toContain('````\nUsage:\n```sh\nbun test\n```\n````')
  })

  test('redacts credentials, tokens, cookies, and internal host or service paths without mangling public URLs', () => {
    const secretKey = 'sk-proj-secret1234567890abcdef'
    const bearerToken = 'oauth_secret_token_9876543210'
    const sessionCookie = 'sess_live_secret_value_abc123'
    const csrfCookie = 'csrf_secret_value_xyz789'
    const sandboxToken = 'sbx_secret_token_0011223344'
    const jwt = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJvd25lciJ9.signaturepart123456'

    const view = viewOf([
      {
        role: 'user',
        content: [
          `Check /home/bangbang/bangent/config.json and /data/bangent/agent/models.json`,
          `Also /workspace/bangent/packages/server/src/app.ts and C:\\Users\\alice\\secrets.env`,
          `Docs: https://github.com/markbang/bangent and internal http://sandbox-internal.local:49123/health`,
        ].join('\n'),
        timestamp: 1,
      },
      {
        role: 'assistant',
        content: [
          {
            type: 'toolCall',
            id: 'tc-secret',
            name: 'bash',
            arguments: { command: `curl -H "Authorization: Bearer ${bearerToken}" http://agent:3001/api/settings/diagnostics` },
          },
          {
            type: 'text',
            text: [
              `BANGENT_API_KEY=${secretKey}`,
              `BANGENT_SANDBOX_TOKEN=${sandboxToken}`,
              `Cookie: bangent_session=${sessionCookie}; bangent_csrf=${csrfCookie}`,
              `JWT: ${jwt}`,
              `JSON: {"apiKey": "${secretKey}"}`,
              `Relative path stays readable: packages/server/src/app.ts`,
            ].join('\n'),
          },
        ],
        provider: 'fake',
        model: 'fake-1',
        stopReason: 'stop',
        timestamp: 2,
      },
      {
        role: 'toolResult',
        toolCallId: 'tc-secret',
        toolName: 'bash',
        content: [{ type: 'text', text: 'ok' }],
        isError: false,
        timestamp: 3,
      },
    ])

    const md = formatSessionMarkdown({ title: 'Audit /workspace/secret', view, t: translator('en') })

    for (const forbidden of [
      secretKey,
      bearerToken,
      sessionCookie,
      csrfCookie,
      sandboxToken,
      jwt,
      '/home/bangbang',
      '/data/bangent',
      '/workspace/bangent',
      '/workspace/secret',
      String.raw`C:\Users\alice`,
      'sandbox-internal.local',
      '49123',
      'http://agent:3001',
    ]) {
      expect(md).not.toContain(forbidden)
    }

    expect(md).toContain('https://github.com/markbang/bangent')
    expect(md).toContain('packages/server/src/app.ts')
    expect(sanitizeMarkdownText('https://example.com/home/guide')).toBe('https://example.com/home/guide')
    expect(sanitizeMarkdownText('https://agentic.example.com/docs')).toBe('https://agentic.example.com/docs')
  })

  test('redacts RFC1918 private IPv4 URLs while preserving public and boundary IPv4 URLs', () => {
    const privateUrls = [
      'http://10.0.0.1',
      'https://10.255.255.254:8443/v1/health',
      'http://192.168.0.1',
      'http://192.168.1.20:3000/health',
      'https://192.168.255.254/api/v1?x=1',
      'http://172.16.0.1',
      'http://172.20.10.5:8080/status',
      'https://172.31.255.254:9000/internal',
    ]

    for (const url of privateUrls) {
      expect(sanitizeMarkdownText(`Target: ${url} done`)).toBe('Target: [redacted-url] done')
      expect(sanitizeMarkdownText(`Check \`${url}\``)).toBe('Check `[redacted-url]`')
    }

    const publicAndBoundaryUrls = [
      'https://example.com/api/v1',
      'http://172.15.0.1',
      'http://172.15.255.255:8080/health',
      'http://172.32.0.1',
      'https://172.32.0.1:8443/status',
      'http://192.169.1.1',
      'http://192.167.1.1:3000/api',
      'http://11.0.0.1/status',
      'http://8.8.8.8/dns',
      'http://10.0.0.1.example.com/docs',
      'http://192.168.1.20.nip.io/app',
    ]

    for (const url of publicAndBoundaryUrls) {
      expect(sanitizeMarkdownText(`Public: ${url} ok`)).toBe(`Public: ${url} ok`)
    }
  })
})

test('keeps intermediate replies between the tool calls they originally separated', () => {
  const view = viewOf([{ role: 'assistant', stopReason: 'stop', timestamp: 1, content: [
    { type: 'text', text: 'Before the first call' },
    { type: 'toolCall', id: '1', name: 'first', arguments: {} },
    { type: 'text', text: 'Between calls' },
    { type: 'toolCall', id: '2', name: 'second', arguments: {} },
    { type: 'text', text: 'After the second call' },
  ] }])
  const markdown = formatSessionMarkdown({ view })
  expect(markdown.match(/Before the first call|`first`|Between calls|`second`|After the second call/g)).toEqual([
    'Before the first call', '`first`', 'Between calls', '`second`', 'After the second call',
  ])
})
