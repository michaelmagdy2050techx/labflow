import { Module } from '@nestjs/common';
import { FileStore } from '../files/file-store.service.js';
import { TenantProfileController } from '../tenant-profile/tenant-profile.controller.js';
import { BrandingController } from './branding.controller.js';

@Module({ controllers: [BrandingController, TenantProfileController], providers: [FileStore] })
export class BrandingModule {}
