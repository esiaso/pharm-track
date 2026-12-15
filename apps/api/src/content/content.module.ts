import { Module } from '@nestjs/common';
import { DssModule } from '../dss/dss.module';
import { FormularyModule } from '../formulary/formulary.module';
import { ContentController } from './content.controller';
import { ContentService } from './content.service';

@Module({ imports: [FormularyModule, DssModule], controllers: [ContentController], providers: [ContentService], exports: [ContentService] })
export class ContentModule {}
