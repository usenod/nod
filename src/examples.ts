// Example screens (example data only) for `orca plugin check` (src/panel.check.ts) and the panel tests.
import type { Check, ManagerCard, Screen } from './protocol'

const where = { workspaceId: 'ws1', workspaceName: 'sampleapp', repo: 'example/sampleapp' }
const ok = (label: string, detail?: string): Check => ({ label, state: 'ok', ...(detail && { detail }) })
const rest = (from: number, failing: boolean): Check[] =>
  ['Nod 서버와 연결', '관리 에이전트', '이 창의 저장소', '앱의 프로젝트', 'GitHub 계정과 보드'].slice(from).map((label, i) => ({ label, state: failing && i === 0 ? 'fail' : 'skip' }))
const done = { ...where, kind: 'done' as const, project: 'sampleapp', first: true, taken: false, board: { owner: 'example-user', number: 1, title: 'SampleApp 로드맵' },
  issue: { number: 272, url: 'https://github.com/example/sampleapp/issues/272' }, nextRunAt: Date.UTC(2026, 10, 27, 10, 21), notes: [] }
// #219 ③ cards (시안 1-1~1-7), with the worker's wording (src/manager-on.ts). Names, times and counts are examples.
const NOTHING_MADE = '아직 아무것도 만들지 않았습니다.'
const card = (c: Pick<ManagerCard, 'state' | 'title'> & Partial<ManagerCard>): ManagerCard => ({ tone: 'neutral', lines: [], notes: [], buttons: ['check'], ...c })
export const cards = {
  off: card({ state: 'off', title: '③ 관리 에이전트 켜기', buttons: ['press'], notes: [NOTHING_MADE],
    lines: ['관리 에이전트가 이 컴퓨터에서 1분마다 보드를 점검하고 일을 맡도록, Orca 「자동화」에 예약 실행을 하나 만듭니다.', '절차는 Nod 서버에서 받고, 모델은 폰 「설정」에서 고른 관리 에이전트 모델을 씁니다.'] }),
  on: card({ state: 'on', tone: 'success', title: '관리 에이전트가 켜져 있습니다', buttons: [],
    lines: ['Orca 자동화 「관리 예약(예시)」 · 다음 예약 08:39', '이 컴퓨터에 이미 있는 관리 예약 실행을 찾았습니다. 새로 만들지 않았습니다. 마지막 정상 점검 08:38.'], notes: ['꺼진 관리 예약 실행 2개도 있습니다(그대로 둡니다).'] }),
  made: card({ state: 'made', tone: 'success', title: '관리 에이전트를 켰습니다', lines: ['Orca 자동화 「Nod 관리 에이전트」 · 1분마다 · 다음 예약 08:47'],
    items: [{ label: '모델', value: 'claude · claude-opus-5-5 · high' }, { label: '절차', value: 'Nod 서버에서 받은 판' }, { label: '작업 위치', value: 'sampleapp (저장소 루트)' }],
    notes: ['만든 예약 실행을 다시 읽어 보낸 값(절차·사전 검사·모델·작업 위치·주기)과 같음을 확인했습니다.', '첫 점검 기록이 아직 없습니다. 08:47 뒤 「다시 확인」을 누르면 다시 읽어, 기록이 있으면 보입니다.'] }),
  noRelease: card({ state: 'stop', tone: 'warning', title: 'Nod 서버에 관리 절차가 아직 없습니다', notes: [`${NOTHING_MADE} 마지막 확인 08:41.`],
    lines: ['서버의 답: 「이 계정에 정해진 관리 절차 판이 없습니다.」', 'Nod 쪽에서 절차를 올린 뒤 「다시 확인」을 누르세요. 다시 확인은 서버에서 절차를 다시 받아 볼 뿐 만들지 않습니다.'] }),
  received: card({ state: 'off', title: '③ 관리 에이전트 켜기', buttons: ['press'], notes: [NOTHING_MADE], lines: ['Nod 서버에서 절차를 받았습니다. 누르면 Orca 「자동화」에 예약 실행을 하나 만듭니다.'] }),
  refused: card({ state: 'stop', tone: 'danger', title: 'Nod 서버가 이 컴퓨터의 연결을 거절했습니다', notes: [NOTHING_MADE],
    lines: ['휴대폰 Nod에서 이 컴퓨터를 다시 연결하세요(「앱과 연결」). 「다시 확인」은 연결 상태부터 다시 읽습니다.'] }),
  maybe: card({ state: 'unknown', tone: 'warning', title: '켰는지 확인하지 못했습니다', buttons: ['check', 'confirmNone'], attempt: 'attempt-example',
    lines: ['orca automations create 종료 코드 1.', 'Orca 「자동화」에서 「Nod 관리 에이전트」가 있는지 보세요. 이 화면은 스스로 다시 만들지 않습니다.'],
    notes: ['「다시 확인」은 자동화를 만들거나 고치지 않고 다시 읽습니다. 「없음을 확인했습니다」는 Orca 자동화 목록에 정말 없을 때만 다시 만듭니다.'] }),
  present: card({ state: 'unknown', tone: 'warning', title: '켰는지 확인하지 못했습니다',
    lines: ['Orca가 ID로는 있다고 답했지만 목록에 아직 보이지 않습니다.', '잠시 뒤 「다시 확인」을 누르세요. 이미 있으므로 다시 만들지 않습니다.'] }),
  mismatch: card({ state: 'mismatch', tone: 'danger', title: '만든 예약 실행의 값이 보낸 값과 다릅니다',
    lines: ['다른 칸: 사전 검사', 'Orca 「자동화」에서 「Nod 관리 에이전트」의 값을 고친 뒤(지우지 마세요) 「다시 확인」을 누르세요. 플러그인은 고치거나 지우지 않습니다.'],
    notes: ['Orca에서 지웠다면 이 화면에서는 다시 켤 수 없습니다. ~/.config/nod/manager-on.json을 지운 뒤 「다시 확인」을 누르세요.'] }),
  disabled: card({ state: 'disabled', tone: 'warning', title: '관리 에이전트가 꺼져 있습니다',
    lines: ['Orca 「자동화」에서 관리 예약 실행을 켠 뒤 「다시 확인」을 누르세요. 이미 있으므로 두 번째 것을 만들지 않습니다.'] }),
  effort: card({ state: 'stop', tone: 'danger', title: '이 Orca로는 고른 모델 설정으로 켤 수 없습니다',
    lines: ['claude · ultra', '폰 「설정」에서 관리 에이전트의 생각 깊이를 바꾼 뒤 다시 누르세요.'],
    notes: [NOTHING_MADE, '「다시 확인」은 폰의 모델 설정까지 다시 읽습니다. 바꾸지 않았으면 이 화면이 그대로 남고, 바꿨으면 이어서 작업 위치까지 확인해 모두 맞을 때 켜기 버튼이 나옵니다.'] }),
  busy: card({ state: 'busy', tone: 'warning', title: '다른 창에서 관리 에이전트를 켜고 있습니다', lines: ['끝난 뒤 「다시 확인」을 누르세요.'] }),
  waitConnect: card({ state: 'wait', title: '②가 끝나면 여기서 켭니다', buttons: [], waitFor: 'connect' }),
  waitUnknown: card({ state: 'wait', tone: 'warning', title: '① 연결을 확인하지 못해 아직 켜지 않습니다', waitFor: 'login-unknown',
    lines: ['이 컴퓨터의 Nod 연결 상태를 지금 읽지 못했습니다. 인터넷 연결을 확인한 뒤 「다시 확인」을 누르면 ①부터 다시 읽습니다.'] }),
} satisfies Record<string, ManagerCard>
const s7OnBoard: Screen = { ...where, kind: 'resume', project: 'sampleapp', board: 1, status: '연결 일감 #12이 있습니다(보드에 올라감)', issue: { id: 'I_12', number: 12, url: 'https://github.com/example/sampleapp/issues/12', onBoard: true }, memo: '', body: null, locked: false }

