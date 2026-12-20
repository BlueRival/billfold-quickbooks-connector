// Reads invoices, credit notes, bills and vendor credits.
// Written from:
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/invoice
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/creditmemo
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/bill
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/vendorcredit

import type { HandlerOf } from 'billfold/connector';
import type { Settings } from '../options';
import {
  billFrom,
  creditNoteFrom,
  invoiceFrom,
  vendorCreditFrom,
} from './map/document';
import { deletedOf } from './deleted';
import { listOf, readOne } from './reads';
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

export function invoicesOf(settings: Settings): HandlerOf<'invoice'> {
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
        schema: InvoiceResponse.transform(({ Invoice }) =>
          invoiceFrom(Invoice),
        ),
      }),
  };
}

export function creditNotesOf(settings: Settings): HandlerOf<'credit_note'> {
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
        schema: CreditMemoResponse.transform(({ CreditMemo }) =>
          creditNoteFrom(CreditMemo),
        ),
      }),
  };
}

export function billsOf(settings: Settings): HandlerOf<'bill'> {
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
        schema: BillResponse.transform(({ Bill }) => billFrom(Bill)),
      }),
  };
}

export function vendorCreditsOf(
  settings: Settings,
): HandlerOf<'vendor_credit'> {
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
        schema: VendorCreditResponse.transform(({ VendorCredit }) =>
          vendorCreditFrom(VendorCredit),
        ),
      }),
  };
}
