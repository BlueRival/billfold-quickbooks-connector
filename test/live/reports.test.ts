// Compares the reports that a QuickBooks Online sandbox company gives with the reports core
// computes from the same company's journal lines. Only reads.

import { LocalDate } from '@billfold/server';
import type {
  AgedReport,
  BalanceSheet,
  Connection,
  ProfitAndLoss,
  StatementRow,
  TrialBalance,
} from '@billfold/server';
import { ok } from '@billfold/server/connector';
import type { Adapter, Connector } from '@billfold/server/connector';
import { beforeAll, describe, expect, test } from 'vitest';
import { quickbooks } from '../../src/index';
import { Env, open } from './open';

function withoutReports(adapter: Adapter): Adapter {
  const { reports, ...rest } = adapter;
  return reports === undefined ? adapter : rest;
}

// The same connector, made to compute every report in core.
const computing: Connector = {
  ...quickbooks,
  configure: options => {
    const configured = quickbooks.configure(options);
    if (!configured.ok) {
      return configured;
    }
    const [first, ...others] = configured.value.adapters;
    return ok({
      ...configured.value,
      adapters: [withoutReports(first), ...others.map(withoutReports)],
    });
  },
};

// An account the report does not list has a balance of zero.
const nonZero = (pairs: readonly (readonly [string, number])[]) =>
  Object.fromEntries(pairs.filter(([, amount]) => amount !== 0));

const trialAmounts = ({ lines }: TrialBalance) =>
  nonZero(
    lines.map(
      line => [line.accountId ?? '', line.debit - line.credit] as const,
    ),
  );

const statementAmounts = (rows: readonly StatementRow[]) =>
  nonZero(
    rows
      .filter(row => row.kind === 'account')
      .map(row => [row.accountId ?? row.section, row.amounts[0] ?? 0] as const),
  );

const sheetTotals = (sheet: BalanceSheet) => ({
  assets: sheet.totalAssets,
  liabilities: sheet.totalLiabilities,
  equity: sheet.totalEquity,
});

const profitTotals = (profit: ProfitAndLoss) => profit.netIncome;

const DAYS = ['2025-12-31', '2026-12-31'].map(day => LocalDate.parse(day));
const YEARS = [
  ['2025-01-01', '2025-12-31'],
  ['2026-01-01', '2026-12-31'],
].map(([from, to]) => ({
  from: LocalDate.parse(from),
  to: LocalDate.parse(to),
}));

const agedContacts = ({ contacts }: AgedReport, leftOut: ReadonlySet<string>) =>
  contacts
    .filter(({ contactId = '' }) => !leftOut.has(contactId))
    .map(({ contactId, amounts }) => [contactId, amounts]);

// QuickBooks counts the open part of a journal entry that names a contact, and core computes from
// documents only. So the two agree on the contacts that no journal entry names.
async function contactsInJournals(
  connection: Connection,
): Promise<ReadonlySet<string>> {
  const named = new Set<string>();
  for await (const entry of connection.journalEntries.all()) {
    if (!entry.ok) {
      throw new Error('the journal entries could not be read');
    }
    entry.value.lines.forEach(({ contactId }) => {
      if (contactId !== undefined) {
        named.add(contactId);
      }
    });
  }
  return named;
}

// Today in the company's time zone, the one day core can age the open documents for.
async function companyToday(connection: Connection): Promise<LocalDate> {
  const company = await connection.company.get();
  if (!company.ok) {
    throw new Error('the company could not be read');
  }
  return LocalDate.parse(
    new Intl.DateTimeFormat('en-CA', {
      timeZone: company.value.timeZone ?? 'UTC',
    }).format(new Date()),
  );
}

const AGED = ['agedReceivables', 'agedPayables'] as const;

describe('a QuickBooks Online sandbox company', () => {
  let native: Connection;
  let computed: Connection;

  beforeAll(async () => {
    const env = Env.parse(process.env);
    native = await open(env);
    computed = await open(env, computing);
  });

  test.each(DAYS)(
    'gives the trial balance core computes, at %s',
    async asOf => {
      const request = { asOf, basis: 'accrual' } as const;
      const read = await native.reports.trialBalance(request);
      const made = await computed.reports.trialBalance(request);
      if (!read.ok || !made.ok) {
        throw new Error('a trial balance failed');
      }
      expect(trialAmounts(read.value)).toEqual(trialAmounts(made.value));
    },
  );

  test.each(YEARS)(
    'gives the profit and loss core computes, from $from to $to',
    async period => {
      const request = { ...period, basis: 'accrual' } as const;
      const read = await native.reports.profitAndLoss(request);
      const made = await computed.reports.profitAndLoss(request);
      if (!read.ok || !made.ok) {
        throw new Error('a profit and loss failed');
      }
      expect(statementAmounts(read.value.rows)).toEqual(
        statementAmounts(made.value.rows),
      );
      expect(profitTotals(read.value)).toEqual(profitTotals(made.value));
    },
  );

  test.each(DAYS)(
    'gives the balance sheet core computes, at %s',
    async asOf => {
      const request = { asOf, basis: 'accrual' } as const;
      const read = await native.reports.balanceSheet(request);
      const made = await computed.reports.balanceSheet(request);
      if (!read.ok || !made.ok) {
        throw new Error('a balance sheet failed');
      }
      expect(statementAmounts(read.value.rows)).toEqual(
        statementAmounts(made.value.rows),
      );
      expect(sheetTotals(read.value)).toEqual(sheetTotals(made.value));
    },
  );

  test.each(AGED)('gives the %s core computes, today', async report => {
    const request = { asOf: await companyToday(native) };
    const read = await native.reports[report](request);
    const made = await computed.reports[report](request);
    if (!read.ok || !made.ok) {
      throw new Error('an aged report failed');
    }
    const inJournals = await contactsInJournals(native);
    const compared = agedContacts(read.value, inJournals);
    expect(compared).not.toEqual([]);
    expect(compared).toEqual(agedContacts(made.value, inJournals));
  });
});
