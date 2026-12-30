const slots = `root = Col([note, first, tasks, second, glue, last, cover])
$note = "早班 08:00-09:00"
$cost = "三十元"
$spine = "分拣书帖"
$glue = "调胶"
$cover = "裁封面"
note = Input($note, "交接摘要", "text")
first = Title("09:10–10:20")
tasks = List("steps", [prep])
prep = ListItem("备料", [cost, spine])
cost = Input($cost, "材料预算", "text")
spine = Input($spine, "装订工序", "text")
second = Title("11:00–12:00")
glue = Input($glue, "用胶工序", "text")
last = Title("2:30 PM — 4:00 PM")
cover = Input($cover, "封面工序", "text")`

const shifts = `root = Col([shifts])
$spine = "分拣书帖"
$glue = "调胶"
$cover = "裁封面"
shifts = Tabs([later, earlier])
later = TabItem("晚班", [cover])
cover = Input($cover, "封面工序", "text")
earlier = TabItem("早班", [spine, glue])
spine = Input($spine, "9 AM – 10 AM", "text")
glue = TextArea($glue, "用胶工序")`

const morning = '早班 09:10–12:00', afternoon = '晚班 12:00–15:00'
function points(early?: string, late?: string, wrong = false) {
  const label = late ? '12:30' : '13:00'
  const sheet = [
    `root = Col([${early ? 'shifts' : 'spine, glue, cover'}])`,
    '$spine = "分拣书帖"', '$glue = "调胶"', '$cover = "裁封面"',
    ...(early ? ['shifts = Tabs([later, earlier])', `later = TabItem("${late}", [cover])`,
      `earlier = TabItem("${early}", [spine, glue])`] : []),
    `spine = Input($spine, "${early ? '11:59' : '10:30'}", "text")`,
    'glue = TextArea($glue, "09:45")',
    `cover = Input($cover, "${label}", "text")`,
  ].join('\n')
  return { sheet, reply: `早班保留核对书脊和调胶，${label} 清点封面。`, proposal: `Replace("${wrong ? '09:45' : label}", "清点封面")` }
}

const reply = '早班按核对书脊和调胶执行。14:30–16:00 清点封面。'
export const bindery = new Map([
  ['clock-slots', { sheet: slots, reply, proposal: 'Replace("封面工序", "清点封面")' }],
  ['clock-tabs', { sheet: shifts, reply, proposal: 'Replace("封面工序", "清点封面")' }],
  ['clock-prose', { sheet: shifts, reply, proposal: '' }],
  ['clock-wrong', { sheet: slots, reply, proposal: 'Replace("用胶工序", "清点封面")' }],
  ['clock-point-tabs', points(morning, afternoon)],
  ['clock-point-flat', points()],
  ['clock-point-conflict-am', points('晚班', afternoon)],
  ['clock-point-outside-am', points('早班 10:00–11:00', afternoon)],
  ['clock-point-conflict-pm', points(morning, '早班')],
  ['clock-point-outside-pm', points(morning, '晚班 12:31–15:00')],
  ['clock-point-wrong', points(morning, afternoon, true)],
])
