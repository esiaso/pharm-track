import { Controller, Get, Module, ServiceUnavailableException } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { ScheduleModule } from '@nestjs/schedule';
import { AuditModule } from './common/audit.service';
import { RolesGuard } from './common/auth';
import { IdempotencyInterceptor } from './common/idempotency.interceptor';
import { DispensingModule } from './dispensing/dispensing.module';
import { FormularyModule } from './formulary/formulary.module';
import { IntegrationsModule } from './integrations/integrations.module';
import { ClinitrackModule } from './integrations/clinitrack/clinitrack.module';
import { PrescriptionsModule } from './prescriptions/prescriptions.module';
import { PrismaModule, PrismaService } from './prisma/prisma.service';
import { RecordsModule } from './records/records.module';
import { RefillsModule } from './refills/refills.module';
import { ReportsModule } from './reports/reports.module';
import { SafetyModule } from './safety/safety.module';
import { ContentModule } from './content/content.module';
import { DssModule } from './dss/dss.module';
import { PatientAccessInterceptor } from './common/patient-access';
import { PatientNamesInterceptor } from './patients/patient-names';
import { PatientsModule } from './patients/patients.module';
import { FhirModule } from './fhir/fhir.module';
import { PrivacyModule } from './privacy/privacy.module';
import { SearchModule } from './search/search.module';
import { QueueModule } from './queue/queue.module';
import { StaffModule } from './staff/staff.module';

@Controller()
class HealthController {
  constructor(private readonly prisma: PrismaService) {}

  /** Liveness: the process is up. */
  @Get('health')
  health() {
    return { status: 'ok', service: 'pharmtrack' };
  }

  /** Readiness: the database answers and migrations are applied. 503 otherwise. */
  @Get('health/ready')
  async ready() {
    try {
      await this.prisma.$queryRaw`SELECT 1 FROM "PatientAccessLog" LIMIT 1`;
      return { status: 'ready', service: 'pharmtrack' };
    } catch {
      throw new ServiceUnavailableException('Database is not reachable or not migrated.');
    }
  }
}

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    ScheduleModule.forRoot(),
    PrismaModule,
    AuditModule,
    IntegrationsModule,
    ContentModule,
    DssModule,
    SafetyModule,
    FormularyModule,
    RecordsModule,
    PatientsModule,
    PrescriptionsModule,
    ClinitrackModule,
    RefillsModule,
    DispensingModule,
    ReportsModule,
    FhirModule,
    PrivacyModule,
    SearchModule,
    QueueModule,
    StaffModule,
  ],
  controllers: [HealthController],
  providers: [
    { provide: APP_GUARD, useClass: RolesGuard },
    { provide: APP_INTERCEPTOR, useClass: IdempotencyInterceptor },
    { provide: APP_INTERCEPTOR, useClass: PatientAccessInterceptor },
    { provide: APP_INTERCEPTOR, useClass: PatientNamesInterceptor },
  ],
})
export class AppModule {}
