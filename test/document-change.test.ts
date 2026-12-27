import { BillUpdate, InvoiceUpdate, RemoteId } from '@billfold/server';
import type { HttpResponse, JsonValue } from '@billfold/server/connector';
import { describe, expect, it } from 'vitest';
import { adapterOf } from '../src/v3-75';
import { callContext, mockHttp, reply, SETTINGS } from './mock';

const { invoice: invoices = {}, bill: bills = {} } =
  adapterOf(SETTINGS).objects;

type Fields = Readonly<Record<string, JsonValue>>;

// Shaped as the sandbox answered on 2026-12-26, with invented names and amounts.
const sold = (more: Fields = {}): Fields => ({
  Id: '1',
  Amount: 100,
  DetailType: 'SalesItemLineDetail',
  SalesItemLineDetail: { ItemRef: { value: '4' }, ...more },
});
const COMMON = {
  Id: '7',
  SyncToken: '4',
  TxnDate: '2026-11-13',
  CurrencyRef: { value: 'USD' },
  TotalAmt: 100,
  Balance: 100,
  MetaData: {
    CreateTime: '2026-11-13T10:25:02-08:00',
    LastUpdatedTime: '2026-11-14T09:00:00-08:00',
  },
};
const invoice = (fields: Fields = {}) =>
  reply({
    Invoice: {
      ...COMMON,
      CustomerRef: { value: '58' },
      Line: [sold()],
      TxnTaxDetail: { TotalTax: 0 },
      ...fields,
    },
  });
const BILL = reply({
  Bill: {
    ...COMMON,
    VendorRef: { value: '41' },
    Line: [
      {
        Id: '1',
        Amount: 100,
        DetailType: 'AccountBasedExpenseLineDetail',
        AccountBasedExpenseLineDetail: { AccountRef: { value: '56' } },
      },
    ],
  },
});
const CUSTOMER = reply({ Customer: { Id: '58', SyncToken: '0' } });
const ITEM = reply({ Item: { Id: '4', SyncToken: '0' } });
const MISSING = reply({ Fault: { Error: [{ code: '610' }] } }, 400);
const LINES = [{ itemId: '4', amount: 3000, tracking: [] }];

type Write = (
  ctx: ReturnType<typeof callContext>,
) => ReturnType<
  NonNullable<typeof invoices.update> | NonNullable<typeof bills.update>
>;

/** What came of a change: the code of a refusal and where it is, and what was sent. */
const outcomeOf = async (answers: readonly HttpResponse[], write: Write) => {
  const { http, sent } = mockHttp(answers);
  const found = await write(callContext(http));
  const { code, issues = [] } = found.ok
    ? { code: 'ok' }
    : { issues: [], ...found.error };
  return {
    code,
    paths: issues.map(({ path }) => path),
    sent: sent.flatMap(({ body }) =>
      body?.kind === 'json' ? [body.value] : [],
    ),
  };
};

const change = async (
  changes: object,
  answers: readonly HttpResponse[],
  options = {},
) =>
  await outcomeOf(answers, async ctx => {
    if (invoices.update === undefined) {
      throw new Error('The adapter has no update of an invoice.');
    }
    const input = InvoiceUpdate.parse(changes);
    return await invoices.update(ctx, RemoteId.parse('7'), input, options);
  });

describe('changes of QuickBooks Online documents', () => {
  it('sends only what is given, on the version it read or the one expected', async () => {
    const changes = { memo: '', issueDate: '2026-11-14' };
    const read = await change(changes, [invoice(), invoice()]);
    const told = await change(changes, [invoice(), invoice()], {
      expectedVersion: '3',
    });
    const written = {
      Id: '7',
      sparse: true,
      CustomerRef: { value: '58' },
      TxnDate: '2026-11-14',
      PrivateNote: '',
    };
    expect(read.sent).toEqual([{ ...written, SyncToken: '4' }]);
    expect(told.sent).toEqual([{ ...written, SyncToken: '3' }]);
  });

  // A bill refuses a change without its vendor (fault 2020).
  it('names the vendor of a bill', async () => {
    const found = await outcomeOf([BILL, BILL], async ctx => {
      if (bills.update === undefined) {
        throw new Error('The adapter has no update of a bill.');
      }
      const input = BillUpdate.parse({ memo: 'Fuel' });
      return await bills.update(ctx, RemoteId.parse('7'), input, {});
    });
    expect(found.sent).toMatchObject([
      { VendorRef: { value: '41' }, PrivateNote: 'Fuel' },
    ]);
  });

  it('has the tax worked out again for new lines', async () => {
    const answers = [invoice(), CUSTOMER, ITEM, invoice()];
    const found = await change({ lines: LINES }, answers);
    expect(found).toMatchObject({
      code: 'ok',
      sent: [
        { TxnTaxDetail: {}, TxnDate: '2026-11-13', Line: [{ Amount: 30 }] },
      ],
    });
  });

  it.each<readonly [string, object, Fields, string]>([
    ['removes the number', { number: '' }, {}, 'number'],
    ['has a tax mode without lines', { taxMode: 'exclusive' }, {}, 'lines'],
    [
      'would remove a class',
      { lines: LINES },
      { Line: [sold({ ClassRef: { value: '7' } })] },
      'lines',
    ],
    [
      'would remove a discount',
      { lines: LINES },
      {
        Line: [
          sold(),
          {
            Amount: 10,
            DetailType: 'DiscountLineDetail',
            DiscountLineDetail: { DiscountAccountRef: { value: '86' } },
          },
        ],
      },
      'lines',
    ],
    [
      'would remove a line with only a description',
      { lines: LINES },
      { Line: [sold(), { DetailType: 'DescriptionOnly', Description: 'A' }] },
      'lines',
    ],
    [
      'is to a voided document',
      { memo: 'A' },
      { PrivateNote: 'Voided', TotalAmt: 0, Balance: 0 },
      'status',
    ],
  ])('refuses a change that %s', async (_name, changes, fields, path) => {
    const found = await change(changes, [invoice(fields)]);
    expect(found).toEqual({ code: 'rejected', paths: [path], sent: [] });
  });

  it('takes a tax mode that the document has already', async () => {
    const found = await change({ taxMode: 'none' }, [invoice(), invoice()]);
    expect(found.code).toBe('ok');
  });

  it('sends nothing when a read fails or the lines cannot be written', async () => {
    const gone = await change({ memo: 'A' }, [MISSING]);
    const noItem = await change({ lines: LINES }, [
      invoice(),
      CUSTOMER,
      MISSING,
    ]);
    const onAccount = await change(
      { lines: [{ accountId: '79', amount: 3000, tracking: [] }] },
      [invoice()],
    );
    expect(gone).toMatchObject({ code: 'not_found', sent: [] });
    expect(noItem).toMatchObject({ paths: ['lines.0.itemId'], sent: [] });
    expect(onAccount).toMatchObject({ paths: ['lines.0'], sent: [] });
  });

  it('deletes a document only at the version that is expected', async () => {
    const { http, sent } = mockHttp([invoice()]);
    const options = { expectedVersion: '3' };
    const id = RemoteId.parse('7');
    const found = await invoices.delete?.(callContext(http), id, options);
    expect(found).toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect(sent.map(({ method }) => method)).toEqual(['GET']);
  });
});
