// Maps the Trial Balance, Profit and Loss and Balance Sheet reports to the balance of each account.
// Written from https://developer.intuit.com/app/developer/qbo/docs/api/accounting/report-entities/trialbalance,
// https://developer.intuit.com/app/developer/qbo/docs/api/accounting/report-entities/profitandloss and
// https://developer.intuit.com/app/developer/qbo/docs/api/accounting/report-entities/balancesheet,
// and settled in the sandbox on 2026-12-20:
// - the trial balance is a flat list of rows with no type, each with the account (its id in the
//   first cell), the debit and the credit, then a GrandTotal section that only sums;
// - a statement holds one section per group: Income, COGS, Expenses, OtherIncome and OtherExpenses
//   on the profit and loss, TotalAssets and TotalLiabilitiesAndEquity on the balance sheet. Groups
//   that only sum, such as GrossProfit and NetIncome, hold no rows;
// - a UK balance sheet has more groups at the top: TotalAssets holds the fixed and the other assets
//   only, next to BankAccounts, AR, OtherCurrentAssets, CurrentLiabilities, LongTermLiabilities and
//   Equity (UK sandbox company with an account of every type, 2026-12-23). A Canadian one has the
//   two groups of a US one;
// - an account is a Data row whose first cell carries its id. A parent account is a section whose
//   header carries its id and its own amount, empty when it has none, with its sub accounts inside;
// - a statement shows amounts as it reads: income, liabilities and equity are positive for a credit;
// - the balance sheet shows the net income of the year so far as a Data row of group NetIncome, with
//   no id, positive for a profit;

import type { CurrencyCode } from '@billfold/server';
import { NativeBalances } from '@billfold/server/connector';
import { currencyOf, minorOf } from './amounts';
import { ReportRow } from '../vendor/report';
import type { Report } from '../vendor/report';

type Sign = 1 | -1;
type Signs = Readonly<Partial<Record<string, Sign>>>;

/** How each group of the profit and loss shows a debit balance. */
export const PROFIT_AND_LOSS: Signs = {
  Income: -1,
  COGS: 1,
  Expenses: 1,
  OtherIncome: -1,
  OtherExpenses: 1,
};

/** How each group of the balance sheet shows a debit balance. */
export const BALANCE_SHEET: Signs = {
  TotalAssets: 1,
  TotalLiabilitiesAndEquity: -1,
  // The UK layout.
  BankAccounts: 1,
  AR: 1,
  OtherCurrentAssets: 1,
  CurrentLiabilities: -1,
  LongTermLiabilities: -1,
  Equity: -1,
};

interface Draft {
  readonly accountId: string;
  readonly balance: number;
}

/** The balances of a statement, and the net income it shows apart, positive for a profit. */
export interface Statement extends NativeBalances {
  readonly earnings: number;
}

/** A row inside a group of a statement, with the group it is in. */
interface Placed {
  readonly group: string;
  readonly row: ReportRow;
}

/** The rows of a report at the top level, or nothing when one is not a row. */
function topRows(report: Report): readonly ReportRow[] | undefined {
  const rows = report.Rows.Row.map(row => ReportRow.safeParse(row).data);
  const parsed = rows.flatMap(row => (row === undefined ? [] : [row]));
  return parsed.length === rows.length ? parsed : undefined;
}

/** Every row inside the groups of a statement, in the order it shows them. */
function placedRows(report: Report): readonly Placed[] | undefined {
  const tops = topRows(report);
  if (tops === undefined) {
    return undefined;
  }
  const found: Placed[] = [];
  for (const top of tops) {
    const group = top.group ?? '';
    const stack = top.Rows.Row.toReversed();
    for (let next = stack.pop(); next !== undefined; next = stack.pop()) {
      const row = ReportRow.safeParse(next);
      if (!row.success) {
        return undefined;
      }
      found.push({ group, row: row.data });
      stack.push(...row.data.Rows.Row.toReversed());
    }
  }
  return found;
}

