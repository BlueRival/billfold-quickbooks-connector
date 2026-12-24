import {
  BillPaymentCreate,
  CurrencyCode,
  PaymentCreate,
  RemoteId,
} from '@billfold/server';
import type { HttpClient, HttpRequest } from '@billfold/server/connector';
import { describe, expect, it } from 'vitest';
import { adapterOf } from '../../../connectors/quickbooks/src/v3-75';
import { callContext, mockHttp, reply, SETTINGS } from './mock';

const BASE = 'https://sandbox-quickbooks.api.intuit.com/v3/company/4620816365';
const { payment: payments = {}, bill_payment: billPayments = {} } =
  adapterOf(SETTINGS).objects;

const bodies = (sent: readonly HttpRequest[]) =>
  sent.map(({ body }) => body?.kind === 'json' && body.value);
const calls = (sent: readonly HttpRequest[]) =>
  sent.map(({ method, url, operation }) => `${method} ${url} ${operation}`);

const META = {
  CreateTime: '2026-12-19T10:25:02-08:00',
  LastUpdatedTime: '2026-12-19T10:25:02-08:00',
};
// Saved records as the sandbox returned them on 2026-12-19, with invented names and amounts.
const SAVED_PAYMENT = {
  Id: '140',
  SyncToken: '0',
  TxnDate: '2026-12-11',
  CurrencyRef: { value: 'USD' },
  CustomerRef: { value: '58' },
  DepositToAccountRef: { value: '35' },
  PaymentRefNum: 'R-1',
  PrivateNote: 'Thanks',
  TotalAmt: 50,
  UnappliedAmt: 10,
  Line: [{ Amount: 40, LinkedTxn: [{ TxnId: '130', TxnType: 'Invoice' }] }],
  MetaData: META,
};
const SAVED_BILL_PAYMENT = {
  Id: '141',
  SyncToken: '0',
  TxnDate: '2026-12-11',
  CurrencyRef: { value: 'USD' },
  VendorRef: { value: '41' },
  DocNumber: 'CHK-9',
  PayType: 'Check',
  CheckPayment: { BankAccountRef: { value: '35' } },
  TotalAmt: 20,
  Line: [{ Amount: 20, LinkedTxn: [{ TxnId: '25', TxnType: 'Bill' }] }],
  MetaData: META,
};
const balance = (entity: string, amount: number) =>
  reply({ [entity]: { Id: '1', SyncToken: '0', Balance: amount } });
const account = (type: string) =>
  reply({
    Account: {
      Id: '35',
      SyncToken: '0',
      Name: 'Paying',
      AccountType: type,
      Active: true,
      MetaData: META,
    },
  });

const PAYMENT = PaymentCreate.parse({
  contactId: 'customer:58',
  date: '2026-12-11',
  currency: 'USD',
  exchangeRate: '1',
  amount: 5000,
  accountId: '35',
  reference: 'R-1',
  memo: 'Thanks',
  allocations: [{ documentType: 'invoice', documentId: '130', amount: 4000 }],
});
const BILL_PAYMENT = BillPaymentCreate.parse({
  contactId: 'vendor:41',
  date: '2026-12-11',
  currency: 'USD',
  amount: 2000,
  accountId: '35',
  reference: 'CHK-9',
  allocations: [{ documentType: 'bill', documentId: '25', amount: 2000 }],
});

const createPayment = async (http: HttpClient, input: PaymentCreate) => {
  if (payments.create === undefined) {
    throw new Error('The adapter has no create of a payment.');
  }
  return await payments.create(callContext(http), input);
};
const createBillPayment = async (
  http: HttpClient,
  input: BillPaymentCreate,
) => {
  if (billPayments.create === undefined) {
    throw new Error('The adapter has no create of a bill payment.');
  }
  return await billPayments.create(callContext(http), input);
};

