// Before a document is written, reads each record its input names, once each, so that one that is
// not there is refused at its field and nothing is sent.
// Written from:
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/customer
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/vendor
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/item
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/account
// Sandbox calls, 2026-12-20 (billfold#117): a document that names a customer, vendor, item or
// account that is not there is refused with fault 2500 ("Invalid Reference Id") and nothing is
// made, but the fault names the field only for the item of a sales line. A read by id of a record
// that is not there is fault 610.

import { createError, err, ok } from 'billfold/connector';
import type { CallContext, Result } from 'billfold/connector';
import { z } from 'zod';
import type { Settings } from '../options';
import { idParts } from './map/common';
import type { Deal, DocumentWrite } from './map/document-body';
import { readOne } from './reads';

type Entity = 'customer' | 'vendor' | 'item' | 'account';

/** One record the input names: where, which, and what the refusal says. */
interface Named {
  readonly path: string;
  readonly entity: Entity;
  readonly id: string;
  readonly message: string;
}

const RECORD: Readonly<Record<Entity, string>> = {
  customer: 'Customer',
  vendor: 'Vendor',
  item: 'Item',
  account: 'Account',
};

// Only that the record is there is read, so a record the unified model leaves out still counts.
const existsIn = (entity: Entity) =>
  z
    .object({ [RECORD[entity]]: z.object({ Id: z.string() }) })
    .transform(() => true);

const CONTACT = 'No contact has this id.';

/** What one line names, in the order of its fields. */
function lineNames(
  { itemId, accountId }: DocumentWrite['lines'][number],
  at: string,
): readonly Named[] {
  return [
    ...(itemId === undefined
      ? []
      : [
          {
            path: `${at}.itemId`,
            entity: 'item' as const,
            id: itemId,
            message: 'No item has this id.',
          },
        ]),
    ...(accountId === undefined
      ? []
      : [
          {
            path: `${at}.accountId`,
            entity: 'account' as const,
            id: accountId,
            message: 'No account has this id.',
          },
        ]),
  ];
}

/** Every record the input names, in the order of its fields. A contact of another role is left
 * to the body, which refuses it. */
function namesOf(input: DocumentWrite, deal: Deal): readonly Named[] {
  const contact = idParts(input.contactId, [deal.role]);
  return [
    ...(contact === undefined
      ? []
      : [
          {
            path: 'contactId',
            entity: contact.prefix,
            id: contact.id,
            message: CONTACT,
          },
        ]),
    ...input.lines.flatMap((line, index) =>
      lineNames(line, `lines.${String(index)}`),
    ),
  ];
}

/** Reads each record the input names once, and refuses the first one that is not there. */
export async function checkReferences(
  ctx: CallContext,
  [settings, deal]: readonly [Settings, Deal],
  input: DocumentWrite,
): Promise<Result<void>> {
  const read = new Map<string, boolean>();
  for (const { path, entity, id, message } of namesOf(input, deal)) {
    const key = `${entity}/${encodeURIComponent(id)}`;
    if (!read.has(key)) {
      const found = await readOne(ctx, {
        settings,
        path: key,
        operation: `${entity}.get`,
        schema: existsIn(entity),
      });
      if (!found.ok && found.error.code !== 'not_found') {
        return found;
      }
      read.set(key, found.ok);
    }
    if (read.get(key) !== true) {
      const issues = [{ path, message }];
      return err(createError('rejected', { reason: 'other', issues }));
    }
  }
  return ok(undefined);
}
