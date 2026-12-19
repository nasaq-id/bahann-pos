import { fetchRequestHandler } from '@trpc/server/adapters/fetch'
import { appRouter } from '@/server/routers/_app'
import { createContext } from '@/server/trpc'
import { logFailedCall } from '@/server/lib/errorReport'

const handler = (req: Request) =>
  fetchRequestHandler({
    endpoint: '/api/trpc',
    req,
    router: appRouter,
    createContext,
    // Every failed call leaves one line in the server log: procedure, caller, error and where in src/ it was thrown.
    onError({ error, path, type, ctx }) {
      logFailedCall({ error, path, type, userId: ctx?.userId, tenantId: ctx?.session?.tenantId })
    },
  })

export { handler as GET, handler as POST }
