# @billfold/quickbooks

<img src="https://bluerival.com/oss/billfold/_assets/_mascot/icon_center_300.png" alt="The Billfold emperor penguin" width="180" align="right">

[![Release](https://github.com/BlueRival/billfold-quickbooks-connector/actions/workflows/release.yml/badge.svg)](https://github.com/BlueRival/billfold-quickbooks-connector/actions/workflows/release.yml)
[![codecov](https://codecov.io/gh/BlueRival/billfold-quickbooks-connector/branch/main/graph/badge.svg)](https://codecov.io/gh/BlueRival/billfold-quickbooks-connector)
[![Quality Gate Status](https://sonarqube.us/api/project_badges/measure?project=BlueRival_billfold-quickbooks-connector&metric=alert_status)](https://sonarqube.us/summary/new_code?id=BlueRival_billfold-quickbooks-connector)
[![OpenSSF Scorecard](https://api.scorecard.dev/projects/github.com/BlueRival/billfold-quickbooks-connector/badge)](https://scorecard.dev/viewer/?uri=github.com/BlueRival/billfold-quickbooks-connector)
[![Socket Badge](https://badge.socket.dev/npm/package/@billfold/quickbooks)](https://badge.socket.dev/npm/package/@billfold/quickbooks)

**Reads and writes the books of a QuickBooks Online company through the one interface of Billfold.**

[Documentation](https://bluerival.com/oss/billfold/quickbooks) | [Change log](https://github.com/BlueRival/billfold-quickbooks-connector/blob/main/CHANGELOG.md)

This is the QuickBooks Online connector for [Billfold](https://bluerival.com/oss/billfold). It is a test release: see "Known gaps".
Billfold is not affiliated with or endorsed by Intuit.

- **One export:** the package gives you `quickbooks`, which you pass to the functions of `@billfold/server`.
- **Companies inside and outside the US:** tested against sandbox companies in the US, Canada and the UK.
- **Typed:** ships its types, for `import` and for `require`.

<br clear="right">

## Install

```sh
npm install @billfold/server @billfold/quickbooks
```

Node.js 22.18.0 or newer. The first two numbers of the version must match those of `@billfold/server`.

## Quick start

```ts
import { startSignIn } from '@billfold/server';
import { quickbooks } from '@billfold/quickbooks';

const started = await startSignIn({
  connector: quickbooks,
  options: {
    clientId: 'your client ID',
    clientSecret: 'your client secret',
    environment: 'sandbox',
  },
  access: 'read',
  redirectUri: 'https://app.test/callback',
  state: 'a value that ties the answer to this user',
});
if (started.ok) {
  console.log(started.value.url); // Send the user to this address.
}
```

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

## Webhooks

`readWebhook` of `@billfold/server` reads the webhooks of QuickBooks Online. Turn them on for the app in the Intuit
developer portal, and pass the verifier token shown there as `secret`. Intuit sends them for every type of record this
connector reads, apart from tax rates, tracking categories and ledger lines. This was tested with the bodies that Intuit
documents, not yet with a webhook that Intuit sent.

## Known gaps

- Accounts and contacts are read, created, changed and archived. An account's type is set on create only, and so are a
  contact's role, currency and addresses. A contact's tax number is not read or written.
- Invoices, bills, credit notes, vendor credits and journal entries are read, created, changed and deleted. Payments and
  bill payments are read, created and deleted. Each is posted as it is created.
- A change of a document or a journal entry keeps its currency, and a document keeps its contact. New lines replace all
  lines. They are refused for a document that has a class, a discount or a line with only a description, and for a
  journal entry with tax, because this connector does not write those and they would be lost. A document that was voided
  is not changed, and the number of a document can be replaced, not removed.
- A new document can have tax on top of its amounts, with a tax rate on its lines. In a US company, invoices and credit
  notes only, with one tax rate for the whole document. Outside the US, QuickBooks needs a tax rate on every line.
- Amounts that include tax are written on invoices and credit notes outside the US only. QuickBooks does not give such
  amounts back for a bill or a vendor credit, and a US company does not take them.
- A new payment can use credit notes and journal entries together with money, and a new bill payment vendor credits and
  journal entries. A bill payment that uses a credit comes to exactly the bills less the credits, because QuickBooks
  changes any other amount.
- Tax rates are read, not yet written. Classes and departments are created and changed as tracking options; the two
  categories are fixed.
- A new item is a service or a non-inventory item. An inventory item is read and changed, not created, and no item
  becomes one. Each side of an item, its sales and its purchases, needs an account. An item that is only bought has no
  description but that of its purchase. A description can be replaced, not removed. In the US an item is not given a
  tax rate.
- Deleted records are listed for transactions only, from the last 30 days.

## Live tests

The live tests run the client suite against a QuickBooks sandbox company, use credits and journal entries in its payments,
and compare the reports of QuickBooks with the
ones that core computes. They do not run with the unit tests.

```sh
npm run test:live
```

Run `npm run sign-in` once before them. It signs you in to the sandbox company, prints its ID and writes the credentials
file. Both need these environment variables:

| Variable                      | What it holds                                                                                            |
| ----------------------------- | -------------------------------------------------------------------------------------------------------- |
| `QUICKBOOKS_CLIENT_ID`        | The sandbox client ID of your app.                                                                       |
| `QUICKBOOKS_CLIENT_SECRET`    | The sandbox client secret of your app.                                                                   |
| `QUICKBOOKS_ENVIRONMENT`      | `sandbox`. The tests refuse any other value.                                                             |
| `QUICKBOOKS_COMPANY_ID`       | The ID of the sandbox company, which `npm run sign-in` prints.                                           |
| `QUICKBOOKS_CREDENTIALS_FILE` | The path of the file for the credentials. Each refresh writes it again.                                  |
| `QUICKBOOKS_REDIRECT_URI`     | Only for `npm run sign-in`: a redirect URI of your app.                                                  |
| `QUICKBOOKS_RECORD_TO`        | Optional. The path of a file to append each request and answer to, with their times, one JSON line each. |

The recording keeps no headers and no bodies of sign-in calls, but it holds the sandbox company's data. Scrub it before
any of it goes into the repository.

The client suite creates records in the sandbox company and leaves them there. Use a sandbox company that holds nothing
you need.

## Versions and Support

| Version | Branch | What to expect                                  |
| ------- | ------ | ----------------------------------------------- |
| `0.x`   | `main` | Any release may change how you use the package. |

## Contribute

[CONTRIBUTING.md](https://github.com/BlueRival/billfold-quickbooks-connector/blob/main/CONTRIBUTING.md) covers how to build
and test the connector, how to open a pull request, who may merge it and how a change is released.

## Security

Report a vulnerability privately as described in
[SECURITY.md](https://github.com/BlueRival/billfold-quickbooks-connector/blob/main/SECURITY.md).

## License

MIT. See [LICENSE](https://github.com/BlueRival/billfold-quickbooks-connector/blob/main/LICENSE).
