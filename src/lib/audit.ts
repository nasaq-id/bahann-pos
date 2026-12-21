/**
 * Audit Logging System
 *
 * Tracks all critical operations for compliance and security monitoring.
 * Logs: WHO did WHAT, WHEN, and WHERE.
 */

import { supabaseAdmin as supabase } from '@/infra/supabase/server'
import { logger } from './logger'
import { getRequestContext } from './impersonation/requestContext'

export type AuditAction =
  | 'CREATE'
  | 'UPDATE'
  | 'DELETE'
  | 'LOGIN'
  | 'LOGOUT'
  | 'REGISTER'
  | 'PASSWORD_CHANGE'
  | 'PASSWORD_RESET_REQUEST'
  | 'PASSWORD_RESET_COMPLETE'
  | 'EXPORT'
  | 'SUSPEND'
  | 'ACTIVATE'
  | 'IMPERSONATE_START'
  | 'IMPERSONATE_END'
  /** A change the server refused (activity log). */
  | 'FAILED'

export type AuditEntity =
  | 'user'
  | 'product'
  | 'outlet'
  | 'sale'
  | 'stock'
  | 'auth'
  | 'transaction'
  | 'cash_session'
  | 'promotion'
  | 'stock_alert'
  | 'tenant'
  | 'payment'
  | 'offline_sync'
  | 'payment_request'
  | 'business_profile'
  | 'user_role_assignment'
  | 'transaction_approval'
  | 'impersonation'
  | 'customer'
  | 'vehicle'
  | 'mechanic'
  | 'service_order'
  | 'loyalty_program'
  | 'voucher'
  | 'reconciliation'
  | 'export'
  /** Activity log entries name the API area (stock, shifts, workshop…); see src/server/lib/activityLog.ts. */
  | (string & {})

