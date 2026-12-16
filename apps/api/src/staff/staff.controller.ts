import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Actor, authMode, CurrentActor, Public, Role, Roles } from '../common/auth';
import { sessionHours } from '../common/local-auth';
import { FacilitiesService } from '../facilities/facilities.service';
import { ChangePasswordDto, CreateStaffDto, LoginDto, UpdateStaffDto } from './staff.dto';
import { StaffService } from './staff.service';

@ApiTags('staff')
@Controller()
export class StaffController {
  constructor(
    private readonly service: StaffService,
    private readonly facilities: FacilitiesService,
  ) {}

  /** How the web app signs people in: oidc (SynergyOne ID), local (PharmTrack passwords) or dev-headers. */
  @Get('auth/config')
  @Public()
  authConfig() {
    return { mode: authMode(), sessionHours: sessionHours() };
  }

  /** PharmTrack password sign-in (AUTH_MODE=local). Returns a bearer token for the other calls. */
  @Post('auth/login')
  @Public()
  @HttpCode(200)
  login(@Body() dto: LoginDto) {
    return this.service.login(dto.username, dto.password);
  }

  /** Changes the signed-in person's own password. Returns a new token; other sign-ins end. */
  @Post('auth/password')
  @HttpCode(200)
  changePassword(@CurrentActor() actor: Actor, @Body() dto: ChangePasswordDto) {
    return this.service.changeOwnPassword(actor, dto.currentPassword, dto.newPassword);
  }

  /** Who is signed in, with their PharmTrack roles, facility and pharmacy. */
  @Get('me')
  async me(@CurrentActor() actor: Actor) {
    const storeId = actor.staff?.storeId ?? null;
    return {
      userId: actor.id,
      name: actor.staff?.name ?? actor.id,
      roles: actor.roles,
      facilityId: actor.facilityId ?? null,
      facilityIds: actor.staff?.facilityIds ?? [],
      storeId,
      staffId: actor.staff?.id ?? null,
      authMode: authMode(),
      ...(await this.facilities.names(actor.facilityId, storeId)),
    };
  }

  /** Everyone for a system administrator; the people of their own facility for a facility administrator. */
  @Get('staff')
  @Roles(Role.ADMINISTRATOR, Role.FACILITY_ADMIN)
  list(@CurrentActor() actor: Actor) {
    return this.service.list(actor);
  }

  @Post('staff')
  @Roles(Role.ADMINISTRATOR, Role.FACILITY_ADMIN)
  create(@CurrentActor() actor: Actor, @Body() dto: CreateStaffDto) {
    return this.service.create(actor, dto);
  }

  @Patch('staff/:id')
  @Roles(Role.ADMINISTRATOR, Role.FACILITY_ADMIN)
  update(@CurrentActor() actor: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateStaffDto) {
    return this.service.update(actor, id, dto);
  }
}
