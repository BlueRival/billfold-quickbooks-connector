import { Credentials } from '@billfold/server/connector';
import { describe, expect, it } from 'vitest';
import { authOf, classifyOAuth } from '../../../connectors/quickbooks/src/auth';
import { authContext, mockAuthHttp, reply, SETTINGS } from './mock';

const auth = authOf(SETTINGS);
const BASIC = { kind: 'basic', user: 'client-1', password: 'secret-1' };
const TOKEN = {
  token_type: 'bearer',
  access_token: 'access-2',
  expires_in: 3600,
  refresh_token: 'refresh-2',
  x_refresh_token_expires_in: 8_640_000,
};
const BASE = {
  accessToken: 'a',
  accessTokenExpiresAt: '2026-01-01T00:00:00.000Z',
  attributes: {},
};
const CALLBACK = { code: 'code-1', state: 's', realmId: '4620816365' };

describe('the sign-in of the QuickBooks connector', () => {
  it('sends the user to the sign-in page with the accounting scope', () => {
    const url = new URL(
      auth.signInUrl({
        redirectUri: 'https://app.example/back',
        state: 's-1',
        access: 'read',
      }),
    );
    expect(url.origin + url.pathname).toBe(
      'https://appcenter.intuit.com/connect/oauth2',
    );
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: 'client-1',
      scope: 'com.intuit.quickbooks.accounting',
      redirect_uri: 'https://app.example/back',
      response_type: 'code',
      state: 's-1',
    });
  });

  it('turns the code into credentials for the company of the callback', async () => {
    const { http, sent } = mockAuthHttp([reply(TOKEN)]);
    const grant = await auth.exchange(authContext(http), {
      redirectUri: 'https://app.example/back',
      callbackParams: CALLBACK,
    });
    expect(sent[0]).toMatchObject({
      method: 'POST',
      url: 'https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer',
      auth: BASIC,
      retrySafe: false,
      body: {
        kind: 'form',
        value: {
          grant_type: 'authorization_code',
          code: 'code-1',
          redirect_uri: 'https://app.example/back',
        },
      },
    });
    expect(grant.ok && grant.value).toEqual({
      credentials: {
        accessToken: 'access-2',
        accessTokenExpiresAt: '2026-01-01T01:00:00.000Z',
        refreshToken: 'refresh-2',
        refreshTokenExpiresAt: '2026-04-11T00:00:00.000Z',
        scopes: ['com.intuit.quickbooks.accounting'],
        attributes: {},
      },
      tenants: [{ tenantId: '4620816365', attributes: {} }],
    });
  });

  it('sends nothing when the callback has no code or no company', async () => {
    const { http, sent } = mockAuthHttp([]);
    const ctx = authContext(http);
    const redirectUri = 'https://app.example/back';
    const denied = await auth.exchange(ctx, {
      redirectUri,
      callbackParams: { error: 'access_denied', state: 's' },
    });
    const noRealm = await auth.exchange(ctx, {
      redirectUri,
      callbackParams: { code: 'code-1', state: 's' },
    });
    expect([
      denied.ok || denied.error.code,
      noRealm.ok || noRealm.error.code,
    ]).toEqual(['auth_required', 'response_invalid']);
    expect(sent).toEqual([]);
  });

  it('hands on a refused exchange', async () => {
    const { http } = mockAuthHttp([reply({ error: 'invalid_grant' }, 400)]);
    const grant = await auth.exchange(authContext(http), {
      redirectUri: 'https://app.example/back',
      callbackParams: CALLBACK,
    });
    expect(grant.ok || grant.error.code).toBe('auth_required');
  });

  it('refreshes with the refresh token, and asks for a sign-in without one', async () => {
    const { http, sent } = mockAuthHttp([reply(TOKEN)]);
    const ctx = authContext(http);
    const refreshed = await auth.refresh(
      ctx,
      Credentials.parse({ ...BASE, refreshToken: 'refresh-1' }),
    );
    const without = await auth.refresh(ctx, Credentials.parse(BASE));
    expect(sent[0]?.body).toEqual({
      kind: 'form',
      value: { grant_type: 'refresh_token', refresh_token: 'refresh-1' },
    });
    expect(refreshed.ok && refreshed.value.refreshToken).toBe('refresh-2');
    expect(without.ok || without.error.code).toBe('auth_required');
  });

  it('revokes the refresh token, or the access token when there is none', async () => {
    const { http, sent } = mockAuthHttp([reply(''), reply('', 400)]);
    const ctx = authContext(http);
    const done = await auth.revoke?.(
      ctx,
      Credentials.parse({ ...BASE, refreshToken: 'r' }),
    );
    const refused = await auth.revoke?.(ctx, Credentials.parse(BASE));
    expect(
      sent.map(({ url, body, auth: how }) => ({ url, body, how })),
    ).toEqual([
      {
        url: 'https://developer.api.intuit.com/v2/oauth2/tokens/revoke',
        body: { kind: 'json', value: { token: 'r' } },
        how: BASIC,
      },
      {
        url: 'https://developer.api.intuit.com/v2/oauth2/tokens/revoke',
        body: { kind: 'json', value: { token: 'a' } },
        how: BASIC,
      },
    ]);
    expect([done?.ok, refused?.ok]).toEqual([true, false]);
  });
});

describe('the meaning of an answer of the token endpoint', () => {
  it.each([
    [200, '{}', { kind: 'ok' }],
    [429, '', { kind: 'retry', reason: 'rate_limited' }],
    [503, '', { kind: 'retry', reason: 'unavailable' }],
    [
      400,
      '{"error":"invalid_grant"}',
      { kind: 'error', code: 'auth_required', vendorCode: 'invalid_grant' },
    ],
    [
      401,
      '{"error":"invalid_client"}',
      { kind: 'error', code: 'config_invalid', vendorCode: 'invalid_client' },
    ],
    [
      400,
      'not json',
      { kind: 'error', code: 'auth_required', vendorCode: '400' },
    ],
  ])('reads %i %s', (status, bodyText, meaning) => {
    expect(classifyOAuth({ status, headers: {}, bodyText })).toEqual(meaning);
  });
});
