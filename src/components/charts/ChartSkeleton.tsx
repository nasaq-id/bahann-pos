/**
 * Loading skeleton for chart components
 * Shown while lazy-loaded chart components are being fetched
 */
export function ChartSkeleton() {
  return (
    <div className="h-64 w-full animate-pulse">
      <div className="h-full w-full bg-surface-soft rounded-lg flex items-center justify-center">
        <div className="text-center">
          <div className="inline-block h-8 w-8 animate-spin rounded-full border-4 border-solid border-primary border-r-transparent"></div>
          <p className="mt-4 text-sm text-muted">Loading chart...</p>
        </div>
      </div>
    </div>
  )
}
