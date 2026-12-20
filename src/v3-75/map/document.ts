// Invoice, CreditMemo, Bill and VendorCredit to the unified documents.
// Written from:
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/invoice
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/creditmemo
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/bill
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/vendorcredit
// What the pages leave open was settled in the sandbox on 2026-12-20:
// - A void keeps the record, sets every amount to 0 and writes "Voided" before the private note.
//   That is the only sign of a void, so a record with a total of 0 and such a note is read as void.
// - An invoice made from a statement charge is returned with its subtotal line only, so the
//   subtotal is the total less the tax, never the sum of the lines.
// - GlobalTaxCalculation is left out by US companies ("Not applicable to US companies"). Without
//   it a document with TxnTaxDetail is read as tax exclusive and one without as without tax.
// QuickBooks has no draft. A discount line is a line with a negative amount on its discount
// account. A description line moves no money and is read as 0. A subtotal line repeats other
// lines and is left out. TaxInclusiveAmt is "the total amount of the line item including tax",
// so it is the amount of a line of a tax inclusive document. Tax codes are not tax rates and are
// not read. Where a credit was used is recorded on payments, not on the credit.

import {
  Bill as UnifiedBill,
  CreditNote,
  CurrencyCode,
  DocumentLine,
  Invoice as UnifiedInvoice,
  VendorCredit as UnifiedVendorCredit,
  toMinorUnits,
} from 'billfold';
import type { DocumentStatus, TaxMode } from 'billfold';
import type {
  AnyLine,
  Bill,
  CreditMemo,
  Invoice,
  Line,
  Txn,
  VendorCredit,
} from '../vendor/document';
import { decimal, present, utc } from './common';
import type { Kind } from './tracking';

interface Named {
  readonly value: string;
}
type Ref = Named | undefined;

/** A tracking reference before the unified check. */
interface Tracking {
  readonly categoryId: string;
  readonly optionId: string;
}

/** An amount in minor units, or nothing when the currency cannot hold it. */
type Money = (value: number | undefined) => number | undefined;

function moneyIn(currency: string): Money {
  const code = CurrencyCode.safeParse(currency);
  return value => {
    if (!code.success || value === undefined) {
      return undefined;
    }
    const amount = toMinorUnits(String(value), code.data);
    return amount.ok ? amount.value : undefined;
  };
}

const trackingOf = (kind: Kind, ref: Ref): readonly Tracking[] =>
  ref === undefined
    ? []
    : [{ categoryId: kind, optionId: `${kind}:${ref.value}` }];

/** What a line holds: its own fields, its amount without and with tax, and its class. */
interface Part {
  readonly fields: object;
  readonly net: number | undefined;
  readonly gross: number | undefined;
  readonly classRef?: Ref;
}

type Reader = (line: Line) => Part | undefined;

const negative = (value: number | undefined): number | undefined =>
  value === undefined ? undefined : -value;

const READERS: Readonly<Partial<Record<string, Reader>>> = {
  SalesItemLineDetail: ({ SalesItemLineDetail: detail, Amount }) =>
    detail === undefined
      ? undefined
      : {
          fields: {
            itemId: detail.ItemRef?.value,
            accountId: detail.ItemAccountRef?.value,
            quantity: decimal(detail.Qty),
            unitPrice: decimal(detail.UnitPrice),
          },
          net: Amount,
          gross: detail.TaxInclusiveAmt,
          classRef: detail.ClassRef,
        },
  ItemBasedExpenseLineDetail: ({
    ItemBasedExpenseLineDetail: detail,
    Amount,
  }) =>
    detail === undefined
      ? undefined
      : {
          fields: {
            itemId: detail.ItemRef?.value,
            quantity: decimal(detail.Qty),
            unitPrice: decimal(detail.UnitPrice),
          },
          net: Amount,
          gross: detail.TaxInclusiveAmt,
          classRef: detail.ClassRef,
        },
  AccountBasedExpenseLineDetail: ({
    AccountBasedExpenseLineDetail: detail,
    Amount,
  }) =>
    detail === undefined
      ? undefined
      : {
          fields: { accountId: detail.AccountRef.value },
          net: Amount,
          gross: detail.TaxInclusiveAmt,
          classRef: detail.ClassRef,
        },
  DiscountLineDetail: ({ DiscountLineDetail: detail, Amount }) =>
    detail === undefined
      ? undefined
      : {
          fields: { accountId: detail.DiscountAccountRef?.value },
          net: negative(Amount),
          gross: negative(Amount),
          classRef: detail.ClassRef,
        },
  DescriptionOnly: () => ({ fields: {}, net: 0, gross: 0 }),
};

/** What every line of one document shares. */
interface LineContext {
  readonly money: Money;
  readonly inclusive: boolean;
  readonly classRef: Ref;
  readonly department: readonly Tracking[];
}

