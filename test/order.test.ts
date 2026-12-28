import {
  EstimateCreate,
  EstimateUpdate,
  PurchaseOrderUpdate,
  RemoteId,
} from '@billfold/server';
import type { JsonValue } from '@billfold/server/connector';
import { describe, expect, it } from 'vitest';
import { adapterOf } from '../src/v3-75';
import { callContext, mockHttp, reply, SETTINGS } from './mock';

const { estimate: estimates = {}, purchase_order: orders = {} } =
  adapterOf(SETTINGS).objects;

type Fields = Readonly<Record<string, JsonValue>>;

// Shaped as the sandbox answered on 2026-12-28, with invented names and amounts.
const COMMON = {
  Id: '7',
  SyncToken: '4',
  TxnDate: '2026-11-13',
  CurrencyRef: { value: 'USD' },
  TotalAmt: 100,
  MetaData: {
    CreateTime: '2026-11-13T10:25:02-08:00',
    LastUpdatedTime: '2026-11-14T09:00:00-08:00',
  },
};
const ESTIMATE = {
  ...COMMON,
  CustomerRef: { value: '58' },
  TxnStatus: 'Pending',
  Line: [
    {
      Id: '1',
      Amount: 100,
      DetailType: 'SalesItemLineDetail',
      SalesItemLineDetail: { ItemRef: { value: '4' } },
    },
  ],
};
const ORDER = {
  ...COMMON,
  VendorRef: { value: '41' },
  POStatus: 'Open',
  Line: [
    {
      Id: '1',
      Amount: 100,
      DetailType: 'AccountBasedExpenseLineDetail',
      AccountBasedExpenseLineDetail: { AccountRef: { value: '56' } },
    },
  ],
};
const estimate = (fields: Fields = {}) =>
  reply({ Estimate: { ...ESTIMATE, ...fields } });
const order = (fields: Fields = {}) =>
  reply({ PurchaseOrder: { ...ORDER, ...fields } });
const found = (record: string) => reply({ [record]: { Id: '1' } });
const ID = RemoteId.parse('7');

const readEstimate = async (fields: Fields) => {
  const { http } = mockHttp([estimate(fields)]);
  const result = await estimates.get?.(callContext(http), ID);
  return result?.ok === true ? result.value : result?.error.code;
};

/** The bodies that a change of an order sends. */
const changeOrder = async (changes: object, before: Fields) => {
  const { http, sent } = mockHttp([
    order(before),
    ...('lines' in changes ? [found('Vendor'), found('Account')] : []),
    order(before),
  ]);
  const input = PurchaseOrderUpdate.parse(changes);
  await orders.update?.(callContext(http), ID, input, {});
  return sent.flatMap(({ body }) =>
    body?.kind === 'json' ? [body.value] : [],
  );
};

describe('QuickBooks estimates', () => {
  it.each([
    ['Pending', 'open'],
    ['Accepted', 'accepted'],
    ['Rejected', 'declined'],
    ['Converted', 'invoiced'],
    ['Closed', 'closed'],
  ])('reads the status %s as %s', async (TxnStatus, status) => {
    expect(await readEstimate({ TxnStatus })).toMatchObject({ status });
  });

  // Outside the US an estimate is Closed once an invoice was made from it.
  it('reads a closed estimate with an invoice as invoiced', async () => {
    const LinkedTxn = [{ TxnId: '9', TxnType: 'Invoice' }];
    const closed = { TxnStatus: 'Closed', LinkedTxn };
    const accepted = { TxnStatus: 'Accepted', LinkedTxn };
    expect(await readEstimate(closed)).toMatchObject({ status: 'invoiced' });
    expect(await readEstimate(accepted)).toMatchObject({ status: 'accepted' });
  });

  it('refuses a status that is not known', async () => {
    expect(await readEstimate({ TxnStatus: 'Lost' })).toBe('response_invalid');
  });

  // Only a document in the books can be void.
  it('keeps a note that starts like the note of a void', async () => {
    const note = { TotalAmt: 0, PrivateNote: 'Voided - no' };
    expect(await readEstimate(note)).toMatchObject({
      status: 'open',
      memo: 'Voided - no',
    });
  });

  it('writes the expiry date of a new estimate, and no status', async () => {
    const { http, sent } = mockHttp([
      found('Customer'),
      found('Item'),
      estimate(),
    ]);
    const input = EstimateCreate.parse({
      post: true,
      contactId: 'customer:58',
      issueDate: '2026-11-13',
      expiryDate: '2026-12-13',
      currency: 'USD',
      taxMode: 'none',
      lines: [{ itemId: '4', amount: 10_000, tracking: [] }],
    });
    const made = await estimates.create?.(callContext(http), input);
    expect(made?.ok).toBe(true);
    expect(sent.at(-1)?.body).toEqual({
      kind: 'json',
      value: {
        CustomerRef: { value: '58' },
        TxnDate: '2026-11-13',
        ExpirationDate: '2026-12-13',
        CurrencyRef: { value: 'USD' },
        Line: [
          {
            Amount: 100,
            DetailType: 'SalesItemLineDetail',
            SalesItemLineDetail: { ItemRef: { value: '4' } },
          },
        ],
      },
    });
  });

  it.each([
    ['open', 'Pending'],
    ['accepted', 'Accepted'],
    ['declined', 'Rejected'],
    ['invoiced', 'Converted'],
    ['closed', 'Closed'],
  ])('writes the status %s as %s', async (status, TxnStatus) => {
    const { http, sent } = mockHttp([estimate(), estimate()]);
    const input = EstimateUpdate.parse({ status });
    await estimates.update?.(callContext(http), ID, input, {});
    expect(sent.at(-1)?.body).toMatchObject({ value: { TxnStatus } });
  });
});

describe('QuickBooks purchase orders', () => {
  const LINES = [{ accountId: '56', amount: 3000, tracking: [] }];

  // New lines open a closed order again.
  it('keeps a closed order closed when its lines change', async () => {
    const [sent] = await changeOrder({ lines: LINES }, { POStatus: 'Closed' });
    expect(sent).toMatchObject({ POStatus: 'Closed' });
  });

  it('opens a closed order when the change says so', async () => {
    const changes = { lines: LINES, status: 'open' };
    const [sent] = await changeOrder(changes, { POStatus: 'Closed' });
    expect(sent).toMatchObject({ POStatus: 'Open' });
  });

  it('says nothing about the status when only the memo changes', async () => {
    const sent = await changeOrder({ memo: 'Rush' }, { POStatus: 'Closed' });
    expect(sent).toEqual([
      {
        Id: '7',
        SyncToken: '4',
        sparse: true,
        VendorRef: { value: '41' },
        PrivateNote: 'Rush',
      },
    ]);
  });
});
