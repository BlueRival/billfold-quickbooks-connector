// Creates, changes and deletes transfers between two accounts of the company.
// Written from:
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/transfer
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/creditcardpayment
// Sandbox companies in the US and Canada, 2026-12-28: a transfer in the currency of the account that the money
// goes to is taken too, which would be another amount than the host gave, so it is refused before anything is
// sent. A sparse update has to name both accounts and Amount.

import type {
  Transfer,
  TransferCreate,
  TransferUpdate,
} from '@billfold/server';
import { createError, err, ok } from '@billfold/server/connector';
import type {
  CallContext,
  HandlerOf,
  Result,
} from '@billfold/server/connector';
import type { Settings } from '../options';
import { transferBody } from './map/transfer';
import type { Currencies, Move, Moved } from './map/transfer';
import {
  currenciesOf,
  heldAt,
  movedAt,
  READS,
  unified,
} from './transfer-reads';
import type { Held } from './transfer-reads';
import { createOne, deleteAt, updateAt } from './writes';
import type { Body, Writable } from './writes';

type Handler = Required<HandlerOf<'transfer'>>;

// A refusal names the field it is about by its QuickBooks name.
const FIELDS: ReadonlyMap<string, string> = new Map([
  ['FromAccountRef', 'fromAccountId'],
  ['BankAccountRef', 'fromAccountId'],
  ['ToAccountRef', 'toAccountId'],
  ['CreditCardAccountRef', 'toAccountId'],
  ['Amount', 'amount'],
  ['TxnDate', 'date'],
  ['CurrencyRef', 'currency'],
  ['ExchangeRate', 'exchangeRate'],
  ['PrivateNote', 'memo'],
  ['Memo', 'memo'],
]);

const targetOf = (settings: Settings, entity: Move): Writable<Moved> => ({
  settings,
  entity,
  fields: FIELDS,
  saved: READS[entity].saved,
});

const invalid = (path: string, message: string) =>
  err(createError('validation_failed', { issues: [{ path, message }] }));

const LEAVES =
  'The amount is in the currency of the account that the money leaves, which is another one.';

/** The currencies of the accounts of a new transfer, when the money leaves one that has the currency of the amount. */
async function checked(
  ctx: CallContext,
  settings: Settings,
  { fromAccountId, toAccountId, currency }: TransferCreate,
): Promise<Result<Currencies>> {
  const accounts = [fromAccountId, toAccountId];
  const currencies = await currenciesOf(ctx, settings, accounts);
  const known = currencies.ok ? currencies.value : new Map<string, string>();
  return (known.get(fromAccountId) ?? currency) === currency
    ? currencies
    : invalid('currency', LEAVES);
}

const creatorOf =
  (settings: Settings): Handler['create'] =>
  async (ctx, input, options) => {
    const currencies = await checked(ctx, settings, input);
    if (!currencies.ok) {
      return currencies;
    }
    const { fromAccountId: from, toAccountId: to, currency } = input;
    const kept = { entity: 'transfer', from, to, amount: 0, currency } as const;
    const fields = transferBody(input, kept);
    if (!fields.ok) {
      return fields;
    }
    const body = { ...fields.value, CurrencyRef: { value: currency } };
    const target = targetOf(settings, 'transfer');
    const made = await createOne(ctx, target, { body, ...options });
    return made.ok ? unified(made.value, currencies.value) : made;
  };

const CAME_IN =
  'QuickBooks keeps the amount of this transfer in the currency that came in, so this cannot be changed here.';
const FIXED = [
  'fromAccountId',
  'toAccountId',
  'amount',
  'exchangeRate',
] as const;

/** Refuses a change that would make the amount another one than the host means. */
function refusalOf(
  changes: TransferUpdate,
  current: Transfer,
  { moved, currencies }: Held,
): Result<void> {
  if (moved.currency !== current.currency) {
    const issues = FIXED.filter(name => changes[name] !== undefined).map(
      path => ({ path, message: CAME_IN }),
    );
    return issues.length === 0
      ? ok(undefined)
      : err(createError('rejected', { reason: 'other', issues }));
  }
  const leaves = currencies.get(changes.fromAccountId ?? moved.from);
  return leaves === undefined || leaves === current.currency
    ? ok(undefined)
    : invalid('fromAccountId', LEAVES);
}

/** The fields to send for a change of the record, or the refusal of the change. */
function changedBody(changes: TransferUpdate, held: Held): Result<Body> {
  const { moved, currencies } = held;
  const current = unified(moved, currencies);
  if (!current.ok) {
    return current;
  }
  const refusal = refusalOf(changes, current.value, held);
  const { currency } = current.value;
  return refusal.ok ? transferBody(changes, { ...moved, currency }) : refusal;
}

const changerOf =
  (settings: Settings): Handler['update'] =>
  async (ctx, ...[id, changes, { expectedVersion }]) => {
    const { fromAccountId, toAccountId } = changes;
    const others = [fromAccountId, toAccountId].flatMap(one => one ?? []);
    const held = await heldAt(ctx, settings, [id, others]);
    if (!held.ok) {
      return held;
    }
    const { moved, currencies } = held.value;
    const body = changedBody(changes, held.value);
    if (!body.ok) {
      return body;
    }
    const saved = await updateAt(ctx, targetOf(settings, moved.entity), {
      id: moved.id,
      syncToken: expectedVersion ?? moved.version,
      body: body.value,
    });
    return saved.ok ? unified(saved.value, currencies) : saved;
  };

/** Deletes the record. The SyncToken of a delete is not checked (sandbox, 2026-12-20), so it is compared here. */
const deleterOf =
  (settings: Settings): Handler['delete'] =>
  async (ctx, id, { expectedVersion }) => {
    const found = await movedAt(ctx, settings, id);
    if (!found.ok) {
      return found;
    }
    const { entity, id: own, version: syncToken } = found.value;
    return (expectedVersion ?? syncToken) === syncToken
      ? await deleteAt(ctx, { settings, entity }, { id: own, syncToken })
      : err(createError('conflict'));
  };

export const transferWrites = (
  settings: Settings,
): Pick<Handler, 'create' | 'update' | 'delete'> => ({
  create: creatorOf(settings),
  update: changerOf(settings),
  delete: deleterOf(settings),
});
