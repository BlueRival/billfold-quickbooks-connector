import { Instant } from '@billfold/server';
import type { ObjectType } from '@billfold/server';
import type { JsonValue } from '@billfold/server/connector';
import { describe, expect, it } from 'vitest';
import { adapterOf } from '../src/v3-75';
import { callContext, mockHttp, reply, SETTINGS } from './mock';

const BASE = 'https://sandbox-quickbooks.api.intuit.com/v3/company/4620816365';
const SINCE = Instant.parse('2026-12-01T00:00:00.000Z');
const { objects, capabilities } = adapterOf(SETTINGS);

const TRANSACTIONS = [
  ['invoice', 'Invoice'],
  ['credit_note', 'CreditMemo'],
  ['bill', 'Bill'],
  ['vendor_credit', 'VendorCredit'],
  ['estimate', 'Estimate'],
  ['purchase_order', 'PurchaseOrder'],
  ['payment', 'Payment'],
  ['bill_payment', 'BillPayment'],
  ['journal_entry', 'JournalEntry'],
  ['refund', 'Purchase'],
  ['vendor_refund', 'Deposit'],
] as const;

/** A deleted record as the sandbox returned it on 2026-12-20. */
const stub = (id: string, time: string) => ({
  domain: 'QBO',
  status: 'Deleted',
  Id: id,
  MetaData: { LastUpdatedTime: time },
});

// A record that changed and still exists comes in full; these tests need only its id and times.
const changed = (id: string) => ({
  Id: id,
  SyncToken: '1',
  domain: 'QBO',
  MetaData: {
    CreateTime: '2026-12-02T08:00:00-08:00',
    LastUpdatedTime: '2026-12-03T08:00:00-08:00',
  },
});

const answer = (entity: string, records: readonly JsonValue[], more = {}) =>
  reply({
    CDCResponse: [
      {
        QueryResponse: [
          {
            [entity]: records,
            startPosition: 1,
            maxResults: records.length,
            ...more,
          },
        ],
      },
    ],
    time: '2026-12-19T17:20:00.000-08:00',
  });

/** The deleted records of one type, or the error code, and what was sent. */
async function deletedOf(
  type: ObjectType,
  ...replies: Parameters<typeof mockHttp>[0]
) {
  const handler = type === 'ledger_line' ? undefined : objects[type];
  if (handler?.listDeleted === undefined) {
    throw new Error(`The adapter cannot list deleted records of type ${type}.`);
  }
  const { http, sent } = mockHttp(replies);
  const page = await handler.listDeleted(callContext(http), { since: SINCE });
  return { found: page.ok ? page.value : page.error.code, sent };
}

describe('QuickBooks deleted records', () => {
  it('lists deleted journal entries from the change feed, and leaves out the ones that still exist', async () => {
    const { found, sent } = await deletedOf(
      'journal_entry',
      answer('JournalEntry', [
        changed('12'),
        stub('153', '2026-12-19T17:14:12-08:00'),
        stub('154', '2026-12-19T17:14:42-08:00'),
      ]),
    );
    expect(found).toEqual({
      items: [
        { id: '153', deletedAt: '2026-12-20T01:14:12.000Z' },
        { id: '154', deletedAt: '2026-12-20T01:14:42.000Z' },
      ],
    });
    expect(
      sent.map(({ method, url, query }) => ({ method, url, query })),
    ).toEqual([
      {
        method: 'GET',
        url: `${BASE}/cdc`,
        query: {
          minorversion: '75',
          entities: 'JournalEntry',
          // Sandbox, 2026-12-20: a change made in the second that changedSince names is left out.
          changedSince: '2026-11-30T23:59:59.000Z',
        },
      },
    ]);
  });

  it.each(TRANSACTIONS)(
    'asks the change feed for %s as %s',
    async (type, entity) => {
      const { found, sent } = await deletedOf(
        type,
        answer(entity, [stub('7', '2026-12-04T10:00:00Z')]),
      );
      expect(found).toEqual({
        items: [{ id: '7', deletedAt: '2026-12-04T10:00:00.000Z' }],
      });
      expect(sent[0]?.query?.['entities']).toBe(entity);
    },
  );

  it('lists nothing when nothing of the type changed', async () => {
    const { found } = await deletedOf(
      'invoice',
      reply({ CDCResponse: [{ QueryResponse: [{}] }], time: 'x' }),
    );
    expect(found).toEqual({ items: [] });
  });

  it('refuses an answer that holds fewer records than its total', async () => {
    const { found } = await deletedOf(
      'bill',
      answer('Bill', [stub('3', '2026-12-04T10:00:00Z')], { totalCount: 2 }),
    );
    expect(found).toBe('response_invalid');
  });

  it('refuses an answer without a total that is as long as the documented cap', async () => {
    const records = Array.from({ length: 1000 }, (_, at) =>
      changed(String(at)),
    );
    const { found } = await deletedOf('payment', answer('Payment', records));
    expect(found).toBe('response_invalid');
  });

  it('accepts an answer past the documented cap when its total says it is complete', async () => {
    const records = Array.from({ length: 1002 }, (_, at) =>
      stub(String(at), '2026-12-04T10:00:00Z'),
    );
    const { found } = await deletedOf(
      'journal_entry',
      answer('JournalEntry', records, { totalCount: 1002 }),
    );
    expect(typeof found === 'string' ? found : found.items.length).toBe(1002);
  });

  it('refuses a deleted record without an id', async () => {
    const { found } = await deletedOf(
      'invoice',
      answer('Invoice', [
        { status: 'Deleted', MetaData: { LastUpdatedTime: 'x' } },
      ]),
    );
    expect(found).toBe('response_invalid');
  });

  it('says deleted transactions are listed for 30 days, and nothing else is', () => {
    const days = Object.fromEntries(
      Object.entries(capabilities.objects).map(([type, can]) => [
        type,
        can.deletedWithinDays,
      ]),
    );
    expect(days).toEqual({
      bank_transaction: 30,
      transfer: 30,
      account: undefined,
      contact: undefined,
      item: undefined,
      tracking_category: undefined,
      tracking_option: undefined,
      ...Object.fromEntries(TRANSACTIONS.map(([type]) => [type, 30])),
    });
  });
});
