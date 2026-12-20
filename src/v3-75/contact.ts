// Reads customers and vendors as contacts.
// Written from:
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/customer
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/vendor

import { createError, err } from 'billfold/connector';
import type { HandlerOf } from 'billfold/connector';
import type { Settings } from '../options';
import { contactFrom, ROLES } from './map/contact';
import type { Role } from './map/contact';
import { listOf, readOne } from './reads';
import {
  CustomerQueryResponse,
  CustomerResponse,
  VendorQueryResponse,
  VendorResponse,
} from './vendor/contact';

const READS = {
  customer: CustomerResponse.transform(({ Customer }) =>
    contactFrom('customer', Customer),
  ),
  vendor: VendorResponse.transform(({ Vendor }) =>
    contactFrom('vendor', Vendor),
  ),
} as const;

/** The role and the QuickBooks id that a contact's id names. */
function partsOf(
  id: string,
): { readonly role: Role; readonly id: string } | undefined {
  const [role, inner, ...rest] = id.split(':');
  const found = ROLES.find(one => one === role);
  return found === undefined ||
    inner === undefined ||
    inner === '' ||
    rest.length > 0
    ? undefined
    : { role: found, id: inner };
}

export function contactsOf(settings: Settings): HandlerOf<'contact'> {
  return {
    list: listOf(settings, [
      {
        name: 'Customer',
        schema: CustomerQueryResponse.transform(({ QueryResponse }) =>
          QueryResponse.Customer.map(one => contactFrom('customer', one)),
        ),
      },
      {
        name: 'Vendor',
        schema: VendorQueryResponse.transform(({ QueryResponse }) =>
          QueryResponse.Vendor.map(one => contactFrom('vendor', one)),
        ),
      },
    ]),
    get: async (ctx, id) => {
      const parts = partsOf(id);
      return parts === undefined
        ? err(createError('not_found'))
        : await readOne(ctx, {
            settings,
            path: `${parts.role}/${encodeURIComponent(parts.id)}`,
            operation: `${parts.role}.get`,
            schema: READS[parts.role],
          });
    },
  };
}
