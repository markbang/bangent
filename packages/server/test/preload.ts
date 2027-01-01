import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * Pi runs in the test process and reads its environment as the CLI reads a shell's: provider keys, and skills under
 * `~/.agents`. Tests see only what they set up, so the environment keeps the basics and `HOME` is an empty directory.
 */
const keep = /^(PATH|TMPDIR|TMP|TEMP|LANG|LC_[A-Z]+|TZ|TERM|USER|LOGNAME|SHELL|CI|NO_COLOR|FORCE_COLOR|BUN_[A-Z_]+|NODE_[A-Z_]+|BANGENT_TEST_DOCKER|BANGENT_TEST_NODE_CLI)$/
for (const name of Object.keys(process.env)) {
  if (!keep.test(name)) {delete process.env[name]}
}
process.env.HOME = mkdtempSync(join(tmpdir(), 'bangent-test-home-'))
