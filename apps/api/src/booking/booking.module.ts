import { Module } from '@nestjs/common';
import { EntitlementsModule } from '../entitlements/entitlements.module.js';
import { AppointmentsController } from './appointments.controller.js';
import { CollectorTasksController, HomeCollectionController } from './home-collection.controller.js';
import { OnlineSettingsController } from './online-settings.controller.js';
import { ScheduleController } from './schedule.controller.js';

/** Branch hours and capacity, appointments, and home collection (zones, collectors, dispatch, collector tasks). */
@Module({
  imports: [EntitlementsModule],
  controllers: [ScheduleController, OnlineSettingsController, AppointmentsController, HomeCollectionController, CollectorTasksController],
})
export class BookingModule {}
