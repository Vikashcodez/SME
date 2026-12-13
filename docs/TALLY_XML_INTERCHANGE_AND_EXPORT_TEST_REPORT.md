# TectumSME — Universal Tally XML Interchange, Pre-Export Financial Preview & Import Impact Documentation

## 1. Executive Summary

TectumSME provides a unified, reconciled XML integration and financial preview engine across **XML Import (`XML Interchange`)** and **XML Export (`Preview & Export XML`)**:

1. **Tally XML Import Preview (`Present + Added = Projected`)**: Before writing any imported XML records into PostgreSQL, users can inspect both the raw XML object mappings (`Groups`, `Ledgers`, `Closing Valuations`, `Stock Items`, `Transactions`, `Validation`) and full **Trial Balance**, **Profit & Loss**, and **Balance Sheet** comparisons showing **Present DB**, **+ Added by XML**, and **Projected (After Import)** totals.
2. **Tally XML Export Preview & Snapshot Integrity**: Direct blind XML downloads are disabled. Every export first runs through an 8-tab financial preview, contextual report reconciliation, and accounting integrity validation, locked by a deterministic SHA-256 `snapshot_hash` and persisted in `tally_xml_exports`.

---

## 2. System Architecture & Key Modules

| Layer | File | Responsibility |
|---|---|---|
| **Database Schema** | `backend/src/config/accounting_schema.js` | Defines `tally_xml_exports` audit log table and attaches PostgreSQL `validate_operational_branch_company()` trigger integrity for tenant branch-company isolation. |
| **Preview & Reconciliation Engine** | `backend/src/services/TallyExportPreviewService.js` | Single source of truth for `extractTallyExportDataset`, `computeExportSnapshotHash`, `previewTallyXmlExport`, `buildImportFinancialImpact`, `recordTallyXmlExport`, and `listTallyXmlExports`. |
| **XML Interchange Engine** | `backend/src/services/TallyXmlService.js` | Integrates `buildImportFinancialImpact` into `previewTallyXmlImport` (`financial_impact`), and implements `exportTallyXmlWithMeta` backed directly by `extractTallyExportDataset` for 100% preview-to-XML parity. |
| **Controller** | `backend/src/controllers/TallyImport.Controller.js` | Handles `previewTallyImport`, `previewTallyXmlExportEndpoint`, `exportTallyXmlBundle`, `getTallyExportHistory`, and validated `exportTallyXmlFile` (`409` stale snapshot / `422` validation block). |
| **Routes** | `backend/src/routes/Accounting.Routes.js` | Exposes RBAC-protected (`authenticate`, `enforceTenantScope`, `requireRoles(BRANCH_ADMIN)`) endpoints under `/api/accounting/tally-imports/*`. |
| **Frontend API Client** | `frontend/src/services/api.js` | Adds `previewTallyXmlExport`, `exportTallyXmlBundle`, and `getTallyExportHistory`. |
| **Import Impact UI** | `frontend/src/components/Tally/ImportFinancialImpactTabs.jsx` | Renders `ImportFinancialImpactBanner` + `Trial Balance (Before/After)`, `Profit & Loss (Before/After)`, and `Balance Sheet (Before/After)` tabs inside XML Import Preview + Export Impact JSON download. |
| **Export Preview UI** | `frontend/src/components/Tally/TallyExportPreviewPanel.jsx` | Implements Stage 2–8 Export Selection, 8-tab Pre-Export Preview, hierarchical Group/Voucher drill-downs, stale snapshot lock, verified XML downloads, and Export History log. |
| **Interchange Workspace** | `frontend/src/pages/Commercial/TallyImports.jsx` | Integrates Import Financial Forecast and Export Preview & Reconciliation tabs while preserving existing import/schema/history tabs. |

---

## 3. API Endpoints Reference

All endpoints require an authenticated `BRANCH_ADMIN` session and derive `company_id` / `branch_id` strictly from verified tenant scope (`enforceTenantScope` rejects tampered tenant IDs with HTTP `403`).

