import type { Deps } from './deps'

// GitHub through the `gh` command of this Mac (its own login). Reads go through `ghJson` / `ghPages`; a list is used
// only when it was read to the end (the manager's rule, precheck.sh 283~284: same totalCount on every page, only the
// last page without a next page, as many nodes as totalCount, and every node id different).

export type GhFail = 'scopes' | 'forbidden' | 'not_found' | 'auth' | 'network' | 'incomplete'
/** What a failed `gh api graphql` still printed (review 8): GraphQL answers data and errors together, and gh then
 *  exits 1 but prints both. The call failed all the same; this is only read for what it carries whole (`intact`). */
export type Answered = { data: any; errors: unknown[] }
export type Gh<T> = { ok: true; value: T } | { ok: false; fail: GhFail; answered?: Answered }

function errorTypes(value: unknown): string[] {
  const pages = Array.isArray(value) ? value : [value]
  return pages.flatMap(page => (page && typeof page === 'object' && Array.isArray((page as any).errors) ? (page as any).errors : [])
    .map((e: any) => String(e?.type ?? '')))
}

/** Sorts a failed gh call by cause: scopes / forbidden / not found / not logged in, else GitHub did not answer. */
export function classify(stdout: string, stderr: string): GhFail {
  let types: string[] = []
  try { types = errorTypes(JSON.parse(stdout)) } catch { /* no JSON answer */ }
  if (types.includes('INSUFFICIENT_SCOPES') || /INSUFFICIENT_SCOPES|required scopes|has not been granted/i.test(stderr)) return 'scopes'
  if (types.includes('FORBIDDEN') || /HTTP 403|FORBIDDEN/.test(stderr)) return 'forbidden'
  if (types.includes('NOT_FOUND') || /HTTP 404|NOT_FOUND|Could not resolve to/.test(stderr)) return 'not_found'
  if (/HTTP 401|gh auth login|not logged in/i.test(stderr)) return 'auth'
  return 'network'
}

export function gh(deps: Deps, path: string, args: string[], input?: string) {
  return deps.run(path, args, input === undefined ? undefined : { input })
}

export async function ghJson<T = any>(deps: Deps, path: string, args: string[]): Promise<Gh<T>> {
  const r = await gh(deps, path, args)
  let value: any, parsed = true
  try { value = JSON.parse(r.stdout) } catch { parsed = false }
  const answered: Answered | null = parsed && value && typeof value === 'object' && !Array.isArray(value) && value.data && typeof value.data === 'object'
    ? { data: value.data, errors: Array.isArray(value.errors) ? value.errors : [] } : null
  if (r.code !== 0 || (parsed && errorTypes(value).length)) return { ok: false, fail: classify(r.stdout, r.stderr), ...(answered && { answered }) }
  if (!parsed) return { ok: false, fail: 'network' }
  return { ok: true, value }
}

/** The fields an issue is known by (its node, number, state, current author and body, where the marker is). */
export const ISSUE_KEYS = ['id', 'number', 'state', 'author', 'body']
const valueAt = (data: any, at: (string | number)[]) => at.reduce((v, k) => v?.[k], data)
/** The node at `at` of a failed answer, only when nothing about it can be wrong: every error says where it is, and
 *  none is at the node, above it, or in one of its `keys` (review 8: remember by whether an answer carried a node
 *  whole, not by whether the call succeeded). Null otherwise. Whether the values its number is remembered by are all
 *  there is the caller's one condition for every answer, failed or not (connect.ts `known`). */
export function intact(a: Answered, at: (string | number)[], keys: string[]): any {
  const paths = a.errors.map(e => (e as any)?.path)
  if (!paths.every(p => Array.isArray(p) && p.length > 0)) return null
  const touches = (p: unknown[]) => p.slice(0, at.length).every((k, i) => k === at[i]) && (p.length <= at.length || keys.includes(String(p[at.length])))
  if (paths.some(touches)) return null
  const v = valueAt(a.data, at)
  return v && typeof v === 'object' ? v : null
}

type Connection = { totalCount: number; pageInfo: { hasNextPage: boolean; endCursor?: string | null }; nodes: { id: string }[] }

/** Whether one connection (no further pages) holds all of its nodes, each once. */
export function whole(c: Connection | null | undefined): boolean {
  return Boolean(c && Array.isArray(c.nodes) && c.pageInfo?.hasNextPage === false && c.nodes.length === c.totalCount
    && new Set(c.nodes.map(n => n?.id)).size === c.nodes.length && c.nodes.every(n => typeof n?.id === 'string'))
}

/** The nodes of the connection at `at` in the answer's data, read to the end one page per `gh api graphql` (one HTTP
 *  request each: review 7, `--paginate` sent every page inside one command, so nothing could be done between two
 *  pages). `onPage` gets each page's issue nodes as soon as that page answered, before the next page is asked for,
 *  even when a later page fails; and when a page itself answered data with errors (review 8), the nodes of it that
 *  are `intact` in ISSUE_KEYS, before the failure is returned. */
