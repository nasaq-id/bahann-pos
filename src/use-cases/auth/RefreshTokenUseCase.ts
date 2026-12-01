export interface TokenRotator {
  /** New tokens, or null when the refresh token is not accepted (unknown, expired, used before, revoked). */
  rotate(refreshToken: string): Promise<{ accessToken: string; refreshToken: string } | null>
}

export interface AuthCookieManager {
  getRefreshToken(): Promise<string | null>
  setTokens(accessToken: string, refreshToken: string): Promise<void>
  clearTokens(): Promise<void>
}

export type RefreshResult =
  | { success: true; message: string }
  /** No usable refresh token: the session is over. */
  | { success: false; reason: 'missing' | 'rejected' }

export class RefreshTokenUseCase {
  constructor(
    private readonly tokenRotator: TokenRotator,
    private readonly cookieManager: AuthCookieManager,
  ) {}

  /**
   * Renews the session from the refresh cookie. A token that is missing or not accepted ends the session (cookies
   * cleared); a failure of the server itself is thrown and leaves the cookies, so a later try can still succeed.
   */
  async execute(): Promise<RefreshResult> {
    const refreshToken = await this.cookieManager.getRefreshToken()
    if (!refreshToken) return { success: false, reason: 'missing' }

    const tokens = await this.tokenRotator.rotate(refreshToken)
    if (!tokens) {
      await this.cookieManager.clearTokens()
      return { success: false, reason: 'rejected' }
    }

    await this.cookieManager.setTokens(tokens.accessToken, tokens.refreshToken)
    return { success: true, message: 'Tokens refreshed successfully' }
  }
}
