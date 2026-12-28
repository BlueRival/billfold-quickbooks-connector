// Before a document is written, reads each record its input names, once each, so that one that is
// not there is refused at its field and nothing is sent.
// Written from:
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/customer
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/vendor
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/item
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/account
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/taxcode
// Sandbox calls, 2026-12-20 (billfold#117): a document that names a customer, vendor, item or
// account that is not there is refused with fault 2500 ("Invalid Reference Id") and nothing is
// made, but the fault names the field only for the item of a sales line. A read by id of a record
// that is not there is fault 610.

import { createError, err, ok } from '@billfold/server/connector';
import type { ItemUpdate } from '@billfold/server';
import type { CallContext, Result } from '@billfold/server/connector';
import { z } from 'zod';
import type { Settings } from '../options';
import { idParts } from './map/common';
import type { DocumentWrite } from './map/document-body';
import type { Kind } from './map/tracking';
import { readOne } from './reads';

type Entity =
  | ('customer' | 'vendor' | 'item' | 'account' | 'taxcode')
  | ('class' | 'department');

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
  taxcode: 'TaxCode',
  class: 'Class',
  department: 'Department',
};

// Only that the record is there is read, so a record the unified model leaves out still counts.
const existsIn = (entity: Entity) =>
  z
    .object({ [RECORD[entity]]: z.object({ Id: z.string() }) })
    .transform(() => true);

const CONTACT = 'No contact has this id.';
const ACCOUNT = 'No account has this id.';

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
            message: ACCOUNT,
          },
        ]),
  ];
}

type Role = 'customer' | 'vendor';
/** The parts of a transaction that name other records. */
export type Naming = Partial<Pick<DocumentWrite, 'contactId'>> &
  Pick<DocumentWrite, 'lines'>;

/** Every record the input names, in the order of its fields. A contact of another role is left
 * to the body, which refuses it. */
function namesOf(input: Naming, roles: readonly Role[]): readonly Named[] {
  const contact = idParts(input.contactId ?? '', roles);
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
  [settings, roles]: readonly [Settings, readonly Role[]],
  input: Naming,
): Promise<Result<void>> {
  return await checkNamed(ctx, settings, namesOf(input, roles));
}

/** Refuses a parent account that is not there. Sandbox calls, 2026-12-20 (billfold#141): one
 * is refused with fault 2010, which names no field. */
export async function checkParent(
  ctx: CallContext,
  settings: Settings,
  parentId: string | undefined,
): Promise<Result<void>> {
  const named =
    parentId === undefined
      ? []
      : [
          {
            path: 'parentId',
            entity: 'account' as const,
            id: parentId,
            message: ACCOUNT,
          },
        ];
  return await checkNamed(ctx, settings, named);
}

/** Refuses a parent of a tracking option that is not there, or is of another category. A department
 * under one that is not there is refused with fault 610, as if it were missing itself (sandbox,
 * 2026-12-27). */
export async function checkTrackingParent(
  ctx: CallContext,
  settings: Settings,
  { kind, parentId }: { readonly kind: Kind; readonly parentId?: string },
): Promise<Result<void>> {
  if (parentId === undefined) {
    return ok(undefined);
  }
  const path = 'parentId';
  const message = 'No option of this category has this id.';
  const parts = idParts(parentId, [kind]);
  return parts === undefined
    ? err(
        createError('rejected', {
          reason: 'other',
          issues: [{ path, message }],
        }),
      )
    : await checkNamed(ctx, settings, [
        { path, entity: kind, id: parts.id, message },
      ]);
}

/** The records that one side of an item names. */
const sideNames = (
  name: 'sales' | 'purchase',
  side: ItemUpdate['sales'],
): readonly Named[] => [
  ...(side?.accountId === undefined
    ? []
    : [
        {
          path: `${name}.accountId`,
          entity: 'account' as const,
          id: side.accountId,
          message: ACCOUNT,
        },
      ]),
  ...(side?.taxRateId === undefined
    ? []
    : [
        {
          path: `${name}.taxRateId`,
          entity: 'taxcode' as const,
          id: side.taxRateId,
          message: 'No tax rate has this id.',
        },
      ]),
];

/** Refuses an item that names an account or a tax rate that is not there. Sandbox, 2026-12-26: an
 * account is refused with fault 2500, which does not say which one, and a tax code with fault 6000,
 * which says nothing. */
export const checkItem = async (
  ctx: CallContext,
  settings: Settings,
  { sales, purchase }: ItemUpdate,
): Promise<Result<void>> =>
  await checkNamed(ctx, settings, [
    ...sideNames('sales', sales),
    ...sideNames('purchase', purchase),
  ]);

async function checkNamed(
  ctx: CallContext,
  settings: Settings,
  names: readonly Named[],
): Promise<Result<void>> {
  const read = new Map<string, boolean>();
  for (const { path, entity, id, message } of names) {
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
