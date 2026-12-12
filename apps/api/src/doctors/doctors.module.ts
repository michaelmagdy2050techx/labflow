import { Module } from '@nestjs/common';
import { FileStore } from '../files/file-store.service.js';
import { DoctorContractsController } from './contracts.controller.js';
import { DoctorsController } from './doctors.controller.js';

/**
 * The doctors directory with count-only referral statistics, and contracts for documented services paid as fixed
 * fees (docs/01 §6.4, §6.9). There is no commission, percentage or referral-based payment anywhere in this module.
 */
@Module({
  controllers: [DoctorsController, DoctorContractsController],
  providers: [FileStore],
})
export class DoctorsModule {}
