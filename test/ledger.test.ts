import { LedgerQuery, RemoteId } from '@billfold/server';
import type { JsonValue } from '@billfold/server/connector';
import { describe, expect, it } from 'vitest';
import { adapterOf } from '../src/v3-75';
import { callContext, mockHttp, reply, SETTINGS } from './mock';

const BASE = 'https://sandbox-quickbooks.api.intuit.com/v3/company/4620816365';
const { ledger, capabilities } = adapterOf(SETTINGS);

const KEYS = [
  'tx_date',
  'txn_type',
  'cust_name',
  'vend_name',
  'name',
  'memo',
  'account_name',
  'debt_amt',
  'credit_amt',
] as const;
/** The tracking columns, asked for after the others; the report answers each only while the
 * company tracks it. */
const TRACKED = ['klass_name', 'dept_name'] as const;
/** The columns that only a company with several currencies answers. */
const HOME = ['debt_home_amt', 'credit_home_amt', 'currency'] as const;
type Key =
  (typeof KEYS)[number] | (typeof TRACKED)[number] | (typeof HOME)[number];
type Cell = { readonly value?: string; readonly id?: string };

/** One posting row, in the column order of the report, as the sandbox sent it on 2026-12-20. */
const row = (
  cells: Partial<Record<Key, Cell>>,
  keys: readonly Key[] = KEYS,
) => ({
  type: 'Data',
  ColData: keys.map(key => ({ value: '', ...cells[key] })),
});

/** An account section, which holds rows and other sections. */
const section = (rows: readonly JsonValue[]) => ({
  type: 'Section',
  Header: { ColData: [{ value: 'Checking', id: '35' }] },
  Rows: { Row: rows },
  Summary: { ColData: [{ value: 'Total for Checking' }] },
});

const report = (
  rows: readonly JsonValue[],
  currency = 'USD',
  keys: readonly Key[] = KEYS,
) =>
  reply({
    Header: {
      Time: '2026-12-19T17:24:37-08:00',
      ReportName: 'GeneralLedger',
      ReportBasis: 'Accrual',
      StartPeriod: '2026-11-01',
      EndPeriod: '2026-11-30',
      Currency: currency,
      Option: [{ Name: 'NoReportData', Value: 'false' }],
    },
    Columns: {
      Column: keys.map(key => ({
        ColTitle: key,
        ColType: 'String',
        MetaData: [{ Name: 'ColKey', Value: key }],
      })),
    },
    Rows: { Row: rows },
  });

const invoiceRow = row({
  tx_date: { value: '2026-11-05' },
  txn_type: { value: 'Invoice', id: '130' },
  cust_name: { value: 'Ada Shop', id: '58' },
  name: { value: 'Ada Shop', id: '58' },
  memo: { value: 'Garden design' },
  account_name: { value: 'Accounts Receivable (A/R)', id: '84' },
  debt_amt: { value: '1234.50' },
});

/** A row of a payment that applies a credit to an invoice. It names no account. */
const link = (amount: string) =>
  row({
    tx_date: { value: '2026-11-05' },
    txn_type: { value: 'Payment', id: '74' },
    account_name: { value: '', id: '' },
    debt_amt: { value: amount },
  });

/** An answer over the size limit, with the notice the Developer FAQ names at its end. */
const cut = report([
  invoiceRow,
  {
    type: 'Data',
    ColData: [
      { value: 'Unable to display more data. Please reduce the date range.' },
    ],
  },
]);

const NOVEMBER = LedgerQuery.parse({ from: '2026-11-01', to: '2026-11-30' });

/** The page of ledger lines, or the error code, and what was sent. */
async function linesOf(
  query: LedgerQuery,
  ...replies: Parameters<typeof mockHttp>[0]
) {
  if (ledger === undefined) {
    throw new Error('The adapter has no ledger.');
  }
  const { http, sent } = mockHttp(replies);
  const page = await ledger.list(callContext(http), query);
  return { found: page.ok ? page.value : page.error.code, sent };
}

