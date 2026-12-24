import { LocalDate } from '@billfold/server';
import type { JsonValue } from '@billfold/server/connector';
import { describe, expect, it } from 'vitest';
import { adapterOf } from '../../../connectors/quickbooks/src/v3-75';
import { callContext, mockHttp, reply, SETTINGS } from './mock';

const BASE = 'https://sandbox-quickbooks.api.intuit.com/v3/company/4620816365';
const { reports } = adapterOf(SETTINGS);

const TITLES = [
  '',
  'Current',
  '1 - 30',
  '31 - 60',
  '61 - 90',
  '91 and Over',
  'Total',
];

/** An aged report as the sandbox sent it on 2026-12-20, with invented names, ids and amounts. */
const aging = (
  first: string,
  rows: readonly JsonValue[],
  titles: readonly string[] = TITLES,
) =>
  reply({
    Header: { ReportName: 'AgedReceivables', Currency: 'USD' },
    Columns: {
      Column: titles.map((title, index) => ({
        ColTitle: title,
        ColType: index === 0 ? first : 'Money',
      })),
    },
    Rows: { Row: rows },
  });

const cells = (id: string, amounts: readonly string[]) => [
  { value: `Contact ${id}`, id },
  ...amounts.map(value => ({ value })),
];

/** A contact at the top level: it has no type. */
const row = (id: string, ...amounts: readonly string[]) => ({
  ColData: cells(id, amounts),
});

/** A parent contact, with its own amounts in the header and its sub contacts inside. */
const parent = (
  id: string,
  own: readonly string[],
  children: Readonly<Record<string, readonly string[]>>,
) => ({
  type: 'Section',
  Header: {
    ColData: cells(id, own).map(cell => (cell.value === '' ? {} : cell)),
  },
  Rows: {
    Row: Object.entries(children).map(([child, amounts]) => ({
      type: 'Data',
      ColData: cells(child, amounts),
    })),
  },
  Summary: { ColData: [{ value: `Total Contact ${id}` }] },
});

const grand = (...amounts: readonly string[]) => ({
  type: 'Section',
  group: 'GrandTotal',
  Summary: {
    ColData: [{ value: 'TOTAL' }, ...amounts.map(value => ({ value }))],
  },
});

const EMPTY = ['', '', '', '', '', ''];

async function receivablesOf(...replies: Parameters<typeof mockHttp>[0]) {
  const { http, sent } = mockHttp(replies);
  const found = await reports?.aged_receivables?.(callContext(http), {
    kind: 'aged_receivables',
    asOf: LocalDate.parse('2026-11-15'),
  });
  return { found: found?.ok === true ? found.value : found?.error.code, sent };
}

async function payablesOf(...replies: Parameters<typeof mockHttp>[0]) {
  const { http, sent } = mockHttp(replies);
  const found = await reports?.aged_payables?.(callContext(http), {
    kind: 'aged_payables',
    asOf: LocalDate.parse('2026-11-15'),
  });
  return { found: found?.ok === true ? found.value : found?.error.code, sent };
}

