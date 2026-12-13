import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { PatientResultsController } from './patient-results.controller.js';
import { ReportVerifyController } from './report-verify.controller.js';
import { ResultNotifyService } from './result-notify.service.js';
import { TrendsController } from './trends.controller.js';
import { CriticalController } from './critical.controller.js';
import { CriticalEscalation } from './critical-escalation.js';
import { ResultsController } from './results.controller.js';
import { SpecimensController } from './specimens.controller.js';

/** Lab work after the order: specimens from label to bench, results from entry to the released report. */
@Module({ imports: [AuthModule], controllers: [SpecimensController, ResultsController, PatientResultsController, ReportVerifyController, TrendsController, CriticalController], providers: [ResultNotifyService, CriticalEscalation] })
export class LimsModule {}
