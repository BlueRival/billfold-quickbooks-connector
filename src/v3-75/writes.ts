// Creates and changes list records.
// Written from https://developer.intuit.com/app/developer/qbo/docs/learn/learn-basic-field-definitions
// (SyncToken). An update is sparse (sandbox calls, 2026-12-20: Account, Customer, Vendor) and
// carries the SyncToken it changes: the version the host expects, or else the one just read.
// A refusal names the field it is about by its QuickBooks name; each entity's table turns it into
// the unified path.

import { ok } from 'billfold/connector';
import type {
  CallContext,
  HttpRequest,
  JsonValue,
  Result,
} from 'billfold/connector';
import type { z } from 'zod';
import type { Settings } from '../options';
import type { Mapped } from './map/common';
import { classifyFor } from './classify';
import { readOne, recordOf } from './reads';
import { writeOf } from './request';

export type Body = { readonly [key: string]: JsonValue };

/** One entity that can be written. */
export interface Writable<R> {
  readonly settings: Settings;
  /** The entity's path, for example `account`. */
  readonly entity: string;
  /** Reads the saved record from an answer. */
  readonly saved: z.ZodType<Mapped<R>>;
  /** The unified path of each field, by its QuickBooks name. */
  readonly fields: ReadonlyMap<string, string>;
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
  { saved, fields }: Writable<R>,
  request: HttpRequest,
): Promise<Result<R>> {
  const found = await ctx.http.json(request, saved, classifyFor(fields));
  return recordOf(found, 'response_invalid');
}

export async function createOne<R>(
  ctx: CallContext,
  target: Writable<R>,
  body: Body,
): Promise<Result<R>> {
  const { settings, entity } = target;
  const operation = `${entity}.create`;
  const request = writeOf(settings, ctx, { path: entity, operation, body });
  return await send(ctx, target, request);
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

export async function changeOne<R>(
  ctx: CallContext,
  target: Changeable<R>,
  change: Change,
): Promise<Result<R>> {
  const version = await versionOf(ctx, target, change);
  if (!version.ok) {
    return version;
  }
  const { settings, entity } = target;
  const body = {
    Id: change.id,
    SyncToken: version.value,
    sparse: true,
    ...change.body,
  };
  const operation = `${entity}.update`;
  const request = writeOf(settings, ctx, { path: entity, operation, body });
  return await send(ctx, target, request);
}
