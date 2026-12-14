// 「이 프로젝트 연결」 panel. It shows what the worker answers (src/connect.ts) and sends the person's choice back.
// No build step: Orca strips the types and compiles the JSX when the panel loads.
import {
  atom, Box, Button, Callout, Code, Heading, Input, KeyValue, Link, List, ListItem, plugin, RadioGroup, read, Row, Select, set, Spinner, Stack, Text, Textarea,
  type PanelContext
} from 'orca'
import { REQUEST_TIMEOUT, type Check, type LoginScreen, type LoginWait, type ManagerCard, type ManagerMode, type Memo, type OpenInput, type PressInput, type Screen, type Where } from './protocol'

const CHECKING = ['Nod 서버와 연결', '관리 에이전트', '이 창의 저장소', '앱의 프로젝트', 'GitHub 계정과 보드']
const NOTHING_YET = '아직 아무것도 등록하거나 만들지 않았습니다.'
/** Option values are positions, not names, so no app project name can be taken for 「여기에 없음」 (review 1 LOW). */
const NONE = 'none'
const pick = (i: number) => `c${i}`
/** Orca draws a RadioGroup only up to this many options (review 1 MED⑥); past it a Select is used. */
const RADIO_LIMIT = 50
/** Orca refuses a render past this many Select options (Orca 1.4.284 components reference, 「Limits」); past it a
 *  search box narrows the list (review 2 MED⑥). */
const SELECT_LIMIT = 500

const screen = atom<Screen | null>(null)
const busy = atom<'open' | 'press' | 'login' | 'manager' | null>(null)
/** #219: the ③ request running (its progress says what that mode does, fix 1/2 7). */
const managing = atom<ManagerMode | null>(null)
/** #221 screen 6: the Nod address typed for a first connection. */
const loginUrl = atom('')
const failure = atom<string | null>(null)
/** Screen 1-2 is open, and what is selected in it. */
const picking = atom(false)
const pickValue = atom('')
/** The app project the person picked on screen 1-2 (overrides the preselected one). */
const chosen = atom<string | null>(null)
const boardValue = atom('')
/** What the person typed to narrow a list longer than SELECT_LIMIT. */
const pickFilter = atom('')
const boardFilter = atom('')
const memoText = atom('')
/** Where the memo was loaded from: the issue, and its body exactly as read then (the worker edits only that body). */
const memoLoaded = atom<{ issue: string | null; number: number | null; text: string; body: string | null }>({ issue: null, number: null, text: '', body: null })
/** The last press. It carries the window, repository and name it was sent for, and is sent again only from a screen
 *  for those same three (`again`); another window, repository or reopening the panel forgets it (independent HIGH). */
const lastPress = atom<PressInput | null>(null)
/** The window and repository what is picked and written belongs to: 「workspace id|origin's repository name」. */
const place = atom<string | null>(null)
/** The window and origin's name a screen showed GitHub's name for (renamed): 「새로고침」 asks GitHub for the name
 *  again while the screens stay on that same window and origin, also after one that could not ask (review 12 MED).
 *  #219 fix 5 2: kept apart from the memo, also through screens of no window (①), and dropped only by a screen of
 *  another window or origin; every open (「다시 확인」 and the status read after a QR) sends it. */
const renamedAt = atom<OpenInput | null>(null)
/** Null when the screen names no window or no repository. A renamed repository keeps its origin's name (`origin`). */
function placeOf(s: Screen): string | null {
  const w = s as Partial<Where>
  return w.workspaceId && w.repo ? `${w.workspaceId}|${(w.origin ?? w.repo).toLowerCase()}` : null
}

