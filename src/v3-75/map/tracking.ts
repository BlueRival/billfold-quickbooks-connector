// Class and Department to unified tracking categories and options.
// Written from:
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/class
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/department
// QuickBooks has exactly these two ways to split figures, so the categories are fixed. Each Class
// and Department is an option of its category; its id names the category: `class:<Id>` or
// `department:<Id>`, and so does the id of its parent.

import { TrackingCategory, TrackingOption } from 'billfold';
import type { Segment } from '../vendor/tracking';
import { present, utc } from './common';

export const KINDS = ['class', 'department'] as const;
export type Kind = (typeof KINDS)[number];

export const CATEGORIES: readonly TrackingCategory[] = [
  TrackingCategory.parse({
    id: 'class',
    status: 'active',
    name: 'Class',
    kind: 'class',
  }),
  TrackingCategory.parse({
    id: 'department',
    status: 'active',
    name: 'Department',
    kind: 'department',
  }),
];

/** The unified option, or nothing when the record does not fit the unified model. */
export function optionFrom(
  kind: Kind,
  segment: Segment,
): TrackingOption | undefined {
  const found = TrackingOption.safeParse(
    present({
      id: `${kind}:${segment.Id}`,
      version: segment.SyncToken,
      createdAt: utc(segment.MetaData.CreateTime),
      updatedAt: utc(segment.MetaData.LastUpdatedTime),
      status: segment.Active ? 'active' : 'archived',
      categoryId: kind,
      name: segment.Name,
      parentId:
        segment.ParentRef === undefined
          ? undefined
          : `${kind}:${segment.ParentRef.value}`,
    }),
  );
  return found.data;
}
