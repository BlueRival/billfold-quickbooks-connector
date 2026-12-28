import { BankTransactionCreate, Instant, RemoteId } from '@billfold/server';
import type { BankTransactionUpdate } from '@billfold/server';
import type { HttpResponse, JsonValue } from '@billfold/server/connector';
import { describe, expect, it } from 'vitest';
import { adapterOf } from '../src/v3-75';
import { callContext, mockHttp, reply, SETTINGS } from './mock';

const { bank_transaction: bank = {} } = adapterOf(SETTINGS).objects;

// Shaped as the US and UK sandboxes answered on 2026-12-28, with invented ids and amounts.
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
  TotalAmt: 10,
};
const spent = (id: string, Amount = 10) => ({
  Amount,
  DetailType: 'AccountBasedExpenseLineDetail',
  AccountBasedExpenseLineDetail: { AccountRef: { value: id } },
});
const came = (id: string, more: Fields = {}) => ({
  Amount: 10,
  DetailType: 'DepositLineDetail',
  DepositLineDetail: { AccountRef: { value: id }, ...more },
});
const LINKED = {
  Amount: 10,
  LinkedTxn: [{ TxnId: '7', TxnType: 'Payment' }],
};
const purchase = (fields: Fields = {}): Fields => ({
  ...TXN,
  Id: '500',
  PaymentType: 'Check',
  AccountRef: { value: '35' },
  Line: [spent('56')],
  ...fields,
});
const deposit = (fields: Fields = {}): Fields => ({
  ...TXN,
  Id: '510',
  DepositToAccountRef: { value: '35' },
  Line: [came('79')],
  ...fields,
});
const receipt = (fields: Fields = {}): Fields => ({
  ...TXN,
  Id: '520',
  DocNumber: '1007',
  CustomerRef: { value: '58' },
  DepositToAccountRef: { value: '35' },
  Line: [],
  ...fields,
});
const VENDOR = { value: '41', type: 'VENDOR' };
// A purchase writes the type of its entity in another way than a deposit.
const PAYEE = { value: '41', type: 'Vendor' };
const PAYER = { value: '58', type: 'Customer' };
const CUSTOMER = { value: '58', type: 'CUSTOMER' };

const account = (Id: string, AccountType: string): Fields => ({
  Id,
  SyncToken: '0',
  Name: Id,
  AccountType,
  Active: true,
  MetaData: META,
});
const accounts = (...records: readonly Fields[]) =>
  reply({ QueryResponse: { Account: records } });
const through = (type: string) => reply({ Account: account('35', type) });
const there = (entity: string) => reply({ [entity]: { Id: '1' } });
const RECEIVABLE = accounts(account('84', 'Accounts Receivable'));
const PAYABLE = accounts(account('33', 'Accounts Payable'));
const DOWN = reply({}, 503);

/** What came of a call, and what was sent for it. */
const run = async <T>(
  call: (ctx: ReturnType<typeof callContext>) => Promise<T> | undefined,
  replies: readonly HttpResponse[],
) => {
  const { http, sent } = mockHttp(replies);
  const result = await call(callContext(http));
  return {
    result,
    paths: sent.map(({ url }) => url.split('/').slice(6).join('/')),
    bodies: sent.flatMap(({ body }) =>
      body?.kind === 'json' ? [body.value] : [],
    ),
  };
};
const read = async (
  id: string,
  body: JsonValue,
  ...more: readonly HttpResponse[]
) =>
  await run(
    async ctx => await bank.get?.(ctx, RemoteId.parse(id)),
    [reply(body), ...more],
  );
const NOT_FOUND = { error: { code: 'not_found' } };

