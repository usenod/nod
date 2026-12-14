import type { Deps, RunResult } from './deps'

// The one place the plugin calls the Nod server (#168 design 4절 공통). The connection values are read by the shell
// from ~/.config/nod/agent.env and handed to ~/.config/nod/bin/nod, the way the manager's precheck does (nod_read);
// the plugin never reads, stores or shows them. When a computer's connection moves (#200), only this and bin/nod change.
export const NOD_SCRIPT = 'set -a; . "$HOME/.config/nod/agent.env"; set +a; exec "$HOME/.config/nod/bin/nod" "$@"'

export const nodFiles = (home: string) => ({ bin: `${home}/.config/nod/bin/nod`, env: `${home}/.config/nod/agent.env` })

export function nodCall(deps: Deps, ...args: string[]): Promise<RunResult> {
  return deps.run('/bin/sh', ['-c', NOD_SCRIPT, 'nod', ...args], { env: { HOME: deps.home } })
}

export type ServerRow = { project: string; repo: string; board: number; state: 'connecting' | 'connected' }

/** `nod connected-projects`, or null when it fails (exit 20) or answers something else. */
export async function connectedProjects(deps: Deps): Promise<ServerRow[] | null> {
  const r = await nodCall(deps, 'connected-projects')
  if (r.code !== 0) return null
  try {
    const rows = JSON.parse(r.stdout)
    return Array.isArray(rows) && rows.every(row => typeof row?.project === 'string' && typeof row.repo === 'string'
      && typeof row.board === 'number' && (row.state === 'connecting' || row.state === 'connected')) ? rows : null
  } catch { return null }
}

/** `nod app-projects`: the names of this account's app projects, or null when it fails. */
export async function appProjects(deps: Deps): Promise<string[] | null> {
  const r = await nodCall(deps, 'app-projects')
  if (r.code !== 0) return null
  try {
    const rows = JSON.parse(r.stdout)
    return Array.isArray(rows) && rows.every(row => typeof row?.project === 'string' && row.project) ? rows.map(row => row.project) : null
  } catch { return null }
}
