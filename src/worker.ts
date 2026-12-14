// The plugin's worker: runs gh, git, orca and nod for the panel. Orca transpiles this file when it loads.
import type { OrcaWorkerApi } from 'orca/worker'
import { spawn } from 'node:child_process'
import { access, constants, lstat, open as openFile, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { open, press } from './connect'
import type { Deps, RunResult, Stat } from './deps'
import { gateRead, Logins, type Launch } from './login'
import { managerOn, withCard } from './manager-on'

const TIMEOUT = 60_000

/** One command. `signal` aborts when the panel stops waiting (review 1 MED⑦): a running command is ended and, once
 *  aborted, no command starts, so nothing is written after the panel has shown a failure. The command runs in its own
 *  process group and an abort or timeout ends that whole group (review 2 MED⑦), so a child it already started (curl
 *  under bin/nod) cannot send late. */
export function run(file: string, args: string[], options: { input?: string; env?: Record<string, string>; signal?: AbortSignal } = {}): Promise<RunResult> {
  return new Promise(resolve => {
    if (options.signal?.aborted) { resolve({ code: -1, stdout: '', stderr: '' }); return }
    let child: ReturnType<typeof spawn>
    try { child = spawn(file, args, { env: { ...process.env, ...options.env }, stdio: ['pipe', 'pipe', 'pipe'], detached: true }) } catch {
      resolve({ code: -1, stdout: '', stderr: '' }); return
    }
    const out: Uint8Array[] = [], err: Uint8Array[] = []
    let done = false
    const finish = (code: number) => {
      if (done) return
      done = true
      clearTimeout(timer)
      options.signal?.removeEventListener('abort', stop)
      resolve({ code, stdout: Buffer.concat(out).toString('utf8'), stderr: Buffer.concat(err).toString('utf8') })
    }
    // TERM first so bin/nod's trap tidies its temporary files; KILL shortly after for anything that stays.
    const signalGroup = (sig: 'SIGTERM' | 'SIGKILL') => { try { if (child.pid) process.kill(-child.pid, sig) } catch { /* already gone */ } }
    const stop = () => {
      signalGroup('SIGTERM')
      setTimeout(() => signalGroup('SIGKILL'), 1000)
      finish(-1)
    }
    const timer = setTimeout(stop, TIMEOUT)
    options.signal?.addEventListener('abort', stop, { once: true })
    child.stdout.on('data', chunk => out.push(chunk))
    child.stderr.on('data', chunk => err.push(chunk))
    child.on('error', () => finish(-1))
    child.on('close', code => finish(code ?? -1))
    child.stdin.on('error', () => {})
    child.stdin.end(options.input ?? '')
  })
}

/** #221: `nod login`, which outlives any one panel request (a ten-minute QR). Its own process group, so ending it ends
 *  curl under it too; stdout comes line by line. Bound to no request: only its own time limit (design 5.3 6). */
export const launch: Launch = (file, args, env, line, exit) => {
  let child: ReturnType<typeof spawn>
  try { child = spawn(file, args, { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'ignore'], detached: true }) } catch {
    queueMicrotask(exit); return () => {}
  }
  let pending = '', done = false
  const text = new TextDecoder()
  child.stdout!.on('data', (chunk: Uint8Array) => {
    pending += text.decode(chunk, { stream: true })
    let at
    while ((at = pending.indexOf('\n')) >= 0) { line(pending.slice(0, at)); pending = pending.slice(at + 1) }
  })
  const end = () => { if (done) return; done = true; if (pending) line(pending); exit() }
  child.on('error', end)
  child.on('close', end)
  return () => { try { if (child.pid) process.kill(-child.pid, 'SIGTERM') } catch { /* already gone */ } }
}

/** #219 fix 2/2 C: an open file that is a plain file of this user's, that nobody else may write. */
async function own(file: { stat(): Promise<{ uid: number; mode: number; isFile(): boolean }> }): Promise<boolean> {
  try { const s = await file.stat(); return s.isFile() && s.uid === (process.getuid?.() ?? -1) && (s.mode & 0o022) === 0 } catch { return false }
}

