# QuickBooks Online (Intuit) Accounting API v3 - fact sheet

Method: developer.intuit.com pages loaded in headless Playwright (JS-rendered; innerText read). Field and enum
facts also from Intuit's official XSD files. Doc base: DOC = https://developer.intuit.com/app/developer/qbo/docs/
Entity pages: DOC + api/accounting/all-entities/<entity>. XSD dir (XSD) =
https://github.com/intuit/QuickBooks-V3-Java-SDK/tree/develop/ipp-v3-java-data/src/main/xsd
(raw: https://raw.githubusercontent.com/intuit/QuickBooks-V3-Java-SDK/develop/ipp-v3-java-data/src/main/xsd/Finance.xsd)

## 1. Product and API identity
- QuickBooks Online (Intuit). API: Accounting API, v3 (paths start /v3/company/<realmId>/...). Source: DOC learn/rest-api-features
- Production base URL: https://quickbooks.api.intuit.com ; Sandbox base URL: https://sandbox-quickbooks.api.intuit.com
  (each entity page: "Production Base URL:https://quickbooks.api.intuit.com / Sandbox Base URL:https://sandbox-quickbooks.api.intuit.com")
- Style: REST. Data: JSON ("Use application/json for all API interactions"); XML also appears in docs (query/error examples).
  PDF via Accept: application/pdf for some entities (Invoice, CreditMemo, Payment: "Get ... as PDF"). Source: DOC learn/rest-api-features
- URI formats (DOC learn/rest-api-features):
  - Create and update: POST baseURL/v3/company/realmId/resourceName
  - Read: GET baseURL/v3/company/realmId/resourceName/entityID
  - Query: GET baseURL/v3/company/realmId/query?query=selectStmt (POST with body also supported, content-type application/text)
  - Delete: POST baseURL/v3/company/realmId/resourceName?operation=delete
- Minor versions (DOC learn/explore-the-quickbooks-online-api/minor-versions): query param ?minorversion=<n>.
  "Support for minor versions 1 through 74 ... was discontinued beginning August 1, 2025. ... if you specify a value for the
  minorversion parameter that is less than 75, it will be ignored and the system will respond with data corresponding to minor
  version 75. If you don't specify a minor version ... default to minor version 75." Minor 75 released Dec 16, 2024 (adds
  DefaultTimeZone to CompanyInfo). Minor-version XSD downloads exist per version. Latest listed on that page: 75.
- Encoding: US companies ISO-8859-1; non-US UTF-8 (DOC learn/rest-api-features).
- TLS 1.2 or higher only (since June 1, 2022).
- Response headers include intuit_tid (log it for support) and QBO-Version.
- Also exists: GraphQL API (separate; used for Projects, Custom Fields, etc.). Not covered here.

## 2. Developer access
- Create a developer account at the Intuit Developer Portal; a sandbox company with sample data is created automatically:
  "When you create an Intuit Developer account, we give you a test company with sample data" (DOC get-started/start-developing-your-app).
  Additional sandbox companies can be created.
- Create an app (My Hub > App dashboard), choose scopes; get Client ID and Client Secret separately for Development and Production
  ("Keys & OAuth"). (DOC develop/authentication-and-authorization/oauth-2.0, step 5)
- Production keys: publish flow (DOC go-live/publish-app): fill App Details for Production (EULA URL, privacy policy URL, host domain,
  launch URL, disconnect URL, connect/reconnect URL, up to four categories, regulated industries, hosting regions); verify
  connect/disconnect/reconnect in sandbox; update developer account profile; complete the App Assessment Questionnaire
  (Keys and credentials > Production > Compliance > Start Questionnaire): "These URLs are required before you can get your
  production credentials." (the URLs sentence is as quoted on that page).
- Listing on the QuickBooks App Store is optional ("if you don't want to list your app ..., you're free to market your app
  privately and skip the review", DOC go-live/list-on-the-app-store). Listing requires a three-part review: technical, security
  (3rd-party security diagnosis), marketing. Typical time: technical 10 business days, security up to 30 business days, marketing
  5 business days (DOC go-live/list-on-the-app-store/what-to-expect-during-the-review). "Intuit reviews all published apps on an
  annual basis". Page does not say whether the review applies to publishing an app for other companies' customers without
  listing: the publish page requires only the questionnaire and app details.
- Intuit App Partner Program tiers: Builder, Silver, Gold, Platinum. "Apps that are in the Builder tier ... have an included limit
  of 500,000 CorePlus API calls per workspace per month. API calls beyond that limit will be throttled and an HTTP 429 error will
  be returned." (DOC learn/limits-and-throttles). Premium APIs (Projects, Custom Fields, Sales Order, Sales Tax, Dimensions,
  Payroll Compensation) are "available to Silver, Gold, and Platinum partners only" (DOC learn/premium-apis). Program is
  "available for partners based in the US, UK, Australia, and Canada (excluding Quebec)" (page footer).
