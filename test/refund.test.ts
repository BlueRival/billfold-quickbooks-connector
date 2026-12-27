import { RefundCreate, RemoteId, VendorRefundCreate } from '@billfold/server';
import type { HttpResponse, JsonValue } from '@billfold/server/connector';
import { describe, expect, it } from 'vitest';
import { adapterOf } from '../src/v3-75';
import { splitOf } from '../src/v3-75/map/repaid';
import { callContext, mockHttp, reply, SETTINGS } from './mock';

const {
  payment: payments = {},
  refund: refunds = {},
  vendor_refund: vendorRefunds = {},
} = adapterOf(SETTINGS).objects;

// Shaped as the US sandbox answered on 2026-12-27, with invented ids and amounts.
type Fields = Readonly<Record<string, JsonValue>>;
const META = {
  CreateTime: '2026-12-19T10:25:02-08:00',
  LastUpdatedTime: '2026-12-19T10:25:02-08:00',
};
const TXN = {
  SyncToken: '1',
  TxnDate: '2026-12-11',
  CurrencyRef: { value: 'USD' },
  MetaData: META,
};
const onAccount = (id: string) => ({
  Id: '1',
  Amount: 10,
  DetailType: 'AccountBasedExpenseLineDetail',
  AccountBasedExpenseLineDetail: { AccountRef: { value: id } },
});
const purchase = (fields: Fields = {}): Fields => ({
  ...TXN,
  Id: '300',
  PaymentType: 'Cash',
  AccountRef: { value: '35' },
  EntityRef: { value: '58', type: 'Customer' },
  DocNumber: 'R-1',
  PrivateNote: 'Sent back',
  TotalAmt: 10,
  Line: [onAccount('84')],
  ...fields,
});
const deposit = (fields: Fields = {}): Fields => ({
  ...TXN,
  Id: '400',
  DepositToAccountRef: { value: '35' },
  TotalAmt: 10,
  Line: [
    {
      Id: '1',
      Amount: 10,
      DetailType: 'DepositLineDetail',
      DepositLineDetail: {
        AccountRef: { value: '33' },
        Entity: { value: '41', type: 'VENDOR' },
        CheckNum: 'R-2',
      },
    },
  ],
  ...fields,
});
const line = (Amount: number, TxnType: string, TxnId: string) => ({
  Amount,
  LinkedTxn: [{ TxnId, TxnType }],
});
const paid = (total: number, ...lines: readonly Fields[]): Fields => ({
  ...TXN,
  Id: '310',
  CustomerRef: { value: '58' },
  TotalAmt: total,
  Line: lines,
});
const billPaid = (...lines: readonly Fields[]): Fields => ({
  ...TXN,
  Id: '410',
  VendorRef: { value: '41' },
  TotalAmt: 0,
  Line: lines,
});
/** The payment of 0 that ties the refund to a credit memo. */
const TIE = paid(0, line(10, 'Expense', '300'), line(10, 'CreditMemo', '131'));
const BILL_TIE = billPaid(
  line(10, 'Deposit', '400'),
  line(10, 'VendorCredit', '25'),
);

const account = (Id: string, AccountType: string): Fields => ({
  Id,
  SyncToken: '0',
  Name: Id,
  AccountType,
  Active: true,
  CurrencyRef: { value: 'USD' },
  MetaData: META,
});
const query = (entity: string, ...records: readonly JsonValue[]) =>
  reply({ QueryResponse: { [entity]: records } });
const RECEIVABLE = query('Account', account('84', 'Accounts Receivable'));
const PAYABLE = query('Account', account('33', 'Accounts Payable'));
const BANK = reply({ Account: account('35', 'Bank') });
const faulty = (code: string) =>
  reply({ Fault: { Error: [{ code, Message: '', Detail: '' }] } }, 400);

const ID = RemoteId.parse('300');
const REFUND = {
  id: '300',
  version: '1',
  createdAt: '2026-12-19T18:25:02.000Z',
  updatedAt: '2026-12-19T18:25:02.000Z',
  status: 'posted',
  contactId: 'customer:58',
  date: '2026-12-11',
  currency: 'USD',
  amount: 1000,
  accountId: '35',
  reference: 'R-1',
  memo: 'Sent back',
  allocations: [
    { documentType: 'credit_note', documentId: '131', amount: 1000 },
  ],
  unallocated: 0,
};

