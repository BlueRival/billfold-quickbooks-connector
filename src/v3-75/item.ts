// Reads, creates and changes products and services.
// Written from https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/item

import type { Item, ItemUpdate } from '@billfold/server';
import { createError, err } from '@billfold/server/connector';
import type {
  CallContext,
  HandlerOf,
  Result,
} from '@billfold/server/connector';
import type { Settings } from '../options';
import { itemFrom } from './map/item';
import { ITEM_FIELDS, itemBody, lostOf, removedOf } from './map/item-body';
import type { Issue } from './map/common';
import { getOf, listOf, readOne } from './reads';
import { checkItem } from './references';
import { ItemQueryResponse, ItemResponse } from './vendor/item';
import type { Item as Source } from './vendor/item';
import { changeOne, createOne } from './writes';
import type { Changeable } from './writes';

type Issues = readonly Issue[];

/** The item as QuickBooks has it: which accounts it names decides what a change can hold. */
const currentOf = async (
  ctx: CallContext,
  settings: Settings,
  id: string,
): Promise<Result<Source>> =>
  await readOne(ctx, {
    settings,
    path: `item/${encodeURIComponent(id)}`,
    operation: 'item.update',
    schema: ItemResponse.transform(({ Item: item }) => item),
  });

/** Refuses what QuickBooks would lose, and names that are not there. */
async function checked(
  ctx: CallContext,
  settings: Settings,
  { input, issues }: { readonly input: ItemUpdate; readonly issues: Issues },
): Promise<Result<void>> {
  return issues.length > 0
    ? err(createError('rejected', { reason: 'other', issues }))
    : await checkItem(ctx, settings, input);
}

/** What QuickBooks would lose of a change to this item. */
const issuesOf = (current: Source, changes: ItemUpdate): Issues => [
  ...lostOf(changes, {
    isSold:
      current.IncomeAccountRef !== undefined ||
      changes.sales?.accountId !== undefined,
    isBought:
      current.ExpenseAccountRef !== undefined ||
      changes.purchase?.accountId !== undefined,
  }),
  ...removedOf(changes),
];

const writersOf = (
  target: Changeable<Item>,
): Pick<HandlerOf<'item'>, 'create' | 'update'> => ({
  create: async (ctx, input, options) => {
    const issues = lostOf(input, {
      isSold: input.sales !== undefined,
      isBought: input.purchase !== undefined,
    });
    const found = await checked(ctx, target.settings, { input, issues });
    return found.ok
      ? await createOne(ctx, target, { body: itemBody(input), ...options })
      : found;
  },
  update: async (ctx, ...[id, changes, options]) => {
    const current = await currentOf(ctx, target.settings, id);
    if (!current.ok) {
      return current;
    }
    const issues = issuesOf(current.value, changes);
    const input = changes;
    const found = await checked(ctx, target.settings, { input, issues });
    const { expectedVersion = current.value.SyncToken } = options;
    const body = itemBody(changes);
    return found.ok
      ? await changeOne(ctx, target, { id, expectedVersion, body })
      : found;
  },
});

export function itemsOf(settings: Settings): HandlerOf<'item'> {
  const target = {
    settings,
    entity: 'item',
    saved: ItemResponse.transform(({ Item: item }) => itemFrom(item)),
    fields: ITEM_FIELDS,
    version: ItemResponse.transform(({ Item: item }) => item.SyncToken),
  };
  return {
    list: listOf(settings, [
      {
        name: 'Item',
        active: true,
        schema: ItemQueryResponse.transform(({ QueryResponse }) =>
          QueryResponse.Item.map(itemFrom),
        ),
      },
    ]),
    get: getOf(target),
    ...writersOf(target),
  };
}
