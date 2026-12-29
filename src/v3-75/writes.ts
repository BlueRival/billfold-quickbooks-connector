// Creates and changes list records.
// Written from https://developer.intuit.com/app/developer/qbo/docs/learn/learn-basic-field-definitions
// (SyncToken). An update is sparse (sandbox calls, 2026-12-20: Account, Customer, Vendor) and
// carries the SyncToken it changes: the version the host expects, or else the one just read.
// A refusal names the field it is about by its QuickBooks name; each entity's table turns it into
// the unified path.

import type { UpdateOptions } from '@billfold/server';
import { createError, err, ok } from '@billfold/server/connector';
import type {
  CallContext,
  Classifier,
  HttpRequest,
  Result,
} from '@billfold/server/connector';
import { z } from 'zod';
import type { Settings } from '../options';
import type { Mapped } from './map/common';
import { classifyFor, classifyKey } from './classify';
import { rateOf } from './rate';
import { readOne, recordOf } from './reads';
import { writeOf } from './request';
import type { Body } from './request';

export type { Body } from './request';

/** One entity that can be written. */
export interface Writable<R> {
  readonly settings: Settings;
  /** The entity's path, for example `account`. */
  readonly entity: string;
  /** Reads the saved record from an answer. */
  readonly saved: z.ZodType<Mapped<R>>;
  /** The unified path of each field, by its QuickBooks name. */
  readonly fields: ReadonlyMap<string, string>;
  /** Reads a refusal in place of the usual classifier. */
  readonly classifier?: Classifier;
}

/** One entity that can be changed. */
export interface Changeable<R> extends Writable<R> {
  /** Reads the SyncToken from an answer. */
  readonly version: z.ZodType<string>;
}

export interface Change {
  readonly id: string;
  readonly expectedVersion: string | undefined;
  readonly body: Body;
}

async function send<R>(
  ctx: CallContext,
  { saved, fields, classifier = classifyFor(fields) }: Writable<R>,
  request: HttpRequest,
): Promise<Result<R>> {
  const found = await ctx.http.json(request, saved, classifier);
  return recordOf(found, 'response_invalid');
}

export interface Creation {
  readonly body: Body;
  /** The key the host gave the create, if it gave one. */
  readonly key?: string | undefined;
}

/**
 * Creates a record. A transaction without a rate gets the one that QuickBooks has for its day (./rate).
 */
export async function createOne<R>(
  ctx: CallContext,
  target: Writable<R>,
  { body, key }: Creation,
): Promise<Result<R>> {
  const { settings, entity: path } = target;
  const operation = `${path}.create`;
  const rate = await rateOf(ctx, settings, { body, operation });
  if (!rate.ok) {
    return rate;
  }
  const rated = { ...body, ...rate.value };
  const request = writeOf(settings, ctx, { path, operation, body: rated, key });
  return await send(ctx, target, request);
}

/**
 * The record that an earlier create with this key made, or `undefined`. It sends the key with an
 * empty body, which makes nothing (sandbox, 2026-12-25): a key that was used answers its record,
 * also when that was deleted since, and a new one answers fault 2020 for what is missing.
 */
export async function createdBefore<R>(
  ctx: CallContext,
  target: Writable<R>,
  key: string,
): Promise<Result<R | undefined>> {
  const { settings, entity: path, saved } = target;
  const operation = `${path}.create`;
  const request = writeOf(settings, ctx, { path, operation, body: {}, key });
  const found = await ctx.http.json(request, saved, classifyKey);
  return !found.ok && found.error.code === 'not_found'
    ? ok(undefined)
    : recordOf(found, 'response_invalid');
}

async function versionOf<R>(
  ctx: CallContext,
  { settings, entity, version }: Changeable<R>,
  { id, expectedVersion }: Change,
): Promise<Result<string>> {
  if (expectedVersion !== undefined) {
    return ok(expectedVersion);
  }
  return await readOne(ctx, {
    settings,
    path: `${entity}/${encodeURIComponent(id)}`,
    operation: `${entity}.update`,
    schema: version,
  });
}

/** Sends a change of the record that has this SyncToken, as one sparse update. */
export async function updateAt<R>(
  ctx: CallContext,
  target: Writable<R>,
  {
    id,
    syncToken,
    body,
  }: {
    readonly id: string;
    readonly syncToken: string;
    readonly body: Body;
  },
): Promise<Result<R>> {
  const { settings, entity } = target;
  const request = writeOf(settings, ctx, {
    path: entity,
    operation: `${entity}.update`,
    body: { Id: id, SyncToken: syncToken, sparse: true, ...body },
  });
  return await send(ctx, target, request);
}

/** Sends one step of a change. */
async function sendStep<R>(
  ctx: CallContext,
  target: Changeable<R>,
  change: Change,
): Promise<Result<R>> {
  const version = await versionOf(ctx, target, change);
  return version.ok
    ? await updateAt(ctx, target, { ...change, syncToken: version.value })
    : version;
}

/**
 * Changes a record. QuickBooks keeps nothing else of an update that archives an account or a
 * vendor, and reports no error (sandbox, 2026-12-26), so the archiving follows in one of its own.
 */
export async function changeOne<R>(
  ctx: CallContext,
  target: Changeable<R>,
  { id, expectedVersion, body }: Change,
): Promise<Result<R>> {
  const { Active, ...others } = body;
  const isSplit = Active === false && Object.keys(others).length > 0;
  const first = { id, expectedVersion, body: isSplit ? others : body };
  const changed = await sendStep(ctx, target, first);
  const archiving = { id, expectedVersion: undefined, body: { Active: false } };
  return isSplit && changed.ok
    ? await sendStep(ctx, target, archiving)
    : changed;
}

// The answer to a delete names the record and its status; nothing in it is used.
const DELETED = z.looseObject({});

/** One entity that can be deleted. */
export interface Deletable {
  readonly settings: Settings;
  /** The entity's path, for example `journalentry`. */
  readonly entity: string;
  /** Reads the SyncToken from an answer. */
  readonly version: z.ZodType<string>;
}

/** Deletes the record that has this SyncToken. */
export async function deleteAt(
  ctx: CallContext,
  { settings, entity }: Pick<Deletable, 'settings' | 'entity'>,
  { id, syncToken }: { readonly id: string; readonly syncToken: string },
): Promise<Result<void>> {
  const request = writeOf(settings, ctx, {
    path: entity,
    operation: `${entity}.delete`,
    body: { Id: id, SyncToken: syncToken },
  });
  const sent = {
    ...request,
    query: { ...request.query, operation: 'delete' },
  };
  const found = await ctx.http.json(sent, DELETED);
  return found.ok ? ok(undefined) : found;
}

/**
 * Deletes a transaction. The delete carries its Id and SyncToken. Sandbox, 2026-12-20: the
 * SyncToken is not checked, so it is read first; that read also tells a missing record (fault 610)
 * before anything is sent. The version that the host expects is compared with it.
 */
export async function deleteOne(
  ctx: CallContext,
  { settings, entity, version }: Deletable,
  { id, expectedVersion }: { readonly id: string } & UpdateOptions,
): Promise<Result<void>> {
  const operation = `${entity}.delete`;
  const token = await readOne(ctx, {
    settings,
    path: `${entity}/${encodeURIComponent(id)}`,
    operation,
    schema: version,
  });
  if (!token.ok) {
    return token;
  }
  if ((expectedVersion ?? token.value) !== token.value) {
    return err(createError('conflict'));
  }
  return await deleteAt(
    ctx,
    { settings, entity },
    { id, syncToken: token.value },
  );
}