- Fees for API access / tier prices: NOT STATED IN DOCS (pages read: learn/limits-and-throttles, learn/premium-apis,
  get-started/start-developing-your-app, go-live/*; app-partner-program FAQ page returned no content).
- Requirement that partner approval/certification precede production use by other companies' customers: NOT STATED IN DOCS beyond
  the publish steps above (questionnaire) and the optional App Store review.

## 3. Authentication
- OAuth 2.0 authorization code flow (DOC develop/authentication-and-authorization/oauth-2.0). OpenID Connect optional.
- Discovery document (DOC develop/authentication-and-authorization/oauth-openid-discovery-doc), GET
  https://developer.api.intuit.com/.well-known/openid_configuration returns:
  - issuer https://oauth.platform.intuit.com/op/v1
  - authorization_endpoint https://appcenter.intuit.com/connect/oauth2
  - token_endpoint https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer
  - userinfo_endpoint https://accounts.intuit.com/v1/openid_connect/userinfo
  - revocation_endpoint https://developer.api.intuit.com/v2/oauth2/tokens/revoke
  - jwks_uri https://oauth.platform.intuit.com/op/v1/jwks
  - token_endpoint_auth_methods_supported: client_secret_post, client_secret_basic ; response_types_supported: code
  (The page shows one sample; separate sandbox and production discovery docs exist, links not captured.)
- Authorize request params: client_id, scope (space-delimited), redirect_uri, response_type=code, state; optional claims
  (e.g. id_token realmId). Redirect URI must match registered one exactly. Auth must be started in a browser.
- Callback returns code (max 512 chars), state, realmId. Errors: access_denied, invalid_scope. Only one exchange request per code.
- Token exchange: POST token_endpoint, Authorization: Basic base64(client_id:client_secret), Content-Type
  application/x-www-form-urlencoded, body grant_type=authorization_code&code=...&redirect_uri=...
- Scopes (DOC learn/scopes): com.intuit.quickbooks.accounting (Accounting API), com.intuit.quickbooks.payment (Payments API),
  openid (+ profile, email, phone, address). There is no separate read-only vs write scope for accounting: one accounting scope.
  GraphQL scopes exist (e.g. project-management.project, app-foundations.custom-field-definitions, indirect-tax.tax-calculation.quickbooks,
  payroll.compensation.read). Changing scopes requires users to re-authorize.
- Access token: "valid for 3,600 seconds (or one hour)"; 401 means expired (DOC .../faq).
- Refresh token: "valid for 100 days. This expiry date is rolling and gets extended each time it's used". "All refresh tokens have a
  maximum validity period of five years." Rotation: "We update the value of the refresh_token value every 24 hours ... When you
  get a new refresh token, the previous refresh token value automatically expires." Always store the latest refresh_token from each
  response. Refreshing: POST token_endpoint grant_type=refresh_token&refresh_token=... Refresh tokens one at a time: "If two attempts
  are made with the same parameter, the first attempt will succeed, but the second will return an invalid_grant error."
  Sample response fields: token_type, expires_in 3600, refresh_token, x_refresh_token_expires_in (example 8640000),
  x_refresh_token_hard_expires_in (example 157680000, only when requested via x_refresh_token_hard_expires_in=true).
  Sources: DOC .../oauth-2.0 (steps 14-17), DOC .../faq
- Revoke: POST https://developer.api.intuit.com/v2/oauth2/tokens/revoke, Basic auth, JSON body {"token": "<access or refresh token>"};
  200 on success, 400 on error. Revoking removes permissions. A user disconnecting a company in QuickBooks also invalidates both tokens (FAQ).
- API calls: Authorization: Bearer {access_token}.

## 4. Tenancy
- Identifier: realmId (same as "company ID"). Source: DOC learn/learn-basic-field-definitions: "This identifies a unique, individual
  QuickBooks Online company file ... Realm IDs and company IDs are the same number." Appears in every request URI.
- Obtained from: (1) the realmId query parameter on the OAuth redirect URL; (2) the ID token when using OpenID Connect.
- "These tokens are tied to your users' now authorized QuickBooks Online company (identified by the realmID)." (oauth-2.0 page).
  Each connection (token pair) is for one company; a user with several companies authorizes each one separately.
  Explicit statement that one token cannot reach multiple companies: NOT STATED IN DOCS verbatim.
- Webhooks: a single notification can contain events for several realm IDs (DOC develop/webhooks/configure-webhooks).
- Multi-entity / subsidiary concept in the Accounting API (e.g. Intuit Enterprise Suite entities): NOT STATED IN DOCS on pages read.
  Dimensions API (Intuit Enterprise Suite only) is a premium GraphQL API (DOC learn/premium-apis).

## 5. Rate limits and concurrency
Source: DOC learn/limits-and-throttles.
- REST, sandbox and production: "500 requests per minute per realm ID." and "10 requests per second, per realm ID and app."
  Sandbox also: "40 emails per day per Realm."
- Batch endpoint: recommended max 30 payloads per batch request; "Throttled at 40 Batch requests per minute, per realm ID and app.";
  "120 Batch requests per minute per realm ID."
- Production: "If your app accesses endpoints other than QuickBooks Online, there is a combined limit of 800 requests per minute, per
  realm ID and app."
- Exceeded: "You'll see HTTP Status Code 429 ... wait 60 seconds before retrying the request." Rate-limit response header names:
  NOT STATED IN DOCS (pages read: limits-and-throttles, learn/rest-api-features, error-codes).
- Timeout: "Any requests that take longer than 45 seconds to execute will time out."
- Query max 1000 entities per response. Each transaction (except Journal Entry): max 10,000 line items, 10,000 linked
  transactions, 10,000 attachments. Taxable invoice: limit of 750 lines (invoice page business rules).
- Builder tier: 500,000 CorePlus API calls per workspace per month (see section 2).
- GraphQL: 500 requests/min per realm, 800/min per app; query complexity limits (alias count 20, root fields 40, height 1700).
- Concurrency: optimistic locking via SyncToken (section 9). Page note: "Requests are performed in a multi-threaded environment.
  There may be timing issues leading to unexpected results." Idempotency: requestid query parameter (section 9).

## 6. Pagination, filtering, incremental sync
- Query language (DOC learn/explore-the-quickbooks-online-api/data-queries): SELECT * | count(*) FROM <Entity> [WHERE ...]
  [ORDERBY ...] [STARTPOSITION n] [MAXRESULTS n]. One entity per query. Operators IN, =, <, >, <=, >=, LIKE (only % wildcard).
  Multiple filters joined with AND only; "OR" not supported; no projections, GROUP BY, JOIN. ID filter supports only = and IN.
  The number of values an IN list may hold: NOT STATED IN DOCS.
  Null is the string ' '. Names and values are not case sensitive. Escape with backslash.
- Paging: STARTPOSITION (1-based) and MAXRESULTS. "The maximum number of entities that can be returned in a response is 1,000. If the
  result size isn't specified, the default number is 100." Response QueryResponse has startPosition, maxResults (and totalCount
  in some). Use count(*) to get totals. Preferences query: pagination not supported.
- Modified-since filter: WHERE MetaData.LastUpdatedTime > '2011-08-10T10:20:30-07:00' (example on the query page). Inactive records
  are excluded from lists unless filtered: "WHERE Active IN (true, false)" (list entities only: Customer, Vendor, Item etc.).
  - SANDBOX 2026-12-20: for Account, `>= '<its shown LastUpdatedTime>'` does not return the account (52 of 52 checked),
    `= '<shown time>'` does, and `>=` 0.5 s earlier does. For Customer, Vendor, Item, Invoice, Bill, JournalEntry and
    Payment, `>=` with the shown time returns the record and `>` does not. The precision of the stored time is NOT
    STATED IN DOCS.
- Change Data Capture (DOC api/accounting/all-entities/changedatacapture):
  GET /v3/company/<realmID>/cdc?entities=<comma list>&changedSince=<dateTime>
  - "Look-back time can be up to 30 days."
  - "A given CDC request returns a maximum of 1000 objects. It is suggested to query with a look-back time shorter than 30 days."
  - Supported for all objects except JournalCode, TimeActivity, TaxAgency, TaxCode, TaxRate.
  - Objects grouped by type then by last updated time; "Objects deleted within the look-back period are returned after active objects."
  - Full payload per object. Response: CDCResponse[].QueryResponse[] each with entity arrays, startPosition, maxResults, totalCount; "time".
  - Deleted records appear as stubs: {"status":"Deleted","domain":"QBO","Id":"979","MetaData":{"LastUpdatedTime":"..."}}.
  - Behavior when more than 1000 objects changed (how to continue paging): NOT STATED IN DOCS (CDC pages read).
  - Sandbox calls, 2026-12-20: startPosition and maxResults on cdc are ignored. 1002 deleted journal entries came back in
    one answer, with maxResults and totalCount both 1002, so the sandbox did not apply the 1000 cap. A deleted stub's
    LastUpdatedTime is the moment of the delete (an entry created, then deleted 4 seconds later, showed the later time).
    A changedSince more than 30 days back was answered 200. Whether production cuts an answer at 1000, and how it says
    so, is still unsettled.
- Deleted records elsewhere: transactions deleted via operation=delete are returned in CDC as above. Lists (Customer, Vendor, Account,
  Item, Class, Department) are deactivated (Active=false), not deleted.
- Batch: POST /v3/company/<realmID>/batch with BatchItemRequest[] (each with bId, operation or Query). Max 30 payloads; order of
  execution not guaranteed; items independent (DOC .../batch).

## 7. Webhooks / events
Sources: DOC develop/webhooks/configure-webhooks, .../data-objects, .../best-practices.
- Available. Configured per app in the developer portal (My Hub > App dashboard > Webhooks), separate for Production and
  Development (sandbox). Choose entities and operations. Notifications only for companies connected via OAuth 2.0. "It may take up to
  five minutes to get your first webhook notification."
- Payload: POST with JSON array of CloudEvents-style events (updated format; page says payload information was updated). Fields:
  specversion, id, source, type (format namespace.entitytype.eventname.version, e.g. "qbo.account.created.v1",
  "qbo.customer.merged.v1", "qbo.salesreceipt.updated.v1"), datacontenttype, time (RFC 3339 UTC), intuitentityid (entity id),
  intuitaccountid (realm id), data (name-value pairs; may be empty or absent; e.g. {"deletedid":"27"} on merge). Thin payload: no
  entity body; fetch the entity (or use CDC) afterward. One POST can carry events for several realms.
- Signature: header intuit-signature = Base64 of HMAC-SHA256 of the raw payload using the app's "Verifier Token" as key; compare to header.
  Other headers seen in sample: intuit-created-time, intuit-t-id, intuit-notification-schema-version.
- Delivery: respond HTTP 200 within 3 seconds; retries at 10s, 20s, 30s, 5m, 20m, 2h, 4h, 6h, then every 6 hours; "You may not receive
  subsequent events ... until you correctly acknowledge the first event." Events can arrive out of order; the timestamp is the source of
  truth. Recommended: reconcile with CDC (per entity since last good event, and a daily CDC).
- Entities with webhooks (DOC develop/webhooks/configure-webhooks, step 3, read 2026-12-25): Account, Bill, BillPayment, Budget, Class,
  CreditMemo, Currency, Customer, Department, Deposit, Employee, Estimate, Invoice, Item, JournalCode, JournalEntry, Payment,
  PaymentMethod, Preferences, Purchase, PurchaseOrder, RefundReceipt, SalesReceipt, TaxAgency, Term, TimeActivity, Transfer,
  Vendor, VendorCredit. Operations differ per entity: create and update for most, then delete, merge, void and emailed. TaxCode
  and TaxRate are not listed.

## 8. Errors
Source: DOC develop/troubleshooting/error-codes.
- HTTP codes: 200 (body may still contain a Fault), 400, 401 (token expired/revoked), 403, 404, 429 (throttle), 500, 503.
- Body: Fault with type (ValidationFault, SystemFault, AuthenticationFault, AuthorizationFault) containing Error code="n"
  element="field" with Message and Detail; appears inside IntuitResponse or BatchItemResp. JSON equivalent: {"Fault":{"Error":
  [{"Message","Detail","code","element"}],"type":"..."}} (JSON form inferred from XML doc; not shown on page).
- Selected codes: 100 General Authentication Error; 110 Authentication OAuth Error; 120 Authorization Failure; 140 Company Locked Out;
  150 Company Under Maintenance; 500 Unsupported operation; 600 Duplicate Request ID; 610 Object Not Found; 620 Txn ID Cannot Be
  Linked; 630 Duplicate Object; 700 Parent Reference Invalid; 800 Cannot delete object (dependencies); 1000 Operation failed;
  1010 Create Failed; 1020 Update Failed; 1040 Batch size exceeds allowed limit; 2000 Invalid or unsupported object name; 2010 invalid
  property; 2020 Required param missing; 2030 Invalid ID; 2050 Invalid String Length; 2060 Invalid Date Format; 2090 Invalid Number;
  2120 Invalid Type; 2140 Invalid Amount; 2170 Invalid Enumeration; 2220 Invalid Currency Type. (Stale object / SyncToken mismatch
  code: NOT STATED on page section read; code 5010 "Stale Object Error" is commonly seen but not confirmed in docs read.)
- Sandbox calls, 2026-12-20, Account writes: 6240 duplicate name (element Name); 2180 a name with a colon; 2050 a string
  over 100 characters; 6000 business validation (duplicate AcctNum, element AcctNum; ParentRef of another type, element
  ParentRef.value); 2010 for a missing parent id; 5010 for a stale SyncToken. All with status 400.
- Sandbox calls, 2026-12-20, Customer and Vendor writes: 6240 duplicate DisplayName, also between a customer and a vendor;
  2040 a colon in DisplayName (element DisplayName); 2210 an email without @ and a dot (element PrimaryEmailAddr); 2050 a
  DisplayName of 501 characters. A stale SyncToken on a Vendor answers 400, Fault type ValidationFault, with code "" (empty)
  and a Message that starts with "StaleObjectError"; on an Account the same case answered code 5010.
- OAuth errors: error, error_description, invalid_grant (expired/stale/duplicated refresh token or auth code).

## 9. Data conventions
- Money: JSON numbers with decimals (Decimal / BigDecimal types), e.g. "Amount": 100.00, TotalAmt BigDecimal. Not minor units.
- Currency: CurrencyRef {value: "USD", name}. Multicurrency optional per company (Preferences.CurrencyPrefs.MultiCurrencyEnabled,
  HomeCurrency). ExchangeRate Decimal on transactions; HomeTotalAmt/HomeBalance are home-currency amounts. Currency codes 3 chars.
- Dates: Date = YYYY-MM-DD (TxnDate, DueDate). Timestamps (MetaData.CreateTime, LastUpdatedTime): "<date>T<time><UTC offset>",
  e.g. 2025-02-24T10:33:39-07:00 (DOC learn/rest-api-features). Webhook time in UTC (Z).
- IDs: strings ("treat entity IDs as strings"), numeric content, unique per entity type within a realm. Id filter: = and IN only.
- Reference: ReferenceType {value: "<id>", name}.
- SyncToken (optimistic concurrency): String; required for update and delete; "As soon as an application modifies an object, its
  SyncToken is incremented. Attempts to modify an object specifying an older SyncToken fails. Only the latest version of the object
  is maintained." (Account page). Create returns SyncToken "0" (query example).
- Update modes: full update (default; omitted writable fields may be reset) and sparse update (only supplied fields; request has
  "sparse": true); sparse supported for Invoice, Customer, CompanyInfo, JournalEntry, Deposit, Transfer, among others (page lists).
- Read-only values supplied are "silently overwritten ... No error is returned."
- Idempotency: query param requestid (max 50 chars; batch 36), unique per realm; same request id returns the original response.
- Delete semantics: transactions: POST ?operation=delete with Id + SyncToken (must unlink linked transactions first).
  List entities: set Active=false via update. Void: Invoice (POST /invoice?operation=void), Payment and BillPayment (POST /payment|billpayment?operation=update&include=void); amounts zeroed, "Voided" in PrivateNote).
- Read-only fields: MetaData, Balance, TotalAmt (system calculated for most), FullyQualifiedName, Classification, etc.
- Line items: Line[] with DetailType (LineDetailTypeEnum, XSD): PaymentLineDetail, DiscountLineDetail, LineLevelDiscountLineDetail,
  TaxLineDetail, SalesItemLineDetail, ItemBasedExpenseLineDetail, AccountBasedExpenseLineDetail, DepositLineDetail,
  PurchaseOrderItemLineDetail, ItemReceiptLineDetail, JournalEntryLineDetail, GroupLineDetail, DescriptionOnly, SubTotalLineDetail,
  SalesOrderItemLineDetail, TDSLineDetail, ReimburseLineDetail, ItemAdjustmentLineDetail.
- LinkedTxn: {TxnId, TxnType, TxnLineId}; TxnType enum (XSD TxnTypeEnum): APCreditCard, ARRefundCreditCard, Bill, BillPaymentCheck,
  BuildAssembly, CarryOver, CashPurchase, Charge, Check, CreditCardPayment, CreditMemo, Deposit, EFPLiabilityCheck, EFTBillPayment,
  EFTRefund, Estimate, InventoryAdjustment, InventoryTransfer, Invoice, ItemReceipt, JournalEntry, LiabilityAdjustment, Paycheck,
  PayrollLiabilityCheck, PurchaseOrder, PriorPayment, ReceivePayment, RefundCheck, ReimburseCharge, SalesOrder, SalesReceipt,
  SalesTaxPaymentCheck, Transfer, TimeActivity, VendorCredit, VendorPrepayment, YTDAdjustment.
- GlobalTaxCalculationEnum: TaxInclusive, TaxExcluded, NotApplicable. EmailStatusEnum: NotSet, NeedToSend, EmailSent.
  PrintStatusEnum: NotSet, NeedToPrint, PrintComplete. PostingTypeEnum: Credit, Debit. MonthEnum: January..December.
- Invoice/bill have no status enum field in the entity pages; open/paid is derived from Balance (Invoice.Balance, Bill.Balance).
  Status values enumerated for these entities: NOT STATED IN DOCS.

## 10. Objects
Each entity endpoint: POST/GET /v3/company/<realmId>/<entityname-lowercase>[/<id>]; query via /query. All entities have Id, SyncToken,
MetaData {CreateTime, LastUpdatedTime}. Page names under DOC api/accounting/all-entities/.

### a. Company info
- CompanyInfo: GET /companyinfo/<realmId>; query; update (POST /companyinfo, full or sparse). No create/delete.
- Fields: Id, SyncToken, CompanyName, LegalName, CompanyAddr/LegalAddr/CustomerCommunicationAddr (PhysicalAddress; country returned as
  ISO 3-letter code), Country (String), Email, WebAddr, PrimaryPhone, SupportedLanguages, FiscalYearStartMonth (MonthEnum),
  CompanyStartDate (DateTime), EmployerId, NameValue[], MetaData, DefaultTimeZone (minor 75).
- Base currency: Preferences entity (CurrencyPrefs.HomeCurrency, MultiCurrencyEnabled) - GET /preferences (full/sparse update
  limited to non-read-only prefs; query without pagination).

### b. Chart of accounts: Account
- POST /account (create, update), GET /account/<id>, query. No delete: set Active=false.
- Fields: Id, SyncToken, Name (max 100; no double quote or colon; required), AcctNum (US/UK/IN max 7 chars; AU/CA max 20),
  FullyQualifiedName (read only, max 5 levels), Description (100), Active (Boolean), ParentRef, SubAccount (Boolean, read only),
  Classification (read only), AccountType (AccountTypeEnum), AccountSubType (String, XSD AccountSubTypeEnum), CurrentBalance and
  CurrentBalanceWithSubAccounts (Decimal, read only), CurrencyRef (read only), TaxCodeRef (global locales), MetaData.
- Classification values (XSD AccountClassificationEnum): Asset, Equity, Expense, Liability, Revenue.
- AccountType values (XSD AccountTypeEnum, 16): Bank, Accounts Receivable, Other Current Asset, Fixed Asset, Other Asset,
  Accounts Payable, Credit Card, Other Current Liability, Long Term Liability, Equity, Income, Cost of Goods Sold, Expense,
  Other Income, Other Expense, Non-Posting.
- Sandbox calls, 2026-12-20: create needs Name plus AccountType (or AccountSubType); Intuit picks a sub type when none
  is sent (Expense: Travel; Bank: CashOnHand; Other Expense: Depreciation; Other Current Asset: EmployeeCashAdvances).
  Sparse update (Id, SyncToken, sparse: true) works for Name, AcctNum, Description, ParentRef and Active, although the
  page shows only a full update. A sparse update with AccountType alone answers 200 and changes nothing (SyncToken
  unchanged); a type changes with a matching AccountSubType. ParentRef alone makes a sub-account when the types match;
  SubAccount need not be sent. CurrencyRef on create is ignored without an error in a company without multicurrency.
  An 8-character AcctNum was accepted in the US sandbox, against the 7 the page states.
- Parent/sub: types OpeningBalanceEquity, UndepositedFunds, RetainedEarnings, CashReceiptIncome, CashExpenditureExpense,
  ExchangeGainOrLoss cannot have sub accounts nor be sub accounts.
- AccountSubType values (XSD AccountSubTypeEnum, 298 entries incl. region specific; which are valid per AccountType is on the Account
  page "child attributes", not captured):
    IncomeTaxPayable, IntangibleAssetsOther, AccountsPayable, AccountsReceivable, AccumulatedAdjustment,
    AccumulatedAmortization, AccumulatedAmortizationOfOtherAssets, AccumulatedDepletion,
    AccumulatedDepreciation, AdvertisingPromotional, AllowanceForBadDebts, Amortization, Auto, BadDebts,
    BankCharges, Buildings, CashOnHand, CharitableContributions, Checking, CommonStock, CostOfLabor,
    CostOfLaborCos, CreditCard, DepletableAssets, Depreciation, DevelopmentCosts, DirectDepositPayable,
    DiscountsRefundsGiven, DividendIncome, DuesSubscriptions, EmployeeCashAdvances, Entertainment,
    EntertainmentMeals, EquipmentRental, EquipmentRentalCos, EstimatedTaxes, ExchangeGainOrLoss,
    FederalIncomeTaxPayable, FinanceCosts, FixedAssetComputers, FixedAssetCopiers, FixedAssetFurniture,
    FixedAssetPhone, FixedAssetPhotoVideo, FixedAssetSoftware, FixedAssetOtherToolsEquipment,
    FurnitureAndFixtures, GlobalTaxExpense, GlobalTaxPayable, GlobalTaxSuspense, GasAndFuel, Goodwill,
    Gratuity, DeferredRevenue, Healthcare, HealthSavingsAccountContributions, HomeOffice,
    HomeownerRentalInsurance, Insurance, InsurancePayable, IntangibleAssets, InterestEarned,
    InterestPaid, Inventory, Investment_MortgageRealEstateLoans, Investment_Other,
    Investment_TaxExemptSecurities, Investment_USGovernmentObligations, Land, LeaseBuyout,
    LeaseholdImprovements, LegalProfessionalFees, Licenses, LineOfCredit, LoanPayable, LoansToOfficers,
    LoansToOthers, LoansToStockholders, MachineryAndEquipment, MoneyMarket, MortgageInterestHomeOffice,
    NonProfitIncome, NotesPayable, OfficeGeneralAdministrativeExpenses, OpeningBalanceEquity,
    OrganizationalCosts, OtherBusinessExpenses, OtherCostsOfServiceCos, OtherCurrentAssets,
    OtherCurrentLiabilities, OtherFixedAssets, OtherHomeOfficeExpenses, OtherInvestmentIncome,
    OtherLongTermAssets, OtherLongTermLiabilities, OtherMiscellaneousExpense, OtherMiscellaneousIncome,
    OtherMiscellaneousServiceCost, OtherPrimaryIncome, OtherVehicleExpenses, OwnersEquity,
    PaidInCapitalOrSurplus, ParkingAndTolls, PartnerContributions, PartnerDistributions, PartnersEquity,
    PayrollClearing, PayrollExpenses, PayrollTaxExpenses, PayrollWageExpenses, PayrollTaxPayable,
    PenaltiesSettlements, PersonalExpense, PersonalIncome, PreferredStock, PrepaidExpenses,
    PrepaidExpensesPayable, PromotionalMeals, PropertyTaxHomeOffice, RentAndLeaseHomeOffice,
    RentOrLeaseOfBuildings, RentsHeldInTrust, RentsInTrustLiability, RepairsAndMaintainceHomeOffice,
    RepairMaintenance, Retainage, RetainedEarnings, SalesOfProductIncome, SalesTaxPayable, Savings,
    SecurityDeposits, ServiceFeeIncome, ShareholderNotesPayable, ShippingFreightDelivery,
    ShippingFreightDeliveryCos, StateLocalIncomeTaxPayable, SuppliesMaterials, SuppliesMaterialsCogs,
    TaxesPaid, TaxExemptInterest, Travel, TravelMeals, TreasuryStock, TrustAccounts,
    TrustAccountsLiabilities, UnappliedCashBillPaymentExpense, UnappliedCashPaymentIncome,
    UndepositedFunds, Utilities, Communications, UtilitiesHomeOffice, Vehicle, VehicleInsurance,
    VehicleLease, VehicleLoan, VehicleLoanInterest, VehicleRegistration, VehicleRepairs, Vehicles,
    WashAndRoadServices, WithholdingTaxSales, WithholdingTaxPurchases, WithholdingAssetAmount,
    WithholdingLiabilityAmount, WithholdingTaxSuspense, DevelopmentCosts, ProvisionsCurrentAssets,
    OtherConsumables, ExpenditureAuthorisationsAndLettersOfCredit, InternalTransfers,
    ProvisionsFixedAssets, AssetsInCourseOfConstruction, ParticipatingInterests,
    CumulativeDepreciationOnIntangibleAssets, ProvisionsNonCurrentAssets,
    OutstandingDuesMicroSmallEnterprise, OutstandingDuesOtherThanMicroSmallEnterprise, GlobalTaxRefund,
    GlobalTaxDeferred, ProvisionsCurrentLiabilities, StaffAndRelatedLiabilityAccounts,
    SocialSecurityAgencies, SundryDebtorsAndCreditors, ProvisionsNonCurrentLiabilities,
    DebtsRelatedToParticipatingInterests, StaffAndRelatedLongTermLiabilityAccounts,
    GovernmentAndOtherPublicAuthorities, GroupAndAssociates, InvestmentGrants, CashReceiptIncome,
    OwnWorkCapitalized, OperatingGrants, OtherCurrentOperatingIncome, CostOfSales,
    CashExpenditureExpense, ExternalServices, OtherExternalServices, PurchasesRebates, OtherRentalCosts,
    ProjectStudiesSurveysAssessments, Sundry, StaffCosts, OtherCurrentOperatingCharges,
    ExtraordinaryCharges, AppropriationsToDepreciation, AccrualsAndDeferredIncome, CurrentTaxLiability,
    DeferredTax, DistributionCosts, Investments, LongTermBorrowings, OtherIntangibleAssets,
    PrepaymentsAndAccruedIncome, ShortTermBorrowings, ProvisionForLiabilities, CalledUpShareCapital,
    CalledUpShareCapitalNotPaid, LandAsset, AvailableForSaleFinancialAssets,
    ProvisionForWarrantyObligations, CurrentPortionEmployeeBenefitsObligations,
    LongTermEmployeeBenefitObligations, ObligationsUnderFinanceLeases, BankLoans, InterestPayables,
    GainLossOnSaleOfInvestments, GainLossOnSaleOfFixedAssets, ShareCapital,
    CurrentPortionOfObligationsUnderFinanceLeases, AssetsHeldForSale, AccruedLiabilities,
    AccruedLongLermLiabilities, AccruedVacationPayable, CashAndCashEquivalents, CommissionsAndFees,
    AmortizationExpense, LossOnDiscontinuedOperationsNetOfTax, ManagementCompensation,
    OtherSellingExpenses, LiabilitiesRelatedToAssetsHeldForSale, LongTermDebit,
    EquityInEarningsOfSubsiduaries, OtherOperatingIncome, RevenueGeneral, DividendDisbursed,
    FreightAndDeliveryCos, ShippingAndDeliveryExpense, TravelExpensesGeneralAndAdminExpenses,
    TravelExpensesSellingExpense, UnrealisedLossOnSecuritiesNetOfTax, SalesRetail, SalesWholesale,
    AccumulatedOtherComprehensiveIncome, AssetsAvailableForSale, LossOnDisposalOfAssets,
    NonCurrentAssets, IncomeTaxExpense, LongTermInvestments, DividendsPayable, TradeAndOtherReceivables,
    TradeAndOtherPayables, CurrentLiabilities, SavingsByTaxScheme, BorrowingCost, Depletion,
    ExceptionalItems, PriorPeriodItems, ExtraordinaryItems, MatCredit, OtherFreeReserves,
    CapitalReserves, Funds, MoneyReceivedAgainstShareWarrants, ShareApplicationMoneyPendingAllotment,
    DeferredTaxLiabilities, OtherLongTermProvisions, CapitalWip, IntangibleAssetsUnderDevelopment,
    OtherLongTermInvestments, LongTermLoansAndAdvancesToRelatedParties, OtherLongTermLoansAndAdvances,
    ShortTermInvestmentsInRelatedParties, OtherEarmarkedBankAccounts,
    ShortTermLoansAndAdvancesToRelatedParties, DeferredTaxExpense, IncomeTaxOtherExpense,
    DutiesAndTaxes, BalWithGovtAuthorities, TaxRoundoffGainOrLoss, OtherDebtors,
    RentARoomReliefRentsReceived, UkTaxesWithheld, ForeignTaxesIncurred, PremiumsReceived, PremiumsPaid,
    FinanceCostsRestricted, CarriedForwardRelief, RentARoomReliefReliefClaimed
### c. Customers and vendors: two objects
- Archive (sandbox, 2026-12-19): a sparse update with `Active: false` makes a customer or vendor inactive. One
  with a non-zero Balance is refused with fault code 6220 (4 of 4 refusals had a balance; 73 of 73 records
  without one passed). Billfold maps it to rejected, reason record_in_use.
- Customer: POST /customer (create, full/sparse update), GET /customer/<id>, query. No delete: Active=false.
  Fields: Id, SyncToken, DisplayName (max 500, unique across Customer/Vendor/Employee), Title, GivenName, MiddleName, FamilyName,
  Suffix, CompanyName, PrintOnCheckName, FullyQualifiedName, PrimaryEmailAddr, PrimaryPhone, Mobile, Fax, AlternatePhone, WebAddr,
  BillAddr, ShipAddr, Notes, Active, Taxable, DefaultTaxCodeRef, SalesTermRef, PaymentMethodRef, CustomerTypeRef, CurrencyRef,
  Balance (Decimal), BalanceWithJobs, OpenBalanceDate, Job (Boolean: sub-customer/job), ParentRef, BillWithParent, Level (max four
  nesting levels), IsProject, ResaleNum, PreferredDeliveryMethod (Print, Email, None), PrimaryTaxIdentifier, MetaData.
- Vendor: POST /vendor (create/update), GET /vendor/<id>, query. No delete: Active=false.
  Fields: Id, SyncToken, DisplayName (max 500, unique), Title, GivenName, MiddleName, FamilyName, Suffix, CompanyName,
  PrintOnCheckName, PrimaryEmailAddr, PrimaryPhone, Mobile, Fax, AlternatePhone, WebAddr, BillAddr, TermRef, AcctNum, Active,
  Balance, CurrencyRef, Vendor1099 (Boolean), CostRate, BillRate, TaxIdentifier, T4AEligible/T5018Eligible (CA), VendorPaymentBankDetail.
- Employee is a third name-list entity (also unique DisplayName).
- Max lengths (DOC customer, vendor pages): DisplayName 500, GivenName 100, FamilyName 100, CompanyName 100; Customer
  PrimaryPhone 30 and WebAddr 1000; Vendor AcctNum 100 and TaxIdentifier 20, no limit stated for its phone or web
  address. Name fields must not contain a colon, tab or newline. A customer's CurrencyRef cannot change once set; a
  vendor's is read only. Customer PrimaryTaxIdentifier is masked in responses. A vendor needs DisplayName or a name part.
- Sandbox calls, 2026-12-20: a Customer create with BillAddr and ShipAddr is saved with CurrencyRef USD by default. A
  sparse update keeps fields not sent. BillAddr sent with Line1 only replaces the whole address. ShipAddr null changes
  nothing (SyncToken unchanged); ShipAddr {} leaves Id and Line1: an address cannot be removed. PrimaryEmailAddr null
  leaves the email; CompanyName "" clears it. A Vendor create with ShipAddr is answered 200 and ShipAddr is dropped.

### d. Items: Item
- POST /item (create/update), GET /item/<id>, query. Delete: Active=false. Create of Group (bundle) via API: "not supported".
- Type values (XSD ItemTypeEnum): Assembly, Category, Fixed Asset, Group, Inventory, NonInventory, Other Charge, Payment, Service,
  Subtotal, Discount, Tax, Tax Group, Bundle. (Item page discusses Inventory, Group, Service, NonInventory, Category.)
- Fields: Id, Name (max 100, unique), Sku, Description (4000), PurchaseDesc, Active, Type, UnitPrice (Decimal), PurchaseCost,
  Taxable, SalesTaxIncluded, PurchaseTaxIncluded, SalesTaxCodeRef, PurchaseTaxCodeRef, IncomeAccountRef (conditionally required),
  ExpenseAccountRef, AssetAccountRef, TrackQtyOnHand, QtyOnHand, InvStartDate, ReorderPoint, ParentRef, SubItem, Level,
  FullyQualifiedName, PrefVendorRef, ClassRef, TaxClassificationRef.
- Categories are Item objects with Type=Category (own create/read/update sections on the page).

### e. Tax
- TaxCode: read/query only (GET /taxcode/<id>); create via TaxService. Fields: Id, Name, Description, Active, Taxable, TaxGroup,
  Hidden, SalesTaxRateList, PurchaseTaxRateList (TaxRateList), TaxCodeConfigType.
- TaxRate: read/query only; fields Id, Name, Description, RateValue (Decimal), AgencyRef, SpecialTaxType, DisplayType, Active,
  EffectiveTaxRate, TaxReturnLineRef, OriginalTaxRate.
- TaxService: POST /taxservice/taxcode creates a tax code with new/existing rates (RateValue 0-100; TaxAgencyId must exist; US
  companies show only system-created agencies). TaxAgency is a separate entity (excluded from CDC).
- US sales tax is computed by the company or by the premium Sales Tax API; TxnTaxDetail on transactions (TxnTaxCodeRef, TotalTax,
  TaxLine[]).

### f. Sales invoices: Invoice
- POST /invoice (create, full/sparse update), GET /invoice/<id>, query, POST ?operation=delete, POST ?operation=void,
  POST /invoice/<id>/send?sendTo=<email>, GET /invoice/<id>/pdf.
- Required: CustomerRef, at least one Line (SalesItemLine, GroupLine, DescriptionOnlyLine, DiscountLine, SubTotalLine).
- Fields: Id, SyncToken, DocNumber (max 21; auto if not supplied), TxnDate, DueDate, ShipDate, CustomerRef, Line[], TxnTaxDetail,
  TotalAmt (read only), Balance (read only), HomeTotalAmt, HomeBalance, Deposit, ApplyTaxAfterDiscount, GlobalTaxCalculation,
  CurrencyRef, ExchangeRate, SalesTermRef, ClassRef, DepartmentRef, ProjectRef, BillAddr, ShipAddr, BillEmail/Cc/Bcc, CustomerMemo,
  PrivateNote (4000), EmailStatus, PrintStatus, DeliveryInfo, InvoiceLink (read only), LinkedTxn[] (read only, e.g. Payment),
  DepositToAccountRef, AllowOnline* flags, TxnSource, CustomField[], MetaData.
- Status: no status field; paid state via Balance (see section 9).

### g. Credit memos: CreditMemo
- POST /creditmemo (create/update), GET, query, delete (?operation=delete), send, pdf. Same shape as Invoice: CustomerRef, Line[]
  (sales lines), TotalAmt, RemainingCredit, Balance, TxnDate, DocNumber, ApplyTaxAfterDiscount, CurrencyRef, LinkedTxn[].
  Application of a credit memo to invoices: via Payment lines (LinkedTxn). Void: not listed on page.

### h. Bills and vendor credits
- Bill: POST /bill, GET /bill/<id>, query, delete. Fields: Id, SyncToken, VendorRef, Line[] (ItemBasedExpenseLine,
  AccountBasedExpenseLine), TxnDate, DueDate, DocNumber (21), TotalAmt, Balance, APAccountRef, SalesTermRef, CurrencyRef,
  ExchangeRate, GlobalTaxCalculation, TxnTaxDetail, DepartmentRef, LinkedTxn[], PrivateNote, IncludeInAnnualTPAR, HomeBalance.
- VendorCredit: POST /vendorcredit, GET, query, delete. Fields as Bill: VendorRef, Line[], TxnDate, TotalAmt, APAccountRef, DocNumber,
  LinkedTxn[], CurrencyRef, ExchangeRate.

### i. Payments
- Payment (received): POST /payment, GET, query, delete, void, send, pdf. Fields: Id, SyncToken, CustomerRef, TotalAmt, UnappliedAmt
  (read only), TxnDate, PaymentMethodRef, PaymentRefNum, DepositToAccountRef, CurrencyRef, ExchangeRate, PrivateNote,
  CreditCardPayment, Line[] each with Amount and LinkedTxn[{TxnId, TxnType}] (TxnType Invoice, CreditMemo, etc.) linking the payment
  to invoices. Linkage details are in the Line.LinkedTxn element (XSD LinkedTxn: TxnId, TxnLineId, TxnType). The model text
  says a payment can be "linked to the representative journal entry" (TxnType JournalEntry). Sandbox, 2026-12-20: such a
  line's Amount is positive whether the entry charged or credited the customer.
- BillPayment (made): POST /billpayment, GET, query, delete, void. Fields: VendorRef, PayType (BillPaymentTypeEnum: Check, CreditCard),
  CheckPayment {BankAccountRef, PrintStatus...} or CreditCardPayment {CCAccountRef}, TotalAmt, TxnDate, DocNumber, APAccountRef,
  CurrencyRef, ExchangeRate, Line[] with LinkedTxn[{TxnId (Bill), TxnType Bill}]. Overpayment is treated as a credit.
- PaymentMethod is a separate list entity. Import tip on invoice page: send invoices and payments in chronological order, batches of 10.

### j. Manual journal entries: JournalEntry
- POST /journalentry (create, full/sparse update), GET, query, delete. Fields: Id, DocNumber, TxnDate, Line[] (JournalEntryLine,
  DescriptionOnlyLine), Adjustment (Boolean), PrivateNote, CurrencyRef, ExchangeRate, TxnTaxDetail, TaxRateRef, TotalAmt,
  HomeTotalAmt. Line detail JournalEntryLineDetail (XSD): PostingType (Debit/Credit), AccountRef, Entity {Type, EntityRef} (Customer,
  Employee, Job, Other, Vendor per EntityTypeEnum), ClassRef, DepartmentRef, TaxCodeRef, TaxApplicableOn (Purchase, Sales), TaxAmount,
  BillableStatus. Rule: A/R account line needs a Customer in the Name field (Entity). Journal entries excluded from the
  10,000-line limits.

### k. Bank accounts and bank transactions
- Bank accounts: Account with AccountType Bank / Credit Card.
- No generic bank transaction entity in the entity list. Bank-side transactions are: Purchase (POST /purchase; PaymentType Cash,
  Check, CreditCard per XSD PaymentTypeEnum Cash, Check, CreditCard, Expense, Other; AccountRef, EntityRef, Line[], TotalAmt, TxnDate,
  delete supported), Deposit (POST /deposit; DepositToAccountRef, Line[] with LinkedTxn, CashBack, TotalAmt; delete),
  Transfer (POST /transfer; FromAccountRef, ToAccountRef, Amount; delete), CreditCardPayment, SalesReceipt, RefundReceipt.
- Bank feeds / bank statement lines / reconciliation status via API: NOT STATED IN DOCS (entity list pages read).

### l. Currencies and exchange rates
- CompanyCurrency (multicurrency companies only): POST /companycurrency (create), GET, query, update; delete = Active=false.
  Fields: Id, Code (3-letter), Name, Active, CustomField, MetaData.
- ExchangeRate: GET /exchangerate?sourcecurrencycode=<code>[&asofdate=<yyyy-mm-dd>], query, update (POST). Fields: SourceCurrencyCode,
  TargetCurrencyCode (3 chars), Rate (Decimal), AsOfDate, SyncToken, MetaData. No create/delete.

### m. Tracking dimensions
- Class: POST /class (create/update), GET, query; Active=false to delete. Fields: Id, Name, ParentRef, SubClass, FullyQualifiedName, Active.
  Used as ClassRef on transactions and lines.
- Department (locations): POST /department, GET, query. Fields: Id, Name, ParentRef, SubDepartment, FullyQualifiedName, Active.
  Used as DepartmentRef on transactions.
- Projects: Customer with IsProject=true (Customer entity), and the premium Projects GraphQL API. Custom fields and Dimensions:
  premium GraphQL APIs (not Builder tier). Tracking categories: NOT a concept in QBO docs.

### n. Attachments: Attachable
- POST /attachable (create note-only or update), POST /upload (multipart upload of files, "overall request size must not exceed
  100 MB"), GET /attachable/<id>, query, delete (?operation=delete), download via GET /download/<attachableId> or TempDownloadUri / FileAccessUri.
- Fields: Id, SyncToken, FileName (max 1000), Note (2000), Category, ContentType, Size, AttachableRef[] (links: EntityRef
  {type, value}, IncludeOnSend), FileAccessUri, TempDownloadUri, ThumbnailFileAccessUri, ThumbnailTempDownloadUri, Tag, Lat, Long,
  PlaceName. A record may hold a note only, a file only, or both. Up to 10,000 attachments per transaction.

## 11. Reports
Source: DOC api/accounting/all-entities/<report>. Endpoint pattern: GET /v3/company/<realmId>/reports/<ReportName>?<param>=<value>.
Accept application/json. Response shape (XSD Report.xsd and samples): { Header {Time, ReportName, ReportBasis (Cash/Accrual),
StartPeriod, EndPeriod, Currency, SummarizeColumnsBy, Customer.., Option[{Name,Value}]}, Columns {Column[{ColTitle, ColType,
MetaData[]}]}, Rows {Row[]} }. Row has type (Section or Data per RowTypeEnum), group (e.g. Income, Expense, COGS), Header {ColData[]},
Rows {Row[]} (nested sections), Summary {ColData[]}, and ColData[{value, id, href}] for data rows. Values are strings.
- ProfitAndLoss: /reports/ProfitAndLoss. Params: start_date, end_date (YYYY-MM-DD), date_macro (Today, Yesterday, This Week, Last
  Week, This Week-to-date, Last Week-to-date, Next Week, Next 4 Weeks, This Month, Last Month, This Month-to-date, Last
  Month-to-date, Next Month, This Fiscal Quarter, Last Fiscal Quarter, This Fiscal Quarter-to-date, Last Fiscal Quarter-to-date,
  Next Fiscal Quarter, This Fiscal Year, Last Fiscal Year, This Fiscal Year-to-date, Last Fiscal Year-to-date, Next Fiscal Year),
  accounting_method (Cash, Accrual), summarize_column_by (Total, Month, Week, Days, Quarter, Year, Customers, Vendors, Classes,
  Departments, Employees, ProductsAndServices), customer, vendor, class, department, item (comma lists of ids), adjusted_gain_loss,
  sort_order (ascend, descend), qzurl (quick zoom URLs). Period comparison via summarize_column_by (columns per period).
  Also ProfitAndLossDetail exists.
- BalanceSheet: /reports/BalanceSheet. Params as P&L (customer, qzurl, accounting_method, start_date, end_date, date_macro,
  adjusted_gain_loss, class, item, sort_order, summarize_column_by, department, vendor).
- TrialBalance: /reports/TrialBalance (FR locale: /reports/TrialBalanceFR). Params: accounting_method, start_date, end_date,
  date_macro, sort_order, summarize_column_by.
- GeneralLedger: /reports/GeneralLedger. Params: customer, account, accounting_method, source_account, start_date, end_date,
  date_macro, account_type (AccountsPayable, AccountsReceivable, Bank, CostOfGoodsSold, CreditCard, Equity, Expense, FixedAsset,
  Income, LongTermLiability, NonPosting, OtherAsset, OtherCurrentAsset, OtherCurrentLiability, OtherExpense, OtherIncome), sort_by,
  sort_order, summarize_column_by, department, vendor, class, columns (e.g. account_name,subt_nat_amount). JournalReport, TransactionList
  (and ...ByCustomer, ...ByVendor, ...WithSplits) also exist for transaction detail.
- Aged receivables: /reports/AgedReceivables (summary; ARAgingDetail separate). Params: customer, qzurl, date_macro, aging_method
  (Report_Date, Current), report_date (YYYY-MM-DD), sort_order, department. Aging period / num_periods params: not listed on page.
- Aged payables: /reports/AgedPayables (APAgingDetail separate). Params: customer, qzurl, vendor, date_macro, department, report_date,
  sort_order, aging_method.
- CashFlow: /reports/CashFlow. Params: customer, vendor, start_date, end_date, date_macro, class, item, sort_order,
  summarize_column_by, department. No accounting_method parameter listed.
- Other report entities listed: AccountListDetail, CustomerBalance(Detail), CustomerIncome, InventoryValuationDetail/Summary,
  SalesByClassSummary, SalesByCustomer, SalesByDepartment, SalesByProduct, TaxSummary, VendorBalance(Detail), VendorExpenses.
- Report size and paging: the Developer FAQ (https://help.developer.intuit.com/s/faqs, section "Reports and
  LinkedTransactions", read 2026-12-20; the page needs JavaScript) answers "do you support pagination for reports?"
  with "No, we do not support pagination", states "The Reports API response has a max cell limit of 400,000", and says
  an answer over the limit should end with "Unable to display more data. Please reduce the date range." It does not
  say how cells are counted, or where in the answer the notice sits. NOT SETTLED in the sandbox: its data is far
  below the limit.
- GeneralLedger, settled by sandbox calls on 2026-12-20 (source page:
  https://developer.intuit.com/app/developer/qbo/docs/api/accounting/report-entities/generalledger):
  - With `columns=tx_date,txn_type,cust_name,vend_name,name,memo,account_name,debt_amt,credit_amt` the answer holds
    `Header.Currency`, `Columns.Column[]` with the key of each column in `MetaData` (`Name: ColKey`), and `Rows.Row[]`.
    Each account is a `Section` (Header, Rows, Summary); sub accounts are sections inside it, nested up to 3 levels
    in the sandbox. Each posting is a `Data` row with `ColData` in column order.
  - `txn_type` carries the transaction id in `id`; `account_name` the account id; `cust_name`, `vend_name` and `name`
    the customer or vendor id. When a row names both a customer and a vendor (seen on a Bill and an Expense), `name`
    holds the vendor.
  - Amounts can lack their leading zero (`.00`). No row had both a debit and a credit. Inventory Adjust rows can have
    neither. No negative amount was seen.
  - Columns that are not turned on for the company are left out of the answer without an error: `klass_name`,
    `dept_name`, `nat_foreign_amount`, `currency`, `exch_rate` (the sandbox has multicurrency, classes and locations off).
    Turning class and location tracking on in the sandbox did not bring them back while the company had no classes
    or locations.
  - `account=a,b` keeps only the rows of those accounts.
  - `start_date` equal to `end_date` works, although the page says start "must be less than" end.
  - The text of `txn_type` is a display name (Invoice, Bill, Payment, Expense, Check, Bill Payment (Check), Deposit,
    Inventory Adjust, Cash Expense, Credit Card Expense, Sales Receipt, Journal Entry, Bill Payment (Credit Card),
    Sales Tax Payment, Vendor Credit, Refund, Credit Memo, Credit Card Credit). Whether it is translated for
    companies in other languages: NOT STATED IN DOCS.
  - The columns of the foreign currency amounts: NOT STATED IN DOCS (the multicurrency column table on the page is
    empty).
- TrialBalance, ProfitAndLoss and BalanceSheet, settled by sandbox calls on 2026-12-20 (source pages:
  https://developer.intuit.com/app/developer/qbo/docs/api/accounting/report-entities/trialbalance,
  .../report-entities/profitandloss, .../report-entities/balancesheet):
  - TrialBalance: the columns carry no `ColKey` MetaData (types Account, Money, Money). Account rows have no `type`;
    `ColData` is [account with `id`, debit, credit]. The report is flat, with a `GrandTotal` Section that holds only
    a Summary. `accounting_method=Cash` works.
  - ProfitAndLoss: the columns carry `ColKey` account and total. Top-level Sections carry a `group`: Income, COGS,
    GrossProfit, Expenses, NetOperatingIncome, OtherIncome, OtherExpenses, NetOtherIncome, NetIncome. GrossProfit,
    NetOperatingIncome, NetOtherIncome and NetIncome hold only a Summary. A Data row carries the account id in
    `ColData[0]`. An account with sub accounts is a Section whose `Header.ColData[0]` carries its id and whose
    `Header.ColData[1]` its own amount, which can be empty (6 of 10 headers had an amount). No child row repeats its
    parent's id, and no id appears twice.
  - BalanceSheet: top-level groups TotalAssets and TotalLiabilitiesAndEquity. Equity holds a Data row with `group`
    NetIncome and no account id: the net income of the current fiscal year.
  - On the BalanceSheet and the TrialBalance, the retained earnings account shows its own balance plus the net
    income of every earlier fiscal year, and the TrialBalance shows the income and expense accounts from the start
    of the fiscal year only. A TrialBalance at 2026-06-30 differed from the ledger by 100.00 of 2025 net income,
    shown on the retained earnings account; with it moved back to its accounts, the TrialBalance matched the
    ledger at 2025-12-31 and 2026-06-30. A ProfitAndLoss from `start_date=1900-01-01` is accepted, so that
    income can be read and taken out again.
  - `select Id, AccountSubType from Account where AccountSubType = 'RetainedEarnings'` answers with the company's
    retained earnings account (one in the sandbox).
  - Amounts are strings, can be negative, and can lack their leading zero.
  - Without `start_date`, all three reports ignore `end_date` and cover a default period up to today: for
    `end_date=2025-12-31` the Header showed 2026-12-01 to 2026-12-19 on the TrialBalance (month to date) and
    2026-01-01 to 2026-12-19 on the BalanceSheet and ProfitAndLoss (year to date). The pages do not say so.
    With `start_date` set, the TrialBalance and BalanceSheet are as of `end_date`, and gave the same accounts and
    amounts for `start_date=1900-01-01` and for `start_date` equal to `end_date`, at three dates.
- AgedReceivables and AgedPayables (source page:
  https://developer.intuit.com/app/developer/qbo/docs/api/accounting/report-entities/aragingsummary; the page says
  aging_method is "The date upon which aging is determined" with supported values Report_Date and Current, and
  report_date is "Start date to use for the report, in the format YYYY-MM-DD"). Settled by sandbox calls on 2026-12-20:
  - Columns: the contact (ColType Customer or Vendor, empty title), then Money columns titled Current, 1 - 30,
    31 - 60, 61 - 90, 91 and Over, Total. The sample on the page writes "91 and over".
  - Top-level contact rows have no `type`; `ColData[0]` carries the contact id. A customer with sub-customers is a
    Section whose `Header.ColData[0]` carries the parent's id and empty amounts, and whose rows (type Data) are the
    sub-customers. The last row is a `GrandTotal` Section with only a Summary. Every row with `ColData` adds up to the
    grand total, column by column, at two days for each report. No id appears twice.
  - `report_date` in the past gives the balances open on that day: an invoice paid on a day is in the report of the
    day before and not in the report of that day, and the totals differ from today's. Without `aging_method`, the
    report is the same as with `aging_method=Report_Date`. With `aging_method=Current`, a past report differs.
  - Amounts can be negative (-0.01 rows of 91 and Over). The Header has no ReportBasis.

## 12. Known gaps and quirks
- Account, Customer, Vendor, Item, Class, Department, CompanyCurrency cannot be deleted; deactivate with Active=false.
- TaxCode and TaxRate cannot be created directly (use TaxService); they are excluded from CDC with TaxAgency, TimeActivity, JournalCode.
- Group (bundle) items cannot be created via API.
- Void leaves the transaction with zeroed amounts and "Voided" in PrivateNote; delete requires unlinking linked transactions.
- Read-only attributes are ignored silently.
- Minor versions below 75 are ignored since Aug 1, 2025 (always minor 75 or higher behavior).
- Invoice, Estimate etc.: DocNumber max 21 chars; AcctNum max 7 (US/UK/IN) or 20 (AU/CA).
- Region differences: GlobalTaxCalculation and TaxCodeRef on accounts for global locales; TrialBalanceFR; non-US UTF-8 vs US
  ISO-8859-1; AcctNum length; T4A/T5018 vendor flags for CA; TPAR for AU.
- Premium APIs (Projects, Custom Fields, Sales Order, Sales Tax, Dimensions, Payroll Compensation) require Silver tier or above;
  Payroll Compensation not in sandbox.
- A 200 response can still carry a Fault element.
- CDC returns max 1000 objects and 30 day look-back; webhooks are thin and may be missed (docs recommend CDC reconciliation).
- Webhook payload format changed (CloudEvents style); older docs/examples show a different shape.

## 13. Official SDKs
(GitHub API, repos under github.com/intuit; all Apache-2.0)
- Java: https://github.com/intuit/QuickBooks-V3-Java-SDK ; latest release v6.6.4 (2026-12-10); latest tag v6.7.0. Contains XSDs.
- .NET: https://github.com/intuit/QuickBooks-V3-DotNET-SDK ; latest release V14.7.1.6 (2026-09-17).
- PHP: https://github.com/intuit/QuickBooks-V3-PHP-SDK ; latest release v6.4.2 (2026-12-10).
- OAuth clients only: Node.js/JavaScript https://github.com/intuit/oauth-jsclient (npm intuit-oauth, release 4.2.5, 2026-07-15);
  Python https://github.com/intuit/oauth-pythonclient (1.2.7, 2026-07-22); Ruby https://github.com/intuit/oauth-rubyclient.
  DOC oauth-2.0: "Our SDKs are only for OAuth 2.0 and QuickBooks Online. SDKs aren't required".
- Official TypeScript/JavaScript Accounting API SDK (entities): NOT FOUND in official sources. Only the OAuth client exists
  for Node.js.
- Intuit Developer MCP mentioned in DOC get-started/start-developing-your-app (not read further).

## 14. Sources
- DOC = https://developer.intuit.com/app/developer/qbo/docs/ ; pages read (headless Playwright): learn/rest-api-features,
  learn/limits-and-throttles, learn/scopes, learn/premium-apis, learn/learn-basic-field-definitions,
  learn/explore-the-quickbooks-online-api/change-data-capture, .../data-queries, .../minor-versions, get-started,
  get-started/start-developing-your-app, develop/authentication-and-authorization/oauth-2.0, .../faq,
  .../oauth-openid-discovery-doc, develop/sandboxes, develop/webhooks, develop/webhooks/configure-webhooks,
  develop/webhooks/data-objects, develop/webhooks/best-practices, develop/troubleshooting/error-codes, go-live,
  go-live/publish-app, go-live/list-on-the-app-store, go-live/list-on-the-app-store/what-to-expect-during-the-review.
- Entity pages (DOC api/accounting/all-entities/): account, companyinfo, customer, vendor, item, taxcode, taxrate, taxservice,
  invoice, creditmemo, bill, vendorcredit, payment, billpayment, journalentry, deposit, purchase, transfer, companycurrency,
  exchangerate, class, department, attachable, batch, preferences, changedatacapture, profitandloss, balancesheet, trialbalance,
  generalledger, aragingsummary, apagingsummary, cashflow.
- XSD: ipp-v3-java-data/src/main/xsd/Finance.xsd, IntuitBaseTypes.xsd, Report.xsd (raw.githubusercontent.com/intuit/QuickBooks-V3-Java-SDK/develop/...)
- https://api.github.com/orgs/intuit/repos, https://api.github.com/repos/intuit/<repo>/releases/latest and /tags (SDK versions)
- Not loadable: https://developer.intuit.com/app/developer/appPartnerProgram, .../develop/app-partner-program/faq (empty).
