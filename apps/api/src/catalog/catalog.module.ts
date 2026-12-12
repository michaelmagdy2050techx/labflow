import { Module } from '@nestjs/common';
import { CatalogImportController } from './import/import.controller.js';
import { LookupsController } from './lookups.controller.js';
import { PackagesController } from './packages.controller.js';
import { RangesController } from './ranges.controller.js';
import { TestsController } from './tests.controller.js';

/** The lab's test catalog, prices and reference ranges. */
@Module({ controllers: [LookupsController, TestsController, RangesController, PackagesController, CatalogImportController] })
export class CatalogModule {}
