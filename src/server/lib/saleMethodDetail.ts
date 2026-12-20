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
