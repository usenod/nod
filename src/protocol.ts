// The panel <-> worker contract, declared once: src/panel.tsx and src/worker.ts both read it.

/** One row of the check list the panel shows. */
export type Check = { label: string; state: 'ok' | 'fail' | 'warn' | 'skip'; detail?: string }

/** What the person wrote for the connection issue. `issue` is the GitHub id of the issue the text was loaded from
 *  (null on a new connection), `number` its number, `changed` whether the person edited what was loaded, `body` that
 *  issue's whole body exactly as it was when the text was loaded from it. `number` is remembered by the worker (never
 *  made over). The worker edits the issue, or puts it on the board, only while its body read right before is still
 *  exactly `body` (or what the worker itself last wrote to it); absent, it does neither. */
export type Memo = { issue: string | null; number: number | null; changed: boolean; text: string; body?: string | null }

/** A press: the workspace and repository the panel showed, the app project picked (null when none is picked yet),
 *  the board picked on the board screen, and whether the person confirmed a lost issue does not exist. */
export type PressInput = {
  workspaceId: string
  repo: string
  project: string | null
  memo: Memo
  board?: number | null
  confirmMissing?: boolean
}

export type Notice = { title: string; todo: string }

/** 「새로고침」 from a screen that showed GitHub's name for a renamed repository: that screen's window and origin name.
 *  The worker uses it only while this window's origin is still that name, and asks GitHub for the name again. */
export type OpenInput = { workspaceId: string; origin: string }

/** How long the panel waits for one request: Orca's most (PluginRequestOptions, at most 120000). The worker ends its
 *  commands when the request's signal aborts, so a press stops writing once the panel stops waiting. */
export const REQUEST_TIMEOUT = 120_000
/** `origin`: the origin's name for the repository when GitHub names it otherwise (renamed); `repo` is GitHub's name. */
export type Where = { workspaceId: string; workspaceName: string; repo: string; origin?: string }

/** A screen of the panel and, on every screen of 「이 프로젝트 연결」, the card of step ③ (#219) below it. */
export type Screen = Shown & { manager?: ManagerCard }

type Shown =
  /** Screens 1 (a preselected candidate), 1-3 (none picked) and 3-4 (no candidate): the panel tells them apart. */
  | (Where & { kind: 'start'; candidates: string[]; preselected: string | null; taken: { project: string; repo: string }[]; notice?: Notice })
  /** The repository is connected already: nothing to do. `notice`: the window shown changed (#219 ③). */
  | (Where & { kind: 'connected'; project: string; notice?: Notice })
  /** Screens 7 / 7-2: the server has this repository as connecting. `locked` keeps the memo field closed. `body` is
   *  the issue body `memo` was read from, exactly (null when there is no issue); the panel sends it back in Memo. */
  | (Where & { kind: 'resume'; project: string; board: number; status: string; issue: { id: string | null; number: number; url: string; onBoard: boolean } | null;
      memo: string; body: string | null; locked: boolean; notice?: Notice })
  /** Screen 4: pick the board. */
  | (Where & { kind: 'boards'; project: string; boards: { number: number; title: string; issues: number }[]; notes: string[]; notice?: Notice })
  /** Screens 3, 3-2, 3-3: a check failed or a reason to stop was found. `retry` is what 「새로고침」 sends. */
  | (Partial<Where> & { kind: 'stop'; project: string | null; checks: Check[]; title: string; todo: string; notes: string[]; retry: 'open' | 'press' | 'none' })
  /** Screens 8 / 8-2: the result of a write is not known yet. `allowCreate` shows 「없음을 확인했습니다 · 새로 만들기」. */
  | (Where & { kind: 'unknown'; project: string; title: string; todo: string; notes: string[]; allowCreate: boolean })
  /** Screens 5 / 6 (and 6 with `taken`: the manager agent has started the issue already). */
  | (Where & { kind: 'done'; project: string; first: boolean; taken: boolean; board: { owner: string; number: number; title: string };
      issue: { number: number; url: string }; nextRunAt: number | null; notes: string[] })
  /** #221: this computer is not connected to the app (yet, any more, or cannot tell). */
  | LoginScreen

/** #221 「앱과 연결」 screens (design 5.3, 화면 6~6-d), decided by the worker from `nod login` / `nod login-status`.
 *  They name no window or project (the computer's connection is for all of them). */