function received(next: Screen): void {
  // What was picked or written belongs to the window and repository it was made on (review 1·2·3 MED⑤): every screen,
  // whatever its kind, is compared with the last one, and one for another window or repository, or for none, clears it.
  // A screen of the same window that could not read its repository (origin unreadable) shows no change: it keeps
  // them, and the next screen that names a repository decides. Nothing is sent from it (pressWith needs a repository).
  const w = next as Partial<Where>, was = read(place)
  const unsure = Boolean(w.workspaceId && !w.repo && was?.startsWith(`${w.workspaceId}|`))
  const now = unsure ? was : placeOf(next)
  if (now === null || now !== was) {
    set(chosen, null)
    set(pickValue, '')
    set(boardValue, '')
    set(pickFilter, '')
    set(boardFilter, '')
    set(memoText, '')
    set(memoLoaded, { issue: null, number: null, text: '', body: null })
    set(lastPress, null)
  }
  // fix 5 2: a screen of another window, or of another origin in this one, drops the GitHub-name check; one of no
  // window (①) or of this same place keeps it.
  const renamed = read(renamedAt)
  if (renamed && w.workspaceId && (w.workspaceId !== renamed.workspaceId || (now !== null && now !== `${renamed.workspaceId}|${renamed.origin.toLowerCase()}`))) set(renamedAt, null)
  if (w.workspaceId && w.origin) set(renamedAt, { workspaceId: w.workspaceId, origin: w.origin })
  set(place, now)
  set(screen, next)
  set(failure, null)
  if (next.kind === 'resume') {
    const loaded = { issue: next.issue?.id ?? null, number: next.issue?.number ?? null, text: next.memo, body: next.body }
    set(memoLoaded, loaded)
    set(memoText, next.memo)
  }
  if (next.kind === 'start') {
    set(picking, false)
    if (read(chosen) !== null && !next.candidates.includes(read(chosen)!)) set(chosen, null)
  }
  // A board picked before is kept only while the board list still has it (independent LOW).
  if (next.kind === 'boards' && !next.boards.some(b => String(b.number) === read(boardValue))) set(boardValue, '')
  if (next.kind === 'login' && next.step === 'qr') void follow(next.run)
}

/** #221 design 5.3 7: while a QR is on show, one wait after another until the login ends. A wait answered `null` (the
 *  login ended before, or is not this worker's) reads `nod login-status` directly, never another running login. */
let following: string | null = null
async function follow(run: string): Promise<void> {
  if (following === run) return
  following = run
  const showing = () => { const s = read(screen); return s?.kind === 'login' && s.step === 'qr' && s.run === run }
  let failures = 0
  try {
    while (showing()) {
      let r: LoginWait
      try { r = await plugin.request('connect.loginWait', { run }, { timeoutMs: REQUEST_TIMEOUT }); failures = 0 } catch {
        // A lost wait ends only that wait; the login goes on and the next wait picks it up.
        if (++failures >= 3) { set(failure, '연결을 기다리는 요청이 계속 끊겼습니다. 「다시 확인」을 누르세요.'); return }
        continue
      }
      if (!showing() || !r.done) continue
      if (r.screen) received(r.screen)
      else await ask('open', () => plugin.request('connect.status', read(renamedAt) ?? undefined, { timeoutMs: REQUEST_TIMEOUT }))
      return
    }
  } finally { if (following === run) following = null }
}

/** 「앱과 연결」: `url` is the address typed (screen 6) or the one the ended login used (6-c); none on 6-a. */
function login(url?: string): Promise<void> {
  return ask('login', () => plugin.request('connect.login', url === undefined ? {} : { url }, { timeoutMs: REQUEST_TIMEOUT }))
}

function failed(e: unknown): void {
  set(failure, (e as { code?: string })?.code === 'timeout' ? '시간 안에 끝나지 않았습니다. 다시 누르면 먼저 지금 상태를 읽고 이어 갑니다.'
    : e instanceof Error ? e.message : '요청을 끝내지 못했습니다. 다시 누르세요.')
}

async function ask(kind: 'open' | 'press' | 'login', work: () => Promise<Screen>): Promise<void> {
  set(busy, kind)
  try { received(await work()) } catch (e) { failed(e) } finally { set(busy, null) }
}

/** #219 ③: a card button. The worker reads the window again and answers its screen with the new card. */
async function manage(mode: ManagerMode): Promise<void> {
  const s = read(screen)
  if (!s || !('workspaceId' in s) || !s.workspaceId || !s.repo) return openPanel()
  set(busy, 'manager')
  set(managing, mode)
  // fix 1/2 5: the card's record goes back with the button, so a confirmed absence is for that record only.
  const attempt = s.manager?.attempt
  try {
    const next = await plugin.request('connect.managerOn', { workspaceId: s.workspaceId, repo: s.repo, mode, ...(attempt && { attempt }) }, { timeoutMs: REQUEST_TIMEOUT })
    received(next)
  } catch (e) { failed(e) } finally { set(busy, null); set(managing, null) }
}

/** Panel requests wait as long as Orca allows; the worker ends its commands when Orca stops waiting (review 1 MED⑦). */
const send = (input: PressInput) => ask('press', () => plugin.request('connect.press', input, { timeoutMs: REQUEST_TIMEOUT }))

