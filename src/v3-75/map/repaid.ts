// What a payment pays back.
// Written from https://developer.intuit.com/app/developer/qbo/docs/workflows/manage-linked-transactions:
// money that goes back to a customer is a Purchase on the receivable account, and a line of a Payment
// ties it to what it pays back, with the type Check or Expense. Money from a vendor is a Deposit
// on the payable account, tied by a line of a BillPayment.
// US sandbox, 2026-12-27: to pay back a credit memo or a vendor credit, that payment comes to 0 and
// has one line for the credit and one for the refund, both positive. To pay back money that a
// payment left unused, the line for the refund is on that payment itself.
// QuickBooks does not say which line goes with which. The refunds of a payment take from its
// credits first, in the order of the lines, and then from the payment itself.

/** A line of a payment, with its amount in minor units. */
export interface PaidLine {
  readonly documentType: string;
  readonly documentId: string;
  readonly amount: number;
  /** Whether the line adds to what the payment can be used for. */
  readonly credit: boolean;
}

/** A part of a refund: what it pays back, and how much of it. */
export interface Repaid {
  readonly refundId: string;
  readonly documentType: string;
  readonly documentId: string;
  readonly amount: number;
}

/** The type of a line that is a refund. */
export const REFUND = 'refund';

interface Source {
  readonly documentType: string;
  readonly documentId: string;
  readonly left: number;
}

export interface Split {
  /** The lines without the refunds and without the credits that they used up. */
  readonly lines: readonly PaidLine[];
  readonly repaid: readonly Repaid[];
}

/** Takes an amount from the first sources that have something left. */
function take(
  sources: readonly Source[],
  amount: number,
): { readonly sources: readonly Source[]; readonly taken: readonly Source[] } {
  let rest = amount;
  const taken: Source[] = [];
  const after = sources.map(source => {
    const part = Math.min(rest, source.left);
    rest -= part;
    if (part > 0) {
      taken.push({ ...source, left: part });
    }
    return { ...source, left: source.left - part };
  });
  return { sources: after, taken };
}

/** What each refund took, and what the sources have left after them. */
function paidBack(
  lines: readonly PaidLine[],
  from: readonly Source[],
): { readonly sources: readonly Source[]; readonly repaid: readonly Repaid[] } {
  let sources = from;
  const repaid: Repaid[] = [];
  for (const line of lines.filter(one => one.documentType === REFUND)) {
    const found = take(sources, line.amount);
    sources = found.sources;
    repaid.push(
      ...found.taken.map(({ documentType, documentId, left }) => ({
        refundId: line.documentId,
        documentType,
        documentId,
        amount: left,
      })),
    );
  }
  return { sources, repaid };
}

/** Splits the lines of a payment into what it was used for and what it paid back. */
export function splitOf(lines: readonly PaidLine[], payment: Source): Split {
  const credits = lines.filter(({ credit }) => credit);
  const { sources, repaid } = paidBack(lines, [
    ...credits.map(({ documentType, documentId, amount }) => ({
      documentType,
      documentId,
      left: amount,
    })),
    payment,
  ]);
  const kept = lines.map(line =>
    line.credit
      ? { ...line, amount: sources[credits.indexOf(line)]?.left ?? 0 }
      : line,
  );
  return {
    lines: kept.filter(
      line => line.documentType !== REFUND && (!line.credit || line.amount > 0),
    ),
    repaid,
  };
}
