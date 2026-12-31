import { Global, Module } from '@nestjs/common';
import { ClinitrackClient } from './clinitrack.client';
import { IntegrationsController } from './integrations.controller';
import { IntegrationsService } from './integrations.service';
import { OutboxService } from './outbox.service';
import { AfricasTalkingSmsProvider, HttpSmsProvider, LogSmsProvider, SmsProvider } from './sms.provider';
import { SupplyTrackClient } from './supplytrack.client';
import { ConnectorsController } from './connectors/connectors.controller';
import { ConnectorsService } from './connectors/connectors.service';
import { SwitchingClinitrackClient, SwitchingSupplyTrackClient } from './connectors/switching.clients';
import { PrismaService } from '../prisma/prisma.service';

@Global()
@Module({
  providers: [
    // Which protocol each sibling speaks, its address and keys: Administration > Connectors, else the server settings.
    ConnectorsService,
    { provide: SupplyTrackClient, useFactory: () => new SwitchingSupplyTrackClient() },
    { provide: ClinitrackClient, inject: [PrismaService], useFactory: (prisma: PrismaService) => new SwitchingClinitrackClient(prisma) },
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
  controllers: [IntegrationsController, ConnectorsController],
  exports: [SupplyTrackClient, ClinitrackClient, SmsProvider, OutboxService, IntegrationsService],
})
export class IntegrationsModule {}
