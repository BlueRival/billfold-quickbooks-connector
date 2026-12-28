// Reads bank transactions, and leaves out the refunds that the same entities hold.
// Written from:
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/purchase
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/deposit
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/salesreceipt
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/refundreceipt
// Two of the four entities hold refunds too (./refund), which are told apart by the type of the accounts
// on their lines, so the accounts are read.

import { createError, err, ok } from '@billfold/server/connector';
import type { CallContext, Result } from '@billfold/server/connector';
import type { Settings } from '../options';
import { READS } from './bank-entities';
import { BANK_ENTITIES } from './map/bank';
import type { BankEntity, Found } from './map/bank';
import { idParts } from './map/common';
import { CUSTOMER_SIDE, heldOf, VENDOR_SIDE } from './owed';
import { readOne, safe } from './reads';

const sideOf = (entity: BankEntity) =>
  entity === 'deposit' ? VENDOR_SIDE : CUSTOMER_SIDE;

/** The records of one entity without those that are refunds. */
export async function withoutRefunds(
  ctx: CallContext,
  settings: Settings,
  found: readonly Found[],
): Promise<Result<readonly Found[]>> {
  const [first] = found;
  if (first === undefined) {
    return ok([]);
  }
  const accounts = safe(found.flatMap(({ heldOn }) => heldOn));
  const side = sideOf(first.entity);
  const held = await heldOf(ctx, settings, [side, accounts]);
  return held.ok
    ? ok(
        found.filter(
          ({ heldOn }) =>
            heldOn.length === 0 || !heldOn.every(one => held.value.has(one)),
        ),
      )
    : held;
}

/** One record by its unified id. */
export async function oneOf(
  ctx: CallContext,
  settings: Settings,
  { id, operation }: { readonly id: string; readonly operation: string },
): Promise<Result<Found>> {
  const parts = idParts(id, BANK_ENTITIES);
  if (parts === undefined) {
    return err(createError('not_found'));
  }
  const entity = parts.prefix;
  const read = await readOne(ctx, {
    settings,
    path: `${entity}/${encodeURIComponent(parts.id)}`,
    operation: `${entity}.${operation}`,
    schema: READS[entity].saved,
  });
  const kept = read.ok
    ? await withoutRefunds(ctx, settings, [read.value])
    : read;
  if (!kept.ok) {
    return kept;
  }
  const [found] = kept.value;
  return found === undefined ? err(createError('not_found')) : ok(found);
}
