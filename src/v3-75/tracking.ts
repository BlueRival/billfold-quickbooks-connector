// Reads classes and departments as tracking categories and options. The writes are in
// ./tracking-writes.
// Written from:
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/class
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/department

import { createError, err, ok } from '@billfold/server/connector';
import type { HandlerOf } from '@billfold/server/connector';
import type { Settings } from '../options';
import { idParts } from './map/common';
import { CATEGORIES, KINDS, optionFrom } from './map/tracking';
import { listOf, readOne } from './reads';
import { trackingWrites } from './tracking-writes';
import {
  ClassQueryResponse,
  ClassResponse,
  DepartmentQueryResponse,
  DepartmentResponse,
} from './vendor/tracking';

const READS = {
  class: ClassResponse.transform(({ Class }) => optionFrom('class', Class)),
  department: DepartmentResponse.transform(({ Department }) =>
    optionFrom('department', Department),
  ),
} as const;

export const categories: HandlerOf<'tracking_category'> = {
  list: async () => await Promise.resolve(ok({ items: CATEGORIES })),
  get: async (_ctx, id) => {
    const category = CATEGORIES.find(one => one.id === id);
    return await Promise.resolve(
      category === undefined ? err(createError('not_found')) : ok(category),
    );
  },
};

const ENTITIES = [
  {
    name: 'Class',
    active: true,
    schema: ClassQueryResponse.transform(({ QueryResponse }) =>
      QueryResponse.Class.map(one => optionFrom('class', one)),
    ),
  },
  {
    name: 'Department',
    active: true,
    schema: DepartmentQueryResponse.transform(({ QueryResponse }) =>
      QueryResponse.Department.map(one => optionFrom('department', one)),
    ),
  },
];

export function optionsOf(settings: Settings): HandlerOf<'tracking_option'> {
  return {
    list: listOf(settings, ENTITIES),
    get: async (ctx, id) => {
      const parts = idParts(id, KINDS);
      return parts === undefined
        ? err(createError('not_found'))
        : await readOne(ctx, {
            settings,
            path: `${parts.prefix}/${encodeURIComponent(parts.id)}`,
            operation: `${parts.prefix}.get`,
            schema: READS[parts.prefix],
          });
    },
    ...trackingWrites(settings),
  };
}
