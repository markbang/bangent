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

// Only the isolated test Pi changes a fake provider request. The saved prompt and SSE stay real.
export const openUIFixtureExtension = `export default function (pi) {
  const replies = new Map(${JSON.stringify([
    [budgetPrompt, budgetReply], [itineraryPrompt, itineraryReply],
    [discussionPrompt, budgetReply], [ordinaryPrompt, budgetReply],
  ])})
  pi.on('before_provider_request', ({ payload }) => {
    if (payload.model !== 'fake-1') return
    const last = payload.messages.at(-1)
    if (last?.role !== 'user') return
    const prompt = typeof last.content === 'string' ? last.content : last.content.map(x => x.text).join('')
    const reply = replies.get(prompt)
    if (!reply) return
    const guided = payload.messages.some(m => ['system', 'developer'].includes(m.role) && JSON.stringify(m.content).includes('OpenUI Lang 1.0'))
    const expected = prompt === ${JSON.stringify(budgetPrompt)} || prompt === ${JSON.stringify(itineraryPrompt)}
    const content = expected !== guided ? 'Unexpected guide' : (expected ? '[[stream-echo]]' : '[[echo]]') + reply
    return { ...payload, messages: [...payload.messages.slice(0, -1), { ...last, content }] }
  })
}`
