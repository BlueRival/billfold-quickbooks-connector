import { RemoteId } from 'billfold';
import type { HttpClient, JsonValue } from 'billfold/connector';
import { describe, expect, it } from 'vitest';
import { adapterOf } from '../../../connectors/quickbooks/src/v3-75';
import { callContext, mockHttp, reply, SETTINGS } from './mock';

const BASE = 'https://sandbox-quickbooks.api.intuit.com/v3/company/4620816365';
const { payment: payments = {}, bill_payment: billPayments = {} } =
  adapterOf(SETTINGS).objects;

const found = (
  entity: string,
  ...records: readonly JsonValue[]
): JsonValue => ({
  QueryResponse: {
    [entity]: records,
    startPosition: 1,
    maxResults: records.length,
  },
  time: 'x',
});

/** The payments of one page, or the error code. */
async function paymentsFrom(...records: readonly JsonValue[]) {
  if (payments.list === undefined) {
    throw new Error('The adapter has no list of payments.');
  }
  const { http } = mockHttp([reply(found('Payment', ...records))]);
  const page = await payments.list(callContext(http), {});
  return page.ok ? page.value.items : page.error.code;
}

/** The bill payments of one page, or the error code. */
async function billPaymentsFrom(...records: readonly JsonValue[]) {
  if (billPayments.list === undefined) {
    throw new Error('The adapter has no list of bill payments.');
  }
  const { http } = mockHttp([reply(found('BillPayment', ...records))]);
  const page = await billPayments.list(callContext(http), {});
  return page.ok ? page.value.items : page.error.code;
}

const getPayment = async (http: HttpClient, id: string) => {
  if (payments.get === undefined) {
    throw new Error('The adapter has no read of a payment.');
  }
  return await payments.get(callContext(http), RemoteId.parse(id));
};

const getBillPayment = async (http: HttpClient, id: string) => {
  if (billPayments.get === undefined) {
    throw new Error('The adapter has no read of a bill payment.');
  }
  return await billPayments.get(callContext(http), RemoteId.parse(id));
};

const META = {
  CreateTime: '2026-11-13T10:25:02-08:00',
  LastUpdatedTime: '2026-11-14T09:00:00-08:00',
};
const RECORD = {
  createdAt: '2026-11-13T18:25:02.000Z',
  updatedAt: '2026-11-14T17:00:00.000Z',
};
const linked = (amount: number, type: string, id: string) => ({
  Amount: amount,
  LinkedTxn: [{ TxnId: id, TxnType: type }],
  LineEx: { any: [] },
});

// The fields as the sandbox returned them on 2026-12-20, with invented names and amounts.
const PAYMENT = {
  Id: '160',
  SyncToken: '0',
  TxnDate: '2026-11-13',
  CurrencyRef: { value: 'USD', name: 'United States Dollar' },
  CustomerRef: { value: '58', name: 'Green Acres' },
  DepositToAccountRef: { value: '35' },
  PaymentRefNum: '4410',
  PrivateNote: 'Paid at the door',
  TotalAmt: 125,
  UnappliedAmt: 5,
  ProcessPayment: false,
  Line: [linked(100, 'Invoice', '130'), linked(20, 'Invoice', '131')],
  domain: 'QBO',
  sparse: false,
  MetaData: META,
};
const UNIFIED_PAYMENT = {
  id: '160',
  version: '0',
  ...RECORD,
  status: 'posted',
  contactId: 'customer:58',
  date: '2026-11-13',
  currency: 'USD',
  amount: 12500,
  accountId: '35',
  reference: '4410',
  memo: 'Paid at the door',
  allocations: [
    { documentType: 'invoice', documentId: '130', amount: 10000 },
    { documentType: 'invoice', documentId: '131', amount: 2000 },
  ],
  unallocated: 500,
};

