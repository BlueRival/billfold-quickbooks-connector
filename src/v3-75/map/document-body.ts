// A new unified invoice, credit note, bill or vendor credit to its QuickBooks record.
// Written from:
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/invoice
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/creditmemo
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/bill
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/vendorcredit
// A sales line names its item (SalesItemLineDetail), and the item names the account. A purchase
// line names an item (ItemBasedExpenseLineDetail) or an account (AccountBasedExpenseLineDetail).
// The capabilities say that an account line has no item, quantity or unit price, and that
// discounts and tracking are not written, so core refuses those before this runs. ./document-tax
// finds the tax codes.

import { fromMinorUnits } from '@billfold/server';
import type {
  CreditNoteCreate,
  DocumentLineWrite,
  InvoiceCreate,
} from '@billfold/server';
import { createError, err, ok } from '@billfold/server/connector';
import type { Result } from '@billfold/server/connector';
import type { Body } from '../writes';
import { idParts, NOT_OURS } from './common';
import type { Issue } from './common';
import type { DocumentTax } from './document-tax';

// An invoice and a bill have the same fields, and so do a credit note and a vendor credit.
export type DocumentWrite = InvoiceCreate | CreditNoteCreate;

interface Built {
  readonly body: Body;
  readonly issues: readonly Issue[];
}

/** What a sale and a purchase write differently: the contact, and the detail of a line. */
export interface Deal {
  readonly role: 'customer' | 'vendor';
  readonly contactRef: string;
  /** The detail of a line with its tax code, or why the line cannot be written. */
  readonly detail: (line: DocumentLineWrite, tax: Body) => Body | string;
}

const ITEM_ONLY = 'A line of this document names an item and no account.';
const NEITHER = 'A line names an item or an account.';

const numberOf = (name: string, value: string | undefined): Body =>
  value === undefined ? {} : { [name]: Number(value) };
const textOf = (name: string, value: string | undefined): Body =>
  value === undefined ? {} : { [name]: value };

function itemDetail(
  type: string,
  line: DocumentLineWrite,
  { itemId, tax }: { readonly itemId: string; readonly tax: Body },
) {
  return {
    DetailType: type,
    [type]: {
      ItemRef: { value: itemId },
      ...tax,
      ...numberOf('Qty', line.quantity),
      ...numberOf('UnitPrice', line.unitPrice),
    },
  };
}

export const SALE: Deal = {
  role: 'customer',
  contactRef: 'CustomerRef',
  detail: (line, tax) =>
    line.itemId === undefined || line.accountId !== undefined
      ? ITEM_ONLY
      : itemDetail('SalesItemLineDetail', line, { itemId: line.itemId, tax }),
};

const ACCOUNT_LINE = 'AccountBasedExpenseLineDetail';

function purchaseDetail(line: DocumentLineWrite, tax: Body): Body | string {
  const { itemId, accountId } = line;
  if (itemId !== undefined) {
    return itemDetail('ItemBasedExpenseLineDetail', line, { itemId, tax });
  }
  return accountId === undefined
    ? NEITHER
    : {
        DetailType: ACCOUNT_LINE,
        [ACCOUNT_LINE]: { AccountRef: { value: accountId }, ...tax },
      };
}

export const PURCHASE: Deal = {
  role: 'vendor',
  contactRef: 'VendorRef',
  detail: purchaseDetail,
};

function lineTo(
  line: DocumentLineWrite,
  path: string,
  {
    amount,
    deal,
    code,
  }: {
    readonly amount: string;
    readonly deal: Deal;
    readonly code: string | undefined;
  },
): Built {
  const tax = code === undefined ? {} : { TaxCodeRef: { value: code } };
  const detail = deal.detail(line, tax);
  return typeof detail === 'string'
    ? { body: {}, issues: [{ path, message: detail }] }
    : {
        body: {
          Amount: Number(amount),
          ...textOf('Description', line.description),
          ...detail,
        },
        issues: [],
      };
}

/** Each line, or the refusal of the first whose amount the currency cannot show. */
function linesTo(
  input: DocumentWrite,
  deal: Deal,
  { codes }: DocumentTax,
): Result<readonly Built[]> {
  const built: Built[] = [];
  for (const [index, line] of input.lines.entries()) {
    const amount = fromMinorUnits(line.amount, input.currency);
    if (!amount.ok) {
      return amount;
    }
    const path = `lines.${String(index)}`;
    built.push(
      lineTo(line, path, { amount: amount.value, deal, code: codes[index] }),
    );
  }
  return ok(built);
}

function contactTo(contactId: string, deal: Deal): Built {
  const parts = idParts(contactId, [deal.role]);
  return parts === undefined
    ? { body: {}, issues: [{ path: 'contactId', message: NOT_OURS }] }
    : { body: { [deal.contactRef]: { value: parts.id } }, issues: [] };
}

/** The fields of the document itself. Only invoices and bills have a due date. */
function headOf(input: DocumentWrite): Body {
  return {
    ...textOf('DocNumber', input.number),
    TxnDate: input.issueDate,
    ...textOf('DueDate', 'dueDate' in input ? input.dueDate : undefined),
    CurrencyRef: { value: input.currency },
    ...numberOf('ExchangeRate', input.exchangeRate),
    ...textOf('PrivateNote', input.memo),
  };
}

/** The record to create, or every reason it cannot be written. */
export function documentBody(
  input: DocumentWrite,
  deal: Deal,
  tax: DocumentTax,
): Result<Body> {
  const lines = linesTo(input, deal, tax);
  if (!lines.ok) {
    return lines;
  }
  const contact = contactTo(input.contactId, deal);
  const issues = [contact, ...lines.value].flatMap(one => one.issues);
  if (issues.length > 0) {
    return err(createError('validation_failed', { issues }));
  }
  return ok({
    ...contact.body,
    ...headOf(input),
    ...tax.body,
    Line: lines.value.map(line => line.body),
  });
}
