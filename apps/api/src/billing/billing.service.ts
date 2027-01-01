import { ConflictException, Injectable, Logger } from '@nestjs/common';
import type { BillingOutcome, BillingRule, Prisma } from '@prisma/client';
import { Actor } from '../common/auth';
import { ClinitrackClient } from '../integrations/clinitrack.client';
import type { LineBilling } from '../integrations/clinitrack/billing-calls';
import { IntegrationError } from '../integrations/http';
import { PrismaService } from '../prisma/prisma.service';

/** A line's billing beside the line it belongs to. UNKNOWN when CliniTrack did not answer. */
export type CheckedLine = Omit<LineBilling, 'id'> & { prescriptionItemId: string; ref: string };

export interface BillingView {
  /** CLEAR: every line can be handed over. NOT_SUPPORTED: this CliniTrack cannot say, so nothing is stopped. */
  outcome: BillingOutcome | 'NOT_SUPPORTED';
  checkedAt: string;
  rule: BillingRule;
  /** Lines that are not clear can be handed over with a reason. */
  reasonAllowed: boolean;
  lines: CheckedLine[];
}

type OrderLike = { facilityId: string; priority: string; prescription: { channel: string } };
type ItemLike = { id: string; externalRef: string | null };

const unknown = (i: ItemLike): CheckedLine => ({
  prescriptionItemId: i.id, ref: i.externalRef!, state: 'UNKNOWN', clear: false, message: 'CliniTrack did not answer', accountNumber: null, chargedKes: 0, patientKes: 0, dueKes: 0, payers: [], receipts: [],
});

/** Asks CliniTrack where prescription lines stand with billing, and decides whether they can be handed over. */
@Injectable()
export class BillingService {
  private readonly log = new Logger(BillingService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly clinitrack: ClinitrackClient,
  ) {}

  async check(order: OrderLike, items: ItemLike[]): Promise<BillingView> {
    const profile = await this.prisma.facilityProfile.findUnique({ where: { facilityId: order.facilityId }, select: { billingRule: true } });
    const rule = profile?.billingRule ?? 'REQUIRE_REASON';
    const view = (outcome: BillingView['outcome'], lines: CheckedLine[]): BillingView => ({ outcome, checkedAt: new Date().toISOString(), rule, reasonAllowed: this.reasonAllowed(order, rule, outcome), lines });
    const billed = items.filter((i) => i.externalRef);
    if (!billed.length) return view('NOT_SUPPORTED', []);
    let answers: LineBilling[] | null;
    try {
      answers = await this.clinitrack.billing(billed.map((i) => i.externalRef!));
    } catch (e) {
      if (!(e instanceof IntegrationError)) throw e;
      this.log.warn(`Billing not read from CliniTrack: ${e.message}`);
      return view('UNKNOWN', billed.map(unknown));
    }
    if (!answers) return view('NOT_SUPPORTED', []);
    const lines = billed.map((i): CheckedLine => {
      const found = answers.find((a) => a.id === i.externalRef);
      if (!found) return unknown(i);
      const { id: ref, ...billing } = found;
      return { prescriptionItemId: i.id, ref, ...billing };
    });
    return view(lines.every((l) => l.clear) ? 'CLEAR' : lines.some((l) => !l.clear && l.state !== 'UNKNOWN') ? 'NOT_CLEAR' : 'UNKNOWN', lines);
  }

  /** Medicines sold over the counter are paid for first, always. A strict facility lets only urgent orders, or a silent CliniTrack, go by a reason. */
  private reasonAllowed(order: OrderLike, rule: BillingRule, outcome: BillingView['outcome']) {
    if (order.prescription.channel === 'OTC') return false;
    return rule !== 'BLOCK' || outcome === 'UNKNOWN' || order.priority === 'STAT';
  }

  /** The check at the hand-over: refuses it (409 BILLING_NOT_CLEARED) when the billing is not clear and the rule stops it. */
  async assertCleared(order: OrderLike, items: ItemLike[], reason: string | undefined): Promise<BillingView> {
    const view = await this.check(order, items);
    const otc = order.prescription.channel === 'OTC';
    if (view.outcome === 'NOT_SUPPORTED' && !otc) return view;
    if (view.outcome === 'CLEAR') return view;
    if (!otc && view.rule === 'SHOW') return view;
    if (view.reasonAllowed && reason?.trim()) return view;
    const open = view.lines.filter((l) => !l.clear);
    const message = otc
      ? view.outcome === 'NOT_CLEAR'
        ? 'This over-the-counter sale is not paid yet. Send the customer to the cashier, then check again.'
        : 'CliniTrack could not confirm that this over-the-counter sale is paid. Try again in a moment.'
      : view.outcome === 'UNKNOWN'
        ? 'CliniTrack did not answer, so the billing could not be checked. Give a reason to dispense without it.'
        : view.reasonAllowed
          ? 'The billing is not clear in CliniTrack. Give a reason to dispense, or send the patient to the cashier.'
          : 'The billing is not clear in CliniTrack. Send the patient to the cashier, then check again.';
    throw new ConflictException({ statusCode: 409, error: 'Conflict', code: 'BILLING_NOT_CLEARED', message, billing: { ...view, lines: open } });
  }

  /** Keeps the check with the order, and gives what goes to CliniTrack with the dispense. */
  async record(tx: Prisma.TransactionClient, dispenseOrderId: string, view: BillingView, reason: string | undefined, actor: Actor) {
    if (view.outcome === 'NOT_SUPPORTED') return undefined;
    const why = view.outcome === 'CLEAR' ? null : reason?.trim() || null;
    const by = actor.staff?.name ?? actor.id;
    await tx.billingCheck.create({
      data: {
        dispenseOrderId,
        outcome: view.outcome,
        items: view.lines.map(({ prescriptionItemId, ref, state, clear, message, patientKes, dueKes, receipts }) => ({ prescriptionItemId, ref, state, clear, message, patientKes, dueKes, receipts })) as Prisma.InputJsonValue,
        reason: why,
        checkedBy: actor.id,
        checkedByName: actor.staff?.name ?? null,
        checkedAt: view.checkedAt,
      },
    });
    return { checkedAt: view.checkedAt, checkedBy: by, reason: why, items: view.lines.map(({ ref, state, clear }) => ({ ref, state, clear })) };
  }

  /** Live billing of many lines at once, for a list. Null when CliniTrack cannot say. */
  async many(refs: string[]): Promise<Map<string, LineBilling> | null> {
    if (!refs.length) return new Map();
    try {
      const answers = await this.clinitrack.billing(refs);
      return answers && new Map(answers.map((a) => [a.id, a]));
    } catch (e) {
      if (!(e instanceof IntegrationError)) throw e;
      this.log.warn(`Billing not read from CliniTrack: ${e.message}`);
      return null;
    }
  }
}
