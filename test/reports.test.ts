import { LocalDate } from '@billfold/server';
import type { JsonValue } from '@billfold/server/connector';
import { describe, expect, it } from 'vitest';
import { adapterOf } from '../src/v3-75';
import { callContext, mockHttp, reply } from './mock';
import { SETTINGS } from './mock';

const BASE = 'https://sandbox-quickbooks.api.intuit.com/v3/company/4620816365';
const { reports, capabilities } = adapterOf(SETTINGS);

type Cell = { readonly value: string; readonly id?: string };

const account = (id: string): Cell => ({ value: `Account ${id}`, id });

/** A report as the sandbox sent it on 2026-12-19, with invented names, ids and amounts. */
const report = (
  name: string,
  columns: readonly string[],
  rows: readonly JsonValue[],
  currency = 'USD',
) =>
  reply({
    Header: { ReportName: name, Currency: currency },
    Columns: {
      Column: columns.map(type => ({ ColTitle: '', ColType: type })),
    },
    Rows: { Row: rows },
  });

/** A trial balance row: account, debit, credit. It has no type. */
const trialRow = (id: string, debit: string, credit: string) => ({
  ColData: [account(id), { value: debit }, { value: credit }],
});

const data = (id: string, amount: string) => ({
  type: 'Data',
  ColData: [account(id), { value: amount }],
});

/** A section of a parent account, with its own amount in the header. */
const parent = (id: string, amount: string, rows: readonly JsonValue[]) => ({
  type: 'Section',
  Header: { ColData: [account(id), { value: amount }] },
  Rows: { Row: rows },
  Summary: { ColData: [{ value: `Total for Account ${id}` }, { value: '' }] },
});

const group = (name: string, rows: readonly JsonValue[]) => ({
  type: 'Section',
  group: name,
  Header: { ColData: [{ value: name }, { value: '' }] },
  Rows: { Row: rows },
  Summary: { ColData: [{ value: `Total ${name}` }, { value: '' }] },
});

/** A group that only sums, such as GrossProfit. */
const total = (name: string, amount: string) => ({
  type: 'Section',
  group: name,
  Summary: { ColData: [{ value: name }, { value: amount }] },
});

const trial = (rows: readonly JsonValue[], currency?: string) =>
  report('TrialBalance', ['Account', 'Money', 'Money'], rows, currency);
const statement = (name: string, rows: readonly JsonValue[]) =>
  report(name, ['Account', 'Money'], rows);

const day = (text: string): LocalDate => LocalDate.parse(text);
const accrual = { basis: 'accrual' } as const;

function handlers() {
  if (reports === undefined) {
    throw new Error('The adapter reads no reports.');
  }
  return reports;
}

async function trialOf(
  basis: 'accrual' | 'cash',
  ...replies: Parameters<typeof mockHttp>[0]
) {
  const { trial_balance: read } = handlers();
  const { http, sent } = mockHttp(replies);
  const found = await read?.(callContext(http), {
    kind: 'trial_balance',
    asOf: day('2026-11-30'),
    fiscalYearStart: day('2026-01-01'),
    basis,
  });
  return { found: found?.ok === true ? found.value : found?.error.code, sent };
}

async function profitOf(...replies: Parameters<typeof mockHttp>[0]) {
  const { profit_and_loss: read } = handlers();
  const { http, sent } = mockHttp(replies);
  const found = await read?.(callContext(http), {
    kind: 'profit_and_loss',
    from: day('2026-01-01'),
    to: day('2026-11-30'),
    ...accrual,
  });
  return { found: found?.ok === true ? found.value : found?.error.code, sent };
}

async function sheetOf(
  fiscalYearStart: string,
  ...replies: Parameters<typeof mockHttp>[0]
) {
  const { balance_sheet: read } = handlers();
  const { http, sent } = mockHttp(replies);
  const found = await read?.(callContext(http), {
    kind: 'balance_sheet',
    asOf: day('2026-11-30'),
    fiscalYearStart: day(fiscalYearStart),
    ...accrual,
  });
  return { found: found?.ok === true ? found.value : found?.error.code, sent };
}

const retained = (ids: readonly string[]) =>
  reply({
    QueryResponse: {
      Account: ids.map(id => ({
        Id: id,
        SyncToken: '0',
        Name: 'Retained Earnings',
        Active: true,
        AccountType: 'Equity',
        AccountSubType: 'RetainedEarnings',
        MetaData: {
          CreateTime: '2026-01-01T00:00:00-08:00',
          LastUpdatedTime: '2026-01-01T00:00:00-08:00',
        },
      })),
    },
  });

