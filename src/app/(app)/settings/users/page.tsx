'use client'

import { useState, useCallback } from 'react'
import { DataTable, Pill } from '@/components/ui/DataTable'
import { useLanguage } from '@/lib/i18n/LanguageContext'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { PageHeader } from '@/components/ui/PageHeader'
import { SectionCard } from '@/components/ui/SectionCard'
import { useToast } from '@/components/ui/Toast'
import { trpc } from '@/lib/trpc/client'
import { friendlyError } from '@/lib/errors/friendlyError'
import { useSoleOutlet } from '@/hooks/useSoleOutlet'
import { Crown, MapPin, Store, User, Search, Briefcase, X, XCircle, Check, ChevronDown, type LucideIcon } from 'lucide-react'

const ROLES = [
  { key: 'ADMIN_TENANT', label: 'Admin Tenant', desc: 'Akses penuh semua outlet', scope: 'TENANT', icon: Crown },
  { key: 'AREA_MANAGER', label: 'Area Manager', desc: 'Akses beberapa outlet (group)', scope: 'OUTLET_GROUP', icon: MapPin },
  { key: 'STORE_MANAGER', label: 'Store Manager', desc: 'Kelola 1 outlet', scope: 'OUTLET', icon: Store },
  { key: 'CASHIER', label: 'Kasir', desc: 'POS transaksi di 1 outlet', scope: 'OUTLET', icon: User },
  { key: 'AUDITOR', label: 'Auditor', desc: 'Read-only laporan & audit log', scope: 'TENANT', icon: Search },
] as const

type RoleKey = typeof ROLES[number]['key']

function RoleBadgeContent({ label, icon: Icon }: { label: string; icon?: LucideIcon }) {
  return (
    <>
      {Icon && <Icon className="w-3 h-3 shrink-0" />}
      {label}
    </>
  )
}

