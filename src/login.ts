import type { Deps } from './deps'
import { nodFiles } from './nod'
import type { LoginScreen, LoginWait } from './protocol'

// #221 「앱과 연결」 (design 5.3): the panel never reads or writes ~/.config/nod/agent.env; it runs `nod login --json
// --via Orca` and `nod login-status --json` and shows what they print. A ten-minute QR does not fit Orca's two-minute
// requests, so the worker owns the one running login and hands its result to the panels waiting when it ends.

/** What `nod login-status --json` (and the last line of `nod login --json`) prints. */
export type Status =
  | { connected: true; kind: 'device' | 'shared'; account: string | null; name?: string; connected_at?: number; until?: number }
  | { connected: false; reason: 'none' | 'expired' | 'refused' }
  | { connected: null; reason: 'network' | 'file'; message: string }
/** Every last line `nod login --json` can end with (design 5.1). */
export type End = Status | { error: string; url?: string; retry_at?: number; message: string }
type First = { user_code: string; verification_uri_complete: string; expires_in: number; qr: string[] }

/** A child that prints lines; `kill` ends it (and its own children). */
export type Launch = (file: string, args: string[], env: Record<string, string>, line: (text: string) => void, exit: () => void) => () => void

/** `nod login` makes at most two requests before its first line (the check of a stored value, then the issue), each
 *  ended by curl's own 30 seconds; it then prints its own last line (with the address it asked, design 5.1). This limit
 *  is longer than both, so the panel never ends the child before that line (review MED: 6-c, not a blind 6-d). */
const FIRST_LINE = 75_000
const CHILD_LIMIT = 11 * 60_000
const WAIT = 25_000
const ADDRESS = /^(https:\/\/[A-Za-z0-9.-]+(:[0-9]{1,5})?|http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:[0-9]{1,5})?)\/?$/

/** The address rule of `nod login` (design 5.1): the origin (lower case, no trailing slash, no default port — as the
 *  server names itself and `nod login` keeps it); null when refused. A host the URL rules would name otherwise (an
 *  IPv4 address not written dotted, as 127.1) is refused, as `nod login` refuses it (main review LOW, fix 2). */
export function address(value: string): string | null {
  const v = value.trim()
  if (!ADDRESS.test(v)) return null
  try {
    const url = new URL(v)
    return url.hostname === v.slice(v.indexOf('//') + 2).replace(/(:[0-9]*)?\/?$/, '').toLowerCase() ? url.origin : null
  } catch { return null }
}
export const ADDRESS_RULE = 'Nod 주소는 https://로 시작하는 주소만 받아요(경로·계정 정보 없이).'

function parse(line: string | undefined): any {
  try { return line ? JSON.parse(line) : null } catch { return null }
}
function isStatus(v: any): v is Status {
  return v && typeof v === 'object' && ((v.connected === true && (v.kind === 'device' || v.kind === 'shared'))
    || (v.connected === false && ['none', 'expired', 'refused'].includes(v.reason))
    || (v.connected === null && ['network', 'file'].includes(v.reason) && typeof v.message === 'string'))
}
const isFirst = (v: any): v is First => v && typeof v.user_code === 'string' && typeof v.verification_uri_complete === 'string'
  && Array.isArray(v.qr) && v.qr.every((row: unknown) => typeof row === 'string' && /^[01]+$/.test(row as string))

