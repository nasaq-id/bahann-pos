// The activity log: every change a signed-in user asks the server for ends up in audit_logs, not only the ones a
// router records by hand. The tRPC middleware `recordActivity` (src/server/trpc.ts) calls activityEntry after each
// mutation: a success the router already wrote an audit entry for is left alone, any other success becomes one
// entry (CREATE / UPDATE / DELETE guessed from the procedure's name), and a refused change becomes a FAILED entry
// with the reason. The input is kept with secrets hidden and long lists shortened.
import type { AuditAction, AuditLogData } from '@/lib/audit'

/** Mutations too frequent or too empty to be worth a line: device heartbeats and sync reports, "seen" marks. */
export const ACTIVITY_SKIP = new Set(['posDevices.heartbeat', 'posDevices.reportSync', 'notices.markSeen'])

const SECRET_KEY = /pass(word)?|^pin$|pin(code|_code)?$|newpin|token|secret|^otp$|apikey|authorization|cookie/i
const BULKY_KEY = /base64|dataurl|image|logo|file|payload|signature/i
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const MAX_STRING = 300
const MAX_ITEMS = 20
const MAX_DEPTH = 5
const MAX_JSON = 8000

/** The input as it may be stored: secrets hidden, bulky values and long lists shortened. */
export function sanitizeInput(value: unknown, depth = 0, key = ''): unknown {
  if (key && SECRET_KEY.test(key)) return value === undefined || value === null || value === '' ? value : '[hidden]'
  if (value === null || value === undefined) return value
  if (typeof value === 'string') {
    if (key && BULKY_KEY.test(key) && value.length > 80) return `[${value.length} chars]`
    return value.length > MAX_STRING ? `${value.slice(0, MAX_STRING)}…` : value
  }
  if (typeof value === 'number' || typeof value === 'boolean') return value
  if (value instanceof Date) return value.toISOString()
  if (depth >= MAX_DEPTH) return '[…]'
  if (Array.isArray(value)) {
    const items = value.slice(0, MAX_ITEMS).map((v) => sanitizeInput(v, depth + 1))
    return value.length > MAX_ITEMS ? { count: value.length, first: items } : items
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) out[k] = sanitizeInput(v, depth + 1, k)
    return out
  }
  return String(value)
}

const DELETE_VERB = /^(delete|remove|void|cancel|archive|purge|revoke|reset|clear|deactivate|suspend)/i
const CREATE_VERB =
  /^(create|add|register|open|start|record|receive|import|upload|request|send|checkout|issue|generate|duplicate|copy|redeem|assign|invite|enroll|book|push)/i

/** CREATE / UPDATE / DELETE from the procedure's last name (stock.receive → CREATE, products.delete → DELETE). */
export function activityAction(path: string): AuditAction {
  const verb = path.split('.').pop() ?? ''
  if (DELETE_VERB.test(verb)) return 'DELETE'
  if (CREATE_VERB.test(verb)) return 'CREATE'
  return 'UPDATE'
}

/** The record the change is about: the input's id, else an id in the result. */
function entityIdOf(input: unknown, data: unknown): string | undefined {
  const pick = (v: unknown) => {
    if (!v || typeof v !== 'object') return undefined
    const o = v as Record<string, unknown>
    for (const k of [
      'id',
      'transactionId',
      'saleId',
      'productId',
      'shiftId',
      'orderId',
      'noteId',
      'userId',
      'outletId',
    ]) {
      if (typeof o[k] === 'string' && UUID.test(o[k] as string)) return o[k] as string
    }
    return undefined
  }
  return pick(input) ?? pick(data)
}

function capped(value: unknown): unknown {
  const json = JSON.stringify(value ?? null)
  return json.length > MAX_JSON ? { truncated: true, preview: json.slice(0, MAX_JSON) } : value
}

export interface ActivityOutcome {
  path: string
  input: unknown
  ok: boolean
  data?: unknown
  error?: { code?: string; message?: string }
  durationMs: number
  /** Audit entries the procedure wrote itself. */
  ownEntries: number
}

/** The audit entry for one mutation, or null when none is due. */
export function activityEntry(who: { userId: string; email: string }, outcome: ActivityOutcome): AuditLogData | null {
  if (ACTIVITY_SKIP.has(outcome.path)) return null
  if (outcome.ok && outcome.ownEntries > 0) return null
  const area = outcome.path.split('.')[0] || 'activity'
  return {
    userId: who.userId,
    userEmail: who.email,
    action: outcome.ok ? activityAction(outcome.path) : 'FAILED',
    entityType: area,
    entityId: entityIdOf(outcome.input, outcome.data),
    metadata: {
      source: 'activity',
      procedure: outcome.path,
      ok: outcome.ok,
      durationMs: outcome.durationMs,
      input: capped(sanitizeInput(outcome.input)),
      ...(outcome.ok
        ? {}
        : { error: { code: outcome.error?.code, message: outcome.error?.message?.slice(0, MAX_STRING) } }),
    },
  }
}
