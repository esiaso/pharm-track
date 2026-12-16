import { Body, Controller, Get, Param, Patch, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Actor, CurrentActor, Role, Roles } from '../common/auth';
import { CreateFacilityDto, CreatePharmacyDto, UpdateFacilityDto, UpdatePharmacyDto } from './facilities.dto';
import { FacilitiesService } from './facilities.service';

/** Administration > Facilities: the facilities PharmTrack serves, each with its HMIS connector and pharmacies. */
@ApiTags('facilities')
@Controller('facilities')
export class FacilitiesController {
  constructor(private readonly service: FacilitiesService) {}

  /** Every facility for a system administrator; a facility administrator sees their own (to pick pharmacies for users). */
  @Get()
  @Roles(Role.ADMINISTRATOR, Role.FACILITY_ADMIN)
  async list(@CurrentActor() actor: Actor) {
    const all = await this.service.list();
    if (actor.roles.includes(Role.ADMINISTRATOR)) return all;
    return all.filter((f) => f.id === actor.facilityId);
  }

  @Post()
  @Roles(Role.ADMINISTRATOR)
  create(@CurrentActor() actor: Actor, @Body() dto: CreateFacilityDto) {
    return this.service.create(actor, dto);
  }

  @Patch(':id')
  @Roles(Role.ADMINISTRATOR)
  update(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() dto: UpdateFacilityDto) {
    return this.service.update(actor, id, dto);
  }

  @Post(':facilityId/pharmacies')
  @Roles(Role.ADMINISTRATOR)
  addPharmacy(@CurrentActor() actor: Actor, @Param('facilityId') facilityId: string, @Body() dto: CreatePharmacyDto) {
    return this.service.addPharmacy(actor, facilityId, dto);
  }

  @Patch(':facilityId/pharmacies/:pharmacyId')
  @Roles(Role.ADMINISTRATOR)
  updatePharmacy(@CurrentActor() actor: Actor, @Param('facilityId') facilityId: string, @Param('pharmacyId') pharmacyId: string, @Body() dto: UpdatePharmacyDto) {
    return this.service.updatePharmacy(actor, facilityId, pharmacyId, dto);
  }
}
