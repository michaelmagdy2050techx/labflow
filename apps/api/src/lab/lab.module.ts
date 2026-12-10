import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { EntitlementsModule } from '../entitlements/entitlements.module.js';
import { BranchesController } from './branches.controller.js';
import { ContextController } from './context.controller.js';
import { PasswordSetupController } from './password-setup.controller.js';
import { RolesController } from './roles.controller.js';
import { SetupLinkService } from './setup-links.service.js';
import { StaffController } from './staff.controller.js';

/** The lab's own administration: branches, staff accounts, roles, and the dashboard context. */
@Module({
  imports: [AuthModule, EntitlementsModule],
  controllers: [ContextController, BranchesController, StaffController, RolesController, PasswordSetupController],
  providers: [SetupLinkService],
})
export class LabModule {}
