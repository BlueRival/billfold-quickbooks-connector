# @billfold/quickbooks

<img src="https://bluerival.com/oss/billfold/_assets/_mascot/icon_center_300.png" alt="The Billfold emperor penguin" width="180" align="right">

[![Release](https://github.com/BlueRival/billfold-quickbooks-connector/actions/workflows/release.yml/badge.svg)](https://github.com/BlueRival/billfold-quickbooks-connector/actions/workflows/release.yml)
[![codecov](https://codecov.io/gh/BlueRival/billfold-quickbooks-connector/branch/main/graph/badge.svg)](https://codecov.io/gh/BlueRival/billfold-quickbooks-connector)
[![Quality Gate Status](https://sonarqube.us/api/project_badges/measure?project=BlueRival_billfold-quickbooks-connector&metric=alert_status)](https://sonarqube.us/summary/new_code?id=BlueRival_billfold-quickbooks-connector)
[![OpenSSF Scorecard](https://api.scorecard.dev/projects/github.com/BlueRival/billfold-quickbooks-connector/badge)](https://scorecard.dev/viewer/?uri=github.com/BlueRival/billfold-quickbooks-connector)
[![Socket Badge](https://badge.socket.dev/npm/package/@billfold/quickbooks)](https://badge.socket.dev/npm/package/@billfold/quickbooks)

**Reads and writes the books of a QuickBooks Online company through the one interface of Billfold.**

[Documentation](https://bluerival.com/oss/billfold/quickbooks) | [Change log](https://github.com/BlueRival/billfold-quickbooks-connector/blob/main/CHANGELOG.md)

This is the QuickBooks Online connector for [Billfold](https://bluerival.com/oss/billfold). This is its first release: "Known gaps" lists what it does not do yet.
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
connector reads, apart from tax rates, tracking categories, ledger lines and the payments of credit cards, which are transfers. This was tested with the bodies that Intuit
documents, not yet with a webhook that Intuit sent.

## Known gaps

- Accounts and contacts are read, created, changed and archived. An account's type is set on create only, and so are a
  contact's role, currency and addresses. A contact's tax number is not read or written.
- Invoices, bills, credit notes, vendor credits, estimates, purchase orders, bank transactions, transfers and journal entries are read,
  created, changed and deleted. Payments, bill
  payments and refunds are read, created and deleted. Each is posted as it is created.
- A change of a document or a journal entry keeps its currency, and a document keeps its contact. New lines replace all
  lines. They are refused for a document that has a class, a discount or a line with only a description, and for a
  journal entry with tax, because this connector does not write those and they would be lost. A document that was voided
  is not changed, and the number of a document can be replaced, not removed.
- Bank transactions are purchases, deposits, sales receipts and refund receipts. Money that is spent is created as a purchase, and
  money that is received as a deposit, or as a credit on a credit card. Deposits that only bring in payments that waited
  are left out. The lines of a sales receipt or a refund receipt cannot be changed.
- A new record in a foreign currency without an exchange rate gets the rate that QuickBooks has for its day. When QuickBooks has none, as
  for a day in the future, the create is refused and asks for a rate.
- Transfers are the transfers and the credit card payments of QuickBooks. A new one is a transfer. Its accounts can be any on the
  balance sheet but receivables and payables. A transfer from an account in a foreign currency to one in the home currency can
  be created; one in the other direction is read only, apart from its date and its memo. The
  reference is that of a credit card payment, and is not written.
- An estimate and a purchase order are open once they are created. Their status can be changed to any other, and neither
  can be voided. QuickBooks keeps no expected date of a purchase order.
- A new document can have tax on top of its amounts, with a tax rate on its lines. In a US company, invoices, estimates
  and credit notes only, with one tax rate for the whole document. Outside the US, QuickBooks needs a tax rate on every line.
- Amounts that include tax are written on invoices, estimates and credit notes outside the US only. QuickBooks does not
  give such amounts back for a bill, a vendor credit or a purchase order, and a US company does not take them.
- A new payment can use credit notes and journal entries together with money, and a new bill payment vendor credits and
  journal entries. A bill payment that uses a credit comes to exactly the bills less the credits, because QuickBooks
  changes any other amount.
- A refund of a customer is an expense on the receivable account in QuickBooks, and a refund from a vendor a deposit on the
  payable account, each tied to a credit by a payment of 0. Billfold reads the two together as one refund and leaves
  that payment out. A new refund pays back one credit note, one vendor credit or one unused payment, with its whole
  amount.
- A deposit that also holds other money is not read as a vendor refund. A refund receipt is a sale that is paid back at
  once, and is not read. The list of deleted refunds can name other purchases and deposits that were deleted.
- A tax rate can be created in a US company that does not use automated sales tax, for sales and for the tax authority of a
  rate that is there already. QuickBooks lets no app change, archive or delete one. Outside the US a new one would be on no
  line of the tax return, and with automated sales tax QuickBooks replaces it, so there it is not offered.
- Classes and departments are created and changed as tracking options; the two
  categories are fixed.
- A new item is a service or a non-inventory item. An inventory item is read and changed, not created, and no item
  becomes one. Each side of an item, its sales and its purchases, needs an account. An item that is only bought has no
  description but that of its purchase. A description can be replaced, not removed. In the US an item is not given a
  tax rate.
- Files are listed, downloaded, added and removed on every type but accounts, tax rates and tracking options, which hold none in
  QuickBooks. A file can have up to 99,000,000 bytes, and is a PDF, an image (PNG, JPEG, GIF or TIFF), a text, CSV or XML file, or
  an Office document. Its name needs the ending of its type. A note without a file is left out. A file that is on
  several records is taken from the one record only.
- Deleted records are listed for transactions only, from the last 30 days.

## Versions and Support

| Version | Branch | What to expect                                          |
| ------- | ------ | ------------------------------------------------------- |
| `0.x`   | `main` | A new minor version may change how you use the package. |

## Contribute

[CONTRIBUTING.md](https://github.com/BlueRival/billfold-quickbooks-connector/blob/main/CONTRIBUTING.md) covers how to build
and test the connector, how to open a pull request, who may merge it and how a change is released.

## Security

Report a vulnerability privately as described in
[SECURITY.md](https://github.com/BlueRival/billfold-quickbooks-connector/blob/main/SECURITY.md).

## License

Apache License 2.0. If you need a different license, write to oss@bluerival.com and we will discuss the details.

See [LICENSE](https://github.com/BlueRival/billfold-quickbooks-connector/blob/main/LICENSE) and [NOTICE](https://github.com/BlueRival/billfold-quickbooks-connector/blob/main/NOTICE). Versions up to 0.0.39 keep the MIT
license they were released under.
