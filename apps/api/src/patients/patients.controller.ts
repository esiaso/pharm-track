import { Controller, Get, Param } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Role, Roles } from '../common/auth';
import { PatientData } from '../common/patient-access';
import { PatientsService } from './patients.service';

@ApiTags('patients')
@Controller('patients')
export class PatientsController {
  constructor(private readonly patients: PatientsService) {}

  @Get(':patientId')
  @PatientData('patient.read')
  @Roles(Role.SYSTEM, Role.PRESCRIBER, Role.PHARMACIST, Role.PHARMACY_TECHNICIAN)
  @ApiOperation({ summary: "A patient's name and file number, as CliniTrack last sent them. 404 when CliniTrack never sent any." })
  get(@Param('patientId') patientId: string) {
    return this.patients.get(patientId);
  }
}
