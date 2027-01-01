import { Module } from '@nestjs/common';
import { FormularyItemsController } from './formulary-items.controller';
import { FormularyItemsService } from './formulary-items.service';
import { FormularyController } from './formulary.controller';
import { FormularyService } from './formulary.service';

@Module({ controllers: [FormularyItemsController, FormularyController], providers: [FormularyService, FormularyItemsService], exports: [FormularyService] })
export class FormularyModule {}