/** What came of a call, as its value or the code of its refusal, and what was sent for it. */
const run = async <T>(
  call: (ctx: ReturnType<typeof callContext>) => Promise<T> | undefined,
  replies: readonly HttpResponse[],
) => {
  const { http, sent } = mockHttp(replies);
  const result = await call(callContext(http));
  return {
    result,
    sent,
    calls: sent.map(({ method, url, query: asked }) =>
      [method, url.split('/').slice(6).join('/'), asked?.['operation'] ?? '']
        .join(' ')
        .trim(),
    ),
    bodies: sent.flatMap(({ body }) =>
      body?.kind === 'json' ? [body.value] : [],
    ),
  };
};
const read = async (record: Fields, ...more: readonly HttpResponse[]) =>
  await run(
    async ctx => await refunds.get?.(ctx, ID),
    [reply({ Purchase: record }), ...more],
  );

const cameFrom = (value: string, type = 'VENDOR') => ({
  DepositLineDetail: {
    AccountRef: { value: '33' },
    Entity: { value, type },
  },
});

describe('a refund that QuickBooks has', () => {
  it('is the money, and names the credit that a payment ties it to', async () => {
    const { result, sent } = await read(
      purchase(),
      RECEIVABLE,
      query('Payment', TIE),
    );
    expect(result).toEqual({ ok: true, value: REFUND });
    expect(sent[2]?.query?.['query']).toBe(
      "select * from Payment where CustomerRef in ('58') startposition 1 maxresults 1000",
    );
  });

  it('names a payment that was left unused, and is unallocated when nothing ties it', async () => {
    const onPayment = paid(25, line(10, 'Expense', '300'));
    const tied = await read(
      purchase(),
      RECEIVABLE,
      query('Payment', onPayment),
    );
    const loose = await read(purchase(), RECEIVABLE, query('Payment'));
    expect([tied.result, loose.result]).toMatchObject([
      {
        value: {
          allocations: [
            { documentType: 'payment', documentId: '310', amount: 1000 },
          ],
          unallocated: 0,
        },
      },
      { value: { allocations: [], unallocated: 1000 } },
    ]);
  });

  it('is void when it was voided', async () => {
    const voided = purchase({ TotalAmt: 0, PrivateNote: 'Voided - Sent back' });
    const { result } = await read(voided, RECEIVABLE, query('Payment'));
    expect(result).toMatchObject({
      value: { status: 'void', amount: 0, memo: 'Sent back' },
    });
  });

  it.each<readonly [string, Fields]>([
    ['for a vendor', { EntityRef: { value: '41', type: 'Vendor' } }],
    ['with a line for an item', { Line: [onAccount('84'), { Id: '2' }] }],
    ['that gives money to a card', { Credit: true }],
    ['without lines', { Line: [] }],
  ])('is not a purchase %s', async (_what, fields) => {
    const { result, sent } = await read(purchase(fields));
    expect(result).toMatchObject({ error: { code: 'not_found' } });
    expect(sent).toHaveLength(1);
  });

  it('is not a purchase on another account, and a list leaves that out', async () => {
    const rent = purchase({ Id: '301', Line: [onAccount('7')] });
    const accounts = query(
      'Account',
      account('84', 'Accounts Receivable'),
      account('7', 'Expense'),
    );
    const one = await read(rent, accounts);
    const all = await run(
      async ctx => await refunds.list?.(ctx, { pageSize: 2 }),
      [query('Purchase', rent, purchase()), accounts, query('Payment', TIE)],
    );
    expect(one.result).toMatchObject({ error: { code: 'not_found' } });
    expect(all.result).toMatchObject({
      ok: true,
      value: { items: [REFUND] },
    });
    expect(all.result?.ok === true && all.result.value.nextCursor).toBeTypeOf(
      'string',
    );
  });

  it('is a deposit when a vendor pays back', async () => {
    const { result } = await run(
      async ctx => await vendorRefunds.get?.(ctx, RemoteId.parse('400')),
      [reply({ Deposit: deposit() }), PAYABLE, query('BillPayment', BILL_TIE)],
    );
    expect(result).toMatchObject({
      value: {
        contactId: 'vendor:41',
        reference: 'R-2',
        accountId: '35',
        allocations: [
          { documentType: 'vendor_credit', documentId: '25', amount: 1000 },
        ],
        unallocated: 0,
      },
    });
  });

  it('is not a deposit from two vendors or from a customer', async () => {
    const records = [
      deposit({ Line: [cameFrom('41'), cameFrom('42')] }),
      deposit({ Line: [cameFrom('58', 'CUSTOMER')] }),
      deposit({ Line: [cameFrom('41'), { Amount: 5 }] }),
    ];
    const { result } = await run(
      async ctx => await vendorRefunds.list?.(ctx, {}),
      [query('Deposit', ...records)],
    );
    expect(result).toEqual({ ok: true, value: { items: [] } });
  });

  it('passes on each failure of the reads it needs', async () => {
    const down = reply({}, 503);
    const first = await run(async ctx => await refunds.list?.(ctx, {}), [down]);
    const second = await read(purchase(), down);
    const third = await read(purchase(), RECEIVABLE, down);
    const fourth = await read(
      purchase({ TotalAmt: 10.001 }),
      RECEIVABLE,
      query('Payment'),
    );
    expect(
      [first, second, third, fourth].map(({ result }) => result),
    ).toMatchObject([
      { error: { code: 'unavailable' } },
      { error: { code: 'unavailable' } },
      { error: { code: 'unavailable' } },
      { error: { code: 'response_invalid' } },
    ]);
  });
});

