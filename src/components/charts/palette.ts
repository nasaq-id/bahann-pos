/**
 * Chart colours, all from the app's tokens (globals.css) and the dashboard's palette: Laku teal first, then amber,
 * light teal, coral and a slate blue. Recharts takes plain colour strings, so they are written out here once.
 */
export const CHART_PALETTE = {
  primary: '#0F5F56',
  primaryLight: '#5FB3A6',
  amber: '#E9A23B',
  teal: '#3FB3A3',
  coral: '#E3734B',
  slate: '#3B5FB0',
  /** Grid lines and the tooltip border. */
  grid: '#EEF0F0',
  border: '#E4E6E7',
  /** Axis labels: text-muted-soft, readable on white. */
  axis: '#6F776F',
  fg: '#17201D',
} as const

/** One colour per category or series, in order. */
export const CHART_SERIES = [
  CHART_PALETTE.primary,
  CHART_PALETTE.amber,
  CHART_PALETTE.teal,
  CHART_PALETTE.coral,
  CHART_PALETTE.slate,
  '#9A5B05',
  '#5F675F',
]
