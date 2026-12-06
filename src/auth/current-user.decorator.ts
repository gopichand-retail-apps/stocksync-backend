import { createParamDecorator, ExecutionContext, UnauthorizedException } from '@nestjs/common';
import type { Request } from 'express';
import type { SessionUser } from './auth.types.js';

export const CurrentUser = createParamDecorator((_data: unknown, context: ExecutionContext): SessionUser => {
  const user = context.switchToHttp().getRequest<Request>().authUser;
  if (user) return user;
  throw new UnauthorizedException({ code: 'AUTH_REQUIRED', message: 'Sign in to continue' });
});