function openPanel(): Promise<void> {
  set(lastPress, null)
  // From a screen that showed GitHub's name for a renamed origin, the check finds that repository's server row again by
  // GitHub's name; the worker uses this only while the window and its origin are still the same (fix 12 MED).
  const renamed = read(renamedAt) ?? undefined
  return ask('open', () => plugin.request('connect.open', renamed, { timeoutMs: REQUEST_TIMEOUT }))
}

function memo(): Memo {
  const loaded = read(memoLoaded), text = read(memoText)
  return { issue: loaded.issue, number: loaded.number, changed: text !== loaded.text, text, body: loaded.body }
}

function pressWith(input: Partial<PressInput>): Promise<void> {
  const s = read(screen)
  if (!s || !('workspaceId' in s) || !s.workspaceId || !s.repo) return openPanel()
  const sent: PressInput = { workspaceId: s.workspaceId, repo: s.repo, project: null, memo: memo(), ...input }
  set(lastPress, sent)
  return send(sent)
}

/** The last press, when the screen on show is for the same window, repository (GitHub's name or the origin's) and
 *  app project name it was sent for; null otherwise, and then nothing is sent again (independent HIGH). */
function again(s: Screen | null): PressInput | null {
  const last = read(lastPress)
  if (!last || !s || s.kind === 'start' || s.kind === 'connected') return null
  const w = s as Partial<Where>, repo = last.repo.toLowerCase()
  const same = w.workspaceId === last.workspaceId && s.project === last.project && (repo === w.repo?.toLowerCase() || repo === w.origin?.toLowerCase())
  return same ? last : null
}

/** 「새로고침」 / 「다시 확인」: the last press again, built on the screen on show; otherwise a new check (reads only). */
function retry(): Promise<void> {
  const s = read(screen), last = again(s)
  if (last && ((s?.kind === 'stop' && s.retry === 'press') || s?.kind === 'unknown')) return pressWith({ project: last.project, ...('board' in last && { board: last.board }), confirmMissing: false })
  return openPanel()
}

/** 「없음을 확인했습니다 · 새로 만들기」: only on top of the last press for this same screen. */
function confirmMissing(): Promise<void> {
  const last = again(read(screen))
  return last ? pressWith({ project: last.project, ...('board' in last && { board: last.board }), confirmMissing: true }) : openPanel()
}

export function setup(_ctx: PanelContext): void {
  void openPanel()
}

