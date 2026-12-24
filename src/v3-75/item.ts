// Reads products and services.
// Written from https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/item

import type { HandlerOf } from '@billfold/server/connector';
import type { Settings } from '../options';
import { itemFrom } from './map/item';
import { listOf, readOne } from './reads';
import { ItemQueryResponse, ItemResponse } from './vendor/item';

export function itemsOf(settings: Settings): HandlerOf<'item'> {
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
    get: async (ctx, id) =>
      await readOne(ctx, {
        settings,
        path: `item/${encodeURIComponent(id)}`,
        operation: 'item.get',
        schema: ItemResponse.transform(({ Item }) => itemFrom(Item)),
      }),
  };
}
