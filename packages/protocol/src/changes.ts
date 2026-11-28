/** A path the chat added, changed or deleted against the main folder; `conflict`: main changed it too since the chat did. */
export type Change = { path: string; kind: 'added' | 'modified' | 'deleted'; dir: boolean; conflict: boolean }

export type ChangeList = { changes: Change[] }

/** `paths` names changes as the list does; none means all. `overwrite` keeps the chat's version where main changed too. */
export type ApplyChangesBody = { paths?: string[]; overwrite?: boolean }

export type DiscardChangesBody = { paths?: string[] }