const clock = (ms: number | null) => { if (ms == null) return null; const d = new Date(ms); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}` }
const icon = (c: Check) => c.state === 'ok' ? 'check' : c.state === 'fail' ? 'error' : c.state === 'warn' ? 'warning' : 'more'
const stateText = (c: Check) => c.state === 'ok' ? (c.detail ?? '확인됨') : c.state === 'fail' ? '여기에서 멈춤' : c.state === 'warn' ? (c.detail ?? '확인 필요') : '아직 보지 않음'

function MemoField({ disabled }: { disabled?: boolean }) {
  return (
    <Textarea label="남길 말 (선택)" value={read(memoText)} rows={3} maxLength={2000} disabled={disabled}
      placeholder="관리 에이전트에게 남길 말이 있으면 적으세요" onChange={value => set(memoText, value)} />
  )
}

/** `pinned` options (「여기에 없음」) are always in the list, whatever is typed in the search box. */
type Option = { value: string; label: string; description?: string; disabled?: boolean; pinned?: boolean }
/** One choice among `options`: a RadioGroup, or a Select when Orca would not draw that many radio options. A Select
 *  is never handed more than SELECT_LIMIT options: past it a search box narrows the list, and the picked option and
 *  the pinned ones always stay in it. */
function Choice({ label, value, options, onChange, filter, onFilter }: { label: string; value: string; options: Option[]; onChange: (value: string) => void; filter: string; onFilter: (value: string) => void }) {
  if (options.length <= RADIO_LIMIT) return <RadioGroup label={label} value={value} onChange={onChange} options={options.map(({ pinned: _, ...o }) => o)} />
  const long = options.length > SELECT_LIMIT
  const q = long ? filter.trim().toLowerCase() : ''
  const keep = (o: Option) => o.pinned || o.value === value
  const matched = options.filter(o => !keep(o) && (!q || o.label.toLowerCase().includes(q)))
  const room = SELECT_LIMIT - options.filter(keep).length
  const head = new Set(matched.slice(0, room))
  const shown = options.filter(o => keep(o) || head.has(o))
  return (
    <Stack gap="xs">
      {long && <Input label="이름으로 찾기" type="search" value={filter} placeholder="이름 일부" onChange={onFilter} />}
      {matched.length > room && <Text muted size="xs">{`목록이 길어 앞 ${shown.length}개만 보입니다. 이름 일부를 적어 좁히세요.`}</Text>}
      <Select label={label} value={value} placeholder="고르세요" onChange={onChange}
        options={shown.map(o => ({ value: o.value, label: o.description ? `${o.label} (${o.description})` : o.label, ...(o.disabled && { disabled: true }) }))} />
    </Stack>
  )
}

function Start({ s }: { s: Extract<Screen, { kind: 'start' }> }) {
  const notice = s.notice && (
    <Callout tone="warning" title={s.notice.title}>
      <Text>{s.notice.todo}</Text>
      <Text muted size="xs">{NOTHING_YET}</Text>
    </Callout>
  )
  if (!s.candidates.length) {
    return (
      <Stack gap="sm">
        {notice}
        <Callout tone="warning" title="앱에 이 저장소를 붙일 프로젝트가 없습니다">
          <Text>폰의 Nod 「프로젝트」에서 이 프로젝트를 먼저 가져온 뒤(이미 만든 프로젝트면 그 이름을 확인한 뒤) 다시 누르세요.</Text>
        </Callout>
        {s.taken.map(t => <Text key={t.project} muted size="xs">{`「${t.project}」에는 이미 ${t.repo}가 붙어 있습니다`}</Text>)}
        <Text muted size="xs">{NOTHING_YET}</Text>
        <Row><Button variant="outline" icon="refresh" disabled={read(busy) !== null} onPress={openPanel}>새로고침</Button></Row>
      </Stack>
    )
  }
  const phoneHint = '이 창의 프로젝트가 목록에 없으면 폰의 Nod 「프로젝트」에서 먼저 가져온 뒤 「새로고침」을 누르세요.'
  if (read(picking)) {
    const value = read(pickValue)
    const picked = s.candidates.find((_, i) => pick(i) === value) ?? null
    return (
      <Stack gap="sm">
        <Choice label="붙일 앱 프로젝트" value={value} onChange={v => set(pickValue, v)} filter={read(pickFilter)} onFilter={v => set(pickFilter, v)}
          options={[...s.candidates.map((n, i) => ({ value: pick(i), label: n })),
            ...s.taken.map(t => ({ value: `t:${t.project}`, label: t.project, description: `이미 ${t.repo}이 붙어 있음`, disabled: true })),
            { value: NONE, label: '여기에 없음', pinned: true }]} />
        <Text muted size="xs">폰의 「프로젝트」 목록과, 아직 「프로젝트를 준비하고 있습니다」인 새 프로젝트가 보입니다.</Text>
        {value === NONE && <Callout tone="neutral" title="목록에 없으면"><Text>{phoneHint}</Text></Callout>}
        <Row gap="xs">
          <Button disabled={!picked} onPress={() => { set(chosen, picked); set(picking, false) }}>이 프로젝트로 고르기</Button>
          <Button variant="ghost" onPress={() => set(picking, false)}>취소</Button>
        </Row>
      </Stack>
    )
  }
  const name = read(chosen) ?? s.preselected
  const openPicker = () => { const i = name === null ? -1 : s.candidates.indexOf(name); set(pickValue, i < 0 ? '' : pick(i)); set(picking, true) }
  if (name) {
    return (
      <Stack gap="sm">
        {notice}
        <KeyValue items={[{ label: '붙일 앱 프로젝트', value: name }]} />
        {read(chosen) === null && <Text muted size="xs">(저장소 이름과 같아 미리 골랐습니다)</Text>}
        <Row><Button variant="ghost" size="sm" onPress={openPicker}>다른 프로젝트 고르기</Button></Row>
        <MemoField />
        <Button disabled={read(busy) !== null} onPress={() => pressWith({ project: name })}>{`「${name}」에 연결`}</Button>
      </Stack>
    )
  }
  const shown = s.candidates.slice(0, 3).join(', ') + (s.candidates.length > 3 ? ` 외 ${s.candidates.length - 3}개` : '')
  return (
    <Stack gap="sm">
      {notice}
      <KeyValue items={[{ label: '붙일 앱 프로젝트', value: '아직 고르지 않음' }]} />
      <Text>{`앱에서 붙일 수 있는 프로젝트: ${shown}`}</Text>
      <Row gap="xs">
        <Button variant="outline" onPress={openPicker}>앱 프로젝트 고르기</Button>
        <Button variant="ghost" icon="refresh" disabled={read(busy) !== null} onPress={openPanel}>새로고침</Button>
      </Row>
      <Text muted size="xs">{phoneHint}</Text>
      <MemoField />
      <Button disabled>연결</Button>
    </Stack>
  )
}

const ADDRESS = /^(https:\/\/[A-Za-z0-9.-]+(:[0-9]{1,5})?|http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:[0-9]{1,5})?)\/?$/
const CELL = 6
/** One QR row as runs of the same colour, with four light modules around (the quiet zone). */
export function qrRuns(qr: string[]): { dark: boolean; size: number }[][] {
  const width = (qr[0]?.length ?? 0) + 8, light = '0'.repeat(width)
  const rows = [...Array(4).fill(light), ...qr.map(r => '0000' + r + '0000'), ...Array(4).fill(light)]
  return rows.map(row => {
    const runs: { dark: boolean; size: number }[] = []
    for (const bit of row) {
      const dark = bit === '1', last = runs.at(-1)
      if (last && last.dark === dark) last.size++; else runs.push({ dark, size: 1 })
    }
    return runs
  })
}
/** The server's QR as boxes (an Image takes only the plugin's own files): every module CELL pixels. */
function Qr({ qr }: { qr: string[] }) {
  return (
    <Box background="card" radius="sm" width={(qr.length + 8) * CELL}>
      {qrRuns(qr).map((runs, r) => (
        <Box key={r} direction="row" height={CELL}>
          {runs.map((run, i) => <Box key={i} width={run.size * CELL} height={CELL} background={run.dark ? 'neutral' : 'card'} />)}
        </Box>
      ))}
    </Box>
  )
}
const hm = (ms: number) => new Date(ms).toLocaleTimeString('ko-KR', { hour: 'numeric', minute: '2-digit' })
const hms = (ms: number) => new Date(ms).toLocaleTimeString('ko-KR', { hour: 'numeric', minute: '2-digit', second: '2-digit' })
const ymd = (ms: number) => new Date(ms).toLocaleDateString('ko-KR', { year: 'numeric', month: 'long', day: 'numeric' })
const NOTE = '휴대폰에서 이미 「연결」을 눌렀다면 목록에 이 컴퓨터 줄이 「아직 쓰지 않음」으로 남을 수 있어요(쓰이지 않고 90일 뒤 사라져요). 남아 있는 동안 휴대폰은 컴퓨터가 연결된 것으로 봐서 「컴퓨터 연결」 카드가 나오지 않아요. 새 프로젝트는 그 줄과 상관없이 지금처럼 관리 에이전트의 준비 보고가 아직 유효하면 남는 자리에 저장할 수 있어요.'

/** #221 screens 6~6-d. Never a --replace and never the file: what to change is the person's, in a terminal. */
function Login({ s }: { s: LoginScreen }) {
  const start = <Button disabled={read(busy) !== null} onPress={() => login()}>앱과 연결</Button>
  switch (s.step) {
    case 'address': {
      const url = read(loginUrl), ok = ADDRESS.test(url.trim())
      return (
        <Stack gap="sm">
          <Callout tone="neutral" title="먼저 이 컴퓨터를 휴대폰 Nod에 연결하세요">
            <Text>휴대폰 Nod 「컴퓨터 연결」 화면의 「주소 복사」로 받은 주소를 넣으세요.</Text>
          </Callout>
          <Input label="Nod 주소" type="text" value={url} placeholder="https://" onChange={v => set(loginUrl, v)} />
          {(s.error || (url.trim() && !ok)) && <Text tone="danger" size="xs">{s.error ?? 'Nod 주소는 https://로 시작하는 주소만 받아요(경로·계정 정보 없이).'}</Text>}
          <Button disabled={!ok || read(busy) !== null} onPress={() => login(url.trim())}>앱과 연결</Button>
        </Stack>
      )
    }
    case 'again':
      return (
        <Stack gap="sm">
          <Callout tone="warning" title={s.reason === 'expired' ? '연결이 만료됐어요 — 다시 연결하세요' : '연결이 끊겼어요 — 다시 연결하세요'}>
            <Text>{(s.reason === 'expired' ? '연결한 지 90일이 지났어요. ' : '') + '다시 연결하면 이어서 「이 프로젝트 연결」을 할 수 있어요.'}</Text>
          </Callout>
          {start}
        </Stack>
      )
    case 'qr':
      return (
        <Stack gap="sm">
          <Text>휴대폰 Nod로 QR을 읽으세요</Text>
          <Qr qr={s.qr} />
          <Heading level={3}>{s.user_code}</Heading>
          <Text muted size="xs">{`${s.origin} 에 연결 · 10분 안에 · 기다리는 중 (${hm(s.expires_at)}까지)`}</Text>
        </Stack>
      )
    case 'connected':
      return (
        <Stack gap="sm">
          <Callout tone="success" title={`연결됨 — ${s.account ?? '예전 방식(공용 값)'}`}>
            {s.connected_at !== undefined && s.until !== undefined && <Text>{`${hms(s.connected_at * 1000)} 연결 · ${ymd(s.until * 1000)}까지`}</Text>}
            <Text>이제 이 창의 저장소를 앱 프로젝트에 붙일 수 있어요.</Text>
          </Callout>
          <Button onPress={openPanel}>이 프로젝트 연결로</Button>
        </Stack>
      )
    case 'ended':
      return (
        <Stack gap="sm">
          <Callout tone="warning" title={s.title}>
            {s.note && <Text size="xs">{NOTE}</Text>}
            <Text size="xs">아래 버튼은 방금 연결하던 주소로 다시 시작해요.</Text>
          </Callout>
          <Button disabled={read(busy) !== null} onPress={() => login(s.url)}>앱과 연결</Button>
        </Stack>
      )
    case 'busy':
      return (
        <Stack gap="sm">
          <Callout tone="warning" title={`다른 주소(${s.origin})로 연결하는 중이에요`}>
            <Text>그 연결이 끝나거나 10분이 지난 뒤 다시 누르세요.</Text>
            <Text muted size="xs">{`(이 패널의 주소: ${s.url})`}</Text>
          </Callout>
          <Button disabled={read(busy) !== null} onPress={() => login(s.url)}>앱과 연결</Button>
        </Stack>
      )
    case 'check':
      return (
        <Stack gap="sm">
          <Callout tone="danger" title="Nod 서버에서 연결을 확인하지 못했어요"><Text>인터넷 연결을 확인하고 다시 확인을 누르세요.</Text></Callout>
          <Button icon="refresh" disabled={read(busy) !== null} onPress={openPanel}>다시 확인</Button>
        </Stack>
      )
    case 'file':
      return (
        <Stack gap="sm">
          <Callout tone="danger" title={s.message.split(/(?<=요[.)]?)\s/)[0]}><Text>{s.message}</Text></Callout>
          {s.command && <><Text size="xs">터미널에서:</Text><Code block>{s.command}</Code></>}
          <Button variant="outline" icon="refresh" disabled={read(busy) !== null} onPress={openPanel}>다시 확인</Button>
        </Stack>
      )
  }
}

// ---------------------------------------------------------------------------------------------------------------
// #219: the order line ①②③ (J7) and the card of ③ (design 2.5, 시안 1-1~1-7).

type Step = { title: string; description?: string; icon: 'check' | 'more' | 'error' | 'warning' }
function steps(s: Screen): Step[] {
  const c = s.manager
  if (s.kind === 'login') {
    return [{ title: '① 앱과 연결', description: '지금 단계', icon: 'more' }, { title: '② 이 프로젝트 연결', icon: 'more' }, { title: '③ 관리 에이전트 켜기', description: '①②가 끝나면', icon: 'more' }]
  }
  const unknown = c?.waitFor === 'login-unknown'
  // fix 1/2 6: ① expired, refused, unreachable or a file problem (read by the worker for a ② answer).
  const loginWait = c?.waitFor === 'login'
  const second = c !== undefined && c.state !== 'wait'
  const secondText = s.kind === 'connected' ? `「${s.project}」로 연결됨` : s.kind === 'done' ? `연결 일감 #${s.issue.number}가 보드에 있음`
    : s.kind === 'resume' && s.issue ? `연결 일감 #${s.issue.number}가 보드에 있음 · 관리 에이전트가 이어 갑니다` : '끝남'
  const third: Step = !c ? { title: '③ 관리 에이전트 켜기', description: '②가 끝나면 여기서 켭니다', icon: 'more' }
    : c.state === 'wait' ? { title: '③ 관리 에이전트 켜기', description: c.title, icon: 'more' }
    : c.state === 'off' ? { title: '③ 관리 에이전트 켜기', description: '아직 켜지 않음', icon: 'more' }
    : c.state === 'on' || c.state === 'made' ? { title: '③ 관리 에이전트 켜기', description: '켜져 있음', icon: 'check' }
    : { title: '③ 관리 에이전트 켜기', description: c.title, icon: 'warning' }
  return [
    unknown ? { title: '① 앱과 연결', description: '확인하지 못함', icon: 'error' } : loginWait ? { title: '① 앱과 연결', description: '다시 연결이 필요함', icon: 'warning' }
      : { title: '① 앱과 연결', description: '연결됨', icon: 'check' },
    unknown || loginWait ? { title: '② 이 프로젝트 연결', description: '지금 화면 그대로', icon: 'more' }
      : second ? { title: '② 이 프로젝트 연결', description: secondText, icon: 'check' } : { title: '② 이 프로젝트 연결', description: '지금 단계', icon: 'more' },
    third,
  ]
}
function Steps({ s }: { s: Screen }) {
  return <List label="순서">{steps(s).map(x => <ListItem key={x.title} title={x.title} icon={x.icon} {...(x.description && { description: x.description })} />)}</List>
}

