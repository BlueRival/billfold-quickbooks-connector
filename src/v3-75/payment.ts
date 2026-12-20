// Reads payments and bill payments.
// Written from:
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/payment
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/billpayment

import type { HandlerOf } from 'billfold/connector';
import type { Settings } from '../options';
import { billPaymentFrom, paymentFrom } from './map/payment';
import { listOf, readOne } from './reads';
import {
  BillPaymentQueryResponse,
  BillPaymentResponse,
  PaymentQueryResponse,
  PaymentResponse,
} from './vendor/payment';

export function paymentsOf(settings: Settings): HandlerOf<'payment'> {
  return {
    list: listOf(settings, [
      {
        name: 'Payment',
        active: false,
        schema: PaymentQueryResponse.transform(({ QueryResponse }) =>
          QueryResponse.Payment.map(paymentFrom),
        ),
      },
    ]),
    get: async (ctx, id) =>
      await readOne(ctx, {
        settings,
        path: `payment/${encodeURIComponent(id)}`,
        operation: 'payment.get',
        schema: PaymentResponse.transform(({ Payment }) =>
          paymentFrom(Payment),
        ),
      }),
  };
}

export function billPaymentsOf(settings: Settings): HandlerOf<'bill_payment'> {
  return {
    list: listOf(settings, [
      {
        name: 'BillPayment',
        active: false,
        schema: BillPaymentQueryResponse.transform(({ QueryResponse }) =>
          QueryResponse.BillPayment.map(billPaymentFrom),
        ),
      },
    ]),
    get: async (ctx, id) =>
      await readOne(ctx, {
        settings,
        path: `billpayment/${encodeURIComponent(id)}`,
        operation: 'billpayment.get',
        schema: BillPaymentResponse.transform(({ BillPayment }) =>
          billPaymentFrom(BillPayment),
        ),
      }),
  };
}
