import {
  Banknote,
  ClipboardCheck,
  PackagePlus,
  QrCode,
  ShoppingCart,
  Store,
  UserPlus,
  Warehouse,
  Wrench,
} from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import type { SetupGuide, SetupStep, SetupStepKey } from '@/domain/services/SetupGuide'

export const STEP_ICONS: Record<SetupStepKey, LucideIcon> = {
  businessType: Store,
  outletAddress: Store,
  products: PackagePlus,
  stock: Warehouse,
  mechanics: Wrench,
  payments: QrCode,
  staff: UserPlus,
  firstSale: ShoppingCart,
  closeShift: Banknote,
}

export const GUIDE_ICON = ClipboardCheck

/**
 * The i18n key of a step's text. A workshop's first sale is a service note, so it reads differently.
 * Keys: setupGuide.step.<key>.title / .body / .cta.
 */
export function stepText(step: SetupStep, part: 'title' | 'body' | 'cta'): string {
  const key = step.key === 'firstSale' && step.href === '/pos/notes' ? 'firstSaleWorkshop' : step.key
  return `setupGuide.step.${key}.${part}`
}

/** 1-based number of a required step among the required ones (optional steps are not numbered). */
export function stepNumber(guide: SetupGuide, step: SetupStep): number | null {
  if (step.optional) return null
  const required = guide.phases.flatMap((p) => p.steps).filter((s) => !s.optional)
  return required.findIndex((s) => s.key === step.key) + 1
}

/** Whether the page at `pathname` is where the step is done. */
export function isStepPage(step: SetupStep, pathname: string): boolean {
  return pathname === step.href || pathname.startsWith(`${step.href}/`)
}
