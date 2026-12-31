import { argv, write } from 'bun'
import { join } from 'node:path'
import { openDatabase } from '../../packages/internal/src/db/database'

const home = argv[2]
const now = Date.now()
const db = openDatabase(join(home, 'data', 'bangent.sqlite'))
const cwd = '/workspace/Legacy'
db.run("INSERT INTO users VALUES ('owner','owner@example.test','unused',?)", [now])
db.run(
  `INSERT INTO sessions(session_id,user_id,cwd,title,created_at,updated_at,draft,prompted,shared,pi_session_file)
  VALUES ('old-chat','owner',?,'Migrated',?,?,'Next question',1,1,'/workspace/platform/.pi/old.jsonl')`,
  [cwd, now, now],
)
db.run(
  `INSERT INTO attachments(attachment_id,session_id,filename,media_type,size,created_at,user_id)
  VALUES ('old-file','old-chat','note.txt','text/plain',4,?,'owner')`,
  [now],
)
db.run("INSERT INTO project_briefs VALUES ('owner',?,'old',?,'Owner reviewed brief')", [cwd, now])
db.run("INSERT INTO project_defaults VALUES ('d','owner',?,'Reply in Chinese')", [cwd])
db.close()
const messages = [
  { type: 'session', version: 3, id: 'old-chat', timestamp: new Date(now).toISOString(), cwd },
  { type: 'message', id: 'q', parentId: null, message: { role: 'user', content: 'Old question', timestamp: now } },
  {
    type: 'message',
    id: 'a',
    parentId: 'q',
    message: { role: 'assistant', content: [{ type: 'text', text: 'Old reply' }], stopReason: 'stop', timestamp: now },
  },
]
await write(join(home, 'projects/platform/.pi/old.jsonl'), messages.map((row) => JSON.stringify(row)).join('\n'))
await write(join(home, 'data/attachments/old-chat/old-file'), 'note')
await write(join(home, 'projects/Legacy/notes/hello.md'), 'From Compose')
await write(join(home, 'projects/Legacy/.env.local'), 'must not migrate')
await write(join(home, 'projects/Legacy/node_modules/unused.txt'), 'must not migrate')
