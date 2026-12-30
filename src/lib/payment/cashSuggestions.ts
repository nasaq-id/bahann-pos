/**
 * The quick cash buttons next to "Uang Pas": the round amounts a customer is likely to hand over for this total,
 * smallest first. Each is the total rounded up to a step of the rupiah notes (5rb, 10rb, 20rb, 50rb, 100rb, 500rb,
 * 1jt), so a Rp325.000 bill offers 330rb, 340rb, 350rb and 400rb, and a Rp37.500 one 40rb, 50rb and 100rb.
 * Before there is a total, the usual notes.
 */
const STEPS = [5_000, 10_000, 20_000, 50_000, 100_000, 500_000, 1_000_000]
const DEFAULT_NOTES = [20_000, 50_000, 100_000, 200_000]

export function cashSuggestions(total: number, count = 4): number[] {
  const exact = Math.ceil(total)
  if (!(exact > 0)) return DEFAULT_NOTES.slice(0, count)
  // Nobody pays a Rp20.000 bill with Rp1.000.000: at most five times the bill (and always up to 100rb).
  const ceiling = Math.max(exact * 5, 100_000)
  const amounts = new Set<number>()
  for (const step of STEPS) {
    const rounded = Math.ceil(exact / step) * step
    if (rounded > exact && rounded <= ceiling) amounts.add(rounded)
  }
  return [...amounts].sort((a, b) => a - b).slice(0, count)
}

/** 20000 → "20rb", 1500000 → "1,5jt": the label on a quick cash button. */
export function cashLabel(amount: number): string {
  if (amount >= 1_000_000) return `${(amount / 1_000_000).toLocaleString('id-ID', { maximumFractionDigits: 2 })}jt`
  if (amount >= 1_000) return `${(amount / 1_000).toLocaleString('id-ID', { maximumFractionDigits: 1 })}rb`
  return amount.toLocaleString('id-ID')
}
