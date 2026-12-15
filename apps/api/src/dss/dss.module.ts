import { Module } from '@nestjs/common';
import { DssController } from './dss.controller';
import { KnowledgeService } from './knowledge.service';

@Module({ controllers: [DssController], providers: [KnowledgeService], exports: [KnowledgeService] })
export class DssModule {}
