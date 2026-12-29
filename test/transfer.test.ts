import { Instant, RemoteId, TransferCreate } from '@billfold/server';
import type { TransferUpdate } from '@billfold/server';
import type { HttpResponse, JsonValue } from '@billfold/server/connector';
import { describe, expect, it } from 'vitest';
import { adapterOf } from '../src/v3-75';
import { callContext, mockHttp, reply, SETTINGS } from './mock';

const { transfer = {} } = adapterOf(SETTINGS).objects;

// Shaped as the US and Canadian sandboxes answered on 2026-12-28, with invented ids and amounts.
type Fields = Readonly<Record<string, JsonValue>>;
const META = {
  CreateTime: '2026-12-19T10:25:02-08:00',
  LastUpdatedTime: '2026-12-19T10:25:02-08:00',
};
const TXN = {
  SyncToken: '3',
  TxnDate: '2026-12-11',
  CurrencyRef: { value: 'USD' },
  MetaData: META,
};
/** Account 35 is in US dollars, 36 too, and 37 and 38 in Canadian ones. */
const moved = (fields: Fields = {}): Fields => ({
  ...TXN,
  Id: '600',
  Amount: 10.33,
  FromAccountRef: { value: '35' },
  ToAccountRef: { value: '36' },
  ...fields,
});
const paid = (fields: Fields = {}): Fields => ({
  ...TXN,
  Id: '610',
  Amount: 80,
  BankAccountRef: { value: '35' },
  CreditCardAccountRef: { value: '41' },
  CheckNum: '104',
  PrivateNote: 'November',
  ...fields,
});
const query = (entity: string, ...records: readonly Fields[]) =>
  reply({ QueryResponse: { [entity]: records } });
const account = (Id: string, currency: string): Fields => ({
  Id,
  SyncToken: '0',
  Name: Id,
  AccountType: 'Bank',
  Active: true,
  CurrencyRef: { value: currency },
  MetaData: META,
});
const ACCOUNTS = query(
  'Account',
  account('35', 'USD'),
  account('36', 'USD'),
  account('37', 'CAD'),
  account('38', 'CAD'),
);
const DOWN = reply({}, 503);
const company = (MultiCurrencyEnabled: boolean) =>
  reply({
    Preferences: {
      CurrencyPrefs: { MultiCurrencyEnabled, HomeCurrency: { value: 'CAD' } },
    },
  });

/** What came of a call, and what was sent for it. */
const run = async <T>(
  call: (ctx: ReturnType<typeof callContext>) => Promise<T> | undefined,
  replies: readonly HttpResponse[],
) => {
  const { http, sent } = mockHttp(replies);
  const result = await call(callContext(http));
  return {
    result,
    asked: sent.map(({ url, query: { query: text = '' } = {} }) =>
      text === '' ? url.split('/').slice(6).join('/') : text,
    ),
    bodies: sent.flatMap(({ body }) =>
      body?.kind === 'json' ? [body.value] : [],
    ),
  };
};
const read = async (id: string, ...replies: readonly HttpResponse[]) =>
  await run(
    async ctx => await transfer.get?.(ctx, RemoteId.parse(id)),
    replies,
  );
const NEW = {
  fromAccountId: '35',
  toAccountId: '36',
  date: '2026-12-11',
  amount: 1033,
  currency: 'USD',
};
const create = async (fields: Fields, ...replies: readonly HttpResponse[]) =>
  await run(
    async ctx =>
      await transfer.create?.(
        ctx,
        TransferCreate.parse({ ...NEW, ...fields }),
        {},
      ),
    replies,
  );
const change = async (
  id: string,
  changes: TransferUpdate,
  ...replies: readonly HttpResponse[]
) =>
  await run(
    async ctx => await transfer.update?.(ctx, RemoteId.parse(id), changes, {}),
    replies,
  );
const refused = (code: string, path: string) => ({
  error: { code, issues: [{ path }] },
});

const gone = (entity: string) =>
  reply({
    CDCResponse: [
      {
        QueryResponse: [
          { [entity]: [{ Id: '9', status: 'Deleted', MetaData: META }] },
        ],
      },
    ],
  });