/** #219 fix 2/2 C: ③'s record, read only from this user's own plain file. A link in its place is not followed (the open
 *  fails) and the open file itself is checked; a FIFO does not hold the read up (O_NONBLOCK). */
export async function readPrivate(path: string): Promise<string | null> {
  let file: Awaited<ReturnType<typeof openFile>>
  try { file = await openFile(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK) } catch (e: any) {
    if (e?.code === 'ENOENT') return null
    throw e
  }
  try {
    if (!(await own(file))) throw new Error('not this user\'s own plain file')
    return await file.readFile('utf8')
  } finally { await file.close().catch(() => {}) }
}

/** #219 J8: this computer's kernel lock. The worker opens the lock file and hands that open file to macOS
 *  `/usr/bin/lockf -s -t 0 3` as its fd 3: the flock it takes stays on the open file the worker holds after lockf ends,
 *  until `release` closes it or the worker ends however it ends (the kernel closes it). Nothing judges an old lock.
 *  A link in the lock file's place is not followed (fix 1/2 4: O_NOFOLLOW): the open fails and no lock is taken. */
export async function lock(path: string): Promise<{ code: number; release(): Promise<void> }> {
  let file: Awaited<ReturnType<typeof openFile>>
  try { file = await openFile(path, constants.O_WRONLY | constants.O_CREAT | constants.O_APPEND | constants.O_NOFOLLOW, 0o600) } catch { return { code: -1, release: async () => {} } }
  // fix 2/2 C: the file opened is checked itself (not its path again): this user's plain file nobody else may write.
  if (!(await own(file))) { await file.close().catch(() => {}); return { code: -1, release: async () => {} } }
  const code = await new Promise<number>(resolve => {
    let child: ReturnType<typeof spawn>
    try { child = spawn('/usr/bin/lockf', ['-s', '-t', '0', '3'], { stdio: ['ignore', 'ignore', 'ignore', file.fd] }) } catch { resolve(-1); return }
    child.on('error', () => resolve(-1))
    child.on('close', c => resolve(c ?? -1))
  })
  if (code !== 0) { await file.close().catch(() => {}); return { code, release: async () => {} } }
  let open = true
  return { code, release: async () => { if (open) { open = false; await file.close().catch(() => {}) } } }
}

/** #219: the path itself, a link not followed; null when nothing is there. One that cannot be read is `other` (never
 *  taken for a safe file or folder). */
export async function lstatOf(path: string): Promise<Stat | null> {
  try {
    const s = await lstat(path)
    const kind = s.isSymbolicLink() ? 'link' : s.isFile() ? 'file' : s.isDirectory() ? 'dir' : 'other'
    return { kind, dev: s.dev, ino: s.ino, size: s.size, mtimeMs: s.mtimeMs, ctimeMs: s.ctimeMs, uid: s.uid, mode: s.mode & 0o7777 }
  } catch (e: any) {
    if (e?.code === 'ENOENT' || e?.code === 'ENOTDIR') return null
    return { kind: 'other', dev: 0, ino: 0, size: 0, mtimeMs: 0, ctimeMs: 0, uid: -1, mode: 0 }
  }
}

/** A whole file, 0600, written beside it and renamed over it: a reader sees the old text or the new one. The file
 *  beside it is made new (`wx`: never one already there, nor a link's target — fix 2/2 C). */
export async function writeText(path: string, text: string): Promise<void> {
  const tmp = `${path}.tmp-${randomUUID()}`
  try {
    await writeFile(tmp, text, { mode: 0o600, flag: 'wx' })
    await rename(tmp, path)
  } catch (e) { await rm(tmp, { force: true }).catch(() => {}); throw e }
}

/** gh, orca and git as a login shell finds them: Orca's worker may not have the person's PATH. Only a found path is
 *  kept, so a tool installed after a 「도구를 찾지 못했습니다」 is found on the next press. */
