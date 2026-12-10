import { Global, Module } from '@nestjs/common';
import { ClinitrackClient, HttpClinitrackClient } from './clinitrack.client';
import { IntegrationsController } from './integrations.controller';
import { IntegrationsService } from './integrations.service';
import { OutboxService } from './outbox.service';
import { AfricasTalkingSmsProvider, HttpSmsProvider, LogSmsProvider, SmsProvider } from './sms.provider';
import { HttpSupplyTrackClient, SupplyTrackClient } from './supplytrack.client';
import { HmisApiSupplyTrackClient } from './supplytrack-hmis.client';
import { clinitrackProtocol } from './clinitrack/settings';
import { SynergyClinitrackClient } from './clinitrack/synergy-clinitrack.client';
import { PrismaService } from '../prisma/prisma.service';

@Global()
@Module({
  providers: [
    // Which protocol each sibling speaks is a setting: PharmTrack's own contract, or the one the sibling implements.
    {
      provide: SupplyTrackClient,
      useFactory: () => (process.env.SUPPLYTRACK_PROTOCOL === 'hmis-api' ? new HmisApiSupplyTrackClient() : new HttpSupplyTrackClient()),
    },
    {
      provide: ClinitrackClient,
      inject: [PrismaService],
      useFactory: (prisma: PrismaService) => (clinitrackProtocol() === 'synergyone' ? new SynergyClinitrackClient(prisma) : new HttpClinitrackClient()),
    },
    {
      provide: SmsProvider,
      useFactory: () =>
        process.env.SMS_PROVIDER === 'http'
          ? new HttpSmsProvider()
          : process.env.SMS_PROVIDER === 'africastalking'
            ? new AfricasTalkingSmsProvider(process.env)
            : new LogSmsProvider(),
    },
    OutboxService,
    IntegrationsService,
  ],
  controllers: [IntegrationsController],
  exports: [SupplyTrackClient, ClinitrackClient, SmsProvider, OutboxService, IntegrationsService],
})
export class IntegrationsModule {}
