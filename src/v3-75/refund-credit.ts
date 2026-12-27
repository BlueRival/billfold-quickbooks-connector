// Reads what a new refund pays back, and refuses a refund that does not fit it.
// Written from:
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/creditmemo
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/vendorcredit
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/payment
// A vendor credit names its payable account. Credit memos and payments did not name their
// receivable account in the sandbox (2026-12-27).

import { toMinorUnits } from '@billfold/server';
import type { RefundCreate, VendorRefundCreate } from '@billfold/server';
import { createError, err, ok } from '@billfold/server/connector';
import type { CallContext, Result } from '@billfold/server/connector';
import { z } from 'zod';
import type { Settings } from '../options';
import type { Issue } from './map/common';
import { readOne } from './reads';
import { PaymentResponse } from './vendor/payment';
import type { Line } from './vendor/payment';

export type RefundWrite = RefundCreate | VendorRefundCreate;
type Allocation = RefundWrite['allocations'][number];

/** What is paid back. */
export interface Credit {
  /** The QuickBooks id of its contact. */
  readonly contactId: string;
  readonly currency: string;
  /** What is left of it, as QuickBooks writes amounts. */
  readonly left: number;
  /** The receivable or payable account it is on, when it says so. */
  readonly accountId?: string | undefined;
  /** How a line of a payment names it. A payment that is paid back has none. */
  readonly txnType?: string;
  /** A payment that is paid back, as it is now. */
  readonly payment?: {
    readonly syncToken: string;
    readonly lines: readonly Line[];
  };
}

const Ref = z.object({ value: z.string().min(1) });
const Balanced = z.object({ CurrencyRef: Ref, Balance: z.number() });

const CREDITS: Readonly<
  Record<
    Exclude<Allocation['documentType'], 'bill_payment'>,
    { readonly path: string; readonly schema: z.ZodType<Credit> }
  >
> = {
  credit_note: {
    path: 'creditmemo',
    schema: z
      .object({ CreditMemo: Balanced.extend({ CustomerRef: Ref }) })
      .transform(({ CreditMemo: memo }) => ({
        contactId: memo.CustomerRef.value,
        currency: memo.CurrencyRef.value,
        left: memo.Balance,
        txnType: 'CreditMemo',
      })),
  },
  vendor_credit: {
    path: 'vendorcredit',
    schema: z
      .object({
        VendorCredit: Balanced.extend({
          VendorRef: Ref,
          APAccountRef: Ref.optional(),
        }),
      })
      .transform(({ VendorCredit: credit }) => ({
        contactId: credit.VendorRef.value,
        currency: credit.CurrencyRef.value,
        left: credit.Balance,
        accountId: credit.APAccountRef?.value,
        txnType: 'VendorCredit',
      })),
  },
  payment: {
    path: 'payment',
    schema: PaymentResponse.and(
      z.object({ Payment: z.object({ UnappliedAmt: z.number() }) }),
    ).transform(({ Payment: payment }) => ({
      contactId: payment.CustomerRef.value,
      currency: payment.CurrencyRef.value,
      left: payment.UnappliedAmt,
      payment: { syncToken: payment.SyncToken, lines: payment.Line },
    })),
  },
};

const DOCUMENT_ID = 'allocations.0.documentId';
const MISSING = 'No record of this type has this id.';
const OTHER_CONTACT = 'This is not the contact of the record.';
const OTHER_CURRENCY = 'This is not the currency of the record.';
const OVER = 'This is more than what is left of the record.';

export const refused = (issues: readonly Issue[]) =>
  err(createError('rejected', { reason: 'other', issues }));

/** The refusal of a refund that is more than what is left. */
export const refusedOver = () =>
  err(
    createError('rejected', {
      reason: 'over_allocated',
      issues: [{ path: 'allocations.0.amount', message: OVER }],
    }),
  );

/** Whether the refund takes no more than what is left of the credit. */
export function fits(input: RefundWrite, { left }: Credit): boolean {
  const minor = toMinorUnits(String(left), input.currency);
  return minor.ok && input.amount <= minor.value;
}

/** What a new refund says about what it pays back. */
export interface Asked {
  readonly allocation: Allocation;
  /** The QuickBooks id of the contact. */
  readonly contactId: string;
  readonly currency: string;
  readonly operation: string;
}

/** The credit, or why the refund cannot name it. */
function compared(credit: Credit, { contactId, currency }: Asked) {
  const issues = [
    ...(credit.contactId === contactId
      ? []
      : [{ path: 'contactId', message: OTHER_CONTACT }]),
    ...(credit.currency === currency
      ? []
      : [{ path: 'currency', message: OTHER_CURRENCY }]),
  ];
  return issues.length === 0 ? ok(credit) : refused(issues);
}

/** Reads what the refund pays back. It has to have the contact and the currency of the refund. */
export async function creditOf(
  ctx: CallContext,
  settings: Settings,
  asked: Asked,
): Promise<Result<Credit>> {
  const { documentType, documentId } = asked.allocation;
  // A bill payment pays what it is for and leaves nothing, and the capabilities say so.
  if (documentType === 'bill_payment') {
    return err(createError('unsupported'));
  }
  const { path, schema } = CREDITS[documentType];
  const found = await readOne(ctx, {
    settings,
    path: `${path}/${encodeURIComponent(documentId)}`,
    operation: asked.operation,
    schema,
  });
  if (found.ok) {
    return compared(found.value, asked);
  }
  // not_found is for the record a call addresses by id; this one is named by the input.
  return found.error.code === 'not_found'
    ? refused([{ path: DOCUMENT_ID, message: MISSING }])
    : found;
}
