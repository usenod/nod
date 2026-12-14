// The few Node APIs the worker and its tests use. The repository has no @types/node; these mirror Node's own.
declare module 'node:child_process' {
  type Stream = { on(event: 'data', listener: (chunk: Uint8Array) => void): void }
  type Child = {
    stdout: Stream; stderr: Stream
    stdin: { end(data?: string): void; on(event: 'error', listener: () => void): void }
    pid?: number
    kill(): void
    on(event: 'error', listener: () => void): void
    on(event: 'close', listener: (code: number | null) => void): void
  }
  export function spawn(file: string, args: string[], options: { env?: Record<string, string | undefined>; stdio?: (string | number)[]; detached?: boolean }): Child
}
declare module 'node:fs/promises' {
  export function readFile(path: string, encoding: 'utf8'): Promise<string>
  export function readFile(path: string): Promise<Uint8Array>
  export function access(path: string, mode?: number): Promise<void>
  export function realpath(path: string): Promise<string>
  export function mkdtemp(prefix: string): Promise<string>
  export function mkdir(path: string, options?: { recursive?: boolean }): Promise<unknown>
  export function writeFile(path: string, data: string | Uint8Array, options?: { mode?: number; flag?: string }): Promise<void>
  export function rename(from: string, to: string): Promise<void>
  type Stats = { dev: number; ino: number; size: number; mtimeMs: number; ctimeMs: number; uid: number; mode: number; isFile(): boolean; isDirectory(): boolean; isSymbolicLink(): boolean }
  export function open(path: string, flags: string | number, mode?: number): Promise<{ fd: number; close(): Promise<void>; stat(): Promise<Stats>; readFile(encoding: 'utf8'): Promise<string> }>
  export function lstat(path: string): Promise<Stats>
  export const constants: { O_RDONLY: number; O_WRONLY: number; O_CREAT: number; O_APPEND: number; O_NOFOLLOW: number; O_NONBLOCK: number }
  export function utimes(path: string, atime: number, mtime: number): Promise<void>
  export function readdir(path: string): Promise<string[]>
  export function stat(path: string): Promise<{ mode: number }>
  export function copyFile(from: string, to: string): Promise<void>
  export function chmod(path: string, mode: number): Promise<void>
  export function symlink(target: string, path: string): Promise<void>
  export function rm(path: string, options?: { recursive?: boolean; force?: boolean }): Promise<void>
}
declare module 'node:os' { export function homedir(): string; export function tmpdir(): string }
declare module 'node:crypto' {
  export function randomUUID(): string
  export function createHash(algorithm: string): { update(data: string): { digest(encoding: 'hex'): string } }
}
declare module 'node:url' { export function fileURLToPath(url: URL | string): string }
declare module 'node:http' {
  type Request = { method?: string; url?: string; on(event: 'data', l: (chunk: Uint8Array) => void): void; on(event: 'end', l: () => void): void }
  type Response = { writeHead(status: number, headers?: Record<string, string>): Response; end(body?: string): void; socket: { destroy(): void } | null }
  type Server = { listen(port: number, host: string, cb: () => void): void; address(): { port: number }; close(cb: () => void): void; closeAllConnections?(): void }
  export function createServer(handler: (req: Request, res: Response) => void): Server
}
declare module 'node:v8' { export function serialize(value: unknown): Uint8Array; export function deserialize(data: Uint8Array): any }
declare const process: { env: Record<string, string | undefined>; platform: string; execPath: string; execArgv: string[]; argv: string[]; stdout: { write(text: string): void }
  kill(pid: number, signal: string): void; getuid?(): number }
declare const Buffer: { concat(chunks: Uint8Array[]): { toString(encoding: 'utf8'): string } }
