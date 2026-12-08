'use client'

import { useState } from 'react'
import { DataTable, Pill } from '@/components/ui/DataTable'
import { useLanguage } from '@/lib/i18n/LanguageContext'
import { Button } from '@/components/ui/Button'
import { Input, Select } from '@/components/ui/Input'
import { PageHeader } from '@/components/ui/PageHeader'
import { Modal } from '@/components/ui/Modal'
import { ModalFooter } from '@/components/ui/ModalFooter'
import { Banner } from '@/components/ui/Banner'
import { useToast } from '@/components/ui/Toast'
import { trpc } from '@/lib/trpc/client'
import { friendlyError } from '@/lib/errors/friendlyError'
import { getRoleDisplayName } from '@/lib/rbac/permissions'
import { useSoleOutlet } from '@/hooks/useSoleOutlet'
import { Crown, MapPin, Store, User, Search, Briefcase, Check, Plus, type LucideIcon } from 'lucide-react'

const ROLES = [
  { key: 'ADMIN_TENANT', scope: 'TENANT', icon: Crown },
  { key: 'AREA_MANAGER', scope: 'OUTLET_GROUP', icon: MapPin },
  { key: 'STORE_MANAGER', scope: 'OUTLET', icon: Store },
  { key: 'CASHIER', scope: 'OUTLET', icon: User },
  { key: 'AUDITOR', scope: 'TENANT', icon: Search },
] as const

type RoleKey = (typeof ROLES)[number]['key']

function RoleBadgeContent({ label, icon: Icon }: { label: string; icon?: LucideIcon }) {
  return (
    <>
      {Icon && <Icon className="w-3 h-3 shrink-0" aria-hidden />}
      {label}
    </>
  )
}

/** The role cards: they explain what each role may do, so they stay cards rather than a select (plan §4.14). */
function RolePicker({
  value,
  onPick,
  currentLabel,
}: {
  value: RoleKey
  onPick: (role: (typeof ROLES)[number]) => void
  currentLabel?: string
}) {
  const { t } = useLanguage()
  return (
    <div role="radiogroup" aria-label={t('users.form.role')} className="grid grid-cols-1 gap-2">
      {ROLES.map((role) => {
        const on = value === role.key
        return (
          <button
            key={role.key}
            type="button"
            role="radio"
            aria-checked={on}
            onClick={() => onPick(role)}
            className={`flex min-h-12 items-center gap-3 rounded-xl border-2 p-3 text-left transition-colors ${
              on ? 'border-primary bg-primary-soft' : 'border-border hover:border-border-strong'
            }`}
          >
            <role.icon className={`h-5 w-5 shrink-0 ${on ? 'text-primary' : 'text-muted'}`} aria-hidden />
            <div className="min-w-0 flex-1">
              <p className="text-sm font-semibold text-fg">{getRoleDisplayName(role.key)}</p>
              <p className="text-xs text-muted">{t(`users.role.${role.key}`)}</p>
            </div>
            {on && currentLabel ? (
              <span className="inline-flex items-center gap-1 text-xs font-semibold text-primary">
                <Check className="h-3.5 w-3.5" aria-hidden />
                {currentLabel}
              </span>
            ) : (
              <span className="rounded-full bg-surface-soft px-2 py-0.5 text-xs text-muted">
                {t(`users.scope.${role.scope}`)}
              </span>
            )}
          </button>
        )
      })}
    </div>
  )
}

