import { RemoteId } from '@billfold/server';
import type {
  HttpClient,
  HttpResponse,
  JsonValue,
} from '@billfold/server/connector';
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

/** The payments of one page read with the replies given, or the error code. */
async function paymentsFromAll(replies: readonly HttpResponse[]) {
  if (payments.list === undefined) {
    throw new Error('The adapter has no list of payments.');
  }
  const { http } = mockHttp(replies);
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
    ['a line for a check', { ...PAYMENT, Line: [linked(100, 'Check', '9')] }],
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

  it('refuses a line for a check', async () => {
    const items = await billPaymentsFrom({
      ...BILL_PAYMENT,
      Line: [linked(40, 'Check', '9')],
    });
    expect(items).toBe('response_invalid');
  });
});

// A journal line for a contact on a receivable or payable account, as the sandbox returned it.
const side = (
  posting: 'Debit' | 'Credit',
  amount: number,
  [type, id]: readonly ['Customer' | 'Vendor', string],
  account = '84',
) => ({
  Id: '0',
  Amount: amount,
  DetailType: 'JournalEntryLineDetail',
  JournalEntryLineDetail: {
    PostingType: posting,
    AccountRef: { value: account },
    Entity: { Type: type, EntityRef: { value: id } },
  },
});
// Every entry also has a line on another account that names no contact, as entries do.
const BALANCE = {
  Id: '1',
  Amount: 50,
  DetailType: 'JournalEntryLineDetail',
  JournalEntryLineDetail: { PostingType: 'Credit', AccountRef: { value: '1' } },
};
const journal = (id: string, ...lines: readonly JsonValue[]) => ({
  Id: id,
  SyncToken: '0',
  TxnDate: '2026-11-13',
  CurrencyRef: { value: 'USD' },
  Line: [...lines, BALANCE],
  MetaData: META,
});
const account = (id: string, type: string) => ({
  Id: id,
  SyncToken: '0',
  Name: type,
  Active: true,
  AccountType: type,
  MetaData: META,
});
const CUSTOMER = ['Customer', '58'] as const;
const VENDOR = ['Vendor', '41'] as const;
const { Amount: _amount, ...NO_AMOUNT } = side('Debit', 50, CUSTOMER);
const RECEIVABLE = account('84', 'Accounts Receivable');
const PAYABLE = account('84', 'Accounts Payable');

