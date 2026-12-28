// Invoice, CreditMemo, Bill, VendorCredit, Estimate and PurchaseOrder to the unified documents.
// Written from:
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/invoice
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/creditmemo
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/bill
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/vendorcredit
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/estimate
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/purchaseorder
// What the pages leave open was settled in the sandbox on 2026-12-20:
// - A void sets every amount to 0 (see ./txn for how a void is read).
// - An invoice made from a statement charge is returned with its subtotal line only, so the
//   subtotal is the total less the tax, never the sum of the lines.
// - GlobalTaxCalculation is left out by US companies ("Not applicable to US companies"). Without
//   it a document with a tax code or some tax is read as tax exclusive, and any other as without
//   tax: one created without a tax code comes back with a TxnTaxDetail of TotalTax 0 only.
// QuickBooks has no draft. A discount line is a line with a negative amount on its discount
// account. A description line moves no money and is read as 0. A subtotal line repeats other
// lines and is left out. TaxInclusiveAmt is "the total amount of the line item including tax",
// so it is the amount of a line of a tax inclusive document. QuickBooks also takes a tax inclusive
// document whose lines have none: it keeps the word, takes Amount as the amount without tax, and
// adds the tax (Canadian sandbox company, 2026-12-24), so that one is read as tax exclusive. A unified tax rate is a tax code
// (see ./tax), so a line's TaxCodeRef is its tax rate. On a US line it is TAX or NON, and TAX
// stands for TxnTaxCodeRef: "the US tax model can have just a single tax code for the entire
// transaction" (Finance.xsd). A TAX line of a document without one has no tax rate. Outside
// the US a line without a tax code comes back with NON, which is no code of the company there, so it
// has no tax rate (sandbox companies in the UK and Canada, 2026-12-23). Where a credit was used is recorded on payments, not on the credit.

import {
  Bill as UnifiedBill,
  CreditNote,
  DocumentLine,
  Estimate as UnifiedEstimate,
  Invoice as UnifiedInvoice,
  PurchaseOrder as UnifiedPurchaseOrder,
  VendorCredit as UnifiedVendorCredit,
} from '@billfold/server';
import type { DocumentStatus, TaxMode } from '@billfold/server';
import type {
  AnyLine,
  Bill,
  Booked,
  CreditMemo,
  Estimate,
  Invoice,
  Line,
  PurchaseOrder,
  Txn,
  VendorCredit,
} from '../vendor/document';
import { decimal, present } from './common';
import { estimateStatus, orderStatus } from './status';
import { DOCUMENT_CODE, NOT_TAXABLE } from './tax';
import {
  customer,
  memoOf,
  moneyIn,
  recordOf,
  trackingOf,
  vendor,
  voidedNote,
} from './txn';
import type { Money, Ref, Tracking } from './txn';

interface Sold {
  readonly Qty?: number | undefined;
  readonly UnitPrice?: number | undefined;
}

/** What a line holds: its own fields, its amount without and with tax, its class and tax code. */
interface Part {
  readonly fields: object;
  readonly net: number | undefined;
  readonly gross: number | undefined;
  /** The quantity and the unit price of an item that is sold. */
  readonly sold?: Sold;
  readonly classRef?: Ref;
  readonly taxCodeRef?: Ref;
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
          sold: detail,
          classRef: detail.ClassRef,
          taxCodeRef: detail.TaxCodeRef,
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
          taxCodeRef: detail.TaxCodeRef,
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
          taxCodeRef: detail.TaxCodeRef,
        },
  DiscountLineDetail: ({ DiscountLineDetail: detail, Amount }) =>
    detail === undefined
      ? undefined
      : {
          fields: { accountId: detail.DiscountAccountRef?.value },
          net: negative(Amount),
          gross: negative(Amount),
          classRef: detail.ClassRef,
          taxCodeRef: detail.TaxCodeRef,
        },
  // A line that brings in a payment that waited names that payment, and no account.
  DepositLineDetail: ({ DepositLineDetail: detail, Amount }) => ({
    fields: { accountId: detail?.AccountRef?.value },
    net: Amount,
    gross: undefined,
    classRef: detail?.ClassRef,
    taxCodeRef: detail?.TaxCodeRef,
  }),
  DescriptionOnly: () => ({ fields: {}, net: 0, gross: 0 }),
};

/** What every line of one document shares. */
interface LineContext {
  readonly money: Money;
  readonly inclusive: boolean;
  readonly classRef: Ref;
  readonly department: readonly Tracking[];
  readonly txnTaxCodeRef: Ref;
  readonly isUs: boolean;
}

/** The tax code of a line. TAX on a line stands for the one tax code of the document. */
function taxRateIdOf(part: Part, ctx: LineContext): string | undefined {
  const code = part.taxCodeRef?.value;
  if (code === DOCUMENT_CODE) {
    return ctx.txnTaxCodeRef?.value;
  }
  return code === NOT_TAXABLE && !ctx.isUs ? undefined : code;
}

