import { TRPCError } from '@trpc/server'
import { supabaseAdmin } from '@/infra/supabase/server'

/**
 * A customer (member) chosen at the quick cashier for a sale: it must be one of this store's own customers. Kept on
 * the sale (transactions.customer_id), so a member's purchases add up for later member rules; a sale with a labour
 * line also earns a stamp, as a service note does.
 */
export async function assertSaleCustomer(tenantId: string, customerId: string): Promise<void> {
  const { data, error } = await supabaseAdmin
    .from('customers')
    .select('id')
    .eq('id', customerId)
    .eq('tenant_id', tenantId)
    .maybeSingle()
  if (error) throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: error.message })
  if (!data) throw new TRPCError({ code: 'BAD_REQUEST', message: 'Pelanggan tidak ditemukan di toko ini' })
}
