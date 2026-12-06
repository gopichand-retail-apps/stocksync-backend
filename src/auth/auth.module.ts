import { Module } from '@nestjs/common';
import { SessionSocketRegistry } from '../common/session-sockets.service.js';
import { AuthController } from './auth.controller.js';
import { AuthService } from './auth.service.js';
import { CsrfGuard } from './csrf.guard.js';
import { RolesGuard } from './roles.guard.js';
import { SessionGuard } from './session.guard.js';
import { SessionService } from './session.service.js';

@Module({
  controllers: [AuthController],
  providers: [AuthService, CsrfGuard, RolesGuard, SessionGuard, SessionService, SessionSocketRegistry],
  exports: [AuthService, CsrfGuard, RolesGuard, SessionGuard, SessionService, SessionSocketRegistry],
})
export class AuthModule {}
