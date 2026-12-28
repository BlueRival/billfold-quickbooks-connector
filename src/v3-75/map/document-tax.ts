// The tax rates of a new document to its QuickBooks tax codes.
// Written from:
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/invoice
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/bill
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/taxcode
// Calls to sandbox companies in the US, Canada and the UK, 2026-12-26:
// - In the US a line takes TAX or NON only (fault 6100), and TAX stands for the one TxnTaxCodeRef of
//   the document. TAX without that code is saved with no tax and no error. A bill keeps TAX and the
//   code, and charges no tax, also with no error, so a US purchase has no tax here.
// - Outside the US every line of a document needs a tax code (fault 6000), and lines may have
//   different ones. GlobalTaxCalculation says that the tax comes on top of the amounts; a bill
//   without it is kept as NotApplicable, although its tax is charged.
//   A US company refuses amounts that include tax (fault 6000).
// - A bill does not give back the amount of a line with its tax, so only sales are written so.
// QuickBooks works out a tax on top of the amounts itself; ./inclusive has the tax inside them. Only
// a US company has the pseudo code TAX.

import { createError, err, ok } from '@billfold/server/connector';
import type { Result } from '@billfold/server/connector';
import type { DocumentLineWrite } from '@billfold/server';
import type { TaxCode } from '../vendor/tax';
import type { Body } from '../writes';
import type { Issue } from './common';
import type { DocumentWrite } from './document-body';
import { netOf, rateTaxes } from './inclusive';
import type { GrossLine, RateTax } from './inclusive';
import { DOCUMENT_CODE, NOT_TAXABLE, sharesOf } from './tax';

/** What the tax of a transaction is made from. */
export type Taxed = Pick<DocumentWrite, 'taxMode' | 'lines'>;

/** A line, its tax code, and its amount without tax when the amount given includes it. */
export interface LineTax {
  readonly line: DocumentLineWrite;
  readonly code?: string | undefined;
  readonly net?: number;
}

/** The tax of each line, and what the document says about its tax. */
export interface DocumentTax {
  readonly lines: readonly LineTax[];
  readonly body: Body;
  /** The tax of each rate, when the amounts include it. */
  readonly taxes?: readonly RateTax[];
}

/** What a company has to write tax with: its tax codes, and the value of each rate they name. */
export interface TaxBooks {
  readonly codes: readonly TaxCode[];
  readonly rates: ReadonlyMap<string, number>;
}

type Role = 'customer' | 'vendor';
/** A line's tax code, or why it has none. */
type Found = { readonly code: string } | { readonly message: string };

const UNTAXED = 'A document without tax has no tax rate on its lines.';
const UNKNOWN = 'No tax rate for this type of document has this id.';
const MISSING = 'Every line needs a tax rate in this company.';
const SEVERAL =
  'The taxed lines of a document have the same tax rate in this company.';
const NO_PURCHASE_TAX = 'This company has no tax on what it buys.';
const NOT_INSIDE = 'The amounts of this document cannot include tax.';

const refused = (issues: readonly Issue[]) =>
  err(createError('validation_failed', { issues }));
const at = (index: number): string => `lines.${String(index)}.taxRateId`;

const detailsOf = (code: TaxCode, role: Role) =>
  (role === 'customer' ? code.SalesTaxRateList : code.PurchaseTaxRateList) ??
  [];

/** Whether documents of the role can name the code. The pseudo codes that stand for others cannot. */
const fits = (code: TaxCode, role: Role): boolean =>
  code.Taxable === false || detailsOf(code, role).length > 0;

/** Each line's tax code, or every line that has none it can use. */
function codesOf(found: readonly Found[]): Result<readonly string[]> {
  const codes: string[] = [];
  const issues: Issue[] = [];
  for (const [index, one] of found.entries()) {
    if ('code' in one) {
      codes.push(one.code);
    } else {
      issues.push({ path: at(index), message: one.message });
    }
  }
  return issues.length > 0 ? refused(issues) : ok(codes);
}

/** Each line with its tax code. */
const withCodes = (
  { lines }: Taxed,
  codes: readonly string[],
): readonly LineTax[] =>
  lines.map((line, index) => ({ line, code: codes[index] }));