export interface AuditLogData {
  userId: string
  userEmail: string
  action: AuditAction
  entityType: AuditEntity
  entityId?: string
  changes?: Record<string, any>
  metadata?: Record<string, any>
  ipAddress?: string
  userAgent?: string
  /** Real actor, when it differs from userId. Defaults to the request context. */
  actorUserId?: string
  /** Links the entry to an impersonation session. Defaults to the request context. */
  impersonationId?: string | null
  /** Tenant the action belongs to. Defaults to the request context. */
  tenantId?: string | null
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** A row of audit_logs, with its id chosen here so that writing it twice cannot make two entries. */
export type AuditRow = {
  id: string
  user_id: string
  user_email: string
  tenant_id: string | null
  actor_user_id: string
  impersonation_id: string | null
  action: AuditAction
  entity_type: AuditEntity
  entity_id: string | null
  changes: Record<string, any> | null
  metadata: Record<string, any> | null
  ip_address: string | null
  user_agent: string | null
  created_at: string
}

/**
 * entity_id is a uuid column: a reference that is not one ('bulk', 'all', a device name) moves to
 * metadata.entityRef instead of making the database refuse the whole entry.
 */
export function withUuidEntity<T extends { entity_id: string | null; metadata: Record<string, any> | null }>(
  row: T,
): T {
  if (row.entity_id === null || UUID.test(row.entity_id)) return row
  return { ...row, entity_id: null, metadata: { ...(row.metadata ?? {}), entityRef: row.entity_id } }
}

type DbError = { code?: string; message?: string } | null

/**
 * Whether trying the same insert again may work: a dropped connection or a busy database may, a refused value
 * (Postgres classes 22 data, 23 constraint, 42 schema; PostgREST PGRST…) will not.
 */
export function isTransientAuditError(error: DbError): boolean {
  const code = error?.code ?? ''
  return !(/^(22|23|42)/.test(code) || code.startsWith('PGRST'))
}

/** The id is already in audit_logs: an earlier try was written though its answer was lost. */
const alreadyWritten = (error: DbError) => error?.code === '23505'

const RETRY_DELAYS_MS = [300, 1000]

/** Inserts the row, trying again after a transient failure. Returns the last error, or null once written. */
export async function insertAuditRow(
  row: AuditRow,
  insert: (row: AuditRow) => PromiseLike<{ error: DbError }> = (r) => supabase.from('audit_logs').insert(r),
  delays: number[] = RETRY_DELAYS_MS,
): Promise<{ error: DbError; attempts: number }> {
  let attempts = 0
  for (;;) {
    attempts++
    let error: DbError
    try {
      ;({ error } = await insert(row))
    } catch (err) {
      error = { message: err instanceof Error ? err.message : String(err) }
    }
    if (!error || alreadyWritten(error)) return { error: null, attempts }
    const delay = delays[attempts - 1]
    if (delay === undefined || !isTransientAuditError(error)) return { error, attempts }
    await new Promise((resolve) => setTimeout(resolve, delay))
  }
}

/**
 * Create audit log entry. Never throws: an action that succeeded is not undone because its audit entry failed.
 * An entry the database still refuses after its tries is kept whole in audit_log_failures (migration 082) and
 * written again later (retryFailedAuditLogs); only when that fails too does it live on in the error report alone.
 */
export async function createAuditLog(data: AuditLogData): Promise<void> {
  // tenant_id comes from the request context, because this column was previously
  // left unset — which made every audit insert fail silently and the audit trail
  // permanently empty. Likewise the real actor comes from the context, since userId
  // is the impersonated tenant user while impersonating.
  // audit_logs is immutable, so these values must be right at insert time.
  const requestContext = getRequestContext()
  if (requestContext) requestContext.auditEntries = (requestContext.auditEntries ?? 0) + 1
  const row: AuditRow = withUuidEntity({
    id: crypto.randomUUID(),
    user_id: data.userId,
    user_email: data.userEmail,
    tenant_id: data.tenantId ?? requestContext?.tenantId ?? null,
    actor_user_id: data.actorUserId ?? requestContext?.actorUserId ?? data.userId,
    impersonation_id: data.impersonationId ?? requestContext?.impersonationId ?? null,
    action: data.action,
    entity_type: data.entityType,
    entity_id: data.entityId || null,
    changes: data.changes || null,
    metadata: data.metadata || null,
    ip_address: data.ipAddress || null,
    user_agent: data.userAgent || null,
    created_at: new Date().toISOString(),
  })

  try {
    const { error, attempts } = await insertAuditRow(row)
    if (!error) {
      logger.debug('Audit log created', { action: data.action, entityType: data.entityType, userId: data.userId })
      return
    }

    const { error: keepError } = await supabase.from('audit_log_failures').insert({
      audit_id: row.id,
      entry: row,
      error_code: error.code ?? null,
      error_message: error.message ?? null,
      attempts,
    })
    if (keepError) {
      logger.error('AUDIT WRITE FAILED — the entry could not be kept either; it exists only in this report', error, {
        auditRow: row,
        keepError,
      })
    } else {
      logger.error('AUDIT WRITE FAILED — kept in audit_log_failures, written again by the nightly retry', error, {
        auditId: row.id,
        action: row.action,
        entityType: row.entity_type,
      })
    }
  } catch (error) {
    logger.error('Unexpected error in audit logging', error, { auditRow: row })
  }
}

/**
 * Writes the entries waiting in audit_log_failures into audit_logs again (nightly cron and the superadmin
 * panel). Written ones get written_at; the rest keep their latest error and another attempt counted.
 */
export async function retryFailedAuditLogs(
  limit = 200,
): Promise<{ written: number; stillFailing: number; waiting: number }> {
  const { data, error } = await supabase
    .from('audit_log_failures')
    .select('audit_id, entry, attempts')
    .is('written_at', null)
    .order('failed_at', { ascending: true })
    .limit(limit)
  if (error) throw new Error(`Failed to read waiting audit entries: ${error.message}`)

  let written = 0
  let stillFailing = 0
  for (const kept of data ?? []) {
    // Kept before a fix may need it now (an entity reference that is not a uuid).
    const row = withUuidEntity(kept.entry as AuditRow)
    const { error: writeError } = await insertAuditRow(row)
    const now = new Date().toISOString()
    if (!writeError) {
      written++
      await supabase
        .from('audit_log_failures')
        .update({ written_at: now, last_tried_at: now })
        .eq('audit_id', kept.audit_id)
    } else {
      stillFailing++
      await supabase
        .from('audit_log_failures')
        .update({
          attempts: kept.attempts + 1,
          last_tried_at: now,
          error_code: writeError.code ?? null,
          error_message: writeError.message ?? null,
        })
        .eq('audit_id', kept.audit_id)
    }
  }

  const { count } = await supabase
    .from('audit_log_failures')
    .select('audit_id', { count: 'exact', head: true })
    .is('written_at', null)
  return { written, stillFailing, waiting: count ?? 0 }
}

/**
 * Get audit logs with filters
 *
 * @param filters - Filter options
 * @returns Promise<AuditLog[]>
 */
export async function getAuditLogs(filters?: {
  userId?: string
  entityType?: AuditEntity
  action?: AuditAction
  startDate?: string
  endDate?: string
  limit?: number
  offset?: number
}) {
  let query = supabase.from('audit_logs').select('*').order('created_at', { ascending: false })

  if (filters?.userId) {
    query = query.eq('user_id', filters.userId)
  }

  if (filters?.entityType) {
    query = query.eq('entity_type', filters.entityType)
  }

  if (filters?.action) {
    query = query.eq('action', filters.action)
  }

  if (filters?.startDate) {
    query = query.gte('created_at', filters.startDate)
  }

  if (filters?.endDate) {
    query = query.lte('created_at', filters.endDate)
  }

  if (filters?.limit) {
    query = query.limit(filters.limit)
  }

  if (filters?.offset) {
    query = query.range(filters.offset, filters.offset + (filters.limit || 50) - 1)
  }

  const { data, error } = await query

  if (error) {
    logger.error('Failed to fetch audit logs', error)
    throw new Error(`Failed to fetch audit logs: ${error.message}`)
  }

  return data || []
}

/**
 * Get audit logs count
 *
 * @param filters - Filter options
 * @returns Promise<number>
 */
export async function getAuditLogsCount(filters?: {
  userId?: string
  entityType?: AuditEntity
  action?: AuditAction
  startDate?: string
  endDate?: string
}): Promise<number> {
  let query = supabase.from('audit_logs').select('*', { count: 'exact', head: true })

  if (filters?.userId) {
    query = query.eq('user_id', filters.userId)
  }

  if (filters?.entityType) {
    query = query.eq('entity_type', filters.entityType)
  }

  if (filters?.action) {
    query = query.eq('action', filters.action)
  }

  if (filters?.startDate) {
    query = query.gte('created_at', filters.startDate)
  }

  if (filters?.endDate) {
    query = query.lte('created_at', filters.endDate)
  }

  const { count, error } = await query

  if (error) {
    logger.error('Failed to count audit logs', error)
    throw new Error(`Failed to count audit logs: ${error.message}`)
  }

  return count || 0
}

/**
 * Helper: Extract IP and User Agent from request headers
 */
export function extractRequestMetadata(headers: Headers): {
  ipAddress?: string
  userAgent?: string
} {
  return {
    ipAddress: headers.get('x-forwarded-for')?.split(',')[0]?.trim() || headers.get('x-real-ip') || undefined,
    userAgent: headers.get('user-agent') || undefined,
  }
}
