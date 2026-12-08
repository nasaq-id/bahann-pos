import { normalizeDomain, storeDomain } from '../storeHosts'

describe('storeDomain', () => {
  it('treats Laku POS hosts as the platform', () => {
    for (const host of [
      'lakupos.vercel.app',
      'agdspos.vercel.app',
      'bahann-pos-git-x.vercel.app',
      'localhost',
      'localhost:3000',
      '127.0.0.1',
      'app.localhost',
    ]) {
      expect(storeDomain(host)).toBeNull()
    }
  })

  it('treats any other host as a store domain, without www or port', () => {
    expect(storeDomain('mrbengkel.com')).toBe('mrbengkel.com')
    expect(storeDomain('www.mrbengkel.com')).toBe('mrbengkel.com')
    expect(storeDomain('WWW.MrBengkel.com:443')).toBe('mrbengkel.com')
  })
})

describe('normalizeDomain', () => {
  it('reduces what a person types to the stored form', () => {
    expect(normalizeDomain(' https://www.TokoAnda.co.id/login ')).toBe('tokoanda.co.id')
    expect(normalizeDomain('tokoanda.com.')).toBe('tokoanda.com')
  })
})
