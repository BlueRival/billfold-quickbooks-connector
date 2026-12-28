// A unified document, new or changed, to its QuickBooks record.
// Written from:
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/invoice
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/creditmemo
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/bill
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/vendorcredit
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/estimate
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/purchaseorder
// A sales line names its item (SalesItemLineDetail), and the item names the account. A purchase
// line names an item (ItemBasedExpenseLineDetail) or an account (AccountBasedExpenseLineDetail).
// The capabilities say that an account line has no item, quantity or unit price, and that
// discounts and tracking are not written, so core refuses those before this runs. ./document-tax
// finds the tax codes.

import { fromMinorUnits, MinorAmount } from '@billfold/server';
import type {
  CreditNoteCreate,
  CreditNoteUpdate,
  DocumentLineWrite,
  EstimateCreate,
  EstimateUpdate,
  InvoiceCreate,
  InvoiceUpdate,
  PurchaseOrderCreate,
  PurchaseOrderUpdate,
} from '@billfold/server';
import { createError, err, ok } from '@billfold/server/connector';
import type { Result } from '@billfold/server/connector';
import type { Body } from '../writes';
import { idParts, NOT_OURS } from './common';
import type { Issue } from './common';
import type { DocumentTax, LineTax } from './document-tax';
import type { RateTax } from './inclusive';

// An invoice and a bill have the same fields, and so do a credit note and a vendor credit.
export type DocumentWrite =
  InvoiceCreate | CreditNoteCreate | EstimateCreate | PurchaseOrderCreate;
export type DocumentChange =
  InvoiceUpdate | CreditNoteUpdate | EstimateUpdate | PurchaseOrderUpdate;

export interface Built {
  readonly body: Body;
  readonly issues: readonly Issue[];
}

/** What a sale and a purchase write differently: the contact, and the detail of a line. */
export interface Deal {
  readonly role: 'customer' | 'vendor';
  readonly contactRef: string;
  /** The detail of a line with its price and tax, or why the line cannot be written. */
  readonly detail: (line: DocumentLineWrite, priced: Body) => Body | string;
}

const ITEM_ONLY = 'A line of this document names an item and no account.';
const NEITHER = 'A line names an item or an account.';
const NOT_THE_PRICE =
  'The amount of a line is its quantity times its unit price, both with tax.';

const numberOf = (name: string, value: string | undefined): Body =>
  value === undefined ? {} : { [name]: Number(value) };
const textOf = (name: string, value: string | undefined): Body =>
  value === undefined ? {} : { [name]: value };

function itemDetail(
  type: string,
  line: DocumentLineWrite,
  { itemId, priced }: { readonly itemId: string; readonly priced: Body },
) {
  return {
    DetailType: type,
    [type]: {
      ItemRef: { value: itemId },
      ...numberOf('Qty', line.quantity),
      ...priced,
    },
  };
}

export const SALE: Deal = {
  role: 'customer',
  contactRef: 'CustomerRef',
  detail: (line, priced) =>
    line.itemId === undefined || line.accountId !== undefined
      ? ITEM_ONLY
      : itemDetail('SalesItemLineDetail', line, {
          itemId: line.itemId,
          priced,
        }),
};

const ACCOUNT_LINE = 'AccountBasedExpenseLineDetail';

function purchaseDetail(line: DocumentLineWrite, priced: Body): Body | string {
  const { itemId, accountId } = line;
  if (itemId !== undefined) {
    return itemDetail('ItemBasedExpenseLineDetail', line, { itemId, priced });
  }
  return accountId === undefined
    ? NEITHER
    : {
        DetailType: ACCOUNT_LINE,
        [ACCOUNT_LINE]: { AccountRef: { value: accountId }, ...priced },
      };
}

export const PURCHASE: Deal = {
  role: 'vendor',
  contactRef: 'VendorRef',
  detail: purchaseDetail,
};

/** Writes minor units as an amount. */
type Show = (minor: number) => number;

/** What a line is written with. */
interface Books {
  readonly deal: Pick<Deal, 'detail'>;
  readonly show: Show;
}

/** Minor units as QuickBooks writes an amount of the currency, or a refusal of the currency. */
function amountsIn(currency: DocumentWrite['currency']): Result<Show> {
  const smallest = fromMinorUnits(MinorAmount.parse(1), currency);
  if (!smallest.ok) {
    return smallest;
  }
  const units = Math.round(1 / Number(smallest.value));
  return ok(minor => minor / units);
}

/**
 * The unit price without tax. QuickBooks takes a line only when Amount is UnitPrice times Qty (fault
 * 6070; sandbox, 2026-12-26), so it is made from the amount without tax. Nothing when the unit
 * price that was given does not make the amount that was given.
 */