type Unplaced = Partial<Where> & { project?: null }
export type LoginScreen = Unplaced & (
  /** 6: no connection yet — the Nod address to start with (`error`: an address the rule refused). */
  | { kind: 'login'; step: 'address'; error?: string }
  /** 6-a: the connection expired or was cut on the phone; the stored address is used. */
  | { kind: 'login'; step: 'again'; reason: 'expired' | 'refused' }
  /** 6-b left: the QR of the login running on this computer, and where it connects to. */
  | { kind: 'login'; step: 'qr'; run: string; qr: string[]; user_code: string; origin: string; expires_at: number }
  /** 6-b right: connected (account null for the shared value). */
  | { kind: 'login'; step: 'connected'; account: string | null; connected_at?: number; until?: number }
  /** 6-c left: the login ended before saving; 「앱과 연결」 starts again at `url`, the address it used. */
  | { kind: 'login'; step: 'ended'; title: string; note: boolean; url: string }
  /** 6-c right: another panel is connecting to another address. */
  | { kind: 'login'; step: 'busy'; origin: string; url: string }
  /** 6-d left: the server could not tell; 「다시 확인」 opens the panel again. */
  | { kind: 'login'; step: 'check' }
  /** 6-d right: the computer's sentence and the terminal command in it. */
  | { kind: 'login'; step: 'file'; message: string; command: string | null })
export type LoginWait = { done: false } | { done: true; screen: LoginScreen | null }

/** #219 ③ 「관리 에이전트 켜기」: `press` (켜기), `check` (every 「다시 확인」: never makes or changes an automation;
 *  it may tidy this computer's lock and record and keep the release it received) and `confirmNone` (「없음을 확인했습니다
 *  · 다시 만들기」). `repo` is the repository of the screen the card was on. `attempt`: the record the card was made
 *  from (`ManagerCard.attempt`); a confirmNone for any other record, or none, makes nothing. */
export type ManagerMode = 'press' | 'check' | 'confirmNone'
export type ManagerInput = { workspaceId: string; repo: string; mode: ManagerMode; attempt?: string }
/** The card of step ③, decided by the worker from what it read now (design 2.1·2.5). `state` names the screen of the
 *  design: wait 1-7 (no button) · off 1-1 · on 1-3 · made 1-4 · disabled 1-6 라 · stop 1-5 가 and the other stops ·
 *  unknown 1-6 나 (`buttons` with confirmNone) and 1-6 나′ (check only) · mismatch 1-6 다 · busy (another window). */
export type ManagerCard = {
  state: 'wait' | 'off' | 'on' | 'made' | 'disabled' | 'stop' | 'unknown' | 'mismatch' | 'busy'
  tone: 'neutral' | 'success' | 'warning' | 'danger'
  title: string
  lines: string[]
  items?: { label: string; value: string }[]
  notes: string[]
  buttons: ManagerMode[]
  /** wait: what is not done yet — ①(`login`), ① could not be read (`login-unknown`), or ②(`connect`). Also the stop of
   *  a connection file ③ will not use (`login-unknown`, fix 4 5): ① is not known either way. */
  waitFor?: 'login' | 'login-unknown' | 'connect'
  /** The record (one press's attempt) a 「없음을 확인했습니다」 card was made from; sent back with that button. */
  attempt?: string
}

declare module 'orca' {
  interface PluginRequests {
    /** Reads only: what the panel shows when it opens (or 「새로고침」 before a project is picked). */
    'connect.open': { input: OpenInput | undefined; output: Screen }
    /** Checks, then connects the picked app project; stops before the first write when anything is wrong. */
    'connect.press': { input: PressInput; output: Screen }
    /** #221 `nod login-status` directly (no running-login branch), then as connect.open when connected (its input too). */
    'connect.status': { input: OpenInput | undefined; output: Screen }
    /** #221 「앱과 연결」: the running login's QR, or a new `nod login --json --via Orca [--url]`. */
    'connect.login': { input: { url?: string }; output: LoginScreen }
    /** #221 up to 25 seconds for the running login `run` to end. */
    'connect.loginWait': { input: { run: string }; output: LoginWait }
    /** #219 ③: reads this window's state again, then (under this computer's lock) turns the manager agent on, checks
     *  again, or makes it again after a confirmed absence. The screen it answers carries the new ③ card. */
    'connect.managerOn': { input: ManagerInput; output: Screen }
  }
}