const MANAGER_BUTTON: Record<ManagerMode, string> = { press: '관리 에이전트 켜기', check: '다시 확인', confirmNone: '없음을 확인했습니다 · 다시 만들기' }
/** 1-2: one request, so the steps are what it does, not how far it got. 「다시 확인」 makes nothing (fix 1/2 7). */
const MANAGER_WORK = ['Nod 서버에서 절차 받기', '폰에서 고른 모델 읽기', '이 저장소의 작업 공간 확인', 'Orca 자동화 만들기', '다시 읽어 보낸 값과 같은지 확인']
const CHECK_WORK = ['Orca 자동화 다시 읽기', 'Nod 서버에서 절차 받기', '폰에서 고른 모델 읽기', '이 저장소의 작업 공간 확인']

function Manager({ c }: { c: ManagerCard }) {
  if (read(busy) === 'manager') {
    const checking = read(managing) === 'check'
    return (
      <Stack gap="sm">
        <Spinner label={checking ? '다시 확인하고 있습니다' : '관리 에이전트를 켜고 있습니다'} />
        <List label="하는 일">{(checking ? CHECK_WORK : MANAGER_WORK).map(label => <ListItem key={label} title={label} icon="more" />)}</List>
      </Stack>
    )
  }
  // A wait shows nothing of its own except ① not read (fix 2/2 G), which can be read again from here.
  if (c.state === 'wait' && !c.buttons.length) return null
  return (
    <Stack gap="sm">
      <Callout tone={c.tone} title={c.title}>{c.lines.map(l => <Text key={l}>{l}</Text>)}</Callout>
      {c.items && c.items.length > 0 && <KeyValue items={c.items} />}
      {c.notes.map(n => <Text key={n} muted size="xs">{n}</Text>)}
      {c.buttons.length > 0 && (
        <Row gap="xs">
          {c.buttons.map(b => (
            <Button key={b} disabled={read(busy) !== null} onPress={() => manage(b)}
              {...(b === 'check' ? { variant: 'outline' as const, icon: 'refresh' } : b === 'confirmNone' ? { variant: 'outline' as const } : {})}>{MANAGER_BUTTON[b]}</Button>
          ))}
        </Row>
      )}
    </Stack>
  )
}

