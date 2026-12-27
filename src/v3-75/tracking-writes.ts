// Creates and changes classes and departments.
// Written from:
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/class
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/department
// Sandbox calls, 2026-12-27, the same for both:
// - A colon in the name of a new record makes the part after it the name, under another record.
// - An update needs the name, also a sparse one (fault 2020). So the record is read first.
// - Archiving adds " (deleted)" to the name, and restoring takes it away, whichever of the two is sent.
// - A change of an archived record that does not restore it is refused (fault 6000), or ignored without
//   an error when it says once more that the record is archived.

import type { TrackingOption, TrackingOptionUpdate } from '@billfold/server';
import { createError, err } from '@billfold/server/connector';
import type {
  CallContext,
  HandlerOf,
  Result,
} from '@billfold/server/connector';
import type { Settings } from '../options';
import { classifyArchive } from './classify';
import { activeOf, idParts, nameIssues } from './map/common';
import { KINDS, optionFrom } from './map/tracking';
import type { Kind } from './map/tracking';
import { readOne } from './reads';
import { checkTrackingParent } from './references';
import { ClassResponse, DepartmentResponse } from './vendor/tracking';
import type { Segment } from './vendor/tracking';
import { createOne, updateAt } from './writes';
import type { Body, Writable } from './writes';

const FIELDS: ReadonlyMap<string, string> = new Map([
  ['Name', 'name'],
  ['ParentRef', 'parentId'],
  ['Active', 'status'],
]);

const RECORDS = {
  class: ClassResponse.transform(({ Class }) => Class),
  department: DepartmentResponse.transform(({ Department }) => Department),
} as const;

const targetOf = (
  settings: Settings,
  kind: Kind,
): Writable<TrackingOption> => ({
  settings,
  entity: kind,
  fields: FIELDS,
  saved: RECORDS[kind].transform(record => optionFrom(kind, record)),
});

/** The fields given, under their QuickBooks names. */
const bodyOf = ({ name, parentId, status }: TrackingOptionUpdate): Body => ({
  ...(name === undefined ? {} : { Name: name }),
  ...(parentId === undefined
    ? {}
    : { ParentRef: { value: parentId.slice(parentId.indexOf(':') + 1) } }),
  ...activeOf(status),
});

/** Refuses what QuickBooks would lose or not find. */
async function checked(
  ctx: CallContext,
  { settings, kind }: { readonly settings: Settings; readonly kind: Kind },
  { name, parentId }: TrackingOptionUpdate,
): Promise<Result<void>> {
  const issues = nameIssues(name);
  return issues.length > 0
    ? err(createError('rejected', { reason: 'other', issues }))
    : await checkTrackingParent(ctx, settings, {
        kind,
        ...(parentId === undefined ? {} : { parentId }),
      });
}

/** Whether a change is of a record that is archived and stays so. */
const isLost = (
  { Active }: Segment,
  { name, parentId, status }: TrackingOptionUpdate,
): boolean =>
  !Active &&
  status !== 'active' &&
  (name !== undefined || parentId !== undefined);

interface Change {
  readonly id: string;
  readonly kind: Kind;
  readonly changes: TrackingOptionUpdate;
  readonly expectedVersion: string | undefined;
}

/** The record as it is now, once the change is found to be one that QuickBooks makes. */
async function currentFor(
  ctx: CallContext,
  settings: Settings,
  { id, kind, changes }: Change,
): Promise<Result<Segment>> {
  const current = await readOne(ctx, {
    settings,
    path: `${kind}/${encodeURIComponent(id)}`,
    operation: `${kind}.update`,
    schema: RECORDS[kind],
  });
  if (!current.ok) {
    return current;
  }
  if (isLost(current.value, changes)) {
    return err(createError('rejected', { reason: 'record_inactive' }));
  }
  const found = await checked(ctx, { settings, kind }, changes);
  return found.ok ? current : found;
}

async function change(
  ctx: CallContext,
  settings: Settings,
  wanted: Change,
): Promise<Result<TrackingOption>> {
  const current = await currentFor(ctx, settings, wanted);
  if (!current.ok) {
    return current;
  }
  const { id, kind, changes, expectedVersion } = wanted;
  const { Name, SyncToken } = current.value;
  const target = targetOf(settings, kind);
  const isArchiving = kind === 'department' && changes.status === 'archived';
  return await updateAt(
    ctx,
    isArchiving ? { ...target, classifier: classifyArchive } : target,
    {
      id,
      syncToken: expectedVersion ?? SyncToken,
      body: { Name, ...bodyOf(changes) },
    },
  );
}

const createIn =
  (settings: Settings): NonNullable<HandlerOf<'tracking_option'>['create']> =>
  async (ctx, input, options) => {
    const kind = KINDS.find(one => one === input.categoryId);
    if (kind === undefined) {
      const issues = [
        { path: 'categoryId', message: 'No category has this id.' },
      ];
      return err(createError('rejected', { reason: 'other', issues }));
    }
    const found = await checked(ctx, { settings, kind }, input);
    return found.ok
      ? await createOne(ctx, targetOf(settings, kind), {
          body: bodyOf(input),
          ...options,
        })
      : found;
  };

export const trackingWrites = (
  settings: Settings,
): Pick<HandlerOf<'tracking_option'>, 'create' | 'update'> => ({
  create: createIn(settings),
  update: async (ctx, ...[id, changes, { expectedVersion }]) => {
    const parts = idParts(id, KINDS);
    return parts === undefined
      ? err(createError('not_found'))
      : await change(ctx, settings, {
          id: parts.id,
          kind: parts.prefix,
          changes,
          expectedVersion,
        });
  },
});
