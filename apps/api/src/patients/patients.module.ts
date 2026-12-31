import { Controller, Get, Global, Module, Param } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Role, Roles } from '../common/auth';
import { PatientData } from '../common/patient-access';
import { PatientsService } from './patients.service';

@ApiTags('patients')
@Controller('patients')
export class PatientsController {
  constructor(private readonly service: PatientsService) {}

  /** The patient's full name and file number, as CliniTrack last sent them (null when it has not). */
  @Get(':patientId/identity')
  @PatientData('patient-identity.read')
  @Roles(Role.PHARMACIST, Role.PHARMACY_TECHNICIAN)
  identity(@Param('patientId') patientId: string) {
    return this.service.get(patientId);
  }
}

@Global()
@Module({ controllers: [PatientsController], providers: [PatientsService], exports: [PatientsService] })
export class PatientsModule {}
