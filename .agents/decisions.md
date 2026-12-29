# Decisions for the QuickBooks Online connector

What is decided for QuickBooks Online, and what is not settled yet. The design of the library, the contract that a
connector keeps and the unified model are in the core repository, https://github.com/BlueRival/billfold, under
`.agents/`.

- Notes: `vendor.md`.
- The id `quickbooks` means QuickBooks Online. `quickbooks-desktop` is kept for the desktop product, which is a different
  system with its own connector if it is ever built. It is not planned.
- Auth: OAuth 2.0 authorization code. One company (realm) per sign-in. The realm id comes in the
  callback and is stored in `tenant.tenantId`. Refresh token rotates periodically: always store the one
  returned. Revoke endpoint exists.
- Environments: sandbox and production base URLs, chosen by a `choice` config field `environment`.
- Contacts: Customer and Vendor are separate entities. `contactRoles: separate`; ids composed as `customer:<id>`,
  `vendor:<id>`.
- Objects: Account, Customer, Vendor, Item, TaxCode/TaxRate (read), Class, Department (tracking), Invoice,
  CreditMemo, Payment, Bill, VendorCredit, BillPayment, JournalEntry.
- Kinds with no unified equivalent, left out of lists and `not_found` on `get` (decided on BlueRival/billfold#7): Non-Posting accounts
  (any AccountType the account map does not name), and items of the types Category, Group, Bundle, Other Charge,
  Discount and any other type than Inventory, NonInventory and Service.
- Sync: queries filter on `MetaData.LastUpdatedTime` (`reliable`). Deletes from Change Data Capture, which reaches
  back 30 days: `deletedWithinDays: 30`.
- Settled 2026-12-20 by sandbox calls: an Account's shown `LastUpdatedTime` can be up to a second later than the time
  the filter compares. `>=` with the shown time leaves the account out; `=` and `>=` half a second earlier find it.
  Customer, Vendor, Item, Invoice, Bill, JournalEntry and Payment are found by `>=` with their shown time. Every list
  asks from one second before `modifiedSince` and drops the records shown as changed before it.
- Payments used for journal entries (decided on BlueRival/billfold#7): a Payment or BillPayment line can link a JournalEntry. Settled by
  sandbox calls on 2026-12-20: the line's Amount is positive whichever way the entry moved the balance (a payment of 30
  for an entry charging the customer 50 and one crediting 20 left nothing unapplied). So the connector reads the linked
  entries (`select * from JournalEntry where Id in (...)`) and their accounts, and signs each allocation by the net of
  the entry's lines for that contact on Accounts Receivable (debit adds) or Accounts Payable (credit adds). An entry
  that cannot be read, or whose net for the contact is zero, makes the record `response_invalid`.
- `IN` lists (sandbox calls, 2026-12-20): the query page states no limit. The limit is the length of the URL, not
  the number of values: 500 ids (a URL of about 6,000 characters) are answered, 1,000 are refused with 400 and 2,000
  with 414. The connector asks for 100 ids at a time.
- Tax rates: a unified tax rate is a TaxCode, because lines and items name a TaxCode. Its `ratePercent` is the exact
  decimal sum of what each TaxRate of the code charges. The code that is not taxable (NON) is 0 percent.
  `appliesTo` says which of the sales and purchase rate lists have rates. A code is left out when it has no rates
  (TAX and the other pseudo codes), when its sales and purchase rates differ, when it names a rate that has no value,
  or when a rate is charged in a way that is not known. `modifiedSince` is `none`, because a change to a TaxRate does not change the code.
- Settled by sandbox calls on 2026-12-20: only `select * from TaxCode` with no filter answers with the pseudo codes
  TAX, NON and CustomSalesTax; any `WHERE` leaves them out. The TaxCode query ignores `MAXRESULTS`, so a list is one
  page. `where Active = false` answers with the inactive codes. `GET taxcode/NON` and `taxcode/TAX` answer fault
  2030, so a read of one code reads the list. An `IN` list naming NON or TAX answers fault 2090. Every rate list is
  an object `{TaxRateDetail: [...]}`.
- Compound taxes, settled in a Canadian sandbox company on 2026-12-24 (BlueRival/billfold#144). A rate charged `TaxOnTax` is charged on
  the tax just before it, in the order of `TaxOrder`; one charged `TaxOnAmountPlusTax` on the amount and the tax just
  before it. Earlier taxes do not count: on an invoice of 100, 13 and 10 percent on the amount and then 5 percent on
  amount plus tax gave 5.50, which is 5 percent of 110. Each tax is rounded to the cent on the document.
- A document kept as `TaxInclusive` whose lines have no `TaxInclusiveAmt` is read as tax exclusive (BlueRival/billfold#244). QuickBooks takes
  one: `Amount` is without tax there, and the tax is added to it (Canadian sandbox company, 2026-12-24).
- The tax of a new document, settled in sandbox companies in the US, Canada and the UK on 2026-12-26. QuickBooks works
  out the tax. Only a US company has the pseudo code TAX, so a create reads the tax codes and tells the two apart by it.
  - US: a line takes TAX or NON only (fault 6100), and the document names the code in `TxnTaxCodeRef`. TAX without that
    code is saved with no tax and no error. A bill or vendor credit keeps both and charges no tax, with no error, so a
    tax on a purchase is refused. A document kept as `TaxInclusive` is refused (fault 6000).
  - Outside the US: every line needs a tax code. Without one an invoice or a bill is refused (fault 6000, no element), so
    a document there never has tax mode `none`.
  - Amounts that include tax (`TaxInclusive`, #17): `Amount` is without tax and `TaxInclusiveAmt` with it. QuickBooks adds
    the tax up itself, and the total can be some cents off the amounts that were given (9.99 with 20 percent in it became
    10.00). It keeps the tax it is given only with `TotalTax` and a `TaxLine` for every rate of every code; a missing one
    is fault 6000. So the adapter works out the tax: for each code, the amounts less the same amounts without tax, each
    rounded on its own; the last rate of a code takes what rounding leaves. The totals were exact for every rate of
    both companies, alone and mixed.
  - Such a line needs `Amount` to be `UnitPrice` times `Qty` (fault 6070), so `UnitPrice` is without tax too, and is made
    from the amount. It is kept to seven decimals. A unified unit price has the tax that its amount has, so it is read as
    `TaxInclusiveAmt` divided by `Qty`: 3.333 written on an amount of 10.00 for 3 is read as 3.3333333.
  - A bill or vendor credit gives no `TaxInclusiveAmt` back, so it is read as tax exclusive, and is not written with
    amounts that include tax.
- Inactive tax codes (issue 9, UK sandbox, 2026-12-26, one code switched off on the VAT rates page; the API cannot do
  it): the plain TaxCode query, `where Active = false` and `GET taxcode/<id>` all answer with it, with `Active` false
  and `Hidden` true. Its TaxRates stay active. The connector takes inactive codes out of the plain query and adds those
  of `where Active = false` only when archived records are asked for, so each code is listed once.
- Tax rates of lines and items: a line's `TaxCodeRef` is its `taxRateId`. On a US line it is TAX or NON, and TAX
  stands for the document's `TxnTaxDetail.TxnTaxCodeRef` (the XSD: the US model has "a single tax code for the entire
  transaction"); a TAX line of a document without one has no tax rate. An item's `SalesTaxCodeRef` and
  `PurchaseTaxCodeRef` are its side's `taxRateId`, apart from TAX. A US item names neither; one that is not `Taxable`
  has the sales tax rate NON. Journal lines carry `TaxCodeRef` only outside the US and Canada (the XSD). An account's
  `TaxCodeRef` is QuickBooks Desktop only (Product: QBW), so `taxRateId` is not read for accounts.
- Settled by sandbox calls on 2026-12-20 (a US company): lines name only TAX or NON; invoices and estimates carry
  `TxnTaxCodeRef` on most TAX documents; bills, expenses and vendor credits are all NON; journal lines, items and
  accounts carry no tax code. Of the sales lines of items that are not `Taxable`, 31 were NON and 7 TAX, so `Taxable`
  is the item's default, not a rule for its lines.
- Tax codes outside the US (sandbox companies in the UK and Canada, 2026-12-23, BlueRival/billfold#144 and BlueRival/billfold#224): items, lines and
  journal lines name codes of the company's own list, by number, and there are no pseudo codes in it. A line without a
  tax code still comes back as NON, and is read without a tax rate; `GlobalTaxCalculation` on the document tells that it
  is not a US one. An item without a code has none; `SalesTaxIncluded`, which no US item has, tells the same. A UK
  reverse charge code holds the rates 20 and -20 for purchases and is read as 0 percent. A journal line with tax has the
  amount without tax in `Amount` and the tax in `TaxAmount` (BlueRival/billfold#226), also
  when the entry was sent as tax inclusive.
- Concurrency: `SyncToken` maps to `version`; `optimisticConcurrency: true`. Updates are sparse updates.
- Reports: native trial balance, profit and loss and balance sheet, on the accrual and cash basis, and native aged
  receivables and payables for any day (AgedReceivables and AgedPayables with `report_date` and
  `aging_method=Report_Date`). The general ledger is computed. Ledger lines come from the General Ledger report (or
  TransactionList detail), which also serves the live cross-check of native against computed.
- The QuickBooks trial balance and balance sheet fold the net income of every earlier fiscal year into the retained
  earnings account. Both handlers read that income with a profit and loss from 1900-01-01 to the day before the
  fiscal year starts. The balance sheet handler splits it out as `retainedEarnings`, so it and the account's own
  balance come apart as the unified model has them. The trial balance handler moves it back to the income and
  expense accounts, so the trial balance covers every ledger line up to `asOf` with no close, as
  `architecture.md` section 6 has it, and an account that comes to zero is left out.
  The retained earnings account is the one with sub type `RetainedEarnings`; a company with none, or with more than
  one, gives `response_invalid`. A statement group the handler does not know that holds an account also gives
  `response_invalid`, so an amount is never dropped or placed with the wrong sign.
  The groups of the balance sheet depend on the country: those of the US, Canada and the UK are known (sandbox,
  2026-12-23, BlueRival/billfold#222). A company elsewhere may have others, and then its balance sheet gives `response_invalid`.
- Limits: 500 requests per minute per realm and 10 per second per realm. No concurrency limit is declared (see the
  sandbox calls below).
- First adapter: `v3-75` (`minorversion=75`, sent on every request). A later minor version is a new adapter when it
  changes anything the connector reads or writes.
- Settled by sandbox calls on 2026-12-20: a stale `SyncToken` answers 400 with Fault code 5010 (`conflict`); a missing
  object answers 400 with code 610 (`not_found`); `CompanyInfo.Country` is a two-letter code and `DefaultTimeZone` an
  IANA name. A 429 can carry a second, lower-case body form (`fault.error[].code` 3001).
- Deleted transactions: one cdc request per entity. An answer that may have been cut at the documented 1000 cap
  (totalCount above what it holds, or no totalCount and 1000 records) is refused with `response_invalid`, never passed
  on as complete.
- Settled by sandbox calls on 2026-12-20 (BlueRival/billfold#141): there is no concurrency limit below 12. Waves of 8 to 12
  parallel calls, each wave 3 seconds after the one before, were all answered 200. Waves sent back to back were
  refused with 429 (fault 3001, ThrottleExceeded) from the wave of 10 on: that is the limit of 10 per second, which
  explains the earlier reading of about 6 parallel calls. No 403 came back.
- Ledger lines: from the General Ledger report, accrual basis. Reports have no paging and an answer holds at most
  400,000 cells (Developer FAQ), so a page asks for the whole range left and halves the window while the answer is
  cut: it carries the notice of a cut, or holds 200,000 cells or more, since the FAQ does not say how cells are
  counted. A day still cut gives `response_invalid`. The cursor holds the next day and twice the window that fit. Tracking comes from the columns `klass_name` and `dept_name`, which the page names
  for class and location tracking. Sandbox, 2026-12-21: each cell holds the name and the `Id` of the Class or
  Department, and an empty name and id on a posting without one; the report answers a tracking column only while
  the company tracks it, leaving it out with no error otherwise; and it puts the columns in its own order, not the
  order asked for. So both are always asked for and read where present. The report has no
  posting id, so a line's id is built from transaction type, transaction id, account, side and amount, with a count
  for equal postings. The source type is read from the display text of the transaction type; any other text is
  `other`. The text depends on the country (sandbox, 2026-12-23, BlueRival/billfold#223): the UK has "Credit Note", "Supplier
  Credit", "Cheque" and "Bill Payment (Cheque)"; Canada has "Supplier Credit", "Cheque Expense" and "Bill Payment
  (Cheque)". Other countries and languages were not seen; a name not known gives `other`, with right amounts.
- Ledger amounts in several currencies (sandbox companies in the UK, Canada and the US, 2026-12-23, BlueRival/billfold#221): in
  a company with several currencies the columns `debt_amt` and `credit_amt` hold the amount in the currency of the
  transaction (`amount`), `currency` names it, and `debt_home_amt` and `credit_home_amt` hold the home amount
  (`homeAmount`), which adds up to zero over all lines. A company with one currency leaves those three out, with no
  error, and `debt_amt` and `credit_amt` are its home amounts. A line that exists in the home currency only, such as an
  exchange gain, is in the home currency, whatever currency its row names.
- Create with a key: the host's key is the `requestid`. The same one gave the first record back after 24 hours, also with
  another body and also after the record was deleted (sandbox, 2026-12-24 and 2026-12-25), so `createKeySeconds` is
  86,400: what was measured.
  - A payment sent again looks like too much, because the first one lowered what its documents owe, and QuickBooks cuts
    a payment that is too much with no error. So before such a payment is refused, its key is sent with an empty body.
    A key that was used answers its record. A new one answers fault 2020 and makes nothing (sandbox, 2026-12-25).
- Account writes (sandbox calls, 2026-12-20): every write without a key from the host sends a new `requestid`, so a retry returns the first answer
  and never writes twice; writes are `retrySafe`. Create sends Name and AccountType; `current_asset` is sent with the
  sub type `OtherCurrentAssets` and `inventory` with `Inventory`, so the account reads back as the type written.
  `fixed_asset` is sent with `OtherFixedAssets` and `equity` with `OwnersEquity` (sandbox, 2026-12-19): without a
  sub type, QuickBooks refuses a Fixed Asset (6000, "unable to parse") and gives an Equity account a sub type that a
  company may have only once (6000). The other types take Intuit's default, which the sandbox accepted for each.
  Update is a sparse update at the expected version, or at the SyncToken read just before it. `type` is written on
  create only: a sparse update that sends a type alone is answered 200 and ignored, and a type changes only with a
  sub type to match. `currency` is not writable (CurrencyRef is read only; on create it is ignored without an error).
  Fault 6240 (duplicate name) is `rejected`/`duplicate_name`; 6000 (business rule, for example a duplicate AcctNum or a
  parent of another type), 2180 (a colon in the name) and 2050 (text too long) are `rejected`/`other`.
- Account parents (sandbox calls, 2026-12-20, BlueRival/billfold#141): a sub-account whose type differs from its parent's is
  refused (6000), so a host must give the parent's type. A parent that is not there is refused with fault 2010
  ("invalid or unsupported property"), which names no field, so the connector reads the parent first and refuses
  one that is not there with `rejected`/`other` on `parentId`, with nothing sent. A sub-account is archived by a
  sparse update with Active false; QuickBooks then adds " (deleted)" to its name. The 2010 once seen when archiving a
  sub-account did not come back.
- Archiving with other changes (issue 18, sandbox, 2026-12-26): an update that sends Active false keeps nothing else
  of an account, a vendor or an item, and reports no error; a customer keeps it. So the other changes are sent first,
  and the archiving follows in an update of its own. When the second fails, the first stays and the host gets the error.
- Classes and departments (issue 45, sandbox, 2026-12-27; both behave the same unless it says so): `ParentRef` alone makes a record
  a part of another one. An update needs the name, also a sparse one (2020), so the record is read first and its name is sent.
  Archiving adds " (deleted)" to the name and keeps other changes sent with it; restoring takes the addition away. A name
  of more than 90 characters is cut when it is archived. A change of an archived record that does not restore it is
  refused as `record_inactive`, since QuickBooks refuses it (6000) or ignores it. A record with others under it cannot be
  archived: 800 for a class and 2010 for a department are `record_in_use`. A colon in a new name makes a second record, so
  it is refused before anything is sent. The answer to a new department has no `MetaData`, so that answer has no times. A record cannot move back to the top: the unified model has no way to ask for it.
- Fault fields (BlueRival/billfold#7 item 5): a refusal names its field in `element`, by the QuickBooks name (seen in the sandbox: Name,
  AcctNum, ParentRef.value, DisplayName, PrimaryEmailAddr). Each writable entity has a table from that name to the
  unified path, built from the same list that writes the body, and the error's `issues` carry that path. An element
  the table does not hold, or an empty one, gives no path. Address fields have no entry, because the element does not
  say which address of the list it was.
- Contact writes (sandbox calls, 2026-12-20): create posts a Customer when `isCustomer` is true, else a Vendor. name,
  companyName, firstName, lastName, email, phone and website are written on create and update (DisplayName, CompanyName,
  GivenName, FamilyName, PrimaryEmailAddr.Address, PrimaryPhone.FreeFormNumber, WebAddr.URI). Addresses are written on
  create only: a billing address as BillAddr, a shipping address as ShipAddr. A vendor has no ShipAddr and one sent is
  dropped without an error, so the connector refuses a vendor's shipping address, and a second address of one kind,
  with `unsupported` on `addresses.<n>.kind`. Update is a sparse update. Faults: 6240 (a name another customer, vendor
  or employee has) is `rejected`/`duplicate_name`; 2040 (a colon in the name) and 2210 (an email address without @ and
  a dot) are `rejected`/`other`. A stale SyncToken on a vendor answers 400 with an empty code and a message that starts
  with `StaleObjectError`; it is `conflict`.
- Contact fields settled by sandbox calls on 2026-12-20 (BlueRival/billfold#141): addresses stay create-only. An address sent
  on update replaces the whole address, with a new Id, even when it carries the old Id and one changed field; an
  address cannot be removed (`ShipAddr: null` is ignored and `{}` leaves the old Id and Line1). A vendor's AcctNum is
  `accountNumber`. A vendor's TaxIdentifier reads back masked (all but the last four characters are X), so it is not
  `taxNumber`: `taxNumber` is listed as not readable and is not written.
- The currency of a contact (sandbox companies in the US, the UK and Canada, 2026-12-23, BlueRival/billfold#225): CurrencyRef is
  honored on create, also for a currency the company has not used before; without it the contact gets the home
  currency. A company without multicurrency accepts its home currency only and refuses another with 6000. CurrencyRef on
  update is ignored without an error, so `currency` is create-only.

- Sandbox findings of 2026-12-19 (BlueRival/billfold#7, BlueRival/billfold#43, BlueRival/billfold#45):
  - Change Data Capture leaves out a change made in the second `changedSince` names, so the connector sends it one
    second early.
  - A transaction delete does not check the SyncToken. The connector reads the record first, which also answers
    `not_found` (fault 610) before anything is sent, and compares its SyncToken with the version that the host expects
    (issue 14).
  - Without multicurrency, a transaction sent in another currency or at another rate is saved in the home currency
    with no rate and no error, and a rate of 1 reads back as nothing. Inspection lists the home currency only and
    `exchangeRate` as not writable.
  - A company over its plan's account limit answers fault -11283 on an account create.
  - `AccountingInfoPrefs` (class and location tracking) is sent only by companies on the Plus plan.
    It carries `ClassTrackingPerTxnLine` and `TrackDepartments` both, the one turned off as false (sandbox,
    2026-12-21), and the connector treats each on its own.
  - An invoice line sent without an item is saved with item 1. So a sales line requires an item, and the testkit
    gives line 1 an item when a line account cannot be written.
  - A document created with no tax code and zero tax reads back as tax mode `none`.
  - DocNumber and PaymentRefNum hold 21 characters; 22 is fault 6000 on a payment and 2050 on a document. PrivateNote
    holds 4000.
  - Fault 6270: an inventory item on a line dated before the item starts counting. Fault 6520: an inventory item line
    on a bill without a quantity. Fault 6430: an account of the wrong type for a payment (an expense account to
    deposit to, or to pay a check from). All three are `rejected`/`other`.
  - An item with a cost and no expense account is fault 6000 on a bill, so such an item has no purchase side.
  - A payment or bill payment line for more than the document still owes is cut to the balance with no error, and the
    rest is left unapplied. The connector reads each document's balance first and refuses `over_allocated`, counting
    earlier lines for the same document. A document that is not there (fault 610 on the read) is `rejected`
    (`other`) at `allocations.N.documentId` (BlueRival/billfold#115, the rule in `unified-model.md` section 9).
  - A bill payment with no lines is fault 2020; the connector refuses it before sending.
  - A bill payment of PayType Check accepts a credit card account and stores it. The connector chooses PayType from
    the account's type: a credit card account pays by credit card, any other account by check.
  - Payments and bill payments are created posted. A line pays an invoice or a bill, or uses a
    credit or a journal entry (issue 15).

- Records a document write names, decided 2026-12-20 (BlueRival/billfold#117):
  - Sandbox calls: an invoice or bill that names a customer, vendor, item or account that is not there is fault 2500
    ("Invalid Reference Id") and nothing is made. The fault names the field only for the item of a sales line; for
    the others its element is the record type ("Names element", "Accounts element", "Items element").
  - So before a document create, the adapter reads the contact and each distinct item and account the input names,
    once each, in field order. One not there (fault 610 on the read) is `rejected` (`other`) at its field
    (`contactId`, `lines.N.itemId`, `lines.N.accountId`) and nothing is sent. Any other failure of a read is
    answered as it is. A tax rate is checked
    against the tax codes before that. Tracking is not written, so it is not read.
  - Fault 2500 on any other write is `rejected` (`other`), not `internal`.

## Webhooks, decided 2026-12-25 (issue 10)

- An event names the type of its record. A type of record without webhooks in Intuit's list (tax codes) is not flagged, and an
  entity that is not a record of the unified model (an estimate, a deposit) names no type.
- Only the current body, a list of events, is read. Intuit's page says that it replaced an earlier one.
- Not settled until a real webhook is read: whether a payment also sends an event for the invoice whose balance it changes.

## Writes of items, decided 2026-12-26 (issue 16)

From calls to the US and the UK sandbox companies.

- A create needs a name, a type and an income or an expense account (fault 2020 without). Service and NonInventory can
  be created and changed into each other. Inventory needs an asset account, a quantity and a first day, which a unified
  item does not have, so it is not created. An inventory item cannot become another type (fault 2120).
- QuickBooks accepts these and loses something, so they are refused before anything is sent:
  - A colon in the name of a new item: "Hose:Repair" is saved as "Repair" under an item "Hose". On a change it is
    fault 6000.
  - A price or a description of an item with no income account: saved without it.
  - A purchase price of an item with no expense account: QuickBooks picks an account.
  - An empty `Description` or `PurchaseDesc` on a change: the old text stays. An empty `Sku` clears it.
- In the US a tax code is dropped with no error (a number) or refused with fault 2090 (`NON`), so the tax rates of an
  item are not written there. Outside the US an unknown one is fault 6000, which names nothing, so each is read first.
- An account that is not there is fault 2500, which does not say which one, so each is read first.
- A price is kept to 7 decimal places, and a longer one is rounded.
- An update reads the item first, because the accounts it already has decide what a change can hold.

## Changes of documents and journal entries, decided 2026-12-26 (issue 14)

From calls to the US, the Canadian and the UK sandbox companies. A change is a sparse update.

- It keeps what it does not name: the lines, the tax, the exchange rate and the due date, also when the date changes. A
  stale SyncToken is fault 5010, for every type.
- The lines it names replace all lines. No line needs its old Id. An empty list is fault 2250.
- New lines come with an empty `TxnTaxDetail`. Without it QuickBooks keeps the old tax with no error (a UK invoice of 100
  plus 20 changed to 40 came to 60), or refuses other tax codes (faults 3060 and 6000). With it the tax was right for the
  same code, another code, no tax and two codes, in Canada and the UK. In the US the tax code of the document takes its
  place.
- A bill and a vendor credit always name their vendor (fault 2020), so every change of a document names its contact.
- The contact is not changed. QuickBooks allows it, but takes the payments off the document and leaves the address of the
  first customer on it.
- The currency is not changed. In a UK company it is fault 6000 for a document in the home currency, and a US company
  ignores it with no error.
- An empty `PrivateNote` clears the memo. An empty `DocNumber` clears the number of a journal entry, and leaves that of a
  document as it was with no error, so it is refused there.
- A document with something that this connector does not write keeps its lines: a class, a discount, a line with only a
  description. So does a journal entry with tax. New lines would remove them with no error.
- A voided document is not changed. The memo that QuickBooks sets is all that shows the void, and new lines give the
  document an amount again.
- A document can come to less than what was paid on it. QuickBooks then keeps the rest of the payment as not used.
- Payments have no change in the unified model.

## Credits and journal entries in new payments, decided 2026-12-26 (issue 15)

From calls to the US, the UK and the Canadian sandbox companies.

- A payment line links a CreditMemo, a bill payment line a VendorCredit, and both a JournalEntry. `Amount` is positive for
  each. An invoice of 100 with a credit of 30 is a payment of 70, and one of 0 when the credit covers it all. A delete
  gives the invoice and the credit back what they had.
- QuickBooks changes these with no error, so they are refused before anything is sent:
  - More of a vendor credit or a journal entry than is left: the line is cut to what is left, or left out. For a vendor
    credit the total of the payment changes too (50 became 70). More of a credit memo is fault 6000.
  - A bill payment with a credit and another amount than the bills less the credits: that becomes the amount (10 became
    0, 20 became 5). A payment from a customer keeps its amount, and the rest is not used.
- A journal entry has no balance. Its `LinkedTxn` names the payments that used it, so what is left is its net on the
  account of the contact less their lines for it. An entry that something other than a payment used is refused, because
  what is left is not known.
- The amount for a journal entry is below zero when the entry is owed to the contact, as in the unified model. The other
  sign is refused.
- Credits that come to more than the documents are fault 6000. A document of another contact is fault 620.
- QuickBooks gives the lines back in an order of its own: what is owed first, and then the credits.

## Refunds, decided 2026-12-27 (issue 49)

From https://developer.intuit.com/app/developer/qbo/docs/workflows/manage-linked-transactions and calls by hand to the US
sandbox:

- `refund` is a `Purchase` whose lines are all on a receivable account, for a customer. `vendor_refund` is a `Deposit` whose
  lines are all on a payable account, from one vendor. Every other purchase and deposit is left out.
- Neither names what ties it to a credit, so the payments of its contact are read: `CustomerRef in (...)` and
  `VendorRef in (...)` work in a query. Tying a refund changes its `LastUpdatedTime` and its `SyncToken`.
- A credit memo is paid back by a `Payment` of 0 with a line for the refund and one for the credit, both positive. Money that a
  payment left unused is paid back by a line for the refund on that payment. A vendor credit is paid back by a
  `BillPayment` of 0, which still needs its bank account (fault 2020), so the deposit goes into a bank account.
- A payment that does nothing but tie is left out of the payments. A payment has less unused after a refund. Refunds take
  from the credits of a payment first, then from the payment.
- A purchase of `PaymentType` Cash or CreditCard is tied with the type `Expense`, one of Check with `Check`. The other type is
  fault 610. A new refund is always an expense.
- Credit memos and payments did not name their receivable account. A new refund uses the first account of that type in
  the currency.
- Deleting the money empties the payment of 0 and leaves it there, so that payment is deleted first.
- `DocNumber` and `CheckNum` hold 21 characters (faults 2050 and 6000).
- A new refund whose tie is refused is deleted again. When the answer to the tie is lost, a create sent again with its key goes
  on from there.
- Webhooks: the table of Intuit's page names `Purchase` and `Deposit`.

## New tax rates, decided 2026-12-27 (issue 51)

- Sandbox calls, 2026-12-27, of `taxservice/taxcode`: the header of `src/v3-75/tax-writes.ts` has what they answered.
- A create needs `reportedLikeId`: a rate for sales whose agency the new one gets. A code with the rates of two agencies is
  refused, because it does not tell which one is meant.
- It is offered in the US only. There a new TaxRate gets a `TaxReturnLineRef` by itself. In the UK company the rates of
  the system have one and a new rate has none, and no field takes it, so its tax would be missing from the VAT return.
- It is not offered where `TaxPrefs.PartnerTaxEnabled` is present, true or false: Intuit says that a company with automated
  sales tax hides the codes of an app and replaces them on a document. No company of that kind was at hand to try it.
- There is no update and no delete: the API answers fault 500, "Operation is not supported".
- Estimates and purchase orders (issue 61, sandbox companies in the US and the UK, 2026-12-28):
  - Statuses. Estimate: `Pending` open, `Accepted`, `Rejected` declined, `Converted` invoiced, `Closed` closed. Purchase order:
    `Open`, `Closed`. Any status follows any other. Neither has a draft or a void, and "Voided" in their note means nothing.
  - An invoice made from an estimate sets it to `Converted` in the US and to `Closed` in the UK. `LinkedTxn` names the invoice in
    both, so a closed estimate with an invoice reads as `invoiced`, also when a host writes `closed` to it.
  - A `TxnStatus` that is not known is ignored with no error; a `POStatus` that is not known is fault 2010.
  - New lines set a closed order to `Open`, unless `POStatus` comes with them, so the connector sends the status it had. An
    estimate keeps its status.
  - The `DueDate` and `ExpectedDate` of a purchase order are dropped with no error, so `expectedDate` is neither read nor written.
  - They have no `Balance`. The lines, the tax, the limits of the number and the note, the keys and the deleted list are as on
    invoices and bills: a US order drops its tax with no error, and an order does not give back `TaxInclusiveAmt`.
  - An item line of an order needs an item with a purchase account (fault 6000, "Select an account for this transaction.").

## Bank transactions, decided 2026-12-28 (issue 63)

From the pages of Purchase, Deposit, SalesReceipt and RefundReceipt, and calls by hand to the sandbox companies in the US, the
UK and Canada:

- Four entities are one type. `Purchase` is spent, or received when `Credit` is true. `Deposit` is received. `SalesReceipt` is
  received and `RefundReceipt` is spent. An id names its entity, for example `deposit:12`.
- Left out: a purchase or deposit that is a refund (issue 49), a `Transfer` (a type of its own, issue 67), and a deposit whose lines all bring in payments that
  waited (`LinkedTxn`, no `DetailType`). In a deposit with other lines too, such a line has no account.
- The list of deleted records names every deleted purchase and deposit, refunds too, because one that is gone does not say what
  it was.
- `CashBack` lowers `TotalAmt` and is not a line, so it is read as a line below zero. It needs a balance sheet account (fault
  6000).
- `DocNumber` of a purchase is the reference. A deposit has none: `CheckNum` on its lines is, and `Entity` on its lines is the
  contact, when there is one of them. Both references hold 21 characters (faults 2050 and 6000). A receipt has a number and
  `PaymentRefNum`; that of a refund receipt always answers "To Print", whatever was sent, so it is not written.
- New money: spent is a purchase. Received is a deposit, and on a credit card a purchase with `Credit`, because a deposit on a card
  is fault 6430. The account is a bank, a credit card or another current asset; an expense account is fault 6430. Receipts are not
  created, because a deposit holds the same money and needs no item and no customer.
- `PaymentType` follows the account: Cash on a card becomes CreditCard, and CreditCard on a bank account becomes Cash. Check is kept.
- A deposit takes no items. In the US its tax code is dropped with no error, and that of a purchase is saved without its tax,
  so tax is offered outside the US only. `TaxApplicableOn` decides whether the tax of a deposit line is on sales; without it, it
  is on purchases.
- `TaxInclusive` on a deposit still takes the amount as net, and gives no `TaxInclusiveAmt` back.
- A sparse update of a purchase needs `PaymentType`, and one of a deposit `DepositToAccountRef` (fault 2020). New lines of a
  purchase replace the old ones. New lines in a sparse update of a deposit are added to the old ones, so a deposit is then sent
  whole, which clears what it does not name.
- New lines are refused when the old ones hold what they cannot name again: a class, cash back, several contacts or checks, an
  employee, or a payment that waited. The lines of a receipt are not changed.
- `requestid` works for both. The change feed lists the deleted records of all four.
- The general ledger names them "Sales Receipt", "Refund", "Deposit", and for a purchase Check, Cheque, Expense and the like, so
  the source of a ledger line has the id with its entity.

## Transfers, decided 2026-12-28 (issue 67)

From the pages of Transfer and CreditCardPayment, and calls by hand to the sandbox companies in the US, Canada and the UK:

- Two entities are one type: `Transfer`, and `CreditCardPayment` ("essentially a more limited Transfer form"). An id names its
  entity, for example `creditcardpayment:12`. A new one is always a `Transfer`.
- The path of the second is `creditcardpayment`, and its name in an answer, a query, the change feed and a file is
  `CreditCardPaymentTxn`.
- `transfer/<id>` answers an invoice, a purchase and a credit card payment as if each were a transfer, and a change sent there turns
  a credit card payment into one. A query finds only what is a transfer, so one record is read by a query before it is changed
  or deleted.
- The accounts can be any two of the balance sheet but receivables and payables (fault 6000). The same account twice is fault 9023.
- A sparse update keeps what it does not name, but has to name both accounts and `Amount` (fault 2020). An old `SyncToken` is fault
  5010. Neither entity can be voided. `requestid` works.
- `Transfer` drops a `DocNumber` with no error, so a new transfer has no reference. `CheckNum` of a credit card payment is read as one.
- A credit card payment has its note in `Memo`, and gives the same text as `PrivateNote`. `Memo` is written.
- Between accounts with different currencies, `Amount` and `CurrencyRef` are always in the foreign one (fault 6000 for the home
  currency), also when the money leaves the account in the home currency. The accounts are read to know which side that is. The
  amount of the other side is the amount at `ExchangeRate`, rounded half up to the smallest unit.
- A transfer that leaves the home currency can only be created with the amount that comes in, which `received` holds. That is not
  written, so such a transfer is read, and only its date and its memo are changed.
- A transfer in the currency of the account that the money goes to is taken as well, with another amount leaving, so it is refused. The
  accounts are read before a new transfer for this.
- The general ledger names them "Transfer" and "Credit Card Payment" in all three countries.
- Intuit lists webhooks for Transfer, and none for a credit card payment.

## Exchange rates of new records, decided 2026-12-28 (issue 69)

From the page of ExchangeRate, and calls by hand to the sandbox companies in the US, Canada and the UK:

- An invoice, a journal entry, a purchase and a transfer in a foreign currency with no `ExchangeRate` are saved at the rate 1, with no
  error, also when QuickBooks has a rate for that day.
- `exchangerate?sourcecurrencycode=USD&asofdate=2026-12-03` answers the rate of that day, 1 for the home currency, also in a company with
  one currency. For a day in the future it answers an empty record.
- So a new transaction without a rate gets the rate that QuickBooks has for its day, and is refused, naming `exchangeRate`, when it has
  none. That is one read more for each such create, also in the home currency, because nothing else says which currency that is.
- The place is `createOne`, through which every new record goes. A change keeps the rate that the record has.

## Files, decided 2026-12-28 (issue 65)

From the page of Attachable, and calls by hand to the US sandbox company:

- Customers, vendors, items and every type of transaction take files. An account, a class and a department do not (fault 6000).
- The parts of an upload are named `file_metadata_0` and `file_content_0`. The name and the content type come from the metadata. A
  refusal has status 200 and a fault for the file.
- `requestid` does nothing for an upload: the same one twice makes two files. So an upload is not sent again when its answer is lost.
- Files with the same name are all kept, so `add` never gives `duplicate_name`.
- The page allows 100 MB for a whole upload, and a file of 99,000,000 bytes was taken. That is the limit offered.
- The page says a name holds 1,000 characters. The sandbox took 959, and fewer with accents or other scripts: it takes 97
  characters of two bytes and 48 of three or four beside the ending. A longer one is a system failure (code 10000), so the connector
  counts first and gives `rejected`.
- `<b>` is taken out of a name, so `<` is not allowed. `&amp;` is saved as `&`, and a space at the start is dropped.
- The ending of the name decides whether a file is taken (fault 6041), along with the content type. A PDF name with the type
  `text/plain` is taken. `image/tif`, which the page lists, is refused, and `image/tiff` is taken. The page also spells the type of an
  `.xls` file `application/vnd/ms-excel`; `application/vnd.ms-excel` is taken.
- The query finds nothing for a record that is not there, with no error, so an empty list reads the record too.
- A file can be on several records. Deleting it takes it from all of them. A sparse update with the other records takes it from
  one, and keeps its name and its note. An old `SyncToken` is refused then (fault 5010).
- `TempDownloadUri` of the record is read in place of `/download/<id>`, which gives the same kind of address in one more
  request. It takes no token.
