import { Module } from '@nestjs/common';
import { HttpMareziRelayClient, MareziRelayClient } from './marezi-relay.client';
import { QueueController } from './queue.controller';
import { QueueService } from './queue.service';

@Module({
  controllers: [QueueController],
  providers: [{ provide: MareziRelayClient, useClass: HttpMareziRelayClient }, QueueService],
  exports: [MareziRelayClient],
})
export class QueueModule {}