describe('a bank transaction that QuickBooks has', () => {
  it.each<readonly [string, string, JsonValue, Fields]>([
    [
      'money that was spent',
      'purchase:500',
      { Purchase: purchase({ DocNumber: 'C-1', EntityRef: PAYEE }) },
      { direction: 'spent', contactId: 'vendor:41', reference: 'C-1' },
    ],
    [
      'money that a card was given back',
      'purchase:500',
      { Purchase: purchase({ Credit: true, PaymentType: 'CreditCard' }) },
      { direction: 'received', total: 1000 },
    ],
    [
      'money that was received',
      'deposit:510',
      { Deposit: deposit({ Line: [came('79', { Entity: CUSTOMER })] }) },
      { direction: 'received', contactId: 'customer:58', accountId: '35' },
    ],
    [
      'a sale that was paid at once',
      'salesreceipt:520',
      { SalesReceipt: receipt({ PaymentRefNum: '4411' }) },
      { direction: 'received', number: '1007', reference: '4411' },
    ],
    [
      'a sale that was paid back at once',
      'refundreceipt:520',
      { RefundReceipt: receipt() },
      { direction: 'spent', number: '1007', contactId: 'customer:58' },
    ],
    [
      'one that was voided',
      'purchase:500',
      { Purchase: purchase({ TotalAmt: 0, PrivateNote: 'Voided - Fuel' }) },
      { status: 'void', memo: 'Fuel' },
    ],
  ])('is %s', async (_what, id, body, fields) => {
    const { result, paths } = await read(id, body);
    expect(result).toMatchObject({ value: { id, ...fields } });
    expect(paths).toEqual([id.replace(':', '/')]);
  });

  it('names no employee, and no reference that waits to be printed', async () => {
    const employee = { EntityRef: { value: '9', type: 'Employee' } };
    const one = await read('purchase:500', { Purchase: purchase(employee) });
    const two = await read('refundreceipt:520', {
      RefundReceipt: receipt({ PaymentRefNum: 'To Print' }),
    });
    expect(one.result).not.toHaveProperty('value.contactId');
    expect(two.result).not.toHaveProperty('value.reference');
  });

  it('has the contact and the check of a deposit only when there is one of them', async () => {
    const two = deposit({
      Line: [
        came('79', { Entity: CUSTOMER, CheckNum: 'C-1' }),
        came('79', { Entity: VENDOR, CheckNum: 'C-1' }),
      ],
    });
    const { result } = await read('deposit:510', { Deposit: two });
    expect(result).toMatchObject({ value: { reference: 'C-1' } });
    expect(result).not.toHaveProperty('value.contactId');
  });

  it('takes the cash that was kept back off the deposit', async () => {
    const CashBack = { AccountRef: { value: '36' }, Amount: 2, Memo: 'Till' };
    const { result } = await read('deposit:510', {
      Deposit: deposit({ TotalAmt: 8, CashBack }),
    });
    expect(result).toMatchObject({
      value: {
        total: 800,
        lines: [
          { accountId: '79', amount: 1000 },
          { accountId: '36', amount: -200, description: 'Till' },
        ],
      },
    });
  });

  it('is not a deposit that only brings in payments that waited', async () => {
    const mixed = { Deposit: deposit({ Line: [LINKED, came('79')] }) };
    const one = await read('deposit:510', {
      Deposit: deposit({ Line: [LINKED] }),
    });
    const two = await read('deposit:510', mixed);
    expect(one.result).toMatchObject(NOT_FOUND);
    expect(two.result).toMatchObject({
      value: { lines: [{ amount: 1000 }, { accountId: '79' }] },
    });
    expect(two.result).not.toHaveProperty('value.lines.0.accountId');
  });

  it('is not a refund, which its accounts tell', async () => {
    const paidBack = purchase({ EntityRef: PAYER, Line: [spent('84')] });
    const gotBack = deposit({ Line: [came('33', { Entity: VENDOR })] });
    const refund = await read(
      'purchase:500',
      { Purchase: paidBack },
      RECEIVABLE,
    );
    const vendorRefund = await read(
      'deposit:510',
      { Deposit: gotBack },
      PAYABLE,
    );
    const all = await run(
      async ctx => await bank.list?.(ctx, {}),
      [
        reply({
          QueryResponse: {
            Purchase: [paidBack, purchase({ Id: '501' })],
          },
        }),
        RECEIVABLE,
      ],
    );
    expect([refund.result, vendorRefund.result]).toMatchObject([
      NOT_FOUND,
      NOT_FOUND,
    ]);
    expect(all.result).toMatchObject({
      value: { items: [{ id: 'purchase:501' }] },
    });
  });

  it('is not found by an id without its entity', async () => {
    const { result, paths } = await read('500', {});
    expect(result).toMatchObject(NOT_FOUND);
    expect(paths).toEqual([]);
  });

  it('passes on each failure of the reads it needs', async () => {
    const asked = { EntityRef: PAYER, Line: [spent('84')] };
    const results = [
      await run(async ctx => await bank.list?.(ctx, {}), [DOWN]),
      await run(
        async ctx => await bank.list?.(ctx, {}),
        [reply({ QueryResponse: { Purchase: [purchase(asked)] } }), DOWN],
      ),
      await read('purchase:500', { Purchase: purchase(asked) }, DOWN),
      await run(
        async ctx =>
          await bank.listDeleted?.(ctx, {
            since: Instant.parse('2026-12-01T00:00:00.000Z'),
          }),
        [DOWN],
      ),
    ];
    expect(results.map(({ result }) => result)).toMatchObject(
      results.map(() => ({ error: { code: 'unavailable' } })),
    );
  });
});

