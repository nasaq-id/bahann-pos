import { supabaseAdmin } from '@/infra/supabase/server'
import { saleMethod, type SalePaymentCode } from '@/domain/sales/saleMethod'

/**
 * A sale keeps only a broad kind: `card` for a debit or credit card, `ewallet` for QRIS too. Its payment row knows the
 * method; returns, per sale id, 'debit', 'credit' or 'qris' when the payment says so, for the transactions list and
 * the reprinted receipt (`saleMethod` in src/domain/sales/saleMethod.ts).
 */
export async function methodDetailBySale(tenantId: string, saleIds: string[]): Promise<Map<string, string>> {
  const details = new Map<string, string>()
  if (saleIds.length === 0) return details
  const { data, error } = await supabaseAdmin
    .from('payments')
    .select('transaction_id, status, payment_method_id')
    .eq('tenant_id', tenantId)
    .in('transaction_id', saleIds)
  if (error) throw new Error(`Failed to read sale payments: ${error.message}`)
  const methodIds = [...new Set((data ?? []).map((p) => p.payment_method_id).filter((id): id is string => !!id))]
  if (methodIds.length === 0) return details
  const { data: methods, error: methodError } = await supabaseAdmin
    .from('payment_methods')
    .select('id, code')
    .in('id', methodIds)
  if (methodError) throw new Error(`Failed to read payment methods: ${methodError.message}`)
  const codeById = new Map((methods ?? []).map((m) => [m.id as string, m.code as string]))
  const bySale = new Map<string, SalePaymentCode[]>()
  for (const p of data ?? []) {
    if (!p.transaction_id) continue
    const list = bySale.get(p.transaction_id) ?? []
    list.push({ code: p.payment_method_id ? codeById.get(p.payment_method_id) : null, status: p.status })
    bySale.set(p.transaction_id, list)
  }
  for (const [saleId, payments] of bySale) {
    const detail = saleMethod(null, payments)
    if (detail) details.set(saleId, detail)
  }
  return details
}

/** The service note a sale paid, as its receipt prints it: plate, vehicle, mechanic, odometer and member. */
export interface SaleServiceNote {
  plate: string
  vehicle?: string
  mechanic?: string
  odometerKm: number | null
  member?: { name: string; code: string | null }
}

export async function serviceNoteOfSale(tenantId: string, saleId: string): Promise<SaleServiceNote | null> {
  const { data, error } = await supabaseAdmin
    .from('service_orders')
    .select(
      'odometer_km, vehicles(plate_number, brand, model), mechanics(name), customers(name, is_member, member_code)',
    )
    .eq('tenant_id', tenantId)
    .eq('transaction_id', saleId)
    .maybeSingle()
  if (error) throw new Error(`Failed to read the sale's service note: ${error.message}`)
  // PostgREST gives a to-one embed as an object; the client's types allow an array too.
  const one = <T>(v: T | T[] | null | undefined): T | null => (Array.isArray(v) ? (v[0] ?? null) : (v ?? null))
  const vehicle = one<{ plate_number: string; brand: string | null; model: string | null }>(data?.vehicles)
  if (!data || !vehicle) return null
  const customer = one<{ name: string; is_member: boolean; member_code: string | null }>(data.customers)
  const mechanic = one<{ name: string }>(data.mechanics)
  return {
    plate: vehicle.plate_number,
    vehicle: [vehicle.brand, vehicle.model].filter(Boolean).join(' ') || undefined,
    mechanic: mechanic?.name ?? undefined,
    odometerKm: data.odometer_km,
    member: customer?.is_member ? { name: customer.name, code: customer.member_code } : undefined,
  }
}
