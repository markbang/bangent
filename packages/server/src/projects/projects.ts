import type { Project } from '@bangent/protocol'
import { mkdirSync, readdirSync, realpathSync, statSync } from 'node:fs'
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path'

export class ProjectError extends Error {}

const inside = (child: string, parent: string) => {
  const path = relative(parent, child)
  return path === '' || (!path.startsWith(`..${sep}`) && path !== '..' && !isAbsolute(path))
}

/**
 * The directories sessions work in: the workspace root itself (`.`) and each directory directly in it, the way a VPS keeps
 * one clone per project under `/workspace`. Hidden directories are left out.
 */
export class Projects {
  readonly root: string

  constructor(root: string) {
    mkdirSync(root, { recursive: true })
    this.root = realpathSync(resolve(root))
  }

  list(): Project[] {
    const children = readdirSync(this.root, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
      .map((entry) => entry.name)
      .sort((a, b) => a.localeCompare(b))
    return [this.#project('.'), ...children.map((name) => this.#project(name))]
  }

  /** The project `id` names (`.` or a directory directly in the root); none is the root. */
  resolve(id = '.'): Project {
    if (id !== '.' && (id === '' || id.includes('/') || id.includes('\\') || id === '..' || id.startsWith('.'))) {
      throw new ProjectError(`Project ${JSON.stringify(id)} must be "." or the name of a directory in ${this.root}.`)
    }
    const path = id === '.' ? this.root : join(this.root, id)
    let real: string
    try {
      real = realpathSync(path)
    } catch {
      throw new ProjectError(`There is no project ${JSON.stringify(id)} in ${this.root}.`)
    }
    if (!statSync(real).isDirectory() || !inside(real, this.root)) throw new ProjectError(`${path} is not a directory inside ${this.root}.`)
    return this.#project(id)
  }

  /** The id a session's directory shows as: its path relative to the root, or the absolute path of one outside it. */
  idOf(cwd: string): string {
    const path = resolve(cwd)
    if (!inside(path, this.root)) return path
    return relative(this.root, path) || '.'
  }

  #project(id: string): Project {
    const path = id === '.' ? this.root : join(this.root, id)
    return { id, name: id === '.' ? basename(this.root) || this.root : id, path }
  }
}
