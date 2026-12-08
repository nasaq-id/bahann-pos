'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { Plus, IdCard, MessageCircle, Wrench, Ticket } from 'lucide-react'
import { PageHeader } from '@/components/ui/PageHeader'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { Modal } from '@/components/ui/Modal'
import { ModalFooter } from '@/components/ui/ModalFooter'
import { Banner } from '@/components/ui/Banner'
import { EmptyState } from '@/components/ui/EmptyState'
import { ErrorState } from '@/components/ui/ErrorState'
import { DataTable, type DataColumn } from '@/components/ui/DataTable'
import { FilterRow, FilterSearch } from '@/components/ui/FilterBar'
import { trpc } from '@/lib/trpc/client'
import { useLanguage } from '@/lib/i18n/LanguageContext'
import { workshopErrorMessage } from '@/lib/workshop/errors'
import { formatCurrency } from '@/lib/utils'

/** 0812… → https://wa.me/62812… (WhatsApp wants the country code without +). */
function whatsappLink(phone: string): string {
  const digits = phone.replace(/\D/g, '')
  return `https://wa.me/${digits.startsWith('0') ? `62${digits.slice(1)}` : digits}`
}

const NEW_FORM_ID = 'new-member-form'

export default function MembersPage() {
  const router = useRouter()
  const { t, language } = useLanguage()
  const [search, setSearch] = useState('')
  const [query, setQuery] = useState('')
  const [newOpen, setNewOpen] = useState(false)
  const [form, setForm] = useState({ name: '', phone: '', member: true })
  const [formError, setFormError] = useState('')

  useEffect(() => {
    const timer = setTimeout(() => setQuery(search.trim()), 250)
    return () => clearTimeout(timer)
  }, [search])

  const customers = trpc.workshop.customers.list.useQuery({ query })
  const list = customers.data?.customers ?? []
  type Customer = (typeof list)[number]
  const stampsRequired = customers.data?.stampsRequired ?? null
  const shortDate = (iso: string) =>
    new Date(iso).toLocaleDateString(language === 'en' ? 'en-GB' : 'id-ID', {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
    })
  const create = trpc.workshop.customers.create.useMutation()

  const openNew = () => {
    setFormError('')
    setNewOpen(true)
  }
  const submit = async () => {
    setFormError('')
    try {
      const c = await create.mutateAsync({ name: form.name, phone: form.phone || null, enrollAsMember: form.member })
      setNewOpen(false)
      setForm({ name: '', phone: '', member: true })
      router.push(`/members/${c.id}`)
    } catch (err) {
      setFormError(workshopErrorMessage(err, language))
    }
  }

  const nameCell = (c: Customer) => (
    <Link
      href={`/members/${c.id}`}
      onClick={(e) => e.stopPropagation()}
      className="font-semibold text-fg hover:text-primary hover:underline"
    >
      {c.name}
    </Link>
  )
  const phoneLink = (c: Customer) =>
    c.phone ? (
      <a
        href={whatsappLink(c.phone)}
        target="_blank"
        rel="noopener noreferrer"
        onClick={(e) => e.stopPropagation()}
        title={t('workshop.members.whatsapp')}
        className="inline-flex items-center gap-1 text-xs text-primary hover:underline"
      >
        <MessageCircle className="h-3.5 w-3.5" aria-hidden /> {c.phone}
      </a>
    ) : (
      <span className="text-xs text-muted-soft">—</span>
    )
  const plates = (c: Customer) =>
    c.summary.vehicles.length === 0 ? (
      <p className="text-xs text-muted-soft">{t('workshop.members.noVehicles')}</p>
    ) : (
      c.summary.vehicles.map((v) => (
        <p key={v.plateNumber} className="truncate text-xs text-muted">
          <span className="font-mono font-semibold text-fg">{v.plateNumber}</span>
          {(v.brand || v.model) && <span> · {[v.brand, v.model].filter(Boolean).join(' ')}</span>}
        </p>
      ))
    )
  const lastService = (c: Customer) =>
    c.summary.visits > 0 ? (
      <>
        <span className="font-semibold text-fg">
          {t('workshop.members.visitCount').replace('{n}', String(c.summary.visits))}
        </span>
        {c.summary.lastVisitAt && (
          <span className="text-muted">
            {' '}
            · {t('workshop.members.lastVisit').replace('{date}', shortDate(c.summary.lastVisitAt))}
          </span>
        )}
      </>
    ) : (
      <span className="text-muted-soft">{t('workshop.members.noVisit')}</span>
    )
  const inService = (c: Customer) =>
    c.summary.hasOpenNote && (
      <span className="inline-flex items-center gap-1 rounded-full bg-warning-bg px-2 py-0.5 text-xs font-semibold text-warning">
        <Wrench className="h-3 w-3" aria-hidden /> {t('workshop.members.inService')}
      </span>
    )

  const columns: DataColumn<Customer>[] = [
    {
      key: 'customer',
      header: t('workshop.members.col.customer'),
      cell: (c) => (
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            {nameCell(c)}
            {c.isMember ? (
              <span className="rounded-full bg-primary-soft px-2 py-0.5 text-xs font-bold text-primary">
                {c.memberCode}
              </span>
            ) : (
              <span className="text-xs text-muted-soft">{t('workshop.members.notMember')}</span>
            )}
          </div>
          <div className="mt-0.5">{phoneLink(c)}</div>
        </div>
      ),
    },
    {
      key: 'vehicles',
      header: t('workshop.members.col.vehicles'),
      className: 'max-w-[16rem]',
      cell: (c) => <div className="space-y-0.5">{plates(c)}</div>,
    },
    {
      key: 'visits',
      header: t('workshop.members.col.visits'),
      cell: (c) => (
        <div className="space-y-1 text-xs">
          <p>{lastService(c)}</p>
          {inService(c)}
        </div>
      ),
    },
    {
      key: 'loyalty',
      header: t('workshop.members.col.loyalty'),
      from: 'lg',
      cell: (c) => (
        <div className="space-y-1 text-xs">
          {c.summary.stampBalance !== null && stampsRequired ? (
            <div>
              <p className="text-muted">
                {t('workshop.members.stamps')
                  .replace('{n}', String(Math.min(c.summary.stampBalance, stampsRequired)))
                  .replace('{total}', String(stampsRequired))}
              </p>
              <div className="mt-0.5 h-1.5 w-24 rounded-full bg-surface-muted">
                <div
                  className="h-1.5 rounded-full bg-primary"
                  style={{ width: `${Math.min(100, (c.summary.stampBalance / stampsRequired) * 100)}%` }}
                />
              </div>
            </div>
          ) : (
            <p className="text-muted-soft">—</p>
          )}
          {c.summary.activeVouchers > 0 && (
            <span className="inline-flex items-center gap-1 rounded-full bg-primary-soft px-2 py-0.5 text-xs font-semibold text-primary">
              <Ticket className="h-3 w-3" aria-hidden />{' '}
              {t('workshop.members.activeVouchers').replace('{n}', String(c.summary.activeVouchers))}
            </span>
          )}
        </div>
      ),
    },
    {
      key: 'spent',
      header: t('workshop.members.col.spent'),
      align: 'right',
      className: 'whitespace-nowrap font-semibold text-fg',
      cell: (c) => formatCurrency(c.summary.totalSpent),
    },
  ]

  return (
    <div className="space-y-4 md:space-y-6">
      <PageHeader
        title={t('workshop.members.title')}
        action={
          <Button onClick={openNew} iconLeft={<Plus className="h-4 w-4" aria-hidden />}>
            {t('workshop.members.new')}
          </Button>
        }
      />

      <FilterRow>
        <FilterSearch
          value={search}
          onChange={setSearch}
          placeholder={t('workshop.newNote.searchCustomer')}
          className="md:max-w-md md:flex-1"
        />
      </FilterRow>

      {customers.error ? (
        <div className="rounded-xl border border-border bg-white">
          <ErrorState
            description={workshopErrorMessage(customers.error, language)}
            onRetry={() => customers.refetch()}
          />
        </div>
      ) : (
        <DataTable
          rows={list}
          columns={columns}
          rowKey={(c) => c.id}
          pageSize={25}
          loading={customers.isLoading}
          onRowClick={(c) => router.push(`/members/${c.id}`)}
          title={
            <>
              {t('workshop.members.listTitle')}{' '}
              <span className="font-normal text-muted">({list.length.toLocaleString('id-ID')})</span>
            </>
          }
          empty={
            query ? (
              <EmptyState
                variant="filtered"
                title={t('common.noMatch')}
                description={t('table.noMatch').replace('{query}', query)}
                action={
                  <Button variant="outline" size="sm" onClick={() => setSearch('')}>
                    {t('common.clearFilter')}
                  </Button>
                }
              />
            ) : (
              <EmptyState
                icon={<IdCard />}
                title={t('workshop.members.emptyTitle')}
                description={t('workshop.members.emptyBody')}
                action={
                  <Button size="sm" onClick={openNew} iconLeft={<Plus className="h-4 w-4" aria-hidden />}>
                    {t('workshop.members.new')}
                  </Button>
                }
              />
            )
          }
          /* Phone card: name, plate, last service, WhatsApp. The member code stays on the desktop row and the detail page. */
          mobile={(c) => (
            <div className="space-y-1">
              <div className="flex items-center justify-between gap-2">
                <span className="min-w-0 truncate text-sm">{nameCell(c)}</span>
                {c.isMember && (
                  <span className="shrink-0 rounded-full bg-primary-soft px-2 py-0.5 text-xs font-bold text-primary">
                    {t('workshop.member')}
                  </span>
                )}
              </div>
              {plates(c)}
              <p className="text-xs">{lastService(c)}</p>
              {inService(c)}
              <div className="flex min-h-11 items-center">{phoneLink(c)}</div>
            </div>
          )}
        />
      )}

      <Modal
        isOpen={newOpen}
        onClose={() => setNewOpen(false)}
        title={t('workshop.members.new')}
        size="sm"
        footer={
          <ModalFooter>
            <Button type="button" variant="outline" onClick={() => setNewOpen(false)}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" form={NEW_FORM_ID} disabled={!form.name.trim()} loading={create.isPending}>
              {t('common.save')}
            </Button>
          </ModalFooter>
        }
      >
        <form
          id={NEW_FORM_ID}
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault()
            if (form.name.trim()) submit()
          }}
        >
          {formError && <Banner tone="danger">{formError}</Banner>}
          <Input
            label={t('workshop.name')}
            value={form.name}
            onChange={(e) => setForm({ ...form, name: e.target.value })}
            autoFocus
            fullWidth
          />
          <Input
            label={t('workshop.phone')}
            value={form.phone}
            onChange={(e) => setForm({ ...form, phone: e.target.value })}
            inputMode="tel"
            placeholder="08…"
            fullWidth
          />
          <label className="flex min-h-11 items-center gap-2 text-sm text-fg">
            <input
              type="checkbox"
              className="h-4 w-4 accent-primary"
              checked={form.member}
              onChange={(e) => setForm({ ...form, member: e.target.checked })}
            />
            {t('workshop.newNote.makeMember')}
          </label>
        </form>
      </Modal>
    </div>
  )
}
