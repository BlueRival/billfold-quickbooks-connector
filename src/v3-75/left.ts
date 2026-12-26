// What is left of the documents that a new payment is used for.
// Written from:
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/payment
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/billpayment
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/journalentry
// Sandbox companies in the US and the UK, 2026-12-19 and 2026-12-26:
// - A line for more than an invoice, a bill or a journal entry still owes is cut to that with no
//   error, and so is one for more of a vendor credit than is left, which changes the total of the
//   payment too. More of a credit memo than is left is fault 6000.
// - A journal entry has no balance. Its LinkedTxn names the payments that were used for it, and what
//   is left is its net for the contact less their lines.

import { toMinorUnits } from '@billfold/server';
import type { PaymentAllocation } from '@billfold/server';
import { createError, err, ok } from '@billfold/server/connector';
import type { CallContext, Result } from '@billfold/server/connector';
import { z } from 'zod';
import type { Settings } from '../options';
import type { Issue } from './map/common';
import type { PaymentWrite } from './map/payment-body';
import { netsOf } from './owed';
import type { Side } from './owed';
import { byIds, readOne, safe } from './reads';
import { JournalEntryResponse } from './vendor/journal';
import type { JournalEntry } from './vendor/journal';
import type { Txn } from './vendor/payment';

/** Who pays, and how the payments that were made before are read. */
export interface Payer {
  readonly settings: Settings;
  readonly side: Side;
  /** The QuickBooks id of the contact. */
  readonly contactId: string;
  /** The entity of the payment, for example `BillPayment`. */
  readonly name: string;
  readonly operation: string;
  /** The payments of a query, each with its contact. */
  readonly payments: z.ZodType<
    readonly { readonly txn: Txn; readonly contactId: string }[]
  >;
}

/** What is left of one document, in minor units, or why the payment cannot name it. */
type Left = { readonly minor: number } | { readonly message: string };

const Balance = z.object({ Balance: z.number() });
const BALANCES: Readonly<
  Record<
    Exclude<PaymentAllocation['documentType'], 'journal_entry'>,
    { readonly path: string; readonly schema: z.ZodType<number> }
  >
> = {
  invoice: {
    path: 'invoice',
    schema: z
      .object({ Invoice: Balance })
      .transform(({ Invoice }) => Invoice.Balance),
  },
  credit_note: {
    path: 'creditmemo',
    schema: z
      .object({ CreditMemo: Balance })
      .transform(({ CreditMemo }) => CreditMemo.Balance),
  },
  bill: {
    path: 'bill',
    schema: z.object({ Bill: Balance }).transform(({ Bill }) => Bill.Balance),
  },
  vendor_credit: {
    path: 'vendorcredit',
    schema: z
      .object({ VendorCredit: Balance })
      .transform(({ VendorCredit }) => VendorCredit.Balance),
  },
};

const MISSING = 'No document of this kind has this id.';
const NOT_THEIRS =
  'This journal entry has nothing on the account of the contact.';
const UNCLEAR =
  'What is left of this journal entry is not known, because something other than a payment used it.';
const OVER = 'This is more than is left of the document.';
const OTHER_WAY =
  'The amount for a journal entry is negative when it is owed to the contact, and positive when the contact owes it.';

/** What earlier payments of the contact used of the entry. */
async function usedOf(
  ctx: CallContext,
  { settings, contactId, name, payments }: Payer,
  { Id, LinkedTxn }: JournalEntry,
): Promise<Result<number>> {
  const ids = safe(
    LinkedTxn.filter(({ TxnType }) => TxnType.startsWith(name)).map(
      ({ TxnId }) => TxnId,
    ),
  );
  const asked = { entity: name, ids, schema: payments };
  const found = await byIds(ctx, settings, asked);
  if (!found.ok) {
    return found;
  }
  const lines = found.value
    .filter(one => one.contactId === contactId)
    .flatMap(({ txn }) => txn.Line)
    .filter(({ LinkedTxn: links }) =>
      links.some(
        ({ TxnId, TxnType }) => TxnId === Id && TxnType === 'JournalEntry',
      ),
    );
  return ok(lines.reduce((sum, { Amount }) => sum + Amount, 0));
}

