// Transfers: money moved between two accounts of the company.
// Written from:
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/transfer
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/creditcardpayment

import { createError, err, ok } from '@billfold/server/connector';
import type { HandlerOf } from '@billfold/server/connector';
import type { Settings } from '../options';
import { deletedOfAll } from './deleted';
import { MOVES, transferFrom } from './map/transfer';
import { listOf } from './reads';
import {
  accountsOf,
  currenciesOf,
  heldAt,
  READS,
  unified,
} from './transfer-reads';
import { transferWrites } from './transfer-writes';

type Handler = HandlerOf<'transfer'>;

const LISTED = MOVES.map(entity => {
  const { name, list: schema } = READS[entity];
  return { name, active: false, schema };
});
const NAMES = MOVES.map(entity => [entity, READS[entity].name] as const);

const listerOf = (settings: Settings): NonNullable<Handler['list']> => {
  const records = listOf(settings, LISTED);
  return async (ctx, query) => {
    const page = await records(ctx, query);
    if (!page.ok) {
      return page;
    }
    const accounts = accountsOf(page.value.items);
    const currencies = await currenciesOf(ctx, settings, accounts);
    if (!currencies.ok) {
      return currencies;
    }
    const items = page.value.items.flatMap(
      moved => transferFrom(moved, currencies.value) ?? [],
    );
    return items.length === page.value.items.length
      ? ok({ ...page.value, items })
      : err(createError('response_invalid'));
  };
};

export const transfersOf = (settings: Settings): Handler => ({
  list: listerOf(settings),
  listDeleted: deletedOfAll(settings, NAMES),
  get: async (ctx, id) => {
    const held = await heldAt(ctx, settings, [id, []]);
    return held.ok ? unified(held.value.moved, held.value.currencies) : held;
  },
  ...transferWrites(settings),
});