describe('QuickBooks aged reports', () => {
  it('reads each customer with one amount for each bucket, sub customers too, for the day asked', async () => {
    const { found, sent } = await receivablesOf(
      aging('Customer', [
        row('7', '', '', '387.00', '', '', '387.00'),
        parent('9', EMPTY, {
          12: ['20.00', '.50', '', '', '-.01', '20.49'],
        }),
        grand('20.00', '.50', '387.00', '', '-.01', '407.49'),
      ]),
    );
    expect(found).toEqual({
      contacts: [
        { contactId: 'customer:7', amounts: [0, 0, 38700, 0, 0] },
        { contactId: 'customer:9', amounts: [0, 0, 0, 0, 0] },
        { contactId: 'customer:12', amounts: [2000, 50, 0, 0, -1] },
      ],
    });
    expect(sent[0]).toMatchObject({
      method: 'GET',
      url: `${BASE}/reports/AgedReceivables`,
      operation: 'report.aged_receivables',
      query: {
        minorversion: '75',
        report_date: '2026-11-15',
        aging_method: 'Report_Date',
      },
    });
  });

  it('reads each vendor for payables', async () => {
    const { found, sent } = await payablesOf(
      aging('Vendor', [
        row('58', '', '785.00', '', '', '', '785.00'),
        grand('', '785.00', '', '', '', '785.00'),
      ]),
    );
    expect(found).toEqual({
      contacts: [{ contactId: 'vendor:58', amounts: [0, 78500, 0, 0, 0] }],
    });
    expect(sent[0]).toMatchObject({
      url: `${BASE}/reports/AgedPayables`,
      operation: 'report.aged_payables',
      query: { report_date: '2026-11-15', aging_method: 'Report_Date' },
    });
  });

  it('counts the own amounts of a parent contact', async () => {
    const { found } = await receivablesOf(
      aging('Customer', [
        parent('9', ['10.00', '', '', '', '', '10.00'], {
          12: ['5.00', '', '', '', '', '5.00'],
        }),
        grand('15.00', '', '', '', '', '15.00'),
      ]),
    );
    expect(found).toEqual({
      contacts: [
        { contactId: 'customer:9', amounts: [1000, 0, 0, 0, 0] },
        { contactId: 'customer:12', amounts: [500, 0, 0, 0, 0] },
      ],
    });
  });

  it('gives no contacts when nothing is owed', async () => {
    const { found } = await receivablesOf(aging('Customer', []));
    expect(found).toEqual({ contacts: [] });
  });

  it('refuses other buckets, or the contacts of the other side', async () => {
    const rows = [grand('', '', '', '', '', '')];
    const other = TITLES.with(2, '1 - 15');
    const fewer = TITLES.toSpliced(4, 1);
    expect((await receivablesOf(aging('Customer', rows, other))).found).toBe(
      'response_invalid',
    );
    expect((await receivablesOf(aging('Customer', rows, fewer))).found).toBe(
      'response_invalid',
    );
    expect((await receivablesOf(aging('Vendor', rows))).found).toBe(
      'response_invalid',
    );
    expect((await payablesOf(aging('Customer', rows))).found).toBe(
      'response_invalid',
    );
  });

  it('refuses a row that does not add up to its total, or rows that do not add up to the grand total', async () => {
    const wrongRow = aging('Customer', [
      row('7', '1.00', '', '', '', '', '2.00'),
      grand('1.00', '', '', '', '', '2.00'),
    ]);
    const cut = aging('Customer', [
      row('7', '1.00', '', '', '', '', '1.00'),
      grand('3.00', '', '', '', '', '3.00'),
    ]);
    const noGrand = aging('Customer', [
      row('7', '1.00', '', '', '', '', '1.00'),
    ]);
    expect((await receivablesOf(wrongRow)).found).toBe('response_invalid');
    expect((await receivablesOf(cut)).found).toBe('response_invalid');
    expect((await receivablesOf(noGrand)).found).toBe('response_invalid');
  });

  it('refuses an amount it cannot read, a row with no contact, or a row with too few cells', async () => {
    const unreadable = aging('Customer', [
      row('7', 'lots', '', '', '', '', '1.00'),
      grand('', '', '', '', '', '1.00'),
    ]);
    const nobody = aging('Customer', [
      {
        ColData: [
          { value: 'Somebody' },
          { value: '1.00' },
          ...EMPTY.slice(1).map(value => ({ value })),
        ],
      },
      grand('1.00', '', '', '', '', '1.00'),
    ]);
    const short = aging('Customer', [
      row('7', '1.00', ''),
      grand('1.00', '', '', '', '', '1.00'),
    ]);
    expect((await receivablesOf(unreadable)).found).toBe('response_invalid');
    expect((await receivablesOf(nobody)).found).toBe('response_invalid');
    expect((await receivablesOf(short)).found).toBe('response_invalid');
  });

  it('passes on a failed call', async () => {
    expect((await receivablesOf(reply({}, 503))).found).toBe('unavailable');
  });
});