| Method & Path | Purpose | Key Validations / Responses |
|---|---|---|
| `POST /api/accounting/tally-imports/preview` | Dry-run preview of uploaded/pasted XML with Present/Added/Projected financial forecast. | Honors `import_groups`, `import_ledgers`, `import_closing_valuations`, `import_vouchers`, `update_existing_ledger_opening`, `auto_create_missing_ledgers`, `allow_closed_fy`. Returns `financial_impact` alongside `preview`, `validation`, and `totals`. |
| `POST /api/accounting/tally-imports/execute` | Transactional import into PostgreSQL with FY isolation, dated closing valuations, and idempotency keys. | Re-uses core validation (`includeFinancialImpact: false`). |
| `POST /api/accounting/tally-imports/export-preview` | Generates 8-tab export preview, contextual reports, reconciliation, validation status, and `snapshot_hash`. | Separates `MASTER_ONLY`, `TRANSACTION_ONLY`, and `COMBINED` contexts. |
| `GET /api/accounting/tally-imports/export` | Downloads validated Master, Transaction, Combined, or Report XML and logs to `tally_xml_exports`. | Returns `409` if `expected_snapshot_hash` no longer matches live DB state; returns `422` if critical validations fail; sets `X-Export-Snapshot-Hash`. |
| `POST /api/accounting/tally-imports/export-bundle` | Atomically validates and returns both `tectumsme_masters.xml` and `tectumsme_transactions.xml`. | Verifies `expected_snapshot_hash` (`409` on mismatch) and logs `BOTH_BUNDLE` entry in `tally_xml_exports`. |
| `GET /api/accounting/tally-imports/export-history` | Retrieves company- and branch-scoped XML export audit history. | Ordered by `created_at DESC`, strictly scoped to authorized `(company_id, branch_id)`. |

---

## 4. Accounting & Reconciliation Rules

1. **Contextual Separation on Export Preview**:
   - **`MASTER_ONLY` (`MASTER_DATA`)**: Trial Balance, P&L stock, and Balance Sheet reflect opening balances and dated closing stock valuations only (`0.00` period voucher movement).
   - **`TRANSACTION_ONLY` (`DAY_BOOK`)**: Reports reflect selected voucher movements only (`opening_balances_excluded: true`), accompanied by `dependencies` notices detailing required existing Master ledgers.
   - **`COMBINED` (`Masters and Transactions`)**: Reconciles FY opening balances + prior-period movements (when partial window after FY start) + selected vouchers + dated stock valuations (`COGS = Opening Stock + Purchases + Direct Expenses - Closing Stock`).
2. **Import Financial Forecast (`Present + XML Added = Projected`)**:
   - **Zero Double Counting**: Existing/duplicate XML records (`SKIP_EXISTING`, `EXISTS`, `SKIP_CANCELLED`, `ERROR_*`) contribute `0.00` to `added`. Re-uploading an already-imported XML displays `+0.00` added and `Projected == Present`.
   - **Multi-FY Isolation**: Prior-FY nominal sales/expenses stay excluded from current-FY `Present` P&L while cash/bank closing balances and retained prior-period P&L carry forward accurately into the Balance Sheet.
3. **Zero Synthetic Balancing Plugs**: Neither import validation nor export preview ever generates artificial suspense/balancing entries to force unbalanced ledgers or vouchers to pass. Unbalanced vouchers, empty exports, invalid date ranges (`from_date > to_date`), broken group hierarchies, and unexplained Trial Balance / Balance Sheet discrepancies block export (`can_export: false`, HTTP `422`).

---

## 5. Automated Test Cases Catalog (`backend/test/tally-export-preview-reconciliation.test.js`)