describe('a payment that ties a refund', () => {
  it('is left out when it does nothing else, and has less unused when it is paid back', async () => {
    const list = await run(
      async ctx => await payments.list?.(ctx, {}),
      [
        query('Payment', TIE, {
          ...paid(25, line(10, 'Check', '300')),
          Id: '311',
        }),
      ],
    );
    const one = await run(
      async ctx => await payments.get?.(ctx, ID),
      [reply({ Payment: TIE })],
    );
    expect(list.result).toMatchObject({
      ok: true,
      value: {
        items: [
          { id: '311', amount: 2500, allocations: [], unallocated: 1500 },
        ],
      },
    });
    expect(one.result).toMatchObject({ error: { code: 'not_found' } });
  });

  it('pays refunds from its credits first, then from itself', () => {
    const credit = { documentType: 'credit_note', credit: true };
    const lines = [
      { ...credit, documentId: 'c1', amount: 30 },
      { documentType: 'invoice', documentId: 'i1', amount: 60, credit: false },
      { documentType: 'refund', documentId: 'r1', amount: 20, credit: false },
      { documentType: 'refund', documentId: 'r2', amount: 25, credit: false },
    ];
    const payment = { documentType: 'payment', documentId: 'p1', left: 75 };
    expect(splitOf(lines, payment)).toEqual({
      lines: [lines[1]],
      repaid: [
        {
          refundId: 'r1',
          documentType: 'credit_note',
          documentId: 'c1',
          amount: 20,
        },
        {
          refundId: 'r2',
          documentType: 'credit_note',
          documentId: 'c1',
          amount: 10,
        },
        {
          refundId: 'r2',
          documentType: 'payment',
          documentId: 'p1',
          amount: 15,
        },
      ],
    });
  });
});

const used = (documentType: string, documentId: string, contactId: string) => ({
  contactId,
  date: '2026-12-11',
  currency: 'USD',
  amount: 1000,
  accountId: '35',
  allocations: [{ documentType, documentId, amount: 1000 }],
});
const OF_CREDIT = RefundCreate.parse({
  ...used('credit_note', '131', 'customer:58'),
  exchangeRate: '1',
  reference: 'R-1',
  memo: 'Sent back',
});
const memo = (fields: Fields = {}) =>
  reply({
    CreditMemo: {
      CustomerRef: { value: '58' },
      CurrencyRef: { value: 'USD' },
      Balance: 30,
      ...fields,
    },
  });
const SAVED = reply({ Purchase: purchase() });
/** The reads of the refund as it is at the end. */
const AS_IT_IS = [SAVED, RECEIVABLE, query('Payment', TIE)];
const create = async (
  input: RefundCreate,
  replies: readonly HttpResponse[],
  key?: string,
) =>
  await run(
    async ctx =>
      await refunds.create?.(ctx, input, key === undefined ? {} : { key }),
    replies,
  );