const NEW = {
  direction: 'spent',
  accountId: '35',
  date: '2026-12-11',
  currency: 'USD',
  taxMode: 'none',
  lines: [{ accountId: '56', amount: 1000, tracking: [] }],
};
const create = async (fields: object, ...replies: readonly HttpResponse[]) =>
  await run(
    async ctx =>
      await bank.create?.(
        ctx,
        BankTransactionCreate.parse({ ...NEW, ...fields }),
        {},
      ),
    replies,
  );

describe('a new bank transaction', () => {
  it.each<readonly [string, string, string, Fields]>([
    ['spent', 'Bank', 'purchase', { PaymentType: 'Cash' }],
    ['spent', 'Credit Card', 'purchase', { PaymentType: 'CreditCard' }],
    [
      'received',
      'Credit Card',
      'purchase',
      { PaymentType: 'CreditCard', Credit: true },
    ],
    [
      'received',
      'Bank',
      'deposit',
      { DepositToAccountRef: { value: '35' }, Line: [came('56')] },
    ],
  ])(
    '%s through a %s account is a %s',
    async (direction, type, entity, body) => {
      const { result, paths, bodies } = await create(
        { direction },
        through(type),
        there('Account'),
        reply({ Deposit: deposit(), Purchase: purchase() }),
      );
      expect(result).toMatchObject({
        value: { id: entity === 'deposit' ? 'deposit:510' : 'purchase:500' },
      });
      expect(paths).toEqual(['account/35', 'account/56', entity]);
      expect(bodies).toMatchObject([body]);
    },
  );

  it('does not go through an account that holds no money', async () => {
    const { result, bodies } = await create({}, through('Expense'));
    expect(result).toMatchObject({
      error: {
        code: 'rejected',
        reason: 'account_not_allowed',
        issues: [{ path: 'accountId' }],
      },
    });
    expect(bodies).toEqual([]);
  });

  it('refuses a contact that is none of its own', async () => {
    const contactId = 'employee:9';
    const one = await create({ contactId }, through('Bank'));
    const two = await create(
      { contactId, direction: 'received' },
      through('Bank'),
    );
    const refused = {
      error: { code: 'validation_failed', issues: [{ path: 'contactId' }] },
    };
    expect([one.result, two.result]).toMatchObject([refused, refused]);
  });

  it('refuses an item for money that was received', async () => {
    const lines = [{ itemId: '4', amount: 1000, tracking: [] }];
    const { result } = await create(
      { direction: 'received', lines },
      through('Bank'),
    );
    expect(result).toMatchObject({ error: { code: 'validation_failed' } });
  });

  it.each([
    ['spent', 'customer:58', '84', RECEIVABLE, 'Customer'],
    ['received', 'vendor:41', '33', PAYABLE, 'Vendor'],
  ])(
    'refuses money %s that would be a refund for %s',
    async (direction, contactId, accountId, held, entity) => {
      const { result, bodies } = await create(
        {
          direction,
          contactId,
          lines: [{ accountId, amount: 1000, tracking: [] }],
        },
        through('Bank'),
        there(entity),
        there('Account'),
        held,
      );
      expect(result).toMatchObject({
        error: { code: 'rejected', issues: [{ path: 'lines' }] },
      });
      expect(bodies).toEqual([]);
    },
  );

  it('passes on a failure of any read before the write', async () => {
    const named = { contactId: 'customer:58' };
    const results = [
      await create({ taxMode: 'exclusive' }, through('Bank'), DOWN),
      await create({}, through('Bank'), DOWN),
      await create(
        named,
        through('Bank'),
        there('Customer'),
        there('Account'),
        DOWN,
      ),
    ];
    expect(results.map(({ result }) => result)).toMatchObject(
      results.map(() => ({ error: { code: 'unavailable' } })),
    );
  });
});

const update = async (
  id: string,
  changes: BankTransactionUpdate,
  ...replies: readonly HttpResponse[]
) =>
  await run(
    async ctx => await bank.update?.(ctx, RemoteId.parse(id), changes, {}),
    replies,
  );
const lines = NEW.lines.map(line => ({
  ...line,
  accountId: RemoteId.parse(line.accountId),
}));

