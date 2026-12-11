import { Module } from '@nestjs/common';
import { ResultsController } from './results.controller.js';
import { SpecimensController } from './specimens.controller.js';

/** Lab work after the order: specimens from label to bench, results from entry to the released report. */
@Module({ controllers: [SpecimensController, ResultsController] })
export class LimsModule {}