const found = new Map<string, string>()
async function which(name: 'gh' | 'orca' | 'git'): Promise<string | null> {
  if (!found.has(name)) {
    const r = await run(process.env.SHELL || '/bin/zsh', ['-lc', `command -v ${name}`])
    const path = r.code === 0 ? r.stdout.trim().split('\n').pop() ?? '' : ''
    if (path.startsWith('/')) found.set(name, path)
  }
  return found.get(name) ?? null
}

export default function activate(orca: OrcaWorkerApi): void {
  const deps: Deps = {
    run,
    host: orca.host as Deps['host'],
    storage: orca.storage,
    now: () => Date.now(),
    sleep: ms => new Promise(resolve => setTimeout(resolve, ms)),
    random: () => randomUUID(),
    home: homedir(),
    readText: async path => {
      try { return await readFile(path, 'utf8') } catch (e: any) { if (e?.code === 'ENOENT') return null; throw e }
    },
    readPrivate,
    access: async (path, exec) => { try { await access(path, exec ? 1 : 0); return true } catch { return false } },
    realpath,
    lstat: lstatOf,
    uid: process.getuid?.() ?? -1,
    which,
    lock,
    writeText,
    remove: path => rm(path, { force: true }),
  }
  // One run at a time: a second press while one runs is refused, so two presses cannot both write.
  let busy: Promise<void> | null = null
  const hold = <T>(work: () => Promise<T>): Promise<T> => {
    const done = work()
    const held: Promise<void> = done.then(() => {}, () => {}).then(() => { if (busy === held) busy = null })
    busy = held
    return done
  }
  const once = async <T>(work: () => Promise<T>): Promise<T> => {
    if (busy) throw Object.assign(new Error('이미 점검하고 있습니다. 끝난 뒤 다시 누르세요.'), { code: 'conflict' })
    return hold(work)
  }
  // #221 design 5.3 7: the status read after a wait answered `null` is no press — every panel that watched the same QR
  // sends one when the login ends — so it waits for the run before it instead of failing (independent review HIGH).
  const after = async <T>(work: () => Promise<T>): Promise<T> => {
    while (busy) await busy
    return hold(work)
  }
  // Each request's commands and waits end when the panel stops waiting for it.
  const scoped = (signal: AbortSignal): Deps => ({
    ...deps,
    run: (file, args, options) => run(file, args, { ...options, signal }),
    sleep: ms => new Promise(resolve => {
      if (signal.aborted) { resolve(); return }
      const timer = setTimeout(done, ms)
      function done() { clearTimeout(timer); signal.removeEventListener('abort', done); resolve() }
      signal.addEventListener('abort', done, { once: true })
    }),
  })
  const logins = new Logins(deps, launch)
  // #219: every screen of 「이 프로젝트 연결」 carries the ③ card, read when it is answered.
  orca.panels.handle('connect.open', (input, context) => once(async () => {
    const d = scoped(context.signal)
    const g = await gateRead(d, logins, true)
    return g.screen ?? withCard(d, await open(d, undefined, input), g.known)
  }))
  // #219 fix 5 2: the renamed repository's check goes with it too (the window and origin compared in `open`).
  orca.panels.handle('connect.status', (input, context) => after(async () => {
    const d = scoped(context.signal)
    const g = await gateRead(d, logins, false)
    return g.screen ?? withCard(d, await open(d, undefined, input), g.known)
  }))
  orca.panels.handle('connect.login', input => logins.start(input?.url))
  orca.panels.handle('connect.loginWait', (input, context) => logins.wait(input.run, context.signal))
  orca.panels.handle('connect.press', (input, context) => once(async () => {
    const d = scoped(context.signal)
    return withCard(d, await press(d, input))
  }))
  orca.panels.handle('connect.managerOn', (input, context) => once(() => managerOn(scoped(context.signal), input)))
}
