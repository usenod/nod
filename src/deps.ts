// Everything the connect steps touch outside their own code. src/worker.ts gives the real ones, tests give fakes.

/** A finished command. `code` is -1 when it could not start or ran past its time. */
export type RunResult = { code: number; stdout: string; stderr: string }

/** #219: what `lstat` says of a path (the link itself, never what it points at). `mode` is the permission bits only.
 *  Nothing of the file's contents. `ctimeMs` moves on any change of the file and cannot be set back (fix 2/2 B). */
export type Stat = { kind: 'file' | 'dir' | 'link' | 'other'; dev: number; ino: number; size: number; mtimeMs: number; ctimeMs: number; uid: number; mode: number }

export type Deps = {
  run(file: string, args: string[], options?: { input?: string; env?: Record<string, string> }): Promise<RunResult>
  /** The Orca host (`orca.host` of the worker). Rejections carry `code` (`capability_denied`, ...). */
  host: { call(method: string, params?: unknown): Promise<any> }
  /** The plugin's own storage (`storage:own`). */
  storage: { get(key: string): Promise<unknown>; set(key: string, value: any): Promise<void>; delete(key: string): Promise<void>; keys(): Promise<string[]> }
  now(): number
  sleep(ms: number): Promise<void>
  /** A fresh random marker for one issue create. Not a secret. */
  random(): string
  home: string
  /** A text file, or null when it does not exist. Throws when it exists but cannot be read. */
  readText(path: string): Promise<string | null>
  /** #219 fix 2/2 C: a file only this user may write, opened without following a link and checked on the open file
   *  (a plain file, this user's, nobody else may write it). Null when it does not exist; throws otherwise. */
  readPrivate(path: string): Promise<string | null>
  /** Whether the file exists and is executable (`exec`) or exists at all. */
  access(path: string, exec: boolean): Promise<boolean>
  realpath(path: string): Promise<string>
  /** #219: the path itself (a link is not followed), or null when nothing is there. Never throws: a path that cannot
   *  be read is `other`. */
  lstat(path: string): Promise<Stat | null>
  /** #219: the user id the worker runs as. */
  uid: number
  /** Where a command is found by a login shell, or null. */
  which(name: 'gh' | 'orca' | 'git'): Promise<string | null>
  /** #219 J8: this computer's kernel lock (flock) on `path`, made 0600 when absent and never removed. `code` is what
   *  `/usr/bin/lockf -s -t 0` answered (0 held, 75 held by another, anything else: not taken). While held, the open file
   *  holds it; `release` closes that file, and the kernel releases it however the worker ends. */
  lock(path: string): Promise<{ code: number; release(): Promise<void> }>
  /** Writes a whole text file, 0600, through a temporary file renamed over it. */
  writeText(path: string, text: string): Promise<void>
  /** Removes a file; nothing when it is not there. */
  remove(path: string): Promise<void>
}
