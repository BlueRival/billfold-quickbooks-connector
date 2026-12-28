// A change of a document to the fields of a sparse update.
// Written from the pages that ./document-body names, and from calls to sandbox companies in the US,
// Canada and the UK, 2026-12-26:
// - A sparse update keeps what it does not name. The lines it names replace all lines.
// - A change of a bill or a vendor credit always names the vendor (fault 2020).
// - New lines keep the tax of the old ones, with no error, unless TxnTaxDetail comes with them. An
//   empty one has QuickBooks work the tax out again.
// - An empty DocNumber leaves the number as it was, with no error. An empty PrivateNote clears it.
// - A document that is moved to another customer keeps the address of the first one, and its
//   payments are taken off it, so the contact is not changed.
// - PrivateNote is all that shows a void. A new one hides it, and new lines give the document an amount
//   again, so a voided document is not changed.
// - A payment that is more than the new total keeps the rest as not used.

import type { DocumentLine, Invoice } from '@billfold/server';
import type { Issue } from './common';
import type { DocumentChange, DocumentWrite } from './document-body';

/** What a change needs to know of the document it changes. */
export type Current = Pick<
  Invoice,
  'contactId' | 'currency' | 'issueDate' | 'lines' | 'taxMode' | 'version'
> & { readonly status: string };

const VOID = 'A document that was voided cannot be changed.';
const NO_NUMBER = 'A number can be replaced, not removed.';
const MODE_ALONE = 'A change of the tax mode needs the lines with it.';
const LINES_KEPT =
  'This document has a line with a class, a discount or only a description, which new lines would remove.';

/** Whether a line that was read has a part that ./document-body does not write. */
const isMore = ({
  itemId,
  accountId,
  amount,
  tracking,
}: DocumentLine): boolean =>
  tracking.some(({ categoryId }) => categoryId === 'class') ||
  (itemId === undefined && (accountId === undefined || amount < 0));

/** What QuickBooks would lose of a change, or cannot do. */
export function lostOf(
  { number, taxMode, lines }: DocumentChange,
  current: Current,
): readonly Issue[] {
  if (current.status === 'void') {
    return [{ path: 'status', message: VOID }];
  }
  const isOtherMode = taxMode !== undefined && taxMode !== current.taxMode;
  return [
    ...(number === '' ? [{ path: 'number', message: NO_NUMBER }] : []),
    ...(isOtherMode && lines === undefined
      ? [{ path: 'lines', message: MODE_ALONE }]
      : []),
    ...(lines !== undefined && current.lines.some(isMore)
      ? [{ path: 'lines', message: LINES_KEPT }]
      : []),
  ];
}

/** The document that the new lines are written with: the fields given, and the rest as they are. */
export const withLines = (
  changes: DocumentChange,
  lines: DocumentWrite['lines'],
  { contactId, currency, issueDate, taxMode }: Current,
): DocumentWrite => ({
  contactId,
  issueDate,
  taxMode,
  ...changes,
  currency,
  lines,
  post: true,
});