describe('a new refund', () => {
  it('is an expense, and a payment of 0 that ties it to the credit note', async () => {
    const { result, calls, bodies } = await create(OF_CREDIT, [
      memo(),
      BANK,
      RECEIVABLE,
      SAVED,
      reply({ Payment: TIE }),
      ...AS_IT_IS,
    ]);
    expect(result).toEqual({ ok: true, value: REFUND });
    expect(calls).toEqual([
      'GET creditmemo/131',
      'GET account/35',
      'GET query',
      'POST purchase',
      'POST payment',
      'GET purchase/300',
      'GET query',
      'GET query',
    ]);
    const head = {
      TxnDate: '2026-12-11',
      CurrencyRef: { value: 'USD' },
      ExchangeRate: 1,
    };
    expect(bodies).toEqual([
      {
        ...head,
        PaymentType: 'Cash',
        AccountRef: { value: '35' },
        EntityRef: { value: '58', type: 'Customer' },
        DocNumber: 'R-1',
        PrivateNote: 'Sent back',
        Line: [
          {
            Amount: 10,
            DetailType: 'AccountBasedExpenseLineDetail',
            AccountBasedExpenseLineDetail: { AccountRef: { value: '84' } },
          },
        ],
      },
      {
        ...head,
        CustomerRef: { value: '58' },
        TotalAmt: 0,
        Line: [line(10, 'Expense', '300'), line(10, 'CreditMemo', '131')],
      },
    ]);
  });

  it('of an unused payment is a line on that payment, beside its others', async () => {
    const before = paid(125, line(100, 'Invoice', '130'));
    const { result, calls, bodies } = await create(
      RefundCreate.parse(used('payment', '310', 'customer:58')),
      [
        reply({ Payment: { ...before, UnappliedAmt: 25 } }),
        reply({ Account: account('35', 'Credit Card') }),
        RECEIVABLE,
        SAVED,
        reply({}),
        SAVED,
        RECEIVABLE,
        query(
          'Payment',
          paid(125, line(100, 'Invoice', '130'), line(10, 'Expense', '300')),
        ),
      ],
    );
    expect(result).toMatchObject({
      value: { allocations: [{ documentType: 'payment', documentId: '310' }] },
    });
    expect(calls[4]).toBe('POST payment');
    expect(bodies).toMatchObject([
      { PaymentType: 'CreditCard' },
      {
        Id: '310',
        SyncToken: '1',
        sparse: true,
        Line: [line(100, 'Invoice', '130'), line(10, 'Expense', '300')],
      },
    ]);
  });

  it('from a vendor is a deposit, and a bill payment of 0', async () => {
    const input = VendorRefundCreate.parse({
      ...used('vendor_credit', '25', 'vendor:41'),
      reference: 'R-2',
    });
    const { result, bodies } = await run(
      async ctx => await vendorRefunds.create?.(ctx, input, {}),
      [
        reply({
          VendorCredit: {
            VendorRef: { value: '41' },
            CurrencyRef: { value: 'USD' },
            APAccountRef: { value: '33' },
            Balance: 10,
          },
        }),
        BANK,
        reply({ Deposit: deposit() }),
        reply({ BillPayment: BILL_TIE }),
        reply({ Deposit: deposit() }),
        PAYABLE,
        query('BillPayment', BILL_TIE),
      ],
    );
    expect(result).toMatchObject({ ok: true, value: { unallocated: 0 } });
    expect(bodies).toMatchObject([
      {
        DepositToAccountRef: { value: '35' },
        Line: [
          {
            Amount: 10,
            DetailType: 'DepositLineDetail',
            DepositLineDetail: {
              AccountRef: { value: '33' },
              Entity: { value: '41', type: 'Vendor' },
              CheckNum: 'R-2',
            },
          },
        ],
      },
      {
        VendorRef: { value: '41' },
        PayType: 'Check',
        CheckPayment: { BankAccountRef: { value: '35' } },
        TotalAmt: 0,
        Line: [line(10, 'Deposit', '400'), line(10, 'VendorCredit', '25')],
      },
    ]);
  });

  it.each<readonly [string, readonly HttpResponse[], object]>([
    [
      'more than is left',
      [memo({ Balance: 9.99 }), BANK, RECEIVABLE],
      { reason: 'over_allocated', issues: [{ path: 'allocations.0.amount' }] },
    ],
    [
      'a credit of another contact, in another currency',
      [memo({ CustomerRef: { value: '9' }, CurrencyRef: { value: 'EUR' } })],
      {
        reason: 'other',
        issues: [{ path: 'contactId' }, { path: 'currency' }],
      },
    ],
    [
      'a credit that is not there',
      [faulty('610')],
      { reason: 'other', issues: [{ path: 'allocations.0.documentId' }] },
    ],
    [
      'an account that holds no money',
      [memo(), reply({ Account: account('35', 'Income') })],
      { reason: 'account_not_allowed', issues: [{ path: 'accountId' }] },
    ],
    [
      'an account that is not there',
      [memo(), faulty('610')],
      { reason: 'other', issues: [{ path: 'accountId' }] },
    ],
  ])('is refused for %s, before it is sent', async (_what, replies, error) => {
    const { result, bodies } = await create(OF_CREDIT, replies);
    expect(result).toMatchObject({ error: { code: 'rejected', ...error } });
    expect(bodies).toEqual([]);
  });

  it('is refused without an account, and for a contact of another kind', async () => {
    const { accountId: _account, ...rest } = OF_CREDIT;
    const vendor = RefundCreate.parse(used('credit_note', '131', 'vendor:41'));
    const first = await create(rest, [memo()]);
    const second = await create(vendor, []);
    expect([first.result, second.result]).toMatchObject([
      { error: { code: 'validation_failed', issues: [{ path: 'accountId' }] } },
      { error: { code: 'validation_failed', issues: [{ path: 'contactId' }] } },
    ]);
  });

  it('is deleted again when it cannot be tied', async () => {
    const { result, calls } = await create(OF_CREDIT, [
      memo(),
      BANK,
      RECEIVABLE,
      SAVED,
      faulty('610'),
      SAVED,
      reply({ Purchase: { status: 'Deleted', Id: '300' } }),
    ]);
    expect(result).toMatchObject({
      error: {
        code: 'rejected',
        issues: [{ path: 'allocations.0.documentId' }],
      },
    });
    expect(calls.slice(4)).toEqual([
      'POST payment',
      'GET purchase/300',
      'POST purchase delete',
    ]);
  });
});

