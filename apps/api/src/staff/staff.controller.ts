import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Actor, CurrentActor, Role, Roles } from '../common/auth';
import { CreateStaffDto, UpdateStaffDto } from './staff.dto';
import { StaffService } from './staff.service';

@ApiTags('staff')
@Controller()
export class StaffController {
  constructor(private readonly service: StaffService) {}

  /** Who is signed in, with their PharmTrack roles and the facilities they may work at. */
  @Get('me')
  me(@CurrentActor() actor: Actor) {
    return {
      userId: actor.id,
      name: actor.staff?.name ?? actor.id,
      roles: actor.roles,
      facilityId: actor.facilityId ?? null,
      facilityIds: actor.staff?.facilityIds ?? [],
      staffId: actor.staff?.id ?? null,
    };
  }

  @Get('staff')
  @Roles(Role.ADMINISTRATOR)
  list() {
    return this.service.list();
  }

  @Post('staff')
  @Roles(Role.ADMINISTRATOR)
  create(@CurrentActor() actor: Actor, @Body() dto: CreateStaffDto) {
    return this.service.create(actor, dto);
  }

  @Patch('staff/:id')
  @Roles(Role.ADMINISTRATOR)
  update(@CurrentActor() actor: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateStaffDto) {
    return this.service.update(actor, id, dto);
  }
}