const branded = (drafts: readonly Draft[]): NativeBalances | undefined =>
  NativeBalances.safeParse({ balances: drafts }).data;

type Cells = ReportRow['ColData'];

const idAt = (cells: Cells, index: number): string => cells[index]?.id ?? '';
const textAt = (cells: Cells, index: number): string =>
  cells[index]?.value ?? '';

/** The balance a row of a trial balance shows, nothing when it names no account, or `invalid`. */
function shownBy(
  cells: Cells,
  currency: CurrencyCode,
): Draft | 'invalid' | undefined {
  const accountId = idAt(cells, 0);
  const owed = minorOf(textAt(cells, 1), currency);
  const owing = minorOf(textAt(cells, 2), currency);
  if (!owed.ok || !owing.ok) {
    return 'invalid';
  }
  return accountId === ''
    ? undefined
    : { accountId, balance: owed.value - owing.value };
}

/** The balance of each account on a trial balance, or nothing when it cannot be read in full. */
export function trialBalancesOf(report: Report): NativeBalances | undefined {
  const currency = currencyOf(report);
  const rows = topRows(report);
  if (currency === undefined || rows === undefined) {
    return undefined;
  }
  const shown = rows.map(row => shownBy(row.ColData, currency));
  return shown.includes('invalid')
    ? undefined
    : branded(
        shown.flatMap(draft =>
          draft === undefined || draft === 'invalid' ? [] : [draft],
        ),
      );
}

/** What one row of a statement says: the balance of an account, the net income, or nothing. */
type Said =
  | { readonly kind: 'balance'; readonly draft: Draft }
  | { readonly kind: 'earnings'; readonly amount: number }
  | { readonly kind: 'nothing' }
  | { readonly kind: 'invalid' };

const NOTHING: Said = { kind: 'nothing' };
const INVALID: Said = { kind: 'invalid' };

type Amount = ReturnType<typeof minorOf>;

/** The net income, which is the one amount without an account that a statement shows apart. */
function earningsOf(row: ReportRow, amount: Amount): Said {
  if (row.type !== 'Data' || row.group !== 'NetIncome') {
    return NOTHING;
  }
  return amount.ok ? { kind: 'earnings', amount: amount.value } : INVALID;
}

function balanceOf(
  accountId: string,
  amount: Amount,
  sign: Sign | undefined,
): Said {
  return amount.ok && sign !== undefined
    ? { kind: 'balance', draft: { accountId, balance: sign * amount.value } }
    : INVALID;
}

function said(
  { group, row }: Placed,
  signs: Signs,
  currency: CurrencyCode,
): Said {
  const cells =
    row.type === 'Section' ? (row.Header?.ColData ?? []) : row.ColData;
  const accountId = idAt(cells, 0);
  const text = textAt(cells, 1);
  if (text === '') {
    return NOTHING;
  }
  const amount = minorOf(text, currency);
  return accountId === ''
    ? earningsOf(row, amount)
    : balanceOf(accountId, amount, signs[group]);
}

/** The balances of a statement, signed by its groups, or nothing when it cannot be read in full. */
export function statementOf(
  report: Report,
  signs: Signs,
): Statement | undefined {
  const currency = currencyOf(report);
  const rows = placedRows(report);
  if (currency === undefined || rows === undefined) {
    return undefined;
  }
  const all = rows.map(row => said(row, signs, currency));
  const drafts = all.flatMap(one =>
    one.kind === 'balance' ? [one.draft] : [],
  );
  const earnings = all.flatMap(one =>
    one.kind === 'earnings' ? [one.amount] : [],
  );
  const balances = branded(drafts);
  return balances === undefined || all.some(one => one.kind === 'invalid')
    ? undefined
    : { ...balances, earnings: earnings.reduce((sum, one) => sum + one, 0) };
}
