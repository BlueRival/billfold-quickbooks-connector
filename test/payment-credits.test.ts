import { BillPaymentCreate, PaymentCreate } from '@billfold/server';
import type { HttpResponse, JsonValue } from '@billfold/server/connector';
import { describe, expect, it } from 'vitest';
import { adapterOf } from '../src/v3-75';
import { callContext, mockHttp, reply, SETTINGS } from './mock';

const { payment: payments = {}, bill_payment: billPayments = {} } =
  adapterOf(SETTINGS).objects;

// Shaped as the sandbox answered on 2026-12-26, with invented ids and amounts.
const TXN = {
  SyncToken: '0',
  TxnDate: '2026-12-11',
  CurrencyRef: { value: 'USD' },
  MetaData: {
    CreateTime: '2026-12-19T10:25:02-08:00',
    LastUpdatedTime: '2026-12-19T10:25:02-08:00',
  },
};
const lineOf = (Amount: number, TxnType: string, TxnId: string) => ({
  Amount,
  LinkedTxn: [{ TxnId, TxnType }],
});
type Line = Readonly<Record<string, JsonValue>>;
const paid = (total: number, ...lines: readonly Line[]) => ({
  ...TXN,
  Id: '140',
  CustomerRef: { value: '58' },
  TotalAmt: total,
  Line: lines,
});
const billPaid = (total: number, ...lines: readonly Line[]) => ({
  ...TXN,
  Id: '141',
  VendorRef: { value: '41' },
  TotalAmt: total,
  Line: lines,
});
const balance = (entity: string, amount: number) =>
  reply({ [entity]: { Id: '1', SyncToken: '0', Balance: amount } });
const query = (entity: string, ...records: readonly JsonValue[]) =>
  reply({ QueryResponse: { [entity]: records } });

/** An entry on the account of a contact, as a debit or a credit, and what used it. */
const entryLine = (
  posting: 'Debit' | 'Credit',
  amount: number,
  type: 'Customer' | 'Vendor' = 'Customer',
) => ({
  Id: '0',
  Amount: amount,
  DetailType: 'JournalEntryLineDetail',
  JournalEntryLineDetail: {
    PostingType: posting,
    AccountRef: { value: '84' },
    Entity: {
      Type: type,
      EntityRef: { value: type === 'Customer' ? '58' : '41' },
    },
  },
});
const entryOf = (lines: readonly JsonValue[], used: readonly string[] = []) =>
  reply({
    JournalEntry: {
      ...TXN,
      Id: '9',
      LinkedTxn: used.map(TxnType => ({ TxnId: '140', TxnType })),
      Line: lines,
    },
  });
const entry = (
  posting: 'Debit' | 'Credit',
  amount: number,
  used: readonly string[] = [],
  type: 'Customer' | 'Vendor' = 'Customer',
) => entryOf([entryLine(posting, amount, type)], used);
const heldBy = (type: string) =>
  query('Account', {
    Id: '84',
    SyncToken: '0',
    Name: 'Owed',
    AccountType: type,
    Active: true,
    MetaData: TXN.MetaData,
  });
const RECEIVABLE = heldBy('Accounts Receivable');

const allocate = (
  documentType: string,
  documentId: string,
  amount: number,
) => ({
  documentType,
  documentId,
  amount,
});

/** What came of a create, and the bodies that were sent. */
async function outcomeOf(
  answers: readonly HttpResponse[],
  create: (
    ctx: ReturnType<typeof callContext>,
  ) => ReturnType<
    NonNullable<typeof payments.create | typeof billPayments.create>
  >,
) {
  const { http, sent } = mockHttp(answers);
  const found = await create(callContext(http));
  return {
    ...(found.ok
      ? { code: 'ok', value: found.value, paths: [] }
      : {
          ...found.error,
          paths: (found.error.issues ?? []).map(({ path }) => path),
        }),
    sent: sent.flatMap(({ body }) =>
      body?.kind === 'json' ? [body.value] : [],
    ),
  };
}

const pay = async (
  amount: number,
  allocations: readonly object[],
  answers: readonly HttpResponse[],
  options = {},
) =>
  await outcomeOf(answers, async ctx => {
    if (payments.create === undefined) {
      throw new Error('The adapter has no create of a payment.');
    }
    const input = PaymentCreate.parse({
      contactId: 'customer:58',
      date: '2026-12-11',
      currency: 'USD',
      amount,
      allocations,
    });
    return await payments.create(ctx, input, options);
  });

const payBill = async (
  amount: number,
  allocations: readonly object[],
  answers: readonly HttpResponse[],
) =>
  await outcomeOf(answers, async ctx => {
    if (billPayments.create === undefined) {
      throw new Error('The adapter has no create of a bill payment.');
    }
    const input = BillPaymentCreate.parse({
      contactId: 'vendor:41',
      date: '2026-12-11',
      currency: 'USD',
      amount,
      accountId: '35',
      allocations,
    });
    return await billPayments.create(ctx, input);
  });
const BANK = reply({
  Account: {
    Id: '35',
    SyncToken: '0',
    Name: 'Paying',
    AccountType: 'Bank',
    Active: true,
    MetaData: TXN.MetaData,
  },
});

