/** Keys that carry a product's cost price (HPP) in rows and in plans stored as JSON. */
const COST_KEYS = new Set(['cost', 'unitCost', 'unit_cost', 'costPrice', 'cost_price'])

/**
 * A copy of the value without any cost price, at any depth: for users who may not see reports (cashiers), the way
 * product rows drop cost_price. Other values are returned as they are.
 */
export function withoutCostFields<T>(value: T): T {
  if (Array.isArray(value)) return value.map((v) => withoutCostFields(v)) as T
  if (value && typeof value === 'object' && !(value instanceof Date)) {
    const out: Record<string, unknown> = {}
    for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
      if (!COST_KEYS.has(key)) out[key] = withoutCostFields(v)
    }
    return out as T
  }
  return value
}
