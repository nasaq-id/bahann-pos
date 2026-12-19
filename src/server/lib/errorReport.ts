import { readFileSync } from 'node:fs'
import { SourceMap } from 'node:module'
import { fileURLToPath } from 'node:url'
import { TRPCError } from '@trpc/server'
import { logger } from '@/lib/logger'

/**
 * One place that decides what a failed API call tells the user and what it leaves in the server log.
 *
 * - The user never sees database text, stack traces or machine words from a server fault: an internal error reaches
 *   the browser as `INTERNAL_ERROR:<ref>`, which `friendlyError` turns into plain text with the reference.
 * - The log line for every failed call names the procedure, who called it, the error, and where it was thrown in
 *   this codebase (`src/…/file.ts:line`), with the reference the user can read out.
 */

/** Message an internal error carries to the browser; `friendlyError` reads it. */
export const INTERNAL_ERROR_PREFIX = 'INTERNAL_ERROR:'

const refs = new WeakMap<object, string>()
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'

/** Short reference for one failed call, the same for every caller that asks about the same error. */
export function errorRef(error: object): string {
  let ref = refs.get(error)
  if (!ref) {
    ref = Array.from({ length: 6 }, () => ALPHABET[Math.floor(Math.random() * ALPHABET.length)]).join('')
    refs.set(error, ref)
  }
  return ref
}

/** The error and its causes, outermost first (tRPC wraps a thrown Error in a TRPCError whose cause it is). */
function causeChain(error: unknown): Error[] {
  const chain: Error[] = []
  let current: unknown = error
  while (current instanceof Error && chain.length < 5 && !chain.includes(current)) {
    chain.push(current)
    current = (current as { cause?: unknown }).cause
  }
  return chain
}

const sourceMaps = new Map<string, SourceMap | null>()

/** The source map next to a bundled server chunk (`.next/…/chunk.js.map`), read once; null when there is none. */
function sourceMapFor(file: string): SourceMap | null {
  if (sourceMaps.has(file)) return sourceMaps.get(file) ?? null
  let map: SourceMap | null = null
  try {
    map = new SourceMap(JSON.parse(readFileSync(`${file}.map`, 'utf8')))
  } catch {
    // no map shipped with this chunk
  }
  sourceMaps.set(file, map)
  return map
}

const SRC_FRAME = /(?:^|[\s(/.\\\]])(src[\\/][^\s():]+\.(?:ts|tsx|js|mjs)):(\d+)(?::(\d+))?/
const BUNDLED_FRAME = /\(?((?:file:\/\/)?[^\s()]*\.next[\\/][^\s()]+\.(?:js|mjs|cjs)):(\d+):(\d+)\)?\s*$/

/** `src/…:line:col` for one stack line: written there already, or found through the chunk's source map. */
function appFrame(line: string): string | null {
  const direct = SRC_FRAME.exec(line)
  if (direct) return `${direct[1].replace(/\\/g, '/')}:${direct[2]}${direct[3] ? `:${direct[3]}` : ''}`

  const bundled = BUNDLED_FRAME.exec(line)
  if (!bundled) return null
  const file = bundled[1].startsWith('file:') ? fileURLToPath(bundled[1]) : bundled[1]
  const entry = sourceMapFor(file)?.findEntry(Number(bundled[2]) - 1, Number(bundled[3]) - 1)
  if (!entry || !('originalSource' in entry)) return null
  if (!entry.originalSource || /node_modules/.test(entry.originalSource)) return null
  const mapped = SRC_FRAME.exec(` ${entry.originalSource}:${entry.originalLine + 1}:${entry.originalColumn + 1}`)
  return mapped ? `${mapped[1].replace(/\\/g, '/')}:${mapped[2]}:${mapped[3]}` : null
}

/**
 * Frames of a stack that are this app's own code, as `src/…/file.ts:line:col`, innermost first. Frames of
 * node_modules and Node itself are dropped; bundled frames (`.next/…/chunk.js:line:col`, as Turbopack and the
 * production build leave them) are traced back to the source through the chunk's source map.
 */