/** In the US the document has the tax code, and a line says only whether it is taxed. */
function usTax(input: Taxed, codes: readonly string[]): Result<DocumentTax> {
  const taxed = codes.filter(code => code !== NOT_TAXABLE);
  const [only] = taxed;
  const other = codes.findIndex(code => code !== NOT_TAXABLE && code !== only);
  if (other >= 0) {
    return refused([{ path: at(other), message: SEVERAL }]);
  }
  return ok({
    lines: withCodes(
      input,
      codes.map(code => (code === NOT_TAXABLE ? code : DOCUMENT_CODE)),
    ),
    body:
      only === undefined
        ? {}
        : { TxnTaxDetail: { TxnTaxCodeRef: { value: only } } },
  });
}

/** The tax of a document that has none: its lines name no rate. */
function noTax(input: Taxed): Result<DocumentTax> {
  const issues = input.lines.flatMap(({ taxRateId }, index) =>
    taxRateId === undefined ? [] : [{ path: at(index), message: UNTAXED }],
  );
  return issues.length > 0
    ? refused(issues)
    : ok({ lines: input.lines.map(line => ({ line })), body: {} });
}

/** The tax code of each line, as the ids of the company's tax rates, or why a line has none. */
function lineCodes(
  input: Taxed,
  role: Role,
  {
    company,
    isUs,
  }: { readonly company: readonly TaxCode[]; readonly isUs: boolean },
): Result<readonly string[]> {
  const usable = new Set<string>(
    company.filter(code => fits(code, role)).map(({ Id }) => Id),
  );
  return codesOf(
    input.lines.map(({ taxRateId }): Found => {
      if (taxRateId === undefined) {
        return isUs ? { code: NOT_TAXABLE } : { message: MISSING };
      }
      return usable.has(taxRateId) ? { code: taxRateId } : { message: UNKNOWN };
    }),
  );
}

interface TaxedLine extends GrossLine {
  readonly line: DocumentLineWrite;
}

/** Each line with what the rates of its code charge, or every line whose code has no known rate. */
function grossLines(
  input: Taxed,
  codes: readonly string[],
  books: TaxBooks,
): Result<readonly TaxedLine[]> {
  const lines: TaxedLine[] = [];
  for (const [index, { line, code }] of withCodes(input, codes).entries()) {
    const details = books.codes
      .filter(({ Id }) => Id === code)
      .flatMap(one => detailsOf(one, 'customer'));
    const shares = sharesOf(details, books.rates);
    if (shares === undefined) {
      return refused([{ path: at(index), message: UNKNOWN }]);
    }
    lines.push({ line, code, gross: line.amount, shares });
  }
  return ok(lines);
}

/** The tax of a document whose amounts include it. */
function taxInside(
  input: Taxed,
  codes: readonly string[],
  books: TaxBooks,
): Result<DocumentTax> {
  const lines = grossLines(input, codes, books);
  if (!lines.ok) {
    return lines;
  }
  return ok({
    lines: lines.value.map(one => ({
      line: one.line,
      code: one.code,
      net: netOf(one),
    })),
    body: { GlobalTaxCalculation: 'TaxInclusive' },
    taxes: rateTaxes(lines.value),
  });
}

/** Why the company does not take the tax mode, if it does not. */
function modeRefusal(
  { taxMode }: Taxed,
  role: Role,
  isUs: boolean,
): string | undefined {
  if (taxMode === 'inclusive') {
    return isUs || role === 'vendor' ? NOT_INSIDE : undefined;
  }
  return isUs && role === 'vendor' ? NO_PURCHASE_TAX : undefined;
}

/** The tax of a new document, from the tax codes of the company, or why it cannot be written. */
export function documentTax(
  input: Taxed,
  role: Role,
  books: TaxBooks,
): Result<DocumentTax> {
  if (input.taxMode === 'none') {
    return noTax(input);
  }
  const isUs = books.codes.some(({ Id }) => Id === DOCUMENT_CODE);
  const message = modeRefusal(input, role, isUs);
  if (message !== undefined) {
    return refused([{ path: 'taxMode', message }]);
  }
  const codes = lineCodes(input, role, { company: books.codes, isUs });
  if (!codes.ok) {
    return codes;
  }
  if (input.taxMode === 'inclusive') {
    return taxInside(input, codes.value, books);
  }
  const body = { GlobalTaxCalculation: 'TaxExcluded' };
  return isUs
    ? usTax(input, codes.value)
    : ok({ lines: withCodes(input, codes.value), body });
}
