'use client'

import { useMemo, useRef, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { Modal } from '@/components/ui/Modal'
import { ModalFooter } from '@/components/ui/ModalFooter'
import { Banner } from '@/components/ui/Banner'
import { Select } from '@/components/ui/Input'
import { useToast } from '@/components/ui/Toast'
import { trpc } from '@/lib/trpc/client'
import { useLanguage } from '@/lib/i18n/LanguageContext'
import { formatCurrency } from '@/lib/utils'
import {
  CATALOG_TEMPLATE_HEADER,
  parseCatalog,
  type CatalogRow,
  type ParsedCatalog,
} from '@/lib/products/catalogImport'
import { friendlyError } from '@/lib/errors/friendlyError'

interface BulkImportModalProps {
  onClose: () => void
  onSuccess: () => void
}

const BATCH = 200
const PREVIEW_LIMIT = 300

type Outcome = {
  row: number
  sku: string | null
  status: 'created' | 'updated' | 'skipped' | 'failed'
  reason?: string
  detail?: string
}

async function downloadTemplate() {
  const { utils, writeFile } = await import('xlsx')
  const ws = utils.aoa_to_sheet([
    CATALOG_TEMPLATE_HEADER,
    ['OLI-001', 'Oli Mesin 0.8L', 'Sparepart', 'Oli', 55000, 45000, '8991234567890', 20],
    ['', 'Busi Standar', 'Sparepart', 'Kelistrikan', 25000, 18000, '', 12],
    ['', 'Jasa Servis Ringan', 'Jasa', 'Jasa', 50000, '', '', ''],
  ])
  ws['!cols'] = [{ wch: 12 }, { wch: 30 }, { wch: 12 }, { wch: 16 }, { wch: 12 }, { wch: 12 }, { wch: 16 }, { wch: 10 }]
  // Barcode as text, so Excel keeps every digit.
  for (let r = 1; r <= 3; r++) {
    const cell = ws[utils.encode_cell({ r, c: 6 })]
    if (cell) {
      cell.t = 's'
      cell.z = '@'
    }
  }
  const wb = utils.book_new()
  utils.book_append_sheet(wb, ws, 'Produk')
  writeFile(wb, 'template-import-produk.xlsx')
}

export function BulkImportModal({ onClose, onSuccess }: BulkImportModalProps) {
  const { t } = useLanguage()
  const { showToast } = useToast()
  const fileRef = useRef<HTMLInputElement>(null)
  const [step, setStep] = useState<'upload' | 'preview' | 'importing' | 'done'>('upload')
  const [isDragging, setIsDragging] = useState(false)
  const [fileName, setFileName] = useState('')
  const [sheets, setSheets] = useState<{ name: string; data: unknown[][]; firstRow: number }[]>([])
  const [sheetIndex, setSheetIndex] = useState(0)
  const [existing, setExisting] = useState<'skip' | 'update'>('skip')
  const [chosenOutlet, setChosenOutlet] = useState('')
  const [onlyProblems, setOnlyProblems] = useState(false)
  const [progress, setProgress] = useState(0)
  const [outcomes, setOutcomes] = useState<Outcome[]>([])
  const [stocked, setStocked] = useState(0)

  const { data: outletsResponse } = trpc.outlets.getAll.useQuery()
  const outlets = outletsResponse?.outlets ?? []
  const outletId = chosenOutlet || outlets[0]?.id || ''
  const importCatalog = trpc.products.importCatalog.useMutation()

  const parsed: ParsedCatalog | null = useMemo(
    () => (sheets[sheetIndex] ? parseCatalog(sheets[sheetIndex].data, sheets[sheetIndex].firstRow) : null),
    [sheets, sheetIndex],
  )
  const rows = parsed?.rows ?? []
  const valid = rows.filter((r) => r.errors.length === 0)
  const invalid = rows.filter((r) => r.errors.length > 0)
  const withWarnings = rows.filter((r) => r.warnings.length > 0)
  const autoSku = valid.filter((r) => !r.sku).length
  const withStock = valid.filter((r) => (r.initialStock ?? 0) > 0 && r.kind !== 'SERVICE').length
  const shown = (onlyProblems ? rows.filter((r) => r.errors.length || r.warnings.length) : rows).slice(0, PREVIEW_LIMIT)

  const issueText = (code: string) => t(`products.import.issue.${code}`)

  const processFile = async (file: File) => {
    if (!/\.(xlsx|xls|csv)$/i.test(file.name)) {
      showToast(t('products.import.badFile'), 'error')
      return
    }
    const { read, utils } = await import('xlsx')
    const wb = read(await file.arrayBuffer(), { type: 'array' })
    // Blank rows are kept and the used range's first row recorded, so row numbers
    // match what the user sees in Excel.
    const all = wb.SheetNames.map((name) => {
      const ws = wb.Sheets[name]
      return {
        name,
        data: utils.sheet_to_json<unknown[]>(ws, { header: 1, defval: '', raw: true, blankrows: true }),
        firstRow: ws['!ref'] ? utils.decode_range(ws['!ref']).s.r + 1 : 1,
      }
    }).filter((s) => s.data.length > 0)
    if (all.length === 0) {
      showToast(t('products.import.empty'), 'error')
      return
    }
    // Start on the first sheet that has a recognisable header.
    const first = Math.max(
      0,
      all.findIndex((s) => parseCatalog(s.data, s.firstRow) !== null),
    )
    setFileName(file.name)
    setSheets(all)
    setSheetIndex(first)
    setStep('preview')
  }

  const runImport = async () => {
    setStep('importing')
    setProgress(0)
    const results: Outcome[] = []
    let stockCount = 0
    // One id for the whole import, so its price changes reach the owner as one notice.
    const importId = crypto.randomUUID()
    try {
      for (let i = 0; i < valid.length; i += BATCH) {
        const batch = valid.slice(i, i + BATCH)
        const res = await importCatalog.mutateAsync({
          outletId: withStock > 0 ? outletId : undefined,
          existing,
          importId,
          rows: batch.map((r) => ({
            row: r.row,
            sku: r.sku,
            name: r.name,
            kind: r.kind,
            category: r.category,
            price: r.price,
            costPrice: r.costPrice,
            barcode: r.barcode,
            // A service never holds stock.
            initialStock: r.kind === 'SERVICE' ? null : r.initialStock,
          })),
        })
        results.push(
          ...res.created.map((c) => ({ row: c.row, sku: c.sku, status: 'created' as const })),
          ...res.updated.map((c) => ({ row: c.row, sku: c.sku, status: 'updated' as const })),
          ...res.skipped.map((c) => ({ row: c.row, sku: c.sku, status: 'skipped' as const, reason: c.reason })),
          ...res.failed.map((c) => ({
            row: c.row,
            sku: c.sku,
            status: 'failed' as const,
            reason: c.reason,
            detail: c.detail,
          })),
        )
        stockCount += res.stocked
        setProgress(Math.min(valid.length, i + batch.length))
      }
    } catch (err) {
      showToast(friendlyError(err, t('products.import.failed')), 'error')
    }
    setOutcomes(results.sort((a, b) => a.row - b.row))
    setStocked(stockCount)
    setStep('done')
  }

  /** Rows that need fixing: errors found in the file and rows the server refused. */
  const downloadReport = async () => {
    const { utils, writeFile } = await import('xlsx')
    const lines: (string | number)[][] = [
      [t('products.import.report.row'), 'SKU', t('products.import.report.name'), t('products.import.report.problem')],
    ]
    for (const r of invalid) lines.push([r.row, r.sku ?? '', r.name, r.errors.map(issueText).join('; ')])
    for (const o of outcomes.filter((x) => x.status === 'failed' || x.status === 'skipped')) {
      const source = rows.find((r) => r.row === o.row)
      lines.push([
        o.row,
        o.sku ?? '',
        source?.name ?? '',
        t(`products.import.reason.${o.reason}`) + (o.detail && o.reason === 'BARCODE_TAKEN' ? ` (${o.detail})` : ''),
      ])
    }
    const wb = utils.book_new()
    utils.book_append_sheet(wb, utils.aoa_to_sheet(lines), 'Perlu dicek')
    writeFile(wb, `hasil-impor-${fileName.replace(/\.[^.]+$/, '')}.xlsx`)
  }

  const count = (status: Outcome['status']) => outcomes.filter((o) => o.status === status).length

  const restart = () => {
    setStep('upload')
    setSheets([])
    setOutcomes([])
  }
  const reportButton = (
    <Button variant="outline" onClick={() => void downloadReport()}>
      {t('products.import.downloadReport')}
    </Button>
  )
  const footer =
    step === 'upload' ? (
      <ModalFooter>
        <Button variant="outline" onClick={onClose}>
          {t('common.cancel')}
        </Button>
      </ModalFooter>
    ) : step === 'preview' ? (
      <ModalFooter left={invalid.length > 0 ? reportButton : undefined}>
        <Button variant="outline" onClick={restart}>
          {t('products.import.changeFile')}
        </Button>
        <Button
          variant="primary"
          onClick={() => void runImport()}
          disabled={valid.length === 0 || (withStock > 0 && !outletId)}
        >
          {t('products.import.run').replace('{n}', String(valid.length))}
        </Button>
      </ModalFooter>
    ) : step === 'done' ? (
      <ModalFooter
        left={
          invalid.length > 0 || outcomes.some((o) => o.status !== 'created' && o.status !== 'updated')
            ? reportButton
            : undefined
        }
      >
        <Button variant="outline" onClick={restart}>
          {t('products.import.again')}
        </Button>
        <Button variant="primary" onClick={onSuccess}>
          {t('products.import.finish')}
        </Button>
      </ModalFooter>
    ) : undefined

  return (
    // A stray click outside must not throw away a checked file or a running import.
    <Modal
      isOpen
      onClose={onClose}
      title={t('products.import.title')}
      size="xl"
      closeOnBackdropClick={false}
      footer={footer}
    >
      {step === 'upload' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-surface-soft p-4">
            <div className="min-w-0">
              <p className="text-sm font-semibold text-fg">{t('products.import.templateTitle')}</p>
              <p className="mt-0.5 text-xs text-muted">{t('products.import.templateBody')}</p>
            </div>
            <Button variant="outline" size="sm" onClick={() => void downloadTemplate()}>
              {t('products.import.downloadTemplate')}
            </Button>
          </div>

          <div
            onDragOver={(e) => {
              e.preventDefault()
              setIsDragging(true)
            }}
            onDragLeave={() => setIsDragging(false)}
            onDrop={(e) => {
              e.preventDefault()
              setIsDragging(false)
              const f = e.dataTransfer.files[0]
              if (f) void processFile(f)
            }}
            onClick={() => fileRef.current?.click()}
            className={`cursor-pointer rounded-xl border-2 border-dashed p-10 text-center transition-colors ${
              isDragging
                ? 'border-primary bg-primary-soft'
                : 'border-border-strong hover:border-primary hover:bg-surface-soft'
            }`}
          >
            <p className="text-base font-semibold text-fg">{t('products.import.drop')}</p>
            <p className="mt-2 text-xs text-muted">{t('products.import.formats')}</p>
          </div>
          <input
            ref={fileRef}
            type="file"
            accept=".xlsx,.xls,.csv"
            aria-label={t('products.import.chooseFile')}
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0]
              if (f) void processFile(f)
              e.target.value = ''
            }}
          />

          <div className="space-y-1 text-xs text-muted">
            <p className="font-semibold text-fg">{t('products.import.columnsTitle')}</p>
            <p>{t('products.import.columnsBody')}</p>
          </div>
        </div>
      )}

      {step === 'preview' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <span className="text-muted">{fileName}</span>
            {sheets.length > 1 && (
              <select
                value={sheetIndex}
                onChange={(e) => setSheetIndex(Number(e.target.value))}
                aria-label={t('products.import.sheet')}
                className="h-10 rounded-lg border border-border bg-white px-3 text-sm text-fg focus:border-primary focus:outline-none"
              >
                {sheets.map((s, i) => (
                  <option key={s.name} value={i}>
                    {s.name}
                  </option>
                ))}
              </select>
            )}
          </div>

          {!parsed ? (
            <Banner tone="danger">{t('products.import.noHeader')}</Banner>
          ) : (
            <>
              <div role="status" className="flex flex-wrap gap-2 text-xs font-semibold">
                <span className="rounded-full bg-surface-soft px-2 py-1 text-muted">
                  {t('products.import.headerAt').replace('{row}', String(parsed.headerRow))}
                </span>
                <span className="rounded-full bg-success-bg px-2 py-1 text-success">
                  {t('products.import.ready').replace('{n}', String(valid.length))}
                </span>
                {invalid.length > 0 && (
                  <span className="rounded-full bg-danger-bg px-2 py-1 text-danger">
                    {t('products.import.invalid').replace('{n}', String(invalid.length))}
                  </span>
                )}
                {withWarnings.length > 0 && (
                  <span className="rounded-full bg-warning-bg px-2 py-1 text-warning">
                    {t('products.import.warnings').replace('{n}', String(withWarnings.length))}
                  </span>
                )}
                {autoSku > 0 && (
                  <span className="rounded-full bg-info-bg px-2 py-1 text-info">
                    {t('products.import.autoSku').replace('{n}', String(autoSku))}
                  </span>
                )}
                {withStock > 0 && (
                  <span className="rounded-full bg-primary-soft px-2 py-1 text-primary">
                    {t('products.import.withStock').replace('{n}', String(withStock))}
                  </span>
                )}
              </div>

              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                <fieldset className="space-y-1 rounded-xl border border-border p-3 text-sm text-fg">
                  <legend className="px-1 text-xs font-semibold text-muted">
                    {t('products.import.existingTitle')}
                  </legend>
                  <label className="flex min-h-9 items-start gap-2">
                    <input
                      type="radio"
                      name="existing"
                      checked={existing === 'skip'}
                      onChange={() => setExisting('skip')}
                      className="mt-1"
                    />
                    <span>{t('products.import.existingSkip')}</span>
                  </label>
                  <label className="flex min-h-9 items-start gap-2">
                    <input
                      type="radio"
                      name="existing"
                      checked={existing === 'update'}
                      onChange={() => setExisting('update')}
                      className="mt-1"
                    />
                    <span>{t('products.import.existingUpdate')}</span>
                  </label>
                </fieldset>
                {withStock > 0 && (
                  <div className="space-y-2 rounded-xl border border-border p-3 text-sm text-fg">
                    {outlets.length > 1 ? (
                      <Select
                        label={t('products.import.stockOutlet')}
                        value={outletId}
                        onChange={(e) => setChosenOutlet(e.target.value)}
                        options={outlets.map((o) => ({ value: o.id, label: o.name }))}
                        fullWidth
                      />
                    ) : (
                      <p>{t('products.import.stockOutletOne').replace('{outlet}', outlets[0]?.name ?? '')}</p>
                    )}
                    <p className="text-xs text-muted">{t('products.import.stockNote')}</p>
                  </div>
                )}
              </div>

              <label className="flex items-center gap-2 text-sm text-fg">
                <input type="checkbox" checked={onlyProblems} onChange={(e) => setOnlyProblems(e.target.checked)} />
                {t('products.import.onlyProblems')}
              </label>

              <div className="overflow-x-auto rounded-xl border border-border">
                <table className="w-full text-sm">
                  <thead className="border-b border-border bg-surface-soft text-xs font-bold uppercase tracking-wider text-muted">
                    <tr>
                      <th className="px-3 py-2.5 text-left">{t('products.import.report.row')}</th>
                      <th className="px-3 py-2.5 text-left">SKU</th>
                      <th className="px-3 py-2.5 text-left">{t('products.import.report.name')}</th>
                      <th className="px-3 py-2.5 text-left">{t('products.import.col.kind')}</th>
                      <th className="px-3 py-2.5 text-left">{t('products.import.col.category')}</th>
                      <th className="px-3 py-2.5 text-right">{t('products.import.col.price')}</th>
                      <th className="px-3 py-2.5 text-right">{t('products.import.col.cost')}</th>
                      <th className="px-3 py-2.5 text-left">Barcode</th>
                      <th className="px-3 py-2.5 text-right">{t('products.import.col.stock')}</th>
                      <th className="px-3 py-2.5 text-left">{t('products.import.col.status')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {shown.map((r: CatalogRow) => (
                      <tr
                        key={r.row}
                        className={`border-t border-border text-fg ${r.errors.length ? 'bg-danger-bg' : ''}`}
                      >
                        <td className="px-2 py-1.5 text-xs text-muted">{r.row}</td>
                        <td className="px-2 py-1.5 font-mono text-xs">
                          {r.sku ?? <span className="text-info">{t('products.import.auto')}</span>}
                        </td>
                        <td className="px-2 py-1.5">{r.name}</td>
                        <td className="px-2 py-1.5 text-xs">{r.kind ? t(`products.import.kind.${r.kind}`) : '–'}</td>
                        <td className="px-2 py-1.5 text-xs text-muted">{r.category ?? '–'}</td>
                        <td className="px-2 py-1.5 text-right tabular-nums">
                          {r.price != null ? formatCurrency(r.price) : '–'}
                        </td>
                        <td className="px-2 py-1.5 text-right tabular-nums text-muted">
                          {r.costPrice != null ? formatCurrency(r.costPrice) : '–'}
                        </td>
                        <td className="px-2 py-1.5 font-mono text-xs">{r.barcode ?? '–'}</td>
                        <td className="px-2 py-1.5 text-right tabular-nums">{r.initialStock ?? '–'}</td>
                        <td className="px-2 py-1.5 text-xs">
                          {r.errors.length > 0 ? (
                            <span className="text-danger">{r.errors.map(issueText).join('; ')}</span>
                          ) : r.warnings.length > 0 ? (
                            <span className="text-warning">{r.warnings.map(issueText).join('; ')}</span>
                          ) : (
                            <span className="text-success">OK</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {rows.length > shown.length && !onlyProblems && (
                <p className="text-xs text-muted">
                  {t('products.import.previewLimit')
                    .replace('{shown}', String(shown.length))
                    .replace('{n}', String(rows.length))}
                </p>
              )}
            </>
          )}
        </div>
      )}

      {step === 'importing' && (
        <div className="space-y-3 py-10 text-center">
          <p className="text-sm font-semibold text-fg">
            {t('products.import.progress').replace('{done}', String(progress)).replace('{n}', String(valid.length))}
          </p>
          <div
            className="h-3 w-full overflow-hidden rounded-full bg-surface-soft"
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={valid.length}
            aria-valuenow={progress}
          >
            <div
              className="h-full bg-primary transition-all"
              style={{ width: `${valid.length ? (progress / valid.length) * 100 : 0}%` }}
            />
          </div>
          <p className="text-xs text-muted">{t('products.import.dontClose')}</p>
        </div>
      )}

      {step === 'done' && (
        <div className="space-y-4">
          <div role="status" className="grid grid-cols-2 gap-2 text-center md:grid-cols-5">
            {(
              [
                ['created', 'bg-success-bg text-success'],
                ['updated', 'bg-info-bg text-info'],
                ['skipped', 'bg-surface-soft text-muted'],
                ['failed', 'bg-danger-bg text-danger'],
              ] as const
            ).map(([status, cls]) => (
              <div key={status} className={`rounded-xl p-3 ${cls}`}>
                <p className="text-2xl font-bold tabular-nums">{count(status)}</p>
                <p className="text-xs">{t(`products.import.result.${status}`)}</p>
              </div>
            ))}
            <div className="rounded-xl bg-primary-soft p-3 text-primary">
              <p className="text-2xl font-bold tabular-nums">{stocked}</p>
              <p className="text-xs">{t('products.import.result.stocked')}</p>
            </div>
          </div>
          {invalid.length > 0 && (
            <p className="text-sm text-danger">
              {t('products.import.notImported').replace('{n}', String(invalid.length))}
            </p>
          )}

          {outcomes.some((o) => o.status === 'failed' || o.status === 'skipped') && (
            <div className="max-h-60 overflow-y-auto rounded-xl border border-border text-sm text-fg">
              {outcomes
                .filter((o) => o.status === 'failed' || o.status === 'skipped')
                .map((o) => (
                  <p key={`${o.row}-${o.status}`} className="border-b border-border px-3 py-1.5">
                    {t('products.import.report.row')} {o.row} · <span className="font-mono">{o.sku ?? '–'}</span> ·{' '}
                    {t(`products.import.reason.${o.reason}`)}
                    {o.reason === 'BARCODE_TAKEN' && o.detail ? ` (${o.detail})` : ''}
                  </p>
                ))}
            </div>
          )}
        </div>
      )}
    </Modal>
  )
}
