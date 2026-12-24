# @billfold/quickbooks

The QuickBooks Online connector for [Billfold](https://bluerival.com/oss/billfold). It is not finished: see "Known gaps".

## Register an app at Intuit

1. Sign in at https://developer.intuit.com and create an app for the QuickBooks Online Accounting API.
2. On the app's "Keys and credentials" page, copy the client ID and client secret. Sandbox and production have
   different keys.
3. Add your host's sign-in callback URL to the app's redirect URIs.

## Settings

| Key            | What it is                                                |
| -------------- | --------------------------------------------------------- |
| `clientId`     | The client ID from the app's "Keys and credentials" page. |
| `clientSecret` | The client secret from the same page.                     |
| `environment`  | `sandbox` for test companies, `production` for real ones. |

## Scopes

Sign-in asks for `com.intuit.quickbooks.accounting`, the one scope of the Accounting API. It has no read-only form,
so a connection made for reading can also write.

## Limits

Billfold keeps each company under Intuit's limits of 500 requests per minute and 10 requests per second.

## Known gaps

- Invoices, bills, credit notes, vendor credits, payments, bill payments and journal entries are read, not yet
  written.
- A contact's addresses are written on create only.
- Deleted records are listed for transactions only, from the last 30 days.

## Live tests

The live tests run the client suite against a QuickBooks sandbox company. They do not run with the unit tests.

```sh
npm run test:live -- test/live/quickbooks
```

They need these environment variables:

| Variable                   | What it holds                                                                                            |
| -------------------------- | -------------------------------------------------------------------------------------------------------- |
| `QUICKBOOKS_CLIENT_ID`     | The sandbox client ID of your app.                                                                       |
| `QUICKBOOKS_CLIENT_SECRET` | The sandbox client secret of your app.                                                                   |
| `QUICKBOOKS_ENVIRONMENT`   | `sandbox`. The tests refuse any other value.                                                             |
| `QUICKBOOKS_TOKENS_FILE`   | The path of a JSON file with the tokens of a signed-in sandbox company.                                  |
| `QUICKBOOKS_RECORD_TO`     | Optional. The path of a file to append each request and answer to, with their times, one JSON line each. |

The tokens file holds Intuit's token answer as it came, plus two fields:

```json
{
  "access_token": "...",
  "refresh_token": "...",
  "expires_in": 3600,
  "x_refresh_token_expires_in": 8726400,
  "token_type": "bearer",
  "realmId": "the company id from the sign-in callback",
  "obtainedAt": "2026-01-01T00:00:00+00:00"
}
```

The tests write refreshed tokens back to the same file. Keep it outside the repository, readable only by you.

The recording keeps no headers and no bodies of sign-in calls, but it holds the sandbox company's data. Scrub it before
any of it goes into the repository.

The client suite creates records in the sandbox company and leaves them there.
Use a sandbox company that holds nothing you need.
