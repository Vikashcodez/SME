# TECTUM SME accounting engine and XML interchange audit

17 December 2026 · Repository HEAD `9a83193` · Static review of working tree

**Evidence boundary.** PostgreSQL access failed before authentication or SQL execution. The configured local endpoint and explicit IPv4 loopback returned Node pg EACCES. Native psql reported Windows socket denial 10013. No company, FY, live DDL, row counts, amounts or API responses were obtained. No live discrepancy or cause is established. The SQL below separates source evidence from pending tests. No application startup, migrations, test fixtures, imports, exports or repairs were run.

## 1. XML workflow

Paths below are relative to `backend/src/`. X = `services/TallyXmlService.js`, P = `services/TallyExportPreviewService.js`, B = `services/AccountingBalanceService.js`, G = `services/AccountGroupService.js`, A = `controllers/Accounting.Controller.js`. Numbers identify source lines.

`controllers/TallyImport.Controller.js` resolves company/branch, extracts XML and options (16–47), delegates preview (153) and execution (208). X553 parseTallyXmlEntities uses XmlParserCore.js and XmlFormatDetector.js. Buffer decoding covers UTF-8/BOM and UTF-16 LE/BE with byte probing. String input already depends on upstream decoding. Tree traversal, name/alias selection (X150), date normalization and format/profile mapping precede module selection (X1278). Unresolved mapping suppresses financial impact (1946). The schema catalogue at X289 describes capabilities. The actual parser and write lists below determine persistence.

### Fields and identity

| XML source | Resolution and database destination |
|---|---|
| GROUP NAME attribute/name list, alias, GUID, MASTERID, REMOTEID | X780–813, 2052, 2491 → account_groups.group_name, alias, tally_guid, master_id, remote_id. Internal group_code is prepared separately. |
| GROUP.PARENT | Primary → null parent_group_id. Otherwise resolve canonical role then trimmed case-insensitive name → parent group_id. X187,520,1483,2462. |
| BASICGROUPISDEEMEDPOS / NATURE, ISREVENUE, AFFECTSGROSSPROFIT | X195,789,2490 → root nature and affects_gross_profit inferred from hint, revenue and English name patterns. G493 prepares nature, normal_balance, report_type and equity classification. Child classification comes from parent. |
| ISSUBLEDGER, NETTBALANCES / NETBALANCEREPORTING | account_groups.is_sub_ledger, net_balance_reporting via preparation. ISADDABLE is absent from this creation payload. |
| LEDGER NAME, alias, GUID, MASTERID, REMOTEID, PARENT | X814–915,1525,2729 → ledgers.ledger_name, alias, tally_guid, master_id, remote_id, group_id. Parent canonical code precedes name. Existing GUID precedes reserved P&L match then name. Missing new parent → ERROR_MISSING_GROUP. |
| STARTINGFROM / OPENINGBALANCEDATE, OPENINGBALANCE | ledgers.starting_from, opening_balance_date, opening_balance/type and initial current_balance/type. FY-specific ledger_opening_balances has ledger_id, financial_year_id, branch_id, effective_date, opening_balance/type. Header period can supply date. |
| CLOSINGBALANCE | closing_balance_xml/type in parsed data. Report comparisons X1773–1807 use closing magnitude if positive, otherwise opening. Explicit zero can therefore appear as opening. No general replacement of computed closing by this tag. |
| LEDGERCLOSINGVALUES.LIST DATE/VALUATIONDATE and AMOUNT/VALUE | X838,2880–2960 → ledger_closing_valuations by company/branch/FY/ledger, valuation_date, amount, balance_type, valuation_type, source_format/guid. Dated zero is distinguishable from absence. |
| ISBILLWISEON, ISCOSTCENTRESON, PARTYGSTIN, INCOMETAXNUMBER, address/state/PIN/contact, account/IFSC/bank | Ledger flags maintain_bill_by_bill, is_cost_centres_applicable and structured mailing_details, tax_details, banking_details. Compare X850–915,2729 and output X3774–86 for supported subsets. |
| STOCKITEM NAME, PARENT, BASEUNITS, HSN, rate, GUID | X942–970,2989–3025 → raw_materials or products name, category, unit_of_measure, hsn_code, gst_rate, unit_price or selling_price/cost_price, tally_guid. Parsed opening quantities and batches have no quantity column in these master inserts. |
| VOUCHER DATE, EFFECTIVEDATE, VCHTYPE/VOUCHERTYPENAME, VOUCHERNUMBER, NARRATION, REFERENCE, REFERENCEDATE | X980–1165,3222 → vouchers.voucher_date, effective_date, normalized voucher_type_id, voucher_number, narration, reference_number/date. Date resolves financial_year_id. GUID/MASTERID/ALTERID/REMOTEID → tally_guid/master_id/alter_id/remote_id. |
| ALLLEDGERENTRIES.LIST / LEDGERENTRIES.LIST LEDGERNAME, AMOUNT, ISDEEMEDPOSITIVE | Name lookup → voucher_lines.ledger_id. Parent voucher_id, line_number, debit_amount, credit_amount, narration, effective_date at X3313. Inventory ACCOUNTINGALLOCATIONS.LIST is another entry path (1081). |
| BILLALLOCATIONS.LIST, BANKALLOCATIONS.LIST, CATEGORYALLOCATIONS.LIST / COSTCENTREALLOCATIONS.LIST, inventory | X1004–1100,3313,3362 → bill_allocations references and amount/side, line bank_allocations, cost_centre_allocations, inventory_allocations. B371 cost-centre filter joins voucher_line_cost_allocations. A JSON allocation alone cannot satisfy that join. Verify relational population separately. |