const remove = async (
  expectedVersion: string,
  ...replies: readonly HttpResponse[]
) =>
  await run(
    async ctx =>
      await transfer.delete?.(ctx, RemoteId.parse('transfer:600'), {
        expectedVersion,
      }),
    replies,
  );

describe('a transfer that QuickBooks has', () => {
  it('is read by a query, because its path answers other transactions too', async () => {
    const { result, asked } = await read(
      'transfer:600',
      query('Transfer', moved()),
    );
    expect(result).toMatchObject({
      value: {
        id: 'transfer:600',
        version: '3',
        status: 'posted',
        fromAccountId: '35',
        toAccountId: '36',
        amount: 1033,
        currency: 'USD',
      },
    });
    expect(asked).toEqual([
      "select * from Transfer where Id in ('600') maxresults 1000",
    ]);
  });

  it('can be the payment of a credit card', async () => {
    const { result } = await read(
      'creditcardpayment:610',
      query('CreditCardPaymentTxn', paid()),
    );
    expect(result).toMatchObject({
      value: {
        id: 'creditcardpayment:610',
        fromAccountId: '35',
        toAccountId: '41',
        reference: '104',
        memo: 'November',
      },
    });
  });

  it.each<readonly [string, Fields, Fields]>([
    [
      'the home currency comes in',
      { ToAccountRef: { value: '37' } },
      {
        amount: 1033,
        currency: 'USD',
        exchangeRate: '1.37215',
        received: { amount: 1417, currency: 'CAD' },
      },
    ],
    [
      'the home currency leaves',
      { FromAccountRef: { value: '37' }, ToAccountRef: { value: '35' } },
      {
        amount: 1417,
        currency: 'CAD',
        exchangeRate: '1',
        received: { amount: 1033, currency: 'USD' },
      },
    ],
  ])('says both amounts when %s', async (_what, fields, amounts) => {
    const { result, asked } = await read(
      'transfer:600',
      query('Transfer', moved({ ExchangeRate: 1.37215, ...fields })),
      ACCOUNTS,
    );
    expect(result).toMatchObject({ value: amounts });
    // An account that was archived since still has its currency.
    expect(asked[1]).toContain('and Active in (true, false)');
  });

  it('fails when the currency of an account is not known', async () => {
    const { result } = await read(
      'transfer:600',
      query('Transfer', moved({ ExchangeRate: 1.5 })),
      query('Account'),
    );
    expect(result).toMatchObject({ error: { code: 'response_invalid' } });
  });

  it.each(['transfer:600', 'deposit:600', "transfer:6'0"])(
    'is not found as %s when there is none',
    async id => {
      const { result } = await read(id, query('Transfer'));
      expect(result).toMatchObject({ error: { code: 'not_found' } });
    },
  );
});

describe('a new transfer', () => {
  it('needs no accounts read in a company with one currency', async () => {
    const { result, asked, bodies } = await create(
      { memo: 'Set aside' },
      company(false),
      reply({ Transfer: moved() }),
    );
    expect(result).toMatchObject({ value: { id: 'transfer:600' } });
    expect(asked).toEqual(['preferences', 'transfer']);
    expect(bodies).toEqual([
      {
        FromAccountRef: { value: '35' },
        ToAccountRef: { value: '36' },
        Amount: 10.33,
        TxnDate: '2026-12-11',
        PrivateNote: 'Set aside',
        CurrencyRef: { value: 'USD' },
      },
    ]);
  });

  it('is refused in a foreign currency without a rate', async () => {
    const { result, bodies } = await create({}, company(true));
    expect(result).toMatchObject(refused('validation_failed', 'exchangeRate'));
    expect(bodies).toEqual([]);
  });

  it('is refused in the currency of the account that the money goes to', async () => {
    const { result, bodies } = await create(
      { fromAccountId: '37', exchangeRate: '1.4' },
      company(true),
      ACCOUNTS,
    );
    expect(result).toMatchObject(refused('validation_failed', 'currency'));
    expect(bodies).toEqual([]);
  });
});