describe('QuickBooks ledger lines', () => {
  it('reads each posting of the General Ledger report, inside nested sections, as a ledger line', async () => {
    const { found } = await linesOf(
      NOVEMBER,
      report([section([section([invoiceRow])])]),
    );
    expect(found).toEqual({
      items: [
        {
          id: 'invoice:130:84:debit:123450:0',
          sourceType: 'invoice',
          sourceId: '130',
          date: '2026-11-05',
          accountId: '84',
          side: 'debit',
          amount: 123450,
          currency: 'USD',
          homeAmount: 123450,
          description: 'Garden design',
          contactId: 'customer:58',
          tracking: [],
        },
      ],
    });
  });

  // Shaped as the answer of a UK sandbox company with several currencies, 2026-12-23: the plain
  // columns hold the amount in the currency of the transaction.
  it('reads the amount in its currency and in the home currency', async () => {
    const keys: readonly Key[] = [...KEYS, ...HOME];
    const posting = (cells: Partial<Record<Key, Cell>>) =>
      row(
        {
          tx_date: { value: '2026-11-05' },
          txn_type: { value: 'Invoice', id: '130' },
          account_name: { value: 'Sales', id: '84' },
          ...cells,
        },
        keys,
      );
    const { found } = await linesOf(
      NOVEMBER,
      report(
        [
          posting({
            credit_amt: { value: '100.00' },
            credit_home_amt: { value: '80.00' },
            currency: { value: 'USD' },
          }),
          // An exchange gain names the currency of its transaction, but is a home amount only.
          posting({
            debt_home_amt: { value: '.01' },
            currency: { value: 'USD' },
          }),
          // A line of a stock adjustment names no currency.
          posting({
            debt_amt: { value: '5.00' },
            debt_home_amt: { value: '5.00' },
          }),
          posting({ currency: { value: 'GBP' } }),
        ],
        'GBP',
        keys,
      ),
    );
    expect(found).toMatchObject({
      items: [
        {
          id: 'invoice:130:84:credit:8000:0',
          side: 'credit',
          amount: 10_000,
          currency: 'USD',
          homeAmount: 8000,
        },
        { side: 'debit', amount: 1, currency: 'GBP', homeAmount: 1 },
        { side: 'debit', amount: 500, currency: 'GBP', homeAmount: 500 },
      ],
    });
    expect(found).toHaveProperty('items.length', 3);
  });

  it('refuses a line whose two amounts disagree or cannot be read', async () => {
    const keys: readonly Key[] = [...KEYS, ...HOME];
    const answers = [
      { credit_amt: '1.00', debt_home_amt: '1.00', currency: 'USD' },
      { debt_amt: '1.005', debt_home_amt: '1.00', currency: 'USD' },
      { debt_amt: '1.00', debt_home_amt: '1.005', currency: 'USD' },
      { debt_amt: '1.00', debt_home_amt: '1.00', currency: 'dollars' },
      { debt_amt: '1.00', currency: 'USD' },
    ].map(async values => {
      const cells = Object.fromEntries(
        Object.entries(values).map(([key, value]) => [key, { value }]),
      );
      const { found } = await linesOf(
        NOVEMBER,
        report(
          [
            row(
              {
                tx_date: { value: '2026-11-05' },
                txn_type: { value: 'Invoice', id: '130' },
                account_name: { value: 'Sales', id: '84' },
                ...cells,
              },
              keys,
            ),
          ],
          'GBP',
          keys,
        ),
      );
      return found;
    });
    expect(await Promise.all(answers)).toEqual(
      answers.map(() => 'response_invalid'),
    );
  });

  it('leaves out a row that links a credit to a charge, which has no account and no amount', async () => {
    const zero = await linesOf(NOVEMBER, report([invoiceRow, link('.00')]));
    const other = await linesOf(NOVEMBER, report([invoiceRow, link('.01')]));
    expect(zero.found).toMatchObject({ items: [{ sourceId: '130' }] });
    expect(zero.found).toHaveProperty('items.length', 1);
    expect(other.found).toBe('response_invalid');
  });

  it('asks for the whole range at once when the answer is whole', async () => {
    const query = LedgerQuery.parse({ from: '2026-10-15', to: '2026-11-20' });
    const { found, sent } = await linesOf(query, report([invoiceRow]));
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      method: 'GET',
      url: `${BASE}/reports/GeneralLedger`,
      query: {
        minorversion: '75',
        start_date: '2026-10-15',
        end_date: '2026-11-20',
        accounting_method: 'Accrual',
        columns: [...KEYS, ...HOME, ...TRACKED].join(','),
      },
    });
    expect(found).toMatchObject({ items: [{ sourceId: '130' }] });
    expect(found).not.toHaveProperty('nextCursor');
  });

  it('halves the window while the answer carries the notice of a cut, and goes on from there', async () => {
    const query = LedgerQuery.parse({ from: '2026-10-15', to: '2026-11-20' });
    const first = await linesOf(query, cut, cut, report([invoiceRow]));
    expect(
      first.sent.map(({ query: q }) => [q?.['start_date'], q?.['end_date']]),
    ).toEqual([
      ['2026-10-15', '2026-11-20'],
      ['2026-10-15', '2026-11-01'],
      ['2026-10-15', '2026-10-23'],
    ]);
    expect(first.found).toMatchObject({ items: [{ sourceId: '130' }] });
    const cursor =
      typeof first.found === 'string' ? '' : (first.found.nextCursor ?? '');
    const second = await linesOf({ ...query, cursor }, report([]));
    expect(second.sent[0]?.query).toMatchObject({
      start_date: '2026-10-24',
      end_date: '2026-11-10',
    });
    expect(second.found).toHaveProperty('nextCursor');
  });

  it('halves the window when the answer holds half the cells a report may have, notice or not', async () => {
    // 22,223 rows of 9 columns are 200,007 cells.
    const many = Array.from({ length: 22_223 }, () => ({ type: 'Data' }));
    const query = LedgerQuery.parse({ from: '2026-11-01', to: '2026-11-04' });
    const { found, sent } = await linesOf(query, report(many), report([]));
    expect(sent.map(({ query: q }) => q?.['end_date'])).toEqual([
      '2026-11-04',
      '2026-11-02',
    ]);
    expect(found).toMatchObject({ items: [] });
    expect(found).toHaveProperty('nextCursor');
  });

  it('refuses a day whose answer is still cut', async () => {
    const day = LedgerQuery.parse({ from: '2026-11-05', to: '2026-11-05' });
    const { found, sent } = await linesOf(day, cut);
    expect(found).toBe('response_invalid');
    expect(sent).toHaveLength(1);
  });

  it('asks only for the accounts named', async () => {
    const { sent } = await linesOf(
      { ...NOVEMBER, accountIds: [RemoteId.parse('84'), RemoteId.parse('35')] },
      report([]),
    );
    expect(sent[0]?.query).toMatchObject({ account: '84,35' });
    expect(sent[0]?.query).not.toHaveProperty('account', '');
  });

  it('reads a credit, a vendor named beside a customer, and an amount written without its leading zero', async () => {
    const { found } = await linesOf(
      NOVEMBER,
      report(
        [
          row({
            tx_date: { value: '2026-11-07' },
            txn_type: { value: 'Bill', id: '131' },
            cust_name: { value: 'Ada Shop', id: '58' },
            vend_name: { value: 'Bolt Supply', id: '41' },
            name: { value: 'Bolt Supply', id: '41' },
            account_name: { value: 'Accounts Payable (A/P)', id: '33' },
            credit_amt: { value: '.00' },
          }),
        ],
        'EUR',
      ),
    );
    expect(found).toMatchObject({
      items: [
        {
          sourceType: 'bill',
          side: 'credit',
          amount: 0,
          currency: 'EUR',
          contactId: 'vendor:41',
        },
      ],
    });
  });

  it('turns a negative debit into a credit', async () => {
    const { found } = await linesOf(
      NOVEMBER,
      report([
        row({
          tx_date: { value: '2026-11-08' },
          txn_type: { value: 'Journal Entry', id: '140' },
          account_name: { value: 'Office', id: '7' },
          debt_amt: { value: '-12.00' },
        }),
      ]),
    );
    expect(found).toMatchObject({
      items: [{ sourceType: 'journal_entry', side: 'credit', amount: 1200 }],
    });
  });

  it.each([
    ['Credit Memo', 'credit_note', '150'],
    ['Credit Note', 'credit_note', '150'],
    ['Payment', 'payment', '150'],
    ['Vendor Credit', 'vendor_credit', '150'],
    ['Supplier Credit', 'vendor_credit', '150'],
    ['Bill Payment (Check)', 'bill_payment', '150'],
    ['Bill Payment (Cheque)', 'bill_payment', '150'],
    ['Bill Payment (Credit Card)', 'bill_payment', '150'],
    ['Deposit', 'bank_transaction', 'deposit:150'],
    ['Check', 'bank_transaction', 'purchase:150'],
    ['Cheque', 'bank_transaction', 'purchase:150'],
    ['Cheque Expense', 'bank_transaction', 'purchase:150'],
    ['Expense', 'bank_transaction', 'purchase:150'],
    ['Cash Expense', 'bank_transaction', 'purchase:150'],
    ['Credit Card Expense', 'bank_transaction', 'purchase:150'],
    ['Credit Card Credit', 'bank_transaction', 'purchase:150'],
    ['Transfer', 'transfer', 'transfer:150'],
    ['Credit Card Payment', 'transfer', 'creditcardpayment:150'],
    ['Sales Receipt', 'bank_transaction', 'salesreceipt:150'],
    ['Refund', 'bank_transaction', 'refundreceipt:150'],
    ['Inventory Adjust', 'other', '150'],
  ])('names the source of a %s as %s', async (type, source, id) => {
    const { found } = await linesOf(
      NOVEMBER,
      report([
        row({
          tx_date: { value: '2026-11-09' },
          txn_type: { value: type, id: '150' },
          account_name: { value: 'Checking', id: '35' },
          debt_amt: { value: '5.00' },
        }),
      ]),
    );
    expect(found).toMatchObject({
      items: [{ sourceType: source, sourceId: id }],
    });
  });

  it('leaves out a row with neither a debit nor a credit', async () => {
    const { found } = await linesOf(
      NOVEMBER,
      report([
        row({
          tx_date: { value: '2026-11-10' },
          txn_type: { value: 'Inventory Adjust', id: '160' },
          account_name: { value: 'Inventory Asset', id: '81' },
        }),
      ]),
    );
    expect(found).toEqual({ items: [] });
  });

  it('gives two equal postings of one transaction to one account ids of their own', async () => {
    const { found } = await linesOf(
      NOVEMBER,
      report([invoiceRow, section([invoiceRow])]),
    );
    expect(found).toMatchObject({
      items: [
        { id: 'invoice:130:84:debit:123450:0' },
        { id: 'invoice:130:84:debit:123450:1' },
      ],
    });
  });

  it.each([
    ['an amount that is not a number', { debt_amt: { value: '12,00' } }],
    ['a row without its account', { account_name: { value: 'Office' } }],
    ['a row without its date', { tx_date: { value: '' } }],
    ['a row without its transaction', { txn_type: { value: 'Invoice' } }],
  ])('refuses a report with %s', async (_, cells) => {
    const { found } = await linesOf(
      NOVEMBER,
      report([
        row({
          tx_date: { value: '2026-11-05' },
          txn_type: { value: 'Invoice', id: '130' },
          account_name: { value: 'Sales', id: '1' },
          debt_amt: { value: '1.00' },
          ...cells,
        }),
      ]),
    );
    expect(found).toBe('response_invalid');
  });

  it('names the vendor of a row that names no customer, and reads a missing cell or value as empty', async () => {
    const short = row({
      tx_date: { value: '2026-11-07' },
      txn_type: { value: 'Bill', id: '140' },
      cust_name: { value: '', id: '' },
      vend_name: { value: 'Bolt Supply', id: '41' },
      account_name: { value: 'Office Supplies', id: '19' },
      debt_amt: { value: '15.00' },
    });
    const { found } = await linesOf(
      NOVEMBER,
      report([
        {
          ...short,
          ColData: [
            ...short.ColData.slice(0, 5),
            {},
            ...short.ColData.slice(6, 8),
          ],
        },
        { ...short, ColData: short.ColData.slice(0, 7) },
      ]),
    );
    expect(found).toMatchObject({
      items: [{ side: 'debit', amount: 1500, contactId: 'vendor:41' }],
    });
  });

  it('refuses a report with a row that is not an object, and an answer that is not a report, and passes on an error of the call', async () => {
    expect((await linesOf(NOVEMBER, report(['x']))).found).toBe(
      'response_invalid',
    );
    expect((await linesOf(NOVEMBER, reply({}, 500))).found).toBe('unavailable');
    expect((await linesOf(NOVEMBER, reply({}))).found).toBe('response_invalid');
  });

  it('answers a range that ends before it starts with an empty page, without a call', async () => {
    const query = LedgerQuery.parse({ from: '2026-11-30', to: '2026-11-01' });
    expect(await linesOf(query)).toStrictEqual({
      found: { items: [] },
      sent: [],
    });
  });

  it('refuses a report that lacks a column it asked for', async () => {
    const answer = report([invoiceRow]);
    const body = answer.bodyText.replace(
      '"MetaData":[{"Name":"ColKey","Value":"credit_amt"}]',
      '"MetaData":[]',
    );
    const { found } = await linesOf(NOVEMBER, { ...answer, bodyText: body });
    expect(found).toBe('response_invalid');
  });

  it('refuses a cursor it did not make, and one past the end of the range, and keeps a window inside the range', async () => {
    const made = await linesOf(
      LedgerQuery.parse({ from: '2026-10-01', to: '2026-11-30' }),
      cut,
      report([]),
    );
    const cursor =
      typeof made.found === 'string' ? undefined : made.found.nextCursor;
    const late = await linesOf(
      LedgerQuery.parse({ from: '2026-10-01', to: '2026-10-30', cursor }),
    );
    expect(late).toEqual({ found: 'cursor_expired', sent: [] });
    const shorter = await linesOf(
      LedgerQuery.parse({ from: '2026-10-01', to: '2026-11-10', cursor }),
      report([]),
    );
    expect(shorter.sent[0]?.query).toMatchObject({
      start_date: '2026-10-31',
      end_date: '2026-11-10',
    });
    const foreign = await linesOf({ ...NOVEMBER, cursor: 'abc' });
    expect(foreign.sent).toEqual([]);
    expect(typeof foreign.found).toBe('string');
  });

  it('reads the class and the location of a posting, in the column order the report chose', async () => {
    // Sandbox, 2026-12-21, both tracked: the report put the tracking columns before the amounts,
    // and a posting without a class or location has an empty cell with an empty id.
    const keys: readonly Key[] = [
      'tx_date',
      'txn_type',
      'name',
      'cust_name',
      'vend_name',
      'dept_name',
      'klass_name',
      'debt_amt',
      'credit_amt',
      'memo',
      'account_name',
    ];
    const posting = {
      tx_date: { value: '2026-11-09' },
      txn_type: { value: 'Journal Entry', id: '150' },
      account_name: { value: 'Office Supplies', id: '19' },
      debt_amt: { value: '12.34' },
    };
    const { found } = await linesOf(
      NOVEMBER,
      report(
        [
          row(
            {
              ...posting,
              klass_name: { value: 'Retail', id: '5000000000000123' },
              dept_name: { value: 'North', id: '2' },
            },
            keys,
          ),
          row(
            {
              ...posting,
              account_name: { value: 'Checking', id: '35' },
              debt_amt: { value: '' },
              credit_amt: { value: '12.34' },
              klass_name: { value: '', id: '' },
              dept_name: { value: '', id: '' },
            },
            keys,
          ),
        ],
        'USD',
        keys,
      ),
    );
    expect(found).toMatchObject({
      items: [
        {
          accountId: '19',
          amount: 1234,
          tracking: [
            { categoryId: 'class', optionId: 'class:5000000000000123' },
            { categoryId: 'department', optionId: 'department:2' },
          ],
        },
        { accountId: '35', side: 'credit', tracking: [] },
      ],
    });
  });

  it('reads the one tracking column a company that tracks only locations answers', async () => {
    // Sandbox, 2026-12-21: with only locations tracked, the report leaves out klass_name.
    const keys: readonly Key[] = [...KEYS, 'dept_name'];
    const { found } = await linesOf(
      NOVEMBER,
      report(
        [
          row(
            {
              tx_date: { value: '2026-11-05' },
              txn_type: { value: 'Invoice', id: '130' },
              account_name: { value: 'Accounts Receivable (A/R)', id: '84' },
              debt_amt: { value: '1.00' },
              dept_name: { value: 'North', id: '2' },
            },
            keys,
          ),
        ],
        'USD',
        keys,
      ),
    );
    expect(found).toMatchObject({
      items: [
        { tracking: [{ categoryId: 'department', optionId: 'department:2' }] },
      ],
    });
  });

  it('lists ledger lines, with their tracking read', () => {
    expect(capabilities.objects.ledger_line).toMatchObject({
      createModes: [],
      modifiedSince: 'none',
      optimisticConcurrency: false,
      fields: {
        id: { read: true },
        contactId: { read: true },
        tracking: { read: true, create: 'unsupported' },
      },
    });
  });
});
