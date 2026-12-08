import { RefreshTokenUseCase, type AuthCookieManager, type TokenRotator } from '../RefreshTokenUseCase'

function setup(token: string | null, rotate: TokenRotator['rotate']) {
  const cookies: jest.Mocked<AuthCookieManager> = {
    getRefreshToken: jest.fn().mockResolvedValue(token),
    setTokens: jest.fn().mockResolvedValue(undefined),
    clearTokens: jest.fn().mockResolvedValue(undefined),
  }
  return { cookies, useCase: new RefreshTokenUseCase({ rotate: jest.fn(rotate) }, cookies) }
}

describe('RefreshTokenUseCase', () => {
  it('sets the new tokens when the refresh token is accepted', async () => {
    const { cookies, useCase } = setup('old', async () => ({ accessToken: 'a', refreshToken: 'r' }))
    await expect(useCase.execute()).resolves.toMatchObject({ success: true })
    expect(cookies.setTokens).toHaveBeenCalledWith('a', 'r')
  })

  it('ends the session without a refresh cookie', async () => {
    const { cookies, useCase } = setup(null, async () => ({ accessToken: 'a', refreshToken: 'r' }))
    await expect(useCase.execute()).resolves.toEqual({ success: false, reason: 'missing' })
    expect(cookies.setTokens).not.toHaveBeenCalled()
  })

  it('ends the session and clears the cookies when the token is rejected (e.g. used twice)', async () => {
    const { cookies, useCase } = setup('reused', async () => null)
    await expect(useCase.execute()).resolves.toEqual({ success: false, reason: 'rejected' })
    expect(cookies.clearTokens).toHaveBeenCalled()
  })

  it('throws and keeps the cookies when the server fails', async () => {
    const { cookies, useCase } = setup('old', async () => {
      throw new Error('database down')
    })
    await expect(useCase.execute()).rejects.toThrow('database down')
    expect(cookies.clearTokens).not.toHaveBeenCalled()
  })
})
