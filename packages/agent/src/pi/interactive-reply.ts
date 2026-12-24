import { wantsInteractiveReply } from '@bangent/protocol'
import type { ExtensionFactory } from '@earendil-works/pi-coding-agent'

const guide = `For a request for an interactive answer here (not code, explanations or building an app), use this Bangent subset of OpenUI Lang 1.0. First give a short standalone plain-text answer in the user's language with all starting results for text-only readers. The live view REPLACES that text: include the full answer in the controls, once, with changing numbers only in bindings or formulas. Then a blank line and ONE final fenced block tagged openui-live, exactly like:
\`\`\`openui-live
root = Col([title, quantity, price, total, packed])
$n = 3
$cost = 12
$done = false
title = Title("Supplies")
quantity = Input($n, "Units", "number")
price = Input($cost, "Unit cost", "number")
total = Text("Total: " + @Round($n * $cost, 2))
packed = Checkbox($done, "Packed", true)
\`\`\`
Choose and order rows for this task. Use only those signatures. Root first, then literal $defaults, then one named row per line in root order. Use distinct lowercase ASCII names. Bind every adjustable quantity to its own numeric Input, each task to its own boolean Checkbox. Compute all changing results with Text, numeric $variables, + - * / and @Round(expression, 2); no other functions, actions, URLs, markup or tools for rendering. Double-quote strings. Max 24 rows, 160 characters per label, 512 per line, 8K total. Edits are local only. If unsuitable just use normal Markdown.`

export const interactiveReply: ExtensionFactory = pi => {
  pi.on('before_agent_start', event => {
    if (event.messageType === 'user' && wantsInteractiveReply(event.prompt)) {
      return { systemPrompt: `${event.systemPrompt}\n\n${guide}` }
    }
  })
}