export const screens: Record<string, Screen> = {
  s1_preselected: { ...where, kind: 'start', candidates: ['sampleapp', 'shop'], preselected: 'sampleapp', taken: [] },
  s1_3_not_picked: { ...where, kind: 'start', candidates: ['shop', 'garden', 'notes', 'diary'], preselected: null, taken: [] },
  s3_4_no_candidate: { ...where, kind: 'start', candidates: [], preselected: null, taken: [{ project: 'shop', repo: 'example/shop' }] },
  s1_name_gone: { ...where, kind: 'start', candidates: ['shop'], preselected: null, taken: [], notice: { title: '「sampleapp」이(가) 앱의 프로젝트 목록에 없습니다', todo: '폰의 Nod 「프로젝트」에서 확인한 뒤 다시 고르세요.' } },
  s3_check_failed: { ...where, kind: 'stop', project: 'sampleapp', checks: [ok('Nod 서버와 연결', '확인됨'), ...rest(1, true)], title: '관리 에이전트가 10분 넘게 돌지 않았습니다',
    todo: 'Orca가 켜져 있는지, 자동화가 멈춤 상태가 아닌지 확인한 뒤 새로고침을 누르세요.', notes: ['아직 아무것도 등록하거나 만들지 않았습니다.'], retry: 'press' },
  s3_2_other_owner: { ...where, kind: 'stop', project: 'sampleapp', checks: [ok('Nod 서버와 연결'), ok('관리 에이전트'), ok('이 창의 저장소'), ok('앱의 프로젝트'), ...rest(4, true)],
    title: '이 저장소의 보드는 다른 계정(acme)의 것입니다', todo: '이 버튼은 로그인한 GitHub 계정(example-user)이 주인인 보드만 쓰고, 다른 주인의 보드에는 올리지 않습니다. example-user 계정에 보드(Project)를 만든 뒤 다시 누르세요.',
    notes: ['아직 아무것도 등록하거나 만들지 않았습니다.'], retry: 'press' },
  s3_3_board_deleted: { ...where, kind: 'stop', project: 'sampleapp', checks: [ok('Nod 서버와 연결'), { label: '관리 에이전트', state: 'warn', detail: '이 저장소의 보드를 읽지 못하고 있음' }, ok('이 창의 저장소'), ok('앱의 프로젝트'), ...rest(4, true)],
    title: 'Nod에 등록된 보드 #1가 GitHub에 없습니다', todo: '지워진 보드는 GitHub에서 되살릴 수 없고, 지금 Nod에는 등록한 보드를 바꾸거나 연결을 지우는 기능이 없어 이 버튼으로는 이 연결을 이어 갈 수 없습니다. 보드를 바꾸는 기능이 생기면 다시 누르세요.',
    notes: ['새로 만들거나 바꾼 것이 없습니다.'], retry: 'press' },
  s4_boards: { ...where, kind: 'boards', project: 'sampleapp', boards: [{ number: 1, title: 'SampleApp 로드맵', issues: 271 }, { number: 3, title: '개인 할 일', issues: 2 }], notes: [] },
  s5_done: done,
  s6_nothing_new: { ...done, first: false, notes: ['같은 연결 일감이 하나 더 열려 있습니다(#273, 보드 밖). 관리 에이전트에는 영향이 없습니다. 필요 없으면 닫아 주세요.'] },
  s6_taken: { ...done, first: false, taken: true },
  s7_resume: { ...where, kind: 'resume', project: 'sampleapp', board: 1, status: '연결 일감 #272이 있습니다(아직 보드에 올라가지 않음)', issue: { id: 'I_272', number: 272, url: 'https://github.com/example/sampleapp/issues/272', onBoard: false }, memo: '먼저 남긴 말', body: null, locked: false },
  s7_2_unread: { ...where, kind: 'resume', project: 'sampleapp', board: 1, status: '앞서 보낸 연결 일감을 아직 확인하지 못했습니다. 누르면 먼저 찾습니다', issue: null, memo: '', body: null, locked: true },
  s8_unknown: { ...where, kind: 'unknown', project: 'sampleapp', title: '앞서 보낸 연결 일감을 아직 찾지 못했습니다', todo: '잠시 뒤 「다시 확인」을 누르세요. 먼저 찾고, 찾을 때까지 새로 만들지 않습니다.', notes: ['15분 안에 연결 일감이 보드에 오르지 않으면 폰에 연결 설정 일감이 없다는 알림이 갈 수 있습니다.'], allowCreate: false },
  s8_2_empty_number: { ...where, kind: 'unknown', project: 'sampleapp', title: '앞서 보낸 연결 일감을 찾지 못했습니다(#272까지 확인)', todo: 'GitHub의 이 저장소 이슈 목록에 「Nod 연결 설정」이 있는지 직접 봐 주세요. 있으면 잠시 뒤 「다시 확인」을, 없으면 「없음을 확인했습니다 · 새로 만들기」를 누르세요.',
    notes: ['GitHub가 늦게 보여 주는 사이에 새로 만들면 하나가 더 생길 수 있습니다. 그러면 하나를 닫아 주세요.'], allowCreate: true },
  connected: { ...where, kind: 'connected', project: 'sampleapp' },
  // #221 「앱과 연결」 (화면 6~6-d). The QR here is a 33-module pattern only for drawing, not a readable code.
  s6_address: { kind: 'login', step: 'address' },
  s6_a_expired: { kind: 'login', step: 'again', reason: 'expired' },
  s6_b_qr: { kind: 'login', step: 'qr', run: 'run-1', user_code: 'WDJB-MJHT', origin: 'https://nod.example.com', expires_at: Date.UTC(2026, 11, 5, 10, 52),
    qr: Array.from({ length: 33 }, (_, r) => Array.from({ length: 33 }, (_, c) => ((r * 31 + c * 17 + r * c) % 7 < 3 ? '1' : '0')).join('')) },
  s6_b_connected: { kind: 'login', step: 'connected', account: 'example-user', connected_at: 1_796_401_411, until: 1_804_177_411 },
  s6_c_ended: { kind: 'login', step: 'ended', title: '연결이 끊겼어요. 처음부터 다시 연결하세요.', note: true, url: 'https://nod.example.com' },
  s6_c_busy: { kind: 'login', step: 'busy', origin: 'https://nod.example.com', url: 'https://other.example.com' },
  s6_d_check: { kind: 'login', step: 'check' },
  m1_1_off_done: { ...done, issue: { number: 12, url: 'https://github.com/example/sampleapp/issues/12' }, nextRunAt: null, manager: cards.off },
  m1_1_off_resume: { ...s7OnBoard, manager: cards.off },
  m1_3_on: { ...where, kind: 'connected', project: 'sampleapp', manager: cards.on },
  m1_4_made: { ...s7OnBoard, manager: cards.made },
  m1_5_no_release: { ...s7OnBoard, manager: cards.noRelease },
  m1_5_received: { ...s7OnBoard, manager: cards.received },
  m1_6_refused: { ...s7OnBoard, manager: cards.refused },
  m1_6_maybe: { ...s7OnBoard, manager: cards.maybe },
  m1_6_present: { ...s7OnBoard, manager: cards.present },
  m1_6_mismatch: { ...s7OnBoard, manager: cards.mismatch },
  m1_6_disabled: { ...s7OnBoard, manager: cards.disabled },
  m1_6_effort: { ...s7OnBoard, manager: cards.effort },
  m1_6_busy: { ...s7OnBoard, manager: cards.busy },
  m1_7_connect: { ...where, kind: 'start', candidates: ['sampleapp', 'shop'], preselected: 'sampleapp', taken: [], manager: cards.waitConnect },
  m1_7_unknown: { ...where, kind: 'start', candidates: ['sampleapp', 'shop'], preselected: 'sampleapp', taken: [], manager: cards.waitUnknown },
  s6_d_file: { kind: 'login', step: 'file', message: "이 컴퓨터에 저장된 Nod 주소는 https://other.example.com예요. 다른 주소로 바꾸려면: nod login --url 'https://nod.example.com' --replace",
    command: "nod login --url 'https://nod.example.com' --replace" },
}

