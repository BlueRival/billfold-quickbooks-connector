// Reads refunds.
// Written from:
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/purchase
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/deposit
// - https://developer.intuit.com/app/developer/qbo/docs/workflows/manage-linked-transactions
// US sandbox, 2026-12-27: neither record names the payment that ties it to what it pays back, so the
// payments of its contact are read. Tying it changes its LastUpdatedTime. A query takes a list of
// contacts (CustomerRef in, VendorRef in).

import type { ListQuery, Page } from '@billfold/server';
import { createError, err, ok } from '@billfold/server/connector';
import type { CallContext, Result } from '@billfold/server/connector';
import { z } from 'zod';
import type { Settings } from '../options';
import type { Mapped } from './map/common';
import type { Candidate } from './map/refund';
import type { Repaid } from './map/repaid';
import { heldOf } from './owed';
import type { Side } from './owed';
import { listOf, mapped, readOne, safe } from './reads';
import { queryOf } from './request';
import type { Txn as Payment } from './vendor/payment';
/** How one kind of refund is read. */
export interface RefundKind<R> {
  /** The entity, and its path. */
  readonly name: string;
  readonly path: string;
  readonly side: Side;
  readonly list: z.ZodType<readonly Mapped<Candidate>[]>;
  readonly one: z.ZodType<Mapped<Candidate>>;
  /** The payments that tie the refunds to what they pay back. */
  readonly ties: {
    readonly entity: string;
    readonly contactRef: string;
    readonly schema: z.ZodType<readonly Payment[]>;
    readonly repaid: (txn: Payment) => readonly Repaid[];
  };
  readonly map: (found: Candidate, repaid: readonly Repaid[]) => R | undefined;
}

const MAX_RESULTS = 1000;
const AT_ONCE = 100;

/** Every payment of these contacts, a hundred contacts at a time. */
export async function tiesOf<R>(
  ctx: CallContext,
  settings: Settings,
  [{ ties }, contacts]: readonly [RefundKind<R>, readonly string[]],
): Promise<Result<readonly Payment[]>> {
  const ids = safe(contacts).map(id => `'${id}'`);
  const all: Payment[] = [];
  let at = { start: 0, position: 1 };
  while (at.start < ids.length) {
    const some = ids.slice(at.start, at.start + AT_ONCE).join(', ');
    const statement = `select * from ${ties.entity} where ${ties.contactRef} in (${some}) startposition ${String(at.position)} maxresults ${String(MAX_RESULTS)}`;
    const request = queryOf(settings, ctx, statement);
    const found = await ctx.http.json(request, ties.schema);
    if (!found.ok) {
      return found;
    }
    all.push(...found.value.value);
    at =
      found.value.value.length === MAX_RESULTS
        ? { ...at, position: at.position + MAX_RESULTS }
        : { start: at.start + AT_ONCE, position: 1 };
  }
  return ok(all);
}

/** The candidates that are refunds, each with what it pays back. */
async function unifiedOf<R>(
  ctx: CallContext,
  [settings, kind]: readonly [Settings, RefundKind<R>],
  found: readonly Candidate[],
): Promise<Result<readonly R[]>> {
  const accounts = safe(found.flatMap(({ heldOn }) => heldOn));
  const held = await heldOf(ctx, settings, [kind.side, accounts]);
  if (!held.ok) {
    return held;
  }
  const own = found.filter(({ heldOn }) =>
    heldOn.every(account => held.value.has(account)),
  );
  const contacts = own.map(({ contactId }) => contactId);
  const ties = await tiesOf(ctx, settings, [kind, contacts]);
  if (!ties.ok) {
    return ties;
  }
  const repaid = ties.value.flatMap(txn => kind.ties.repaid(txn));
  const refunds = mapped(own.map(one => kind.map(one, repaid)));
  return refunds === undefined
    ? err(createError('response_invalid'))
    : ok(refunds);
}

export async function oneOf<R>(
  ctx: CallContext,
  [settings, kind]: readonly [Settings, RefundKind<R>],
  { id, operation }: { readonly id: string; readonly operation: string },
): Promise<Result<R>> {
  const found = await readOne(ctx, {
    settings,
    path: `${kind.path}/${encodeURIComponent(id)}`,
    operation,
    schema: kind.one,
  });
  if (!found.ok) {
    return found;
  }
  const records = await unifiedOf(ctx, [settings, kind], [found.value]);
  if (!records.ok) {
    return records;
  }
  const [record] = records.value;
  return record === undefined ? err(createError('not_found')) : ok(record);
}

/** Lists the refunds of one kind. A page can be empty and still have one after it. */
export function listRefunds<R>(settings: Settings, kind: RefundKind<R>) {
  const candidates = listOf(settings, [
    { name: kind.name, active: false, schema: kind.list },
  ]);
  return async (
    ctx: CallContext,
    query: ListQuery,
  ): Promise<Result<Page<R>>> => {
    const page = await candidates(ctx, query);
    if (!page.ok) {
      return page;
    }
    const items = await unifiedOf(ctx, [settings, kind], page.value.items);
    return items.ok ? ok({ ...page.value, items: items.value }) : items;
  };
}
