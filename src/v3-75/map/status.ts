// The status of an Estimate and of a PurchaseOrder, read and written.
// Written from:
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/estimate
//   (TxnStatus: "Accepted, Closed, Pending, Rejected, Converted")
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/purchaseorder
//   (POStatus: "Open and Closed")
// and from calls to sandbox companies in the US and the UK, 2026-12-28:
// - Any status follows any other. A TxnStatus that is not known is ignored with no error.
// - An invoice made from an estimate sets it to Converted in the US and to Closed in the UK, and
//   LinkedTxn names the invoice in both. Every closed estimate that the samples came with names one.
// - New lines open a closed order again, unless POStatus comes with them. An estimate keeps its status.

import type { EstimateStatus, PurchaseOrderStatus } from '@billfold/server';
import type { Estimate, PurchaseOrder } from '../vendor/document';
import type { Body } from '../writes';
import type { DocumentChange } from './document-body';
import type { Current } from './document-change';

const ESTIMATE = {
  open: 'Pending',
  accepted: 'Accepted',
  declined: 'Rejected',
  invoiced: 'Converted',
  closed: 'Closed',
} as const satisfies Partial<Record<EstimateStatus, string>>;
const ORDER = {
  open: 'Open',
  closed: 'Closed',
} as const satisfies Partial<Record<PurchaseOrderStatus, string>>;

const wordFor = (
  words: Readonly<Record<string, string>>,
  status: string,
): string | undefined => words[status];

/** The unified status that QuickBooks has this word for. */
const statusFor = (
  words: Readonly<Record<string, string>>,
  word: string,
): string | undefined =>
  Object.entries(words).find(([, theirs]) => theirs === word)?.[0];

export const estimateStatus = ({
  TxnStatus,
  LinkedTxn,
}: Estimate): string | undefined =>
  TxnStatus === ESTIMATE.closed &&
  LinkedTxn.some(({ TxnType }) => TxnType === 'Invoice')
    ? 'invoiced'
    : statusFor(ESTIMATE, TxnStatus);

export const orderStatus = ({ POStatus }: PurchaseOrder): string | undefined =>
  statusFor(ORDER, POStatus);

const statusIn = (changes: DocumentChange): string | undefined =>
  'status' in changes ? changes.status : undefined;

const written = (name: string, word: string | undefined): Body =>
  word === undefined ? {} : { [name]: word };

/** What a change of an estimate says about its status. */
export const estimateStatusTo = (changes: DocumentChange): Body =>
  written('TxnStatus', wordFor(ESTIMATE, statusIn(changes) ?? ''));

/** What a change of an order says about its status, which new lines would open again. */
export function orderStatusTo(changes: DocumentChange, current: Current): Body {
  const kept = changes.lines === undefined ? '' : current.status;
  return written('POStatus', wordFor(ORDER, statusIn(changes) ?? kept));
}
