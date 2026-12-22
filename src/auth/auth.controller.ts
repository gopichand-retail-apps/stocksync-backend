import { randomBytes } from 'node:crypto';
import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { toPublicUser } from './auth.types.js';
import { AuthService } from './auth.service.js';
import { CsrfGuard } from './csrf.guard.js';
import { SESSION_COOKIE_NAME } from './session.constants.js';
import { SessionGuard } from './session.guard.js';
import { SessionService } from './session.service.js';

export { SESSION_COOKIE_NAME };

@Controller('auth')
export class AuthController {
  constructor(
    private readonly authService: AuthService,
    private readonly sessions: SessionService,
  ) {}

  @Post('login')
  @HttpCode(HttpStatus.OK)
  async login(@Body() body: unknown, @Req() request: Request) {
    const user = await this.authService.authenticate(body);
    await this.sessions.rotate(request);
    request.session.userId = user.id;
    request.session.csrfToken = randomBytes(32).toString('base64url');
    return { user: toPublicUser(user), csrfToken: request.session.csrfToken };
  }

  @Get('synthetic-roles')
  async listSyntheticRoles() {
    if (process.env.NODE_ENV === 'production') {
      throw new NotFoundException({
        code: 'SYNTHETIC_ROLE_DISCOVERY_DISABLED',
        message: 'Synthetic role discovery is unavailable',
      });
    }
    return this.authService.listSyntheticRoles();
  }

  @Get('session')
  async getSession(@Req() request: Request, @Res({ passthrough: true }) response: Response) {
    const userId = request.session.userId;
    const user = userId ? await this.authService.loadActiveUser(userId) : undefined;
    if (userId && !user) await this.sessions.end(request, response);
    if (!user) return { user: null, csrfToken: null };
    return { user: toPublicUser(user), csrfToken: request.session.csrfToken ?? null };
  }

  @Post('logout')
  @HttpCode(HttpStatus.OK)
  @UseGuards(SessionGuard, CsrfGuard)
  async logout(@Req() request: Request, @Res({ passthrough: true }) response: Response) {
    await this.sessions.end(request, response);
    return { loggedOut: true };
  }
}