describe('a change of a bank transaction', () => {
  it('names the payment type of a purchase, which QuickBooks asks for', async () => {
    const { bodies } = await update(
      'purchase:500',
      { memo: '' },
      reply({ Purchase: purchase() }),
      reply({ Purchase: purchase() }),
    );
    expect(bodies).toEqual([
      {
        Id: '500',
        SyncToken: '1',
        sparse: true,
        PaymentType: 'Check',
        PrivateNote: '',
      },
    ]);
  });

  it('names the account of a deposit, and changes the reference of a sales receipt', async () => {
    const one = await update(
      'deposit:510',
      { memo: 'Interest' },
      reply({ Deposit: deposit() }),
      reply({ Deposit: deposit() }),
    );
    const two = await update(
      'salesreceipt:520',
      { reference: '4412' },
      reply({ SalesReceipt: receipt() }),
      reply({ SalesReceipt: receipt() }),
    );
    expect([one.bodies, two.bodies]).toMatchObject([
      [{ DepositToAccountRef: { value: '35' }, PrivateNote: 'Interest' }],
      [{ PaymentRefNum: '4412' }],
    ]);
  });

  it('sends the whole deposit with new lines, because a sparse one would add them', async () => {
    const current = deposit({
      PrivateNote: 'Interest',
      DepartmentRef: { value: '2' },
      Line: [came('79', { Entity: CUSTOMER, CheckNum: 'C-1' })],
    });
    const { bodies } = await update(
      'deposit:510',
      { lines, reference: 'C-2' },
      reply({ Deposit: current }),
      there('Account'),
      reply({ Deposit: current }),
    );
    expect(bodies).toMatchObject([
      {
        sparse: false,
        TxnDate: '2026-12-11',
        PrivateNote: 'Interest',
        DepartmentRef: { value: '2' },
        Line: [
          came('56', {
            Entity: { value: '58', type: 'Customer' },
            CheckNum: 'C-2',
          }),
        ],
      },
    ]);
  });

  const CLASSED = {
    ...came('79', { ClassRef: { value: '7' } }),
  };
  it.each<readonly [string, string, JsonValue, BankTransactionUpdate, string]>([
    [
      'one that was voided',
      'purchase:500',
      { Purchase: purchase({ TotalAmt: 0, PrivateNote: 'Voided' }) },
      { memo: 'x' },
      'status',
    ],
    [
      'the tax mode without lines',
      'purchase:500',
      { Purchase: purchase() },
      { taxMode: 'exclusive' },
      'lines',
    ],
    [
      'an empty reference',
      'purchase:500',
      { Purchase: purchase() },
      { reference: '' },
      'reference',
    ],
    [
      'the reference of a deposit without lines',
      'deposit:510',
      { Deposit: deposit() },
      { reference: 'C-2' },
      'reference',
    ],
    [
      'the reference of a refund receipt',
      'refundreceipt:520',
      { RefundReceipt: receipt() },
      { reference: 'C-2' },
      'reference',
    ],
    [
      'the lines of a receipt',
      'salesreceipt:520',
      { SalesReceipt: receipt() },
      { lines },
      'lines',
    ],
    [
      'lines that would remove a class',
      'deposit:510',
      { Deposit: deposit({ Line: [CLASSED] }) },
      { lines },
      'lines',
    ],
    [
      'lines that would remove cash back',
      'deposit:510',
      { Deposit: deposit({ CashBack: { Amount: 2 } }) },
      { lines },
      'lines',
    ],
    [
      'lines that would name a contact on every line',
      'deposit:510',
      {
        Deposit: deposit({
          Line: [came('79', { Entity: VENDOR }), came('79')],
        }),
      },
      { lines },
      'lines',
    ],
    [
      'lines that would remove an employee',
      'deposit:510',
      {
        Deposit: deposit({
          Line: [came('79', { Entity: { value: '9', type: 'EMPLOYEE' } })],
        }),
      },
      { lines },
      'lines',
    ],
  ])('refuses %s', async (_what, id, body, changes, path) => {
    const { result, bodies } = await update(id, changes, reply(body));
    expect(result).toMatchObject({
      error: { code: 'rejected', issues: [{ path }] },
    });
    expect(bodies).toEqual([]);
  });

  it('neither changes nor deletes a refund', async () => {
    const refund = reply({
      Purchase: purchase({ EntityRef: PAYER, Line: [spent('84')] }),
    });
    const changed = await update(
      'purchase:500',
      { memo: 'x' },
      refund,
      RECEIVABLE,
    );
    const deleted = await run(
      async ctx => await bank.delete?.(ctx, RemoteId.parse('purchase:500'), {}),
      [refund, RECEIVABLE],
    );
    expect([changed.result, deleted.result]).toMatchObject([
      NOT_FOUND,
      NOT_FOUND,
    ]);
    expect([...changed.bodies, ...deleted.bodies]).toEqual([]);
  });

  it('passes on a failure of the tax and of the lines', async () => {
    const taxed = await update(
      'purchase:500',
      { lines, taxMode: 'exclusive' },
      reply({ Purchase: purchase() }),
      DOWN,
    );
    const lined = await update(
      'purchase:500',
      { lines },
      reply({ Purchase: purchase() }),
      DOWN,
    );
    expect([taxed.result, lined.result]).toMatchObject([
      { error: { code: 'unavailable' } },
      { error: { code: 'unavailable' } },
    ]);
  });
});