// In the sandbox, 2026-12-20: a payment of 30 for a journal entry that charged the customer 50
// and one that credited the customer 20 left nothing unapplied. Both lines had a positive Amount.
describe('payments used for journal entries in QuickBooks v3-75', () => {
  const ON_JOURNALS = {
    ...PAYMENT,
    TotalAmt: 30,
    Line: [linked(50, 'JournalEntry', '70'), linked(20, 'JournalEntry', '71')],
  };
  const JOURNALS = found(
    'JournalEntry',
    journal('70', side('Debit', 50, CUSTOMER)),
    journal('71', side('Credit', 20, CUSTOMER)),
  );

  it('signs each journal entry by the way it moved what the customer owes', async () => {
    if (payments.list === undefined) {
      throw new Error('The adapter has no list of payments.');
    }
    const { http, sent } = mockHttp([
      reply(found('Payment', ON_JOURNALS)),
      reply(JOURNALS),
      reply(found('Account', RECEIVABLE)),
    ]);
    const page = await payments.list(callContext(http), {});
    expect(page.ok && page.value.items).toMatchObject([
      {
        amount: 3000,
        allocations: [
          { documentType: 'journal_entry', documentId: '70', amount: 5000 },
          { documentType: 'journal_entry', documentId: '71', amount: -2000 },
        ],
        unallocated: 0,
      },
    ]);
    expect(sent.map(({ query }) => query?.['query'])).toEqual([
      'select * from Payment startposition 1 maxresults 1000',
      "select * from JournalEntry where Id in ('70', '71') maxresults 1000",
      "select * from Account where Id in ('84') maxresults 1000",
    ]);
  });

  it('signs a journal entry for a bill payment by what is owed to the vendor', async () => {
    if (billPayments.get === undefined) {
      throw new Error('The adapter has no read of a bill payment.');
    }
    const { http } = mockHttp([
      reply({
        BillPayment: {
          ...BILL_PAYMENT,
          TotalAmt: 30,
          Line: [linked(30, 'JournalEntry', '72')],
        },
      }),
      reply(found('JournalEntry', journal('72', side('Credit', 30, VENDOR)))),
      reply(found('Account', PAYABLE)),
    ]);
    const result = await billPayments.get(
      callContext(http),
      RemoteId.parse('170'),
    );
    expect(result.ok && result.value).toMatchObject({
      allocations: [
        { documentType: 'journal_entry', documentId: '72', amount: 3000 },
      ],
      unallocated: 0,
    });
  });

  it.each([
    [
      'on another account',
      found(
        'JournalEntry',
        journal('70', side('Debit', 50, CUSTOMER, '9')),
        journal('71', side('Credit', 20, CUSTOMER)),
      ),
    ],
    [
      'for another contact',
      found(
        'JournalEntry',
        journal('70', side('Debit', 50, ['Customer', '59'])),
        journal('71', side('Credit', 20, CUSTOMER)),
      ),
    ],
    ['that is not found', found('JournalEntry', journal('71'))],
    [
      'that does not change what the customer owes',
      found(
        'JournalEntry',
        journal(
          '70',
          side('Debit', 50, CUSTOMER),
          side('Credit', 50, CUSTOMER),
        ),
        journal('71', side('Credit', 20, CUSTOMER)),
      ),
    ],
    [
      'with a line without an amount',
      found(
        'JournalEntry',
        journal('70', NO_AMOUNT),
        journal('71', side('Credit', 20, CUSTOMER)),
      ),
    ],
  ])('refuses a payment for a journal entry %s', async (_what, journals) => {
    const items = await paymentsFromAll([
      reply(found('Payment', ON_JOURNALS)),
      reply(journals),
      reply(found('Account', RECEIVABLE)),
    ]);
    expect(items).toBe('response_invalid');
  });

  it.each([
    ['the journal entries', [reply('', 503)]],
    ['their accounts', [reply(JOURNALS), reply('', 503)]],
  ])('passes on a failure to read %s', async (_what, replies) => {
    const items = await paymentsFromAll([
      reply(found('Payment', ON_JOURNALS)),
      ...replies,
    ]);
    expect(items).toBe('unavailable');
  });

  it('never puts an id with a quote in a query', async () => {
    const { http, sent } = mockHttp([
      reply(
        found('Payment', {
          ...ON_JOURNALS,
          Line: [linked(30, 'JournalEntry', "70' or Id > '0")],
        }),
      ),
    ]);
    if (payments.list === undefined) {
      throw new Error('The adapter has no list of payments.');
    }
    const page = await payments.list(callContext(http), {});
    expect(page.ok || page.error.code).toBe('response_invalid');
    expect(sent).toHaveLength(1);
  });

  it.each([
    [
      'not found',
      [reply({ Fault: { Error: [{ code: '610' }] } }, 400)],
      'not_found',
    ],
    [
      'unreadable',
      [reply({ Payment: { ...PAYMENT, Line: [linked(9, 'Check', '9')] } })],
      'response_invalid',
    ],
    [
      'for journal entries that cannot be read',
      [reply({ Payment: ON_JOURNALS }), reply('', 503)],
      'unavailable',
    ],
  ])('refuses to read a payment %s', async (_what, replies, code) => {
    const { http } = mockHttp(replies);
    const result = await getPayment(http, '160');
    expect(result.ok || result.error.code).toBe(code);
  });

  it('asks for at most 100 journal entries at once', async () => {
    const ids = Array.from({ length: 101 }, (_, index) => String(index + 1));
    const many = {
      ...ON_JOURNALS,
      TotalAmt: 101,
      Line: ids.map(id => linked(1, 'JournalEntry', id)),
    };
    const { http, sent } = mockHttp([
      reply(found('Payment', many)),
      reply(
        found(
          'JournalEntry',
          ...ids
            .slice(0, 100)
            .map(id => journal(id, side('Debit', 1, CUSTOMER))),
        ),
      ),
      reply(found('JournalEntry', journal('101', side('Debit', 1, CUSTOMER)))),
      reply(found('Account', RECEIVABLE)),
    ]);
    if (payments.list === undefined) {
      throw new Error('The adapter has no list of payments.');
    }
    const page = await payments.list(callContext(http), {});
    expect(page.ok && page.value.items.length).toBe(1);
    expect(sent.map(({ query }) => query?.['query']?.length)).toHaveLength(4);
  });
});