/** The replies after a trial balance when no earlier year earned anything. */
const unclosed = () => [retained(['34']), statement('ProfitAndLoss', [])];

const sheet = statement('BalanceSheet', [
  group('TotalAssets', [group('BankAccounts', [data('35', '1250.00')])]),
  group('TotalLiabilitiesAndEquity', [
    group('Liabilities', [data('33', '400.00')]),
    group('Equity', [
      data('34', '150.00'),
      data('60', '-.50'),
      {
        type: 'Data',
        group: 'NetIncome',
        ColData: [{ value: 'Net Income' }, { value: '700.50' }],
      },
    ]),
  ]),
]);

describe('QuickBooks reports', () => {
  it('reads the trial balance as debit less credit, and leaves out the total', async () => {
    const { found, sent } = await trialOf(
      'accrual',
      trial([
        trialRow('35', '1250.00', ''),
        trialRow('33', '', '400.00'),
        trialRow('84', '.5', ''),
        { type: 'Section', group: 'GrandTotal', Summary: { ColData: [] } },
      ]),
      ...unclosed(),
    );
    expect(found).toEqual({
      balances: [
        { accountId: '35', balance: 125000 },
        { accountId: '33', balance: -40000 },
        { accountId: '84', balance: 50 },
      ],
    });
    expect(sent[0]).toMatchObject({
      method: 'GET',
      url: `${BASE}/reports/TrialBalance`,
      operation: 'report.trial_balance',
      query: {
        minorversion: '75',
        start_date: '1900-01-01',
        end_date: '2026-11-30',
        accounting_method: 'Accrual',
      },
    });
  });

  it('asks for the cash basis by name', async () => {
    const { sent } = await trialOf('cash', trial([]), ...unclosed());
    expect(sent[0]?.query).toMatchObject({ accounting_method: 'Cash' });
    expect(sent[2]?.query).toMatchObject({ accounting_method: 'Cash' });
  });

  it('moves the net income of earlier years out of retained earnings and back to its accounts', async () => {
    const earlier = statement('ProfitAndLoss', [
      group('Income', [data('41', '120.00')]),
      group('Expenses', [data('60', '20.00')]),
    ]);
    const { found, sent } = await trialOf(
      'accrual',
      trial([
        trialRow('35', '1250.00', ''),
        trialRow('34', '', '150.00'),
        trialRow('60', '5.00', ''),
      ]),
      retained(['34']),
      earlier,
    );
    expect(found).toEqual({
      balances: [
        { accountId: '35', balance: 125000 },
        { accountId: '34', balance: -5000 },
        { accountId: '60', balance: 2500 },
        { accountId: '41', balance: -12000 },
      ],
    });
    expect(sent.map(({ url, operation }) => [url, operation])).toEqual([
      [`${BASE}/reports/TrialBalance`, 'report.trial_balance'],
      [`${BASE}/query`, 'report.trial_balance'],
      [`${BASE}/reports/ProfitAndLoss`, 'report.trial_balance'],
    ]);
    expect(sent[2]?.query).toMatchObject({
      start_date: '1900-01-01',
      end_date: '2025-12-31',
      accounting_method: 'Accrual',
    });
    const emptied = await trialOf(
      'accrual',
      trial([trialRow('34', '', '100.00')]),
      retained(['34']),
      earlier,
    );
    expect(emptied.found).toEqual({
      balances: [
        { accountId: '41', balance: -12000 },
        { accountId: '60', balance: 2000 },
      ],
    });
    const unshown = await trialOf(
      'accrual',
      trial([]),
      retained(['34']),
      earlier,
    );
    expect(unshown.found).toEqual({
      balances: [
        { accountId: '41', balance: -12000 },
        { accountId: '60', balance: 2000 },
        { accountId: '34', balance: 10000 },
      ],
    });
  });

  it('refuses a trial balance whose sums are too large to be exact', async () => {
    const { found } = await trialOf(
      'accrual',
      trial([trialRow('60', '90071992547409.91', '')]),
      retained(['34']),
      statement('ProfitAndLoss', [group('Expenses', [data('60', '1.00')])]),
    );
    expect(found).toBe('response_invalid');
  });

  it('passes on a failed call or a missing retained earnings account for the trial balance', async () => {
    expect((await trialOf('accrual', reply({}, 503))).found).toBe(
      'unavailable',
    );
    expect((await trialOf('accrual', trial([]), retained([]))).found).toBe(
      'response_invalid',
    );
    expect(
      (await trialOf('accrual', trial([]), retained(['34']), reply({}, 503)))
        .found,
    ).toBe('unavailable');
  });

  it('refuses a report whose amounts it cannot read', async () => {
    expect(
      (await trialOf('accrual', trial([trialRow('35', 'ten', '')]))).found,
    ).toBe('response_invalid');
    expect(
      (await trialOf('accrual', trial([trialRow('35', '1.00', '')], 'XXQ')))
        .found,
    ).toBe('response_invalid');
  });

  it('refuses a report with a row that is not a row, or an account id too long to hold', async () => {
    expect((await trialOf('accrual', trial(['row']))).found).toBe(
      'response_invalid',
    );
    expect(
      (await profitOf(statement('ProfitAndLoss', [group('Income', [5])])))
        .found,
    ).toBe('response_invalid');
    expect((await profitOf(statement('ProfitAndLoss', ['row']))).found).toBe(
      'response_invalid',
    );
    expect(
      (await trialOf('accrual', trial([trialRow('9'.repeat(257), '1.00', '')])))
        .found,
    ).toBe('response_invalid');
  });

  it('signs the profit and loss by its groups, and counts the own amount of a parent account', async () => {
    const { found, sent } = await profitOf(
      statement('ProfitAndLoss', [
        group('Income', [
          parent('40', '100.00', [
            data('41', '900.00'),
            parent('42', '', [data('43', '50.00')]),
          ]),
        ]),
        group('COGS', [data('50', '200.00')]),
        total('GrossProfit', '850.00'),
        group('Expenses', [
          data('60', '300.00'),
          data('61', '-20.00'),
          { type: 'Data', ColData: [] },
          // A row that names no account counts for nothing.
          { type: 'Data', ColData: [{ value: 'Note' }, { value: '7.00' }] },
          total('Subtotal', '280.00'),
        ]),
        group('OtherIncome', [data('70', '10.00')]),
        group('OtherExpenses', [data('80', '5.00')]),
        total('NetIncome', '575.00'),
      ]),
    );
    expect(found).toEqual({
      balances: [
        { accountId: '40', balance: -10000 },
        { accountId: '41', balance: -90000 },
        { accountId: '43', balance: -5000 },
        { accountId: '50', balance: 20000 },
        { accountId: '60', balance: 30000 },
        { accountId: '61', balance: -2000 },
        { accountId: '70', balance: -1000 },
        { accountId: '80', balance: 500 },
      ],
    });
    expect(sent[0]).toMatchObject({
      url: `${BASE}/reports/ProfitAndLoss`,
      operation: 'report.profit_and_loss',
      query: {
        start_date: '2026-01-01',
        end_date: '2026-11-30',
        accounting_method: 'Accrual',
      },
    });
  });

  it('refuses a group it does not know, or no group, that holds accounts', async () => {
    const { found } = await profitOf(
      statement('ProfitAndLoss', [group('Revenue', [data('41', '900.00')])]),
    );
    expect(found).toBe('response_invalid');
    const untold = await profitOf(
      statement('ProfitAndLoss', [
        { type: 'Section', Rows: { Row: [data('41', '900.00')] } },
      ]),
    );
    expect(untold.found).toBe('response_invalid');
  });

  it('splits the net income of earlier years out of retained earnings on the balance sheet', async () => {
    const { found, sent } = await sheetOf(
      '2026-01-01',
      sheet,
      retained(['34']),
      statement('ProfitAndLoss', [
        group('Income', [data('41', '120.00')]),
        group('Expenses', [data('60', '20.00')]),
      ]),
    );
    expect(found).toEqual({
      balances: [
        { accountId: '35', balance: 125000 },
        { accountId: '33', balance: -40000 },
        { accountId: '60', balance: 50 },
        { accountId: '34', balance: -5000 },
      ],
      retainedEarnings: 10000,
      currentYearEarnings: 70050,
    });
    expect(sent.map(({ url, operation }) => [url, operation])).toEqual([
      [`${BASE}/reports/BalanceSheet`, 'report.balance_sheet'],
      [`${BASE}/query`, 'report.balance_sheet'],
      [`${BASE}/reports/ProfitAndLoss`, 'report.balance_sheet'],
    ]);
    expect(sent[0]?.query).toMatchObject({
      start_date: '1900-01-01',
      end_date: '2026-11-30',
      accounting_method: 'Accrual',
    });
    expect(sent[1]?.query).toMatchObject({
      query: "select * from Account where AccountSubType = 'RetainedEarnings'",
    });
    expect(sent[2]?.query).toMatchObject({
      start_date: '1900-01-01',
      end_date: '2025-12-31',
      accounting_method: 'Accrual',
    });
  });

  // Shaped as the balance sheet of a UK sandbox company with an account of every type, 2026-12-23.
  it('signs the groups of a UK balance sheet, where only the fixed and other assets are in TotalAssets', async () => {
    const { found } = await sheetOf(
      '2026-01-01',
      statement('BalanceSheet', [
        group('TotalAssets', [
          group('FixedAssets', [data('3', '10.00')]),
          group('OtherAssets', [data('4', '1.00')]),
        ]),
        group('BankAccounts', [data('35', '20.00')]),
        group('AR', [data('70', '30.00')]),
        group('OtherCurrentAssets', [data('65', '40.00')]),
        group('totCurAsset', []),
        group('CurrentLiabilities', [
          group('AP', [data('71', '5.00')]),
          group('CreditCards', [data('57', '6.00')]),
        ]),
        group('NetCurrentAssets', []),
        group('LongTermLiabilities', [data('63', '7.00')]),
        group('Equity', [data('55', '83.00')]),
      ]),
      ...unclosed(),
    );
    expect(found).toMatchObject({
      balances: [
        { accountId: '3', balance: 1000 },
        { accountId: '4', balance: 100 },
        { accountId: '35', balance: 2000 },
        { accountId: '70', balance: 3000 },
        { accountId: '65', balance: 4000 },
        { accountId: '71', balance: -500 },
        { accountId: '57', balance: -600 },
        { accountId: '63', balance: -700 },
        { accountId: '55', balance: -8300 },
      ],
    });
  });

  it('leaves retained earnings out when they come to nothing', async () => {
    const { found } = await sheetOf(
      '2026-01-01',
      sheet,
      retained(['34']),
      statement('ProfitAndLoss', [group('Income', [data('41', '150.00')])]),
    );
    expect(found).toMatchObject({ retainedEarnings: 15000 });
    expect(
      typeof found === 'object' &&
        found.balances.some(({ accountId }) => accountId === '34'),
    ).toBe(false);
  });

  it('leaves out retained earnings that the balance sheet does not show and no earlier year earned', async () => {
    const { found } = await sheetOf(
      '2026-01-01',
      sheet,
      retained(['99']),
      statement('ProfitAndLoss', []),
    );
    expect(found).toMatchObject({ retainedEarnings: 0 });
    expect(
      typeof found === 'object' &&
        found.balances.some(({ accountId }) => accountId === '99'),
    ).toBe(false);
  });

  it('refuses a balance sheet whose sums are too large to be exact', async () => {
    const { found } = await sheetOf(
      '2026-01-01',
      sheet,
      retained(['34']),
      statement('ProfitAndLoss', [
        group('Expenses', [data('60', '90071992547409.91')]),
      ]),
    );
    expect(found).toBe('response_invalid');
  });

  it('refuses a balance sheet whose net income it cannot read', async () => {
    const { found } = await sheetOf(
      '2026-01-01',
      statement('BalanceSheet', [
        group('Equity', [
          {
            type: 'Data',
            group: 'NetIncome',
            ColData: [{ value: 'Net Income' }, { value: 'n/a' }],
          },
        ]),
      ]),
      retained(['34']),
      statement('ProfitAndLoss', []),
    );
    expect(found).toBe('response_invalid');
  });

  it('refuses a balance sheet of a company with no retained earnings account', async () => {
    const { found } = await sheetOf('2026-01-01', sheet, retained([]));
    expect(found).toBe('response_invalid');
  });

  it('passes on a failed call', async () => {
    expect((await sheetOf('2026-01-01', reply({}, 503))).found).toBe(
      'unavailable',
    );
    expect((await sheetOf('2026-01-01', sheet, reply({}, 503))).found).toBe(
      'unavailable',
    );
    expect(
      (await sheetOf('2026-01-01', sheet, retained(['34']), reply({}, 503)))
        .found,
    ).toBe('unavailable');
  });

  it('lists the cash basis for the reports it reads, and only the accrual basis for the rest', () => {
    expect(capabilities.reports).toMatchObject({
      trial_balance: { basis: ['accrual', 'cash'] },
      profit_and_loss: { basis: ['accrual', 'cash'] },
      balance_sheet: { basis: ['accrual', 'cash'] },
      general_ledger: { basis: ['accrual'] },
      aged_receivables: { basis: ['accrual'] },
      aged_payables: { basis: ['accrual'] },
    });
  });
});