describe('payments that use a credit', () => {
  it('uses a credit note with money for an invoice', async () => {
    const lines = [lineOf(100, 'Invoice', '7'), lineOf(30, 'CreditMemo', '8')];
    const found = await pay(
      7000,
      [allocate('invoice', '7', 10_000), allocate('credit_note', '8', 3000)],
      [
        balance('Invoice', 100),
        balance('CreditMemo', 30),
        reply({ Payment: paid(70, ...lines) }),
      ],
    );
    expect(found.sent).toMatchObject([{ TotalAmt: 70, Line: lines }]);
    expect(found).toMatchObject({ code: 'ok', value: { unallocated: 0 } });
  });

  it('uses a vendor credit for a bill, without money', async () => {
    const lines = [lineOf(30, 'Bill', '7'), lineOf(30, 'VendorCredit', '8')];
    const found = await payBill(
      0,
      [allocate('bill', '7', 3000), allocate('vendor_credit', '8', 3000)],
      [
        BANK,
        balance('Bill', 30),
        balance('VendorCredit', 30),
        reply({ BillPayment: billPaid(0, ...lines) }),
      ],
    );
    expect(found.sent).toMatchObject([{ TotalAmt: 0, Line: lines }]);
    expect(found.code).toBe('ok');
  });

  // QuickBooks lowers the total of such a payment to the bills less the credits, with no error.
  it('refuses a bill payment with a credit and more money than the rest', async () => {
    const found = await payBill(
      1000,
      [allocate('bill', '7', 2000), allocate('vendor_credit', '8', 2000)],
      [],
    );
    expect(found).toMatchObject({ paths: ['amount'], sent: [] });
  });

  it('refuses more of a credit than is left', async () => {
    const found = await pay(
      5000,
      [allocate('invoice', '7', 10_000), allocate('credit_note', '8', 5000)],
      [balance('Invoice', 100), balance('CreditMemo', 30)],
    );
    expect(found).toMatchObject({
      reason: 'over_allocated',
      paths: ['allocations.1.amount'],
      sent: [],
    });
  });

  it('uses a journal entry that is owed to the customer as a credit', async () => {
    const lines = [
      lineOf(100, 'Invoice', '7'),
      lineOf(25, 'JournalEntry', '9'),
    ];
    const allocations = [
      allocate('invoice', '7', 10_000),
      allocate('journal_entry', '9', -2500),
    ];
    const found = await pay(7500, allocations, [
      balance('Invoice', 100),
      entry('Credit', 25),
      RECEIVABLE,
      reply({ Payment: paid(75, ...lines) }),
    ]);
    expect(found.sent).toMatchObject([{ Line: lines }]);
    expect(found).toMatchObject({ value: { allocations, unallocated: 0 } });
  });

  it('pays a journal entry that the vendor is owed', async () => {
    const line = lineOf(25, 'JournalEntry', '9');
    const allocations = [allocate('journal_entry', '9', 2500)];
    const found = await payBill(2500, allocations, [
      BANK,
      entry('Credit', 25, [], 'Vendor'),
      heldBy('Accounts Payable'),
      reply({ BillPayment: billPaid(25, line) }),
    ]);
    expect(found).toMatchObject({ code: 'ok', value: { allocations } });
  });
});

/** An earlier payment of a customer that used the entry. */
const usedOnce = (amount: number, customer = '58') =>
  query('Payment', {
    ...paid(amount, lineOf(amount, 'JournalEntry', '9')),
    CustomerRef: { value: customer },
  });

describe('what is left of a journal entry', () => {
  const ENTRY = allocate('journal_entry', '9', 1500);
  it.each([
    ['is more than earlier payments left', [usedOnce(10.1)], 'over_allocated'],
    ['ignores what another customer paid', [usedOnce(24, '59')], 'ok'],
  ])('%s', async (_name, payment, wanted) => {
    const found = await pay(
      1500,
      [ENTRY],
      [
        entry('Debit', 25, ['Payment']),
        RECEIVABLE,
        ...payment,
        reply({ Payment: paid(15, lineOf(15, 'JournalEntry', '9')) }),
      ],
    );
    expect('reason' in found ? found.reason : found.code).toBe(wanted);
  });

  it.each([
    ['goes the other way', [entry('Credit', 25), RECEIVABLE], 'amount'],
    [
      'has nothing on the account of the customer',
      [entry('Debit', 25), heldBy('Bank')],
      'documentId',
    ],
    [
      'has lines that cancel out',
      [
        entryOf([
          entryLine('Debit', 0.1),
          entryLine('Debit', 0.2),
          entryLine('Credit', 0.3),
        ]),
        RECEIVABLE,
      ],
      'documentId',
    ],
    [
      'was used by something that is no payment',
      [entry('Debit', 25, ['Deposit']), RECEIVABLE],
      'documentId',
    ],
  ])('refuses an entry that %s', async (_name, answers, field) => {
    const found = await pay(3000, [ENTRY, ENTRY], [...answers, ...answers]);
    expect(found).toMatchObject({
      code: 'rejected',
      reason: 'other',
      sent: [],
    });
    expect(found.paths[0]).toBe(`allocations.0.${field}`);
  });

  it.each([
    ['the entry', []],
    ['its accounts', [entry('Debit', 25)]],
    [
      'the payments that used it',
      [entry('Debit', 25, ['Payment']), RECEIVABLE],
    ],
  ])('hands on a failure to read %s', async (_name, answers) => {
    const found = await pay(1500, [ENTRY], [...answers, reply({}, 503)]);
    expect(found).toMatchObject({ code: 'unavailable', sent: [] });
  });

  // The first create used the entry, so the same create looks like too much.
  it('answers a create that is sent again with its payment', async () => {
    const before = { ...paid(15, lineOf(15, 'JournalEntry', '9')) };
    const found = await pay(
      1500,
      [ENTRY],
      [
        entry('Debit', 15, ['Payment']),
        RECEIVABLE,
        usedOnce(15),
        reply({ Payment: before }),
      ],
      { key: 'again' },
    );
    expect(found).toMatchObject({ value: { allocations: [ENTRY] } });
  });
});