XmlParserCore.js:734–825 resolves Dr/Cr suffix first, then deemed-positive Yes = debit / No = credit, then negative = debit and positive = credit under Tally defaults. Stores magnitude plus side, internal signed debit positive. Four-place scaled arithmetic precedes two-place output. Voucher acceptance requires positive debit and absolute DR−CR below 0.005 (X1162). Post-write reconciliation uses a separate 0.01 tolerance (3520).

### Preview and execution decisions

1. X1296 previewTallyXmlImport loads existing identities and FYs. sortGroupsParentFirst orders incoming dependencies. GUID → canonical self → name matches predefined or custom groups. Cycles and absent parents produce errors. Existing and predefined groups are skipped, with possible missing GUID backfill by GUID/name at execution. A canonical-only alias match need not backfill. New parents enter the transaction map before children. A matched group does not automatically adopt XML hierarchy changes.
2. X2294 executeTallyXmlImport rebuilds preview without financial impact, then processes selected entities transactionally. DAY_BOOK bypasses group creation. Master-only imports can change reports through openings and valuations even without movement. Existing opening differences above 0.005 or side changes are flagged. X2611–2652 queues nonmissing FY openings, distinguishes preserve/overwrite batches (2821), and guards base updates by updateExistingLedgerOpening, reserved status and earlier FY activity. Report opening synchronization is a separate opt-in path (3425). An FY snapshot and a base ledger can legitimately differ.
3. X1631–1715 matches voucher GUID or FY/type/normalized number. Idempotency uses tally-guid or type/date/number plus 12 hash characters (X277). A matched debit total differing by more than 0.05 triggers conflict, otherwise a duplicate can be skipped despite different lines. X2272,3382 maintain xml_external_identifiers. This is not line-by-line equivalence.
4. ISCANCELLED or ISDELETED triggers cancellation of a matched live voucher or skip. ISOPTIONAL skips. Invalid dates, imbalance, reserved non-journal use and closed-year checks govern creation. No distinct post-dated flag gate found. Future voucher_date controls period inclusion. Missing ledger names can resolve from incoming masters or optional autoCreateMissingLedgers (default false), using guessTallyGroupForMissingLedger. Inference can change classification. Inspect action counts and errors, since individual records can be skipped.
5. X3119 resolves/creates FYs, bulk inserts posted headers and lines, bill references and identities, reconciles posted amounts and records tally_xml_imports (3539). This path has its own checks, separate from services/VoucherService.js validateVoucherPayload:197 and services/AccountingPosting.js postAccountingVoucher:178.

