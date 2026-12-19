/** @jest-environment node */
import { TRPCError } from '@trpc/server'
import { appFrames, errorLocation, errorRef, logFailedCall } from '../errorReport'

const STACK = [
  'Error: Insufficient payment amount',
  '    at CreateTransactionUseCase.execute (webpack-internal:///(rsc)/./src/use-cases/transaction/CreateTransactionUseCase.ts:177:15)',
  '    at async runCheckout (/Users/dev/app/src/server/routers/payments.ts:260:5)',
  '    at async resolveMiddleware (/Users/dev/app/node_modules/@trpc/server/dist/index.js:10:3)',
  '    at process.processTicksAndRejections (node:internal/process/task_queues:105:5)',
].join('\n')

describe('errorReport', () => {
  it('keeps only this app’s frames, from src/', () => {
    expect(appFrames(STACK)).toEqual([
      'src/use-cases/transaction/CreateTransactionUseCase.ts:177:15',
      'src/server/routers/payments.ts:260:5',
    ])
  })

  it('finds the location on the innermost cause', () => {
    const cause = new Error('boom')
    cause.stack = STACK
    const wrapped = new TRPCError({ code: 'INTERNAL_SERVER_ERROR', cause })
    wrapped.stack = 'TRPCError\n    at x (/app/node_modules/@trpc/server/dist/index.js:1:1)'
    expect(errorLocation(wrapped)[0]).toBe('src/use-cases/transaction/CreateTransactionUseCase.ts:177:15')
  })

  it('gives one error the same reference every time', () => {
    const error = new Error('x')
    expect(errorRef(error)).toMatch(/^[A-Z2-9]{6}$/)
    expect(errorRef(error)).toBe(errorRef(error))
  })

  it('logs a refusal as one warning line with the procedure, caller, reason and file', () => {
    const cause = new Error('Insufficient payment amount')
    cause.stack = STACK
    const error = new TRPCError({ code: 'BAD_REQUEST', message: cause.message, cause })
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {})
    logFailedCall({ error, path: 'payments.startCheckout', type: 'mutation', userId: 'u1', tenantId: 't1' })
    expect(warn).toHaveBeenCalledTimes(1)
    const line = warn.mock.calls[0][0] as string
    expect(line).toContain('[api] 400 BAD_REQUEST mutation payments.startCheckout ref=')
    expect(line).toContain('user=u1 tenant=t1 — Insufficient payment amount')
    expect(line).toContain(
      'at src/use-cases/transaction/CreateTransactionUseCase.ts:177:15 ← src/server/routers/payments.ts:260:5',
    )
    warn.mockRestore()
  })

  it('logs a server fault as an error with the root cause', () => {
    const cause = new Error('invalid input syntax for type integer: "1.5"')
    cause.stack = STACK
    const error = new TRPCError({ code: 'INTERNAL_SERVER_ERROR', cause })
    const spy = jest.spyOn(console, 'error').mockImplementation(() => {})
    logFailedCall({ error, path: 'payments.startCheckout', type: 'mutation' })
    expect(spy.mock.calls[0][0]).toContain('[api] 500 INTERNAL_SERVER_ERROR mutation payments.startCheckout ref=')
    expect(spy.mock.calls[0][0]).toContain('invalid input syntax for type integer')
    spy.mockRestore()
  })
})

describe('errorReport: bundled server chunks', () => {
  it('traces a .next chunk frame back to src/ through the chunk source map', () => {
    const { mkdtempSync, writeFileSync, mkdirSync } = jest.requireActual('node:fs') as typeof import('node:fs')
    const { tmpdir } = jest.requireActual('node:os') as typeof import('node:os')
    const dir = mkdtempSync(`${tmpdir()}/errreport-`)
    mkdirSync(`${dir}/.next/server/chunks`, { recursive: true })
    const chunk = `${dir}/.next/server/chunks/app.js`
    writeFileSync(chunk, 'line1\nline2\n')
    // Index map (as Turbopack writes it): generated line 2, column 0 ← src/use-cases/x/Thing.ts line 42, column 7.
    writeFileSync(
      `${chunk}.map`,
      JSON.stringify({
        version: 3,
        sources: [],
        sections: [
          {
            offset: { line: 1, column: 0 },
            map: { version: 3, sources: [`file://${dir}/src/use-cases/x/Thing.ts`], names: [], mappings: 'AAyCO' },
          },
        ],
      }),
    )
    const stack = `Error: x\n    at Thing.run (${chunk}:2:1)\n    at async other (${dir}/.next/server/chunks/a30f9_@trpc_server.js:5:5)`
    expect(appFrames(stack)).toEqual(['src/use-cases/x/Thing.ts:42:8'])
  })
})
