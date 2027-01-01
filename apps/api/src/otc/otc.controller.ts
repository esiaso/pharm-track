import { Body, Controller, Get, HttpCode, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Actor, CurrentActor, Role, Roles } from '../common/auth';
import { PatientData } from '../common/patient-access';
import { CustomerQuery, SalesQuery, SellDto } from './otc.dto';
import { OtcService } from './otc.service';

/** Medicines sold without a prescription. CliniTrack bills them and its cashier takes the payment. */
@ApiTags('over-the-counter')
@Controller('otc')
@Roles(Role.PHARMACIST, Role.PHARMACY_TECHNICIAN)
export class OtcController {
  constructor(private readonly otc: OtcService) {}

  /** Customers CliniTrack has on file, by their whole file number or phone number. */
  @Get('customers')
  @PatientData('otc.customer-search')
  customers(@Query() q: CustomerQuery, @CurrentActor() actor: Actor) {
    return this.otc.customers(q.facilityId, q.q, actor);
  }

  /** Bills the medicines in CliniTrack and queues them for dispensing. The same saleId never sells twice. */
  @Post('sales')
  @HttpCode(200)
  @PatientData('otc.sale')
  sell(@Body() dto: SellDto, @CurrentActor() actor: Actor) {
    return this.otc.sell(dto, actor);
  }

  /** A day's sales at a pharmacy, with what is still to pay on each. */
  @Get('sales')
  @PatientData('otc.sales')
  list(@Query() q: SalesQuery, @CurrentActor() actor: Actor) {
    return this.otc.list(q, actor);
  }
}