function lineFrom(line: Line, ctx: LineContext): DocumentLine | undefined {
  const part = READERS[line.DetailType]?.(line);
  if (part === undefined) {
    return undefined;
  }
  const found = DocumentLine.safeParse(
    present({
      id: line.Id,
      description: line.Description,
      ...part.fields,
      amount: ctx.money(ctx.inclusive ? part.gross : part.net),
      tracking: [
        ...trackingOf('class', part.classRef ?? ctx.classRef),
        ...ctx.department,
      ],
    }),
  );
  return found.data;
}

/** The lines, with the lines of each group in its place, or nothing when one cannot be read. */
function linesFrom(
  lines: readonly AnyLine[],
  ctx: LineContext,
): readonly DocumentLine[] | undefined {
  const read = lines
    .flatMap((line): readonly Line[] => line.GroupLineDetail?.Line ?? [line])
    .filter(line => line.DetailType !== 'SubTotalLineDetail')
    .map(line => lineFrom(line, ctx));
  const lineList = read.flatMap(line => (line === undefined ? [] : [line]));
  return lineList.length === read.length ? lineList : undefined;
}

const TAX_MODES: Readonly<Partial<Record<string, TaxMode>>> = {
  TaxExcluded: 'exclusive',
  TaxInclusive: 'inclusive',
  NotApplicable: 'none',
};

function taxModeOf(txn: Txn): TaxMode | undefined {
  if (txn.GlobalTaxCalculation !== undefined) {
    return TAX_MODES[txn.GlobalTaxCalculation];
  }
  return txn.TxnTaxDetail === undefined ? 'none' : 'exclusive';
}

const VOIDED = /^Voided(?: - )?/;

/** What is left of the note of a voided record, or nothing when the record is not void. */
function voidedNote(txn: Txn): string | undefined {
  const note = txn.PrivateNote ?? '';
  return txn.TotalAmt === 0 && VOIDED.test(note)
    ? note.replace(VOIDED, '')
    : undefined;
}

/** The note as it was written, without what a void put before it. */
function memoOf(txn: Txn, voided: string | undefined): string | undefined {
  const memo = voided ?? txn.PrivateNote;
  return memo === '' ? undefined : memo;
}

function statusOf(voided: string | undefined, balance: number): DocumentStatus {
  if (voided !== undefined) {
    return 'void';
  }
  return balance === 0 ? 'closed' : 'open';
}

function totalsOf(txn: Txn, money: Money): object {
  const total = money(txn.TotalAmt);
  const taxTotal = money(txn.TxnTaxDetail?.TotalTax ?? 0);
  return {
    subtotal:
      total === undefined || taxTotal === undefined
        ? undefined
        : total - taxTotal,
    taxTotal,
    total,
  };
}

/** The fields every document has, with nothing for a field that has no value. */
function documentOf(txn: Txn, contactId: string, balance: number): object {
  const money = moneyIn(txn.CurrencyRef.value);
  const taxMode = taxModeOf(txn);
  const voided = voidedNote(txn);
  return present({
    id: txn.Id,
    version: txn.SyncToken,
    createdAt: utc(txn.MetaData.CreateTime),
    updatedAt: utc(txn.MetaData.LastUpdatedTime),
    status: statusOf(voided, balance),
    number: txn.DocNumber,
    contactId,
    issueDate: txn.TxnDate,
    currency: txn.CurrencyRef.value,
    exchangeRate: decimal(txn.ExchangeRate),
    taxMode,
    memo: memoOf(txn, voided),
    lines: linesFrom(txn.Line, {
      money,
      inclusive: taxMode === 'inclusive',
      classRef: txn.ClassRef,
      department: trackingOf('department', txn.DepartmentRef),
    }),
    ...totalsOf(txn, money),
    balance: money(balance),
  });
}

const customer = (ref: Named): string => `customer:${ref.value}`;
const vendor = (ref: Named): string => `vendor:${ref.value}`;

/** The unified invoice, or nothing when the record does not fit the unified model. */
export const invoiceFrom = (txn: Invoice): UnifiedInvoice | undefined =>
  UnifiedInvoice.safeParse(
    present({
      ...documentOf(txn, customer(txn.CustomerRef), txn.Balance),
      dueDate: txn.DueDate,
    }),
  ).data;

/** The unified credit note. What is left of it is RemainingCredit. */
export const creditNoteFrom = (txn: CreditMemo): CreditNote | undefined =>
  CreditNote.safeParse({
    ...documentOf(
      txn,
      customer(txn.CustomerRef),
      txn.RemainingCredit ?? txn.Balance,
    ),
    allocations: [],
  }).data;

export const billFrom = (txn: Bill): UnifiedBill | undefined =>
  UnifiedBill.safeParse(
    present({
      ...documentOf(txn, vendor(txn.VendorRef), txn.Balance),
      dueDate: txn.DueDate,
    }),
  ).data;

export const vendorCreditFrom = (
  txn: VendorCredit,
): UnifiedVendorCredit | undefined =>
  UnifiedVendorCredit.safeParse({
    ...documentOf(txn, vendor(txn.VendorRef), txn.Balance),
    allocations: [],
  }).data;