describe('creates of QuickBooks payments', () => {
  it('reads the balance of each document, then creates the payment', async () => {
    const { http, sent } = mockHttp([
      balance('Invoice', 45),
      reply({ Payment: SAVED_PAYMENT }),
    ]);
    const result = await createPayment(http, PAYMENT);
    expect(calls(sent)).toEqual([
      `GET ${BASE}/invoice/130 payment.create`,
      `POST ${BASE}/payment payment.create`,
    ]);
    expect(bodies(sent)[1]).toEqual({
      CustomerRef: { value: '58' },
      TotalAmt: 50,
      TxnDate: '2026-12-11',
      CurrencyRef: { value: 'USD' },
      ExchangeRate: 1,
      DepositToAccountRef: { value: '35' },
      PaymentRefNum: 'R-1',
      PrivateNote: 'Thanks',
      Line: [{ Amount: 40, LinkedTxn: [{ TxnId: '130', TxnType: 'Invoice' }] }],
    });
    expect(result.ok && result.value).toMatchObject({
      id: '140',
      contactId: 'customer:58',
      amount: 5000,
      unallocated: 1000,
      allocations: [
        { documentType: 'invoice', documentId: '130', amount: 4000 },
      ],
    });
  });

  it('sends only what a payment has, and reads nothing first', async () => {
    const { http, sent } = mockHttp([reply({ Payment: SAVED_PAYMENT })]);
    const {
      exchangeRate: _r,
      accountId: _a,
      reference: _f,
      memo: _m,
      ...bare
    } = PAYMENT;
    await createPayment(http, { ...bare, allocations: [] });
    expect(bodies(sent)).toEqual([
      {
        CustomerRef: { value: '58' },
        TotalAmt: 50,
        TxnDate: '2026-12-11',
        CurrencyRef: { value: 'USD' },
        Line: [],
      },
    ]);
  });

  // Sandbox, 2026-12-19: a line for more than the balance is cut to the balance with no error.
  it('refuses an allocation over the balance of its document, and creates nothing', async () => {
    const { http, sent } = mockHttp([balance('Invoice', 39.99)]);
    const result = await createPayment(http, PAYMENT);
    expect(sent).toHaveLength(1);
    expect(result.ok || result.error).toMatchObject({
      code: 'rejected',
      reason: 'over_allocated',
      issues: [{ path: 'allocations.0.amount' }],
    });
  });

  // not_found is for the record a call addresses by id; a missing record the input names is
  // refused at the field that names it.
  it('refuses a document that is not there at its allocation, and creates nothing', async () => {
    const { http, sent } = mockHttp([
      reply({ Fault: { Error: [{ code: '610' }] } }, 400),
    ]);
    const result = await createPayment(http, PAYMENT);
    expect(sent).toHaveLength(1);
    expect(result.ok || result.error).toMatchObject({
      code: 'rejected',
      reason: 'other',
      issues: [
        {
          path: 'allocations.0.documentId',
          message: 'No invoice has this id.',
        },
      ],
    });
  });

  it('refuses a bill that is not there at its allocation, and creates nothing', async () => {
    const { http, sent } = mockHttp([
      account('Bank'),
      reply({ Fault: { Error: [{ code: '610' }] } }, 400),
    ]);
    const result = await createBillPayment(http, BILL_PAYMENT);
    expect(sent).toHaveLength(2);
    expect(result.ok || result.error.issues).toEqual([
      { path: 'allocations.0.documentId', message: 'No bill has this id.' },
    ]);
  });

  it('passes on another failure to read a document, and creates nothing', async () => {
    const { http, sent } = mockHttp([reply({}, 503)]);
    const result = await createPayment(http, PAYMENT);
    expect(sent).toHaveLength(1);
    expect(result.ok || result.error.code).toBe('unavailable');
  });

  it.each(['vendor:41', '58'])(
    'refuses the contact %s, and sends nothing',
    async contactId => {
      const { http, sent } = mockHttp([]);
      const result = await createPayment(http, {
        ...PAYMENT,
        contactId: RemoteId.parse(contactId),
      });
      expect(sent).toEqual([]);
      expect(result.ok || result.error.issues?.map(({ path }) => path)).toEqual(
        ['contactId'],
      );
    },
  );

  // Sandbox, 2026-12-19: a deposit account that is not a bank or current asset is fault 6430,
  // with no element. A fault that names an element is refused at that field's unified path.
  it.each([
    ['6430', '', {}],
    ['2050', 'PrivateNote', { issues: [{ path: 'memo' }] }],
  ])('refuses fault %s', async (code, element, more) => {
    const { http } = mockHttp([
      balance('Invoice', 45),
      reply({ Fault: { Error: [{ code, element }] } }, 400),
    ]);
    const result = await createPayment(http, PAYMENT);
    expect(result.ok || result.error).toMatchObject({
      code: 'rejected',
      ...more,
    });
  });

  it('counts what earlier allocations used of the same document', async () => {
    const { http, sent } = mockHttp([balance('Invoice', 45)]);
    const result = await createPayment(
      http,
      PaymentCreate.parse({
        ...PAYMENT,
        allocations: [
          { documentType: 'invoice', documentId: '130', amount: 4000 },
          { documentType: 'invoice', documentId: '130', amount: 1000 },
        ],
      }),
    );
    expect(sent).toHaveLength(1);
    expect(result.ok || result.error.issues?.map(({ path }) => path)).toEqual([
      'allocations.1.amount',
    ]);
  });

  it('refuses a balance it cannot read as money', async () => {
    const { http, sent } = mockHttp([balance('Invoice', 45.001)]);
    const result = await createPayment(http, PAYMENT);
    expect(sent).toHaveLength(1);
    expect(result.ok || result.error.code).toBe('response_invalid');
  });

  it.each([
    ['a currency it cannot show', { currency: CurrencyCode.parse('ZZZ') }],
    [
      'an allocation that is not whole minor units',
      {
        allocations: [
          {
            documentType: 'invoice' as const,
            documentId: RemoteId.parse('130'),
            amount: 0.5,
          },
        ],
      },
    ],
  ])('refuses %s, and sends nothing', async (_, change) => {
    const { http, sent } = mockHttp([]);
    const result = await createPayment(http, { ...PAYMENT, ...change });
    expect(sent).toEqual([]);
    expect(result.ok || result.error.code).toBe('validation_failed');
  });

  it('refuses an allocation to a kind of document it cannot write, and sends nothing', async () => {
    const { http, sent } = mockHttp([]);
    const result = await createPayment(
      http,
      PaymentCreate.parse({
        ...PAYMENT,
        allocations: [
          { documentType: 'credit_note', documentId: '9', amount: 100 },
        ],
      }),
    );
    expect(sent).toEqual([]);
    expect(result.ok || result.error.issues?.map(({ path }) => path)).toEqual([
      'allocations.0.documentType',
    ]);
  });
});