describe('a refund that is sent again with its key', () => {
  const LOOSE = [SAVED, RECEIVABLE, query('Payment')];

  it('is the first one, though less is left now', async () => {
    const { result, calls } = await create(
      OF_CREDIT,
      [memo({ Balance: 0 }), BANK, RECEIVABLE, SAVED, ...AS_IT_IS],
      'key-1',
    );
    expect(result).toEqual({ ok: true, value: REFUND });
    expect(calls.filter(call => call.startsWith('POST'))).toEqual([
      'POST purchase',
    ]);
  });

  it('is refused when its key is new and too little is left', async () => {
    const { result } = await create(
      OF_CREDIT,
      [memo({ Balance: 0 }), BANK, RECEIVABLE, faulty('2020')],
      'key-1',
    );
    expect(result).toMatchObject({ error: { reason: 'over_allocated' } });
  });

  it('goes on where the first one stopped', async () => {
    const start = [memo(), BANK, RECEIVABLE, SAVED, ...LOOSE];
    const stopped = await create(
      OF_CREDIT,
      [...start, reply({}, 503)],
      'key-1',
    );
    const again = await create(
      OF_CREDIT,
      [...start, reply({ Payment: TIE }), ...AS_IT_IS],
      'key-1',
    );
    expect(stopped.result).toMatchObject({ error: { code: 'unavailable' } });
    expect(stopped.calls.at(-1)).toBe('POST payment');
    expect(again.result).toEqual({ ok: true, value: REFUND });
  });

  it('is undone when the credit was used by something else since', async () => {
    const { result, calls } = await create(
      OF_CREDIT,
      [
        memo({ Balance: 0 }),
        BANK,
        RECEIVABLE,
        SAVED,
        ...LOOSE,
        SAVED,
        reply({}),
      ],
      'key-1',
    );
    expect(result).toMatchObject({ error: { reason: 'over_allocated' } });
    expect(calls.at(-1)).toBe('POST purchase delete');
  });
});

const remove = async (...replies: readonly HttpResponse[]) =>
  await run(async ctx => await refunds.delete?.(ctx, ID, {}), replies);

describe('the delete of a refund', () => {
  it('deletes the payment that ties it first', async () => {
    const { result, calls } = await remove(
      ...AS_IT_IS,
      query('Payment', TIE, paid(25, line(5, 'Expense', '999'))),
      reply({ Payment: TIE }),
      reply({}),
      SAVED,
      reply({}),
    );
    expect(result).toEqual({ ok: true, value: undefined });
    expect(calls.filter(call => call.startsWith('POST'))).toEqual([
      'POST payment delete',
      'POST purchase delete',
    ]);
  });

  it('leaves alone a payment that does more than tie it', async () => {
    const { calls } = await remove(
      ...AS_IT_IS,
      query('Payment', paid(25, line(10, 'Expense', '300'))),
      SAVED,
      reply({}),
    );
    expect(calls.filter(call => call.startsWith('POST'))).toEqual([
      'POST purchase delete',
    ]);
  });

  it('never deletes a purchase that is no refund', async () => {
    const { result, bodies } = await remove(
      reply({ Purchase: purchase({ Line: [onAccount('7')] }) }),
      query('Account', account('7', 'Expense')),
    );
    expect(result).toMatchObject({ error: { code: 'not_found' } });
    expect(bodies).toEqual([]);
  });
});
