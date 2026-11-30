import { ApiError } from '@bangent/internal/http'

/** A request can use both the source and destination of a session move. */
export class ProjectActivity {
  readonly #requests = new Map<Request, Set<string>>()
  readonly #deleting = new Set<string>()

  assertAvailable(cwd: string): void {
    if (this.#deleting.has(cwd)) {throw new ApiError(409, 'project-busy', 'Project deletion is in progress.')}
  }

  use(request: Request, cwd: string): void {
    this.assertAvailable(cwd)
    const paths = this.#requests.get(request) ?? new Set<string>()
    paths.add(cwd)
    this.#requests.set(request, paths)
  }

  done(request: Request): void { this.#requests.delete(request) }

  async deleting<T>(cwd: string, remove: () => Promise<T>): Promise<T> {
    if (this.#deleting.has(cwd) || [...this.#requests.values()].some(paths => paths.has(cwd))) {
      throw new ApiError(409, 'project-busy', 'Another request is using this project. Try again when it finishes.')
    }
    this.#deleting.add(cwd)
    try { return await remove() } finally { this.#deleting.delete(cwd) }
  }
}
