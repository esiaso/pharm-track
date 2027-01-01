import { Module } from '@nestjs/common';
import { BillingModule } from '../billing/billing.module';
import { DispensingModule } from '../dispensing/dispensing.module';
import { PrescriptionsModule } from '../prescriptions/prescriptions.module';
import { SafetyModule } from '../safety/safety.module';
import { OtcController } from './otc.controller';
import { OtcService } from './otc.service';

@Module({ imports: [BillingModule, DispensingModule, PrescriptionsModule, SafetyModule], controllers: [OtcController], providers: [OtcService] })
export class OtcModule {}
