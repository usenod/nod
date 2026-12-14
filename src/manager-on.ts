import { managerList, healthyLine, open, openAt, originNow, parseLog, registration, showAutomation, stillShown, type Automation, type ManagerList, type Shown, AUTOMATION_DENIED, CHANGED } from './connect'
import type { Deps, Stat } from './deps'
import { loginStatus, statusScreen, type Status } from './login'
import { nodCall } from './nod'
import type { ManagerCard, ManagerInput, Screen } from './protocol'

// ③ 「관리 에이전트 켜기」 (#219). When ① and ② are done and Orca has no manager automation, a press gets the procedure
// release the Nod server hands out (`nod procedure-sync`) and the manager model picked on the phone (`nod roles`), makes
// one Orca automation with `orca automations create` (J1) and reads it back. One computer, one at a time: a kernel lock
// and a record file in ~/.config/nod (J8); while the record is there nothing is made again except after the person's
// confirmed absence (J9). The design is 219.md 「최신 작성 결과 — 시안 추가 수정(실제 답 2)」 2~4절, decided J1~J11.

export const NAME = 'Nod 관리 에이전트'
/** J3: every minute, and Orca's own default precheck time. */
export const TRIGGER = '* * * * *'
export const PRECHECK_TIMEOUT = 60
/** J10: the server's sentence for an account with no release (src/index.ts, `no_release`), the last line of stderr. */
export const NO_RELEASE = '이 계정에 정해진 관리 절차 판이 없습니다.'
const FILES = ['manager.md', 'precheck-log.sh', 'precheck.sh']
const NOTHING_MADE = '아직 아무것도 만들지 않았습니다.'
/** fix 1/2 7: a stop while a record is there (something may have been made). */
const MAYBE_MADE = '앞서 만들었을 수 있습니다. Orca 「자동화」에서 확인한 뒤 「다시 확인」을 누르세요.'
const AFTER_CREATE_READS = 3
/** fix 2/2 F: the one way back once Orca's automation of a record was deleted by hand (J9 keeps the panel from making
 *  it again by itself). */
const DELETED = 'Orca에서 지웠다면 이 화면에서는 다시 켤 수 없습니다. ~/.config/nod/manager-on.json을 지운 뒤 「다시 확인」을 누르세요.'
/** fix 3 4: a record Orca never gave back with every value sent (not `seen`): once deleted in Orca, the read by id fails
 *  and 「다시 확인」 shows 「없음을 확인했습니다」 (J9), so no file needs to be deleted by hand. */
const DELETED_UNSEEN = 'Orca에서 지웠다면 「다시 확인」을 누르세요. 그 ID를 읽지 못하면 「없음을 확인했습니다 · 다시 만들기」가 나오고, Orca 자동화 목록에 정말 없을 때만 다시 만듭니다.'

