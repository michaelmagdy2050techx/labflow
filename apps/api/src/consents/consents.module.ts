import { Module } from '@nestjs/common';
import { ConsentsController } from './consents.controller.js';
import { PrivacyPolicyController, PublicPrivacyPolicyController } from './privacy-policy.controller.js';

/** Patient consents and the lab's privacy policy they refer to. */
@Module({ controllers: [ConsentsController, PrivacyPolicyController, PublicPrivacyPolicyController] })
export class ConsentsModule {}