export async function ghPages<N extends { id: string }>(deps: Deps, path: string, vars: string[], query: string,
  at: string[], onPage?: (nodes: N[]) => Promise<void>): Promise<Gh<N[]>> {
  const nodes: N[] = []
  let total: number | null = null, cursor: string | null = null
  for (;;) {
    const r = await ghJson<any>(deps, path, ['api', 'graphql', ...vars, ...(cursor === null ? [] : ['-f', 'endCursor=' + cursor]), '-f', 'query=' + query])
    if (!r.ok) {
      const page = r.answered && valueAt(r.answered.data, at)?.nodes
      if (onPage && Array.isArray(page)) await onPage(page.flatMap((_, i) => intact(r.answered!, [...at, 'nodes', i], ISSUE_KEYS) ?? []))
      return r
    }
    const c: Connection | null | undefined = valueAt(r.value?.data, at)
    if (!c || !Array.isArray(c.nodes)) return { ok: false, fail: c === null && cursor === null ? 'not_found' : 'incomplete' }
    if (onPage) await onPage(c.nodes as N[])
    total ??= c.totalCount
    if (c.totalCount !== total) return { ok: false, fail: 'incomplete' }
    nodes.push(...c.nodes as N[])
    if (c.pageInfo?.hasNextPage !== true) break
    const next = c.pageInfo.endCursor
    if (typeof next !== 'string' || !next || next === cursor || !c.nodes.length || nodes.length >= total) return { ok: false, fail: 'incomplete' }
    cursor = next
  }
  const complete = nodes.length === total && nodes.every(n => typeof n?.id === 'string') && new Set(nodes.map(n => n.id)).size === nodes.length
  return complete ? { ok: true, value: nodes } : { ok: false, fail: 'incomplete' }
}

const boardFields = 'id number title closed viewerCanUpdate owner{__typename ... on User{login} ... on Organization{login}}'
const setupFields = 'id number state title url body author{login} labels(first:100){totalCount pageInfo{hasNextPage endCursor} nodes{id name}} projectItems(first:20){totalCount pageInfo{hasNextPage endCursor} nodes{id project{id}}}'

export const Q = {
  repoIssueBoards: `query($owner:String!,$name:String!,$endCursor:String){repository(owner:$owner,name:$name){issues(first:100,after:$endCursor){totalCount pageInfo{hasNextPage endCursor} nodes{id number projectItems(first:20){totalCount pageInfo{hasNextPage endCursor} nodes{id project{${boardFields}}}}}}}}`,
  issueBoards: `query($owner:String!,$name:String!,$n:Int!,$endCursor:String){repository(owner:$owner,name:$name){issue(number:$n){projectItems(first:100,after:$endCursor){totalCount pageInfo{hasNextPage endCursor} nodes{id project{${boardFields}}}}}}}`,
  myBoards: `query($login:String!,$endCursor:String){user(login:$login){projectsV2(first:100,after:$endCursor){totalCount pageInfo{hasNextPage endCursor} nodes{id number title closed viewerCanUpdate}}}}`,
  board: `query($login:String!,$n:Int!){user(login:$login){projectV2(number:$n){id number title closed viewerCanUpdate owner{__typename ... on User{login}}}}}`,
  openIssues: `query($owner:String!,$name:String!,$endCursor:String){repository(owner:$owner,name:$name){issues(states:OPEN,first:100,after:$endCursor){totalCount pageInfo{hasNextPage endCursor} nodes{${setupFields}}}}}`,
  issue: `query($owner:String!,$name:String!,$n:Int!){repository(owner:$owner,name:$name){issue(number:$n){${setupFields}}}}`,
  /** One issue's body and what is judged with it, without labels or board items: the last read after their pages. */
  issueBody: `query($owner:String!,$name:String!,$n:Int!){repository(owner:$owner,name:$name){issue(number:$n){id number state title url body author{login}}}}`,
  issueLabels: `query($owner:String!,$name:String!,$n:Int!,$endCursor:String){repository(owner:$owner,name:$name){issue(number:$n){labels(first:100,after:$endCursor){totalCount pageInfo{hasNextPage endCursor} nodes{id name}}}}}`,
  issueItems: `query($owner:String!,$name:String!,$n:Int!,$endCursor:String){repository(owner:$owner,name:$name){issue(number:$n){projectItems(first:100,after:$endCursor){totalCount pageInfo{hasNextPage endCursor} nodes{id project{id}}}}}}`,
  comments: `query($owner:String!,$name:String!,$n:Int!,$endCursor:String){repository(owner:$owner,name:$name){issue(number:$n){comments(first:100,after:$endCursor){totalCount pageInfo{hasNextPage endCursor} nodes{id databaseId author{login} body}}}}}`,
  lastNumber: `query($owner:String!,$name:String!){repository(owner:$owner,name:$name){issues(last:1){nodes{number}} pullRequests(last:1){nodes{number}}}}`,
  /** The two writes, each one HTTP request (review 7: `gh issue edit` read the issue again inside before it wrote, and
   *  `gh project item-add` read three times), so the request before each is the plugin's own last read. */
  updateBody: `mutation($id:ID!,$body:String!){updateIssue(input:{id:$id,body:$body}){issue{id}}}`,
  addItem: `mutation($project:ID!,$content:ID!){addProjectV2ItemById(input:{projectId:$project,contentId:$content}){item{id}}}`,
}

export const repoVars = (repo: string) => { const [owner, name] = repo.split('/'); return ['-f', 'owner=' + owner, '-f', 'name=' + name] }
