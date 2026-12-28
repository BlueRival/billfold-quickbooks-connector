// Bank transactions: money that was received or spent with no invoice or bill.
// Written from:
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/purchase
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/deposit
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/salesreceipt
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/refundreceipt

import { RemoteId } from '@billfold/server';
import type { DeletedRecord } from '@billfold/server';
import { ok } from '@billfold/server/connector';
import type { HandlerOf } from '@billfold/server/connector';
import type { Settings } from '../options';
import { READS } from './bank-entities';
import { oneOf, withoutRefunds } from './bank-reads';
import { bankWrites } from './bank-writes';
import { deletedOf } from './deleted';
import { BANK_ENTITIES } from './map/bank';
import { listOf } from './reads';

type Handler = HandlerOf<'bank_transaction'>;

const LISTED = BANK_ENTITIES.map(entity => {
  const { name, list: schema } = READS[entity];
  return { name, active: false, schema };
});

/**
 * Names every purchase and deposit that was deleted, also one that was a refund: one that is gone does
 * not say what it was.
 */
const deletedIn =
  (settings: Settings): NonNullable<Handler['listDeleted']> =>
  async (ctx, query) => {
    const items: DeletedRecord[] = [];
    for (const entity of BANK_ENTITIES) {
      const page = await deletedOf(settings, READS[entity].name)(ctx, query);
      if (!page.ok) {
        return page;
      }
      const own = page.value.items.map(deleted => ({
        ...deleted,
        id: RemoteId.parse(`${entity}:${deleted.id}`),
      }));
      items.push(...own);
    }
    return ok({ items });
  };

export function bankTransactionsOf(settings: Settings): Handler {
  const candidates = listOf(settings, LISTED);
  return {
    // A page can be empty and still have one after it.
    list: async (ctx, query) => {
      const page = await candidates(ctx, query);
      if (!page.ok) {
        return page;
      }
      const kept = await withoutRefunds(ctx, settings, page.value.items);
      const items = kept.ok ? kept.value.map(({ record }) => record) : [];
      return kept.ok ? ok({ ...page.value, items }) : kept;
    },
    listDeleted: deletedIn(settings),
    get: async (ctx, id) => {
      const one = await oneOf(ctx, settings, { id, operation: 'get' });
      return one.ok ? ok(one.value.record) : one;
    },
    ...bankWrites(settings),
  };
}
