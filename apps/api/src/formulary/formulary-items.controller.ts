import { Body, Controller, Get, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Actor, CurrentActor, Role, Roles } from '../common/auth';
import { FormularyItemsQuery, MedicineSearchQuery, SetFormularyItemDto } from './formulary-items.dto';
import { FormularyItemsService } from './formulary-items.service';

@ApiTags('formulary')
@Controller('formulary/items')
export class FormularyItemsController {
  constructor(private readonly service: FormularyItemsService) {}

  @Get()
  @Roles(Role.PHARMACIST, Role.PHARMACY_TECHNICIAN, Role.STORE_KEEPER)
  list(@Query() q: FormularyItemsQuery) {
    return this.service.list(q);
  }

  @Get('medicines')
  @Roles(Role.PHARMACIST)
  medicines(@Query() q: MedicineSearchQuery) {
    return this.service.searchMedicines(q.q ?? '');
  }

  /** Starts a pull; GET /formulary/items says when it has finished. */
  @Post('pull')
  @HttpCode(202)
  @Roles(Role.PHARMACIST)
  async pull(@CurrentActor() actor: Actor) {
    const { id } = await this.service.start(actor);
    return { id };
  }

  @Put(':internalCode')
  @Roles(Role.PHARMACIST)
  set(@Param('internalCode') internalCode: string, @Body() dto: SetFormularyItemDto, @CurrentActor() actor: Actor) {
    return this.service.set(internalCode, dto, actor);
  }
}
