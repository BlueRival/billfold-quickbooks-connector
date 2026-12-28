// Reads, creates, changes and deletes invoices, credit notes, bills, vendor credits, estimates and
// purchase orders.
// Written from:
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/invoice
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/creditmemo
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/bill
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/vendorcredit
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/estimate
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/purchaseorder

import { createError, err, ok } from '@billfold/server/connector';
import type {
  CallContext,
  HandlerOf,
  Result,
} from '@billfold/server/connector';
import type { CreateOptions, UpdateOptions } from '@billfold/server';
import type { Settings } from '../options';
import {
  billFrom,
  creditNoteFrom,
  estimateFrom,
  invoiceFrom,
  purchaseOrderFrom,
  vendorCreditFrom,
} from './map/document';
import {
  contactTo,
  documentBody,
  headOf,
  PURCHASE,
  SALE,
} from './map/document-body';
import type { Deal, DocumentChange, DocumentWrite } from './map/document-body';
import { lostOf, withLines } from './map/document-change';
import type { Current } from './map/document-change';
import { documentTax } from './map/document-tax';
import type { TaxBooks } from './map/document-tax';
import { estimateStatusTo, orderStatusTo } from './map/status';
import { deletedOf } from './deleted';
import { getOf, listOf, readOne } from './reads';
import { checkReferences } from './references';
import { codesOf, ratesOf } from './tax';
import { changeOne, createOne, deleteOne } from './writes';
import type { Body, Changeable, Writable } from './writes';
import {
  BillQueryResponse,
  BillResponse,
  CreditMemoQueryResponse,
  CreditMemoResponse,
  EstimateQueryResponse,
  EstimateResponse,
  InvoiceQueryResponse,
  InvoiceResponse,
  PurchaseOrderQueryResponse,
  PurchaseOrderResponse,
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
    ['ExpirationDate', 'expiryDate'],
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
const ESTIMATE = EstimateResponse.transform(({ Estimate }) =>
  estimateFrom(Estimate),
);
const PURCHASE_ORDER = PurchaseOrderResponse.transform(({ PurchaseOrder }) =>
  purchaseOrderFrom(PurchaseOrder),
);

/** What the tax of a document is written with. QuickBooks works out a tax on top of the amounts. */
async function taxBooks(
  ctx: CallContext,
  settings: Settings,
  mode: DocumentWrite['taxMode'],
): Promise<Result<TaxBooks>> {
  const none = new Map<string, number>();
  if (mode === 'none') {
    return ok({ codes: [], rates: none });
  }
  const codes = await codesOf(ctx, settings, false);
  if (!codes.ok) {
    return codes;
  }
  const rates =
    mode === 'inclusive' ? await ratesOf(ctx, settings, codes.value) : ok(none);
  return rates.ok ? ok({ codes: codes.value, rates: rates.value }) : rates;
}

/** The record to create, or the document that new lines make. */
async function bodyOf(
  ctx: CallContext,
  [settings, deal]: readonly [Settings, Deal],
  input: DocumentWrite,
): Promise<Result<Body>> {
  const books = await taxBooks(ctx, settings, input.taxMode);
  if (!books.ok) {
    return books;
  }
  const tax = documentTax(input, deal.role, books.value);
  return tax.ok ? documentBody(input, deal, tax.value) : tax;
}

/** Creates a document of one entity, or refuses it before anything is sent. */
function creatorOf<R>(target: Writable<R>, deal: Deal) {
  return async (
    ctx: CallContext,
    input: DocumentWrite,
    options?: CreateOptions,
  ): Promise<Result<R>> => {
    const books = [target.settings, deal] as const;
    const body = await bodyOf(ctx, books, input);
    if (!body.ok) {
      return body;
    }
    const named = await checkReferences(ctx, books, input);
    return named.ok
      ? await createOne(ctx, target, { body: body.value, ...options })
      : named;
  };
}

/** The fields of a sparse update, or why the change cannot be written. */
async function changedBody(
  ctx: CallContext,
  books: readonly [Settings, Deal],
  [changes, current]: readonly [DocumentChange, Current],
): Promise<Result<Body>> {
  const issues = lostOf(changes, current);
  if (issues.length > 0) {
    return err(createError('rejected', { reason: 'other', issues }));
  }
  if (changes.lines === undefined) {
    const contact = contactTo(current.contactId, books[1]);
    return ok({ ...contact.body, ...headOf(changes) });
  }
  const input = withLines(changes, changes.lines, current);
  const body = await bodyOf(ctx, books, input);
  if (!body.ok) {
    return body;
  }
  const named = await checkReferences(ctx, books, input);
  return named.ok ? ok({ TxnTaxDetail: {}, ...body.value }) : named;
}

type Changer<R> = (
  ctx: CallContext,
  id: string,
  ...rest: readonly [changes: DocumentChange, options: UpdateOptions]
) => Promise<Result<R>>;

/** What a change says about the status of a document that has one of its own. */
type StatusTo = (changes: DocumentChange, current: Current) => Body;
const noStatus: StatusTo = () => ({});

/** Changes a document of one entity, or refuses it before the change is sent. */
const changerOf =
  <R extends Current>(
    target: Changeable<R>,
    deal: Deal,
    statusTo: StatusTo = noStatus,
  ): Changer<R> =>
  async (ctx, id, ...[changes, options]) => {
    const { settings, entity, saved } = target;
    const current = await readOne(ctx, {
      settings,
      path: `${entity}/${encodeURIComponent(id)}`,
      operation: `${entity}.update`,
      schema: saved,
    });
    if (!current.ok) {
      return current;
    }
    const pair = [changes, current.value] as const;
    const made = await changedBody(ctx, [settings, deal], pair);
    if (!made.ok) {
      return made;
    }
    const { expectedVersion = current.value.version } = options;
    const body = { ...made.value, ...statusTo(...pair) };
    return await changeOne(ctx, target, { id, expectedVersion, body });
  };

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
    get: getOf(target),
    create: creatorOf(target, SALE),
    update: changerOf(target, SALE),
    delete: async (ctx, id, options) =>
      await deleteOne(ctx, target, { id, ...options }),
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
    get: getOf(target),
    create: creatorOf(target, SALE),
    update: changerOf(target, SALE),
    delete: async (ctx, id, options) =>
      await deleteOne(ctx, target, { id, ...options }),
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
    get: getOf(target),
    create: creatorOf(target, PURCHASE),
    update: changerOf(target, PURCHASE),
    delete: async (ctx, id, options) =>
      await deleteOne(ctx, target, { id, ...options }),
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
    get: getOf(target),
    create: creatorOf(target, PURCHASE),
    update: changerOf(target, PURCHASE),
    delete: async (ctx, id, options) =>
      await deleteOne(ctx, target, { id, ...options }),
  };
}