function netPrice(
  { unitPrice, quantity, amount }: DocumentLineWrite,
  net: number,
  show: Show,
): number | undefined {
  const price = Number(unitPrice);
  const count = Number(quantity ?? 1);
  if (count === 0) {
    return price;
  }
  // Half a minor unit is what rounding to the amount can change.
  return Math.abs(price * count - show(amount)) > show(0.5) + 1e-9
    ? undefined
    : Number((show(net) / count).toFixed(10));
}

/** What a line says about its unit price and its tax, or why it cannot be written. */
function pricedTo({ line, code, net }: LineTax, show: Show): Body | string {
  const TaxCode = code === undefined ? {} : { TaxCodeRef: { value: code } };
  if (net === undefined) {
    return { ...numberOf('UnitPrice', line.unitPrice), ...TaxCode };
  }
  const taxed = { ...TaxCode, TaxInclusiveAmt: show(line.amount) };
  if (line.unitPrice === undefined) {
    return taxed;
  }
  const UnitPrice = netPrice(line, net, show);
  return UnitPrice === undefined ? NOT_THE_PRICE : { UnitPrice, ...taxed };
}

/** One line, or why it cannot be written. */
function lineTo(tax: LineTax, { deal, show }: Books): Body | string {
  const { line } = tax;
  const priced = pricedTo(tax, show);
  const detail =
    typeof priced === 'string' ? priced : deal.detail(line, priced);
  return typeof detail === 'string'
    ? detail
    : {
        Amount: show(tax.net ?? line.amount),
        ...textOf('Description', line.description),
        ...detail,
      };
}

/**
 * The tax of each rate, which QuickBooks keeps as it is given. Without TotalTax it works the tax out
 * again, and the total can be some cents off (sandbox, 2026-12-26).
 */
const taxLines = (taxes: readonly RateTax[], show: Show): Body => ({
  TxnTaxDetail: {
    TotalTax: show(taxes.reduce((sum, { tax }) => sum + tax, 0)),
    TaxLine: taxes.map(({ rateId, tax, net }) => ({
      Amount: show(tax),
      DetailType: 'TaxLineDetail',
      TaxLineDetail: {
        TaxRateRef: { value: rateId },
        PercentBased: true,
        NetAmountTaxable: show(net),
      },
    })),
  },
});

export function contactTo(contactId: string, deal: Deal): Built {
  const parts = idParts(contactId, [deal.role]);
  return parts === undefined
    ? { body: {}, issues: [{ path: 'contactId', message: NOT_OURS }] }
    : { body: { [deal.contactRef]: { value: parts.id } }, issues: [] };
}

/** The fields of the document itself. Only invoices and bills have a due date, and estimates an expiry date. */
export function headOf(input: DocumentChange): Body {
  return {
    ...textOf('DocNumber', input.number),
    ...textOf('TxnDate', input.issueDate),
    ...textOf('DueDate', 'dueDate' in input ? input.dueDate : undefined),
    ...textOf(
      'ExpirationDate',
      'expiryDate' in input ? input.expiryDate : undefined,
    ),
    ...numberOf('ExchangeRate', input.exchangeRate),
    ...textOf('PrivateNote', input.memo),
  };
}

/** The lines, and why any of them cannot be written. */
function linesTo(
  taxed: readonly LineTax[],
  books: Books,
): { readonly lines: readonly Body[]; readonly issues: readonly Issue[] } {
  const lines: Body[] = [];
  const issues: Issue[] = [];
  for (const [index, one] of taxed.entries()) {
    const made = lineTo(one, books);
    if (typeof made === 'string') {
      issues.push({ path: `lines.${String(index)}`, message: made });
    } else {
      lines.push(made);
    }
  }
  return { lines, issues };
}

/** A transaction with these lines and this head, or every reason it cannot be written. */
export function linedBody(
  currency: DocumentWrite['currency'],
  deal: Pick<Deal, 'detail'>,
  { tax, head }: { readonly tax: DocumentTax; readonly head: Built },
): Result<Body> {
  const show = amountsIn(currency);
  if (!show.ok) {
    return show;
  }
  const made = linesTo(tax.lines, { deal, show: show.value });
  const issues = [...head.issues, ...made.issues];
  if (issues.length > 0) {
    return err(createError('validation_failed', { issues }));
  }
  return ok({
    CurrencyRef: { value: currency },
    ...head.body,
    ...tax.body,
    ...(tax.taxes === undefined ? {} : taxLines(tax.taxes, show.value)),
    Line: made.lines,
  });
}

/** The record to create, or every reason it cannot be written. */
export function documentBody(
  input: DocumentWrite,
  deal: Deal,
  tax: DocumentTax,
): Result<Body> {
  const { body, issues } = contactTo(input.contactId, deal);
  const head = { body: { ...body, ...headOf(input) }, issues };
  return linedBody(input.currency, deal, { tax, head });
}
