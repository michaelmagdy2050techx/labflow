import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { IdempotencyService } from '../common/idempotency.service.js';
import { EntitlementsModule } from '../entitlements/entitlements.module.js';
import { PortalLinksController } from './link-requests.controller.js';
import { PatientGuard, PatientSessions } from './patient-session.js';
import { PortalInvoicesController } from './portal-invoices.controller.js';
import { PortalTrendsController } from './portal-trends.controller.js';
import { PortalConsentsController } from './portal-consents.controller.js';
import { PortalController } from './portal.controller.js';
import { PublicBookingController } from './public-booking.controller.js';

/**
 * Online booking on the lab's site and the patient portal (email-code sign-in, bookings, results, invoices), plus
 * the staff side that approves which of the lab's records a portal account may see.
 */
@Module({
  imports: [AuthModule, EntitlementsModule],
  controllers: [PublicBookingController, PortalController, PortalInvoicesController, PortalConsentsController, PortalLinksController, PortalTrendsController],
  providers: [PatientSessions, PatientGuard, IdempotencyService],
})
export class PortalModule {}
