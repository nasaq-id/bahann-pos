/**
 * The WhatsApp Cloud API settings, from the environment (docs/WHATSAPP.md). Without a token and a phone number id
 * nothing is sent: messages wait in whatsapp_outbox (up to 3 days) and the settings page says WhatsApp is not
 * connected. Kept apart from whatsapp.ts so the tRPC middleware can ask without loading the database client.
 */
export interface WhatsAppConfig {
  token: string
  phoneNumberId: string
  apiVersion: string
  language: string
  templates: { correction: string; receipt: string; test: string; testLanguage: string }
}

export function whatsappConfig(): WhatsAppConfig | null {
  const token = process.env.WHATSAPP_ACCESS_TOKEN
  const phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID
  if (!token || !phoneNumberId) return null
  return {
    token,
    phoneNumberId,
    apiVersion: process.env.WHATSAPP_API_VERSION || 'v23.0',
    language: process.env.WHATSAPP_TEMPLATE_LANG || 'id',
    templates: {
      correction: process.env.WHATSAPP_TEMPLATE_CORRECTION || 'lakupos_koreksi',
      receipt: process.env.WHATSAPP_TEMPLATE_RECEIPT || 'lakupos_nota',
      test: process.env.WHATSAPP_TEMPLATE_TEST || 'hello_world',
      testLanguage: process.env.WHATSAPP_TEMPLATE_TEST_LANG || 'en_US',
    },
  }
}

export function whatsappConfigured(): boolean {
  return Boolean(process.env.WHATSAPP_ACCESS_TOKEN && process.env.WHATSAPP_PHONE_NUMBER_ID)
}
