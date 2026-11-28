/**
 * The main folder's lock. A command holds it shared while it has a layer mounted, and an apply holds it alone: changing the
 * lower directory of a mounted overlay is undefined (Linux `Documentation/filesystems/overlayfs.rst`, "Changes to underlying
 * filesystems"). First come, first served, so a waiting apply is not starved by commands that keep starting.
 */
export class MainLock {
  #shared = 0
  #exclusive = false
  readonly #queue: { exclusive: boolean; grant: () => void }[] = []

  shared(): Promise<() => void> {
    return this.#acquire(false)
  }

  exclusive(): Promise<() => void> {
    return this.#acquire(true)
  }

  #acquire(exclusive: boolean): Promise<() => void> {
    return new Promise((resolve) => {
      this.#queue.push({ exclusive, grant: () => resolve(this.#releaser(exclusive)) })
      this.#pump()
    })
  }

  #pump(): void {
    while (this.#queue.length > 0) {
      const next = this.#queue[0]!
      if (this.#exclusive || (next.exclusive && this.#shared > 0)) return
      this.#queue.shift()
      if (next.exclusive) this.#exclusive = true
      else this.#shared++
      next.grant()
    }
  }

  #releaser(exclusive: boolean): () => void {
    let released = false
    return () => {
      if (released) return
      released = true
      if (exclusive) this.#exclusive = false
      else this.#shared--
      this.#pump()
    }
  }
}