function StyledSelect<T extends string>({ label, value, onChange, options }: {
  label: string; value: T; onChange: (v: T) => void
  options: { value: T; label: string }[]
}) {
  return (
    <div>
      <label className="block text-xs font-semibold text-gray-700 dark:text-gray-300 mb-1.5">{label}</label>
      <div className="relative">
        <select value={value} onChange={e => onChange(e.target.value as T)}
          className="w-full appearance-none px-3 py-2.5 pr-9 text-sm border-2 border-gray-200 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-800 text-gray-900 dark:text-white font-medium focus:outline-none focus:border-blue-400 dark:focus:border-blue-500 transition-colors"
        >
          {options.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
        <ChevronDown className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
      </div>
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
    name: '', email: '', password: '', whatsappNumber: '',
    roleKey: 'CASHIER' as RoleKey,
    outletId: '', outletGroupId: '', sendInvite: true,
  })
  const [editForm, setEditForm] = useState({
    roleKey: 'CASHIER' as RoleKey,
    outletId: '',
    outletGroupId: '',
  })
  const [formError, setFormError] = useState('')
  const setFormOutlet = useCallback((outletId: string) => setForm(f => ({ ...f, outletId })), [])
  const setEditOutlet = useCallback((outletId: string) => setEditForm(f => ({ ...f, outletId })), [])
  useSoleOutlet(outletsResponse?.outlets, form.outletId, setFormOutlet)
  useSoleOutlet(outletsResponse?.outlets, editForm.outletId, setEditOutlet)

  const createUserMutation = trpc.users.create.useMutation({
    onSuccess: async (data) => {
      await utils.users.list.invalidate()
      closeForm()
      showToast(data.inviteSent ? 'Undangan login dikirim' : 'Pengguna ditambahkan', 'success')
    },
    onError: err => setFormError(friendlyError(err)),
  })

  const updateRoleMutation = trpc.users.updateRole.useMutation({
    onSuccess: async () => {
      await utils.users.list.invalidate()
      closeEditUser()
      showToast('Role diperbarui', 'success')
    },
    onError: err => showToast(friendlyError(err, 'Gagal memperbarui role. Periksa koneksi dan coba lagi.'), 'error'),
  })

  const closeForm = () => {
    setShowAddUser(false)
    setForm({ name: '', email: '', password: '', whatsappNumber: '', roleKey: 'CASHIER', outletId: '', outletGroupId: '', sendInvite: true })
    setFormError('')
  }

  const closeEditUser = () => {
    setEditingUser(null)
    setEditForm({ roleKey: 'CASHIER', outletId: '', outletGroupId: '' })
  }

  const openEditUser = (user: any) => {
    const rbacRole = user.rbac_roles?.[0]
    const legacyRole: RoleKey =
      user.role === 'admin'
        ? 'ADMIN_TENANT'
        : user.role === 'manager'
          ? 'STORE_MANAGER'
          : 'CASHIER'

    setEditingUser(user)
    setEditForm({
      roleKey: (rbacRole?.role_key || legacyRole) as RoleKey,
      outletId: rbacRole?.outlet_id || user.outlet_id || '',
      outletGroupId: rbacRole?.outlet_group_id || '',
    })
  }

  const selectedRole = ROLES.find(r => r.key === form.roleKey)
  const selectedEditRole = ROLES.find(r => r.key === editForm.roleKey)

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setFormError('')

    if (!form.name || !form.email) {
      setFormError('Nama dan email wajib diisi')
      return
    }

    if (!form.sendInvite && !form.password) {
      setFormError('Password wajib diisi jika undangan email dimatikan')
      return
    }

    if (!form.sendInvite && form.password.length < 8) {
      setFormError('Password minimal 8 karakter')
      return
    }

    if (selectedRole?.scope === 'OUTLET' && !form.outletId) {
      setFormError('Pilih outlet untuk role ini')
      return
    }

    if (selectedRole?.scope === 'OUTLET_GROUP' && !form.outletGroupId) {
      setFormError('Pilih outlet group untuk role ini')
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
      showToast('Pilih outlet untuk role ini', 'error')
      return
    }

    if (selectedEditRole.scope === 'OUTLET_GROUP' && !editForm.outletGroupId) {
      showToast('Pilih outlet group untuk role ini', 'error')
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
      const role = ROLES.find(r => r.key === rbacRole.role_key)
      return { label: rbacRole.role_name, icon: role?.icon }
    }
    // Legacy fallback
    switch (user.role) {
      case 'admin': return { label: 'Admin', icon: Crown }
      case 'manager': return { label: 'Manager', icon: Briefcase }
      default: return { label: 'Kasir', icon: User }
    }
  }

  const getScopeInfo = (user: any) => {
    const rbacRole = user.rbac_roles?.[0]
    if (!rbacRole) return user.outlet_name || '—'
    switch (rbacRole.scope_type) {
      case 'TENANT': return 'Semua outlet'
      case 'OUTLET': return user.outlet_name || 'Outlet assigned'
      case 'OUTLET_GROUP': return `Group: ${rbacRole.outlet_group_name || rbacRole.outlet_group_id || '—'}`
      default: return '—'
    }
  }

  return (
    <div className="space-y-4 md:space-y-6">
      <PageHeader
        title="Manajemen Pengguna"
        subtitle="Kelola akun tim dan hak akses"
        action={
          <Button variant="primary" onClick={() => setShowAddUser(true)}>
            + Tambah Pengguna
          </Button>
        }
      />

      {/* Users Table */}
      <DataTable
        rows={users ?? []}
        rowKey={user => user.id}
        empty={t('users.list.empty')}
        title={<>{t('users.list.title')} <span className="font-normal text-gray-600 dark:text-gray-400">({users?.length ?? 0})</span></>}
        footer={t('users.list.count').replace('{count}', String(users?.length ?? 0))}
        columns={[
          { key: 'name', header: t('users.list.col.name'), cell: user => user.name, className: 'font-semibold text-gray-900 dark:text-white' },
          { key: 'email', header: t('users.list.col.email'), cell: user => user.email, className: 'text-xs text-gray-600 dark:text-gray-400' },
          { key: 'role', header: t('users.list.col.role'), cell: user => (
            <Pill className="border border-blue-200 bg-blue-100 text-blue-800 dark:border-blue-700 dark:bg-blue-900/50 dark:text-blue-300">
              <RoleBadgeContent {...getRoleBadge(user)} />
            </Pill>
          ) },
          { key: 'scope', header: t('users.list.col.scope'), cell: user => getScopeInfo(user), className: 'text-xs text-gray-600 dark:text-gray-400' },
          { key: 'actions', header: t('transactions.list.col.actions'), align: 'right', hideOnMobile: true,
            cell: user => <Button size="sm" variant="outline" onClick={() => openEditUser(user)}>{t('common.edit')}</Button> },
        ]}
        mobile={user => (
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="truncate text-sm font-semibold text-gray-900">{user.name}</p>
              <p className="truncate text-xs text-gray-600">{user.email}</p>
              <div className="mt-1 flex flex-wrap items-center gap-2">
                <Pill className="border border-blue-200 bg-blue-100 text-blue-800"><RoleBadgeContent {...getRoleBadge(user)} /></Pill>
                <span className="text-xs text-gray-600">{getScopeInfo(user)}</span>
              </div>
            </div>
            <Button size="sm" variant="outline" onClick={() => openEditUser(user)}>{t('common.edit')}</Button>
          </div>
        )}
      />

      {/* Add User Modal */}
      {showAddUser && (
        <div role="dialog" aria-modal="true" className="fixed inset-0 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4 z-50">
          <div className="w-full max-w-lg max-h-[90vh] overflow-y-auto">
            <SectionCard title="Tambah Pengguna"
              action={<button onClick={closeForm} aria-label="Tutup" className="text-gray-400 hover:text-gray-600 dark:hover:text-gray-300"><X className="w-5 h-5" /></button>}
            >
              <form onSubmit={handleSubmit} className="space-y-4">
                {formError && (
                  <div className="flex items-center gap-2 p-3 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-xl">
                    <XCircle className="w-4 h-4 shrink-0 text-red-500" />
                    <p className="text-xs font-semibold text-red-700 dark:text-red-300">{formError}</p>
                  </div>
                )}

                {/* Role Selection */}
                <div>
                  <label className="block text-xs font-semibold text-gray-700 dark:text-gray-300 mb-2">Role *</label>
                  <div className="grid grid-cols-1 gap-2">
                    {ROLES.map(role => (
                      <button
                        key={role.key}
                        type="button"
                        onClick={() => setForm(f => ({
                          ...f,
                          roleKey: role.key,
                          outletId: role.scope === 'OUTLET' ? f.outletId : '',
                          outletGroupId: role.scope === 'OUTLET_GROUP' ? f.outletGroupId : '',
                        }))}
                        className={`flex items-center gap-3 p-3 rounded-lg border-2 text-left transition-all ${
                          form.roleKey === role.key
                            ? 'border-blue-500 bg-blue-50 dark:bg-blue-900/20'
                            : 'border-gray-200 dark:border-gray-600 hover:border-gray-300 dark:hover:border-gray-500'
                        }`}
                      >
                        <role.icon className="w-5 h-5 shrink-0 text-gray-500 dark:text-gray-400" />
                        <div className="flex-1 min-w-0">
                          <p className="text-sm font-semibold text-gray-900 dark:text-white">{role.label}</p>
                          <p className="text-[11px] text-gray-500 dark:text-gray-400">{role.desc}</p>
                        </div>
                        <span className="text-[10px] px-2 py-0.5 rounded-full bg-gray-100 dark:bg-gray-700 text-gray-500 dark:text-gray-400">
                          {role.scope}
                        </span>
                      </button>
                    ))}
                  </div>
                </div>

                {/* Outlet Selection (for OUTLET scope) */}
                {selectedRole?.scope === 'OUTLET' && (
                  <StyledSelect<string>
                    label="Outlet *"
                    value={form.outletId}
                    onChange={v => setForm(f => ({ ...f, outletId: v }))}
                    options={[
                      { value: '', label: 'Pilih outlet…' },
                      ...outlets.map(o => ({ value: o.id, label: o.name })),
                    ]}
                  />
                )}

                {/* Outlet Group Selection (for OUTLET_GROUP scope) */}
                {selectedRole?.scope === 'OUTLET_GROUP' && (
                  <div>
                    <StyledSelect<string>
                      label="Outlet Group *"
                      value={form.outletGroupId}
                      onChange={v => setForm(f => ({ ...f, outletGroupId: v }))}
                      options={[
                        { value: '', label: 'Pilih outlet group…' },
                        ...(outletGroups || []).map(g => ({ value: g.id, label: `${g.name} (${g.outlet_ids.length} outlet)` })),
                      ]}
                    />
                    <p className="mt-1 text-[11px] text-gray-500 dark:text-gray-400">
                      Outlet group mengelompokkan beberapa outlet untuk Area Manager
                    </p>
                  </div>
                )}

                {/* User Info */}
                <div className="space-y-3 pt-2 border-t border-gray-100 dark:border-gray-700">
                  <Input type="text" label="Nama *" placeholder="Nama lengkap"
                    value={form.name} onChange={e => setForm(f => ({ ...f, name: e.target.value }))} fullWidth required />
                  <Input type="email" label="Email *" placeholder="email@example.com"
                    value={form.email} onChange={e => setForm(f => ({ ...f, email: e.target.value }))} fullWidth required />
                  <div>
                    <label className="block text-xs font-semibold text-gray-700 dark:text-gray-300 mb-1.5">Nomor WhatsApp</label>
                    <div className="relative">
                      <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-500 dark:text-gray-400 text-sm select-none">+62</span>
                      <input type="tel" placeholder="8123456789"
                        value={form.whatsappNumber}
                        onChange={e => setForm(f => ({ ...f, whatsappNumber: e.target.value }))}
                        className="w-full pl-12 pr-3 py-2.5 text-sm border-2 border-gray-200 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-800 text-gray-900 dark:text-white focus:outline-none focus:border-blue-400 dark:focus:border-blue-500 transition-colors"
                      />
                    </div>
                  </div>
                  <label className="flex items-start gap-3 rounded-xl border border-blue-100 bg-blue-50/80 px-3 py-3 dark:border-blue-900/60 dark:bg-blue-900/20">
                    <input
                      type="checkbox"
                      checked={form.sendInvite}
                      onChange={e => setForm(f => ({ ...f, sendInvite: e.target.checked, password: e.target.checked ? '' : f.password }))}
                      className="mt-0.5 h-4 w-4 rounded border-gray-300 text-blue-600 focus:ring-blue-500"
                    />
                    <div>
                      <p className="text-sm font-semibold text-blue-900 dark:text-blue-200">Kirim undangan email</p>
                      <p className="mt-1 text-xs text-blue-800/80 dark:text-blue-300/80">
                        Pengguna akan menerima link untuk atur password sendiri lewat halaman reset password.
                      </p>
                    </div>
                  </label>
                  {!form.sendInvite && (
                    <Input type="password" label="Password *" placeholder="Minimal 8 karakter"
                      value={form.password} onChange={e => setForm(f => ({ ...f, password: e.target.value }))} fullWidth required />
                  )}
                </div>

                <div className="flex gap-2 pt-1">
                  <Button type="submit" variant="primary" fullWidth disabled={createUserMutation.isPending}>
                    {createUserMutation.isPending ? 'Menyimpan…' : 'Tambah Pengguna'}
                  </Button>
                  <Button type="button" variant="outline" onClick={closeForm}>Batal</Button>
                </div>
              </form>
            </SectionCard>
          </div>
        </div>
      )}

      {/* Edit User Modal */}
      {editingUser && (
        <div role="dialog" aria-modal="true" className="fixed inset-0 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4 z-50">
          <div className="w-full max-w-lg max-h-[90vh] overflow-y-auto">
            <SectionCard title={`Edit: ${editingUser.name}`}
              action={<button onClick={closeEditUser} aria-label="Tutup" className="text-gray-400 hover:text-gray-600 dark:hover:text-gray-300"><X className="w-5 h-5" /></button>}
            >
              <div className="space-y-4">
                <div>
                  <p className="text-xs text-gray-500 dark:text-gray-400 mb-3">
                    Ubah role dan scope pengguna. Permission otomatis sesuai role.
                  </p>
                  <div className="grid grid-cols-1 gap-2">
                    {ROLES.map(role => {
                      const isCurrentRole = editForm.roleKey === role.key
                      return (
                        <button
                          key={role.key}
                          type="button"
                          onClick={() => setEditForm(current => ({
                            roleKey: role.key,
                            outletId: role.scope === 'OUTLET' ? current.outletId : '',
                            outletGroupId: role.scope === 'OUTLET_GROUP' ? current.outletGroupId : '',
                          }))}
                          className={`flex items-center gap-3 p-3 rounded-lg border-2 text-left transition-all ${
                            isCurrentRole
                              ? 'border-blue-500 bg-blue-50 dark:bg-blue-900/20'
                              : 'border-gray-200 dark:border-gray-600 hover:border-gray-300 dark:hover:border-gray-500'
                          }`}
                        >
                          <role.icon className="w-5 h-5 shrink-0 text-gray-500 dark:text-gray-400" />
                          <div className="flex-1 min-w-0">
                            <p className="text-sm font-semibold text-gray-900 dark:text-white">{role.label}</p>
                            <p className="text-[11px] text-gray-500 dark:text-gray-400">{role.desc}</p>
                          </div>
                          {isCurrentRole && <span className="inline-flex items-center gap-1 text-xs text-blue-500 font-semibold"><Check className="w-3.5 h-3.5" /> Aktif</span>}
                        </button>
                      )
                    })}
                  </div>
                </div>

                {selectedEditRole?.scope === 'OUTLET' && (
                  <StyledSelect<string>
                    label="Outlet *"
                    value={editForm.outletId}
                    onChange={value => setEditForm(current => ({ ...current, outletId: value }))}
                    options={[
                      { value: '', label: 'Pilih outlet…' },
                      ...outlets.map(outlet => ({ value: outlet.id, label: outlet.name })),
                    ]}
                  />
                )}

                {selectedEditRole?.scope === 'OUTLET_GROUP' && (
                  <StyledSelect<string>
                    label="Outlet Group *"
                    value={editForm.outletGroupId}
                    onChange={value => setEditForm(current => ({ ...current, outletGroupId: value }))}
                    options={[
                      { value: '', label: 'Pilih outlet group…' },
                      ...(outletGroups || []).map(group => ({ value: group.id, label: `${group.name} (${group.outlet_ids.length} outlet)` })),
                    ]}
                  />
                )}

                <div className="flex gap-2 pt-2">
                  <Button
                    variant="primary"
                    onClick={handleSaveEdit}
                    fullWidth
                    disabled={updateRoleMutation.isPending}
                  >
                    {updateRoleMutation.isPending ? 'Menyimpan…' : 'Simpan Role'}
                  </Button>
                  <Button variant="outline" onClick={closeEditUser} fullWidth>Tutup</Button>
                </div>
              </div>
            </SectionCard>
          </div>
        </div>
      )}
    </div>
  )
}
