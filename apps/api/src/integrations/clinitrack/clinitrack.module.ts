import { Module } from '@nestjs/common';
import { PrescriptionsModule } from '../../prescriptions/prescriptions.module';
import { AllergyIntakeService } from './allergy-intake.service';
import { ClinitrackMessagesService } from './clinitrack-messages.service';
import { ClinitrackController } from './clinitrack.controller';

/** CliniTrack's own (SynergyOne companion) protocol: FHIR orders in. Replies go out through the outbox. */
@Module({ imports: [PrescriptionsModule], controllers: [ClinitrackController], providers: [ClinitrackMessagesService, AllergyIntakeService] })
export class ClinitrackModule {}
