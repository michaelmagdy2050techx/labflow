import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { EntitlementsModule } from '../entitlements/entitlements.module.js';
import { AppointmentsController } from './appointments.controller.js';
import { CollectorTasksController, HomeCollectionController } from './home-collection.controller.js';
import { OnlineSettingsController } from './online-settings.controller.js';
import { ScheduleController } from './schedule.controller.js';
import { PublicTrackController } from './public-track.controller.js';
import { VisitTrackLinks } from './track-links.js';

/** Branch hours and capacity, appointments, and home collection (zones, collectors, dispatch, collector tasks). */
@Module({
  imports: [AuthModule, EntitlementsModule],
  controllers: [ScheduleController, OnlineSettingsController, AppointmentsController, HomeCollectionController, CollectorTasksController, PublicTrackController],
  providers: [VisitTrackLinks],
  exports: [VisitTrackLinks],
})
export class BookingModule {}