describe('creates of QuickBooks bill payments', () => {
  it.each([
    [
      'Bank',
      { PayType: 'Check', CheckPayment: { BankAccountRef: { value: '35' } } },
    ],
    [
      'Credit Card',
      {
        PayType: 'CreditCard',
        CreditCardPayment: { CCAccountRef: { value: '35' } },
      },
    ],
  ])('pays from a %s account', async (type, pay) => {
    const { http, sent } = mockHttp([
      account(type),
      balance('Bill', 20),
      reply({ BillPayment: SAVED_BILL_PAYMENT }),
    ]);
    const result = await createBillPayment(http, BILL_PAYMENT);
    expect(calls(sent)).toEqual([
      `GET ${BASE}/account/35 billpayment.create`,
      `GET ${BASE}/bill/25 billpayment.create`,
      `POST ${BASE}/billpayment billpayment.create`,
    ]);
    expect(bodies(sent)[2]).toEqual({
      VendorRef: { value: '41' },
      TotalAmt: 20,
      TxnDate: '2026-12-11',
      CurrencyRef: { value: 'USD' },
      DocNumber: 'CHK-9',
      ...pay,
      Line: [{ Amount: 20, LinkedTxn: [{ TxnId: '25', TxnType: 'Bill' }] }],
    });
    expect(result.ok && result.value).toMatchObject({
      id: '141',
      accountId: '35',
      unallocated: 0,
    });
  });

  // Sandbox, 2026-12-19: a bill payment with no lines is fault 2020.
  it('refuses a bill payment with no allocations, and sends nothing', async () => {
    const { http, sent } = mockHttp([]);
    const result = await createBillPayment(http, {
      ...BILL_PAYMENT,
      allocations: [],
    });
    expect(sent).toEqual([]);
    expect(result.ok || result.error.issues?.map(({ path }) => path)).toEqual([
      'allocations',
    ]);
  });

  it('refuses a bill payment with no account, and sends nothing', async () => {
    const { http, sent } = mockHttp([]);
    const { accountId: _a, ...bare } = BILL_PAYMENT;
    const result = await createBillPayment(http, bare);
    expect(sent).toEqual([]);
    expect(result.ok || result.error.issues?.map(({ path }) => path)).toEqual([
      'accountId',
    ]);
  });

  it('passes on the failure to read the account, and creates nothing', async () => {
    const { http, sent } = mockHttp([
      reply({ Fault: { Error: [{ code: '610' }] } }, 400),
    ]);
    const result = await createBillPayment(http, BILL_PAYMENT);
    expect(sent).toHaveLength(1);
    expect(result.ok || result.error.code).toBe('not_found');
  });
});

describe('deletes of QuickBooks payments', () => {
  it.each([
    ['payment', 'Payment', SAVED_PAYMENT, payments],
    ['billpayment', 'BillPayment', SAVED_BILL_PAYMENT, billPayments],
  ])(
    'deletes a %s with its SyncToken',
    async (entity, name, saved, handler) => {
      const { http, sent } = mockHttp([
        reply({ [name]: { ...saved, SyncToken: '3' } }),
        reply({ [name]: { Id: saved.Id, status: 'Deleted' } }),
      ]);
      const result = await handler.delete?.(
        callContext(http),
        RemoteId.parse(saved.Id),
        {},
      );
      expect(result).toEqual({ ok: true, value: undefined });
      expect(sent[1]).toMatchObject({
        method: 'POST',
        url: `${BASE}/${entity}`,
        query: { operation: 'delete' },
        body: { kind: 'json', value: { Id: saved.Id, SyncToken: '3' } },
      });
    },
  );
});
