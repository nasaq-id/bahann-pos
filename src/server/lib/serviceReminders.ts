import { supabaseAdmin } from '@/infra/supabase/server'
import { addDays, businessDate } from '@/lib/business/timezone'
import { normalizeWaNumber } from '@/lib/business/whatsappText'
import {
  daysUntil,
  fillReminderMessage,
  nextServiceDue,
  type DueBasis,
  type ServiceVisit,
} from '@/domain/services/ServiceReminder'

/**
 * The motors whose next service is due, for the reminders a workshop sends from its own WhatsApp (migration 080,
 * src/domain/services/ServiceReminder.ts). Listed from 3 days before the due day until half a year after it; not a
 * motor that is in the workshop now, one whose reminder for its last visit was sent or skipped (or is put off), nor a
 * customer who asked not to be reminded. A motor with no phone number is listed too, so someone fills it in.
 */

/** Listed this many days before the due day. */
export const REMINDER_LEAD_DAYS = 3
/** Not listed once this many days late: the customer has most likely gone elsewhere. */
export const REMINDER_MAX_LATE_DAYS = 180
/** Visits further back than this do not count. */
const HISTORY_DAYS = 400

export interface ReminderSettings {
  days: number
  km: number
  message: string | null
}

export interface DueReminder {
  vehicleId: string
  plate: string
  motor: string | null
  customerId: string
  customerName: string
  /** 62…, ready for wa.me; null when the customer has no usable number. */
  phone: string | null
  visitId: string
  lastDay: string
  dueDay: string
  /** Days to the due day; negative once late. */
  daysLeft: number
  intervalDays: number
  basis: DueBasis
  /** What was done on the last visit (item names). */
  lastWork: string[]
  message: string
}

type Row = Record<string, unknown>

export async function reminderSettings(tenantId: string): Promise<ReminderSettings & { store: string }> {
  const { data } = await supabaseAdmin
    .from('tenants')
    .select('name, display_name, service_reminder_days, service_reminder_km, service_reminder_message')
    .eq('id', tenantId)
    .maybeSingle()
  const t = (data ?? {}) as Row
  return {
    days: (t.service_reminder_days as number) ?? 60,
    km: (t.service_reminder_km as number) ?? 2000,
    message: (t.service_reminder_message as string | null) ?? null,
    store: (t.display_name as string | null)?.trim() || (t.name as string) || 'bengkel kami',
  }
}

