/** @jest-environment node */
import { dispatchWhatsApp, sendTemplate, WhatsAppSendError } from '../whatsapp'
import { whatsappConfig } from '../whatsappConfig'

const claimed: Record<string, unknown>[] = []
const updates: { id: string; values: Record<string, unknown> }[] = []

jest.mock('@/infra/supabase/server', () => ({
  supabaseAdmin: {
    rpc: async () => ({ data: claimed.splice(0), error: null }),
    from: () => ({
      update: (values: Record<string, unknown>) => ({
        eq: async (_column: string, id: string) => {
          updates.push({ id, values })
          return { error: null }
        },
      }),
    }),
  },
}))
jest.mock('@/lib/logger', () => ({ logger: { warn: jest.fn(), error: jest.fn() } }))

const fetchMock = jest.fn()
global.fetch = fetchMock as unknown as typeof fetch
const reply = (status: number, body: unknown) => ({ ok: status < 300, status, json: async () => body })

const correction = {
  id: 'row-1',
  tenant_id: 't1',
  kind: 'correction',
  to_number: '6281111111111',
  transaction_id: 'tx1',
  attempts: 1,
  payload: {
    store: 'Mr Bengkel',
    action: 'void',
    saleNumber: 'TRX-9',
    amount: 150000,
    reason: 'salah input',
    at: '2026-11-30T07:05:00Z',
    actor: 'Andi',
    direct: true,
  },
}

beforeEach(() => {
  claimed.length = 0
  updates.length = 0
  fetchMock.mockReset()
  process.env.WHATSAPP_ACCESS_TOKEN = 'test-token'
  process.env.WHATSAPP_PHONE_NUMBER_ID = '12345'
})
afterAll(() => {
  delete process.env.WHATSAPP_ACCESS_TOKEN
  delete process.env.WHATSAPP_PHONE_NUMBER_ID
})

describe('WhatsApp sender', () => {
  it('does nothing without the keys', async () => {
    delete process.env.WHATSAPP_ACCESS_TOKEN
    await expect(dispatchWhatsApp()).resolves.toEqual({ configured: false, sent: 0, retrying: 0, failed: 0 })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('posts the template with its variables to the Cloud API', async () => {
    fetchMock.mockResolvedValue(reply(200, { messages: [{ id: 'wamid.1' }] }))
    await expect(sendTemplate(whatsappConfig()!, '6281111111111', 'lakupos_koreksi', 'id', ['a', 'b'])).resolves.toBe(
      'wamid.1',
    )
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe('https://graph.facebook.com/v23.0/12345/messages')
    expect(init.headers.Authorization).toBe('Bearer test-token')
    expect(JSON.parse(init.body)).toEqual({
      messaging_product: 'whatsapp',
      to: '6281111111111',
      type: 'template',
      template: {
        name: 'lakupos_koreksi',
        language: { code: 'id' },
        components: [
          {
            type: 'body',
            parameters: [
              { type: 'text', text: 'a' },
              { type: 'text', text: 'b' },
            ],
          },
        ],
      },
    })
  })

  it('tells a refusal that will pass from one that will not', async () => {
    const cfg = whatsappConfig()!
    fetchMock.mockResolvedValueOnce(reply(429, { error: { code: 130429, message: 'rate' } }))
    await expect(sendTemplate(cfg, '62811', 't', 'id', [])).rejects.toMatchObject({ retry: true })
    fetchMock.mockResolvedValueOnce(reply(400, { error: { code: 132001, message: 'template does not exist' } }))
    await expect(sendTemplate(cfg, '62811', 't', 'id', [])).rejects.toMatchObject({ retry: false })
    fetchMock.mockRejectedValueOnce(new Error('ECONNRESET'))
    await expect(sendTemplate(cfg, '62811', 't', 'id', [])).rejects.toBeInstanceOf(WhatsAppSendError)
  })

  it('marks a sent message sent with its id', async () => {
    claimed.push(correction)
    fetchMock.mockResolvedValue(reply(200, { messages: [{ id: 'wamid.2' }] }))
    await expect(dispatchWhatsApp({ tenantId: 't1' })).resolves.toMatchObject({ sent: 1 })
    expect(updates[0]).toMatchObject({ id: 'row-1', values: { status: 'sent', provider_message_id: 'wamid.2' } })
    const params = JSON.parse(fetchMock.mock.calls[0][1].body).template.components[0].parameters.map(
      (p: { text: string }) => p.text,
    )
    expect(params.slice(0, 5)).toEqual(['Mr Bengkel', 'VOID', 'TRX-9', 'Rp 150.000', 'Andi (langsung, tanpa PIN)'])
  })

  it('puts a message that may pass back in the queue, and gives up after 5 tries or a final refusal', async () => {
    claimed.push(correction, { ...correction, id: 'row-2', attempts: 5 }, { ...correction, id: 'row-3' })
    fetchMock
      .mockResolvedValueOnce(reply(503, {}))
      .mockResolvedValueOnce(reply(503, {}))
      .mockResolvedValueOnce(reply(400, { error: { code: 131026, message: 'undeliverable' } }))
    await expect(dispatchWhatsApp()).resolves.toMatchObject({ retrying: 1, failed: 2 })
    expect(updates.map((u) => [u.id, u.values.status])).toEqual([
      ['row-1', 'pending'],
      ['row-2', 'failed'],
      ['row-3', 'failed'],
    ])
    expect(new Date(String(updates[0].values.next_attempt_at)).getTime()).toBeGreaterThan(Date.now())
  })
})