/** The terminal command a CLI sentence names (shown in a code block beside it), or null. */
export function command(message: string): string | null {
  return message.match(/nod login(?: --url '[^']*')?(?: --replace)?(?=[ .]|$)/)?.[0] ?? null
}
/** A timer that does not keep the worker (or a test run) alive by itself. */
function later(fn: () => void, ms: number): ReturnType<typeof setTimeout> {
  const timer = setTimeout(fn, ms)
  ;(timer as { unref?: () => void }).unref?.()
  return timer
}
/** A time the server opens again, to the minute: rounded up, so pressing at the minute shown is never too early. */
const time = (ms: number) => new Date(Math.ceil(ms / 60_000) * 60_000).toLocaleTimeString('ko-KR', { hour: 'numeric', minute: '2-digit' })

/** What a status shows (design 5.3 1~5); null when connected: the panel goes on to 「이 프로젝트 연결」. */
export function statusScreen(s: Status): LoginScreen | null {
  if (s.connected === true) return null
  if (s.connected === false) return s.reason === 'none' ? { kind: 'login', step: 'address' } : { kind: 'login', step: 'again', reason: s.reason }
  return s.reason === 'network' ? { kind: 'login', step: 'check' } : { kind: 'login', step: 'file', message: s.message, command: command(s.message) }
}

/** What a finished login shows (design 5.3 6·7). `afterQr`: the QR was out, so the phone may have approved already. */
export function endScreen(end: End, afterQr: boolean): LoginScreen {
  if ('connected' in end) {
    if (end.connected === true) return { kind: 'login', step: 'connected', account: end.kind === 'shared' ? null : end.account,
      ...(end.connected_at !== undefined && { connected_at: end.connected_at }), ...(end.until !== undefined && { until: end.until }) }
    return statusScreen(end)!
  }
  if (typeof end.url === 'string' && ['access_denied', 'expired_token', 'network', 'slow_down'].includes(end.error)) {
    const title = end.error === 'access_denied' ? '휴대폰에서 거절했어요.'
      : end.error === 'expired_token' ? '10분이 지났어요. 처음부터 다시 연결하세요.'
      : end.error === 'slow_down' ? `연결 시작이 너무 잦아 Nod 서버가 잠시 막았어요. ${typeof end.retry_at === 'number' ? time(end.retry_at * 1000) + '부터' : '1분쯤 뒤에'} 다시 누르세요.`
      : afterQr ? '연결이 끊겼어요. 처음부터 다시 연결하세요.' : 'Nod 서버에서 연결 코드를 받지 못했어요. 처음부터 다시 연결하세요.'
    return { kind: 'login', step: 'ended', title, note: afterQr && end.error === 'network', url: end.url }
  }
  return { kind: 'login', step: 'file', message: end.message, command: command(end.message) }
}

const lost = (message: string): End => ({ connected: null, reason: 'network', message })

type Flow = { run: string; first: First; origin: string; expiresAt: number; waiters: Set<(end: End) => void>; kill: () => void }

/** The one login of this computer the worker runs. Its result goes to the waits pending when it ends, then is dropped. */
export class Logins {
  private flow: Flow | null = null
  /** The login being started: the address asked (null: the stored one) and the answer its first line or end gives. */
  private starting: { asked: string | null; result: Promise<LoginScreen> } | null = null
  private runs = 0
  constructor(private deps: Pick<Deps, 'home' | 'now'>, private launch: Launch) {}

  /** The QR of the login running now, or null (the first branch of opening the panel, design 5.3 1). */
  current(): LoginScreen | null {
    const f = this.flow
    return f ? { kind: 'login', step: 'qr', run: f.run, qr: f.first.qr, user_code: f.first.user_code, origin: f.origin, expires_at: f.expiresAt } : null
  }

  /** `connect.login`: the running login's QR (same address, or none given), a busy notice (another address), or a new
   *  `nod login` (never with --replace) and its QR, or how it ended before a QR. A login being started (no first line
   *  yet) holds the place too (review HIGH): the same address, or none given, gets that start's own answer; another
   *  address gets the busy notice, or, when the start gave none (the stored address), what is decided once it answers. */
  start(url?: string): Promise<LoginScreen> {
    const asked = url === undefined ? null : address(url)
    if (url !== undefined && asked === null) return Promise.resolve({ kind: 'login', step: 'address', error: ADDRESS_RULE })
    const f = this.flow
    if (f) return Promise.resolve(asked === null || asked === f.origin ? this.current()! : { kind: 'login', step: 'busy', origin: f.origin, url: asked })
    const s = this.starting
    if (s) {
      if (asked === null || asked === s.asked) return s.result
      if (s.asked !== null) return Promise.resolve({ kind: 'login', step: 'busy', origin: s.asked, url: asked })
      return s.result.then(() => this.start(url))
    }
    const run = `run-${++this.runs}-${this.deps.now()}`
    const args = ['login', '--json', '--via', 'Orca', ...(asked !== null ? ['--url', asked] : [])]
    let resolve!: (screen: LoginScreen) => void
    const result = new Promise<LoginScreen>(r => { resolve = r })
    this.starting = { asked, result }
    let first: First | null = null, last: string | undefined, settled = false
    const begin = (screen: LoginScreen) => {
      if (settled) return
      settled = true
      clearTimeout(firstTimer)
      if (this.starting?.result === result) this.starting = null
      resolve(screen)
    }
    const ended = (fallback: string): End => {
      const value = parse(last)
      return value && (isStatus(value) || typeof value.message === 'string') ? value : lost(fallback)
    }
    const kill = this.launch(nodFiles(this.deps.home).bin, args, { HOME: this.deps.home }, text => {
      const value = parse(text)
      // A child already answered for (it ended, or the first line limit ended it) owns no QR: a late first line or end
      // of it never replaces the login started after it (main review MED).
      if (settled && !first) return
      if (!first && isFirst(value)) {
        first = value
        const origin = new URL(value.verification_uri_complete).origin
        this.flow = { run, first: value, origin, expiresAt: this.deps.now() + value.expires_in * 1000, waiters: new Set(), kill }
        begin(this.current()!)
      } else last = text
    }, () => {
      clearTimeout(limit)
      if (!first) {
        begin(endScreen(ended('Nod 연결 명령이 결과 없이 끝났어요. 인터넷 연결을 확인하고 다시 확인을 누르세요.'), false))
        return
      }
      const end = ended('연결 결과를 받지 못했어요. 다시 확인을 누르세요.')
      const flow = this.flow
      if (flow?.run === run) {
        this.flow = null
        for (const give of flow.waiters) give(end)
      }
    })
    const firstTimer = later(() => { if (!first) { kill(); begin(endScreen(ended('Nod 서버에서 연결 코드를 받지 못했어요.'), false)) } }, FIRST_LINE)
    const limit = later(kill, CHILD_LIMIT)
    return result
  }

  /** `connect.loginWait`: up to 25 seconds for the login to end. A run that is not the one running (ended, lost, or
   *  from before a reload) gets `result: null`: the panel then reads `nod login-status` itself. */
  wait(run: string, signal?: AbortSignal): Promise<LoginWait> {
    const f = this.flow
    if (!f || f.run !== run) return Promise.resolve({ done: true, screen: null })
    return new Promise(resolve => {
      const give = (end: End) => { cleanup(); resolve({ done: true, screen: endScreen(end, true) }) }
      const quiet = () => { cleanup(); resolve({ done: false }) }
      const timer = later(quiet, WAIT)
      const cleanup = () => { clearTimeout(timer); f.waiters.delete(give); signal?.removeEventListener('abort', quiet) }
      f.waiters.add(give)
      signal?.addEventListener('abort', quiet, { once: true })
    })
  }
}

/** `nod login-status --json` with the computer's file as it is now; null when nod cannot tell (no nod, odd output). */
export async function loginStatus(deps: Deps): Promise<Status | null> {
  const r = await deps.run(nodFiles(deps.home).bin, ['login-status', '--json'], { env: { HOME: deps.home } })
  if (![0, 20, 21].includes(r.code)) return null
  const value = parse(r.stdout.trim().split('\n').at(-1))
  return isStatus(value) ? value : null
}

/** #221 design 5.3 1: a login running on this computer first (its QR; `running` false skips it, for a wait answered
 *  `null`), then this computer's connection to the app. Null goes on to 「이 프로젝트 연결」: connected, or nod cannot
 *  tell (no nod yet — that screen says so). */
export async function gate(deps: Deps, logins: Logins, running: boolean): Promise<LoginScreen | null> {
  return (await gateRead(deps, logins, running)).screen
}

/** `gate`, and whether this computer's connection was read (#219: ③ turns nothing on while ① is not known to be done,
 *  design 2.1 1). `known` is false only when nod could not tell; the screen is the same as `gate`'s. */
export async function gateRead(deps: Deps, logins: Logins, running: boolean): Promise<{ screen: LoginScreen | null; known: boolean }> {
  const qr = running ? logins.current() : null
  if (qr) return { screen: qr, known: true }
  const status = await loginStatus(deps)
  return { screen: status ? statusScreen(status) : null, known: status !== null }
}
