// The two kinds of refund: a Purchase that pays a customer back, and a Deposit of money that a
// vendor pays back.
// Written from https://developer.intuit.com/app/developer/qbo/docs/workflows/manage-linked-transactions.
// A RefundReceipt is a sale that is paid back at once, with lines of its own. It pays back no credit
// that is in the books, so it is not one of these.

import type {
  Refund as UnifiedRefund,
  VendorRefund as UnifiedVendorRefund,
} from '@billfold/server';
import type { HandlerOf } from '@billfold/server/connector';
import type { Settings } from '../options';
import { deletedOf } from './deleted';
import { repaidByBillPayment, repaidByPayment } from './map/payment';
import {
  fromDeposit,
  fromPurchase,
  refundFrom,
  vendorRefundFrom,
} from './map/refund';
import {
  billPaymentTie,
  depositBody,
  paymentTie,
  purchaseBody,
} from './map/refund-body';
import { CUSTOMER_SIDE, VENDOR_SIDE } from './owed';
import { listRefunds, oneOf } from './refund-reads';
import { refundWrites } from './refund-writes';
import type { RefundWriter } from './refund-writes';
import {
  BillPaymentQueryResponse,
  PaymentQueryResponse,
} from './vendor/payment';
import {
  DepositQueryResponse,
  DepositResponse,
  PurchaseQueryResponse,
  PurchaseResponse,
} from './vendor/refund';

const REFUND: RefundWriter<UnifiedRefund> = {
  kind: {
    name: 'Purchase',
    path: 'purchase',
    side: CUSTOMER_SIDE,
    list: PurchaseQueryResponse.transform(({ QueryResponse }) =>
      QueryResponse.Purchase.map(fromPurchase),
    ),
    one: PurchaseResponse.transform(({ Purchase }) => fromPurchase(Purchase)),
    ties: {
      entity: 'Payment',
      contactRef: 'CustomerRef',
      schema: PaymentQueryResponse.transform(
        ({ QueryResponse }) => QueryResponse.Payment,
      ),
      repaid: repaidByPayment,
    },
    map: refundFrom,
  },
  role: 'customer',
  accountTypes: ['Bank', 'Credit Card'],
  money: purchaseBody,
  tiePath: 'payment',
  tie: paymentTie,
  txnType: 'Expense',
};

// The bill payment of 0 that ties a deposit needs a bank account, so the deposit goes into one.
const VENDOR_REFUND: RefundWriter<UnifiedVendorRefund> = {
  kind: {
    name: 'Deposit',
    path: 'deposit',
    side: VENDOR_SIDE,
    list: DepositQueryResponse.transform(({ QueryResponse }) =>
      QueryResponse.Deposit.map(fromDeposit),
    ),
    one: DepositResponse.transform(({ Deposit }) => fromDeposit(Deposit)),
    ties: {
      entity: 'BillPayment',
      contactRef: 'VendorRef',
      schema: BillPaymentQueryResponse.transform(
        ({ QueryResponse }) => QueryResponse.BillPayment,
      ),
      repaid: repaidByBillPayment,
    },
    map: vendorRefundFrom,
  },
  role: 'vendor',
  accountTypes: ['Bank'],
  money: depositBody,
  tiePath: 'billpayment',
  tie: billPaymentTie,
  txnType: 'Deposit',
};

const handlerOf = <R extends UnifiedRefund | UnifiedVendorRefund>(
  settings: Settings,
  writer: RefundWriter<R>,
) => {
  const { kind } = writer;
  return {
    list: listRefunds(settings, kind),
    get: async (ctx: Parameters<typeof oneOf>[0], id: string) =>
      await oneOf(ctx, [settings, kind], { id, operation: `${kind.path}.get` }),
    // It names every purchase or deposit that was deleted: one that is gone does not say what it was.
    listDeleted: deletedOf(settings, kind.name),
    ...refundWrites([settings, writer]),
  };
};

export const refundsOf = (settings: Settings): HandlerOf<'refund'> =>
  handlerOf(settings, REFUND);

export const vendorRefundsOf = (
  settings: Settings,
): HandlerOf<'vendor_refund'> => handlerOf(settings, VENDOR_REFUND);