/**
 * The unit price with its tax, like the amount of its line. QuickBooks keeps it without tax
 * (sandbox, 2026-12-26), so it is made from the amount. It is written to the seven decimals that
 * QuickBooks shows.
 */
function grossPrice({
  gross,
  sold: { Qty = 1, UnitPrice } = {},
}: Part): object {
  return gross === undefined || UnitPrice === undefined || Qty === 0
    ? {}
    : { unitPrice: decimal(Number((gross / Qty).toFixed(7))) };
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
      ...(ctx.inclusive ? grossPrice(part) : {}),
      amount: ctx.money(ctx.inclusive ? part.gross : part.net),
      taxRateId: taxRateIdOf(part, ctx),
      tracking: [
        ...trackingOf('class', part.classRef ?? ctx.classRef),
        ...ctx.department,
      ],
    }),
  );
  return found.data;
}

/** The lines that hold an amount of their own, with the lines of each group in its place. */
const ownLines = (lines: readonly AnyLine[]): readonly Line[] =>
  lines
    .flatMap((line): readonly Line[] => line.GroupLineDetail?.Line ?? [line])
    .filter(line => line.DetailType !== 'SubTotalLineDetail');

/** The unified lines, or nothing when one cannot be read. */
function linesFrom(
  lines: readonly AnyLine[],
  ctx: LineContext,
): readonly DocumentLine[] | undefined {
  const read = ownLines(lines).map(line => lineFrom(line, ctx));
  const lineList = read.flatMap(line => (line === undefined ? [] : [line]));
  return lineList.length === read.length ? lineList : undefined;
}

const TAX_MODES: Readonly<Partial<Record<string, TaxMode>>> = {
  TaxExcluded: 'exclusive',
  TaxInclusive: 'inclusive',
  NotApplicable: 'none',
};

/** Whether every line has an amount that includes its tax. */
const hasGross = (lines: readonly AnyLine[]): boolean =>
  ownLines(lines).every(
    line => READERS[line.DetailType]?.(line)?.gross !== undefined,
  );

/** Whether the transaction names a tax code or has a tax. */
const isTaxed = ({ TxnTaxDetail: detail }: Txn): boolean =>
  detail?.TxnTaxCodeRef !== undefined || (detail?.TotalTax ?? 0) !== 0;

function taxModeOf(txn: Txn): TaxMode | undefined {
  if (txn.GlobalTaxCalculation !== undefined) {
    const said = TAX_MODES[txn.GlobalTaxCalculation];
    return said === 'inclusive' && !hasGross(txn.Line) ? 'exclusive' : said;
  }
  return isTaxed(txn) ? 'exclusive' : 'none';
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

/** The lines, the sums and the currency of any transaction with lines. */
export function linedOf(txn: Txn): object {
  const money = moneyIn(txn.CurrencyRef.value);
  const taxMode = taxModeOf(txn);
  return present({
    currency: txn.CurrencyRef.value,
    exchangeRate: decimal(txn.ExchangeRate),
    taxMode,
    lines: linesFrom(txn.Line, {
      money,
      inclusive: taxMode === 'inclusive',
      classRef: txn.ClassRef,
      department: trackingOf('department', txn.DepartmentRef),
      txnTaxCodeRef: txn.TxnTaxDetail?.TxnTaxCodeRef,
      isUs: txn.GlobalTaxCalculation === undefined,
    }),
    ...totalsOf(txn, money),
  });
}

/** The fields every document has, with nothing for a field that has no value. */
const sumsOf = (txn: Txn, contactId: string): object =>
  present({
    ...recordOf(txn),
    number: txn.DocNumber,
    contactId,
    issueDate: txn.TxnDate,
    ...linedOf(txn),
  });

/** The fields of a document that is in the books. */
function documentOf(txn: Booked, contactId: string, balance: number): object {
  const voided = voidedNote(txn);
  return present({
    ...sumsOf(txn, contactId),
    status: statusOf(voided, balance),
    memo: memoOf(txn, voided),
    balance: moneyIn(txn.CurrencyRef.value)(balance),
  });
}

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

/** The unified estimate. QuickBooks has no void of it. */
export const estimateFrom = (txn: Estimate): UnifiedEstimate | undefined =>
  UnifiedEstimate.safeParse(
    present({
      ...sumsOf(txn, customer(txn.CustomerRef)),
      status: estimateStatus(txn),
      memo: memoOf(txn, undefined),
      expiryDate: txn.ExpirationDate,
    }),
  ).data;

/** The unified purchase order. QuickBooks has no void of it either. */
export const purchaseOrderFrom = (
  txn: PurchaseOrder,
): UnifiedPurchaseOrder | undefined =>
  UnifiedPurchaseOrder.safeParse(
    present({
      ...sumsOf(txn, vendor(txn.VendorRef)),
      status: orderStatus(txn),
      memo: memoOf(txn, undefined),
    }),
  ).data;
