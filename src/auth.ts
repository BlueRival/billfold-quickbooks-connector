// Sign-in for QuickBooks Online: OAuth 2.0 with an authorization code, one company per sign-in.
// Written from:
// - https://developer.intuit.com/app/developer/qbo/docs/develop/authentication-and-authorization/oauth-2.0
// - https://developer.api.intuit.com/.well-known/openid_configuration (the same for sandbox and production)
// - https://developer.intuit.com/app/developer/qbo/docs/learn/scopes
// - https://developer.intuit.com/app/developer/qbo/docs/develop/authentication-and-authorization/faq

import {
  Credentials,
  Tenant,
  createError,
  err,
  ok,
} from '@billfold/server/connector';
import type {
  AuthContext,
  Classification,
  ConnectorAuth,
  HttpRequest,
  HttpResponse,
  Result,
} from '@billfold/server/connector';
import { z } from 'zod';
import { readJson } from './json';
import type { Settings } from './options';

const SIGN_IN = 'https://appcenter.intuit.com/connect/oauth2';
const TOKEN = 'https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer';
const REVOKE = 'https://developer.api.intuit.com/v2/oauth2/tokens/revoke';
// The one scope of the Accounting API. There is no scope that only reads.
const SCOPE = 'com.intuit.quickbooks.accounting';

const Token = z.object({
  access_token: z.string().min(1),
  expires_in: z.int().positive(),
  refresh_token: z.string().min(1),
  x_refresh_token_expires_in: z.int().positive(),
});

const OAuthError = z.object({ error: z.string() });

/** What an answer of the token and revoke endpoints means. */
export function classifyOAuth({
  status,
  bodyText,
}: HttpResponse): Classification {
  if (status < 400) {
    return { kind: 'ok' };
  }
  if (status === 429) {
    return { kind: 'retry', reason: 'rate_limited' };
  }
  if (status >= 500) {
    return { kind: 'retry', reason: 'unavailable' };
  }
  const vendorCode = readJson(bodyText, OAuthError)?.error ?? String(status);
  const code =
    vendorCode === 'invalid_client' ? 'config_invalid' : 'auth_required';
  return { kind: 'error', code, vendorCode };
}

const later = (now: number, seconds: number): string =>
  new Date(now + seconds * 1000).toISOString();

const fromToken = (token: z.infer<typeof Token>, now: number): Credentials =>
  Credentials.parse({
    accessToken: token.access_token,
    accessTokenExpiresAt: later(now, token.expires_in),
    refreshToken: token.refresh_token,
    refreshTokenExpiresAt: later(now, token.x_refresh_token_expires_in),
    scopes: [SCOPE],
    attributes: {},
  });

type Basic = Extract<HttpRequest['auth'], { readonly kind: 'basic' }>;

async function readToken(
  { http, clock }: AuthContext,
  auth: Basic,
  form: Readonly<Record<string, string>>,
): Promise<Result<Credentials>> {
  const request: HttpRequest = {
    method: 'POST',
    url: TOKEN,
    headers: { accept: 'application/json' },
    body: { kind: 'form', value: form },
    operation: 'sign_in',
    // A code and a refresh token work once: a second try fails.
    retrySafe: false,
    auth,
  };
  const answer = await http.json(request, Token);
  return answer.ok ? ok(fromToken(answer.value.value, clock.now())) : answer;
}

/** Trades the code of the callback for credentials of the company it names. */
async function exchanged(
  ctx: AuthContext,
  auth: Basic,
  { redirectUri, callbackParams }: Parameters<ConnectorAuth['exchange']>[1],
): ReturnType<ConnectorAuth['exchange']> {
  const { code, realmId } = callbackParams;
  if (code === undefined) {
    // The user said no, or the sign-in did not finish.
    return err(createError('auth_required'));
  }
  if (realmId === undefined) {
    return err(createError('response_invalid'));
  }
  const credentials = await readToken(ctx, auth, {
    grant_type: 'authorization_code',
    code,
    redirect_uri: redirectUri,
  });
  return credentials.ok
    ? ok({
        credentials: credentials.value,
        tenants: [Tenant.parse({ tenantId: realmId, attributes: {} })],
      })
    : credentials;
}

async function revoked(
  { http }: AuthContext,
  auth: Basic,
  { accessToken, refreshToken }: Credentials,
): Promise<Result<void>> {
  const answer = await http.text({
    method: 'POST',
    url: REVOKE,
    headers: { accept: 'application/json' },
    // The page takes either token. Revoking removes the app's access to the company.
    body: { kind: 'json', value: { token: refreshToken ?? accessToken } },
    operation: 'sign_out',
    retrySafe: true,
    auth,
  });
  return answer.ok ? ok(undefined) : answer;
}

/** The sign-in of the connector, with the app's keys. */
export function authOf({ clientId, clientSecret }: Settings): ConnectorAuth {
  const basic: Basic = {
    kind: 'basic',
    user: clientId,
    password: clientSecret,
  };
  return {
    classify: classifyOAuth,
    signInUrl: ({ redirectUri, state }) =>
      `${SIGN_IN}?${new URLSearchParams({
        client_id: clientId,
        scope: SCOPE,
        redirect_uri: redirectUri,
        response_type: 'code',
        state,
      }).toString()}`,
    exchange: async (ctx, callback) => await exchanged(ctx, basic, callback),
    refresh: async (ctx, { refreshToken }) =>
      refreshToken === undefined
        ? err(createError('auth_required'))
        : await readToken(ctx, basic, {
            grant_type: 'refresh_token',
            refresh_token: refreshToken,
          }),
    revoke: async (ctx, credentials) => await revoked(ctx, basic, credentials),
  };
}
