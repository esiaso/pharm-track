import { Body, Controller, Get, HttpCode, Post, Put, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsString, MaxLength, MinLength, ValidateNested } from 'class-validator';
import { Actor, CurrentActor, Role, Roles, ServiceToken } from '../../common/auth';
import { ClinitrackMessagesService } from './clinitrack-messages.service';

class DrugCodeDto {
  /** CliniTrack's service item code for the drug. */
  @IsString() @MinLength(1) @MaxLength(100) code: string;
  @IsString() @MinLength(3) @MaxLength(40) hptCode: string;
}

class DrugCodesDto {
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(5000) @ValidateNested({ each: true }) @Type(() => DrugCodeDto) codes: DrugCodeDto[];
}

/**
 * CliniTrack's SynergyOne companion protocol. CliniTrack's PHARMTRACK_URL is
 * `{PHARMTRACK}/api/v1/integrations/clinitrack`; it POSTs each message to
 * `/messages` here with `Authorization: Bearer <CLINITRACK_MESSAGES_TOKEN>`.
 */
@ApiTags('integrations')
@Controller('integrations/clinitrack')
export class ClinitrackController {
  constructor(private readonly messages: ClinitrackMessagesService) {}

  @Post('messages')
  @HttpCode(200)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'A CliniTrack message envelope (order.placed, order.cancelled). 200 processed or duplicate, 422 refused with the reason.' })
  @ServiceToken('clinitrack', 'CLINITRACK_MESSAGES_TOKEN')
  receive(@Body() body: Record<string, unknown>) {
    return this.messages.receive(body);
  }

  @Get('messages')
  @Roles(Role.PHARMACIST)
  @ApiOperation({ summary: 'Messages received from CliniTrack, refused ones first' })
  list(@Query('status') status?: string) {
    return this.messages.list(status);
  }

  @Get('drug-codes')
  @Roles(Role.PHARMACIST)
  @ApiOperation({ summary: 'CliniTrack item codes mapped to PharmTrack drugs (HPT codes)' })
  drugCodes() {
    return this.messages.listDrugCodes();
  }

  @Put('drug-codes')
  @Roles(Role.PHARMACIST)
  @ApiOperation({ summary: 'Add or change CliniTrack item code → HPT code mappings' })
  saveDrugCodes(@Body() dto: DrugCodesDto, @CurrentActor() actor: Actor) {
    return this.messages.upsertDrugCodes(dto.codes, actor);
  }
}