export function estimatesOf(settings: Settings): HandlerOf<'estimate'> {
  const target = {
    settings,
    entity: 'estimate',
    saved: ESTIMATE,
    fields: SALE_FIELDS,
    version: EstimateResponse.transform(({ Estimate }) => Estimate.SyncToken),
  };
  return {
    list: listOf(settings, [
      {
        name: 'Estimate',
        active: false,
        schema: EstimateQueryResponse.transform(({ QueryResponse }) =>
          QueryResponse.Estimate.map(estimateFrom),
        ),
      },
    ]),
    listDeleted: deletedOf(settings, 'Estimate'),
    get: getOf(target),
    create: creatorOf(target, SALE),
    update: changerOf(target, SALE, estimateStatusTo),
    delete: async (ctx, id, options) =>
      await deleteOne(ctx, target, { id, ...options }),
  };
}

export function purchaseOrdersOf(
  settings: Settings,
): HandlerOf<'purchase_order'> {
  const target = {
    settings,
    entity: 'purchaseorder',
    saved: PURCHASE_ORDER,
    fields: PURCHASE_FIELDS,
    version: PurchaseOrderResponse.transform(
      ({ PurchaseOrder }) => PurchaseOrder.SyncToken,
    ),
  };
  return {
    list: listOf(settings, [
      {
        name: 'PurchaseOrder',
        active: false,
        schema: PurchaseOrderQueryResponse.transform(({ QueryResponse }) =>
          QueryResponse.PurchaseOrder.map(purchaseOrderFrom),
        ),
      },
    ]),
    listDeleted: deletedOf(settings, 'PurchaseOrder'),
    get: getOf(target),
    create: creatorOf(target, PURCHASE),
    update: changerOf(target, PURCHASE, orderStatusTo),
    delete: async (ctx, id, options) =>
      await deleteOne(ctx, target, { id, ...options }),
  };
}