export default function UsersManagementPage() {
  const { t } = useLanguage()
  const { showToast } = useToast()
  const utils = trpc.useUtils()
  const { data: users } = trpc.users.list.useQuery()
  const { data: outletsResponse } = trpc.outlets.getAll.useQuery()
  const { data: outletGroups } = trpc.users.getOutletGroups.useQuery()
  const outlets = outletsResponse?.outlets || []

  const [showAddUser, setShowAddUser] = useState(false)
  const [editingUser, setEditingUser] = useState<any>(null)
  const [form, setForm] = useState({
    name: '',
    email: '',
    password: '',
    whatsappNumber: '',
    roleKey: 'CASHIER' as RoleKey,
    outletId: '',
    outletGroupId: '',
    sendInvite: true,
  })
  const [editForm, setEditForm] = useState({
    roleKey: 'CASHIER' as RoleKey,
    outletId: '',
    outletGroupId: '',
  })
  const [formError, setFormError] = useState('')
  const [editError, setEditError] = useState('')
  const setFormOutlet = (outletId: string) => setForm((f) => ({ ...f, outletId }))
  const setEditOutlet = (outletId: string) => setEditForm((f) => ({ ...f, outletId }))
  useSoleOutlet(outletsResponse?.outlets, form.outletId, setFormOutlet)
  useSoleOutlet(outletsResponse?.outlets, editForm.outletId, setEditOutlet)

  const createUserMutation = trpc.users.create.useMutation({
    onSuccess: async (data) => {
      await utils.users.list.invalidate()
      closeForm()
      showToast(data.inviteSent ? t('users.toast.invited') : t('users.toast.added'), 'success')
    },
    onError: (err) => setFormError(friendlyError(err)),
  })

  const updateRoleMutation = trpc.users.updateRole.useMutation({
    onSuccess: async () => {
      await utils.users.list.invalidate()
      closeEditUser()
      showToast(t('users.toast.roleSaved'), 'success')
    },
    onError: (err) => setEditError(friendlyError(err, t('users.error.roleFailed'))),
  })

  const closeForm = () => {
    setShowAddUser(false)
    setForm({
      name: '',
      email: '',
      password: '',
      whatsappNumber: '',
      roleKey: 'CASHIER',
      outletId: '',
      outletGroupId: '',
      sendInvite: true,
    })
    setFormError('')
  }

  const closeEditUser = () => {
    setEditingUser(null)
    setEditForm({ roleKey: 'CASHIER', outletId: '', outletGroupId: '' })
    setEditError('')
  }

  const openEditUser = (user: any) => {
    const rbacRole = user.rbac_roles?.[0]
    const legacyRole: RoleKey =
      user.role === 'admin' ? 'ADMIN_TENANT' : user.role === 'manager' ? 'STORE_MANAGER' : 'CASHIER'

    setEditingUser(user)
    setEditForm({
      roleKey: (rbacRole?.role_key || legacyRole) as RoleKey,
      outletId: rbacRole?.outlet_id || user.outlet_id || '',
      outletGroupId: rbacRole?.outlet_group_id || '',
    })
  }

  const selectedRole = ROLES.find((r) => r.key === form.roleKey)
  const selectedEditRole = ROLES.find((r) => r.key === editForm.roleKey)

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setFormError('')

    if (!form.name || !form.email) {
      setFormError(t('users.error.nameEmail'))
      return
    }

    if (!form.sendInvite && !form.password) {
      setFormError(t('users.error.passwordNeeded'))
      return
    }

    if (!form.sendInvite && form.password.length < 8) {
      setFormError(t('users.error.passwordShort'))
      return
    }

    if (selectedRole?.scope === 'OUTLET' && !form.outletId) {
      setFormError(t('users.error.outlet'))
      return
    }

    if (selectedRole?.scope === 'OUTLET_GROUP' && !form.outletGroupId) {
      setFormError(t('users.error.group'))
      return
    }

    await createUserMutation.mutateAsync({
      name: form.name,
      email: form.email,
      password: form.sendInvite ? undefined : form.password,
      sendInvite: form.sendInvite,
      whatsappNumber: form.whatsappNumber || undefined,
      roleKey: form.roleKey,
      outletId: form.outletId || undefined,
      outletGroupId: form.outletGroupId || undefined,
    })
  }

  const handleUpdateRole = async (userId: string, roleKey: RoleKey, outletId?: string, outletGroupId?: string) => {
    await updateRoleMutation.mutateAsync({
      userId,
      roleKey,
      outletId: outletId || undefined,
      outletGroupId: outletGroupId || undefined,
    })
  }

  const handleSaveEdit = async () => {
    if (!editingUser || !selectedEditRole) return

    if (selectedEditRole.scope === 'OUTLET' && !editForm.outletId) {
      setEditError(t('users.error.outlet'))
      return
    }

    if (selectedEditRole.scope === 'OUTLET_GROUP' && !editForm.outletGroupId) {
      setEditError(t('users.error.group'))
      return
    }

    await handleUpdateRole(
      editingUser.id,
      editForm.roleKey,
      selectedEditRole.scope === 'OUTLET' ? editForm.outletId : undefined,
      selectedEditRole.scope === 'OUTLET_GROUP' ? editForm.outletGroupId : undefined,
    )
  }

  const getRoleBadge = (user: any): { label: string; icon?: LucideIcon } => {
    const rbacRole = user.rbac_roles?.[0]
    if (rbacRole) {
      const role = ROLES.find((r) => r.key === rbacRole.role_key)
      return { label: role ? getRoleDisplayName(role.key) : rbacRole.role_name, icon: role?.icon }
    }
    // Legacy fallback
    switch (user.role) {
      case 'admin':
        return { label: getRoleDisplayName('admin'), icon: Crown }
      case 'manager':
        return { label: getRoleDisplayName('manager'), icon: Briefcase }
      default:
        return { label: getRoleDisplayName('CASHIER'), icon: User }
    }
  }

  const getScopeInfo = (user: any) => {
    const rbacRole = user.rbac_roles?.[0]
    if (!rbacRole) return user.outlet_name || '—'
    switch (rbacRole.scope_type) {
      case 'TENANT':
        return t('users.scopeInfo.tenant')
      case 'OUTLET':
        return user.outlet_name || t('users.scopeInfo.outlet')
      case 'OUTLET_GROUP':
        return t('users.scopeInfo.group').replace(
          '{name}',
          rbacRole.outlet_group_name || rbacRole.outlet_group_id || '—',
        )
      default:
        return '—'
    }
  }

  const outletOptions = [
    { value: '', label: t('users.form.pickOutlet') },
    ...outlets.map((o) => ({ value: o.id, label: o.name })),
  ]
  const groupOptions = [
    { value: '', label: t('users.form.pickGroup') },
    ...(outletGroups || []).map((g) => ({ value: g.id, label: `${g.name} (${g.outlet_ids.length} outlet)` })),
  ]
  const rolePill = 'border border-primary/20 bg-primary-soft text-primary-hover'

  return (
    <div className="space-y-4 md:space-y-6">
      <PageHeader
        title={t('users.title')}
        subtitle={t('users.subtitle')}
        action={
          <Button
            variant="primary"
            onClick={() => setShowAddUser(true)}
            iconLeft={<Plus className="h-4 w-4" aria-hidden />}
          >
            {t('users.add')}
          </Button>
        }
      />

      <DataTable
        rows={users ?? []}
        pageSize={25}
        rowKey={(user) => user.id}
        loading={!users}
        empty={t('users.list.empty')}
        title={
          <>
            {t('users.list.title')} <span className="font-normal text-muted">({users?.length ?? 0})</span>
          </>
        }
        footer={t('users.list.count').replace('{count}', String(users?.length ?? 0))}
        columns={[
          {
            key: 'name',
            header: t('users.list.col.name'),
            cell: (user) => user.name,
            className: 'font-semibold text-fg',
          },
          {
            key: 'email',
            header: t('users.list.col.email'),
            cell: (user) => user.email,
            className: 'text-xs text-muted',
          },
          {
            key: 'role',
            header: t('users.list.col.role'),
            cell: (user) => (
              <Pill className={rolePill}>
                <RoleBadgeContent {...getRoleBadge(user)} />
              </Pill>
            ),
          },
          {
            key: 'scope',
            header: t('users.list.col.scope'),
            cell: (user) => getScopeInfo(user),
            className: 'text-xs text-muted',
          },
          {
            key: 'actions',
            header: t('transactions.list.col.actions'),
            align: 'right',
            hideOnMobile: true,
            cell: (user) => (
              <Button size="sm" variant="outline" onClick={() => openEditUser(user)}>
                {t('common.edit')}
              </Button>
            ),
          },
        ]}
        mobile={(user) => (
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="truncate text-sm font-semibold text-fg">{user.name}</p>
              <p className="truncate text-xs text-muted">{user.email}</p>
              <div className="mt-1 flex flex-wrap items-center gap-2">
                <Pill className={rolePill}>
                  <RoleBadgeContent {...getRoleBadge(user)} />
                </Pill>
                <span className="text-xs text-muted">{getScopeInfo(user)}</span>
              </div>
            </div>
            <Button size="sm" variant="outline" onClick={() => openEditUser(user)}>
              {t('common.edit')}
            </Button>
          </div>
        )}
      />

      {/* Add user */}
      <Modal
        isOpen={showAddUser}
        onClose={closeForm}
        title={t('users.add')}
        size="lg"
        footer={
          <ModalFooter>
            <Button type="button" variant="outline" onClick={closeForm}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" form="add-user-form" variant="primary" loading={createUserMutation.isPending}>
              {t('users.add')}
            </Button>
          </ModalFooter>
        }
      >
        <form id="add-user-form" onSubmit={handleSubmit} className="space-y-4">
          {formError && <Banner tone="danger">{formError}</Banner>}

          <div>
            <p className="mb-2 text-sm font-semibold text-muted">{t('users.form.role')} *</p>
            <RolePicker
              value={form.roleKey}
              onPick={(role) =>
                setForm((f) => ({
                  ...f,
                  roleKey: role.key,
                  outletId: role.scope === 'OUTLET' ? f.outletId : '',
                  outletGroupId: role.scope === 'OUTLET_GROUP' ? f.outletGroupId : '',
                }))
              }
            />
          </div>

          {selectedRole?.scope === 'OUTLET' && (
            <Select
              label={`${t('users.form.outlet')} *`}
              value={form.outletId}
              onChange={(e) => setForm((f) => ({ ...f, outletId: e.target.value }))}
              options={outletOptions}
              fullWidth
            />
          )}

          {selectedRole?.scope === 'OUTLET_GROUP' && (
            <div>
              <Select
                label={`${t('users.form.group')} *`}
                value={form.outletGroupId}
                onChange={(e) => setForm((f) => ({ ...f, outletGroupId: e.target.value }))}
                options={groupOptions}
                fullWidth
              />
              <p className="mt-1 text-xs text-muted">{t('users.form.groupHint')}</p>
            </div>
          )}

          <div className="space-y-3 border-t border-border pt-4">
            <Input
              type="text"
              label={`${t('users.form.name')} *`}
              placeholder={t('users.form.namePlaceholder')}
              value={form.name}
              onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
              fullWidth
              required
            />
            <Input
              type="email"
              label="Email *"
              placeholder="email@example.com"
              value={form.email}
              onChange={(e) => setForm((f) => ({ ...f, email: e.target.value }))}
              fullWidth
              required
            />
            <div>
              <label htmlFor="user-whatsapp" className="mb-2 block text-sm font-semibold text-muted">
                {t('users.form.whatsapp')}
              </label>
              <div className="flex items-stretch gap-2">
                <span
                  aria-hidden
                  className="flex select-none items-center rounded-lg border border-border bg-surface-soft px-3 text-sm text-muted"
                >
                  +62
                </span>
                <div className="min-w-0 flex-1">
                  <Input
                    id="user-whatsapp"
                    type="tel"
                    placeholder="8123456789"
                    value={form.whatsappNumber}
                    onChange={(e) => setForm((f) => ({ ...f, whatsappNumber: e.target.value }))}
                    fullWidth
                  />
                </div>
              </div>
            </div>
            <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-border bg-surface-soft px-3 py-3">
              <input
                type="checkbox"
                checked={form.sendInvite}
                onChange={(e) =>
                  setForm((f) => ({ ...f, sendInvite: e.target.checked, password: e.target.checked ? '' : f.password }))
                }
                className="mt-0.5 h-4 w-4 accent-primary"
              />
              <span>
                <span className="block text-sm font-semibold text-fg">{t('users.form.invite')}</span>
                <span className="block text-xs text-muted">{t('users.form.inviteHint')}</span>
              </span>
            </label>
            {!form.sendInvite && (
              <Input
                type="password"
                label={`${t('users.form.password')} *`}
                placeholder={t('users.form.passwordPlaceholder')}
                value={form.password}
                onChange={(e) => setForm((f) => ({ ...f, password: e.target.value }))}
                fullWidth
                required
              />
            )}
          </div>
        </form>
      </Modal>

      {/* Edit a user's role */}
      <Modal
        isOpen={!!editingUser}
        onClose={closeEditUser}
        title={editingUser ? t('users.editTitle').replace('{name}', editingUser.name) : ''}
        description={t('users.editBody')}
        size="lg"
        footer={
          <ModalFooter>
            <Button variant="outline" onClick={closeEditUser}>
              {t('common.cancel')}
            </Button>
            <Button variant="primary" onClick={handleSaveEdit} loading={updateRoleMutation.isPending}>
              {t('users.saveRole')}
            </Button>
          </ModalFooter>
        }
      >
        <div className="space-y-4">
          {editError && <Banner tone="danger">{editError}</Banner>}
          <RolePicker
            value={editForm.roleKey}
            currentLabel={t('users.form.chosen')}
            onPick={(role) =>
              setEditForm((current) => ({
                roleKey: role.key,
                outletId: role.scope === 'OUTLET' ? current.outletId : '',
                outletGroupId: role.scope === 'OUTLET_GROUP' ? current.outletGroupId : '',
              }))
            }
          />

          {selectedEditRole?.scope === 'OUTLET' && (
            <Select
              label={`${t('users.form.outlet')} *`}
              value={editForm.outletId}
              onChange={(e) => setEditForm((current) => ({ ...current, outletId: e.target.value }))}
              options={outletOptions}
              fullWidth
            />
          )}

          {selectedEditRole?.scope === 'OUTLET_GROUP' && (
            <Select
              label={`${t('users.form.group')} *`}
              value={editForm.outletGroupId}
              onChange={(e) => setEditForm((current) => ({ ...current, outletGroupId: e.target.value }))}
              options={groupOptions}
              fullWidth
            />
          )}
        </div>
      </Modal>
    </div>
  )
}
