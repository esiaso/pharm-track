import { Body, Controller, Get, HttpCode, Param, ParseIntPipe, Post, Put } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Actor, CurrentActor, Role, Roles } from '../common/auth';
import { WithPatientNames } from '../patients/patient-names';
import { ChooseCounterDto, HoldDto, QueueSettingsDto, SendOnDto } from './queue.dto';
import { QueueService } from './queue.service';

const PHARMACY = [Role.PHARMACIST, Role.PHARMACY_TECHNICIAN];

/** The Marezi eQMS queue panel: the user's facility comes from their sign-in (or x-facility-id). */
@ApiTags('queue')
// File numbers only: the panel polls every few seconds, too often to log each read of a name.
@WithPatientNames('file-number')
@Controller()
export class QueueController {
  constructor(private readonly queue: QueueService) {}

  @Get('facilities/:facilityId/queue-settings')
  @Roles(Role.ADMINISTRATOR, ...PHARMACY)
  settings(@Param('facilityId') facilityId: string) {
    return this.queue.getSettings(facilityId);
  }

  @Put('facilities/:facilityId/queue-settings')
  @Roles(Role.ADMINISTRATOR)
  setSettings(@Param('facilityId') facilityId: string, @Body() dto: QueueSettingsDto, @CurrentActor() actor: Actor) {
    return this.queue.setSettings(facilityId, dto, actor);
  }

  @Get('queue')
  @Roles(...PHARMACY)
  panel(@CurrentActor() actor: Actor) {
    return this.queue.panel(actor);
  }

  @Put('queue/counter')
  @Roles(...PHARMACY)
  counter(@Body() dto: ChooseCounterDto, @CurrentActor() actor: Actor) {
    return this.queue.chooseCounter(actor, dto);
  }

  @Post('queue/call-next')
  @HttpCode(200)
  @Roles(...PHARMACY)
  callNext(@CurrentActor() actor: Actor) {
    return this.queue.callNext(actor);
  }

  @Post('queue/tokens/:tokenId/call')
  @HttpCode(200)
  @Roles(...PHARMACY)
  call(@Param('tokenId', ParseIntPipe) tokenId: number, @CurrentActor() actor: Actor) {
    return this.queue.callToken(actor, tokenId);
  }

  @Post('queue/call-again')
  @HttpCode(200)
  @Roles(...PHARMACY)
  callAgain(@CurrentActor() actor: Actor) {
    return this.queue.callAgain(actor);
  }

  @Post('queue/complete')
  @HttpCode(200)
  @Roles(...PHARMACY)
  complete(@CurrentActor() actor: Actor) {
    return this.queue.complete(actor);
  }

  @Post('queue/standby')
  @HttpCode(200)
  @Roles(...PHARMACY)
  standby(@Body() dto: HoldDto, @CurrentActor() actor: Actor) {
    return this.queue.hold(actor, 'standby', dto);
  }

  @Post('queue/no-show')
  @HttpCode(200)
  @Roles(...PHARMACY)
  noShow(@Body() dto: HoldDto, @CurrentActor() actor: Actor) {
    return this.queue.hold(actor, 'no-show', dto);
  }

  @Post('queue/send-on')
  @HttpCode(200)
  @Roles(...PHARMACY)
  sendOn(@Body() dto: SendOnDto, @CurrentActor() actor: Actor) {
    return this.queue.sendOn(actor, dto);
  }

  @Post('queue/release')
  @HttpCode(200)
  @Roles(...PHARMACY)
  release(@CurrentActor() actor: Actor) {
    return this.queue.release(actor);
  }
}
