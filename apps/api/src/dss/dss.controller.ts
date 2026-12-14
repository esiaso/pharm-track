import { Body, Controller, Get, HttpCode, Param, Post, Req, Res } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { Actor, CurrentActor, Role, Roles } from '../common/auth';
import { PublishReleaseDto, ReleaseVersionParams, WithdrawReleaseDto } from './dss.dto';
import { KnowledgeService } from './knowledge.service';

/**
 * Decision support (DSS): medication knowledge releases (DSS build prompt §6.2).
 * CliniTrack pulls the latest release with its SYSTEM account and checks the
 * sha256 before loading it.
 */
@ApiTags('dss')
@Controller('dss')
export class DssController {
  constructor(private readonly knowledge: KnowledgeService) {}

  @Get('knowledge/releases')
  @Roles(Role.PHARMACIST, Role.SYSTEM)
  @ApiOperation({ summary: 'Knowledge releases, newest first (without their content)' })
  list() {
    return this.knowledge.list();
  }

  @Get('knowledge/releases/preview')
  @Roles(Role.PHARMACIST)
  @ApiOperation({ summary: 'What a release built now would hold: row counts, sources, rows left out by precedence, and whether anything changed' })
  preview() {
    return this.knowledge.preview();
  }

  @Get('knowledge/releases/latest')
  @Roles(Role.PHARMACIST, Role.SYSTEM)
  @ApiOperation({ summary: 'The latest published release, as canonical JSON. ETag is the sha256; send If-None-Match to get 304 when unchanged.' })
  async latest(@Req() req: Request, @Res() res: Response) {
    send(req, res, await this.knowledge.latest());
  }

  @Get('knowledge/releases/:version')
  @Roles(Role.PHARMACIST, Role.SYSTEM)
  @ApiOperation({ summary: 'One release by version (YYYY.MM.n), as canonical JSON, withdrawn ones included (for rollback). ETag is the sha256.' })
  async get(@Param() p: ReleaseVersionParams, @Req() req: Request, @Res() res: Response) {
    send(req, res, await this.knowledge.get(p.version));
  }

  @Post('knowledge/releases')
  @Roles(Role.PHARMACIST)
  @ApiOperation({ summary: 'Publish a release of the active rules (every rule set in it was already approved by a second pharmacist). 409 when nothing changed.' })
  publish(@Body() dto: PublishReleaseDto, @CurrentActor() actor: Actor) {
    return this.knowledge.publish(actor, dto.reason, { force: dto.force });
  }

  @Post('knowledge/releases/:version/withdraw')
  @HttpCode(200)
  @Roles(Role.PHARMACIST)
  @ApiOperation({ summary: 'Withdraw a release: it is no longer offered as latest' })
  withdraw(@Param() p: ReleaseVersionParams, @Body() dto: WithdrawReleaseDto, @CurrentActor() actor: Actor) {
    return this.knowledge.withdraw(p.version, dto.reason, actor);
  }
}

/** Sends the release text exactly as hashed, so the receiver can check the sha256 over the body. */
function send(req: Request, res: Response, rec: { version: string; sha256: string; status: string; content: string; createdAt: Date }) {
  const etag = `"${rec.sha256}"`;
  res.setHeader('ETag', etag);
  res.setHeader('X-Knowledge-Release-Version', rec.version);
  res.setHeader('X-Knowledge-Release-Sha256', rec.sha256);
  res.setHeader('X-Knowledge-Release-Status', rec.status);
  res.setHeader('Cache-Control', 'no-cache');
  const inm = req.headers['if-none-match'];
  if (inm && inm.split(',').map((t) => t.trim().replace(/^W\//, '')).some((t) => t === etag || t === rec.sha256)) {
    res.status(304).end();
    return;
  }
  res.status(200).type('application/json; charset=utf-8').send(rec.content);
}