export function appFrames(stack: string | undefined, limit = 4): string[] {
  if (!stack) return []
  const frames: string[] = []
  for (const line of stack.split('\n')) {
    if (!/^\s*at /.test(line) || /node:internal|[\\/]node_modules[\\/]/.test(line)) continue
    const frame = appFrame(line)
    // The shared tRPC middlewares (src/server/trpc.ts) wrap every call; they say nothing about where it failed.
    if (!frame || frame.startsWith('src/server/trpc.ts:') || frames[frames.length - 1] === frame) continue
    frames.push(frame)
    if (frames.length >= limit) break
  }
  return frames
}

/** Where in the codebase the error came from: the innermost cause that has an app frame. */
export function errorLocation(error: unknown): string[] {
  const chain = causeChain(error)
  for (let i = chain.length - 1; i >= 0; i--) {
    const frames = appFrames(chain[i].stack)
    if (frames.length) return frames
  }
  return []
}

/** The underlying message: the innermost cause's, which is the one that says what went wrong. */
function rootMessage(error: unknown): string {
  const chain = causeChain(error)
  const messages = chain.map((e) => e.message).filter(Boolean)
  return messages.length ? messages[messages.length - 1] : String(error)
}

function httpStatusOf(code: TRPCError['code']): number {
  const map: Partial<Record<TRPCError['code'], number>> = {
    PARSE_ERROR: 400,
    BAD_REQUEST: 400,
    UNAUTHORIZED: 401,
    FORBIDDEN: 403,
    NOT_FOUND: 404,
    METHOD_NOT_SUPPORTED: 405,
    TIMEOUT: 408,
    CONFLICT: 409,
    PRECONDITION_FAILED: 412,
    PAYLOAD_TOO_LARGE: 413,
    UNPROCESSABLE_CONTENT: 422,
    TOO_MANY_REQUESTS: 429,
    CLIENT_CLOSED_REQUEST: 499,
  }
  return map[code] ?? 500
}

/** Zod issues arrive as a JSON array in the message; the log keeps the fields and what was wrong with them. */
function shortMessage(message: string): string {
  const trimmed = message.trim()
  if (trimmed.startsWith('[')) {
    try {
      const issues = JSON.parse(trimmed) as Array<{ path?: unknown[]; message?: string }>
      return `invalid input: ${issues.map((i) => `${(i.path ?? []).join('.') || '(root)'} ${i.message ?? ''}`.trim()).join('; ')}`
    } catch {
      // not JSON after all
    }
  }
  return trimmed.length > 500 ? `${trimmed.slice(0, 500)}…` : trimmed
}

export interface FailedCall {
  error: TRPCError
  path: string | undefined
  type: string
  userId?: string | null
  tenantId?: string | null
}

/**
 * Writes one line for a failed tRPC call. Server faults (5xx) are errors with the full stack and go to Sentry
 * through the logger; refusals (4xx: wrong input, no permission, a business rule) are one warning line on stdout,
 * so they are in the Vercel log without filling Sentry.
 */
export function logFailedCall({ error, path, type, userId, tenantId }: FailedCall): void {
  const status = httpStatusOf(error.code)
  const ref = errorRef(error)
  const location = errorLocation(error)
  const where = location.length ? ` at ${location.join(' ← ')}` : ''
  const who = `user=${userId ?? '-'} tenant=${tenantId ?? '-'}`
  const line = `[api] ${status} ${error.code} ${type} ${path ?? '?'} ref=${ref} ${who} — ${shortMessage(rootMessage(error))}${where}`

  if (status >= 500) {
    const root = causeChain(error).pop() ?? error
    logger.error(line, root, { ref, path, code: error.code, location })
  } else if (error.code !== 'CLIENT_CLOSED_REQUEST') {
    console.warn(line)
  }
}
