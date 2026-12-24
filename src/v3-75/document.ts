// Reads, creates and deletes invoices, credit notes, bills and vendor credits.
// Written from:
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/invoice
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/creditmemo
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/bill
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/vendorcredit

import type {
  CallContext,
  HandlerOf,
  Result,
} from '@billfold/server/connector';
import type { Settings } from '../options';
import {
  billFrom,
  creditNoteFrom,
  invoiceFrom,
  vendorCreditFrom,
} from './map/document';
import { documentBody, PURCHASE, SALE } from './map/document-body';
import type { Deal, DocumentWrite } from './map/document-body';
import { deletedOf } from './deleted';
import { listOf, readOne } from './reads';
import { checkReferences } from './references';
import { createOne, deleteOne } from './writes';
import type { Writable } from './writes';
import {
  BillQueryResponse,
  BillResponse,
  CreditMemoQueryResponse,
  CreditMemoResponse,
  InvoiceQueryResponse,
  InvoiceResponse,
  VendorCreditQueryResponse,
  VendorCreditResponse,
} from './vendor/document';

// A refusal names the field it is about by its QuickBooks name.
const fieldsOf = (contactRef: string): ReadonlyMap<string, string> =>
  new Map([
    [contactRef, 'contactId'],
    ['DocNumber', 'number'],
    ['TxnDate', 'issueDate'],
    ['DueDate', 'dueDate'],
    ['CurrencyRef', 'currency'],
    ['ExchangeRate', 'exchangeRate'],
    ['PrivateNote', 'memo'],
  ]);
const SALE_FIELDS = fieldsOf(SALE.contactRef);
const PURCHASE_FIELDS = fieldsOf(PURCHASE.contactRef);

const INVOICE = InvoiceResponse.transform(({ Invoice }) =>
  invoiceFrom(Invoice),
);
const CREDIT_MEMO = CreditMemoResponse.transform(({ CreditMemo }) =>
  creditNoteFrom(CreditMemo),
);
const BILL = BillResponse.transform(({ Bill }) => billFrom(Bill));
const VENDOR_CREDIT = VendorCreditResponse.transform(({ VendorCredit }) =>
  vendorCreditFrom(VendorCredit),
);

/** Creates a document of one entity, or refuses it before anything is sent. */
function creatorOf<R>(target: Writable<R>, deal: Deal) {
  return async (ctx: CallContext, input: DocumentWrite): Promise<Result<R>> => {
    const body = documentBody(input, deal);
    if (!body.ok) {
      return body;
    }
    const named = await checkReferences(ctx, [target.settings, deal], input);
    return named.ok ? await createOne(ctx, target, body.value) : named;
  };
}

export function invoicesOf(settings: Settings): HandlerOf<'invoice'> {
  const target = {
    settings,
    entity: 'invoice',
    saved: INVOICE,
    fields: SALE_FIELDS,
    version: InvoiceResponse.transform(({ Invoice }) => Invoice.SyncToken),
  };
  return {
    list: listOf(settings, [
      {
        name: 'Invoice',
        active: false,
        schema: InvoiceQueryResponse.transform(({ QueryResponse }) =>
          QueryResponse.Invoice.map(invoiceFrom),
        ),
      },
    ]),
    listDeleted: deletedOf(settings, 'Invoice'),
    get: async (ctx, id) =>
      await readOne(ctx, {
        settings,
        path: `invoice/${encodeURIComponent(id)}`,
        operation: 'invoice.get',
        schema: INVOICE,
      }),
    create: creatorOf(target, SALE),
    delete: async (ctx, id) => await deleteOne(ctx, target, id),
  };
}

export function creditNotesOf(settings: Settings): HandlerOf<'credit_note'> {
  const target = {
    settings,
    entity: 'creditmemo',
    saved: CREDIT_MEMO,
    fields: SALE_FIELDS,
    version: CreditMemoResponse.transform(
      ({ CreditMemo }) => CreditMemo.SyncToken,
    ),
  };
  return {
    list: listOf(settings, [
      {
        name: 'CreditMemo',
        active: false,
        schema: CreditMemoQueryResponse.transform(({ QueryResponse }) =>
          QueryResponse.CreditMemo.map(creditNoteFrom),
        ),
      },
    ]),
    listDeleted: deletedOf(settings, 'CreditMemo'),
    get: async (ctx, id) =>
      await readOne(ctx, {
        settings,
        path: `creditmemo/${encodeURIComponent(id)}`,
        operation: 'creditmemo.get',
        schema: CREDIT_MEMO,
      }),
    create: creatorOf(target, SALE),
    delete: async (ctx, id) => await deleteOne(ctx, target, id),
  };
}

export function billsOf(settings: Settings): HandlerOf<'bill'> {
  const target = {
    settings,
    entity: 'bill',
    saved: BILL,
    fields: PURCHASE_FIELDS,
    version: BillResponse.transform(({ Bill }) => Bill.SyncToken),
  };
  return {
    list: listOf(settings, [
      {
        name: 'Bill',
        active: false,
        schema: BillQueryResponse.transform(({ QueryResponse }) =>
          QueryResponse.Bill.map(billFrom),
        ),
      },
    ]),
    listDeleted: deletedOf(settings, 'Bill'),
    get: async (ctx, id) =>
      await readOne(ctx, {
        settings,
        path: `bill/${encodeURIComponent(id)}`,
        operation: 'bill.get',
        schema: BILL,
      }),
    create: creatorOf(target, PURCHASE),
    delete: async (ctx, id) => await deleteOne(ctx, target, id),
  };
}

export function vendorCreditsOf(
  settings: Settings,
): HandlerOf<'vendor_credit'> {
  const target = {
    settings,
    entity: 'vendorcredit',
    saved: VENDOR_CREDIT,
    fields: PURCHASE_FIELDS,
    version: VendorCreditResponse.transform(
      ({ VendorCredit }) => VendorCredit.SyncToken,
    ),
  };
  return {
    list: listOf(settings, [
      {
        name: 'VendorCredit',
        active: false,
        schema: VendorCreditQueryResponse.transform(({ QueryResponse }) =>
          QueryResponse.VendorCredit.map(vendorCreditFrom),
        ),
      },
    ]),
    listDeleted: deletedOf(settings, 'VendorCredit'),
    get: async (ctx, id) =>
      await readOne(ctx, {
        settings,
        path: `vendorcredit/${encodeURIComponent(id)}`,
        operation: 'vendorcredit.get',
        schema: VENDOR_CREDIT,
      }),
    create: creatorOf(target, PURCHASE),
    delete: async (ctx, id) => await deleteOne(ctx, target, id),
  };
}
