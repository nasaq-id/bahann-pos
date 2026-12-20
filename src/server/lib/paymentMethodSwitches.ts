import { TRPCError } from '@trpc/server'
import { supabaseAdmin } from '@/infra/supabase/server'
import { createAuditLog } from '@/lib/audit'
import {
  resolveStoreMethods,
  switchRefusal,
  type MethodMissing,
  type MethodWarning,
} from '@/lib/payment/methodReadiness'

// The account fields readiness looks at, read one by one: the QRIS image (up to 2 MB of base64) is never fetched here,
// only whether it is there (qrisImageSaved), so the cashier's method list stays small.
const METHOD_COLUMNS =
  'id, code, name, type, is_active, requires_confirmation, icon, instructions, display_order, tenant_id, fee_amount, fee_percentage, ' +
  'bank_name:account_details->>bankName, account_number:account_details->>accountNumber, ' +
  'account_holder:account_details->>accountHolder, phone:account_details->>phone, qris_payload:account_details->>qrisPayload'

interface MethodRow {
  id: string
  code: string
  name: string
  type: string
  is_active: boolean | null
  requires_confirmation: boolean | null
  icon: string | null
  instructions: string | null
  display_order: number | null
  tenant_id: string | null
  fee_amount: number | null
  fee_percentage: number | null
  bank_name: string | null
  account_number: string | null
  account_holder: string | null
  phone: string | null
  qris_payload: string | null
}

/** Whether the store's own QRIS row holds an image, without reading the image. */
async function qrisImageSaved(tenantId: string): Promise<boolean> {
  const { data, error } = await supabaseAdmin
    .from('payment_methods')
    .select('id')
    .eq('tenant_id', tenantId)
    .eq('code', 'qris_static')
    .not('account_details->>imageBase64', 'is', null)
    .neq('account_details->>imageBase64', '')
    .limit(1)
  if (error) throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: error.message })
  return (data ?? []).length > 0
}

/**
 * The platform templates and the store's own rows, each with the account fields readiness needs as account_details
 * (the QRIS image only as a marker that it exists). Keep on the server: it holds the store's account numbers.
 */
export async function readStoreMethodRows(tenantId: string) {
  const [{ data, error }, hasQrisImage] = await Promise.all([
    supabaseAdmin
      .from('payment_methods')
      .select(METHOD_COLUMNS)
      .or(`tenant_id.eq.${tenantId},tenant_id.is.null`)
      .order('display_order', { ascending: true })
      .returns<MethodRow[]>(),
    qrisImageSaved(tenantId),
  ])
  if (error) throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: error.message })
  return (data ?? []).map(({ bank_name, account_number, account_holder, phone, qris_payload, ...row }) => ({
    ...row,
    account_details:
      row.tenant_id === tenantId
        ? {
            bankName: bank_name,
            accountNumber: account_number,
            accountHolder: account_holder,
            phone,
            qrisPayload: qris_payload,
            imageBase64: row.code === 'qris_static' && hasQrisImage ? 'saved' : null,
          }
        : null,
  }))
}

export interface PaymentMethodSwitch {
  code: string
  name: string
  ready: boolean
  missing: MethodMissing | null
  warning: MethodWarning | null
  active: boolean
  alwaysOn: boolean
}

/** The store's payment methods with whether each is ready and switched on; no account details. */
export async function listPaymentMethodSwitches(tenantId: string): Promise<PaymentMethodSwitch[]> {
  const rows = await readStoreMethodRows(tenantId)
  return resolveStoreMethods(rows, tenantId).map((m) => ({
    code: m.code,
    name: m.name,
    ready: m.ready,
    missing: m.missing,
    warning: m.warning,
    active: m.active,
    alwaysOn: m.alwaysOn,
  }))
}

/**
 * Switches one method on or off for one store. Refuses to turn cash off or to turn on a method that is not ready.
 * A method the store has no row for (debit, credit) gets its own row copied from the template; the template, shared
 * by every store, is never changed. Writes an audit entry.
 */
export async function setPaymentMethodSwitch(args: {
  tenantId: string
  code: string
  active: boolean
  actor: { userId: string; email: string }
  /** 'owner' from the store's settings, 'superadmin' from the tenant page. */
  via: 'owner' | 'superadmin'
}): Promise<PaymentMethodSwitch[]> {
  const { tenantId, code, active } = args
  const rows = await readStoreMethodRows(tenantId)
  const method = resolveStoreMethods(rows, tenantId).find((m) => m.code === code) ?? null
  const refusal = switchRefusal(method, active)
  if (refusal) throw new TRPCError({ code: 'BAD_REQUEST', message: refusal })
  const current = method!

  if (current.alwaysOn || current.active === active) return listPaymentMethodSwitches(tenantId)

  const own = rows.find((r) => r.code === code && r.tenant_id === tenantId)
  const before = current.active
  if (own) {
    const { error } = await supabaseAdmin
      .from('payment_methods')
      .update({ is_active: active, updated_at: new Date().toISOString() })
      .eq('id', own.id)
      .eq('tenant_id', tenantId)
    if (error) throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: error.message })
  } else {
    const template = rows.find((r) => r.code === code && r.tenant_id === null)
    if (!template) throw new TRPCError({ code: 'NOT_FOUND', message: 'Metode pembayaran ini tidak dikenal.' })
    const { error } = await supabaseAdmin.from('payment_methods').insert({
      code,
      tenant_id: tenantId,
      name: template.name,
      type: template.type,
      requires_confirmation: template.requires_confirmation,
      icon: template.icon,
      instructions: template.instructions,
      fee_amount: template.fee_amount,
      fee_percentage: template.fee_percentage,
      display_order: template.display_order,
      account_details: null,
      is_active: active,
    })
    if (error) throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: error.message })
  }

  await createAuditLog({
    userId: args.actor.userId,
    userEmail: args.actor.email,
    action: 'UPDATE',
    entityType: 'payment',
    entityId: own?.id,
    tenantId,
    changes: { before: { [code]: before }, after: { [code]: active } },
    metadata: { action: 'set_payment_method_active', code, via: args.via },
  })

  return listPaymentMethodSwitches(tenantId)
}