const isPayment = ({ TxnType }: { readonly TxnType: string }): boolean =>
  TxnType.startsWith('Payment') || TxnType.startsWith('BillPayment');

/** What is left of a journal entry for the contact. Below zero when it is owed to the contact. */
async function leftOfEntry(
  ctx: CallContext,
  payer: Payer,
  entry: JournalEntry,
): Promise<Result<number | string>> {
  const net = await netsOf(ctx, payer.settings, [payer.side, [entry]]);
  if (!net.ok) {
    return net;
  }
  const { contactId } = payer;
  const whole = net.value({ journalId: entry.Id, contactId });
  if (whole === 0) {
    return ok(NOT_THEIRS);
  }
  if (!entry.LinkedTxn.every(isPayment)) {
    return ok(UNCLEAR);
  }
  const used = await usedOf(ctx, payer, entry);
  return used.ok ? ok(Math.sign(whole) * (Math.abs(whole) - used.value)) : used;
}

/** What is left of a document, as QuickBooks writes amounts, or why it cannot be named. */
async function amountLeft(
  ctx: CallContext,
  payer: Payer,
  { documentType, documentId }: PaymentAllocation,
): Promise<Result<number | string>> {
  const { settings, operation } = payer;
  const id = encodeURIComponent(documentId);
  if (documentType !== 'journal_entry') {
    const { path, schema } = BALANCES[documentType];
    const asked = { settings, path: `${path}/${id}`, operation, schema };
    return await readOne(ctx, asked);
  }
  const entry = await readOne(ctx, {
    settings,
    path: `journalentry/${id}`,
    operation,
    schema: JournalEntryResponse.transform(({ JournalEntry: one }) => one),
  });
  return entry.ok ? await leftOfEntry(ctx, payer, entry.value) : entry;
}

/** What is left of a document in minor units. A document that is not there is no failure. */
async function leftOf(
  ctx: CallContext,
  payer: Payer,
  [allocation, currency]: readonly [
    PaymentAllocation,
    PaymentWrite['currency'],
  ],
): Promise<Result<Left>> {
  const found = await amountLeft(ctx, payer, allocation);
  if (!found.ok) {
    // not_found is for the record a call addresses by id; this one is named by the input.
    return found.error.code === 'not_found' ? ok({ message: MISSING }) : found;
  }
  if (typeof found.value === 'string') {
    return ok({ message: found.value });
  }
  // The sum of some amounts can have more decimals than any of them.
  const amount = String(Number(found.value.toFixed(6)));
  const minor = toMinorUnits(amount, currency);
  return minor.ok
    ? ok({ minor: minor.value })
    : err(createError('response_invalid'));
}

/** What is wrong with an allocation. */
export interface Misfit extends Issue {
  /** Whether it is more than what is left. Otherwise the payment cannot name the document. */
  readonly isOver: boolean;
}

function misfitIn(path: string, amount: number, left: Left): readonly Misfit[] {
  if ('message' in left) {
    const { message } = left;
    return [{ path: `${path}.documentId`, message, isOver: false }];
  }
  const { minor } = left;
  if (amount * minor < 0) {
    return [{ path: `${path}.amount`, message: OTHER_WAY, isOver: false }];
  }
  return Math.abs(amount) > Math.abs(minor)
    ? [{ path: `${path}.amount`, message: OVER, isOver: true }]
    : [];
}

const lessen = (left: Left, amount: number): Left =>
  'message' in left ? left : { minor: left.minor - amount };

/** Compares each allocation with what is left of its document after the ones before it. */
export async function misfitsOf(
  ctx: CallContext,
  payer: Payer,
  { allocations, currency }: PaymentWrite,
): Promise<Result<readonly Misfit[]>> {
  const known = new Map<string, Result<Left>>();
  const misfits: Misfit[] = [];
  for (const [index, allocation] of allocations.entries()) {
    const { documentType, documentId, amount } = allocation;
    const key = `${documentType}:${documentId}`;
    const left =
      known.get(key) ?? (await leftOf(ctx, payer, [allocation, currency]));
    if (!left.ok) {
      return left;
    }
    const path = `allocations.${String(index)}`;
    misfits.push(...misfitIn(path, amount, left.value));
    known.set(key, ok(lessen(left.value, amount)));
  }
  return ok(misfits);
}