/** The motors due for a reminder at the given outlets (by the outlet of their last visit), soonest first. */
export async function listDueReminders(
  tenantId: string,
  outletIds: string[],
  today = businessDate(),
): Promise<DueReminder[]> {
  if (outletIds.length === 0) return []
  const settings = await reminderSettings(tenantId)
  const since = new Date(Date.now() - HISTORY_DAYS * 86_400_000).toISOString()

  const visits: Row[] = []
  for (let from = 0; from < 20_000; from += 1000) {
    const { data, error } = await supabaseAdmin
      .from('service_orders')
      .select('id, vehicle_id, customer_id, outlet_id, closed_at, odometer_km, transaction_id, status')
      .eq('tenant_id', tenantId)
      .in('status', ['paid', 'open'])
      .or(`status.eq.open,closed_at.gte.${since}`)
      .order('closed_at', { ascending: true, nullsFirst: false })
      .range(from, from + 999)
    if (error) throw new Error(`read service notes: ${error.message}`)
    visits.push(...(data ?? []))
    if (!data || data.length < 1000) break
  }

  const inWorkshop = new Set(visits.filter((v) => v.status === 'open').map((v) => v.vehicle_id as string))
  const byVehicle = new Map<string, Row[]>()
  for (const v of visits) {
    if (v.status !== 'paid' || !v.closed_at) continue
    const list = byVehicle.get(v.vehicle_id as string) ?? []
    list.push(v)
    byVehicle.set(v.vehicle_id as string, list)
  }

  const due: {
    vehicleId: string
    last: Row
    dueDay: string
    daysLeft: number
    intervalDays: number
    basis: DueBasis
    lastDay: string
  }[] = []
  for (const [vehicleId, rows] of byVehicle) {
    if (inWorkshop.has(vehicleId)) continue
    const last = rows[rows.length - 1]
    if (!outletIds.includes(last.outlet_id as string)) continue
    const history: ServiceVisit[] = rows.map((r) => ({
      day: businessDate(new Date(r.closed_at as string)),
      km: (r.odometer_km as number | null) ?? null,
    }))
    const next = nextServiceDue(history, { storeDays: settings.days, kmInterval: settings.km })
    if (!next) continue
    const daysLeft = daysUntil(next.dueDay, today)
    if (daysLeft > REMINDER_LEAD_DAYS || daysLeft < -REMINDER_MAX_LATE_DAYS) continue
    due.push({ vehicleId, last, ...next, daysLeft })
  }
  if (due.length === 0) return []

  const visitIds = due.map((d) => d.last.id as string)
  const vehicleIds = due.map((d) => d.vehicleId)
  const saleIds = due.map((d) => d.last.transaction_id as string | null).filter((id): id is string => !!id)
  const [
    { data: done, error: doneError },
    { data: vehicles, error: vehicleError },
    { data: items, error: itemsError },
  ] = await Promise.all([
    supabaseAdmin
      .from('service_reminders')
      .select('service_order_id, action, snooze_until')
      .eq('tenant_id', tenantId)
      .in('service_order_id', visitIds),
    supabaseAdmin
      .from('vehicles')
      .select('id, plate_number, brand, model, customer_id')
      .eq('tenant_id', tenantId)
      .in('id', vehicleIds),
    saleIds.length
      ? supabaseAdmin.from('transaction_items').select('transaction_id, product_name').in('transaction_id', saleIds)
      : Promise.resolve({ data: [] as Row[], error: null }),
  ])
  if (doneError) throw new Error(`read reminders: ${doneError.message}`)
  if (vehicleError) throw new Error(`read motors: ${vehicleError.message}`)
  if (itemsError) throw new Error(`read last work: ${itemsError.message}`)

  const handled = new Set<string>()
  for (const r of (done ?? []) as Row[]) {
    if (r.action !== 'snoozed' || (r.snooze_until as string) > today) handled.add(r.service_order_id as string)
  }
  const vehicleById = new Map(((vehicles ?? []) as Row[]).map((v) => [v.id as string, v]))
  const customerIds = [
    ...new Set(
      due
        .map((d) => (vehicleById.get(d.vehicleId)?.customer_id ?? d.last.customer_id) as string | null)
        .filter((id): id is string => !!id),
    ),
  ]
  const { data: customers, error: customerError } = customerIds.length
    ? await supabaseAdmin
        .from('customers')
        .select('id, name, phone, service_reminders_off')
        .eq('tenant_id', tenantId)
        .in('id', customerIds)
    : { data: [] as Row[], error: null }
  if (customerError) throw new Error(`read customers: ${customerError.message}`)
  const customerById = new Map(((customers ?? []) as Row[]).map((c) => [c.id as string, c]))
  const workBySale = new Map<string, string[]>()
  for (const i of (items ?? []) as Row[]) {
    const list = workBySale.get(i.transaction_id as string) ?? []
    list.push(i.product_name as string)
    workBySale.set(i.transaction_id as string, list)
  }

  const out: DueReminder[] = []
  for (const d of due) {
    if (handled.has(d.last.id as string)) continue
    const vehicle = vehicleById.get(d.vehicleId)
    const customer = customerById.get((vehicle?.customer_id ?? d.last.customer_id) as string)
    if (!vehicle || !customer || customer.service_reminders_off) continue
    const motor = [vehicle.brand, vehicle.model].filter(Boolean).join(' ') || null
    const name = customer.name as string
    out.push({
      vehicleId: d.vehicleId,
      plate: vehicle.plate_number as string,
      motor,
      customerId: customer.id as string,
      customerName: name,
      phone: normalizeWaNumber(customer.phone as string | null),
      visitId: d.last.id as string,
      lastDay: d.lastDay,
      dueDay: d.dueDay,
      daysLeft: d.daysLeft,
      intervalDays: d.intervalDays,
      basis: d.basis,
      lastWork: (workBySale.get(d.last.transaction_id as string) ?? []).slice(0, 4),
      message: fillReminderMessage(settings.message, {
        name,
        plate: vehicle.plate_number as string,
        motor,
        lastDay: d.lastDay,
        store: settings.store,
      }),
    })
  }
  return out.sort((a, b) => a.daysLeft - b.daysLeft)
}

/** Records what was done about the reminder after a visit: sent, put off for some days, or skipped. */
export async function recordReminder(input: {
  tenantId: string
  userId: string
  vehicleId: string
  visitId: string
  action: 'sent' | 'snoozed' | 'skipped'
  snoozeDays?: number
}): Promise<void> {
  const { data: visit } = await supabaseAdmin
    .from('service_orders')
    .select('id')
    .eq('tenant_id', input.tenantId)
    .eq('id', input.visitId)
    .eq('vehicle_id', input.vehicleId)
    .eq('status', 'paid')
    .maybeSingle()
  if (!visit) throw new Error('VISIT_NOT_FOUND')
  const { error } = await supabaseAdmin.from('service_reminders').insert({
    tenant_id: input.tenantId,
    vehicle_id: input.vehicleId,
    service_order_id: input.visitId,
    action: input.action,
    snooze_until: input.action === 'snoozed' ? addDays(businessDate(), input.snoozeDays ?? 7) : null,
    created_by: input.userId,
  })
  if (error) throw new Error(`record reminder: ${error.message}`)
}