function Body() {
  const s = read(screen)
  const working = read(busy)
  if (working === 'open') return <Spinner label="읽고 있습니다" />
  if (working === 'login') return <Spinner label="연결을 시작하고 있습니다" />
  if (working && working !== 'manager') {
    return (
      <Stack gap="sm">
        <Spinner label="점검하고 있습니다" />
        <List label="점검">{CHECKING.map(label => <ListItem key={label} title={label} icon="more" />)}</List>
      </Stack>
    )
  }
  if (!s) return null
  switch (s.kind) {
    case 'login': return <Login s={s} />
    case 'start': return <Start s={s} />
    case 'connected':
      return (
        <Stack gap="sm">
          {s.notice && <Callout tone="warning" title={s.notice.title}><Text>{s.notice.todo}</Text></Callout>}
          <Callout tone="success" title={`이 저장소는 이미 「${s.project}」으로 Nod에 연결되어 있습니다`}>
            <Text>더 할 일이 없습니다.</Text>
          </Callout>
        </Stack>
      )
    case 'resume':
      return (
        <Stack gap="sm">
          {s.notice && <Callout tone="warning" title={s.notice.title}><Text>{s.notice.todo}</Text></Callout>}
          <KeyValue items={[{ label: '앱 프로젝트', value: s.project }, { label: 'Nod 서버', value: '연결 중' }, { label: '보드', value: `#${s.board}` }]} />
          <Text>{s.status}</Text>
          {s.issue && <Link href={s.issue.url}>{`연결 일감 #${s.issue.number} 보기`}</Link>}
          <MemoField disabled={s.locked} />
          <Button onPress={() => pressWith({ project: s.project })}>이어서 연결</Button>
        </Stack>
      )
    case 'boards': {
      const value = read(boardValue)
      return (
        <Stack gap="sm">
          {s.notes.map(n => <Text key={n}>{n}</Text>)}
          <Choice label="연결 일감을 올릴 보드" value={value} onChange={v => set(boardValue, v)} filter={read(boardFilter)} onFilter={v => set(boardFilter, v)}
            options={s.boards.map(b => ({ value: String(b.number), label: `#${b.number} ${b.title}`, ...(b.issues ? { description: `이 저장소 이슈 ${b.issues}개` } : {}) }))} />
          <Button disabled={!value} onPress={() => pressWith({ project: s.project, board: Number(value) })}>이 보드로 연결</Button>
        </Stack>
      )
    }
    case 'stop':
      return (
        <Stack gap="sm">
          {s.checks.length > 0 && <List label="점검">{s.checks.map(c => <ListItem key={c.label} title={c.label} description={stateText(c)} icon={icon(c)} />)}</List>}
          <Callout tone="danger" title={s.title}><Text>{s.todo}</Text></Callout>
          {s.notes.map(n => <Text key={n} muted size="xs">{n}</Text>)}
          {s.retry !== 'none' && <Row><Button variant="outline" icon="refresh" onPress={retry}>새로고침</Button></Row>}
        </Stack>
      )
    case 'unknown':
      return (
        <Stack gap="sm">
          <Callout tone="warning" title={s.title}><Text>{s.todo}</Text></Callout>
          {s.notes.map(n => <Text key={n} muted size="xs">{n}</Text>)}
          <Row gap="xs">
            <Button icon="refresh" onPress={retry}>다시 확인</Button>
            {s.allowCreate && <Button variant="outline" onPress={confirmMissing}>없음을 확인했습니다 · 새로 만들기</Button>}
          </Row>
        </Stack>
      )
    case 'done': {
      const next = clock(s.nextRunAt)
      return (
        <Stack gap="sm">
          <Callout tone="success" title={s.taken ? '관리 에이전트가 이 연결 일감을 이미 맡았습니다' : s.first ? '연결 일감을 만들어 보드에 올렸습니다' : '연결 일감이 이미 보드에 있습니다'}>
            {!s.taken && next && <Text>{`다음 예약 점검은 ${next}입니다. 관리 에이전트는 예약 점검 때 이 일감을 찾고, 먼저 하던 일이 있으면 그 일이 끝난 뒤 설정을 시작합니다. 폰으로 질문이 갈 수 있습니다.`}</Text>}
          </Callout>
          <KeyValue items={[{ label: '저장소', value: s.repo }, { label: '보드', value: `${s.board.owner}의 #${s.board.number} ${s.board.title}` },
            { label: 'Nod 서버', value: '연결 중' }, { label: '앱 프로젝트', value: s.project }]} />
          {!s.taken && <Text muted size="xs">다시 읽어 확인함: 서버 등록 1개 · 연결 일감 1개 · 보드 항목 1개</Text>}
          {s.notes.map(n => <Text key={n} muted size="xs">{n}</Text>)}
          <Link href={s.issue.url}>{`연결 일감 #${s.issue.number} 보기`}</Link>
        </Stack>
      )
    }
  }
}

export default function Panel() {
  const s = read(screen)
  const where = s && 'repo' in s && s.repo ? [{ label: '작업 폴더', value: s.workspaceName ?? '' }, { label: '저장소', value: s.repo }] : []
  const error = read(failure)
  return (
    <Stack gap="md">
      <Heading>이 프로젝트 연결</Heading>
      {where.length > 0 && <KeyValue items={where} />}
      {error && (
        <Callout tone="danger" title="요청을 끝내지 못했습니다">
          <Text>{error}</Text>
          {!read(busy) && !s && <Row><Button variant="outline" icon="refresh" onPress={retry}>새로고침</Button></Row>}
          {/* #221: a QR whose waits or status read failed keeps a way on (independent review HIGH): 1번 길 again. */}
          {!read(busy) && s?.kind === 'login' && s.step === 'qr' && <Row><Button variant="outline" icon="refresh" onPress={openPanel}>다시 확인</Button></Row>}
        </Callout>
      )}
      {s && read(busy) !== 'open' && <Steps s={s} />}
      <Body />
      {s?.manager && read(busy) !== 'open' && read(busy) !== 'press' && <Manager c={s.manager} />}
    </Stack>
  )
}
