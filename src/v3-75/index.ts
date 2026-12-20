// The adapter for version 3 of the Accounting API at minor version 75.
// Limits written from https://developer.intuit.com/app/developer/qbo/docs/learn/limits-and-throttles:
// "500 requests per minute per realm ID" and "10 requests per second, per realm ID and app".

import { AdapterId } from 'billfold/connector';
import type { Adapter } from 'billfold/connector';
import type { Settings } from '../options';
import { accountsOf } from './account';
import {
  ACCOUNT,
  CONTACT,
  ITEM,
  TRACKING_CATEGORY,
  TRACKING_OPTION,
} from './capabilities';
import { classify } from './classify';
import { companyOf } from './company';
import { contactsOf } from './contact';
import { itemsOf } from './item';
import { categories, optionsOf } from './tracking';

export function adapterOf(settings: Settings): Adapter {
  return {
    id: AdapterId.parse('v3-75'),
    capabilities: {
      contactRoles: 'separate',
      currencies: 'any',
      objects: {
        account: ACCOUNT,
        contact: CONTACT,
        item: ITEM,
        tracking_category: TRACKING_CATEGORY,
        tracking_option: TRACKING_OPTION,
      },
      reports: {},
    },
    limits: [
      { kind: 'rate', scope: 'tenant', limit: 500, windowMs: 60_000 },
      { kind: 'rate', scope: 'tenant', limit: 10, windowMs: 1000 },
    ],
    classify,
    company: companyOf(settings),
    objects: {
      account: accountsOf(settings),
      contact: contactsOf(settings),
      item: itemsOf(settings),
      tracking_category: categories,
      tracking_option: optionsOf(settings),
    },
  };
}
