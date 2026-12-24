/** Both the Pi prompt and replay require a request for controls, not a language tag alone. */
export function wantsInteractiveReply(prompt: string) {
  if (prompt.length > 4096 || /```|~~~|openui-live|示例|代码|语法|围栏|解释|介绍|什么是|不要|无需|不需要|纯文本|\b(?:code|syntax|fences?|examples?|explain|describe|what is|plain text|without|not|no|don't)\b/i.test(prompt)) {return false}
  return /可交互|交互式|(?:可以?|能)勾选|可编辑|实时重算|实时计算|自动重算|联动计算|(?:能|可以?)(?:调整|修改|改)(?:总?预算|人数)|\b(?:interactive|checkable|tickable|editable|recalculat(?:e|es|ing)\s+(?:live|instantly|automatically)|check off|tick off)\b/i.test(prompt)
}
