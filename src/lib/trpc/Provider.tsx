'use client'

import { MutationCache, QueryCache, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { httpBatchLink } from '@trpc/client'
import { useState } from 'react'
import { trpc } from './client'
import superjson from 'superjson'
import { authFetch } from './authFetch'

/**
 * Get base URL for tRPC requests
 */
function getBaseUrl() {
  if (typeof window !== 'undefined') return ''
  if (process.env.VERCEL_URL) return `https://${process.env.VERCEL_URL}`
  return `http://localhost:${process.env.PORT ?? 3000}`
}

/** Fired when the server refuses a call because the impersonation this screen shows is over. */
export const IMPERSONATION_ENDED_EVENT = 'lakupos:impersonation-ended'

function reportImpersonationEnded(error: unknown) {
  if (typeof window === 'undefined') return
  if ((error as { message?: string } | null)?.message === 'IMPERSONATION_ENDED') {
    window.dispatchEvent(new Event(IMPERSONATION_ENDED_EVENT))
  }
}

export function TRPCProvider({ children }: { children: React.ReactNode }) {
  const [queryClient] = useState(
    () =>
      new QueryClient({
        // A store call refused because the impersonation is over makes the screen leave it at once
        // (src/components/layout/ImpersonationGuard.tsx), wherever the call was made.
        queryCache: new QueryCache({ onError: reportImpersonationEnded }),
        mutationCache: new MutationCache({ onError: reportImpersonationEnded }),
        defaultOptions: {
          queries: {
            staleTime: 5 * 60 * 1000, // 5 minutes (reduce API calls)
            gcTime: 10 * 60 * 1000, // 10 minutes (keep in memory)
            refetchOnWindowFocus: false, // Don't refetch on window focus
            refetchOnReconnect: true, // Refetch on network reconnect
            // Retry failed requests twice, but not one refused because the impersonation is over.
            retry: (failureCount, error) =>
              (error as { message?: string } | null)?.message !== 'IMPERSONATION_ENDED' && failureCount < 2,
            retryDelay: (attemptIndex) => Math.min(1000 * 2 ** attemptIndex, 30000),
          },
          mutations: {
            // Never re-send a mutation by itself: a refused approval, void or refund (wrong PIN, no permission, over
            // the limit) would be sent twice, and a PIN typo would count twice toward the lockout. Checkout keeps
            // its own retries under one transaction number (src/lib/pos/saleAttempt.ts).
            retry: false,
          },
        },
      }),
  )

  const [trpcClient] = useState(() =>
    trpc.createClient({
      links: [
        httpBatchLink({
          url: `${getBaseUrl()}/api/trpc`,
          transformer: superjson,
          // httpOnly cookies carry the session; authFetch renews an expired
          // access token once and replays the request.
          fetch: authFetch,
        }),
      ],
    }),
  )

  return (
    <trpc.Provider client={trpcClient} queryClient={queryClient}>
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    </trpc.Provider>
  )
}
