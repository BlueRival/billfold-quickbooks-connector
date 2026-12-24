// Keeps the sign-in of a QuickBooks Online sandbox company in a file, as the token endpoint
// returned it, plus the company id and the time it was received. The live test reads it into
// saved credentials and writes each refreshed token back, because Intuit rotates refresh tokens.
// Token response fields: https://developer.intuit.com/app/developer/qbo/docs/develop/authentication-and-authorization/oauth-2.0

import { readFile, rename, writeFile } from 'node:fs/promises';
import { z } from 'zod';
import type { SavedCredentials } from '@billfold/server';
import { CredentialsPayload } from '../../../src/model/credentials';
import {
  packCredentials,
  unpackCredentials,
} from '../../../src/runtime/credentials';
import { quickbooks } from '../../../connectors/quickbooks/src/index';

const TokenFile = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1),
  expires_in: z.number(),
  x_refresh_token_expires_in: z.number(),
  token_type: z.string(),
  realmId: z.string().min(1),
  obtainedAt: z.iso.datetime({ offset: true }),
});
type TokenFile = z.infer<typeof TokenFile>;

const at = (start: string, seconds: number): string =>
  new Date(Date.parse(start) + seconds * 1000).toISOString();

const secondsUntil = (instant: string | undefined, now: number): number =>
  Math.floor((Date.parse(instant ?? '') - now) / 1000);

export async function readTokens(path: string): Promise<TokenFile> {
  return TokenFile.parse(JSON.parse(await readFile(path, 'utf8')));
}

export function savedFrom(file: TokenFile): SavedCredentials {
  return packCredentials(
    CredentialsPayload.parse({
      layout: 1,
      connectorId: quickbooks.manifest.id,
      grantId: 'live-test',
      access: 'read_write',
      credentials: {
        accessToken: file.access_token,
        accessTokenExpiresAt: at(file.obtainedAt, file.expires_in),
        refreshToken: file.refresh_token,
        refreshTokenExpiresAt: at(
          file.obtainedAt,
          file.x_refresh_token_expires_in,
        ),
        attributes: {},
      },
      tenants: [{ tenantId: file.realmId, attributes: {} }],
    }),
  );
}

function fileFrom(saved: SavedCredentials, realmId: string): TokenFile {
  const payload = unpackCredentials(saved, quickbooks.manifest.id);
  if (!payload.ok) {
    throw new Error('The refreshed credentials could not be read.');
  }
  const { credentials } = payload.value;
  const now = Date.now();
  return {
    access_token: credentials.accessToken,
    refresh_token: credentials.refreshToken ?? '',
    expires_in: secondsUntil(credentials.accessTokenExpiresAt, now),
    x_refresh_token_expires_in: secondsUntil(
      credentials.refreshTokenExpiresAt,
      now,
    ),
    token_type: 'bearer',
    realmId,
    obtainedAt: new Date(now).toISOString(),
  };
}

/** Writes the file whole or not at all, so a failed write never loses the refresh token. */
export async function writeTokens(
  path: string,
  saved: SavedCredentials,
  realmId: string,
): Promise<void> {
  const next = `${path}.next`;
  await writeFile(next, JSON.stringify(fileFrom(saved, realmId), null, 2), {
    mode: 0o600,
  });
  await rename(next, path);
}
