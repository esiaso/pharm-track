import { Body, Controller, Delete, Get, HttpCode, NotFoundException, Param, Post, Put } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Actor, CurrentActor, Role, Roles } from '../../common/auth';
import { SaveConnectorDto } from './connectors.dto';
import { ConnectorsService } from './connectors.service';
import { System, SYSTEMS } from './settings';

function system(raw: string): System {
  const s = raw.toUpperCase() as System;
  if (!SYSTEMS.includes(s)) throw new NotFoundException(`No connector ${raw}.`);
  return s;
}

/** Administration > Connectors (system administrator): the connections to CliniTrack and SupplyTrack. */
@ApiTags('connectors')
@Controller('connectors')
@Roles(Role.ADMINISTRATOR)
export class ConnectorsController {
  constructor(private readonly service: ConnectorsService) {}

  /** Both connections: settings (keys only as set or not), last test and message traffic. */
  @Get()
  list() {
    return this.service.list();
  }

  @Put(':system')
  save(@CurrentActor() actor: Actor, @Param('system') s: string, @Body() dto: SaveConnectorDto) {
    return this.service.save(actor, system(s), dto);
  }

  /** Forgets what was saved here; the server settings apply again. */
  @Delete(':system')
  reset(@CurrentActor() actor: Actor, @Param('system') s: string) {
    return this.service.reset(actor, system(s));
  }

  /** Tests the connection in use, and keeps the result. Reads only. */
  @Post(':system/test')
  @HttpCode(200)
  test(@CurrentActor() actor: Actor, @Param('system') s: string) {
    return this.service.test(actor, system(s));
  }

  /** Tests settings as typed, before they are saved. Reads only. */
  @Post(':system/try')
  @HttpCode(200)
  try(@CurrentActor() actor: Actor, @Param('system') s: string, @Body() dto: SaveConnectorDto) {
    return this.service.try(actor, system(s), dto);
  }
}
