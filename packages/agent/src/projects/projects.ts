import type { Project } from '@bangent/protocol'
import { existsSync, lstatSync, mkdirSync, readdirSync, realpathSync, rmSync, statSync } from 'node:fs'
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path'

export class ProjectError extends Error {}
export class ProjectExistsError extends ProjectError {}

const maxProjectNameLength = 80
const hasControlChar = (name: string) => Array.from(name).some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)

const inside = (child: string, parent: string) => {
  const path = relative(parent, child)
  return path === '' || (!path.startsWith(`..${sep}`) && path !== '..' && !isAbsolute(path))
}

const invalidName = (name: string) =>
  name === '' ||
  name === '.' ||
  name === '..' ||
  name.length > maxProjectNameLength ||
  name.includes('/') ||
  name.includes('\\') ||
  name.startsWith('.') ||
  hasControlChar(name)

/**
 * The directories sessions work in: each non-hidden directory directly under the workspace root, so every project keeps its
 * own `AGENTS.md`, `.pi/` and files without sharing the root folder.
 */
export class Projects {
  readonly root: string

  constructor(root: string) {
    mkdirSync(root, { recursive: true })
    this.root = realpathSync(resolve(root))
  }

  list(): Array<Project> {
    const children = readdirSync(this.root, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
      .map((entry) => entry.name)
      .sort((a, b) => a.localeCompare(b))
    return children.map((name) => this.#project(name))
  }

  /** Creates a new project directory directly inside the workspace root. */
  create(rawName: string): Project {
    const name = rawName.trim()
    if (invalidName(name)) {
      throw new ProjectError(`Project name ${JSON.stringify(rawName)} must be a folder name without slashes or a leading dot.`)
    }
    const path = join(this.root, name)
    if (existsSync(path)) {
      throw new ProjectExistsError(`Project ${JSON.stringify(name)} already exists in ${this.root}.`)
    }
    mkdirSync(path)
    return this.#project(name)
  }

  /**
   * The project `id` names (a directory directly in the root). When omitted, chooses the first non-platform project, else
   * `platform`, else the root itself only when the workspace has no project directories yet.
   */
  resolve(id?: string): Project {
    if (id === undefined) {
      const available = this.list()
      const preferred = available.find((project) => project.id !== 'platform') ?? available[0]
      return preferred ?? this.#project('.')
    }
    if (id === '.') {
      if (this.list().length === 0) {return this.#project('.')}
      throw new ProjectError(`Choose a project directory in ${this.root}, not the workspace root.`)
    }
    if (invalidName(id)) {
      throw new ProjectError(`Project ${JSON.stringify(id)} must be the name of a directory in ${this.root}.`)
    }
    const path = join(this.root, id)
    let real: string
    try {
      real = realpathSync(path)
    } catch {
      throw new ProjectError(`There is no project ${JSON.stringify(id)} in ${this.root}.`)
    }
    if (real !== path || !statSync(real).isDirectory()) {throw new ProjectError(`${path} is not a directory inside ${this.root}.`)}
    return this.#project(id)
  }

  prepareRemoval(id: string, protectedPaths: Array<string>) {
    if (invalidName(id) || id === 'platform') {throw new ProjectError('Choose a non-platform project directory, not the workspace root.')}
    const { path } = this.resolve(id)
    if (protectedPaths.some((p) => inside(existsSync(p) ? realpathSync(p) : resolve(p), path))) {throw new ProjectError('This project contains platform data.')}
    const identity = lstatSync(path)
    const verify = () => {
      const current = lstatSync(path)
      if (!current.isDirectory() || current.dev !== identity.dev || current.ino !== identity.ino || realpathSync(path) !== path) {throw new ProjectError('The project directory changed during deletion.')}
    }
    return { path, verify, remove: () => { verify(); rmSync(path, { recursive: true }) } }
  }

  /** The id a session's directory shows as: its path relative to the root, or the absolute path of one outside it. */
  idOf(cwd: string): string {
    const path = resolve(cwd)
    if (!inside(path, this.root)) {return path}
    return relative(this.root, path) || '.'
  }

  #project(id: string): Project {
    const path = id === '.' ? this.root : join(this.root, id)
    return { id, name: id === '.' ? basename(this.root) || this.root : id, path }
  }
}
