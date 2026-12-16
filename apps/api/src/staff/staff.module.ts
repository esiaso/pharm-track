import { Module } from '@nestjs/common';
import { FacilitiesModule } from '../facilities/facilities.module';
import { StaffController } from './staff.controller';
import { StaffService } from './staff.service';

@Module({ imports: [FacilitiesModule], controllers: [StaffController], providers: [StaffService], exports: [StaffService] })
export class StaffModule {}
