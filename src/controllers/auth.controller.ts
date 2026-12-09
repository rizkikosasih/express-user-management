import { CookieOptions, Request, Response } from 'express';
import { EnvConfig, getEnv } from '../config/env';
import { AuthService } from '../services/auth.service';
import { REFRESH_TOKEN_TTL_SECONDS } from '../utils/jwt';

export const REFRESH_COOKIE_NAME = 'refresh_token';
const REFRESH_COOKIE_PATH = '/api/v1/auth';

interface LoginBody {
  username: string;
  password: string;
}

interface RefreshLogoutBody {
  refreshToken?: string;
}

export class AuthController {
  constructor(
    private readonly authService: AuthService,
    private readonly env?: EnvConfig
  ) {}

  private isProduction(): boolean {
    return (this.env ?? getEnv()).NODE_ENV === 'production';
  }

  private buildCookieOptions(): CookieOptions {
    return {
      httpOnly: true,
      sameSite: 'lax',
      secure: this.isProduction(),
      path: REFRESH_COOKIE_PATH,
      maxAge: REFRESH_TOKEN_TTL_SECONDS * 1000
    };
  }

  private buildClearCookieOptions(): CookieOptions {
    return {
      httpOnly: true,
      sameSite: 'lax',
      secure: this.isProduction(),
      path: REFRESH_COOKIE_PATH
    };
  }

  private extractRefreshToken(req: Request): string | undefined {
    const cookies = req.cookies as Record<string, unknown> | undefined;
    const cookieToken = cookies?.[REFRESH_COOKIE_NAME];
    if (typeof cookieToken === 'string' && cookieToken.trim().length > 0) {
      return cookieToken.trim();
    }

    const body = (req.validated?.body ?? req.body) as RefreshLogoutBody | undefined;
    if (typeof body?.refreshToken === 'string' && body.refreshToken.trim().length > 0) {
      return body.refreshToken.trim();
    }

    return undefined;
  }

  login = async (req: Request, res: Response): Promise<void> => {
    const body = (req.validated?.body ?? req.body) as LoginBody;
    const result = await this.authService.login(body.username, body.password);

    res.cookie(REFRESH_COOKIE_NAME, result.refreshToken, this.buildCookieOptions());
    res.status(200).json({
      data: {
        token: result.token,
        user: result.user,
        expiredAt: result.expiredAt
      }
    });
  };

  refresh = async (req: Request, res: Response): Promise<void> => {
    const refreshToken = this.extractRefreshToken(req);
    const result = await this.authService.refresh(refreshToken);

    res.cookie(REFRESH_COOKIE_NAME, result.refreshToken, this.buildCookieOptions());
    res.status(200).json({
      data: {
        token: result.token,
        user: result.user,
        expiredAt: result.expiredAt
      }
    });
  };

  logout = async (req: Request, res: Response): Promise<void> => {
    const refreshToken = this.extractRefreshToken(req);
    await this.authService.logout(refreshToken);

    res.clearCookie(REFRESH_COOKIE_NAME, this.buildClearCookieOptions());
    res.status(204).send();
  };
}
