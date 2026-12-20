import { supabaseAdmin } from '@/infra/supabase/server'

/**
 * A sale keeps only `card` for a debit or credit card payment; its payment row knows which. Returns, per sale id,
 * 'debit' or 'credit' when the payment says so, for the transactions list and the reprinted receipt.
 */
export async function cardKindBySale(tenantId: string, saleIds: string[]): Promise<Map<string, 'debit' | 'credit'>> {
  const kinds = new Map<string, 'debit' | 'credit'>()
  if (saleIds.length === 0) return kinds
  const { data, error } = await supabaseAdmin
    .from('payments')
    .select('transaction_id, payment_method_id')
    .eq('tenant_id', tenantId)
    .in('transaction_id', saleIds)
  if (error) throw new Error(`Failed to read sale payments: ${error.message}`)
  const methodIds = [...new Set((data ?? []).map((p) => p.payment_method_id).filter((id): id is string => !!id))]
  if (methodIds.length === 0) return kinds
  const { data: methods, error: methodError } = await supabaseAdmin
    .from('payment_methods')
    .select('id, code')
    .in('id', methodIds)
  if (methodError) throw new Error(`Failed to read payment methods: ${methodError.message}`)
  const codeById = new Map((methods ?? []).map((m) => [m.id, m.code]))
  for (const p of data ?? []) {
    const code = p.payment_method_id ? codeById.get(p.payment_method_id) : undefined
    if (p.transaction_id && code === 'debit_card') kinds.set(p.transaction_id, 'debit')
    if (p.transaction_id && code === 'credit_card') kinds.set(p.transaction_id, 'credit')
  }
  return kinds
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
