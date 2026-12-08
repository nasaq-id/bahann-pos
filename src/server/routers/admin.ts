import { z } from 'zod'
import { TRPCError } from '@trpc/server'
import { router, adminProcedure } from '../trpc'

export const adminRouter = router({
  /** Was a tenant admin's "reset all data"; now refused (see below). Kept so older screens get a clear answer. */
  resetAllData: adminProcedure
    .input(
      z.object({
        confirmText: z.literal('RESET ALL DATA'),
        keepOutlets: z.boolean().default(true),
        keepUsers: z.boolean().default(true),
      }),
    )
    .mutation(async () => {
      // Reset deleted part of a tenant's data and stopped silently when payments or approvals referenced a sale,
      // and it would wipe the append-only sale history. It moves to the superadmin panel as one database
      // transaction for trial tenants only (docs/ACID_AUDIT_REPORT.md, decision 2); until then it is off.
      throw new TRPCError({
        code: 'FORBIDDEN',
        message: 'Reset data sekarang hanya bisa dilakukan oleh tim Laku POS. Hubungi kami.',
      })
    }),
})
