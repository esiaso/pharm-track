import { CallHandler, ExecutionContext, Injectable, NestInterceptor, SetMetadata } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { from, mergeMap, Observable } from 'rxjs';
import { PrismaService } from '../prisma/prisma.service';

const KEY = 'patient-names';
type Show = 'name' | 'file-number';

/**
 * Adds `patientName` and `patientFileNumber` beside each `patientId` in the
 * response. Use it with @PatientData, so that every read of a name is in the
 * access log; a response that is not logged gets `file-number` only.
 */
export const WithPatientNames = (show: Show = 'name') => SetMetadata(KEY, show);

type Row = Record<string, unknown> & { patientId: string };

/** Objects in a JSON-like body that carry a `patientId`. Dates and Decimals are left alone. */
export function rowsWithPatient(body: unknown, into: Row[] = []): Row[] {
  if (Array.isArray(body)) for (const x of body) rowsWithPatient(x, into);
  else if (body !== null && typeof body === 'object' && [Object.prototype, null].includes(Object.getPrototypeOf(body))) {
    const o = body as Record<string, unknown>;
    if (typeof o.patientId === 'string') into.push(o as Row);
    for (const v of Object.values(o)) if (v !== null && typeof v === 'object') rowsWithPatient(v, into);
  }
  return into;
}

@Injectable()
export class PatientNamesInterceptor implements NestInterceptor {
  constructor(
    private readonly reflector: Reflector,
    private readonly prisma: PrismaService,
  ) {}

  intercept(ctx: ExecutionContext, next: CallHandler): Observable<unknown> {
    const show = this.reflector.getAllAndOverride<Show | undefined>(KEY, [ctx.getHandler(), ctx.getClass()]);
    if (!show) return next.handle();
    return next.handle().pipe(mergeMap((body) => from(this.add(body, show))));
  }

  private async add(body: unknown, show: Show) {
    const rows = rowsWithPatient(body);
    if (!rows.length) return body;
    const held = await this.prisma.patientIdentity.findMany({ where: { patientId: { in: [...new Set(rows.map((r) => r.patientId))] } } });
    const byId = new Map(held.map((p) => [p.patientId, p]));
    for (const r of rows) {
      const p = byId.get(r.patientId);
      if (show === 'name') r.patientName = p?.fullName ?? null;
      r.patientFileNumber = p?.fileNumber ?? null;
    }
    return body;
  }
}