### Projection and export

P2075 buildImportFinancialImpact builds present data, applies eligible master/opening/valuation changes and transaction additions to in-memory collections, removes matched cancellations (2383), then rebuilds transaction and financial reports (2592–2607). Group and ledger maps compare projected with present (2619,2656). A changed closing side can reduce one column while increasing another. Compare signed deltas. P886 buildContextFinancialReports has its own stock and profit formulas (1238–1396), with closing stock enabled for MASTER_ONLY and COMBINED. It does not prove parity with B or A.

P182 extractTallyExportDataset scopes masters, balances, dates and posted uncancelled transactions. P569 hashes a snapshot, P602/776 build previews, P1656 validates, P1947 coordinates. Controller verifyPreviewAndBuildAudit:392 and bundle/file handlers:425/509 precede download. X3597 exportTallyXmlWithMeta emits escaped TALLYMESSAGE Create records, resolved parent names, selected GUIDs and flags, effective openings (zero when disabled), dated valuations, voucher headers and ledger entries. XML debit is negative, credit positive, dates compact and amounts fixed to two decimals. Bill and bank details are reconstructed.

**Confirmed round-trip limitations.** X2490 uses inferred root GP even though X793 reads the explicit flag. X3737–46 omits root nature and revenue hint. X3773 substitutes Suspense A/c for missing parent names. Output X3811–55 collapses non-AGST_REF bills to New Ref and omits line inventory, cost-centre detail and line narration. Master/alter/remote IDs and arbitrary XML extensions are not fully re-emitted. Four-place amounts may change. X3064 cancellation by company/GUID lacks the branch predicate present in the ID path. Actual exposure depends on identity uniqueness and scope.

## 2. Hierarchy and accounting engine

Source schema lives in config/database.js:40 and config/accounting_schema.js plus the SQL paths above. companies.company_id scopes groups, ledgers, FYs and vouchers. Branch is an additional scope. account_groups self-references through parent_group_id. One ledger group_id points to one direct group. Vouchers own many lines, each referencing a ledger. Opening and valuation history are separate from cached ledger balances. Live constraints and indexes remain unverified.

G91 defines 28 predefined groups. G667 seeds them. G248 getCompanyGroupsHierarchy recursively walks roots, includes scoped shared groups and rejects repeated path IDs. No configured level limit was seen. Disconnected cycles can disappear. G291–306 inherits nature, treats equity as liability with separate classification, inherits GP except system children of legacy income/expense wrappers, and ORs subledger/net flags down paths. G379 resolves classification and G493 checks duplicates, parent validity and cycles.

B805 getRecursiveGroupBalances buckets each grouped ledger once by group_id. computeNode memoizes direct plus child counts, signed openings, DR/CR turnover and gross closing sides. Net = opening + DR − CR. Positive net goes to debit, negative magnitude to credit. B909 selects net or gross with g.net_balance_reporting. Opposite-side balances survive gross presentation. Opening is always netted. Only sum disjoint roots. Null group IDs are skipped and inaccessible groups cannot contribute through a valid root. Exactly-once inclusion requires one reachable path per included ledger. B983/1027 supply drill-down and summary, A200 exposes group summary.

### Periods and balances

B119 resolveReportingPeriodContext resolves FY and date bounds. B257 getCompanyLedgerBalances separates permanent and nominal movements. The actual join and scope excerpt (B478–486) is

