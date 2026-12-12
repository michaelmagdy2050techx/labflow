import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { IdempotencyService } from '../common/idempotency.service.js';
import { EntitlementsModule } from '../entitlements/entitlements.module.js';
import { PatientGuard, PatientSessions } from './patient-session.js';
import { PortalController } from './portal.controller.js';
import { PublicBookingController } from './public-booking.controller.js';

/** Online booking on the lab's site and the patient portal (email-code sign-in, bookings, results). */
@Module({
  imports: [AuthModule, EntitlementsModule],
  controllers: [PublicBookingController, PortalController],
  providers: [PatientSessions, PatientGuard, IdempotencyService],
})
export class PortalModule {}
