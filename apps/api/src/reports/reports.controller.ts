import { Body, Controller, Delete, Get, Param, Post, Query, Req, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { Actor, assertFacilityAllowed, CurrentActor, Role, Roles, scopedFacility } from '../common/auth';
import { PatientData } from '../common/patient-access';
import { PatientsService } from '../patients/patients.service';
import { AdrBatchDto, ControlledRegisterQuery, PagedPeriodQuery, GenerateReportDto, ListRunsQuery, PeriodQuery, StockOutQuery, SubmitReportDto } from './reports.dto';
import { adherenceCsv, consumptionCsv, controlledRegisterCsv, prescribingCsv, ReportsService, stockOutCsv } from './reports.service';

function period(from?: string, to?: string) {
  const end = to ? new Date(to) : new Date();
  const start = from ? new Date(from) : new Date(end.getTime() - 30 * 86_400_000);
  return { from: start, to: end };
}

/** Sends `csv` as a download when asked for, otherwise the JSON body. */
function maybeCsv<T>(res: Response, format: string | undefined, filename: string, body: T, toCsv: (b: T) => string) {
  if (format !== 'csv') return body;
  res.setHeader('content-type', 'text/csv; charset=utf-8');
  res.setHeader('content-disposition', `attachment; filename="${filename}"`);
  return toCsv(body);
}

@ApiTags('reports')
@Controller('reports')
@Roles(Role.PHARMACIST, Role.FACILITY_ADMIN, Role.SYSTEM)
export class ReportsController {
  constructor(
    private readonly service: ReportsService,
    private readonly patients: PatientsService,
  ) {}

  @Get('consumption')
  async consumption(@CurrentActor() actor: Actor, @Query() q: PeriodQuery, @Res({ passthrough: true }) res: Response) {
    return maybeCsv(res, q.format, 'consumption.csv', await this.service.consumption({ facilityId: scopedFacility(actor, q.facilityId), ...period(q.from, q.to) }), consumptionCsv);
  }

  @Get('antimicrobial-use')
  antimicrobial(@CurrentActor() actor: Actor, @Query() q: PeriodQuery) {
    return this.service.antimicrobialUse({ facilityId: scopedFacility(actor, q.facilityId), ...period(q.from, q.to) });
  }

  @Get('refills')
  refills(@CurrentActor() actor: Actor, @Query('facilityId') facilityId?: string) {
    return this.service.refillSummary(scopedFacility(actor, facilityId));
  }

  /** Not per facility, so pharmacists only (not facility administrators). */
  @Get('safety-overrides')
  @Roles(Role.PHARMACIST, Role.SYSTEM)
  overrides(@Query() q: PeriodQuery) {
    return this.service.overrides(period(q.from, q.to));
  }

  @Get('prescribing')
  async prescribing(@CurrentActor() actor: Actor, @Query() q: PeriodQuery, @Res({ passthrough: true }) res: Response) {
    const r = await this.service.prescribing({ facilityId: scopedFacility(actor, q.facilityId), ...period(q.from, q.to) });
    return maybeCsv(res, q.format, 'prescribing-indicators.csv', r, (b) => prescribingCsv(b.prescribers as never));
  }

  @Get('stock-outs')
  async stockOuts(@CurrentActor() actor: Actor, @Query() q: StockOutQuery, @Res({ passthrough: true }) res: Response) {
    return maybeCsv(res, q.format, 'stock-outs.csv', await this.service.stockOuts({ facilityId: scopedFacility(actor, q.facilityId), storeId: q.storeId, ...period(q.from, q.to) }), stockOutCsv);
  }

  /** Refill adherence per patient item (PDC, late refills). Defaults to the last 90 days. Names patients, so access is logged. */
  @Get('adherence')
  @PatientData('reports.adherence')
  async adherence(@CurrentActor() actor: Actor, @Query() q: PagedPeriodQuery, @Req() req: Request & { patientAccess?: string[] }, @Res({ passthrough: true }) res: Response) {
    const to = q.to ? new Date(q.to) : new Date();
    const from = q.from ? new Date(q.from) : new Date(to.getTime() - 90 * 86_400_000);
    const csv = q.format === 'csv';
    const r = await this.service.adherence({ facilityId: scopedFacility(actor, q.facilityId), from, to, limit: csv ? undefined : (q.limit ?? 200), offset: csv ? 0 : q.offset });
    req.patientAccess = r.rows.map((x) => x.patientId);
    return maybeCsv(res, q.format, 'refill-adherence.csv', { ...r, rows: await this.patients.attach(r.rows) }, (b) => adherenceCsv(b.rows));
  }

  /** Controlled-drug register with dual sign-off. Names patients, so access is logged. */
  @Get('controlled-drugs')
  @PatientData('reports.controlled-drugs')
  async controlledDrugs(@CurrentActor() actor: Actor, @Query() q: ControlledRegisterQuery, @Req() req: Request & { patientAccess?: string[] }, @Res({ passthrough: true }) res: Response) {
    const csv = q.format === 'csv';
    const r = await this.service.controlledRegister({ facilityId: scopedFacility(actor, q.facilityId), storeId: q.storeId, drugId: q.drugId, ...period(q.from, q.to), limit: csv ? undefined : (q.limit ?? 200), offset: csv ? 0 : q.offset });
    // The CSV is not JSON, so name its patients for the access log.
    req.patientAccess = r.entries.map((e) => e.patientId);
    return maybeCsv(res, q.format, 'controlled-drug-register.csv', { ...r, entries: await this.patients.attach(r.entries) }, (b) => controlledRegisterCsv(b.entries));
  }

  // ADR reporting to PPB
  @Get('adrs/ppb-queue')
  @PatientData('adrs.ppb-queue')
  @Roles(Role.PHARMACIST)
  async adrQueue() {
    const q = await this.service.adrQueue();
    return { ...q, pending: await this.patients.attach(q.pending) };
  }

  @Post('adrs/ppb-batch')
  @PatientData('adrs.ppb-batch')
  @Roles(Role.PHARMACIST)
  adrBatch(@Body() dto: AdrBatchDto, @CurrentActor() actor: Actor) {
    return this.service.adrBatch(dto.adrIds, actor);
  }

  // Monthly report runs
  @Get('runs')
  runs(@CurrentActor() actor: Actor, @Query() q: ListRunsQuery) {
    return this.service.listRuns({ ...q, facilityId: scopedFacility(actor, q.facilityId) });
  }

  @Post('runs')
  @Roles(Role.PHARMACIST, Role.FACILITY_ADMIN)
  generate(@Body() dto: GenerateReportDto, @CurrentActor() actor: Actor) {
    return this.service.generate(dto.kind, dto.facilityId, dto.period, actor);
  }

  @Get('runs/:id')
  async run(@CurrentActor() actor: Actor, @Param('id') id: string) {
    return this.ownRun(actor, id);
  }

  @Get('runs/:id/csv')
  async runCsv(@CurrentActor() actor: Actor, @Param('id') id: string, @Res({ passthrough: true }) res: Response) {
    await this.ownRun(actor, id);
    const { filename, csv } = await this.service.runCsv(id);
    res.setHeader('content-type', 'text/csv; charset=utf-8');
    res.setHeader('content-disposition', `attachment; filename="${filename}"`);
    return csv;
  }

  @Post('runs/:id/submit')
  @Roles(Role.PHARMACIST, Role.FACILITY_ADMIN)
  async submit(@Param('id') id: string, @Body() dto: SubmitReportDto, @CurrentActor() actor: Actor) {
    await this.ownRun(actor, id);
    return this.service.submit(id, !!dto.acknowledgeWarnings, actor);
  }

  @Delete('runs/:id')
  @Roles(Role.PHARMACIST, Role.FACILITY_ADMIN)
  async discard(@Param('id') id: string, @CurrentActor() actor: Actor) {
    await this.ownRun(actor, id);
    return this.service.discard(id, actor);
  }

  /** A run, if it is for a facility the caller may work at. */
  private async ownRun(actor: Actor, id: string) {
    const run = await this.service.getRun(id);
    assertFacilityAllowed(actor, { query: { facilityId: run.facilityId } });
    return run;
  }
}
