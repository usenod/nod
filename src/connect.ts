import type { Deps } from './deps'
import { ISSUE_KEYS, Q, classify, ghJson, ghPages, intact, repoVars, whole, type Gh, type GhFail } from './github'
import { appProjects, connectedProjects, nodCall, nodFiles, type ServerRow } from './nod'
import type { Check, Memo, Notice, OpenInput, PressInput, Screen, Where } from './protocol'

// 「이 프로젝트 연결」 (#168). Attaches this window's GitHub repository and board to an app project that already
// exists in Nod, then makes one 「Nod 연결 설정」 issue on that board for the manager agent. Every reason to stop is
// decided before the first write (the server registration); a write whose answer is lost is looked for, never
// sent again by a plain press. The design is 168.md 「고친 설계 초안 전문 (수정 9회차)」 4~5절.

export const TITLE = 'Nod 연결 설정'
const MANAGER_LABEL = '관리자 대화'
const NOTHING_YET = '아직 아무것도 등록하거나 만들지 않았습니다.'
const NOTHING_CHANGED = '새로 만들거나 바꾼 것이 없습니다.'
const REGISTERED = 'Nod 서버에는 「연결 중」으로 등록했습니다.'
const LATE = '15분 안에 연결 일감이 보드에 오르지 않으면 폰에 연결 설정 일감이 없다는 알림이 갈 수 있습니다.'
const LABELS = ['Nod 서버와 연결', '관리 에이전트', '이 창의 저장소', '앱의 프로젝트', 'GitHub 계정과 보드'] as const
type Label = typeof LABELS[number]
const TEN_MINUTES = 10 * 60 * 1000
const SCAN_LIMIT = 50
const MEMO_LIMIT = 2000
/** The manager agent's procedure: a native-manager folder or a version the server handed out (#163). */
export const MANAGER_PROMPT = /native-manager[^ ]*\/manager\.md|\.config\/nod\/procedures\/[^/ ]+\/manager\.md/
const BOARD_ERRORS = ['board', 'incomplete_board', 'projects_config']

class Stop { constructor(readonly screen: Screen) {} }
/** GitHub names this repository differently from the origin (it was renamed): the press starts again by that name. */
class Renamed { constructor(readonly name: string) {} }
const lower = (s: string) => s.toLowerCase()
const sameRepo = (a: string, b: string) => lower(a) === lower(b)
/** Loose name match, only to preselect a candidate on screen 1. It never decides anything. */
const loose = (s: string) => lower(s).replace(/[-_.\s]/g, '')

// ---------------------------------------------------------------------------------------------------------------
// What one run knows.

type Ctx = {
  deps: Deps
  where: Where
  path: string
  projectId: string | null
  project: string | null
  checks: Check[]
  /** Something was written in this press (register, create, edit, board add). */
  wrote: boolean
  /** The server row was written (or found) as connecting during this press. */
  registered: boolean
  /** The connection issue this press created or edited, so a later stop says so (review 1 MED⑧). */
  made: { number: number; how: 'created' | 'edited' } | null
  /** The connection issue this press put on the board, so a later stop says so. */
  boarded: number | null
  resume: boolean
  /** The server row's name when that row was registered under the origin's old name and GitHub renamed the repository
   *  since (#209): the row, the manager's log, the issue marker and this entrance's record all say that name. */
  rowRepo?: string
  gh?: string
  me?: string
  board?: { number: number; id: string; title: string }
  nextRunAt?: number | null
  /** Issue numbers this press may still read while looking for a lost create (design: 50 per press). */
  scanBudget: number
}

function screenOf(ctx: Ctx, failing: Label | null, title: string, todo: string, notes: string[] = [], retry: 'open' | 'press' | 'none' = ctx.project ? 'press' : 'open'): Stop {
  const done = new Set(ctx.checks.map(c => c.label))
  const checks = [...ctx.checks, ...LABELS.filter(l => !done.has(l)).map(label => ({ label, state: label === failing ? 'fail' as const : 'skip' as const }))]
  return new Stop({ kind: 'stop', ...ctx.where, project: ctx.project, checks, title, todo, notes, retry })
}
/** What this press wrote so far, for the last line of a stop. */
function endNotes(ctx: Ctx): string[] {
  const n = ctx.made?.number ?? ctx.boarded
  if (n == null) return [ctx.registered ? REGISTERED : ctx.resume ? NOTHING_CHANGED : NOTHING_YET]
  const board = ctx.boarded === n ? '보드에 올렸습니다.' : '보드에는 아직 올리지 않았습니다.'
  const did = ctx.made ? `연결 일감 #${n}을 ${ctx.made.how === 'created' ? '만들었습니다' : '고쳤습니다'}. ${board}` : `연결 일감 #${n}을 ${board}`
  return ctx.registered ? [REGISTERED, did] : [did]
}
/** Stops at a check row before any write (or, once something was written, says what). */
function fail(ctx: Ctx, label: Label, title: string, todo: string, notes: string[] = []): Stop {
  return screenOf(ctx, label, title, todo, [...notes, ...endNotes(ctx)])
}
/** The repository name the server row (and so the manager, the marker and the record) uses. */
const rowRepo = (ctx: Ctx) => ctx.rowRepo ?? ctx.where.repo
const pass = (ctx: Ctx, label: Label, detail?: string) => { ctx.checks.push({ label, state: 'ok', ...(detail && { detail }) }) }

function ghText(fail: GhFail, target: string): Notice {
  switch (fail) {
    case 'scopes': return { title: 'GitHub 로그인에 보드 권한이 없습니다', todo: '터미널에서 gh auth refresh -s project를 한 뒤 다시 누르세요.' }
    case 'forbidden': return { title: `이 GitHub 계정으로는 ${target}에 접근할 수 없습니다`, todo: '권한이 있는 계정으로 로그인하세요.' }
    case 'not_found': return { title: `${target}을(를) 찾지 못했습니다`, todo: '이름과 번호를 확인하세요.' }
    case 'auth': return { title: '이 맥에서 GitHub에 로그인되어 있지 않습니다', todo: '터미널에서 gh auth login을 한 뒤 다시 누르세요.' }
    case 'incomplete': return { title: 'GitHub 목록을 끝까지 읽지 못했습니다', todo: '잠시 뒤 다시 누르세요.' }
    default: return { title: 'GitHub가 답하지 않습니다', todo: '인터넷 연결을 확인하고 잠시 뒤 다시 누르세요.' }
  }
}
function ghStop(ctx: Ctx, label: Label, f: GhFail, target: string): Stop {
  const t = ghText(f, target)
  return fail(ctx, label, t.title, t.todo)
}
const ORCA_INCOMPLETE = { title: 'Orca 목록을 끝까지 읽지 못했습니다', todo: '잠시 뒤 다시 누르세요.' }
/** #219: what row 「관리 에이전트」 says when Orca's whole list has no manager automation: step ③ turns it on. */
export const NO_MANAGER_YET = '아직 없음 — 연결 뒤 ③에서 켭니다'

// ---------------------------------------------------------------------------------------------------------------
// Check order 0: this window's repository, from this Mac only (no network).

