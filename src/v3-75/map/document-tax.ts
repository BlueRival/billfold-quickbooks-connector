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
// QuickBooks works out the tax itself. Only a US company has the pseudo code TAX.

import { createError, err, ok } from '@billfold/server/connector';
import type { Result } from '@billfold/server/connector';
import type { TaxCode } from '../vendor/tax';
import type { Body } from '../writes';
import type { Issue } from './common';
import type { DocumentWrite } from './document-body';
import { DOCUMENT_CODE, NOT_TAXABLE } from './tax';

/** The tax code of each line, and what the document says about its tax. */
export interface DocumentTax {
  readonly codes: readonly (string | undefined)[];
  readonly body: Body;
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

const refused = (issues: readonly Issue[]) =>
  err(createError('validation_failed', { issues }));
const at = (index: number): string => `lines.${String(index)}.taxRateId`;

/** Whether documents of the role can name the code. The pseudo codes that stand for others cannot. */
function fits(code: TaxCode, role: Role): boolean {
  const rates =
    role === 'customer' ? code.SalesTaxRateList : code.PurchaseTaxRateList;
  return code.Taxable === false || (rates ?? []).length > 0;
}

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

/** In the US the document has the tax code, and a line says only whether it is taxed. */
function usTax(codes: readonly string[]): Result<DocumentTax> {
  const taxed = codes.filter(code => code !== NOT_TAXABLE);
  const [only] = taxed;
  const other = codes.findIndex(code => code !== NOT_TAXABLE && code !== only);
  if (other >= 0) {
    return refused([{ path: at(other), message: SEVERAL }]);
  }
  return ok({
    codes: codes.map(code => (code === NOT_TAXABLE ? code : DOCUMENT_CODE)),
    body:
      only === undefined
        ? {}
        : { TxnTaxDetail: { TxnTaxCodeRef: { value: only } } },
  });
}

/** The tax of a document that has none: its lines name no rate. */
function noTax(input: DocumentWrite): Result<DocumentTax> {
  const issues = input.lines.flatMap(({ taxRateId }, index) =>
    taxRateId === undefined ? [] : [{ path: at(index), message: UNTAXED }],
  );
  return issues.length > 0
    ? refused(issues)
    : ok({ codes: input.lines.map(() => undefined), body: {} });
}

/** The tax code of each line, as the ids of the company's tax rates, or why a line has none. */
function lineCodes(
  input: DocumentWrite,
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

/** The tax of a new document, from the tax codes of the company, or why it cannot be written. */
export function documentTax(
  input: DocumentWrite,
  role: Role,
  company: readonly TaxCode[],
): Result<DocumentTax> {
  if (input.taxMode === 'none') {
    return noTax(input);
  }
  const isUs = company.some(({ Id }) => Id === DOCUMENT_CODE);
  if (isUs && role === 'vendor') {
    return refused([{ path: 'taxMode', message: NO_PURCHASE_TAX }]);
  }
  const codes = lineCodes(input, role, { company, isUs });
  if (!codes.ok) {
    return codes;
  }
  const body = { GlobalTaxCalculation: 'TaxExcluded' };
  return isUs ? usTax(codes.value) : ok({ codes: codes.value, body });
}
