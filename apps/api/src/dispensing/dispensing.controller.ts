import { Body, Controller, Get, HttpCode, Param, Post, Query, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { ApiTags } from '@nestjs/swagger';
import { DispenseStatus } from '@prisma/client';
import { Actor, CurrentActor, IdempotencyKey, Role, Roles, scopedFacility } from '../common/auth';
import { PatientData } from '../common/patient-access';
import { PatientsService } from '../patients/patients.service';
import { CancelDto } from '../prescriptions/prescriptions.dto';
import { AddStockDto, BillingStatusDto, DispenseDto, LabelQuery, LabelRequestDto, ReturnableQuery, ReturnDto, ReturnsDto, StockQuery, VerifyDto } from './dispensing.dto';
import { LabelsService } from './labels.service';
import { DispensingService } from './dispensing.service';
import { StockService } from './stock.service';

const PHARMACY = [Role.PHARMACIST, Role.PHARMACY_TECHNICIAN];

@ApiTags('dispensing')
@Controller('dispensing')
export class DispensingController {
  constructor(
    private readonly service: DispensingService,
    private readonly labels: LabelsService,
    private readonly stockService: StockService,
    private readonly patients: PatientsService,
  ) {}

  /** Stores with a Zebra label printer on the network (LABEL_PRINTERS). */
  @Get('label-printers')
  @Roles(...PHARMACY)
  labelPrinters() {
    return { stores: this.labels.configuredStores() };
  }

  /** Zebra (ZPL) labels for the dispensed lines, as a file to send to a printer. */
  @Get('orders/:id/labels.zpl')
  @PatientData('labels.download')
  @Roles(...PHARMACY)
  async labelsZpl(@Param('id') id: string, @Query() q: LabelQuery, @Req() req: Request & { patientAccess?: string[] }, @Res({ passthrough: true }) res: Response) {
    const r = await this.labels.zpl(id, { lineIds: q.lineIds?.split(',').filter(Boolean), patientName: q.patientName, copies: q.copies });
    res.setHeader('Content-Type', 'application/vnd.zebra.zpl; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="labels-${id.slice(0, 8)}.zpl"`);
    req.patientAccess = [r.patientId]; // the body is plain text, so name the patient for the access log
    return r.zpl;
  }

  /** Sends the labels to the store's network Zebra printer. */
  @Post('orders/:id/labels/print')
  @HttpCode(200)
  @PatientData('labels.print')
  @Roles(...PHARMACY)
  printLabels(@Param('id') id: string, @Body() dto: LabelRequestDto, @CurrentActor() actor: Actor) {
    return this.labels.print(id, dto, actor);
  }

  @Get('queue')
  @Roles(...PHARMACY)
  async queue(@Query('storeId') storeId: string, @Query('status') status?: string) {
    const statuses = status ? (status.split(',') as DispenseStatus[]) : undefined;
    const orders = await this.service.queue(storeId, statuses);
    const rx = await this.patients.attach(orders.map((o) => o.prescription));
    return orders.map((o, i) => ({ ...o, prescription: rx[i] }));
  }

  @Get('orders/:id')
  @PatientData('dispense-order.read')
  @Roles(...PHARMACY, Role.SYSTEM)
  async get(@Param('id') id: string) {
    const order = await this.service.get(id);
    return { ...order, prescription: await this.patients.attachOne(order.prescription) };
  }

  /** Live SupplyTrack stock for each medicine still to be dispensed on the order, and for its substitutes. */
  @Get('orders/:id/stock')
  @Roles(...PHARMACY)
  stock(@Param('id') id: string, @CurrentActor() actor: Actor) {
    return this.service.stockForOrder(id, actor);
  }

  /** Live billing in CliniTrack of each medicine still to be dispensed on the order: paid, covered, not paid… */
  @Get('orders/:id/billing')
  @Roles(...PHARMACY)
  orderBilling(@Param('id') id: string, @CurrentActor() actor: Actor) {
    return this.service.billingForOrder(id, actor);
  }

  @Post('orders/:id/start-verification')
  @HttpCode(200)
  @Roles(Role.PHARMACIST)
  start(@Param('id') id: string, @CurrentActor() actor: Actor) {
    return this.service.startVerification(id, actor);
  }

  @Post('orders/:id/verify')
  @HttpCode(200)
  @Roles(Role.PHARMACIST)
  verify(@Param('id') id: string, @Body() dto: VerifyDto, @CurrentActor() actor: Actor) {
    return this.service.verify(id, dto, actor);
  }

  @Post('orders/:id/dispense')
  @HttpCode(200)
  @Roles(...PHARMACY)
  dispense(@Param('id') id: string, @Body() dto: DispenseDto, @CurrentActor() actor: Actor, @IdempotencyKey() key?: string) {
    return this.service.dispense(id, dto, actor, key);
  }

  @Post('orders/:id/cancel')
  @HttpCode(200)
  @Roles(Role.PHARMACIST)
  cancel(@Param('id') id: string, @Body() dto: CancelDto, @CurrentActor() actor: Actor) {
    return this.service.cancel(id, dto.reason, actor);
  }

  @Post('orders/:id/notify-ready')
  @HttpCode(200)
  @Roles(...PHARMACY)
  notifyReady(@Param('id') id: string) {
    return this.service.notifyReady(id);
  }

  @Post('lines/:lineId/returns')
  @Roles(Role.PHARMACIST)
  returnLine(@Param('lineId') lineId: string, @Body() dto: ReturnDto, @CurrentActor() actor: Actor) {
    return this.service.returnLine(lineId, dto, actor);
  }

  /** Dispensed medicines that can still come back, by full file number, patient id or prescription number. */
  @Get('returnable')
  @PatientData('returns.search')
  @Roles(Role.PHARMACIST)
  async returnable(@Query() q: ReturnableQuery, @CurrentActor() actor: Actor) {
    return this.patients.attach(await this.service.returnable(q.q, scopedFacility(actor, q.facilityId)));
  }

  /** Takes back several medicines at once: each goes back to stock in SupplyTrack and is credited in CliniTrack. */
  @Post('returns')
  @Roles(Role.PHARMACIST)
  returnMany(@Body() dto: ReturnsDto, @CurrentActor() actor: Actor) {
    return this.service.returnMany(dto, actor);
  }

  /** What a pharmacy store holds of one medicine now, by batch (from SupplyTrack). */
  @Get('stock')
  @Roles(Role.PHARMACIST)
  inStore(@Query() q: StockQuery, @CurrentActor() actor: Actor) {
    return this.stockService.inStore(q.storeId, q.hptCode, actor);
  }

  /** Adds stock that reached the pharmacy to SupplyTrack, at once. */
  @Post('stock')
  @Roles(Role.PHARMACIST)
  addStock(@Body() dto: AddStockDto, @CurrentActor() actor: Actor, @IdempotencyKey() key?: string) {
    return this.stockService.add(dto, actor, key);
  }

  /** CliniTrack callback with billing references / outcomes. */
  @Post('billing-status')
  @HttpCode(200)
  @Roles(Role.SYSTEM)
  billing(@Body() dto: BillingStatusDto) {
    return this.service.updateBilling(dto);
  }

  @Get('controlled-register')
  @PatientData('controlled-register.read')
  @Roles(Role.PHARMACIST)
  register(@Query('drugId') drugId?: string, @Query('from') from?: string, @Query('to') to?: string) {
    return this.service.controlledRegister({ drugId, from: from ? new Date(from) : undefined, to: to ? new Date(to) : undefined });
  }
}
