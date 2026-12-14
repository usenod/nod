// `orca plugin check plugin` renders the panel once per scenario. Every scenario answers both requests itself, so the
// real worker (gh, git, orca, nod) never runs during a check (#219: connect.managerOn too).
import { defineCheck } from 'orca/testing'
import { screens } from './examples'
import type { LoginWait } from './protocol'

// A QR screen's wait answers that same screen, so the panel draws the QR and stops waiting.
export default defineCheck(Object.fromEntries(Object.entries(screens).map(([name, screen]) =>
  [name, { requests: { 'connect.open': screen, 'connect.press': screen, 'connect.managerOn': screen, 'connect.loginWait': { done: true, screen: screen.kind === 'login' ? screen : null } as LoginWait } }])))
