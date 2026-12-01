import type { TokenRotator } from '@/use-cases/auth/RefreshTokenUseCase'
import { RefreshTokenRejectedError, rotateRefreshToken } from '@/lib/refreshToken'

export class LibTokenRotator implements TokenRotator {
  async rotate(refreshToken: string): Promise<{ accessToken: string; refreshToken: string } | null> {
    try {
      return await rotateRefreshToken(refreshToken)
    } catch (error) {
      if (error instanceof RefreshTokenRejectedError) return null
      throw error
    }
  }
}