/** POSIX quoting of one word (`'` → `'\''`); a word the shell reads as it is stays as it is. */
export function q(word: string): string {
  return /^[A-Za-z0-9_./:@%+=,-]+$/.test(word) ? word : `'${word.replace(/'/g, `'\\''`)}'`
}

/** J11: the model and depth arguments Orca 1.4.290 takes for each agent (automation-extra-agent-args.js 23-33) and the
 *  depths its catalogs list (claude·antigravity have no `ultra`). Outside this table nothing is made. */
export const AGENTS: Record<string, { efforts: string[]; args(model: string, effort: string): string }> = {
  claude: { efforts: ['low', 'medium', 'high', 'xhigh', 'max'], args: (m, e) => `--model ${q(m)} --effort ${e}` },
  codex: { efforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'], args: (m, e) => `--model ${q(m)} -c model_reasoning_effort=${e}` },
  antigravity: { efforts: ['low', 'medium', 'high', 'xhigh', 'max'], args: (m, e) => `--model ${q(m)} --effort ${e}` },
}

/** What was sent to Orca, field by field (design 2.2). `shown` is only for the card: the model and the place. */
export type Sent = { name: string; prompt: string; precheck: string; timeout: number; provider: string; extraArgs: string; workspace: string; trigger: string }
/** `attempt`: this press's own random mark (fix 1/2 5), carried by the card a 「없음을 확인했습니다」 comes from. `seen`: Orca
 *  gave this id back once with every value sent — from then on a failed read is never taken for 「있는지 모름」. */
export type ManagerRecord = { at: number; attempt: string; sent: Sent; id: string | null; seen?: boolean; shown?: { model: string; place: string } }

export const files = (home: string) => ({ dir: `${home}/.config/nod`, lock: `${home}/.config/nod/manager-on.lock`, record: `${home}/.config/nod/manager-on.json` })

const pad = (n: number) => String(n).padStart(2, '0')
export const clock = (ms: number) => { const d = new Date(ms); return `${pad(d.getHours())}:${pad(d.getMinutes())}` }
const lastLine = (text: string) => text.trim().split('\n').pop()?.trim() ?? ''

// ---------------------------------------------------------------------------------------------------------------
// Cards (design 2.5).

const card = (c: Omit<ManagerCard, 'notes' | 'buttons'> & Partial<Pick<ManagerCard, 'notes' | 'buttons'>>): ManagerCard => ({ notes: [], buttons: ['check'], ...c })
/** A stop says nothing was made only when no record is there (`recorded` false, fix 1/2 7). */
const stop = (title: string, lines: string[], recorded = false): ManagerCard => card({ state: 'stop', tone: 'danger', title, lines, notes: [recorded ? MAYBE_MADE : NOTHING_MADE] })

export function waitCard(waitFor: 'login' | 'login-unknown' | 'connect'): ManagerCard {
  // fix 2/2 G: ① not read (unreachable, a file problem, nod could not tell) is not ① expired or refused: 「다시 확인」
  // reads ① again from here, the screen of ② staying as it is until it answers.
  if (waitFor === 'login-unknown') {
    return { state: 'wait', tone: 'warning', title: '① 연결을 확인하지 못해 아직 켜지 않습니다', buttons: ['check'], waitFor, notes: [],
      lines: ['이 컴퓨터의 Nod 연결 상태를 지금 읽지 못했습니다. 인터넷 연결을 확인한 뒤 「다시 확인」을 누르면 ①부터 다시 읽습니다.'] }
  }
  const title = waitFor === 'connect' ? '②가 끝나면 여기서 켭니다' : '①②가 끝나면 여기서 켭니다'
  return { state: 'wait', tone: 'neutral', title, lines: [], notes: [], buttons: [], waitFor }
}
function offCard(received: boolean): ManagerCard {
  return card({ state: 'off', tone: 'neutral', title: '③ 관리 에이전트 켜기', buttons: ['press'], notes: [NOTHING_MADE],
    lines: received ? ['Nod 서버에서 절차를 받았습니다. 누르면 Orca 「자동화」에 예약 실행을 하나 만듭니다.']
      : ['관리 에이전트가 이 컴퓨터에서 1분마다 보드를 점검하고 일을 맡도록, Orca 「자동화」에 예약 실행을 하나 만듭니다.', '절차는 Nod 서버에서 받고, 모델은 폰 「설정」에서 고른 관리 에이전트 모델을 씁니다.'] })
}
const busyCard = (): ManagerCard => card({ state: 'busy', tone: 'warning', title: '다른 창에서 관리 에이전트를 켜고 있습니다', lines: ['끝난 뒤 「다시 확인」을 누르세요.'] })
const listStop = (list: Extract<ManagerList, { ok: false }>, recorded = false): ManagerCard => list.denied ? stop(AUTOMATION_DENIED.title, [AUTOMATION_DENIED.todo], recorded)
  : stop('Orca 자동화 목록을 다 읽지 못했습니다', ['잠시 뒤 「다시 확인」을 누르세요. 다 읽기 전에는 없다고 보지 않아 만들지 않습니다.'], recorded)

/** The newest healthy full check of the manager's log, or null (row 「관리 에이전트」 of ② reads the same log). */
async function lastHealthy(deps: Deps): Promise<number | null> {
  let text: string | null = null
  try { text = await deps.readText(`${deps.home}/.config/nod/manager-precheck.log`) } catch { text = null }
  const good = parseLog(text ?? '').filter(healthyLine)
  return good.length ? good[good.length - 1].at : null
}

/** 1-3 / 1-6 라 from a whole list that has the manager automation (J5: on or off, never a second one). */
async function presentCard(deps: Deps, ours: Automation[]): Promise<ManagerCard> {
  const live = ours.filter(a => a.enabled && a.nextRunAt != null).sort((a, b) => a.nextRunAt! - b.nextRunAt!)
  if (!live.length) {
    return card({ state: 'disabled', tone: 'warning', title: '관리 에이전트가 꺼져 있습니다', lines: ['Orca 「자동화」에서 관리 예약 실행을 켠 뒤 「다시 확인」을 누르세요. 이미 있으므로 두 번째 것을 만들지 않습니다.'] })
  }
  const last = await lastHealthy(deps)
  const off = ours.length - live.length
  return card({ state: 'on', tone: 'success', title: '관리 에이전트가 켜져 있습니다', buttons: [],
    lines: [`Orca 자동화 「${live[0].name}」 · 다음 예약 ${clock(live[0].nextRunAt!)}`,
      `이 컴퓨터에 이미 있는 관리 예약 실행을 찾았습니다. 새로 만들지 않았습니다.${last != null ? ` 마지막 정상 점검 ${clock(last)}.` : ''}`],
    notes: off ? [`꺼진 관리 예약 실행 ${off}개도 있습니다(그대로 둡니다).`] : [] })
}

// ---------------------------------------------------------------------------------------------------------------
// The record and the one function that settles it (design 2.2).

async function readRecord(deps: Deps): Promise<ManagerRecord | null | 'bad'> {
  let text: string | null
  // fix 2/2 C: no link followed, and the open file itself is this user's plain file nobody else may write.
  try { text = await deps.readPrivate(files(deps.home).record) } catch { return 'bad' }
  if (text === null) return null
  try {
    const v = JSON.parse(text)
    const s = v?.sent
    const ok = s && ['name', 'prompt', 'precheck', 'provider', 'extraArgs', 'workspace', 'trigger'].every(k => typeof s[k] === 'string') && typeof s.timeout === 'number'
      && (v.id === null || typeof v.id === 'string') && typeof v.at === 'number' && typeof v.attempt === 'string' && (v.seen === undefined || typeof v.seen === 'boolean')
    return ok ? v as ManagerRecord : 'bad'
  } catch { return 'bad' }
}
const writeRecord = (deps: Deps, rec: ManagerRecord) => deps.writeText(files(deps.home).record, JSON.stringify(rec) + '\n')
const recordStop = () => stop('이 컴퓨터의 켜기 기록을 읽지 못했습니다', ['~/.config/nod/manager-on.json을 확인한 뒤 「다시 확인」을 누르세요. 기록을 읽기 전에는 만들지 않습니다.'], true)

// fix 1/2 3·4: what this computer's Nod folders and files must be before ③ reads or writes there — this user's own, no
// link, and nobody else may write them (so no other account can swap a file the lock, the record or the automation uses).
const own = (deps: Deps, s: Stat | null) => s !== null && s.uid === deps.uid && (s.mode & 0o022) === 0
const ownDir = (deps: Deps, s: Stat | null) => own(deps, s) && s!.kind === 'dir'
const ownFile = (deps: Deps, s: Stat | null) => own(deps, s) && s!.kind === 'file'

/** fix 4 2: macOS keeps an access control list apart from the mode bits `lstat` gives, so one may let another user
 *  write where `own` sees 0700. One `/bin/ls -led` for all `paths` (each there): anything but one plain line per path
 *  with no `+` — an ACL entry line, ls failing, a line not understood — is taken for one. Off macOS nothing is read
 *  (another system is decided later). */
async function noAcl(deps: Deps, paths: string[]): Promise<boolean> {
  if (!paths.length || process.platform !== 'darwin') return true
  const r = await deps.run('/bin/ls', ['-led', '--', ...paths])
  const lines = r.stdout.split('\n').filter(l => l !== '')
  return r.code === 0 && lines.length === paths.length && lines.every(l => /^[-d][-rwxsStT]{9}[@ ] /.test(l))
}
/** Not safe, and whether an ACL (or not reading one) is why. */
type Unsafe = { ok: false; acl: boolean }
/** Each path this user's own folder or plain file nobody else may write — the mode, then (one ls) no ACL. A path
 *  marked `absent` may be missing. The stats read, in order, when safe. */
async function owned(deps: Deps, wants: [path: string, kind: 'dir' | 'file', absent?: true][]): Promise<{ ok: true; stats: (Stat | null)[] } | Unsafe> {
  const stats: (Stat | null)[] = []
  for (const [p, kind, absent] of wants) {
    const s = await deps.lstat(p)
    if (!(s === null && absent) && !(own(deps, s) && s!.kind === kind)) return { ok: false, acl: false }
    stats.push(s)
  }
  return (await noAcl(deps, wants.filter((_, k) => stats[k] !== null).map(([p]) => p))) ? { ok: true, stats } : { ok: false, acl: true }
}
const ACL_LINE = '다른 사용자에게 쓰기를 허용한 설정(접근 허용 목록)이 있거나 그것을 읽지 못해 켜지 않습니다. 접근 허용 목록을 지워 이 사용자만 쓸 수 있게 한 뒤 「다시 확인」을 누르세요.'
const config = (deps: Deps): [string, 'dir'][] => [[`${deps.home}/.config`, 'dir'], [files(deps.home).dir, 'dir']]

/** ~/.config, ~/.config/nod, and the lock and record files when they are there: checked before anything of ③ is
 *  opened, locked, written or removed there (fix 3 3). */
function safePlace(deps: Deps) {
  const f = files(deps.home)
  return owned(deps, [...config(deps), [f.lock, 'file', true], [f.record, 'file', true]])
}
const placeStop = (recorded: boolean, why: Unsafe) => stop('이 컴퓨터의 Nod 설정 폴더를 안전하게 쓸 수 없습니다',
  [why.acl ? ACL_LINE : '~/.config, ~/.config/nod와 그 안의 manager-on.lock·manager-on.json이 이 사용자의 일반 폴더·파일(링크 아님)이고 다른 사용자가 쓸 수 없는지 확인한 뒤 「다시 확인」을 누르세요.'], recorded)

/** fix 2/2 C: where `nod procedure-sync` keeps a release, checked before it writes there: ~/.config, ~/.config/nod and,
 *  once there, ~/.config/nod/procedures. Absent (a first install) is fine: bin/nod makes it 0700. */
const safeStore = (deps: Deps) => owned(deps, [...config(deps), [`${deps.home}/.config/nod/procedures`, 'dir', true]])

type Settled =
  | { kind: 'made'; listed: Automation }
  | { kind: 'mismatch'; fields: string[] }
  /** 1-6 나: no id, or Orca did not give the automation by its id (and never did: not `seen`). */
  | { kind: 'maybe'; code?: number }
  /** 1-6 나′: Orca gave the automation by its id with every value sent, but the whole list does not show it on yet.
   *  `unread`: it did so before (`seen`), and this time the read by id failed. */
  | { kind: 'present'; listed: boolean; unread?: boolean }

/** Whether Orca names one same workspace by two ids (the form `show` keeps is not known yet, design 2.3 10). */
async function sameWorkspace(deps: Deps, a: string, b: string): Promise<boolean> {
  if (a === b) return true
  const orca = await deps.which('orca')
  if (!orca) return false
  const path = async (id: string) => {
    const r = await deps.run(orca, ['worktree', 'show', '--worktree', id, '--json', '--environment', 'local'])
    try { const p = JSON.parse(r.stdout)?.result?.worktree?.path; return r.code === 0 && typeof p === 'string' ? await deps.realpath(p) : null } catch { return null }
  }
  const [x, y] = [await path(a), await path(b)]
  return x !== null && x === y
}

/** The only judgement that removes the record (design 2.2 `settle`). Called under the lock only. `reads`: how many
 *  times step 4 reads the whole list (three, a second apart, right after a create; once otherwise). It answers the
 *  record as it left it (an id found, `seen`), so the caller compares with that one (fix 1/2 5), never an older copy. */
async function settle(deps: Deps, rec: ManagerRecord, reads: number, code?: number): Promise<{ r: Settled; rec: ManagerRecord }> {
  const s = rec.sent
  // 1. No id: the one automation with the name and prompt sent, in the whole list.
  if (rec.id === null) {
    const list = await managerList(deps)
    const same = list.ok ? list.all.filter(a => a.name === s.name && a.prompt === s.prompt) : []
    if (same.length !== 1) return { r: { kind: 'maybe', ...(code !== undefined && { code }) }, rec }
    rec = { ...rec, id: same[0].id }
    await writeRecord(deps, rec)
  }
  return settleById(deps, rec, reads)
}

async function settleById(deps: Deps, rec: ManagerRecord, reads: number): Promise<{ r: Settled; rec: ManagerRecord }> {
  const s = rec.sent
  // 2. Orca by the id. A failure is no evidence either way (2-3); after Orca once gave it with every value sent, it is
  //    「있음 확인됨」 still (fix 1/2 5).
  const a = await showAutomation(deps, rec.id!)
  if (!a) return { r: rec.seen ? { kind: 'present', listed: false, unread: true } : { kind: 'maybe' }, rec }
  // 3. Every value sent.
  const fields: string[] = []
  if (a.prompt !== s.prompt) fields.push('절차(프롬프트)')
  if (a.precheck?.command !== s.precheck) fields.push('사전 검사')
  if (a.precheck?.timeoutSeconds !== s.timeout) fields.push('사전 검사 시간')
  if (a.agentId !== s.provider) fields.push('에이전트')
  if ((a.extraAgentArgs ?? '') !== s.extraArgs) fields.push('모델·깊이')
  if (typeof a.workspaceId !== 'string' || !(await sameWorkspace(deps, a.workspaceId, s.workspace))) fields.push('작업 위치')
  if (a.rrule !== s.trigger) fields.push('주기')
  if (a.enabled !== true) fields.push('켜짐')
  if (fields.length) return { r: { kind: 'mismatch', fields }, rec }
  // Every value sent: kept in the record at once, before any list read or wait (fix 2/2 D), so a worker that ends
  // anywhere after this still leaves 「있음 확인됨」.
  if (!rec.seen) {
    rec = { ...rec, seen: true }
    await writeRecord(deps, rec)
  }
  // 4. Only the whole list showing that id on removes the record.
  let listed = false
  for (let k = 0; k < reads; k++) {
    if (k) await deps.sleep(1000)
    const list = await managerList(deps)
    const it = list.ok ? list.all.find(x => x.id === rec.id) : undefined
    listed = Boolean(it)
    if (it && it.enabled && it.nextRunAt != null) {
      await deps.remove(files(deps.home).record)
      return { r: { kind: 'made', listed: it }, rec }
    }
  }
  return { r: { kind: 'present', listed }, rec }
}

async function settledCard(deps: Deps, { r, rec }: { r: Settled; rec: ManagerRecord }): Promise<ManagerCard> {
  switch (r.kind) {
    case 'made': {
      const logs = parseLog((await deps.readText(`${deps.home}/.config/nod/manager-precheck.log`).catch(() => null)) ?? '')
      const next = r.listed.nextRunAt!
      const first = logs.some(l => l.at >= rec.at - 1000) ? [] : [`첫 점검 기록이 아직 없습니다. ${clock(next)} 뒤 「다시 확인」을 누르면 다시 읽어, 기록이 있으면 보입니다.`]
      return card({ state: 'made', tone: 'success', title: '관리 에이전트를 켰습니다',
        lines: [`Orca 자동화 「${r.listed.name}」 · 1분마다 · 다음 예약 ${clock(next)}`],
        items: [...(rec.shown ? [{ label: '모델', value: rec.shown.model }] : []), { label: '절차', value: 'Nod 서버에서 받은 판' }, ...(rec.shown ? [{ label: '작업 위치', value: `${rec.shown.place} (저장소 루트)` }] : [])],
        notes: ['만든 예약 실행을 다시 읽어 보낸 값(절차·사전 검사·모델·작업 위치·주기)과 같음을 확인했습니다.', ...first] })
    }
    case 'mismatch':
      // fix 2/2 F: only what this card can see through; a deleted one is told as it is (J9: no button makes it again).
      return card({ state: 'mismatch', tone: 'danger', title: '만든 예약 실행의 값이 보낸 값과 다릅니다',
        lines: [`다른 칸: ${r.fields.join(', ')}`, `Orca 「자동화」에서 「${NAME}」의 값을 고친 뒤(지우지 마세요) 「다시 확인」을 누르세요. 플러그인은 고치거나 지우지 않습니다.`],
        notes: [rec.seen ? DELETED : DELETED_UNSEEN] })
    case 'maybe':
      // fix 1/2 8: Orca's own words never go on the card; only the exit code.
      return card({ state: 'unknown', tone: 'warning', title: '켰는지 확인하지 못했습니다', buttons: ['check', 'confirmNone'], attempt: rec.attempt,
        lines: [...(r.code !== undefined ? [`orca automations create 종료 코드 ${r.code}.`] : []), `Orca 「자동화」에서 「${NAME}」가 있는지 보세요. 이 화면은 스스로 다시 만들지 않습니다.`],
        notes: ['「다시 확인」은 자동화를 만들거나 고치지 않고 다시 읽습니다. 「없음을 확인했습니다」는 Orca 자동화 목록에 정말 없을 때만 다시 만듭니다.'] })
    case 'present':
      // 4라운드 LOW②: the sentence says what the list showed.
      return card({ state: 'unknown', tone: 'warning', title: '켰는지 확인하지 못했습니다',
        lines: [r.unread ? 'Orca가 앞서 ID로 있다고 답했지만 이번에는 그 ID로 읽지 못했습니다.'
          : r.listed ? 'Orca가 ID로는 있다고 답했고 목록에도 있지만, 아직 켜짐과 다음 예약이 목록에 보이지 않습니다.' : 'Orca가 ID로는 있다고 답했지만 목록에 아직 보이지 않습니다.',
          '잠시 뒤 「다시 확인」을 누르세요. 이미 있으므로 다시 만들지 않습니다.'],
        ...(r.unread && { notes: [DELETED] }) })
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Steps 4~7: the release, the model and the place. Reads only; nothing is written to Orca or the record.

type Ready = { sent: Sent; shown: { model: string; place: string } }
/** `moved`: right before the record, the window or its repository was not the one of step 0 (fix 1/2 1). */
type Out = { card: ManagerCard } | { screen: Screen } | { moved: true }

async function prepare(deps: Deps, at: Shown, recorded: boolean): Promise<Ready | Out> {
  // A stop here made nothing this time; with an earlier attempt's record still there (a confirmed absence, fix 2/2 E)
  // it does not say nothing was made.
  const halt = (title: string, lines: string[]) => stop(title, lines, recorded)
  const madeNote = recorded ? MAYBE_MADE : NOTHING_MADE
  // fix 2/2 C: the folders `nod procedure-sync` writes in, before it runs.
  const store = await safeStore(deps)
  if (!store.ok) {
    return { card: halt('이 컴퓨터의 Nod 설정 폴더를 안전하게 쓸 수 없습니다', [store.acl ? ACL_LINE : '~/.config, ~/.config/nod와 (있으면) ~/.config/nod/procedures가 이 사용자의 일반 폴더(링크 아님)이고 다른 사용자가 쓸 수 없는지 확인한 뒤 「다시 확인」을 누르세요. 확인 전에는 절차를 받지 않습니다.']) }
  }
  // 4. The release the server hands out now (J2). 11 is the release checked last time: never used for a new one (J6).
  //    fix 1/2 8: the server's and nod's own lines never go on the card; only the fixed sentence of J10.
  const sync = await nodCall(deps, 'procedure-sync')
  const why = lastLine(sync.stderr)
  if (sync.code === 11) return { card: halt('Nod 서버에 닿지 못했습니다', ['인터넷 연결을 확인한 뒤 「다시 확인」을 누르세요. 예전에 받아 둔 절차로는 새로 만들지 않습니다.']) }
  if (sync.code === 21) {
    // J10: only the server's own sentence tells no release from a refusal.
    if (why === NO_RELEASE) {
      return { card: card({ state: 'stop', tone: 'warning', title: 'Nod 서버에 관리 절차가 아직 없습니다',
        lines: [`서버의 답: 「${why}」`, 'Nod 쪽에서 절차를 올린 뒤 「다시 확인」을 누르세요. 다시 확인은 서버에서 절차를 다시 받아 볼 뿐 만들지 않습니다.'],
        notes: [`${madeNote} 마지막 확인 ${clock(deps.now())}.`] }) }
    }
    const status = await loginStatus(deps)
    const login = status && statusScreen(status)
    if (login) return { screen: login }
    return { card: halt('Nod 서버가 이 컴퓨터의 연결을 거절했습니다', ['휴대폰 Nod에서 이 컴퓨터를 다시 연결하세요(「앱과 연결」). 「다시 확인」은 연결 상태부터 다시 읽습니다.']) }
  }
  if (sync.code !== 0) return { card: halt('Nod 서버에서 절차를 받지 못했습니다', [`nod procedure-sync 종료 코드 ${sync.code}.`, '잠시 뒤 「다시 확인」을 누르세요.']) }
  // 5. The folder bin/nod keeps a release in, matched as text (any HOME), with the three files the automation names:
  //    each this user's own plain file, readable, that nobody else may write, in folders nobody else may write
  //    (fix 1/2 3·4). A link, a folder or another owner's file is no release.
  const path = lastLine(sync.stdout)
  const base = `${deps.home}/.config/nod/procedures/`
  if (!path.startsWith(base) || !/^[0-9a-f]{64}$/.test(path.slice(base.length))) {
    return { card: halt('받은 절차 판이 완전하지 않습니다', ['받은 판의 위치가 이 컴퓨터의 Nod 보관 자리가 아닙니다. 잠시 뒤 「다시 확인」을 누르세요.']) }
  }
  if (!ownDir(deps, await deps.lstat(base.slice(0, -1))) || !ownDir(deps, await deps.lstat(path))) {
    return { card: halt('받은 절차 판이 완전하지 않습니다', ['받은 판의 폴더가 이 사용자만 쓸 수 있는 일반 폴더가 아닙니다. ~/.config/nod/procedures를 확인한 뒤 「다시 확인」을 누르세요.']) }
  }
  const missing: string[] = []
  for (const f of FILES) {
    const st = await deps.lstat(`${path}/${f}`)
    if (!ownFile(deps, st) || (st!.mode & 0o400) === 0) missing.push(f)
  }
  if (missing.length) return { card: halt('받은 절차 판이 완전하지 않습니다', [`빠지거나 일반 파일이 아닌 파일: ${missing.join(', ')}`, 'Nod 쪽에서 절차 판을 고친 뒤 「다시 확인」을 누르세요.']) }
  // fix 4 2: the same folders and files have no ACL either.
  if (!(await noAcl(deps, [base.slice(0, -1), path, ...FILES.map(f => `${path}/${f}`)]))) return { card: halt('받은 절차 판이 완전하지 않습니다', [ACL_LINE]) }
  // 6. The manager model picked on the phone (J11 table).
  const roles = await nodCall(deps, 'roles')
  let row: any = null
  try { row = roles.code === 0 ? (JSON.parse(roles.stdout)?.roles as any[] ?? []).find(r => r?.role === 'manager') : null } catch { row = null }
  const model = row?.model
  if (!row || typeof row.agent !== 'string' || typeof row.effort !== 'string' || typeof model !== 'string' || !model || model.length > 128 || /[\x00-\x1f\x7f]/.test(model)) {
    return { card: halt('폰에서 고른 관리 에이전트 모델을 읽지 못했습니다', ['인터넷 연결을 확인한 뒤 「다시 확인」을 누르세요.']) }
  }
  const agent = AGENTS[row.agent]
  if (!agent || !agent.efforts.includes(row.effort)) {
    return { card: card({ state: 'stop', tone: 'danger', title: '이 Orca로는 고른 모델 설정으로 켤 수 없습니다',
      lines: [`${row.agent} · ${row.effort}`, '폰 「설정」에서 관리 에이전트의 생각 깊이를 바꾼 뒤 다시 누르세요.'],
      // 4라운드 LOW③: after the depth the place is checked too, so the button is not promised.
      notes: [madeNote, '「다시 확인」은 폰의 모델 설정까지 다시 읽습니다. 바꾸지 않았으면 이 화면이 그대로 남고, 바꿨으면 이어서 작업 위치까지 확인해 모두 맞을 때 켜기 버튼이 나옵니다.'] }) }
  }
  // 7. The registered root folder of this repository, as Orca's workspace id (J4).
  const nowhere = (why: string): Out => ({ card: halt('이 저장소의 루트 작업 공간을 Orca에서 찾지 못했습니다', [why, '「다시 확인」을 누르세요.']) })
  const reg = await registration(deps, at.real ? [at.real, at.where.repo] : [at.where.repo])
  if ('title' in reg) return nowhere(reg.title)
  const real = async (p: string) => { try { return await deps.realpath(p) } catch { return null } }
  const folder = await real(reg.folder)
  let listed: any
  try { listed = await deps.host.call('workspace.list') } catch { listed = null }
  if (!folder || !listed || listed.truncated) return nowhere('Orca 작업 공간 목록을 끝까지 읽지 못했습니다.')
  const rows: any[] = []
  for (const w of listed.workspaces as any[]) {
    if (w?.hostId === 'local' && at.projectId != null && w.projectId === at.projectId && typeof w.path === 'string' && await real(w.path) === folder) rows.push(w)
  }
  if (rows.length !== 1) return nowhere(`${reg.folder}의 작업 공간이 Orca에 ${rows.length ? '둘 이상' : '없습니다'}.`)
  const workspace = String(rows[0].id)
  const orca = (await deps.which('orca'))!
  const shownW = await deps.run(orca, ['worktree', 'show', '--worktree', workspace, '--json', '--environment', 'local'])
  let wpath: string | null = null
  try { const p = JSON.parse(shownW.stdout)?.result?.worktree?.path; wpath = shownW.code === 0 && typeof p === 'string' ? await real(p) : null } catch { wpath = null }
  if (wpath !== folder) return nowhere(`Orca가 ${reg.folder}의 작업 공간을 확인해 주지 않았습니다.`)
  return {
    sent: { name: NAME, prompt: `Read ${path}/manager.md and follow its only procedure.`, precheck: `/bin/bash ${q(`${path}/precheck-log.sh`)}`,
      timeout: PRECHECK_TIMEOUT, provider: row.agent, extraArgs: agent.args(model, row.effort), workspace, trigger: TRIGGER },
    shown: { model: `${row.agent} · ${model} · ${row.effort}`, place: String(rows[0].name ?? at.where.workspaceName) },
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Steps 1~10 under the lock.

async function locked<T>(deps: Deps, work: () => Promise<T>): Promise<T | ManagerCard> {
  // fix 1/2 4: the folder and files are checked before the lock file is opened (not followed when a link) or written.
  const recorded = (await deps.lstat(files(deps.home).record)) !== null
  const place = await safePlace(deps)
  if (!place.ok) return placeStop(recorded, place)
  const lock = await deps.lock(files(deps.home).lock)
  if (lock.code === 75) return busyCard()
  if (lock.code !== 0) return stop('이 컴퓨터에서 잠금을 잡지 못했습니다', [`잠금 명령의 종료 코드 ${lock.code}. 「다시 확인」을 누르세요.`], recorded)
  try { return await work() } finally { await lock.release() }
}

/** fix 1/2 2 · fix 2/2 B: this computer's Nod connection as the plugin may know it — what `nod login-status` says of
 *  it, and the connection file's place (kind, device, inode, size, times: never its contents). The file is that
 *  connection only when it is this user's own plain file nobody else may write (bin/nod reads a link's target; fix 3
 *  2): anything else is no connection known (null). `ctimeMs` moves on any change and cannot be set back, so the same
 *  place at step 0 and right before the record means every nod call in between read that one file. */
type Connection = { file: string; status: Extract<Status, { connected: true }> }
const envPath = (deps: Deps) => `${deps.home}/.config/nod/agent.env`
const print = (deps: Deps, s: Stat | null) => ownFile(deps, s) ? `${s!.dev}:${s!.ino}:${s!.size}:${s!.mtimeMs}:${s!.ctimeMs}` : null
/** fix 4 2: no ACL first, then the place, read last (one local ls between them). */
const fingerprint = async (deps: Deps) => (await noAcl(deps, [envPath(deps)])) ? print(deps, await deps.lstat(envPath(deps))) : null
/** fix 3 2 · fix 4 2·5: ~/.config, ~/.config/nod and the connection file, where each is there, this user's own and
 *  nobody else's to write (mode and ACL) — checked before ③ calls any nod (each reads that file, the
 *  connected-projects one as shell), on every way in. Absent is a first install: ① asks for the connection. The
 *  connection file's place (null when absent) when safe. */
async function connection(deps: Deps): Promise<{ ok: true; file: string | null } | Unsafe> {
  const got = await owned(deps, [[`${deps.home}/.config`, 'dir', true], [files(deps.home).dir, 'dir', true], [envPath(deps), 'file', true]])
  return got.ok ? { ok: true, file: print(deps, got.stats[2]) } : got
}
const STRANGE_ENV = '이 컴퓨터의 Nod 연결 파일이나 설정 폴더가 링크이거나 이 사용자만 쓰는 일반 파일·폴더가 아니라서 관리 에이전트를 켜지 않아요. ~/.config와 ~/.config/nod가 이 사용자의 일반 폴더, ~/.config/nod/agent.env가 이 사용자의 일반 파일(링크 아님)이고 다른 사용자가 쓸 수 없는지 확인한 뒤 「다시 확인」을 누르세요.'
const ENV_ACL = '이 컴퓨터의 Nod 연결 파일이나 설정 폴더에 다른 사용자에게 쓰기를 허용한 설정(접근 허용 목록)이 있거나 그것을 읽지 못해 관리 에이전트를 켜지 않아요. ~/.config, ~/.config/nod, ~/.config/nod/agent.env의 접근 허용 목록을 지워 이 사용자만 쓸 수 있게 한 뒤 「다시 확인」을 누르세요.'
/** fix 4 5: ① is not known either way, so the order line shows ① 「확인하지 못함」 (as `login-unknown`). */
const unknownConnection = (recorded: boolean, why: Unsafe): ManagerCard => ({ ...stop('이 컴퓨터의 Nod 연결을 확인할 수 없어 켜지 않습니다',
  [why.acl ? ACL_LINE : '~/.config와 ~/.config/nod가 이 사용자의 일반 폴더이고 ~/.config/nod/agent.env가 링크나 다른 종류가 아닌 이 사용자의 일반 파일(다른 사용자가 쓸 수 없음)일 때만 그 연결로 켭니다. 그 자리를 확인한 뒤 「다시 확인」을 누르세요.'], recorded), waitFor: 'login-unknown' })

/** The window on show now (Orca's own answer), or null. */
async function focused(deps: Deps): Promise<string | null> {
  try { const c = await deps.host.call('workspace.readContext'); return typeof c?.workspaceId === 'string' ? c.workspaceId : null } catch { return null }
}

/** fix 1/2 1·2, right before the record: the same window, the same repository in it, and the same Nod connection as
 *  step 0. Any change makes nothing. fix 2/2 A · fix 3 1 · fix 4 4: the slow reads come first — the server (nod), the
 *  window's repository (Orca's workspace list, git), the server again — so each gap is one call long (two slow
 *  remote facts cannot both be read last); the window and the connection file are read last, and the caller writes
 *  the record right after (no other wait). */
async function stillSame(deps: Deps, at: Shown, before: Connection, recorded: boolean): Promise<Out | null> {
  const statuses: (Status | null)[] = []
  const server = async () => {
    const status = await loginStatus(deps)
    statuses.push(status)
    return status && statusScreen(status)
  }
  const login = await server()
  if (login) return { screen: login }
  const origin = await originNow(deps, at.where.workspaceId)
  const again = await server()
  if (again) return { screen: again }
  const shownNow = await focused(deps)
  const file = await fingerprint(deps)
  if (shownNow !== at.where.workspaceId || origin === null || origin.toLowerCase() !== at.where.repo.toLowerCase()) return { moved: true }
  if (file !== before.file || !statuses.every(s => s?.connected === true && s.kind === before.status.kind && s.account === before.status.account)) {
    return { card: stop('이 컴퓨터의 Nod 연결이 바뀌었습니다', ['다른 창이나 터미널에서 이 컴퓨터의 연결을 바꿨습니다. 「다시 확인」을 누르면 지금 연결로 처음부터 다시 읽습니다.'], recorded) }
  }
  return null
}

async function turnOn(deps: Deps, input: ManagerInput, at: Shown, before: Connection): Promise<Out> {
  let mode = input.mode
  // 2. A record first: only settle decides from here (2.2), except a confirmed absence.
  let rec = await readRecord(deps)
  if (rec === 'bad') return { card: recordStop() }
  // fix 1/2 5: a confirmed absence is for the record its card was made from, and only while Orca never gave that
  // record's automation back. Any other (none, another attempt, seen) makes nothing: it reads as 「다시 확인」 does.
  if (mode === 'confirmNone' && (!rec || rec.attempt !== input.attempt || rec.seen)) mode = 'check'
  if (rec) {
    const settled = await settle(deps, rec, 1)
    if (mode !== 'confirmNone' || settled.r.kind !== 'maybe') return { card: await settledCard(deps, settled) }
    // 「있는지 모름」 only (never 「있음 확인됨」, 3-1): the whole list shows no such automation by any sign, compared with
    // the record settle answered (an id it found just now included).
    rec = settled.rec
    const list = await managerList(deps)
    if (!list.ok) return { card: listStop(list, true) }
    if (list.ours.length) return { card: await presentCard(deps, list.ours) }
    const kept = rec
    const seen = list.all.some(a => a.id === kept.id || (a.name === kept.sent.name && a.prompt === kept.sent.prompt))
    if (seen) return { card: await settledCard(deps, settled) }
    // fix 2/2 E: the record stays. Only the one write of this press's own record, right before its create, replaces it;
    // a stop before that leaves it for the next request to settle first.
  }
  const recorded = rec !== null
  // 3. The whole list again, under the lock.
  const list = await managerList(deps)
  if (!list.ok) return { card: listStop(list, recorded) }
  if (list.ours.length) return { card: await presentCard(deps, list.ours) }
  // 4~7.
  const ready = await prepare(deps, at, recorded)
  if (!('sent' in ready)) return ready
  // `check` ends here (3-2): it never makes or changes an automation.
  if (mode === 'check') return { card: offCard(true) }
  const orca = (await deps.which('orca'))!
  // fix 1/2 1·2: the window, its repository and this computer's connection are still those of step 0.
  const moved = await stillSame(deps, at, before, recorded)
  if (moved) return moved
  // 8. The record before the one create (it replaces a confirmed-absent attempt's record, fix 2/2 E).
  const made: ManagerRecord = { at: deps.now(), attempt: deps.random(), sent: ready.sent, id: null, shown: ready.shown }
  await writeRecord(deps, made)
  const s = ready.sent
  const r = await deps.run(orca, ['automations', 'create', '--name', s.name, '--trigger', s.trigger, '--prompt', s.prompt, '--provider', s.provider,
    '--workspace', s.workspace, '--precheck', s.precheck, '--precheck-timeout', String(s.timeout), `--extra-agent-args=${s.extraArgs}`, '--enabled', '--json', '--environment', 'local'])
  // 9. An id read back goes into the record at once; any other answer is 「있는지 모름」 and nothing is sent again.
  let v: any = null
  try { v = JSON.parse(r.stdout) } catch { v = null }
  const id = r.code === 0 && v?.ok === true && typeof v.result?.automation?.id === 'string' ? v.result.automation.id as string : null
  if (!id) return { card: await settledCard(deps, { r: { kind: 'maybe', ...(r.code > 0 && { code: r.code }) }, rec: made }) }
  const withId = { ...made, id }
  await writeRecord(deps, withId)
  // 10.
  return { card: await settledCard(deps, await settle(deps, withId, AFTER_CREATE_READS)) }
}

// ---------------------------------------------------------------------------------------------------------------
// Entry points.

/** ② done (design 2.1 2): connected, just done, or connecting with exactly this entrance's issue on the board. */
export function secondDone(s: Screen): boolean {
  return s.kind === 'connected' || s.kind === 'done' || (s.kind === 'resume' && s.issue?.onBoard === true && !s.locked)
}

/** The card for a screen the panel is about to show (opening, 「새로고침」, a ② press): reads only, and takes the lock
 *  only when a record is there (design 2.1 5·6). Never the server's release or roles. `known`: whether ① was read and
 *  connected (undefined: read it here first — fix 1/2 6: expired, refused, unreachable or a file problem is ① not done,
 *  whatever ② says). */
export async function withCard(deps: Deps, screen: Screen, known?: boolean): Promise<Screen> {
  if (screen.kind === 'login') return screen
  // fix 3 2 · fix 4 5: whatever ① was read as, ③ is not offered over a connection file or Nod folder that is not this
  // user's own (nor any nod called over it): the same check as a press.
  const conn = await connection(deps)
  if (!conn.ok) return { ...screen, manager: unknownConnection((await deps.lstat(files(deps.home).record)) !== null, conn) }
  if (known === undefined) {
    const status = await loginStatus(deps)
    // fix 2/2 G: not read (unreachable, a file problem) is told apart from expired or refused.
    if (status === null || status.connected === null) return { ...screen, manager: waitCard('login-unknown') }
    if (statusScreen(status)) return { ...screen, manager: waitCard('login') }
    known = true
  }
  if (known === false) return { ...screen, manager: waitCard('login-unknown') }
  if (!secondDone(screen)) return { ...screen, manager: waitCard('connect') }
  return { ...screen, manager: await openCard(deps) }
}

async function openCard(deps: Deps): Promise<ManagerCard> {
  const recorded = (await deps.lstat(files(deps.home).record)) !== null
  const place = await safePlace(deps)
  if (!place.ok) return placeStop(recorded, place)
  const rec = await readRecord(deps)
  if (rec === 'bad') return recordStop()
  if (rec) {
    return locked(deps, async () => {
      const again = await readRecord(deps)
      if (again === 'bad') return recordStop()
      if (again) return settledCard(deps, await settle(deps, again, 1))
      return listCard(deps)
    })
  }
  return listCard(deps)
}

async function listCard(deps: Deps): Promise<ManagerCard> {
  const list = await managerList(deps)
  if (!list.ok) return listStop(list)
  return list.ours.length ? presentCard(deps, list.ours) : offCard(false)
}

/** `connect.managerOn` (design 2.3). Step 0 reads this computer's connection, the window on show and its repository
 *  again, with nothing written (fix 1/2 1·2): a card from another window than the one on show now makes nothing and
 *  answers the screen on show. ②'s judgement and the root ③ makes for come from that one read of the window. */
export async function managerOn(deps: Deps, input: ManagerInput): Promise<Screen> {
  // The connection file first, ① after it: the last check reads them the other way round (fix 2/2 A·B). One that is
  // there but not this user's own plain file, or a Nod folder that is not, stops here, before any nod call, window
  // read or lock (fix 3 2 · fix 4 2).
  const conn = await connection(deps)
  if (!conn.ok) return { kind: 'login', step: 'file', message: conn.acl ? ENV_ACL : STRANGE_ENV, command: null }
  const file = conn.file
  const status = await loginStatus(deps)
  const login = status && statusScreen(status)
  if (login) return login
  if ((await focused(deps)) !== input.workspaceId) return withCard(deps, await open(deps, CHANGED), status !== null)
  // The screen's repository against what the window shows now: ②'s comparison, one function.
  const at = await stillShown(deps, input.workspaceId, input.repo)
  if ('kind' in at) return withCard(deps, at, status !== null)
  const screen = await openAt(deps, input.workspaceId, undefined, undefined, at)
  if (status === null || status.connected !== true || !secondDone(screen)) return withCard(deps, screen, status !== null)
  // fix 2/2 B: no connection file (absent at step 0) is no connection the plugin can hold the same.
  if (file === null) return { ...screen, manager: unknownConnection((await deps.lstat(files(deps.home).record)) !== null, { ok: false, acl: false }) }
  const before: Connection = { file, status }
  const out = await locked(deps, () => turnOn(deps, input, at, before))
  if ('moved' in out) return withCard(deps, await open(deps, CHANGED), true)
  if ('screen' in out) return out.screen
  return { ...screen, manager: 'card' in out ? out.card : out }
}
