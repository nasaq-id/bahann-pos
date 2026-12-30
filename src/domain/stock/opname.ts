/** Largest quantity one product may be counted at (migration 089 checks the same). */
export const OPNAME_MAX_COUNT = 999_999

/**
 * The difference a count makes against the level the app showed when the product was counted: positive means more
 * on the shelf than recorded. A product never counted at the outlet (no level) starts from zero. `onNotes` is what
 * the outlet's open service notes held of it then: those parts are on motors, not on the shelf, and the books keep
 * them until the notes are paid (migration 090), so they are added to what was counted.
 * Posting (public.stock_opname_post) works from the level at posting time instead, so a sale made after the count is
 * not undone; this is the preview the counter sees.
 */
export function opnameDifference(counted: number, systemAtCount: number | null, onNotes = 0): number {
  return counted + onNotes - (systemAtCount ?? 0)
}

/**
 * What a count field holds: a whole number from 0 to OPNAME_MAX_COUNT, null for an empty field (the product is taken
 * out of the count), undefined for anything else (the field goes back to what it had).
 */
export function parseCount(text: string): number | null | undefined {
  const trimmed = text.trim()
  if (trimmed === '') return null
  if (!/^\d+$/.test(trimmed)) return undefined
  const value = Number(trimmed)
  return value <= OPNAME_MAX_COUNT ? value : undefined
}
