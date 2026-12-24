import { afterEach, expect, test } from 'bun:test'
import { agentDirOf, boot, cleanup, follow, put, settled, tempBase } from '../../../packages/server/test/helpers'
import { budgetPrompt, budgetReply, discussionPrompt, itineraryPrompt, itineraryReply, openUIFixtureExtension, ordinaryPrompt } from '../e2e/openui-fixtures'
import { blocksOf } from '../src/chat/transcript'
import { openUIEnvelope } from '../src/chat/openui-envelope'
import { displayValue, openUIRows } from '../src/chat/openui-program'

afterEach(cleanup)

test('real Pi with synthetic responses: request-only guidance, progressive rows, replay and inert examples', async () => {
  const base = tempBase()
  put(`${agentDirOf(base)}/extensions/openui.ts`, openUIFixtureExtension)
  const server = await boot(base, { env: { BANGENT_PROVIDER: 'fake' } })
  try {
    const id = await server.session()
    for (const [prompt, reply, count] of [
      [budgetPrompt, budgetReply, 6], [ordinaryPrompt, budgetReply, 0],
      [itineraryPrompt, itineraryReply, 4], [discussionPrompt, budgetReply, 0],
    ] as const) {
      const from = await server.snapshot(id)
      expect((await server.prompt(id, prompt)).status).toBe(200)
      const partial = new Set<number>()
      await follow(server, id, (view, record) => {
        const block = blocksOf(view).reverse().find(block => block.kind === 'text')
        if (block?.kind === 'text' && block.streaming && block.interactive) {
          const live = openUIEnvelope(block.text, true)
          if (live?.program) {partial.add(openUIRows(live.program, true)?.length ?? 0)}
        }
        return settled(view, record)
      }, { from })
      const saved = blocksOf((await server.snapshot(id)).view).reverse()
      expect(saved.find(block => block.kind === 'user')?.text).toBe(prompt)
      const block = saved.find(block => block.kind === 'text')
      expect(block?.text).toBe(reply)
      expect(!!block?.interactive).toBe(!!count)
      if (count) {
        expect(partial.has(2)).toBe(true)
        const live = openUIEnvelope(block?.text ?? '', false)
        const rows = openUIRows(live?.program ?? '', false)
        expect(rows).toHaveLength(count)
        if (prompt === budgetPrompt) {
          const changes = new Map([['$budget', 8400], ['$people', 3]])
          expect(rows?.flatMap(item => item.kind === 'Text' ? [displayValue(item.value, changes)] : []))
            .toEqual(['住宿 · ¥3360', '交通与餐饮 · ¥5040', '人均 · ¥2800'])
        } else {
          expect(rows?.filter(item => item.kind === 'Checkbox')).toHaveLength(3)
        }
      } else {expect(partial.size).toBe(0)}
    }
  } finally {
    await server.close()
  }
}, 30_000)
