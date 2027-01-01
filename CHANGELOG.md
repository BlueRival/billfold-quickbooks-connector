# Change log

## 0.1.6 - 2027-01-01

- SECURITY.md says that version 0 is strictly for non-production use, and that all our software is used at your own risk and has no warranty.
- SECURITY.md no longer promises a time for an answer or a fix for version 0.

## 0.1.5 - 2026-12-29

- Fixed: a new record in a foreign currency without `exchangeRate` was saved at the rate 1. It gets the rate that QuickBooks has for its day, and is refused when there is none.

## 0.1.4 - 2026-12-29

- `books.transfers` reads, creates, changes and deletes transfers between two accounts, and reads, changes and deletes payments of credit cards.
- Ledger lines of transfers and of credit card payments have the source `transfer`. They were `bank_transaction` and `other`.
- Needs `@billfold/server` 0.1.5 or later.

## 0.1.3 - 2026-12-29

- Files attached to records can be listed, downloaded, added and removed.
- The connector needs `@billfold/server` 0.1.4 or later in 0.1.

## 0.1.2 - 2026-12-28

- Bank transactions can be read, created, changed and deleted.
- Webhooks for purchases, deposits, sales receipts and refund receipts name bank transactions.
- The `sourceId` of a ledger line that comes from a bank transaction is the id of that bank transaction, with its kind in front.
- The connector needs `@billfold/server` 0.1.3 or later in 0.1.

## 0.1.1 - 2026-12-28

- Estimates and purchase orders can be read, created, changed and deleted.
- Webhooks for estimates and purchase orders are read.
- The connector needs `@billfold/server` 0.1.2 or later in 0.1.

## 0.1.0 - 2026-12-28

- First release for use. It needs `@billfold/server` 0.1. Before 1.0.0 a new minor version may change how you use it, and a new revision does not.

## 0.0.40 - 2026-12-28

- The license is now the Apache License 2.0, which includes a patent grant. It was MIT. Versions up to 0.0.39 keep the MIT license.

## 0.0.39 - 2026-12-27

- Internal: Codecov checks the coverage floor of 90 percent.

## 0.0.38 - 2026-12-27

- Works with `@billfold/server` 0.0.88.

## 0.0.37 - 2026-12-27

- Added: create tax rates in a US company without automated sales tax.
- Needs `@billfold/server` 0.0.86 or newer.

## 0.0.36 - 2026-12-27

- Added: read, create and delete refunds of credit notes, unused payments and vendor credits.
- Fixed: a payment that was used for a refund no longer makes the list of payments fail.
- Needs `@billfold/server` 0.0.84 or newer.

## 0.0.35 - 2026-12-27

- Internal: no test calls the vendor.

## 0.0.34 - 2026-12-27

- Classes and departments can be created, renamed, moved, archived and restored as tracking options.
- `@billfold/server` 0.0.78 or later is needed.

## 0.0.33 - 2026-12-27

- Internal: coverage has a floor of 90 percent, and the tests are no longer counted.

## 0.0.32 - 2026-12-27

- Internal: the live test of the aged reports no longer fails when a journal entry names a contact.

## 0.0.31 - 2026-12-27

- Internal: the live tests use the shared helpers of the testkit.

## 0.0.30 - 2026-12-27

- A payment that names a journal entry whose lines cancel out is refused with the right reason, and such an entry no longer counts as owed.

## 0.0.29 - 2026-12-27

- Internal: Bump oxlint from 1.98.0 to 1.99.0

## 0.0.28 - 2026-12-27

- Fixed: a list with archived tax rates held an inactive one twice.

## 0.0.27 - 2026-12-27

- Added: use credits and journal entries in new payments and bill payments.

## 0.0.26 - 2026-12-27

- Added: change invoices, bills, credit notes, vendor credits and journal entries.

## 0.0.25 - 2026-12-27

- Internal: the recorder of the live tests reads an answer once.

## 0.0.24 - 2026-12-27

- Added: create, change and archive items.

## 0.0.23 - 2026-12-27

- Fixed: changes sent together with archiving an account or a vendor were lost.

## 0.0.22 - 2026-12-27

- Added: create invoices and credit notes whose amounts include tax, in companies outside the US.

## 0.0.21 - 2026-12-27

- Added: create documents with tax on top of their amounts, and documents in companies outside the US.

## 0.0.20 - 2026-12-27

- Internal: releases wait for the check of SonarQube Cloud.

## 0.0.19 - 2026-12-27

- Added: read the webhooks of QuickBooks Online with `readWebhook`.

## 0.0.18 - 2026-12-27

- Added: a create takes a `key`, so it can be sent again without a second record.

## 0.0.17 - 2026-12-27

- Internal: the size and complexity limits apply to all of the code.

## 0.0.16 - 2026-12-27

- Internal: the documents say who may approve a pull request.

## 0.0.15 - 2026-12-27

- Internal: use v0.0.8 of the shared release workflow.

## 0.0.14 - 2026-12-27

- Internal: the real run installs what its script needs.

## 0.0.13 - 2026-12-24

- QuickBooks: a tax inclusive document without inclusive line amounts no longer stops the list it is in.

## 0.0.12 - 2026-12-24

- QuickBooks: tax codes with a tax charged on another tax are listed, with their exact rate.

## 0.0.11 - 2026-12-24

- Journal lines have `taxAmount`, and journal entries with tax balance.
- Xero: a journal entry made with tax included shows amounts without tax.

## 0.0.10 - 2026-12-24

- QuickBooks: the currency of a new customer or vendor can be set.

## 0.0.9 - 2026-12-24

- QuickBooks: outside the US, every tax rate that a record names can be read, and the UK reverse charge rates are listed.

## 0.0.8 - 2026-12-24

- QuickBooks: the balance sheet works for UK companies.

## 0.0.7 - 2026-12-24

- QuickBooks: ledger lines of UK and Canadian companies have the right source type.

## 0.0.6 - 2026-12-24

- QuickBooks: the ledger and the reports computed from it work for a company that has applied a credit to an invoice.

## 0.0.5 - 2026-12-24

- QuickBooks: ledger lines and the general ledger show the right home currency amounts for transactions in a foreign currency, and include exchange gains and losses.

## 0.0.4 - 2026-12-24

- Core is now the npm package `@billfold/server`. Install it and import from it. The package `billfold` still works: it gives you everything from `@billfold/server`.

## 0.0.3 - 2026-12-24

- Internal: the live tests record the times of their requests and answers.

## 0.0.2 - 2026-12-24

- Internal: Bump fast-check from 4.11.0 to 5.0.1