describe('a change of a transfer', () => {
  it('names the accounts and the amount that it keeps', async () => {
    const { bodies } = await change(
      'creditcardpayment:610',
      { memo: '' },
      query('CreditCardPaymentTxn', paid()),
      reply({ CreditCardPaymentTxn: paid() }),
    );
    expect(bodies).toEqual([
      {
        Id: '610',
        SyncToken: '3',
        sparse: true,
        BankAccountRef: { value: '35' },
        CreditCardAccountRef: { value: '41' },
        Amount: 80,
        Memo: '',
      },
    ]);
  });

  it('is refused when the money would leave in another currency', async () => {
    const { result, bodies } = await change(
      'transfer:600',
      { fromAccountId: RemoteId.parse('37') },
      query('Transfer', moved({ ExchangeRate: 1.5 })),
      ACCOUNTS,
    );
    expect(result).toMatchObject(refused('validation_failed', 'fromAccountId'));
    expect(bodies).toEqual([]);
  });

  it('keeps the amount that QuickBooks has in the currency that came in', async () => {
    const came = moved({ ExchangeRate: 1.5, FromAccountRef: { value: '37' } });
    const replies = [query('Transfer', came), ACCOUNTS];
    const amount = await change('transfer:600', { amount: 500 }, ...replies);
    expect(amount.result).toMatchObject(refused('rejected', 'amount'));
    expect(amount.bodies).toEqual([]);
    const saved = reply({ Transfer: came });
    const memo = await change('transfer:600', { memo: 'x' }, ...replies, saved);
    expect(memo.bodies).toMatchObject([{ Amount: 10.33, PrivateNote: 'x' }]);
  });
});

describe('the lists of transfers', () => {
  it('reads the accounts of a page once', async () => {
    const { result, asked } = await run(
      async ctx => await transfer.list?.(ctx, {}),
      [
        query(
          'Transfer',
          moved({ ExchangeRate: 1.5 }),
          moved({
            Id: '601',
            ExchangeRate: 1,
            CurrencyRef: { value: 'CAD' },
            FromAccountRef: { value: '37' },
            ToAccountRef: { value: '38' },
          }),
        ),
        ACCOUNTS,
      ],
    );
    expect(result).toMatchObject({
      value: { items: [{ currency: 'USD' }, { currency: 'CAD' }] },
    });
    expect(asked).toHaveLength(2);
  });

  it('names the deleted records of both entities', async () => {
    const since = Instant.parse('2026-12-01T00:00:00.000Z');
    const { result } = await run(
      async ctx => await transfer.listDeleted?.(ctx, { since }),
      [gone('Transfer'), gone('CreditCardPaymentTxn')],
    );
    expect(result).toMatchObject({
      value: { items: [{ id: 'transfer:9' }, { id: 'creditcardpayment:9' }] },
    });
  });
});

describe('a transfer that is deleted', () => {
  it('is kept when it is not at the version that the host has', async () => {
    const { result, bodies } = await remove('2', query('Transfer', moved()));
    expect(result).toMatchObject({ error: { code: 'conflict' } });
    expect(bodies).toEqual([]);
  });

  it('goes with the version that it has', async () => {
    const done = reply({ Transfer: { status: 'Deleted' } });
    const { bodies } = await remove('3', query('Transfer', moved()), done);
    expect(bodies).toEqual([{ Id: '600', SyncToken: '3' }]);
  });
});

it.each([
  ['a read', async () => await read('transfer:600', DOWN)],
  [
    'the accounts',
    async () =>
      await read(
        'transfer:600',
        query('Transfer', moved({ ExchangeRate: 1.5 })),
        DOWN,
      ),
  ],
  ['the preferences', async () => await create({}, DOWN)],
  ['a create', async () => await create({}, company(false), DOWN)],
  ['a change', async () => await change('transfer:600', { memo: 'x' }, DOWN)],
])('passes on the failure of %s', async (_what, call) => {
  expect((await call()).result).toMatchObject({
    error: { code: 'unavailable' },
  });
});
