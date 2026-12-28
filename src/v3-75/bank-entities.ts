// The four entities that hold bank transactions, with how each is read.
// Written from:
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/purchase
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/deposit
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/salesreceipt
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/refundreceipt

import type { z } from 'zod';
import type { Settings } from '../options';
import { depositFrom, purchaseFrom, receiptFrom } from './map/bank';
import type { BankEntity, Found } from './map/bank';
import type { Mapped } from './map/common';
import {
  DepositQueryResponse,
  DepositResponse,
  PurchaseQueryResponse,
  PurchaseResponse,
  RefundReceiptQueryResponse,
  RefundReceiptResponse,
  SalesReceiptQueryResponse,
  SalesReceiptResponse,
} from './vendor/bank';
import type { Changeable } from './writes';

// A refusal names the field it is about by its QuickBooks name.
const FIELDS: ReadonlyMap<string, string> = new Map([
  ['AccountRef', 'accountId'],
  ['DepositToAccountRef', 'accountId'],
  ['EntityRef', 'contactId'],
  ['Entity', 'contactId'],
  ['TxnDate', 'date'],
  ['CurrencyRef', 'currency'],
  ['ExchangeRate', 'exchangeRate'],
  ['DocNumber', 'reference'],
  ['CheckNum', 'reference'],
  ['PaymentRefNum', 'reference'],
  ['PrivateNote', 'memo'],
]);

const salesReceiptFrom = receiptFrom('salesreceipt');
const refundReceiptFrom = receiptFrom('refundreceipt');

/** How one entity is read. */
interface Reads {
  /** Its name in the query language and the change feed. */
  readonly name: string;
  readonly list: z.ZodType<readonly Mapped<Found>[]>;
  readonly saved: z.ZodType<Mapped<Found>>;
  /** Reads the SyncToken from an answer. */
  readonly version: z.ZodType<string>;
}

export const READS: Readonly<Record<BankEntity, Reads>> = {
  purchase: {
    name: 'Purchase',
    list: PurchaseQueryResponse.transform(({ QueryResponse }) =>
      QueryResponse.Purchase.map(purchaseFrom),
    ),
    saved: PurchaseResponse.transform(({ Purchase }) => purchaseFrom(Purchase)),
    version: PurchaseResponse.transform(({ Purchase }) => Purchase.SyncToken),
  },
  deposit: {
    name: 'Deposit',
    list: DepositQueryResponse.transform(({ QueryResponse }) =>
      QueryResponse.Deposit.map(depositFrom),
    ),
    saved: DepositResponse.transform(({ Deposit }) => depositFrom(Deposit)),
    version: DepositResponse.transform(({ Deposit }) => Deposit.SyncToken),
  },
  salesreceipt: {
    name: 'SalesReceipt',
    list: SalesReceiptQueryResponse.transform(({ QueryResponse }) =>
      QueryResponse.SalesReceipt.map(salesReceiptFrom),
    ),
    saved: SalesReceiptResponse.transform(({ SalesReceipt }) =>
      salesReceiptFrom(SalesReceipt),
    ),
    version: SalesReceiptResponse.transform(
      ({ SalesReceipt }) => SalesReceipt.SyncToken,
    ),
  },
  refundreceipt: {
    name: 'RefundReceipt',
    list: RefundReceiptQueryResponse.transform(({ QueryResponse }) =>
      QueryResponse.RefundReceipt.map(refundReceiptFrom),
    ),
    saved: RefundReceiptResponse.transform(({ RefundReceipt }) =>
      refundReceiptFrom(RefundReceipt),
    ),
    version: RefundReceiptResponse.transform(
      ({ RefundReceipt }) => RefundReceipt.SyncToken,
    ),
  },
};

export const targetOf = (
  settings: Settings,
  entity: BankEntity,
): Changeable<Found> => {
  const { saved, version } = READS[entity];
  return { settings, entity, fields: FIELDS, saved, version };
};
