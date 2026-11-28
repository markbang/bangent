/**
 * `bun apps/web/server/auth/setup-token.ts`: prints a fresh setup token for the database in `BANGENT_DB`, replacing the one
 * the server printed at start. In the container: `docker compose exec bangent bun /app/apps/web/server/auth/setup-token.ts`.
 */
import { defaultDatabasePath } from '../db/database'
import { AuthService, setupTokenLine } from './auth'

const path = defaultDatabasePath()
const auth = new AuthService({ path })
try {
  const token = auth.rotateSetupToken()
  if (token === undefined) {
    console.error(`bangent: ${path} already has its account; registration is closed, so there is no setup token. Sign in at /login.`)
    process.exitCode = 1
  } else {
    console.log(setupTokenLine(token))
  }
} finally {
  auth.close()
}