| ID | Test Case | Scope & Assertions Verified | Outcome |
|---|---|---|---|
| **TC-01** | Live Database Company (`company_id = 152`, FY 2024–2025) Export Preview vs XML Parity | Parses generated XML via `parseXmlToTree` and verifies 100% equality against Preview across `MASTER_DATA`, `DAY_BOOK`, and `COMBINED`: groups (`total_groups`), ledgers (`total_ledgers`), opening DR/CR sums, voucher counts/entries, transaction DR/CR totals, and contextual report separation (`MASTER_ONLY` `0.00` tx vs `TRANSACTION_ONLY` dependency notices vs `COMBINED` balanced TB & BS). | **PASS** |
| **TC-02** | Opening/Closing Toggles, Dated `<LEDGERCLOSINGVALUES.LIST>` in COGS/P&L/BS & Isolated Reimport Round-Trip | Verifies dated stock valuation (`65,000.00`) computes COGS (`40,000 + 50,000 - 65,000 = 25,000`), Gross Profit (`60,000`), Net Profit (`50,000`), and BS Assets (`190,000 == Equity+Liabilities 190,000`); confirms `includeOpeningBalances: false` and `includeClosingValuations: false` strip openings/valuations in both Preview and XML; reimports Combined XML into a clean target company and verifies financial parity. | **PASS** |
| **TC-03** | HTTP Guardrails: Snapshot Invalidation (`409`), Validation Block (`422`), Bundle Download & History Audit | Confirms `POST /export-preview` -> `POST /export-bundle` returns both Master & Transaction XML + persists `BOTH_BUNDLE` record in `tally_xml_exports`; confirms cross-company tampering returns `403`; confirms mutating a ledger after preview causes HTTP `409 Conflict`; confirms inserting an unbalanced voucher causes validation `can_export: false` and blocks XML download with HTTP `422`. | **PASS** |
| **TC-04** | Import Preview Financial Forecast (`Present + Added = Projected`) Parity & Duplicate Protection | Seeds baseline DB (`Sales 20,000`, `Cash 120,000`), previews XML adding `Hardware Stock` (`15,000` opening, `25,000` closing valuation), `Purchases 30,000`, `Direct Expense 5,000`, `Sales 55,000`; verifies Preview predicts `Sales 75,000`, `COGS 25,000`, `Net Profit 50,000 (+30,000)`, `Assets 165,000 == Eq+Liab 165,000`; executes `executeTallyXmlImport` and asserts live post-import reports match Forecast `0.00` variance; re-previews duplicate XML and verifies `0.00` added. | **PASS** |
| **TC-05** | Multi-Branch Isolation on Import Forecast, Export Preview & Export History | Creates two branches (`North Branch` / `South Branch`) under one company; verifies cross-branch `branch_id` tampering returns HTTP `403`; verifies `update_existing_ledger_opening` toggle accurately controls `opening_debit.added` (`0.00` vs `10,000.00`); verifies Branch 1 never sees Branch 2 ledgers, transactions, or `tally_xml_exports` audit records. | **PASS** |
| **TC-06** | Validation Edge Cases & Multi-FY Nominal Carry-Forward Isolation | Verifies `EMPTY_TRANSACTION_EXPORT` blocking on empty FY; verifies `INVALID_DATE_RANGE` when `fromDate > toDate`; posts FY1 sale (`40,000`) then previews FY2 XML import (`18,000`) and confirms FY2 `Present Sales` stays `0.00` while FY1 cash (`40,000`) and retained prior-period P&L carry forward cleanly to Balance Sheet (`40,000 + 18,000 = 58,000`, difference `0.00`). | **PASS** |

---

## 6. Executed Verification Summary

All checks below were run sequentially with `NODE_ENV=test` cleanly inside rolled-back isolated transactions (zero dummy records committed):

### Backend Suites
- `test/tally-export-preview-reconciliation.test.js`: **6 / 6 passed** (`0` failed)
- `test/universal-xml-engine.test.js`: **4 / 4 passed** (`0` failed)
- `test/tally-xml-interchange.test.js`: **1 / 1 passed** (`0` failed)
- `test/multi-branch-isolation.test.js`: **1 / 1 passed** (`0` failed)
- `test/rbac-tenant-isolation.test.js`: **3 / 3 passed** (`0` failed)
- `test/tally-comprehensive-audit.test.js`: **1 / 1 passed** (`0` failed)

*(Note: Pre-existing legacy single-tenant test files `test/tally-28-groups.test.js` (`2/3` passed; pre-existing assertion expects 28 groups on default query) and `test/sales-tax-profit.test.js` (`3/4` passed; pre-existing fixture FK error on `products_company_id_fkey`) reflect earlier schema fixtures unrelated to the XML preview/export engine.)*

### Frontend Verification
- **ESLint** (`npx eslint src/components/Tally/TallyExportPreviewPanel.jsx src/components/Tally/ImportFinancialImpactTabs.jsx src/pages/Commercial/TallyImports.jsx src/services/api.js`): **Passed** (`0` errors, `0` warnings)
- **Production Build** (`npm run build`): **Passed** (`vite build` succeeded in `7.05s`, `2067` modules transformed, `0` errors)

---

## 7. Quick Verification Commands

```powershell
# Backend XML Import Forecast, Export Preview & Reconciliation Tests
cd d:\SME\SME\backend
$env:NODE_ENV='test'
node --test --test-concurrency=1 test/tally-export-preview-reconciliation.test.js
node --test --test-concurrency=1 test/universal-xml-engine.test.js test/tally-xml-interchange.test.js

# Frontend Lint & Production Build
cd d:\SME\SME\frontend
npx eslint src/components/Tally/TallyExportPreviewPanel.jsx src/components/Tally/ImportFinancialImpactTabs.jsx src/pages/Commercial/TallyImports.jsx src/services/api.js
npm run build
```
