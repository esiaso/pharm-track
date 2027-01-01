import { Module } from '@nestjs/common';
import { BillingModule } from '../billing/billing.module';
import { FormularyModule } from '../formulary/formulary.module';
import { RefillsModule } from '../refills/refills.module';
import { DispensingController } from './dispensing.controller';
import { DispensingService } from './dispensing.service';
import { LabelsService } from './labels.service';
import { StockService } from './stock.service';

@Module({ imports: [BillingModule, FormularyModule, RefillsModule], controllers: [DispensingController], providers: [DispensingService, LabelsService, StockService], exports: [DispensingService] })
export class DispensingModule {}
