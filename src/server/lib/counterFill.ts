// Stock filled in from the cashier screen (quick cashier and service note, online or offline), shared by
// `stock.fillAtCounter` and the workshop station's `stock.fill` operation. Any cashier at the outlet may do it;
// what keeps it honest is the record: the stock movement (reference_type 'counter_fill', the cashier as its user),
// an audit entry with the levels before and after, and the owner's notices, which list every fill.
import { TRPCError } from '@trpc/server'
import { container } from '@/infra/container'
import { supabaseAdmin } from '@/infra/supabase/server'
import { createAuditLog } from '@/lib/audit'
import { logger } from '@/lib/logger'
import { assertOutletAccessible, assertProductsInTenant, requirePermission } from '@/server/lib/tenant'
import { AppError } from '@/shared/exceptions/AppError'
import type { FillStockAtCounterResult } from '@/use-cases/stock/FillStockAtCounterUseCase'

export interface CounterFillContext {
  userId: string
  tenantId: string
  email?: string | null
}

export interface CounterFillRequest {
  outletId: string
  productId: string
  quantity: number
  note?: string | null
  /** Set when the fill was made offline: when, and the id the device gave it. */
  offline?: { fillId: string; occurredAt: string; deviceId?: string | null }
}

const REFUSALS: Record<string, string> = {
  COUNTER_FILL_QUANTITY: 'BAD_REQUEST',
  COUNTER_FILL_NOT_TRACKED: 'BAD_REQUEST',
  COUNTER_FILL_NOT_EMPTY: 'CONFLICT',
}

export async function fillStockAtCounter(
  ctx: CounterFillContext,
  input: CounterFillRequest,
): Promise<FillStockAtCounterResult> {
  await assertOutletAccessible(ctx.userId, ctx.tenantId, input.outletId)
  // The same right as selling: whoever may sell at the outlet may fill in what they are about to sell.
  await requirePermission(ctx.userId, ctx.tenantId, 'pos.transaction.create', input.outletId)
  await assertProductsInTenant(ctx.tenantId, [input.productId])

  let result: FillStockAtCounterResult
  try {
    result = await container.fillStockAtCounterUseCase().execute({
      tenantId: ctx.tenantId,
      outletId: input.outletId,
      productId: input.productId,
      quantity: input.quantity,
      userId: ctx.userId,
      note: input.note,
      offline: !!input.offline,
      fillId: input.offline?.fillId,
    })
  } catch (err) {
    if (err instanceof AppError && REFUSALS[err.message])
      throw new TRPCError({ code: REFUSALS[err.message] as 'BAD_REQUEST' | 'CONFLICT', message: err.message })
    if (err instanceof AppError && err.statusCode === 404)
      throw new TRPCError({ code: 'NOT_FOUND', message: err.message })
    throw err
  }

  await createAuditLog({
    userId: ctx.userId,
    userEmail: ctx.email || 'unknown',
    action: 'CREATE',
    entityType: 'stock',
    entityId: input.productId,
    metadata: {
      procedure: 'stock.fillAtCounter',
      counterFill: true,
      productName: result.productName,
      outletId: input.outletId,
      quantity: input.quantity,
      previousStock: result.previousStock,
      newStock: result.newStock,
      note: input.note?.trim() || null,
      offline: input.offline ?? null,
    },
  })
  return result
}

type Claim = { claimed: boolean; status: string; result: unknown; error: string | null }

/**
 * An offline fill from the quick cashier, applied once per fill id (offline_ops, migration 057): a resend after a
 * lost response returns the stored outcome instead of bringing the goods in twice.
 */
export async function fillStockAtCounterOnce(
  ctx: CounterFillContext,
  input: CounterFillRequest & { offline: NonNullable<CounterFillRequest['offline']> },
): Promise<FillStockAtCounterResult & { replayed?: boolean }> {
  const { data, error } = await supabaseAdmin.rpc('claim_offline_op', {
    p_tenant_id: ctx.tenantId,
    p_op_id: input.offline.fillId,
    p_kind: 'stock.fill',
    p_user_id: ctx.userId,
    p_device_id: input.offline.deviceId ?? null,
    p_occurred_at: input.offline.occurredAt,
  })
  if (error) throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: error.message })
  const claim = (data as Claim[])[0]
  if (!claim.claimed) {
    if (claim.status === 'done') return { ...(claim.result as FillStockAtCounterResult), replayed: true }
    if (claim.status === 'failed') throw new TRPCError({ code: 'BAD_REQUEST', message: claim.error ?? 'FAILED' })
    throw new TRPCError({ code: 'CONFLICT', message: 'IN_PROGRESS' })
  }

  // A failed mark leaves the claim 'processing'; it is taken over later and the fill sent again, which the
  // database answers with the movement already recorded under the fill id (migration 088).
  const mark = async (fields: Record<string, unknown>) => {
    const { error: markError } = await supabaseAdmin
      .from('offline_ops')
      .update({ ...fields, updated_at: new Date().toISOString() })
      .eq('tenant_id', ctx.tenantId)
      .eq('op_id', input.offline.fillId)
    if (markError)
      logger.warn('Offline stock fill applied but not marked', {
        fillId: input.offline.fillId,
        error: markError.message,
      })
  }
  try {
    const result = await fillStockAtCounter(ctx, input)
    await mark({ status: 'done', result })
    return result
  } catch (err) {
    if (err instanceof TRPCError && ['BAD_REQUEST', 'NOT_FOUND', 'FORBIDDEN', 'CONFLICT'].includes(err.code)) {
      await mark({ status: 'failed', error: err.message })
    } else {
      // Not a refusal: let the next send claim it again.
      await supabaseAdmin
        .from('offline_ops')
        .delete()
        .eq('tenant_id', ctx.tenantId)
        .eq('op_id', input.offline.fillId)
        .eq('status', 'processing')
    }
    throw err
  }
}