```sql
FROM voucher_lines vl
INNER JOIN vouchers v
    ON v.voucher_id = vl.voucher_id
   AND v.company_id = $1
   AND v.is_posted = TRUE
   AND COALESCE(v.is_cancelled, FALSE) = FALSE
-- optional cost-centre join here
LEFT JOIN anchor_lobs alob ON alob.ledger_id = vl.ledger_id
WHERE ($5::BIGINT IS NULL OR v.branch_id = $5::BIGINT)
```

B388–402 selects latest eligible FY opening per ledger, then prefers matching branch and latest ID. Prior and inclusive period SUM(CASE ...) use voucher_date, not line effective_date. Branch-specific ledger selection B526 requires exact branch while openings can include shared rows. B27 computeSignedLedgerBalance uses signed base + prior debit − prior credit = opening, then opening + period debit − period credit = closing. Split each signed value by sign. B1081/1131/1192 maintain stored current balances by recalculation or delta. They are not historical snapshots.

Carry-forward requires nominalScopeFromFyStart, a date boundary and no cost-centre filter. B298–348 detects previous activity and latest snapshot. B535–658 handles exact overrides, nominal resets, permanent history and prior stock. When prior activity qualifies without a requested-year snapshot, retained result = prior nominal voucher net + reset nominal net + prior stock adjustment. B658–683 credits profit to one preferred reserved P&L opening unless overridden. Test partial FY snapshots because the snapshot indicator is company-scope while overrides are ledger-specific.

B1311 resolvePeriodStockValuation uses prior valuations or book openings. Closing = positive available quantity × unit cost summed across raw_material_inventory and product_inventory + signed manual valuations + qualifying perpetual ledger stock. Explicit zero, partial and missing valuations have distinct statuses. B1343–51 inventory SQL has no as-of date. Current quantities can affect historical statements. Verify overlap between inventory and ledger sources.

| API in A | Calculation |
|---|---|
| getTrialBalance 2157 | Totals individual ledger sides at scale 10,000, skips empty reserved rows, exposes group results separately. At 2257 a rounded opening difference of at least 0.01 produces an opposite synthetic tally-diff-opening row. Compare raw openings before accepting balanced totals. |
| getProfitAndLoss 2611 | Signed FY opening O included when no FY start or range starts at/before it. Income = CR − DR − O, expense = DR − CR + O. Ancestor roles and effective GP split trading and indirect items. Gross = sales/direct income + closing stock − opening stock − purchases − direct expenses. Net = gross + indirect income − indirect expenses. |
| getBalanceSheet 2825 | Uses signed closing for assets and its inverse for liabilities, separates reserved results and physical stock. Current result = operating income − expenses + closing stock − opening stock. A3057 adds excess opening DR to capital/reserves or excess CR to other assets. These are presentation rows, not posted corrections. |
| getDayBook 2345 / getDayBookMonthlySummary 3215 | Posted uncancelled voucher detail and date summaries. Cash/bank opening comes from balances, then receipts less payments. A2510 guards against adding prior movement twice. Monthly path separately requests FY balances and stock. |
| getLedgerStatement 1451 | Central opening at 1489, posted uncancelled detail at 1539. Running signed amount = opening + cumulative DR − CR. Compare final amount to B for identical filters. |

## 3. Frontend reconciliation

Under frontend/src/pages/Commercial, TallyImports.jsx:1007,1333 passes financial_impact to components/Tally/ImportFinancialImpactTabs.jsx under frontend/src. TrialBalance.jsx:505–574 converts backend group amounts to numbers, normalizes nature buckets, adds special reserved/balancing rows and hides small values. Lines 641–699 derive chart magnitudes and 1260 reduces subgroup rows. Voucher edit checks at 1110 use 0.01, distinct from XML tolerance. BalanceSheet.jsx:172,241 filters optional rows below 0.005 with no ledgers. ProfitAndLoss.jsx:210,635 uses absolute values for bar widths. These transformations mean a visible subtotal or chart is insufficient evidence of raw posting parity. End-to-end UI, Day Book and statement parity remain untested.

## 4. Database verification pending

