export const budgetPrompt = '帮我做一份可交互的杭州旅行预算分配，能改预算和人数，实时重算人均费用。'
export const itineraryPrompt = 'Make a checkable itinerary for a day in London.'
export const discussionPrompt = 'Explain the openui-live code fence for interactive answers.'
export const ordinaryPrompt = 'List the costs of visiting Hangzhou.'

export const budgetReply = `两人去杭州，初始预算 6000 元：住宿 2400 元，交通与餐饮 3600 元，人均 3000 元。

\`\`\`openui-live
root = Col([heading, budget, people, stay, rest, share])
$budget = 6000
$people = 2
heading = Title("杭州 · 旅行预算")
budget = Input($budget, "总预算（元）", "number")
people = Input($people, "人数", "number")
stay = Text("住宿 · ¥" + @Round($budget * 0.4, 2))
rest = Text("交通与餐饮 · ¥" + @Round($budget * 0.6, 2))
share = Text("人均 · ¥" + @Round($budget / $people, 2))
\`\`\``

export const itineraryReply = `Start at Borough Market, spend the afternoon at Tate Modern, then walk by the river.

\`\`\`openui-live
root = Col([heading, market, museum, walk])
$first = false
$second = false
$third = false
heading = Title("Saturday · South Bank")
market = Checkbox($first, "09:30 · Borough Market", true)
museum = Checkbox($second, "13:00 · Tate Modern", true)
walk = Checkbox($third, "17:00 · Thames Path", true)
\`\`\``

// The serial browser suite and isolated Pi tests supply the next fake answer, never a prompt matcher.
export function openUIFixtureExtension(path: string) {
  return `export default function (pi) {
  let legacy = false
  for (const event of ['message_start', 'message_end']) {
    pi.on(event, ({ message }) => {
      if (legacy && message.role === 'assistant') message.interactiveReply = true
    })
  }
  pi.on('before_provider_request', async ({ payload }, ctx) => {
    if (payload.model !== 'fake-1') return
    legacy = false
    const last = payload.messages.at(-1)
    const next = Bun.file(${JSON.stringify(path)})
    if (last?.role !== 'user' || !(await next.exists())) return
    const fixture = await next.json()
    if (fixture.toolCall) {
      if (ctx.cwd !== fixture.cwd || !payload.tools?.some(t => t.function.name === fixture.toolCall.name)) return
      const text = typeof last.content === 'string' ? last.content : last.content.map(part => part.text).join('')
      if (text !== fixture.prompt) return
      await next.delete()
      return { ...payload, fakeToolCall: fixture.toolCall }
    }
    await next.delete()
    if (fixture.projectDefault) {
      const content = '[[project_default: ' + JSON.stringify(fixture.projectDefault) + ']]'
      return { ...payload, messages: [...payload.messages.slice(0, -1), { ...last, content }] }
    }
    if (fixture.delivery) {
      const content = '[[delivery]]' + JSON.stringify({ delivery: fixture.delivery, stream: !!fixture.stream })
      return { ...payload, messages: [...payload.messages.slice(0, -1), { ...last, content }] }
    }
    legacy = !!fixture.legacy
    const marker = JSON.stringify(payload.messages[0]).match(/⟪[0-9a-f-]+:view⟫/)?.[0]
    const answer = fixture.program ? [fixture.text, marker, fixture.program, '⟪/view⟫'].join('\\n') : fixture.text
    const content = fixture.program && !marker ? 'Missing answer view guide' : (legacy || fixture.stream ? '[[stream-echo]]' : '[[echo]]') + answer
    return { ...payload, messages: [...payload.messages.slice(0, -1), { ...last, content }] }
  })
}`
}