const GITHUB_REMOTE = /^(?:https:\/\/(?:[^@/]+@)?github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/

async function locate(deps: Deps, workspaceId: string, label: Label = LABELS[2]): Promise<{ where: Where; path: string; projectId: string | null } | Stop> {
  const blank: Ctx = { deps, where: { workspaceId, workspaceName: '', repo: '' }, path: '', projectId: null, project: null, checks: [], wrote: false, registered: false, made: null, boarded: null, resume: false, scanBudget: 0 }
  let list: any
  try { list = await deps.host.call('workspace.list') } catch { return screenOf(blank, label, ORCA_INCOMPLETE.title, ORCA_INCOMPLETE.todo, [NOTHING_YET], 'open') }
  if (!list || list.truncated) return screenOf(blank, label, ORCA_INCOMPLETE.title, ORCA_INCOMPLETE.todo, [NOTHING_YET], 'open')
  const ws = (list.workspaces as any[]).find(w => w.id === workspaceId)
  if (!ws) return screenOf(blank, label, '열려 있는 작업 폴더가 없습니다', '연결할 프로젝트의 작업 폴더를 연 뒤 다시 누르세요.', [NOTHING_YET], 'open')
  blank.where.workspaceName = ws.name
  if (ws.hostId !== 'local') return screenOf(blank, label, '이 폴더는 이 맥에 있지 않습니다', '이 맥의 폴더에서 다시 누르세요.', [NOTHING_YET], 'open')
  const git = (await deps.which('git')) ?? 'git'
  const origin = await deps.run(git, ['-C', ws.path, 'remote', 'get-url', 'origin'])
  const m = origin.code === 0 ? origin.stdout.trim().match(GITHUB_REMOTE) : null
  if (!m) return screenOf(blank, label, '이 저장소는 GitHub에 올라가 있지 않습니다', 'GitHub에 저장소를 만든 뒤 다시 누르세요.', [NOTHING_YET], 'open')
  return { where: { workspaceId, workspaceName: ws.name, repo: `${m[1]}/${m[2]}` }, path: ws.path, projectId: ws.projectId ?? null }
}

// ---------------------------------------------------------------------------------------------------------------
// Check order 1: the Nod server's connection list first, then (no row) the app's project names.

type Server = { rows: ServerRow[]; row: ServerRow | undefined }

async function server(ctx: Ctx): Promise<Server> {
  const { bin, env } = nodFiles(ctx.deps.home)
  if (!(await ctx.deps.access(bin, true)) || !(await ctx.deps.access(env, false))) {
    throw fail(ctx, LABELS[0], '이 맥에 Nod 연결이 없습니다', 'Nod 설치 안내대로 이 맥을 먼저 연결하세요.')
  }
  const rows = await connectedProjects(ctx.deps)
  if (!rows) throw fail(ctx, LABELS[0], 'Nod 서버가 답하지 않거나 연결 값이 맞지 않습니다', '인터넷 연결을 확인하고 잠시 뒤 새로고침을 누르세요. 계속되면 폰의 Nod에서 이 컴퓨터 연결을 다시 하세요.')
  return { rows, row: rows.find(r => sameRepo(r.repo, ctx.where.repo)) }
}

/** The compatibility table the manager still reads (precheck.sh 8행): (name, repo) rows. Null when it is absent. */
async function compatTable(ctx: Ctx): Promise<{ project: string; repo: string }[]> {
  let text: string | null
  try { text = await ctx.deps.readText(`${ctx.deps.home}/.local/share/orca-fleet/projects/projects.md`) } catch {
    throw fail(ctx, LABELS[0], '관리 에이전트의 프로젝트 표를 읽지 못했습니다', '파일 권한을 확인한 뒤 다시 누르세요.')
  }
  if (text === null) return []
  return text.split('\n').filter(line => /^[ \t]*\|/.test(line)).map(line => line.split('|').map(cell => cell.trim()))
    .filter(cells => /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(cells[2] ?? '') && cells[1])
    .map(cells => ({ project: cells[1], repo: cells[2] }))
}

async function forget(deps: Deps, repo: string) {
  for (const key of await deps.storage.keys()) if (key.startsWith(recordPrefix(repo))) await deps.storage.delete(key)
}

function connectedScreen(ctx: Ctx, row: ServerRow, notice?: Notice): Stop {
  return new Stop({ kind: 'connected', ...ctx.where, project: row.project, ...(notice && { notice }) })
}

type AppList = { names: string[]; rows: ServerRow[]; compat: { project: string; repo: string }[] }
async function appList(ctx: Ctx, rows: ServerRow[]): Promise<AppList> {
  const names = await appProjects(ctx.deps)
  if (!names) throw fail(ctx, LABELS[0], 'Nod 서버에서 앱의 프로젝트 목록을 읽지 못했습니다', '잠시 뒤 다시 누르세요. 계속되면 Nod 서버가 이 버튼을 지원하는 판인지 확인이 필요합니다.')
  return { names, rows, compat: await compatTable(ctx) }
}

/** Screen 1 / 1-3 / 3-4 from the two lists (check order 1-2). Reads nothing else. */
function startScreen(ctx: Ctx, list: AppList, notice?: Notice): Screen {
  const compat = new Set(list.compat.map(c => c.project))
  const candidates = list.names.filter(n => !list.rows.some(r => r.project === n) && !compat.has(n))
  const taken = list.names.flatMap(n => list.rows.filter(r => r.project === n).map(r => ({ project: n, repo: r.repo }))).slice(0, 3)
  const repoName = ctx.where.repo.split('/')[1]
  const same = candidates.filter(n => loose(n) === loose(repoName))
  return { kind: 'start', ...ctx.where, candidates, preselected: same.length === 1 ? same[0] : null, taken, ...(notice && { notice }) }
}

/** The stops a named press can tell from the server's lists alone, before any GitHub read. */
function nameStop(list: AppList, project: string): Notice | null {
  const row = list.rows.find(r => r.project === project)
  if (row) return { title: `「${project}」에는 이미 다른 저장소(${row.repo})가 붙어 있습니다`, todo: '한 프로젝트에는 저장소 하나만 붙습니다. 이 저장소를 붙일 다른 프로젝트를 고르거나, 폰에서 이 저장소용 프로젝트를 가져온 뒤 다시 누르세요.' }
  if (list.compat.some(c => c.project === project)) return { title: `「${project}」은(는) 관리 에이전트가 이미 다른 저장소로 관리하는 이름입니다`, todo: '다른 프로젝트를 고르세요.' }
  if (!list.names.includes(project)) return { title: `「${project}」이(가) 앱의 프로젝트 목록에 없습니다`, todo: '폰의 Nod 「프로젝트」에서 확인한 뒤 다시 고르세요.' }
  return null
}

// ---------------------------------------------------------------------------------------------------------------
// Check order 2, row 「관리 에이전트」.

type LogLine = { at: number; time: string; exit: number; checks: string[]; projectOnly: boolean; full: boolean }
const LOG_LINE = /^(\S+) (\S+) exit=(\d+)(?: project-check=(\S+)(?: (project-only))?)?(?: |$)/

export function parseLog(text: string): LogLine[] {
  return text.split('\n').flatMap(line => {
    const m = line.match(LOG_LINE)
    if (!m) return []
    const at = new Date(`${m[1]}T${m[2]}`).getTime()
    if (!Number.isFinite(at)) return []
    const rest = line.slice(m[0].length)
    return [{ at, time: m[2].slice(0, 5), exit: Number(m[3]), checks: !m[4] || m[4] === 'ok' ? [] : m[4].split(','),
      projectOnly: Boolean(m[5]), full: /(^| )full( |$)/.test(rest) }]
  })
}
/** A full check that ended well, as row 「관리 에이전트」 counts one (exit 20 only for a project's own failure). */
export const healthyLine = (l: LogLine) => l.full && (l.exit === 0 || l.exit === 10 || (l.exit === 20 && l.projectOnly))
const repoErrors = (line: LogLine, repo: string) => line.checks.filter(c => sameRepo(c.slice(0, c.lastIndexOf('=')), repo)).map(c => c.slice(c.lastIndexOf('=') + 1))

/** An Orca automation as the host lists it, with its whole prompt. */
export type Automation = { id: string; name: string; prompt: string; enabled: boolean; nextRunAt: number | null }
export type ManagerList = { ok: true; all: Automation[]; ours: Automation[] } | { ok: false; denied: boolean }
export const AUTOMATION_DENIED = { title: 'Orca가 이 플러그인의 자동화 읽기를 허락하지 않았습니다', todo: 'Orca 설정의 플러그인에서 Nod 연결을 승인하세요.' }

/** `orca automations show --id <id> --json --environment local`: the automation, or null when it could not be read.
 *  Orca answers an id it does not have with a plain runtime_error, so no failure here means absent (#219 2-3). */
export async function showAutomation(deps: Deps, id: string): Promise<any | null> {
  const orca = await deps.which('orca')
  if (!orca) return null
  const r = await deps.run(orca, ['automations', 'show', '--id', id, '--json', '--environment', 'local'])
  try {
    const v = JSON.parse(r.stdout)
    return r.code === 0 && v?.ok === true && v.result?.automation && typeof v.result.automation === 'object' ? v.result.automation : null
  } catch { return null }
}

/** The one judgement of the manager automation for ② and ③ (#219 design 2.1 3, memo #198): Orca's whole list, each
 *  prompt in full (one the host cut is read by `showAutomation`), and those whose prompt names a manager procedure. A
 *  list that is not whole (truncated, or a cut prompt that could not be read) is never taken for none. */
export async function managerList(deps: Deps): Promise<ManagerList> {
  let list: any
  try { list = await deps.host.call('automation.list') } catch (e: any) { return { ok: false, denied: e?.code === 'capability_denied' } }
  if (!list || list.truncated || !Array.isArray(list.automations)) return { ok: false, denied: false }
  const all: Automation[] = []
  for (const a of list.automations as any[]) {
    let prompt = String(a?.prompt ?? '')
    if (a?.promptTruncated) {
      const whole = await showAutomation(deps, String(a.id))
      if (typeof whole?.prompt !== 'string') return { ok: false, denied: false }
      prompt = whole.prompt
    }
    all.push({ id: String(a.id), name: String(a.name ?? ''), prompt, enabled: a.enabled === true, nextRunAt: typeof a.nextRunAt === 'number' ? a.nextRunAt : null })
  }
  return { ok: true, all, ours: all.filter(a => MANAGER_PROMPT.test(a.prompt)) }
}

async function manager(ctx: Ctx): Promise<{ boardFailing: boolean }> {
  const label = LABELS[1]
  const list = await managerList(ctx.deps)
  if (!list.ok) {
    if (list.denied) throw fail(ctx, label, AUTOMATION_DENIED.title, AUTOMATION_DENIED.todo)
    throw fail(ctx, label, ORCA_INCOMPLETE.title, ORCA_INCOMPLETE.todo)
  }
  const ours = list.ours
  // #219 0 (e): none at all in Orca's whole list — a new computer — passes; step ③ turns it on after this connection.
  // Off, failing, unread or not whole stop as before (memo #79).
  if (!ours.length) {
    pass(ctx, label, NO_MANAGER_YET)
    ctx.nextRunAt = null
    return { boardFailing: false }
  }
  const live = ours.filter(a => a.enabled === true && a.nextRunAt != null)
  if (!live.length) {
    throw fail(ctx, label, `Orca 자동화에서 Nod 관리 에이전트가 ${ours.length ? '꺼져 있습니다' : '없습니다'}`, 'Orca의 「자동화」에서 Nod 관리 에이전트를 켠 뒤 새로고침을 누르세요.')
  }
  ctx.nextRunAt = Math.min(...live.map(a => a.nextRunAt!))
  let text: string | null = null
  try { text = await ctx.deps.readText(`${ctx.deps.home}/.config/nod/manager-precheck.log`) } catch { text = null }
  const lines = parseLog(text ?? '')
  const now = ctx.deps.now()
  const recent = lines.filter(l => l.at >= now - TEN_MINUTES && l.at <= now + 60_000)
  if (!recent.length) throw fail(ctx, label, '관리 에이전트가 10분 넘게 돌지 않았습니다', 'Orca가 켜져 있는지, 자동화가 멈춤 상태가 아닌지 확인한 뒤 새로고침을 누르세요.')
  const healthyFull = healthyLine
  // Resuming, setup_missing / setup_duplicate mean the manager read the board and only the issue count is off.
  const fine = (l: LogLine) => healthyFull(l) && repoErrors(l, rowRepo(ctx)).every(e => ctx.resume && (e === 'setup_missing' || e === 'setup_duplicate'))
  const good = recent.filter(fine)
  if (good.length) {
    pass(ctx, label, `켜져 있음, 마지막 정상 점검 ${good[good.length - 1].time}, 다음 예약 ${clock(ctx.nextRunAt)}`)
    return { boardFailing: false }
  }
  const full = recent.filter(healthyFull)
  if (ctx.resume && full.length && full.every(l => repoErrors(l, rowRepo(ctx)).some(e => BOARD_ERRORS.includes(e)))) {
    ctx.checks.push({ label, state: 'warn', detail: '이 저장소의 보드를 읽지 못하고 있음' })
    return { boardFailing: true }
  }
  const last = lines.filter(fine).pop()
  throw fail(ctx, label, '관리 에이전트가 최근에 정상으로 돌지 않았습니다',
    `자동화는 켜져 있지만 최근 10분 동안 점검이 계속 실패했습니다(마지막 정상 점검 ${last ? last.time : '없음'}). Orca의 「자동화」에서 Nod 관리 에이전트의 최근 실행 기록을 열어 실패 이유를 확인하고, 고친 뒤 새로고침을 누르세요.`)
}
const pad = (n: number) => String(n).padStart(2, '0')
const clock = (ms: number | null | undefined) => { if (ms == null) return '-'; const d = new Date(ms); return `${pad(d.getHours())}:${pad(d.getMinutes())}` }

// ---------------------------------------------------------------------------------------------------------------
// Check order 2, row 「이 창의 저장소」: GitHub, Orca's registration and the default branch (precheck.sh 33·36~39).

async function repository(ctx: Ctx): Promise<void> {
  const label = LABELS[2]
  const ghPath = await ctx.deps.which('gh')
  if (!ghPath) throw fail(ctx, label, '이 맥에서 GitHub 명령 도구(gh)를 찾지 못했습니다', 'gh를 설치하고 로그인한 뒤 다시 누르세요.')
  ctx.gh = ghPath
  const view = await ghJson(ctx.deps, ghPath, ['repo', 'view', ctx.where.repo, '--json', 'nameWithOwner,hasIssuesEnabled,viewerPermission'])
  if (!view.ok) throw ghStop(ctx, label, view.fail, `저장소 ${ctx.where.repo}`)
  const name = String(view.value.nameWithOwner)
  // The origin still names the repository by an old name: the press starts again by the real one, so the server
  // list (connected, connecting, or none) is compared by it before anything is written.
  if (name !== ctx.where.repo) throw new Renamed(name)
  if (!['WRITE', 'MAINTAIN', 'ADMIN'].includes(view.value.viewerPermission)) throw fail(ctx, label, '이 GitHub 계정으로는 이 저장소에 이슈를 만들 수 없습니다', '저장소에 쓰기 권한이 있는 계정으로 로그인하세요.')
  if (view.value.hasIssuesEnabled !== true) throw fail(ctx, label, '이 저장소는 이슈 기능이 꺼져 있습니다', '저장소 설정에서 Issues를 켠 뒤 다시 누르세요.')
  // Orca keys a registration by its folder's origin, which still says the old name after a rename (#209 independent
  // r1 HIGH): `origin` is set only when GitHub named this origin's repository otherwise, so on a new connection as on
  // a resume (#211) that name is this repository's too.
  const reg = await registration(ctx.deps, [name, ...(ctx.where.origin ? [ctx.where.origin] : [])])
  if ('title' in reg) throw fail(ctx, label, reg.title, reg.todo)
  const folder = reg.folder
  let projects: any
  try { projects = await ctx.deps.host.call('project.list') } catch { projects = null }
  if (!projects || projects.truncated) throw fail(ctx, label, ORCA_INCOMPLETE.title, ORCA_INCOMPLETE.todo)
  const mine = (projects.projects as any[]).find(p => p.id === ctx.projectId)
  const real = async (p: string) => { try { return await ctx.deps.realpath(p) } catch { return null } }
  const a = await real(folder), b = mine ? await real(String(mine.path)) : null
  if (!a || !b || a !== b) throw fail(ctx, label, `이 작업 폴더는 Orca에 등록된 ${folder}에 속하지 않습니다`, `${folder}나 그 작업 폴더에서 다시 누르세요.`)
  const git = (await ctx.deps.which('git')) ?? 'git'
  const head = await ctx.deps.run(git, ['-C', folder, 'symbolic-ref', '-q', 'refs/remotes/origin/HEAD'])
  const branch = head.code === 0 ? head.stdout.trim().replace(/^refs\/remotes\/origin\//, '') : ''
  if (!branch || branch === head.stdout.trim()) throw fail(ctx, label, `${folder}에 GitHub 기본 가지 정보가 없습니다`, `터미널에서 git -C ${folder} remote set-head origin --auto를 한 뒤 다시 누르세요.`)
  const local = await ctx.deps.run(git, ['-C', folder, 'rev-parse', '--verify', `refs/heads/${branch}^{commit}`])
  if (local.code !== 0) throw fail(ctx, label, `${folder}에 기본 가지 ${branch}가 없습니다`, `터미널에서 git -C ${folder} branch ${branch} origin/${branch}를 한 뒤 다시 누르세요.`)
  pass(ctx, label, `${name} (Orca 등록 폴더 하나, 기본 가지 ${branch})`)
}

/** This Mac's Orca registration of a GitHub repository named by any of `names` (owner/name): its folder, or why
 *  not. One judgement for ② and ③ (#219 design 2.3 7). `--environment local`: ② runs git in that folder here. */
export async function registration(deps: Deps, names: string[]): Promise<{ folder: string } | Notice> {
  const orca = await deps.which('orca')
  if (!orca) return { title: 'Orca 명령 도구를 찾지 못했습니다', todo: 'Orca 설정에서 명령 도구를 설치한 뒤 다시 누르세요.' }
  const listed = await deps.run(orca, ['repo', 'list', '--json', '--environment', 'local'])
  let repos: any[] | null = null
  try { const v = JSON.parse(listed.stdout); if (listed.code === 0 && v?.ok === true && Array.isArray(v.result?.repos)) repos = v.result.repos } catch { /* below */ }
  if (!repos) return ORCA_INCOMPLETE
  const keys = names.map(n => lower(`github.com/${n}`))
  const regs = repos.filter(r => r?.kind === 'git' && keys.includes(lower(String(r.gitRemoteIdentity?.canonicalKey ?? ''))))
  if (!regs.length) return { title: '이 저장소가 Orca에 프로젝트로 등록되어 있지 않습니다', todo: 'Orca에서 이 저장소 폴더를 프로젝트로 추가한 뒤 다시 누르세요.' }
  if (regs.length > 1) return { title: `같은 GitHub 저장소가 Orca에 두 번 이상 등록되어 있습니다(${regs.map(r => r.path).join(', ')})`, todo: '관리 에이전트는 등록이 하나일 때만 이 저장소를 찾습니다. 쓸 폴더 하나만 남기고 나머지는 Orca에서 프로젝트 제거한 뒤 다시 누르세요.' }
  return { folder: String(regs[0].path) }
}

// ---------------------------------------------------------------------------------------------------------------
// Check order 2, row 「GitHub 계정과 보드」, and step 2 (find the board).

async function account(ctx: Ctx): Promise<string> {
  const label = LABELS[4]
  const user = await ctx.deps.run(ctx.gh!, ['api', 'user', '--jq', '.login'])
  if (user.code !== 0 || !user.stdout.trim()) throw ghStop(ctx, label, user.code === 0 ? 'network' : classify(user.stdout, user.stderr), 'GitHub 계정')
  const me = user.stdout.trim()
  const status = await ctx.deps.run(ctx.gh!, ['auth', 'status', '--json', 'hosts'])
  let host: any = null
  try { host = (JSON.parse(status.stdout).hosts?.['github.com'] as any[] ?? []).find(h => h?.active === true) } catch { host = null }
  if (!host || host.login !== me || host.state !== 'success') throw fail(ctx, label, 'GitHub 로그인이 만료되었습니다', '터미널에서 gh auth login을 다시 한 뒤 다시 누르세요.')
  const scopes = String(host.scopes ?? '').split(/,\s*/).map(s => s.trim())
  if (!scopes.includes('project')) throw fail(ctx, label, 'GitHub 로그인에 보드에 올릴 권한이 없습니다', '터미널에서 gh auth refresh -s project를 한 뒤 다시 누르세요.')
  ctx.me = me
  return me
}

type BoardRow = { id: string; number: number; title: string; closed: boolean; viewerCanUpdate: boolean; owner: { __typename: string; login?: string } }

/** Step 2 for a new connection: the board this repository's issues are on, owned by me. Returns a number, or a
 *  board-picking screen. `picked` is what the person chose on that screen. */
async function findBoard(ctx: Ctx, picked: number | null | undefined): Promise<number> {
  const label = LABELS[4]
  const me = ctx.me!
  const issues = await ghPages<any>(ctx.deps, ctx.gh!, repoVars(ctx.where.repo), Q.repoIssueBoards, ['repository', 'issues'])
  if (!issues.ok) throw ghStop(ctx, label, issues.fail, `저장소 ${ctx.where.repo}의 이슈`)
  const counts = new Map<string, { board: BoardRow; issues: number }>()
  for (const issue of issues.value) {
    let items = issue.projectItems
    if (items?.pageInfo?.hasNextPage) {
      const more = await ghPages<any>(ctx.deps, ctx.gh!, [...repoVars(ctx.where.repo), '-F', `n=${issue.number}`], Q.issueBoards, ['repository', 'issue', 'projectItems'])
      if (!more.ok) throw ghStop(ctx, label, more.fail, `이슈 #${issue.number}의 보드`)
      items = { nodes: more.value, totalCount: more.value.length, pageInfo: { hasNextPage: false } }
    } else if (!whole(items)) throw ghStop(ctx, label, 'incomplete', '')
    for (const item of items.nodes) {
      const b = item.project as BoardRow
      if (!b?.id) continue
      const seen = counts.get(b.id)
      counts.set(b.id, { board: b, issues: (seen?.issues ?? 0) + 1 })
    }
  }
  const all = [...counts.values()]
  const mine = all.filter(({ board: b }) => !b.closed && b.owner?.__typename === 'User' && b.owner.login === me && b.viewerCanUpdate)
    .sort((a, b) => b.issues - a.issues || a.board.number - b.board.number)
  const others = [...new Set(all.map(({ board: b }) => b.owner?.login).filter((l): l is string => Boolean(l) && l !== me))]
  if (mine.length === 1 && picked == null) return mine[0].board.number
  if (mine.length >= 1) {
    if (picked != null && mine.some(m => m.board.number === picked)) return picked
    throw boardsScreen(ctx, mine.map(m => ({ number: m.board.number, title: m.board.title, issues: m.issues })), [])
  }
  const boards = await ghPages<any>(ctx.deps, ctx.gh!, ['-f', 'login=' + me], Q.myBoards, ['user', 'projectsV2'])
  if (!boards.ok) throw ghStop(ctx, label, boards.fail, `${me} 계정의 보드`)
  const open = (boards.value as BoardRow[]).filter(b => !b.closed && b.viewerCanUpdate)
  if (!open.length) {
    if (others.length) {
      throw fail(ctx, label, `이 저장소의 보드는 다른 계정(${others.join(', ')})의 것입니다`,
        `이 버튼은 로그인한 GitHub 계정(${me})이 주인인 보드만 쓰고, 다른 주인의 보드에는 올리지 않습니다. ${me} 계정에 보드(Project)를 만든 뒤 다시 누르세요.`)
    }
    throw fail(ctx, label, `내 GitHub 계정(${me})에 일감을 올릴 수 있는 보드가 없습니다`, 'GitHub에서 보드(Project)를 만든 뒤 다시 누르세요.')
  }
  if (picked != null && open.some(b => b.number === picked)) return picked
  const notes = ['이 저장소 이슈가 든 내 계정 보드를 찾지 못했습니다. 연결 일감을 올릴 보드를 고르세요.']
  if (others.length) notes.push(`이 저장소 이슈는 ${others.join(', ')}의 보드에만 있습니다. 이 버튼은 로그인한 계정(${me})의 보드만 쓰고, 그 보드에는 올리지 않습니다.`)
  throw boardsScreen(ctx, open.map(b => ({ number: b.number, title: b.title, issues: 0 })), notes)
}
function boardsScreen(ctx: Ctx, boards: { number: number; title: string; issues: number }[], notes: string[]): Stop {
  return new Stop({ kind: 'boards', ...ctx.where, project: ctx.project!, boards, notes })
}

/** Reads the chosen (or stored) board again and keeps it only when open, mine and writable. */
async function readBoard(ctx: Ctx, number: number): Promise<void> {
  const label = LABELS[4]
  const me = ctx.me!
  const r = await ghJson(ctx.deps, ctx.gh!, ['api', 'graphql', '-f', 'login=' + me, '-F', `n=${number}`, '-f', 'query=' + Q.board])
  const board = r.ok ? r.value?.data?.user?.projectV2 : null
  if (!r.ok && r.fail !== 'not_found') throw ghStop(ctx, label, r.fail, `보드 #${number}`)
  if (!board) {
    if (ctx.resume) {
      throw screenOf(ctx, label, `Nod에 등록된 보드 #${number}가 GitHub에 없습니다`,
        '지워진 보드는 GitHub에서 되살릴 수 없고, 지금 Nod에는 등록한 보드를 바꾸거나 연결을 지우는 기능이 없어 이 버튼으로는 이 연결을 이어 갈 수 없습니다. 보드를 바꾸는 기능이 생기면 다시 누르세요.',
        [NOTHING_CHANGED, '그동안 폰에 이 프로젝트를 조회하지 못한다는 알림이 갈 수 있습니다. 등록할 때와 다른 GitHub 계정으로 로그인되어 있어도 이렇게 보입니다. 그렇다면 등록할 때의 계정으로 로그인한 뒤 다시 누르세요.'])
    }
    throw ghStop(ctx, label, 'not_found', `보드 #${number}`)
  }
  if (board.closed) throw fail(ctx, label, `${ctx.resume ? 'Nod에 등록된 ' : ''}보드 #${number}(${me})가 닫혀 있습니다`, 'GitHub에서 그 보드의 Settings 맨 아래 Re-open project로 다시 연 뒤 다시 누르세요.')
  if (board.owner?.__typename !== 'User' || board.owner.login !== me) throw fail(ctx, label, `보드 #${number}는 로그인한 계정(${me})의 것이 아닙니다`, '이 버튼은 로그인한 GitHub 계정이 주인인 보드만 씁니다.')
  if (!board.viewerCanUpdate) throw fail(ctx, label, `${ctx.resume ? 'Nod에 등록된 ' : ''}보드 #${number}에 일감을 올릴 권한이 없습니다`, '그 보드 주인 계정으로 로그인한 뒤 다시 누르세요.')
  ctx.board = { number, id: board.id, title: board.title }
  pass(ctx, label, `${me}, 보드 #${number} ${board.title} (올릴 권한 있음)`)
}

// ---------------------------------------------------------------------------------------------------------------
// The connection issue: marker, body, records.

export type Marker = { project: string; repo: string; board: string; attempt: string }
export function markerLine(m: Marker): string {
  return `<!-- nod-connect: ${JSON.stringify(m).replace(/-/g, '\\u002d')} -->`
}
export function readMarker(body: string): Marker | null {
  const m = String(body ?? '').split(/\r?\n/, 1)[0].match(/^<!-- nod-connect: (\{.*\}) -->$/)
  if (!m) return null
  try { const v = JSON.parse(m[1]); return typeof v?.project === 'string' && typeof v.repo === 'string' && typeof v.board === 'string' ? v : null } catch { return null }
}
const MEMO_HEAD = '## 고객이 남긴 말'
const CHECK_HEAD = '## 점검 결과'
/** The check heading line exactly as bodyOf writes it: 「## 점검 결과 (…)」, nothing before or after. */
const CHECK_LINE = /^## 점검 결과 \([^()]*\)$/
/** Quote and list-item markers in front of a line; what follows them can still be drawn as a heading. */
const CONTAINERS = /^(?:[ \t]*(?:>[ \t]?|(?:[-+*]|\d{1,9}[.)])(?=[ \t])))*/
/** What GitHub could draw as a heading, whatever the indent: ATX 「#」, a Setext underline (「=」·「-」 only, one or more)
 *  or an HTML <h1>~<h6>. Wider than CommonMark on purpose: a line that might be a heading counts as one. */
const HEADING_SHAPE = /^[ \t]*(?:#{1,6}(?:[ \t]|$)|=+[ \t]*$|-+[ \t]*$|<h[1-6](?:[\s/>]|$))/i
const heading = (line: string) => HEADING_SHAPE.test(line.replace(CONTAINERS, ''))
/** The memo section (review 2·3 HIGH④): the lines between exactly one line 「## 고객이 남긴 말」 and exactly one check
 *  heading line after it, with no line between that could be a heading. Null when the body does not have that shape
 *  (a person edited it): then nothing is read from or written to it, so what they wrote stays. */
function memoSection(body: string): { lines: string[]; from: number; to: number } | null {
  const lines = String(body ?? '').replace(/\r\n/g, '\n').split('\n')
  const starts = lines.flatMap((l, i) => l === MEMO_HEAD ? [i] : [])
  const ends = lines.flatMap((l, i) => CHECK_LINE.test(l) ? [i] : [])
  if (starts.length !== 1 || ends.length !== 1 || ends[0] < starts[0]) return null
  const from = starts[0] + 1, to = ends[0]
  if (lines.slice(from, to).some(heading)) return null
  return { lines, from, to }
}
export function memoOf(body: string): string {
  const s = memoSection(body)
  const memo = s ? s.lines.slice(s.from, s.to).join('\n').trim() : ''
  return memo === '(없음)' ? '' : memo
}
/** The body with only the memo section's lines replaced, or null when the section cannot be told for sure. */
function withMemo(body: string, memo: string): string | null {
  const s = memoSection(body)
  if (!s) return null
  return [...s.lines.slice(0, s.from), memo.trim() || '(없음)', '', ...s.lines.slice(s.to)].join('\n')
}
function bodyOf(ctx: Ctx, attempt: string, memo: string): string {
  const d = new Date(ctx.deps.now())
  const when = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
  return [
    markerLine({ project: ctx.project!, repo: rowRepo(ctx), board: `${ctx.me}/${ctx.board!.number}`, attempt }),
    'Nod 연결 입구(Orca 플러그인)가 만든 연결 설정 일감입니다. 관리 에이전트가 예약 점검 때 이 일감을 찾아 설정을 이어 갑니다.',
    '',
    `- 프로젝트 이름: ${ctx.project} (앱의 프로젝트)`,
    `- 저장소: ${ctx.where.repo}`,
    `- 보드: ${ctx.me}의 #${ctx.board!.number} ${ctx.board!.title} (보드 ID ${ctx.board!.id})`,
    '- Nod 서버: 「연결 중」으로 등록함',
    '',
    MEMO_HEAD,
    memo.trim().slice(0, MEMO_LIMIT) || '(없음)',
    '',
    `${CHECK_HEAD} (${when})`,
    ...ctx.checks.map(c => `- ${c.label}: ${c.detail ?? (c.state === 'ok' ? '확인됨' : '')}`),
    '',
  ].join('\n')
}

/** One record per repository, name and board: what the plugin sent to GitHub and what it confirmed. No secrets.
 *  `seen`: every connection issue number seen for it (rule 2 of review 4·5), whatever path showed it. `wrote`: the
 *  body this entrance last sent, byte for byte, and to which number (null while a create is not found yet). */
export type IssueRecord = { phase: 'sent' | 'confirmed'; attempt: string; base: number; scan_from: number; issue: { number: number; id: string | null } | null; sent_at: number
  seen?: number[]; wrote?: { number: number | null; body: string } }
const recordPrefix = (repo: string) => `issue:${lower(repo)}|`
const recordKey = (ctx: Ctx) => `${recordPrefix(rowRepo(ctx))}${ctx.project}|${ctx.board!.number}`
async function record(ctx: Ctx): Promise<IssueRecord | null> {
  const v = await ctx.deps.storage.get(recordKey(ctx))
  return v && typeof v === 'object' ? v as IssueRecord : null
}
/** Rule (2): the connection issue numbers remembered for this repository, name and board. */
const remembered = (rec: IssueRecord | null): number[] => [...new Set([...(rec?.issue ? [rec.issue.number] : []), ...(rec?.seen ?? [])])]
/** Rule (2), the one way a number gets into memory: a number the panel showed and sends back, one the open list or a
 *  marker showed, one a lost create was found by. Stored before anything is made, so `createGate` refuses over it. */
async function remember(ctx: Ctx, numbers: number[]): Promise<void> {
  const rec = await record(ctx)
  const have = remembered(rec)
  const add = [...new Set(numbers)].filter(n => Number.isInteger(n) && n > 0 && !have.includes(n))
  if (!add.length) return
  await ctx.deps.storage.set(recordKey(ctx), rec ? { ...rec, seen: [...(rec.seen ?? []), ...add] }
    : { phase: 'confirmed', attempt: '', base: add[0] - 1, scan_from: add[0], issue: null, sent_at: ctx.deps.now(), seen: add } satisfies IssueRecord)
}
/** Whether an issue an answer carried has every value its number is remembered by: its number, state, current author
 *  and body (where the marker is) are all there, none missing or null. The one condition for every place that
 *  remembers, whether the request failed (then `intact` has already found no error at it, its `id` included) or not.
 *  Its `id` need not be there (review 10 HIGH: not remembering such a number let the next list that left it out make a
 *  second issue): a remembered number is read again by number before anything is written or made, and only what that
 *  read carried is written to. */
const known = (i: any): boolean => Boolean(i && typeof i === 'object' && Number.isInteger(i.number) && i.number > 0
  && typeof i.state === 'string' && typeof i.author?.login === 'string' && typeof i.body === 'string')
/** Rule (2) at every GitHub answer that carries issues with their bodies (a list page, a number read, the last body
 *  read, a REST read): each open one that is `known`, with this entrance's marker by the logged-in account, is
 *  remembered before the next request (review 7). Nothing else is: another person's issue never gets into memory. */
async function rememberShown(ctx: Ctx, issues: any[]): Promise<void> {
  await remember(ctx, issues.filter(i => known(i) && /^open$/i.test(i.state) && ours(ctx, i.body, i.author.login)).map(i => i.number))
}
/** The same for a failed read of one issue (review 8): the issue at `at` of what it still printed, when it is there
 *  whole (`intact`), is remembered before the failure is returned. */
async function rememberAnswered(ctx: Ctx, r: Gh<unknown>, at: string[]): Promise<void> {
  const issue = !r.ok && r.answered ? intact(r.answered, at, ISSUE_KEYS) : null
  if (issue) await rememberShown(ctx, [issue])
}
/** A remembered number whose issue is closed: it goes from memory (the only way it goes). */
async function release(ctx: Ctx, n: number): Promise<void> {
  const rec = await record(ctx)
  if (!rec) return
  const next: IssueRecord = { ...rec, issue: rec.issue?.number === n ? null : rec.issue, seen: (rec.seen ?? []).filter(x => x !== n) }
  if (next.phase === 'confirmed' && !remembered(next).length) await ctx.deps.storage.delete(recordKey(ctx))
  else await ctx.deps.storage.set(recordKey(ctx), next)
}

// ---------------------------------------------------------------------------------------------------------------
// Step 2-2: read every open 「Nod 연결 설정」 before writing, and decide whether to stop.

type Setup = { id: string; number: number; title: string; url: string; body: string; state: string; author: string; labels: string[]; boards: string[]; mine: boolean; onBoard: boolean }

/** One issue from an answer that carried it, with every label and board item. Review 6: one issue read can be several
 *  GitHub requests; when more pages of labels or board items had to be read, the body (title, marker, author, state)
 *  is read once more after them, so the body this returns always comes from the last request of the read. */
async function completeIssue(ctx: Ctx, raw: any): Promise<Setup | 'closed' | GhFail> {
  let labels = raw.labels, items = raw.projectItems, head = raw
  const vars = [...repoVars(ctx.where.repo), '-F', `n=${raw.number}`]
  if (labels?.pageInfo?.hasNextPage) {
    const more = await ghPages<any>(ctx.deps, ctx.gh!, vars, Q.issueLabels, ['repository', 'issue', 'labels'])
    if (!more.ok) return more.fail
    labels = { nodes: more.value }
  } else if (!whole(labels)) return 'incomplete'
  if (items?.pageInfo?.hasNextPage) {
    const more = await ghPages<any>(ctx.deps, ctx.gh!, vars, Q.issueItems, ['repository', 'issue', 'projectItems'])
    if (!more.ok) return more.fail
    items = { nodes: more.value }
  } else if (!whole(items)) return 'incomplete'
  if (labels !== raw.labels || items !== raw.projectItems) {
    const r = await ghJson(ctx.deps, ctx.gh!, ['api', 'graphql', ...vars, '-f', 'query=' + Q.issueBody])
    if (!r.ok) { await rememberAnswered(ctx, r, ['repository', 'issue']); return r.fail }
    head = r.value?.data?.repository?.issue
    if (!head || head.id !== raw.id) return 'not_found'
    await rememberShown(ctx, [head])
    if (head.state !== 'OPEN') return 'closed'
  }
  const boards = items.nodes.map((n: any) => n.project?.id).filter(Boolean)
  const author = head.author?.login ?? ''
  return { id: head.id, number: head.number, title: head.title ?? '', url: head.url, body: head.body ?? '', state: head.state ?? 'OPEN', author,
    labels: labels.nodes.map((n: any) => n.name), boards, mine: ours(ctx, head.body, author), onBoard: boards.includes(ctx.board!.id) }
}
/** This entrance's marker for this name, repository and board, by the logged-in account: whatever the title says. */
function ours(ctx: Ctx, body: string, author: string): boolean {
  const m = readMarker(body)
  return Boolean(m && m.project === ctx.project && sameRepo(m.repo, rowRepo(ctx)) && m.board === `${ctx.me}/${ctx.board!.number}` && author === ctx.me)
}

/** Whether an open issue is this entrance's 「Nod 연결 설정」. The one judgement for an issue the open list shows, for a
 *  confirmed number read directly (review 2 HIGH③) and for the last reads before the success screen (review 3). */
const usable = (s: Setup) => s.title === TITLE && s.mine

/** The open setup issues (list + every remembered number read directly), or why they could not be read. Rule (2) of
 *  review 4·5: an open issue is this entrance's connection issue when its number is remembered or the list shows its
 *  marker, before any judgement by title; every such number the list shows is remembered here, before anything is
 *  made. `changed` is such an issue that fails `usable` (title or marker edited); `unread` a remembered number that
 *  could not be read now. */
async function setups(ctx: Ctx): Promise<{ list: Setup[]; unread: number | null; changed: Setup | null } | GhFail> {
  // Review 6·7: each page is remembered from as soon as it answered, before the next page or any other request (a
  // later page, or a later page of one issue's labels or board items, may fail, and the next list may leave it out).
  const open = await ghPages<any>(ctx.deps, ctx.gh!, repoVars(ctx.where.repo), Q.openIssues, ['repository', 'issues'], page => rememberShown(ctx, page))
  if (!open.ok) return open.fail
  const shown = open.value.filter(i => i.title === TITLE || ours(ctx, i.body, i.author?.login ?? ''))
  const list: Setup[] = [], away: Setup[] = []
  for (const raw of shown) {
    const s = await completeIssue(ctx, raw)
    if (s === 'closed') continue
    if (typeof s === 'string') return s
    // Review 7 new MED: an issue whose title is no longer 「Nod 연결 설정」 is a changed connection issue only when it is
    // this entrance's (its marker) or a number already remembered; anyone else's issue simply drops out.
    if (s.title === TITLE) list.push(s)
    else if (s.mine || remembered(await record(ctx)).includes(s.number)) away.push(s)
  }
  let unread: number | null = null, changed: Setup | null = away[0] ?? null
  for (const n of remembered(await record(ctx))) {
    const read = [...list, ...away].find(s => s.number === n) ?? await readIssue(ctx, n)
    if (read === 'closed') await release(ctx, n)
    else if (typeof read === 'string') unread ??= n
    else if (!usable(read)) changed ??= read
    else if (!list.some(s => s.id === read.id)) list.push(read)
  }
  return { list, unread, changed }
}

async function readIssue(ctx: Ctx, n: number): Promise<Setup | 'closed' | GhFail> {
  const r = await ghJson(ctx.deps, ctx.gh!, ['api', 'graphql', ...repoVars(ctx.where.repo), '-F', `n=${n}`, '-f', 'query=' + Q.issue])
  if (!r.ok) { await rememberAnswered(ctx, r, ['repository', 'issue']); return r.fail }
  const raw = r.value?.data?.repository?.issue
  if (!raw) return 'not_found'
  if (raw.state !== 'OPEN') return 'closed'
  await rememberShown(ctx, [raw])
  // Review 10: the number is remembered without its `id`, but nothing is written or made from a read that lacks it.
  if (typeof raw.id !== 'string' || !raw.id) return 'incomplete'
  return completeIssue(ctx, raw)
}

/** The manager agent's state of an issue, by the rule of precheck.sh 407~412 (management account = me). */
export function managed(comments: { databaseId: number; author: { login: string } | null; body: string }[], me: string): 'none' | 'taken' | 'paused' {
  const all = comments.filter(c => c.author?.login === me).sort((a, b) => a.databaseId - b.databaseId)
  const release = (body: string, id: number) => new RegExp(`^<!-- native-manager:note -->\\r?\\nteam_release=${id}(?:\\r?\\n|$)`).test(body)
  const effective = all.filter(c => !c.body.startsWith('<!-- native-manager:claimed -->') || !all.some(o => o.databaseId > c.databaseId && release(o.body, c.databaseId)))
  const paused = /^<!-- native-manager:note -->\r?\n멈춤:/
  const marks = effective.filter(c => /^<!-- native-manager:(claimed|question|result|blocked|resume question=[0-9]+) -->/.test(c.body) || paused.test(c.body))
  const last = marks[marks.length - 1]
  return !last ? 'none' : paused.test(last.body) ? 'paused' : 'taken'
}

type Plan = { target: Setup | null; others: Setup[]; extra: Setup[] }

/** Step 2-2 (and the same again at the start of step 4). Throws a screen when something must stop. */
async function prewrite(ctx: Ctx, memo: Memo): Promise<Plan> {
  const label = LABELS[4]
  const read = await setups(ctx)
  if (typeof read === 'string') throw ghStop(ctx, label, read, `저장소 ${ctx.where.repo}의 열린 이슈`)
  // Any remembered number that cannot be read stops every press, a new connection's before its server row (independent
  // MED): it may be the connection issue, and the screens below (memo field, a new issue) would go past it.
  if (read.unread !== null) throw unreadStop(ctx, read.unread)
  if (read.changed) {
    await keep(ctx, read.changed, await record(ctx))
    throw changedStop(ctx, read.changed)
  }
  const onBoard = read.list.filter(s => s.onBoard)
  const others = read.list.filter(s => !s.mine)
  const numbers = (list: Setup[]) => list.map(s => `#${s.number}`).join(', ')
  const end = endNotes(ctx)
  const onBoardOthers = onBoard.filter(s => !s.mine)
  if (!ctx.resume && !ctx.registered && onBoardOthers.length) {
    throw screenOf(ctx, null, `이 보드에 이 입구가 만들지 않은 열린 「${TITLE}」 일감이 ${onBoardOthers.length}개 있습니다(${numbers(onBoardOthers)})`,
      '이 저장소는 아직 Nod에 등록되지 않아 관리 에이전트가 이 일감(들)을 보지 않습니다. 기다려도 이어지지 않습니다. 새로 만들면 보드에 둘 이상이 되어 관리 에이전트가 멈추므로, 입구는 그 일감을 쓰거나 바꾸지 않습니다. 그 일감(둘 이상이면 모두)을 닫거나 제목을 바꾸거나 보드에서 뺀 뒤 다시 누르세요. 그러면 이 버튼이 연결 일감을 새로 만듭니다.', [NOTHING_YET])
  }
  if (onBoard.length >= 2) {
    throw screenOf(ctx, null, `이 보드에 열린 「${TITLE}」 일감이 ${onBoard.length}개 있습니다(${numbers(onBoard)})`,
      `관리 에이전트는 보드에 이 일감이 하나일 때만 이어 가고, ${ctx.resume || ctx.registered ? '지금은 이 프로젝트를 보류하고 있습니다' : '이대로 등록하면 보류됩니다'}. 이 연결에 쓸 하나만 남기고 나머지는 닫거나 제목을 바꾸거나 보드에서 뺀 뒤 다시 누르세요.`, end)
  }
  if ((ctx.resume || ctx.registered) && onBoard.length === 1 && !onBoard[0].mine) {
    throw screenOf(ctx, null, `이 보드에 이 입구가 만들지 않은 열린 「${TITLE}」 일감이 있습니다(#${onBoard[0].number})`,
      '이 저장소는 Nod 서버에 「연결 중」으로 등록되어 있어, 관리 에이전트는 예약 점검 때 보드에 하나뿐인 이 일감을 연결 설정 일감으로 봅니다. 이 연결을 위한 것이면 더 누르지 않아도 됩니다. 아니면 닫거나 제목을 바꾸거나 보드에서 뺀 뒤 다시 누르세요.', end)
  }
  const mine = read.list.filter(s => s.mine).sort((a, b) => Number(b.onBoard) - Number(a.onBoard) || a.number - b.number)
  const target = mine[0] ?? null
  if (target) {
    if (target.labels.includes(MANAGER_LABEL)) {
      throw screenOf(ctx, null, `연결 일감(#${target.number})에 「${MANAGER_LABEL}」 라벨이 있어 관리 에이전트가 이 일감을 시작하지 않습니다`, '라벨을 뗀 뒤 다시 누르세요.', end)
    }
    const comments = await ghPages<any>(ctx.deps, ctx.gh!, [...repoVars(ctx.where.repo), '-F', `n=${target.number}`], Q.comments, ['repository', 'issue', 'comments'])
    if (!comments.ok) throw ghStop(ctx, label, comments.fail, `연결 일감 #${target.number}의 댓글`)
    const state = managed(comments.value, ctx.me!)
    if (state === 'taken') throw doneScreen(ctx, target, true, [])
    if (state === 'paused') {
      throw screenOf(ctx, null, `관리 에이전트가 이 연결 일감(#${target.number})을 멈춰 두었습니다`, '멈춘 이유는 그 일감의 마지막 댓글에 있습니다. 폰의 Nod에서 이 일감을 다시 고르면 관리 에이전트가 이어 갑니다.', end)
    }
  }
  // MED-c: the memo was loaded from another issue than the one this press would write to.
  if (memo.changed && memo.issue !== (target?.id ?? null)) {
    const notice = target
      ? { title: `이어 갈 연결 일감이 #${target.number}로 바뀌었습니다`, todo: '이 일감에 적힌 남길 말을 불러왔습니다. 확인하고 다시 누르세요.' }
      : { title: `이어 갈 연결 일감 #${memo.number ?? ''}이 닫혔거나 더 보이지 않습니다`, todo: '적어 두신 남길 말은 칸에 그대로 두었습니다. 확인하고 다시 누르면 그 말을 넣어 연결 일감을 새로 만듭니다.' }
    throw new Stop({ kind: 'resume', ...ctx.where, project: ctx.project!, board: ctx.board!.number, status: issueStatus(target),
      issue: target && { id: target.id, number: target.number, url: target.url, onBoard: target.onBoard },
      memo: target ? memoOf(target.body) : memo.text, body: target ? target.body : null, locked: false, notice })
  }
  return { target, others, extra: mine.slice(1).filter(s => !s.onBoard) }
}

/** The stop for a confirmed issue that fails `usable`, from the check before writing and from the last read alike. */
function changedStop(ctx: Ctx, c: Setup): Stop {
  return screenOf(ctx, null, `연결 일감 #${c.number}의 제목이나 본문 첫 줄이 바뀌어 이 일감을 연결 설정 일감으로 쓸 수 없습니다`,
    `이 일감으로 이어 가려면 GitHub에서 제목(「${TITLE}」)과 본문 첫 줄을 처음대로 되돌린 뒤 다시 누르세요. 이 일감을 쓰지 않으려면 닫은 뒤 다시 누르세요. 그러면 연결 일감을 새로 만듭니다.`, endNotes(ctx))
}

/** A remembered connection issue number that could not be read now: wait for it, never make another one. */
function unreadStop(ctx: Ctx, n: number): Stop {
  return unknown(ctx, `연결 일감 #${n}을 아직 GitHub에서 읽지 못했습니다`, `잠시 뒤 「다시 확인」을 누르세요. 먼저 #${n}을 읽고 이어 가며, 새로 만들지 않습니다. 그 일감을 쓰지 않으려면 GitHub에서 닫은 뒤 다시 누르세요.`, false)
}

const issueStatus = (s: Setup | null) => s ? `연결 일감 #${s.number}이 있습니다(${s.onBoard ? '보드에 올라감' : '아직 보드에 올라가지 않음'})` : '연결 일감은 아직 없습니다'

function unknown(ctx: Ctx, title: string, todo: string, allowCreate: boolean, notes: string[] = [LATE]): Stop {
  // The 15-minute alert is about a 「connecting」 server row: not on a stop before this repository is registered (fix 12 LOW).
  const shown = ctx.registered || ctx.resume ? notes : notes.filter(n => n !== LATE)
  return new Stop({ kind: 'unknown', ...ctx.where, project: ctx.project!, title, todo, notes: ctx.registered ? [REGISTERED, ...shown] : shown, allowCreate })
}

function doneScreen(ctx: Ctx, issue: Setup, taken: boolean, notes: string[]): Stop {
  return new Stop({ kind: 'done', ...ctx.where, project: ctx.project!, first: ctx.wrote, taken,
    board: { owner: ctx.me!, number: ctx.board!.number, title: ctx.board!.title }, issue: { number: issue.number, url: issue.url },
    nextRunAt: ctx.nextRunAt ?? null, notes })
}

// ---------------------------------------------------------------------------------------------------------------
// Step 3: register the app project with this repository and board as connecting.

async function register(ctx: Ctx): Promise<void> {
  const r = await nodCall(ctx.deps, 'connect-project', '--project', ctx.project!, '--repo', ctx.where.repo, '--board', String(ctx.board!.number))
  if (r.code === 0) { ctx.registered = true; ctx.wrote = true; return }
  // 21: the name got another repository meanwhile. 20: refused or lost; never assume it failed.
  const rows = await connectedProjects(ctx.deps)
  const row = rows?.find(x => x.project === ctx.project)
  if (r.code !== 21 && row && sameRepo(row.repo, ctx.where.repo) && row.board === ctx.board!.number && row.state === 'connecting') {
    ctx.registered = true; ctx.wrote = true; return
  }
  const names = rows ? await appProjects(ctx.deps) : null
  if (!rows || !names) throw unknown(ctx, 'Nod 서버에 등록했는지 확인하지 못했습니다', '잠시 뒤 「다시 확인」을 누르세요. 먼저 서버를 다시 읽고 이어 갑니다.', false, [])
  const list: AppList = { names, rows, compat: await compatTable(ctx) }
  const why = nameStop(list, ctx.project!)
  if (why) throw new Stop(startScreen(ctx, list, why))
  throw screenOf(ctx, null, 'Nod 서버에 등록하지 못했습니다', '아무것도 만들지 않았습니다. 잠시 뒤 다시 누르세요.', [NOTHING_YET])
}

// ---------------------------------------------------------------------------------------------------------------
// Step 4: the issue. Looks for a lost create first; never sends a second one on a plain press.

type Found = { number: number } | { closed: true } | { empty: number } | { more: true }

/** A lost create found as #n (rule 2, path ㉢): the record names it at once, before anything else is read, and the
 *  body sent goes with that number. */
async function found(ctx: Ctx, sent: IssueRecord, n: number, id: string | null): Promise<Found> {
  const rec = (await record(ctx)) ?? sent
  await ctx.deps.storage.set(recordKey(ctx), { ...rec, phase: 'confirmed', issue: { number: n, id }, seen: [...new Set([...remembered(rec), n])],
    ...(rec.wrote && { wrote: rec.wrote.number === null ? { ...rec.wrote, number: n } : rec.wrote }) } satisfies IssueRecord)
  return { number: n }
}

async function findSent(ctx: Ctx, rec: IssueRecord): Promise<Found> {
  const read = await setups(ctx)
  if (typeof read !== 'string') {
    const hit = [...read.list, ...(read.changed ? [read.changed] : [])].find(s => s.author === ctx.me && readMarker(s.body)?.attempt === rec.attempt)
    if (hit) return found(ctx, rec, hit.number, hit.id)
  }
  let k = rec.scan_from
  for (; ctx.scanBudget > 0; ctx.scanBudget--, k++) {
    const r = await ctx.deps.run(ctx.gh!, ['api', `repos/${ctx.where.repo}/issues/${k}`])
    if (r.code === 0) {
      let v: any
      try { v = JSON.parse(r.stdout) } catch { return { more: true } }
      if (!v.pull_request) await rememberShown(ctx, [{ id: v.node_id, number: v.number, state: v.state, author: v.user, body: v.body }])
      if (!v.pull_request && readMarker(v.body)?.attempt === rec.attempt) {
        if (v.state === 'closed') return { closed: true }
        return found(ctx, rec, k, typeof v.node_id === 'string' ? v.node_id : null)
      }
    } else if (/HTTP 404/.test(r.stderr)) {
      return { empty: k }
    } else if (!/HTTP (410|301)/.test(r.stderr)) {
      return { more: true }
    }
    // Another issue, a pull request, a deleted (410) or moved (301) number: everything before k+1 is checked.
    await ctx.deps.storage.set(recordKey(ctx), { ...((await record(ctx)) ?? rec), scan_from: k + 1 })
  }
  return { more: true }
}

/** The lost create needs no more looking for (closed, or the person confirmed it does not exist). Numbers remembered
 *  meanwhile stay remembered, so `createGate` still refuses over them. */
async function dropSent(ctx: Ctx): Promise<void> {
  const rec = await record(ctx)
  if (rec && remembered(rec).length) await ctx.deps.storage.set(recordKey(ctx), { ...rec, phase: 'confirmed', attempt: '' })
  else if (rec) await ctx.deps.storage.delete(recordKey(ctx))
}

function notFound(ctx: Ctx, result: Found): Stop {
  if ('empty' in result) {
    return unknown(ctx, `앞서 보낸 연결 일감을 찾지 못했습니다(#${result.empty}까지 확인)`,
      `GitHub의 이 저장소 이슈 목록에 「${TITLE}」이 있는지 직접 봐 주세요. 있으면 잠시 뒤 「다시 확인」을, 없으면 「없음을 확인했습니다 · 새로 만들기」를 누르세요.`, true,
      ['GitHub가 늦게 보여 주는 사이에 새로 만들면 하나가 더 생길 수 있습니다. 그러면 하나를 닫아 주세요.', LATE])
  }
  return unknown(ctx, '앞서 보낸 연결 일감을 아직 찾지 못했습니다', '잠시 뒤 「다시 확인」을 누르세요. 먼저 찾고, 찾을 때까지 새로 만들지 않습니다.', false)
}

async function lastNumber(ctx: Ctx): Promise<number | null> {
  const r = await ghJson(ctx.deps, ctx.gh!, ['api', 'graphql', ...repoVars(ctx.where.repo), '-f', 'query=' + Q.lastNumber])
  if (!r.ok) return null
  const repo = r.value?.data?.repository
  return Math.max(0, repo?.issues?.nodes?.[0]?.number ?? 0, repo?.pullRequests?.nodes?.[0]?.number ?? 0)
}

/** Keeps the number of the issue this press goes on with as the record's own, before the board add, and keeps it
 *  after success (review 1 HIGH②, review 4 rule 2). Every other remembered number, and the body last written to this
 *  number, stay. A number goes only when its issue is closed (setups). */
async function keep(ctx: Ctx, issue: Setup, rec: IssueRecord | null): Promise<void> {
  if (rec?.phase === 'confirmed' && rec.issue?.number === issue.number) return
  await ctx.deps.storage.set(recordKey(ctx), { phase: 'confirmed', attempt: readMarker(issue.body)?.attempt ?? '', base: issue.number - 1,
    scan_from: issue.number, issue: { number: issue.number, id: issue.id }, sent_at: ctx.deps.now(), seen: [...new Set([...remembered(rec), issue.number])],
    ...(rec?.wrote?.number != null && { wrote: rec.wrote }) } satisfies IssueRecord)
}

/** Rule (1) of review 4·5, at the moment of writing, on every press (first, resume, retry): issue #n read again right
 *  before the edit and the board add, with no other request after it — counted in HTTP requests (review 6·7): the
 *  read's last request is the one that carries the body (`completeIssue`). The press goes on only while that body is
 *  byte for byte the body the panel loaded the memo from, or the body this entrance last wrote to #n; otherwise it
 *  stops before any write or board add, whatever changed. Only then is "nothing to write" decided, and the body to
 *  write is made from that body. */
async function lastRead(ctx: Ctx, t: Setup, memo: Memo): Promise<{ issue: Setup; body: string | null }> {
  const now = await readIssue(ctx, t.number)
  if (now === 'closed') {
    throw screenOf(ctx, null, `연결 일감 #${t.number}이 방금 닫혔습니다`, '닫은 것이 맞으면 다시 누르세요. 그러면 연결 일감을 새로 만듭니다. 잘못 닫았으면 GitHub에서 다시 연 뒤 다시 누르세요.', endNotes(ctx))
  }
  if (typeof now === 'string') throw ghStop(ctx, LABELS[4], now, `연결 일감 #${t.number}`)
  if (now.id !== t.id || !usable(now)) throw changedStop(ctx, now)
  const rec = await record(ctx)
  const loaded = memo.issue === now.id && memo.body != null
  const same = (loaded && memo.body === now.body) || (rec?.wrote?.number === now.number && rec.wrote.body === now.body)
  if (!same) {
    throw screenOf(ctx, null, loaded || rec?.wrote?.number === now.number ? `패널이 남길 말을 불러온 뒤 GitHub에서 연결 일감 #${now.number}의 본문이 바뀌었습니다`
      : `패널이 연결 일감 #${now.number}의 지금 본문을 아직 불러오지 않았습니다`,
      '사람이 쓴 내용을 지울 수 있어 남길 말을 고치지 않았고 보드에도 올리지 않았습니다. 남길 말은 GitHub에서 그 일감 본문을 직접 고쳐 주세요. 「새로고침」을 누르면 지금 본문에서 남길 말을 다시 불러옵니다.', endNotes(ctx), 'open')
  }
  return { issue: now, body: memoEdit(ctx, now, memo) }
}

/** The body to send, or null when there is nothing to write: called by `lastRead` only, on the body it just read and
 *  found unchanged. A memo already in a sure section as the person wants it needs no write. */
function memoEdit(ctx: Ctx, t: Setup, memo: Memo): string | null {
  if (!memo.changed) return null
  if (memoSection(t.body) && memoOf(t.body) === memo.text.trim()) return null
  const body = withMemo(t.body, memo.text.slice(0, MEMO_LIMIT))
  if (body === null) {
    throw screenOf(ctx, null, `연결 일감 #${t.number}의 본문에서 남길 말 칸을 찾지 못했습니다`,
      `「${MEMO_HEAD.slice(3)}」 칸과 그 뒤 「${CHECK_HEAD.slice(3)}」 칸이 처음 모양과 달라(칸 제목이 바뀌었거나, 다른 절이 끼었거나, 같은 칸이 둘), 사람이 쓴 다른 내용을 지울 수 있어 고치지 않았습니다. 남길 말은 GitHub에서 그 일감 본문을 직접 고치세요. 남길 말을 바꾸지 않고 누르면 이어서 연결합니다.`, endNotes(ctx))
  }
  return body
}

/** Rule (2) of review 4·5: the one place every new issue passes. Nothing is made while any connection issue number is
 *  remembered for this repository, name and board (whichever path showed it), or made by this press already (review 2
 *  new HIGH: one press creates at most one issue; the one made here is gone from the open list, closed, by now). */
async function createGate(ctx: Ctx): Promise<void> {
  if (ctx.made?.how === 'created') {
    throw screenOf(ctx, null, `방금 만든 연결 일감 #${ctx.made.number}이 보드에 올리기 전에 닫혔습니다`,
      `이 누름에서는 연결 일감을 더 만들지 않았습니다. 닫은 것이 맞으면 다시 누르세요. 그러면 연결 일감을 새로 만듭니다. 잘못 닫았으면 GitHub에서 #${ctx.made.number}을 다시 연 뒤 다시 누르세요.`, endNotes(ctx))
  }
  const rec = await record(ctx)
  const n = remembered(rec)[0]
  if (n !== undefined) throw unreadStop(ctx, n)
  if (rec) throw notFound(ctx, { more: true })
}

async function issueStep(ctx: Ctx, memo: Memo, confirmMissing: boolean): Promise<{ issue: Setup; extra: Setup[] }> {
  const plan = await prewrite(ctx, memo)
  if (plan.target) {
    await keep(ctx, plan.target, await record(ctx))
    const { issue: t, body } = await lastRead(ctx, plan.target, memo)
    if (body !== null) {
      // What this entrance sends is remembered first, so a retry after a lost answer knows the body as its own.
      await ctx.deps.storage.set(recordKey(ctx), { ...(await record(ctx))!, wrote: { number: t.number, body } })
      // One HTTP request (review 7 HIGH④): the request before it is lastRead's body read, nothing in between.
      const r = await ghJson(ctx.deps, ctx.gh!, ['api', 'graphql', '-f', 'id=' + t.id, '-f', 'body=' + body, '-f', 'query=' + Q.updateBody])
      if (!r.ok) throw ghStop(ctx, LABELS[4], r.fail, `연결 일감 #${t.number}`)
      ctx.wrote = true
      ctx.made = { number: t.number, how: 'edited' }
      // Review 6: the board add needs a body read right before it too; now only what this entrance just wrote passes.
      if (!t.onBoard) return { issue: (await lastRead(ctx, t, { ...memo, changed: false, body: null })).issue, extra: plan.extra }
    }
    return { issue: t, extra: plan.extra }
  }
  const rec = await record(ctx)
  if (rec?.phase === 'sent') {
    const result = await findSent(ctx, rec)
    if ('number' in result) return issueStep(ctx, memo, false)
    if ('closed' in result || ('empty' in result && confirmMissing)) await dropSent(ctx)
    else throw notFound(ctx, result)
  }
  await createGate(ctx)
  const base = await lastNumber(ctx)
  if (base === null) throw ghStop(ctx, LABELS[4], 'network', '')
  const attempt = ctx.deps.random()
  const body = bodyOf(ctx, attempt, memo.text)
  const sent: IssueRecord = { phase: 'sent', attempt, base, scan_from: base + 1, issue: null, sent_at: ctx.deps.now(), wrote: { number: null, body } }
  await ctx.deps.storage.set(recordKey(ctx), sent)
  ctx.wrote = true
  const r = await ctx.deps.run(ctx.gh!, ['issue', 'create', '--repo', ctx.where.repo, '--title', TITLE, '--body-file', '-'], { input: body })
  const url = r.code === 0 ? r.stdout.trim().split('\n').pop()!.match(/\/issues\/(\d+)$/) : null
  if (url) {
    const number = Number(url[1])
    ctx.made = { number, how: 'created' }
    await found(ctx, sent, number, null)
    const issue = await readIssue(ctx, number)
    if (typeof issue === 'string') throw unknown(ctx, `연결 일감 #${number}을 만들었지만 아직 GitHub에서 읽지 못했습니다`, '잠시 뒤 「다시 확인」을 누르세요. 그 일감을 읽어 보드에 올립니다.', false)
    // Judge the board again before writing to it, as for an issue found in the list (review 1 HIGH③).
    return issueStep(ctx, { ...memo, changed: false }, false)
  }
  if (r.code !== 0 && ['scopes', 'forbidden', 'auth'].includes(classify(r.stdout, r.stderr))) {
    // Refused before anything was stored: nothing to look for.
    await ctx.deps.storage.delete(recordKey(ctx))
    throw ghStop(ctx, LABELS[4], classify(r.stdout, r.stderr), `저장소 ${ctx.where.repo}`)
  }
  let last: Found = { more: true }
  for (const wait of [2000, 5000, 10000]) {
    await ctx.deps.sleep(wait)
    last = await findSent(ctx, (await record(ctx)) ?? sent)
    if ('number' in last) {
      ctx.made = { number: last.number, how: 'created' }
      return issueStep(ctx, { ...memo, changed: false }, false)
    }
    if ('closed' in last) { await dropSent(ctx); break }
  }
  throw notFound(ctx, last)
}

async function boardStep(ctx: Ctx, issue: Setup): Promise<void> {
  if (issue.onBoard) return
  // One HTTP request (review 7 MED), with the board's and the issue's ids read before the last body read: the request
  // before it is that read.
  const r = await ghJson(ctx.deps, ctx.gh!, ['api', 'graphql', '-f', 'project=' + ctx.board!.id, '-f', 'content=' + issue.id, '-f', 'query=' + Q.addItem])
  ctx.wrote = true
  if (r.ok) { ctx.boarded = issue.number; return }
  const again = await readIssue(ctx, issue.number)
  if (typeof again !== 'string' && again.onBoard) { ctx.boarded = issue.number; return }
  const f = r.fail
  if (['scopes', 'forbidden', 'auth'].includes(f)) throw ghStop(ctx, LABELS[4], f, `보드 #${ctx.board!.number}`)
  throw unknown(ctx, `연결 일감(#${issue.number})은 만들었지만 보드에 올렸는지 확인하지 못했습니다`, '잠시 뒤 「다시 확인」을 누르세요. 이어서 올립니다.', false)
}

/** Reads everything again and counts: one server row, one open entrance issue on the board, one item on the board. */
async function verify(ctx: Ctx, issue: Setup, extra: Setup[]): Promise<Screen> {
  const rows = await connectedProjects(ctx.deps)
  const server = (rows ?? []).filter(r => r.project === ctx.project && sameRepo(r.repo, rowRepo(ctx)) && r.board === ctx.board!.number && r.state === 'connecting').length
  const read = await setups(ctx)
  const onBoard = typeof read === 'string' ? [] : read.list.filter(s => s.onBoard)
  const ours = onBoard.filter(s => s.mine)
  const again = await readIssue(ctx, issue.number)
  // The last reads pass the one judgement too (review 3 HIGH③): an issue edited meanwhile is no success. Its number
  // was kept before the board add (issueStep), so the next press reads it by number and stops the same way.
  const changed = typeof again !== 'string' && !usable(again) ? again : typeof read !== 'string' ? read.changed : null
  if (changed) return changedStop(ctx, changed).screen
  // A remembered number that could not be read now may be a second one on the board: no success (independent MED).
  if (typeof read !== 'string' && read.unread !== null) return unreadStop(ctx, read.unread).screen
  const items = typeof again === 'string' ? 0 : again.boards.filter(b => b === ctx.board!.id).length
  if (server === 1 && ours.length === 1 && onBoard.length === 1 && ours[0].id === issue.id && items === 1) {
    const more = typeof read === 'string' ? extra : read.list.filter(s => s.mine && !s.onBoard)
    const notes = more.map(s => `같은 연결 일감이 하나 더 열려 있습니다(#${s.number}, 보드 밖). 관리 에이전트에는 영향이 없습니다. 필요 없으면 닫아 주세요.`)
    return doneScreen(ctx, issue, false, notes).screen
  }
  return unknown(ctx, '다시 읽어 센 개수가 맞지 않습니다', `서버 등록 ${server}개 · 보드 위 연결 일감 ${onBoard.length}개(이 입구 것 ${ours.length}개) · 보드 항목 ${items}개. 잠시 뒤 「다시 확인」을 누르세요. 연결 일감 #${issue.number}을 다시 읽어 이어 가며, 새로 만들지 않습니다.`, false).screen
}

// ---------------------------------------------------------------------------------------------------------------
// Entry points.

function freshCtx(deps: Deps, loc: { where: Where; path: string; projectId: string | null }, project: string | null): Ctx {
  return { deps, where: loc.where, path: loc.path, projectId: loc.projectId, project, checks: [], wrote: false, registered: false, made: null, boarded: null, resume: false, scanBudget: SCAN_LIMIT }
}

/** Opening the panel (and 「새로고침」 before a project is picked): reads only. `renamed`: see OpenInput. */
export async function open(deps: Deps, notice?: Notice, renamed?: OpenInput): Promise<Screen> {
  let context: any
  try { context = await deps.host.call('workspace.readContext') } catch { context = null }
  if (!context?.workspaceId) {
    return { kind: 'stop', project: null, checks: [], title: '열려 있는 작업 폴더가 없습니다', todo: '연결할 프로젝트의 작업 폴더를 연 뒤 다시 누르세요.', notes: [NOTHING_YET], retry: 'open' }
  }
  return openAt(deps, context.workspaceId, notice, renamed)
}

/** `open` for window `workspaceId`. `shown`: #219 ③ hands the one place `stillShown` read (design 2.3 0, fix 1/2 1),
 *  so ②'s judgement and the root ③ makes for are read from the same origin; nothing is located again. */
export async function openAt(deps: Deps, workspaceId: string, notice?: Notice, renamed?: OpenInput, shown?: Shown): Promise<Screen> {
  const loc = shown ?? await locate(deps, workspaceId)
  if (loc instanceof Stop) return loc.screen
  // A check again from a renamed repository's screen, in the same window with the same origin: the server's row is
  // looked for by the name GitHub gives this origin now, as a press does (fix 12 MED). Any other window or origin is
  // read by its origin's name, as on a first open.
  let real: string | null = shown?.real ?? null
  if (!shown && renamed && renamed.workspaceId === workspaceId && sameRepo(renamed.origin, loc.where.repo)) {
    const name = await realName(deps, loc.where.repo)
    if (name && !sameRepo(name, loc.where.repo)) real = name
  }
  const ctx = freshCtx(deps, { where: loc.where, path: loc.path, projectId: loc.projectId }, null)
  try {
    const srv = await server(ctx)
    // Both names are looked for (review 12 HIGH): a row under GitHub's name is shown by that name; else a row under
    // the origin's name (registered before the rename) is this repository's and is shown as a first open shows it.
    if (real) {
      const name = real, byReal = srv.rows.find(r => sameRepo(r.repo, name))
      if (byReal || !srv.row) { ctx.where = { ...ctx.where, repo: name, origin: ctx.where.repo }; srv.row = byReal }
    }
    // #219 fix 1/2 1: 「보고 있는 창이 바뀌었습니다」 stays on every screen it leads to.
    if (srv.row?.state === 'connected') { await forget(deps, ctx.where.repo); return connectedScreen(ctx, srv.row, notice).screen }
    if (srv.row) return await resumeView(ctx, srv.row, notice)
    return startScreen(ctx, await appList(ctx, srv.rows), notice)
  } catch (e) { if (e instanceof Stop) return e.screen; throw e }
}

/** Screens 7 / 7-2 when the panel opens on a connecting repository: GitHub reads only, never a write. */
async function resumeView(ctx: Ctx, row: ServerRow, notice?: Notice): Promise<Screen> {
  ctx.project = row.project
  ctx.resume = true
  const base = { kind: 'resume' as const, ...ctx.where, project: row.project, board: row.board, ...(notice && { notice }) }
  const lockedView = (status: string): Screen => ({ ...base, status, issue: null, memo: '', body: null, locked: true })
  const ghPath = await ctx.deps.which('gh')
  if (!ghPath) return lockedView('연결 일감이 있는지는 아직 확인하지 못했습니다. 누르면 먼저 확인합니다')
  ctx.gh = ghPath
  const user = await ctx.deps.run(ghPath, ['api', 'user', '--jq', '.login'])
  if (user.code !== 0 || !user.stdout.trim()) return lockedView('연결 일감이 있는지는 아직 확인하지 못했습니다. 누르면 먼저 확인합니다')
  ctx.me = user.stdout.trim()
  const r = await ghJson(ctx.deps, ghPath, ['api', 'graphql', '-f', 'login=' + ctx.me, '-F', `n=${row.board}`, '-f', 'query=' + Q.board])
  const board = r.ok ? r.value?.data?.user?.projectV2 : null
  if (!board) return lockedView('연결 일감이 있는지는 아직 확인하지 못했습니다. 누르면 먼저 확인합니다')
  ctx.board = { number: row.board, id: board.id, title: board.title }
  const read = await setups(ctx)
  const rec = await record(ctx)
  if (typeof read === 'string') return lockedView('연결 일감이 있는지는 아직 확인하지 못했습니다. 누르면 먼저 확인합니다')
  const onBoard = read.list.filter(s => s.onBoard)
  if (onBoard.length >= 2) {
    return screenOf(ctx, null, `이 보드에 열린 「${TITLE}」 일감이 ${onBoard.length}개 있습니다(${onBoard.map(s => `#${s.number}`).join(', ')})`,
      '관리 에이전트는 보드에 이 일감이 하나일 때만 이어 가고, 지금은 이 프로젝트를 보류하고 있습니다. 이 연결에 쓸 하나만 남기고 나머지는 닫거나 제목을 바꾸거나 보드에서 뺀 뒤 다시 누르세요.', [...(notice ? [notice.title] : []), NOTHING_CHANGED], 'press').screen
  }
  // A confirmed number that fails the one judgement is shown as it is, as a press would stop on it (review 2 MED).
  if (read.changed) {
    const c = read.changed
    return { ...base, status: `연결 일감 #${c.number}의 제목이나 본문 첫 줄이 바뀌어 연결 설정 일감으로 쓸 수 없습니다. 누르면 할 일을 알려 드립니다`,
      issue: { id: c.id, number: c.number, url: c.url, onBoard: c.onBoard }, memo: '', body: null, locked: true }
  }
  // Review 6·7 MED: any remembered number that cannot be read keeps the field locked (screen 7-2), even when another
  // one reads, so no draft is typed that the unread issue's own memo would replace once it reads again.
  if (read.unread !== null) {
    return lockedView(rec?.issue?.number === read.unread ? `연결 일감 #${read.unread}을 만들었지만 아직 GitHub에서 읽지 못했습니다. 누르면 먼저 확인합니다`
      : `연결 일감 #${read.unread}을 아직 GitHub에서 읽지 못했습니다. 누르면 먼저 확인합니다`)
  }
  const target = read.list.filter(s => s.mine).sort((a, b) => Number(b.onBoard) - Number(a.onBoard) || a.number - b.number)[0]
  if (target) return { ...base, status: issueStatus(target), issue: { id: target.id, number: target.number, url: target.url, onBoard: target.onBoard }, memo: memoOf(target.body), body: target.body, locked: false }
  if (rec?.phase === 'sent') return lockedView('앞서 보낸 연결 일감을 아직 확인하지 못했습니다. 누르면 먼저 찾습니다')
  return { ...base, status: issueStatus(null), issue: null, memo: '', body: null, locked: false }
}

/** GitHub's name for a repository (it follows renames), or null when gh cannot tell. */
async function realName(deps: Deps, repo: string): Promise<string | null> {
  const ghPath = await deps.which('gh')
  if (!ghPath) return null
  const view = await ghJson(deps, ghPath, ['repo', 'view', repo, '--json', 'nameWithOwner'])
  return view.ok && typeof view.value?.nameWithOwner === 'string' ? view.value.nameWithOwner : null
}

/** A press of 「연결」 / 「새로고침」 (with a name) / 「다시 확인」 / a board / 「없음을 확인했습니다」. */
export function press(deps: Deps, input: PressInput): Promise<Screen> {
  return pressAs(deps, input, null)
}

export const CHANGED: Notice = { title: '보고 있는 창이 바뀌었습니다', todo: '아래 저장소가 맞는지 확인하고 다시 누르세요.' }

/** #219 ③ (fix 1/2 1): the GitHub repository window `workspaceId`'s origin names now, or null when it cannot be read. */
export async function originNow(deps: Deps, workspaceId: string): Promise<string | null> {
  const loc = await locate(deps, workspaceId)
  return loc instanceof Stop ? null : loc.where.repo
}
export type Shown = { where: Where; path: string; projectId: string | null; real: string | null }

/** Whether window `workspaceId` still shows repository `repo`, the one the pressed screen was for: its place and
 *  GitHub's name for its origin when that differs (`real`), or the screen of what it shows now (「보고 있는 창이
 *  바뀌었습니다」). The ② press and every ③ request compare by this one function (#219 design 2.3 0).
 *  `renamed`: GitHub's name for this window's repository when the origin still uses an old one, and the origin GitHub
 *  was asked by. */
export async function stillShown(deps: Deps, workspaceId: string, repo: string, renamed: { name: string, origin: string } | null = null): Promise<Shown | Screen> {
  const loc = await locate(deps, workspaceId)
  if (loc instanceof Stop) return workspaceId ? open(deps, CHANGED) : loc.screen
  // The origin changed since GitHub named it: GitHub never said the new one is this repository, so its old name would
  // take another repository's Orca registration or table row (#211 review 1 HIGH②). Nothing is written.
  if (renamed && !sameRepo(renamed.origin, loc.where.repo)) return open(deps, CHANGED)
  let real = renamed?.name ?? null
  if (!sameRepo(loc.where.repo, repo)) {
    // A screen after a rename shows the real name, which the origin does not (review 1 HIGH①).
    const name = real ?? await realName(deps, loc.where.repo)
    if (!name || !sameRepo(name, repo)) return open(deps, CHANGED)
    real = name
  }
  return { ...loc, real }
}

async function pressAs(deps: Deps, input: PressInput, renamed: { name: string, origin: string } | null): Promise<Screen> {
  const changed = CHANGED
  const shown = await stillShown(deps, input.workspaceId, input.repo, renamed)
  if ('kind' in shown) return shown
  const { real, ...loc } = shown
  // The origin's name stays on every screen, so the panel keeps what was written for this repository (review 3 MED).
  if (real) loc.where = { ...loc.where, repo: real, origin: loc.where.repo }
  const ctx = freshCtx(deps, loc, null)
  try {
    const srv = await server(ctx)
    // Both names are looked for, as 「새로고침」 does (review 12 HIGH, #209): with no row under GitHub's name, a row under
    // the origin's name was registered before the rename and is this repository's, so it is resumed (or shown
    // connected) and no second one is registered.
    const origin = ctx.where.origin
    if (!srv.row && origin) {
      srv.row = srv.rows.find(r => sameRepo(r.repo, origin))
      if (srv.row) ctx.rowRepo = srv.row.repo
    }
    if (srv.row?.state === 'connected') { await forget(deps, rowRepo(ctx)); return connectedScreen(ctx, srv.row).screen }
    if (srv.row) {
      // The repository is connecting under another app project than the one pressed (a renamed origin, or another
      // window registered it meanwhile): nothing is written for the pressed name; screen 7 shows the row's name
      // (review 2 new HIGH). Only a press that names the row's project goes on.
      if (input.project !== null && input.project !== srv.row.project) {
        const dropped = input.memo.changed && input.memo.text.trim() ? '적어 두신 남길 말은 보내지 않았습니다. ' : ''
        return await resumeView(ctx, srv.row, { title: `이 저장소는 이미 「${srv.row.project}」(으)로 연결 중입니다`,
          todo: `고른 「${input.project}」이 아니라 「${srv.row.project}」의 연결을 이어 갑니다. ${dropped}아무것도 쓰지 않았습니다. 확인하고 다시 누르세요.` })
      }
      ctx.resume = true
      ctx.project = srv.row.project
      pass(ctx, LABELS[0], '확인됨 (「연결 중」으로 등록되어 있음)')
    } else {
      const list = await appList(ctx, srv.rows)
      if (!input.project) return startScreen(ctx, list)
      const why = nameStop(list, input.project)
      if (why) return startScreen(ctx, list, why)
      ctx.project = input.project
      pass(ctx, LABELS[0], '확인됨')
    }
    const { boardFailing } = await manager(ctx)
    await repository(ctx)
    if (!ctx.resume) {
      // The table may still name this repository by the origin's old name (#211).
      const compat = (await compatTable(ctx)).find(c => sameRepo(c.repo, ctx.where.repo) || (origin != null && sameRepo(c.repo, origin)))
      if (compat) throw fail(ctx, LABELS[3], `이 저장소는 관리 에이전트가 「${compat.project}」으로 이미 관리하고 있습니다`, '새로 연결할 필요가 없습니다.')
    }
    pass(ctx, LABELS[3], ctx.resume ? `${ctx.project} (「연결 중」으로 등록됨)` : `${ctx.project} (앱에 있음, 다른 저장소 없음)`)
    await account(ctx)
    await readBoard(ctx, ctx.resume ? srv.row!.board : await findBoard(ctx, input.board))
    // Rule (2), path ㉠: the connection issue the panel showed for this connecting repository and sends back. It is
    // remembered before any read, so a list that leaves it out cannot lead to a second one.
    if (ctx.resume && input.memo.number != null) await remember(ctx, [input.memo.number])
    if (boardFailing) {
      throw screenOf(ctx, null, `관리 에이전트가 이 저장소의 보드 #${ctx.board!.number}를 최근 10분 동안 읽지 못했습니다(입구에서는 읽힙니다)`,
        '잠시 뒤 새로고침을 누르세요. 계속되면 Orca의 「자동화」에서 Nod 관리 에이전트의 최근 실행 기록을 확인하세요.', [NOTHING_CHANGED])
    }
    if (!ctx.resume) {
      await prewrite(ctx, input.memo)
      await register(ctx)
    }
    const { issue, extra } = await issueStep(ctx, input.memo, input.confirmMissing === true)
    await boardStep(ctx, issue)
    return await verify(ctx, issue, extra)
  } catch (e) {
    if (e instanceof Stop) return e.screen
    if (e instanceof Renamed) return real ? open(deps, changed) : pressAs(deps, input, { name: e.name, origin: loc.where.repo })
    throw e
  }
}
