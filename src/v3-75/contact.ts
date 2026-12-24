// Reads, creates and changes customers and vendors as contacts.
// Written from:
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/customer
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/vendor

import type { Contact } from '@billfold/server';
import { createError, err } from '@billfold/server/connector';
import type { HandlerOf } from '@billfold/server/connector';
import type { Settings } from '../options';
import { idParts } from './map/common';
import { CONTACT_FIELDS, contactBody, contactFrom, ROLES } from './map/contact';
import type { Role } from './map/contact';
import { listOf, readOne } from './reads';
import {
  CustomerQueryResponse,
  CustomerResponse,
  VendorQueryResponse,
  VendorResponse,
} from './vendor/contact';
import { changeOne, createOne } from './writes';
import type { Changeable } from './writes';

function targetsOf(
  settings: Settings,
): Readonly<Record<Role, Changeable<Contact>>> {
  return {
    customer: {
      settings,
      entity: 'customer',
      fields: CONTACT_FIELDS,
      saved: CustomerResponse.transform(({ Customer }) =>
        contactFrom('customer', Customer),
      ),
      version: CustomerResponse.transform(({ Customer }) => Customer.SyncToken),
    },
    vendor: {
      settings,
      entity: 'vendor',
      fields: CONTACT_FIELDS,
      saved: VendorResponse.transform(({ Vendor }) =>
        contactFrom('vendor', Vendor),
      ),
      version: VendorResponse.transform(({ Vendor }) => Vendor.SyncToken),
    },
  };
}

export function contactsOf(settings: Settings): HandlerOf<'contact'> {
  const targets = targetsOf(settings);
  return {
    list: listOf(settings, [
      {
        name: 'Customer',
        active: true,
        schema: CustomerQueryResponse.transform(({ QueryResponse }) =>
          QueryResponse.Customer.map(one => contactFrom('customer', one)),
        ),
      },
      {
        name: 'Vendor',
        active: true,
        schema: VendorQueryResponse.transform(({ QueryResponse }) =>
          QueryResponse.Vendor.map(one => contactFrom('vendor', one)),
        ),
      },
    ]),
    get: async (ctx, id) => {
      const parts = idParts(id, ROLES);
      return parts === undefined
        ? err(createError('not_found'))
        : await readOne(ctx, {
            settings,
            path: `${parts.prefix}/${encodeURIComponent(parts.id)}`,
            operation: `${parts.prefix}.get`,
            schema: targets[parts.prefix].saved,
          });
    },
    // Core lets through only a contact with one role.
    create: async (ctx, input) => {
      const role = input.isCustomer ? 'customer' : 'vendor';
      const { body, issues } = contactBody(role, input);
      return issues.length > 0
        ? err(createError('unsupported', { issues }))
        : await createOne(ctx, targets[role], body);
    },
    // Core lets through no change of role and no addresses.
    update: async (ctx, id, changes, { expectedVersion }) => {
      const parts = idParts(id, ROLES);
      if (parts === undefined) {
        return err(createError('not_found'));
      }
      const { body, issues } = contactBody(parts.prefix, changes);
      return issues.length > 0
        ? err(createError('unsupported', { issues }))
        : await changeOne(ctx, targets[parts.prefix], {
            id: parts.id,
            expectedVersion,
            body,
          });
    },
  };
}