describe('the payments of QuickBooks v3-75', () => {
  it('lists payments, with what each paid and what is left', async () => {
    if (payments.list === undefined) {
      throw new Error('The adapter has no list of payments.');
    }
    const { http, sent } = mockHttp([reply(found('Payment', PAYMENT))]);
    const page = await payments.list(callContext(http), {
      includeArchived: true,
    });
    expect(page.ok && page.value.items).toEqual([UNIFIED_PAYMENT]);
    expect(sent.map(({ query }) => query?.['query'])).toEqual([
      'select * from Payment startposition 1 maxresults 1000',
    ]);
  });

  it('reads a payment by its id', async () => {
    const { http, sent } = mockHttp([reply({ Payment: PAYMENT, time: 'x' })]);
    const result = await getPayment(http, '160');
    expect(sent.map(({ url }) => url)).toEqual([`${BASE}/payment/160`]);
    expect(result.ok && result.value).toEqual(UNIFIED_PAYMENT);
  });

  // In the sandbox, 2026-12-20: a payment of 0 that used a credit memo of 100 for an invoice of 100.
  it('reads a credit memo used by a payment as an allocation to the credit note', async () => {
    const items = await paymentsFrom({
      ...PAYMENT,
      TotalAmt: 0,
      UnappliedAmt: 0,
      Line: [linked(100, 'Invoice', '130'), linked(100, 'CreditMemo', '150')],
    });
    expect(items).toMatchObject([
      {
        amount: 0,
        unallocated: 0,
        allocations: [
          { documentType: 'invoice', documentId: '130', amount: 10000 },
          { documentType: 'credit_note', documentId: '150', amount: 10000 },
        ],
      },
    ]);
  });

  // A void in the sandbox, 2026-12-20, set the amounts to 0, emptied the lines and put
  // "Voided - " before the note.
  it('reads a voided payment as void, with its own note', async () => {
    const items = await paymentsFrom({
      ...PAYMENT,
      TotalAmt: 0,
      UnappliedAmt: 0,
      Line: [],
      PrivateNote: 'Voided - Paid at the door',
    });
    expect(items).toMatchObject([
      { status: 'void', amount: 0, allocations: [], memo: 'Paid at the door' },
    ]);
  });

  it('leaves out what a payment without them does not have', async () => {
    const {
      DepositToAccountRef: _account,
      PaymentRefNum: _reference,
      PrivateNote: _note,
      ...bare
    } = PAYMENT;
    const items = await paymentsFrom(bare);
    expect(items).toEqual([
      {
        id: '160',
        version: '0',
        ...RECORD,
        status: 'posted',
        contactId: 'customer:58',
        date: '2026-11-13',
        currency: 'USD',
        amount: 12500,
        allocations: UNIFIED_PAYMENT.allocations,
        unallocated: 500,
      },
    ]);
  });

  it.each<readonly [string, JsonValue]>([
    [
      'a line for a journal entry',
      { ...PAYMENT, Line: [linked(100, 'JournalEntry', '9')] },
    ],
    ['a line for no record', { ...PAYMENT, Line: [{ Amount: 100 }] }],
    ['an amount finer than the currency', { ...PAYMENT, TotalAmt: 125.001 }],
  ])('refuses %s', async (_, record) => {
    expect(await paymentsFrom(record)).toBe('response_invalid');
  });
});

const BILL_PAYMENT = {
  Id: '170',
  SyncToken: '1',
  DocNumber: '1012',
  TxnDate: '2026-11-20',
  CurrencyRef: { value: 'USD', name: 'United States Dollar' },
  VendorRef: { value: '41', name: 'Hilltop Supply' },
  PayType: 'Check',
  CheckPayment: { BankAccountRef: { value: '35' }, PrintStatus: 'NotSet' },
  TotalAmt: 40,
  Line: [linked(50, 'Bill', '25'), linked(20, 'VendorCredit', '31')],
  domain: 'QBO',
  sparse: false,
  MetaData: META,
};
const UNIFIED_BILL_PAYMENT = {
  id: '170',
  version: '1',
  ...RECORD,
  status: 'posted',
  contactId: 'vendor:41',
  date: '2026-11-20',
  currency: 'USD',
  amount: 4000,
  accountId: '35',
  reference: '1012',
  allocations: [
    { documentType: 'bill', documentId: '25', amount: 5000 },
    { documentType: 'vendor_credit', documentId: '31', amount: 2000 },
  ],
  unallocated: 1000,
};

describe('the bill payments of QuickBooks v3-75', () => {
  // In the sandbox, 2026-12-20: a bill payment of 30 for a bill of 50 and a vendor credit of 20
  // left both at 0, so a credit counts against what the bills take.
  it('lists bill payments, with what is left after bills less credits', async () => {
    const { http, sent } = mockHttp([
      reply(found('BillPayment', BILL_PAYMENT)),
    ]);
    if (billPayments.list === undefined) {
      throw new Error('The adapter has no list of bill payments.');
    }
    const page = await billPayments.list(callContext(http), {});
    expect(page.ok && page.value.items).toEqual([UNIFIED_BILL_PAYMENT]);
    expect(sent.map(({ query }) => query?.['query'])).toEqual([
      'select * from BillPayment startposition 1 maxresults 1000',
    ]);
  });

  it('reads a bill payment by its id', async () => {
    const { http, sent } = mockHttp([
      reply({ BillPayment: BILL_PAYMENT, time: 'x' }),
    ]);
    const result = await getBillPayment(http, '170');
    expect(sent.map(({ url }) => url)).toEqual([`${BASE}/billpayment/170`]);
    expect(result.ok && result.value).toEqual(UNIFIED_BILL_PAYMENT);
  });

  it('reads the credit card account of a payment by card', async () => {
    const { CheckPayment: _check, ...rest } = BILL_PAYMENT;
    const items = await billPaymentsFrom({
      ...rest,
      PayType: 'CreditCard',
      CreditCardPayment: { CCAccountRef: { value: '42' } },
    });
    expect(items).toMatchObject([{ accountId: '42' }]);
  });

  // A void in the sandbox, 2026-12-20, set the amount to 0, emptied the lines and wrote "Voided"
  // as the note of a bill payment that had none.
  it('reads a voided bill payment as void, without a memo', async () => {
    const items = await billPaymentsFrom({
      ...BILL_PAYMENT,
      TotalAmt: 0,
      Line: [],
      PrivateNote: 'Voided',
    });
    expect(items).toEqual([
      {
        ...UNIFIED_BILL_PAYMENT,
        status: 'void',
        amount: 0,
        allocations: [],
        unallocated: 0,
      },
    ]);
  });

  it('refuses a line for a journal entry', async () => {
    const items = await billPaymentsFrom({
      ...BILL_PAYMENT,
      Line: [linked(40, 'JournalEntry', '9')],
    });
    expect(items).toBe('response_invalid');
  });
});