The following independent read-only script was prepared but could not run. First means lowest company_id. Verify installed columns first. Query two returns path coverage and base-to-cache arithmetic, not FY-adjusted financial statements. The final query identifies header/line exceptions without inventing target totals.

```sql
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SELECT table_name, column_name, data_type, is_nullable
FROM information_schema.columns WHERE table_schema=current_schema()
AND table_name IN ('companies','account_groups','ledgers','financial_years',
'ledger_opening_balances','ledger_closing_valuations','vouchers','voucher_lines')
ORDER BY table_name,ordinal_position;

WITH RECURSIVE c AS (SELECT min(company_id) id FROM companies),
g AS (SELECT a.* FROM account_groups a,c WHERE a.company_id=c.id OR a.company_id IS NULL),
tree AS (
 SELECT group_id,group_id root,nature,ARRAY[group_id] path FROM g WHERE parent_group_id IS NULL
 UNION ALL
 SELECT a.group_id,t.root,t.nature,t.path||a.group_id FROM g a JOIN tree t
 ON a.parent_group_id=t.group_id WHERE NOT a.group_id=ANY(t.path)
), m AS (
 SELECT vl.ledger_id,sum(vl.debit_amount-vl.credit_amount) movement
 FROM vouchers v JOIN voucher_lines vl USING(voucher_id) JOIN c ON c.id=v.company_id
 WHERE v.is_posted AND NOT coalesce(v.is_cancelled,false) GROUP BY vl.ledger_id
), l AS (
 SELECT a.*,CASE WHEN opening_balance_type='CR' THEN -opening_balance ELSE opening_balance END op,
 CASE WHEN current_balance_type='CR' THEN -current_balance ELSE current_balance END cached
 FROM ledgers a JOIN c ON a.company_id=c.id
)
SELECT g.group_id,g.parent_group_id,g.nature,t.root,t.path,t.nature root_nature,
 l.ledger_id,l.branch_id,l.op,m.movement,l.cached,
 l.op+coalesce(m.movement,0)-l.cached cache_delta,
 count(t.root) OVER(PARTITION BY l.ledger_id) root_paths
FROM g LEFT JOIN tree t ON t.group_id=g.group_id
FULL JOIN l ON l.group_id=g.group_id LEFT JOIN m ON m.ledger_id=l.ledger_id
ORDER BY t.path,l.ledger_id;

SELECT f.year_label,o.branch_id,o.ledger_id,o.opening_balance,o.opening_balance_type,
 o.effective_date FROM ledger_opening_balances o JOIN financial_years f USING(financial_year_id)
WHERE o.company_id=(SELECT min(company_id) FROM companies) ORDER BY f.start_date,o.ledger_id;

SELECT v.financial_year_id,v.branch_id,v.voucher_id,v.voucher_date,
 count(vl.line_id) lines,sum(vl.debit_amount) dr,sum(vl.credit_amount) cr
FROM vouchers v LEFT JOIN voucher_lines vl USING(voucher_id)
LEFT JOIN ledgers l ON l.ledger_id=vl.ledger_id AND l.company_id=v.company_id
WHERE v.company_id=(SELECT min(company_id) FROM companies)
AND v.is_posted AND NOT coalesce(v.is_cancelled,false)
GROUP BY v.voucher_id,v.financial_year_id,v.branch_id,v.voucher_date
HAVING count(vl.line_id)=0 OR count(l.ledger_id)<>count(vl.line_id)
 OR sum(vl.debit_amount) IS DISTINCT FROM sum(vl.credit_amount);
ROLLBACK;
```

For each non-null ledger check path count one, active status, branch visibility and root nature. Review shared groups and reserved exceptions separately. Compare each FY snapshot and dated valuation to the selected anchor, then reconcile period movements, signed ledger closes, gross roots, net display and synthetic rows in that order. Use identical branch, dates, cost centre and import options for P, A and UI. No figures, duplicates, missing parents, incorrect classifications or preview differences have been confirmed in company records.
