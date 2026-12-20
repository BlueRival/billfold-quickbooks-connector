// A new unified invoice, credit note, bill or vendor credit to its QuickBooks record.
// Written from:
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/invoice
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/creditmemo
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/bill
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/vendorcredit
// A sales line names its item (SalesItemLineDetail), and the item names the account. A purchase
// line names an item (ItemBasedExpenseLineDetail) or an account (AccountBasedExpenseLineDetail);
// an account line has no quantity or unit price. Tax, discounts and tracking are not written: the
// capabilities list them as not writable, so core refuses them before this runs.

import { fromMinorUnits } from 'billfold';
import type {
  CreditNoteCreate,
  DocumentLineWrite,
  InvoiceCreate,
} from 'billfold';
import { createError, err, ok } from 'billfold/connector';
import type { Result } from 'billfold/connector';
import type { Body } from '../writes';
import { idParts, NOT_OURS } from './common';
import type { Issue } from './common';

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
  /** The detail of a line, or why the line cannot be written. */
  readonly detail: (line: DocumentLineWrite) => Body | string;
}

const ITEM_ONLY = 'A line of this document names an item and no account.';
const BOTH = 'A line names an item or an account, not both.';
const NEITHER = 'A line names an item or an account.';
const NO_COUNT = 'A line that names an account has no quantity or unit price.';

const numberOf = (name: string, value: string | undefined): Body =>
  value === undefined ? {} : { [name]: Number(value) };
const textOf = (name: string, value: string | undefined): Body =>
  value === undefined ? {} : { [name]: value };

function itemDetail(type: string, line: DocumentLineWrite, itemId: string) {
  return {
    DetailType: type,
    [type]: {
      ItemRef: { value: itemId },
      ...numberOf('Qty', line.quantity),
      ...numberOf('UnitPrice', line.unitPrice),
    },
  };
}

export const SALE: Deal = {
  role: 'customer',
  contactRef: 'CustomerRef',
  detail: line =>
    line.itemId === undefined || line.accountId !== undefined
      ? ITEM_ONLY
      : itemDetail('SalesItemLineDetail', line, line.itemId),
};

const ACCOUNT_LINE = 'AccountBasedExpenseLineDetail';

function purchaseDetail(line: DocumentLineWrite): Body | string {
  const { itemId, accountId } = line;
  if (itemId !== undefined) {
    return accountId === undefined
      ? itemDetail('ItemBasedExpenseLineDetail', line, itemId)
      : BOTH;
  }
  if (accountId === undefined) {
    return NEITHER;
  }
  return line.quantity === undefined && line.unitPrice === undefined
    ? {
        DetailType: ACCOUNT_LINE,
        [ACCOUNT_LINE]: { AccountRef: { value: accountId } },
      }
    : NO_COUNT;
}

export const PURCHASE: Deal = {
  role: 'vendor',
  contactRef: 'VendorRef',
  detail: purchaseDetail,
};

function lineTo(
  line: DocumentLineWrite,
  path: string,
  { amount, deal }: { readonly amount: string; readonly deal: Deal },
): Built {
  const detail = deal.detail(line);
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
function linesTo(input: DocumentWrite, deal: Deal): Result<readonly Built[]> {
  const built: Built[] = [];
  for (const [index, line] of input.lines.entries()) {
    const amount = fromMinorUnits(line.amount, input.currency);
    if (!amount.ok) {
      return amount;
    }
    const path = `lines.${String(index)}`;
    built.push(lineTo(line, path, { amount: amount.value, deal }));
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
export function documentBody(input: DocumentWrite, deal: Deal): Result<Body> {
  const lines = linesTo(input, deal);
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
    Line: lines.value.map(line => line.body),
  });
}
