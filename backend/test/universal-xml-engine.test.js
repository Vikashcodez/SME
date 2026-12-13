import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import pool from '../src/config/database.js';
import { initAccountingSchema, seedStandardAccountingMasters } from '../src/config/accounting_schema.js';
import {
    decodeTallyXmlBuffer,
    parseXmlToTree,
    parseTallyDate,
    parseTallyAmount,
    parseDecimalAmount,
    previewTallyXmlImport,
    executeTallyXmlImport,
    exportTallyXml
} from '../src/services/TallyXmlService.js';
import {
    getTrialBalance,
    getProfitAndLoss,
    getBalanceSheet,
    getDayBook
} from '../src/controllers/Accounting.Controller.js';

const withIsolatedTransaction = async (runFn) => {
    const client = await pool.connect();
    const origConnect = pool.connect.bind(pool);
    const origQuery = pool.query.bind(pool);

    await client.query('BEGIN');
    pool.connect = async () => ({
        query: (...args) => client.query(...args),
        release: () => {}
    });
    pool.query = (...args) => client.query(...args);

    const origClientQuery = client.query.bind(client);
    let savepointIdx = 0;
    client.query = async (sql, params) => {
        if (typeof sql === 'string') {
            const cmd = sql.trim().toUpperCase();
            if (cmd === 'BEGIN') return origClientQuery(`SAVEPOINT sp_uxml_${++savepointIdx}`);
            if (cmd === 'COMMIT') return origClientQuery(`RELEASE SAVEPOINT sp_uxml_${savepointIdx--}`);
            if (cmd === 'ROLLBACK') {
                if (savepointIdx > 0) return origClientQuery(`ROLLBACK TO SAVEPOINT sp_uxml_${savepointIdx--}`);
                return { rows: [] };
            }
        }
        return origClientQuery(sql, params);
    };

    try {
        return await runFn(client);
    } finally {
        pool.connect = origConnect;
        pool.query = origQuery;
        client.query = origClientQuery;
        await origClientQuery('ROLLBACK');
        client.release();
    }
};

const createTestCompanyAndBranch = async (client, labelPrefix) => {
    const suffix = `${Date.now()}${Math.floor(Math.random() * 1000)}`;
    const compRes = await client.query(
        `INSERT INTO companies (company_name, company_code, phone_number, email_id, company_type)
         VALUES ($1, $2, $3, $4, 'both') RETURNING company_id`,
        [`${labelPrefix} ${suffix}`, `U${suffix.slice(-7)}`, `98${suffix.slice(-8)}`, `${labelPrefix.toLowerCase()}_${suffix}@example.com`]
    );
    const companyId = compRes.rows[0].company_id;
    const brRes = await client.query(
        `INSERT INTO branches (company_id, branch_name, branch_code, address, phone_number, email_id)
         VALUES ($1, 'HQ Branch', $2, '1 Test Road', $3, $4) RETURNING branch_id`,
        [companyId, `BR${suffix.slice(-6)}`, `97${suffix.slice(-8)}`, `hq_${suffix}@example.com`]
    );
    const branchId = brRes.rows[0].branch_id;
    await seedStandardAccountingMasters(client, companyId);
    return { companyId, branchId };
};

const callReportCtrl = async (ctrlFn, companyId, branchId, query = {}) => {
    let statusCode = 200;
    let payload = null;
    await ctrlFn(
        {
            scopeCompanyId: companyId,
            scopeBranchId: branchId,
            query: { company_id: companyId, branch_id: branchId, ...query },
            user: { company_id: companyId, branch_id: branchId }
        },
        {
            status: (code) => {
                statusCode = code;
                return { json: (d) => { payload = d; } };
            },
            json: (d) => { payload = d; }
        }
    );
    return { statusCode, payload };
};

test('Universal XML Engine: Security (XXE/malformed), Encodings (UTF-8-BOM/UTF-16BE), Namespaces & Decimal Precision', async () => {
    await initAccountingSchema(pool);

    try {
        await withIsolatedTransaction(async (client) => {
            const { companyId, branchId } = await createTestCompanyAndBranch(client, 'SecEnc');

            // 1. XXE rejection
            const xxeXml = `<?xml version="1.0"?>
<!DOCTYPE foo [ <!ENTITY xxe SYSTEM "file:///etc/passwd"> ]>
<ENVELOPE><BODY><TALLYMESSAGE><LEDGER NAME="&xxe;"/></TALLYMESSAGE></BODY></ENVELOPE>`;
            await assert.rejects(
                () => previewTallyXmlImport(client, companyId, { xmlContent: xxeXml, branchId }),
                /prohibited|XXE|entity/i
            );

            // 2. Malformed XML rejection (unclosed tag)
            const malformedXml = `<ENVELOPE><BODY><LEDGER NAME="Broken"><PARENT>Cash-in-hand</LEDGER></BODY></ENVELOPE>`;
            assert.throws(
                () => parseXmlToTree(malformedXml),
                /Malformed XML/i
            );

            // 3. Unsupported non-accounting XML rejection
            const nonAcctXml = `<svg xmlns="http://www.w3.org/2000/svg"><circle cx="10" cy="10" r="5"/></svg>`;
            await assert.rejects(
                () => previewTallyXmlImport(client, companyId, { xmlContent: nonAcctXml, branchId }),
                /Unsupported XML format/i
            );

            // 4. UTF-16BE + Namespaces + Indian ₹ + 4-decimal precision
            const nsXml = `<?xml version="1.0" encoding="UTF-16"?>
<t:ENVELOPE xmlns:t="http://example.com/tally">
  <t:HEADER><t:TALLYREQUEST>Import Data</t:TALLYREQUEST></t:HEADER>
  <t:BODY>
    <t:IMPORTDATA>
      <t:REQUESTDATA>
        <t:TALLYMESSAGE>
          <t:LEDGER NAME="Precision Vendor ₹" ACTION="Create">
            <t:NAME>Precision Vendor ₹</t:NAME>
            <t:PARENT>Sundry Creditors</t:PARENT>
            <t:OPENINGBALANCE>₹1,23,456.7825 Cr</t:OPENINGBALANCE>
          </t:LEDGER>
        </t:TALLYMESSAGE>
      </t:REQUESTDATA>
    </t:IMPORTDATA>
  </t:BODY>
</t:ENVELOPE>`;
            const le = Buffer.from(nsXml, 'utf16le');
            const be = Buffer.allocUnsafe(le.length);
            for (let i = 0; i + 1 < le.length; i += 2) {
                be[i] = le[i + 1];
                be[i + 1] = le[i];
            }
            const utf16BeBuf = Buffer.concat([Buffer.from([0xfe, 0xff]), be]);
            const decoded = decodeTallyXmlBuffer(utf16BeBuf);
            assert.equal(decoded.encoding, 'UTF-16BE');

            const decAmt = parseDecimalAmount('₹1,23,456.7825 Cr');
            assert.equal(decAmt.amount4, 123456.7825);
            assert.equal(decAmt.side, 'CR');
            assert.equal(parseTallyAmount('-15000.00').signedDebit, 15000);
            assert.equal(parseTallyDate('31-Mar-2025'), '2025-03-31');

            const nsPrev = await previewTallyXmlImport(client, companyId, { xmlContent: utf16BeBuf, branchId });
            assert.equal(nsPrev.preview.ledgers.length, 1);
            assert.equal(nsPrev.preview.ledgers[0].ledger_name, 'Precision Vendor ₹');
            assert.equal(nsPrev.preview.ledgers[0].opening_balance_type, 'CR');
        });
    } finally {
        // Pool closed in final test
    }
});

test('Universal XML Engine: Custom Unfamiliar XML Schema Mapping, Reusable Profile & Auto-Matching', async () => {
    await withIsolatedTransaction(async (client) => {
        const { companyId, branchId } = await createTestCompanyAndBranch(client, 'CustomXml');

        const customAccountingXml = `<CompanyBooks system="AcmeERP">
  <AccountGroups>
    <AcctGroup>
      <Title>Regional Retailers</Title>
      <ParentTitle>Sundry Debtors</ParentTitle>
    </AcctGroup>
  </AccountGroups>
  <Accounts>
    <Account>
      <AccountTitle>Metro Retail Store</AccountTitle>
      <GroupTitle>Regional Retailers</GroupTitle>
      <OpeningAmt>15000.00</OpeningAmt>
      <OpeningSide>DR</OpeningSide>
    </Account>
    <Account>
      <AccountTitle>Service Revenue</AccountTitle>
      <GroupTitle>Sales Accounts</GroupTitle>
      <OpeningAmt>0</OpeningAmt>
      <OpeningSide>CR</OpeningSide>
    </Account>
    <Account>
      <AccountTitle>Warehouse Finished Stock</AccountTitle>
      <GroupTitle>Stock-in-hand</GroupTitle>
      <OpeningAmt>5000.00</OpeningAmt>
      <OpeningSide>DR</OpeningSide>
      <ValuationAmt>8250.00</ValuationAmt>
      <ValuationDate>2025-03-31</ValuationDate>
    </Account>
  </Accounts>
  <Transactions>
    <JournalDoc docNo="ACME-001" docDate="2025-03-10" docType="Sales">
      <Memo>Consultancy and supply</Memo>
      <Posting>
        <AccountRef>Metro Retail Store</AccountRef>
        <DrAmt>2500.00</DrAmt>
        <CrAmt>0</CrAmt>
      </Posting>
      <Posting>
        <AccountRef>Service Revenue</AccountRef>
        <DrAmt>0</DrAmt>
        <CrAmt>2500.00</CrAmt>
      </Posting>
    </JournalDoc>
  </Transactions>
</CompanyBooks>`;

        // 1. Without mapping, detected as UNKNOWN_ACCOUNTING_XML and execution is safely blocked
        const unknownPrev = await previewTallyXmlImport(client, companyId, { xmlContent: customAccountingXml, branchId });
        assert.equal(unknownPrev.source_format, 'UNKNOWN_ACCOUNTING_XML');
        assert.equal(unknownPrev.requires_mapping, true);
        assert.ok(unknownPrev.mapping_candidates.length >= 3);

        await assert.rejects(
            () => executeTallyXmlImport(client, companyId, null, { xmlContent: customAccountingXml, branchId }),
            /field mapping/i
        );

        // 2. Apply configurable mapping & save reusable profile
        const mappingConfig = {
            amount_convention: 'SEPARATE_DR_CR',
            groups: {
                record_tag: 'AcctGroup',
                fields: { group_name: 'Title', parent_name: 'ParentTitle' }
            },
            ledgers: {
                record_tag: 'Account',
                fields: {
                    ledger_name: 'AccountTitle',
                    parent_group_name: 'GroupTitle',
                    opening_balance: 'OpeningAmt',
                    opening_balance_type: 'OpeningSide',
                    closing_valuation: 'ValuationAmt',
                    closing_valuation_date: 'ValuationDate'
                }
            },
            vouchers: {
                record_tag: 'JournalDoc',
                line_record_tag: 'Posting',
                fields: {
                    voucher_number: '@docNo',
                    voucher_date: '@docDate',
                    voucher_type: '@docType',
                    narration: 'Memo'
                },
                line_fields: {
                    ledger_name: 'AccountRef',
                    debit_amount: 'DrAmt',
                    credit_amount: 'CrAmt'
                }
            }
        };

        const execCustom = await executeTallyXmlImport(client, companyId, null, {
            xmlContent: customAccountingXml,
            fileName: 'acme_export.xml',
            branchId,
            customMapping: mappingConfig,
            saveMappingProfileName: 'AcmeERP Standard XML'
        });

        assert.equal(execCustom.source_format, 'CUSTOM_MAPPED');
        assert.equal(execCustom.summary.groups_created, 1);
        assert.equal(execCustom.summary.ledgers_created, 3);
        assert.equal(execCustom.summary.closing_valuations_created, 1);
        assert.equal(execCustom.summary.vouchers_created, 1);

        // 3. Re-upload a second XML with the exact same structure WITHOUT passing customMapping -> auto-matched via root_signature!
        const secondAcmeXml = customAccountingXml.replace('ACME-001', 'ACME-002').replace('2500.00', '3500.00').replace('2500.00', '3500.00');
        const autoMatchedPrev = await previewTallyXmlImport(client, companyId, { xmlContent: secondAcmeXml, branchId });
        assert.equal(autoMatchedPrev.requires_mapping, false);
        assert.equal(autoMatchedPrev.source_format, 'CUSTOM_MAPPED');
        assert.equal(autoMatchedPrev.matched_mapping_profile?.profile_name, 'AcmeERP Standard XML');
        assert.equal(autoMatchedPrev.preview.vouchers.find((v) => v.voucher_number === 'ACME-002')?.action, 'CREATE');

        // 4. Verify P&L and Balance Sheet reconcile for Custom XML (Sales 2500 + Cl Stock 8250 - Op Stock 5000 = 5750 Net Profit)
        const pnl = await callReportCtrl(getProfitAndLoss, companyId, branchId, { from_date: '2024-04-01', to_date: '2025-03-31' });
        assert.equal(Number(pnl.payload.data.trading_account.debit.opening_stock), 5000);
        assert.equal(Number(pnl.payload.data.trading_account.credit.closing_stock.total), 8250);
        assert.equal(Number(pnl.payload.data.profit_and_loss.net_profit), 5750);

        const bs = await callReportCtrl(getBalanceSheet, companyId, branchId, { as_on_date: '2025-03-31' });
        assert.equal(bs.payload.data.summary.is_balanced, true);
        assert.equal(Number(bs.payload.data.assets.current_assets.stock_in_hand.total), 8250);
        assert.equal(Number(bs.payload.data.liabilities.profit_and_loss.total), 5750);
    });
});

test('Universal XML Engine: Generic Stock Valuations (Non-hardcoded name, Multiple Dates, Zero vs Missing), Multi-FY Isolation, Nested Allocations & Round-Trip', async () => {
    await withIsolatedTransaction(async (client) => {
        const { companyId, branchId } = await createTestCompanyAndBranch(client, 'RoundTrip');

        const multiFyXml = `<ENVELOPE>
  <HEADER><TALLYREQUEST>Import Data</TALLYREQUEST></HEADER>
  <BODY>
    <IMPORTDATA>
      <REQUESTDESC>
        <REPORTNAME>All Masters</REPORTNAME>
        <STATICVARIABLES><SVCURRENTCOMPANY>RoundTrip Co</SVCURRENTCOMPANY></STATICVARIABLES>
      </REQUESTDESC>
      <REQUESTDATA>
        <TALLYMESSAGE>
          <GROUP NAME="Factory Stock Valuation Group" ACTION="Create">
            <GUID>rt-grp-stock-01</GUID>
            <NAME>Factory Stock Valuation Group</NAME>
            <PARENT>Stock-in-hand</PARENT>
          </GROUP>
          <LEDGER NAME="Inventory Pool A" ACTION="Create">
            <GUID>rt-led-inv-a</GUID>
            <NAME>Inventory Pool A</NAME>
            <PARENT>Factory Stock Valuation Group</PARENT>
            <STARTINGFROM>20230401</STARTINGFROM>
            <OPENINGBALANCE>-10000.00</OPENINGBALANCE>
            <LEDGERCLOSINGVALUES.LIST>
              <DATE>20240331</DATE>
              <AMOUNT>-14000.00</AMOUNT>
            </LEDGERCLOSINGVALUES.LIST>
            <LEDGERCLOSINGVALUES.LIST>
              <DATE>20250331</DATE>
              <AMOUNT>-18500.00</AMOUNT>
            </LEDGERCLOSINGVALUES.LIST>
          </LEDGER>
          <LEDGER NAME="Zero Valued Scrap Stock" ACTION="Create">
            <GUID>rt-led-inv-zero</GUID>
            <NAME>Zero Valued Scrap Stock</NAME>
            <PARENT>Stock-in-hand</PARENT>
            <OPENINGBALANCE>0</OPENINGBALANCE>
            <LEDGERCLOSINGVALUES.LIST>
              <DATE>20250331</DATE>
              <AMOUNT>0.00</AMOUNT>
            </LEDGERCLOSINGVALUES.LIST>
          </LEDGER>
          <LEDGER NAME="Owner Capital" ACTION="Create">
            <GUID>rt-led-cap</GUID>
            <NAME>Owner Capital</NAME>
            <PARENT>Capital Account</PARENT>
            <OPENINGBALANCE>10000.00</OPENINGBALANCE>
          </LEDGER>
          <LEDGER NAME="Alpha Customer" ACTION="Create">
            <GUID>rt-led-cust</GUID>
            <NAME>Alpha Customer</NAME>
            <PARENT>Sundry Debtors</PARENT>
            <ISBILLWISEON>Yes</ISBILLWISEON>
            <PARTYGSTIN>36AABCU9603R1ZM</PARTYGSTIN>
          </LEDGER>
          <LEDGER NAME="Domestic Sales" ACTION="Create">
            <GUID>rt-led-sales</GUID>
            <NAME>Domestic Sales</NAME>
            <PARENT>Sales Accounts</PARENT>
          </LEDGER>
          <!-- FY 2023-24 Voucher #1 -->
          <VOUCHER VCHTYPE="Sales" ACTION="Create">
            <GUID>rt-vch-fy2324-1</GUID>
            <DATE>20240315</DATE>
            <VOUCHERTYPENAME>Sales</VOUCHERTYPENAME>
            <VOUCHERNUMBER>1</VOUCHERNUMBER>
            <NARRATION>FY 23-24 Invoice #1 (with nested inventory allocations that must NOT double count)</NARRATION>
            <ALLLEDGERENTRIES.LIST>
              <LEDGERNAME>Alpha Customer</LEDGERNAME>
              <ISDEEMEDPOSITIVE>Yes</ISDEEMEDPOSITIVE>
              <AMOUNT>-5000.00</AMOUNT>
              <BILLALLOCATIONS.LIST>
                <NAME>BILL-2324-1</NAME>
                <BILLTYPE>New Ref</BILLTYPE>
                <AMOUNT>-5000.00</AMOUNT>
              </BILLALLOCATIONS.LIST>
            </ALLLEDGERENTRIES.LIST>
            <ALLLEDGERENTRIES.LIST>
              <LEDGERNAME>Domestic Sales</LEDGERNAME>
              <ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE>
              <AMOUNT>5000.00</AMOUNT>
            </ALLLEDGERENTRIES.LIST>
            <ALLINVENTORYENTRIES.LIST>
              <STOCKITEMNAME>Widget X</STOCKITEMNAME>
              <AMOUNT>5000.00</AMOUNT>
              <ACCOUNTINGALLOCATIONS.LIST>
                <LEDGERNAME>Domestic Sales</LEDGERNAME>
                <ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE>
                <AMOUNT>5000.00</AMOUNT>
              </ACCOUNTINGALLOCATIONS.LIST>
            </ALLINVENTORYENTRIES.LIST>
          </VOUCHER>
          <!-- FY 2024-25 Voucher #1 (same voucher number as FY 23-24, distinct FY & GUID!) -->
          <VOUCHER VCHTYPE="Sales" ACTION="Create">
            <GUID>rt-vch-fy2425-1</GUID>
            <DATE>20250315</DATE>
            <VOUCHERTYPENAME>Sales</VOUCHERTYPENAME>
            <VOUCHERNUMBER>1</VOUCHERNUMBER>
            <NARRATION>FY 24-25 Invoice #1</NARRATION>
            <ALLLEDGERENTRIES.LIST>
              <LEDGERNAME>Alpha Customer</LEDGERNAME>
              <ISDEEMEDPOSITIVE>Yes</ISDEEMEDPOSITIVE>
              <AMOUNT>-12000.00</AMOUNT>
            </ALLLEDGERENTRIES.LIST>
            <ALLLEDGERENTRIES.LIST>
              <LEDGERNAME>Domestic Sales</LEDGERNAME>
              <ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE>
              <AMOUNT>12000.00</AMOUNT>
            </ALLLEDGERENTRIES.LIST>
          </VOUCHER>
        </TALLYMESSAGE>
      </REQUESTDATA>
    </IMPORTDATA>
  </BODY>
</ENVELOPE>`;

        const exec1 = await executeTallyXmlImport(client, companyId, null, {
            xmlContent: multiFyXml,
            fileName: 'combined_multi_fy.xml',
            moduleType: 'AUTO_DETECT',
            branchId
        });

        assert.equal(exec1.summary.groups_created, 1);
        assert.equal(exec1.summary.ledgers_created, 5);
        assert.equal(exec1.summary.closing_valuations_created, 3, '2 dated valuations on Inventory Pool A + 1 explicit zero on Zero Valued Scrap Stock');
        assert.equal(exec1.summary.vouchers_created, 2, 'Both FY23-24 #1 and FY24-25 #1 must import without collision');

        // Verify nested allocation did NOT double-count Domestic Sales (must be 5000, not 10000!)
        const pnl2324 = await callReportCtrl(getProfitAndLoss, companyId, branchId, { from_date: '2023-04-01', to_date: '2024-03-31' });
        assert.equal(Number(pnl2324.payload.data.trading_account.credit.sales.total), 5000);
        assert.equal(Number(pnl2324.payload.data.trading_account.debit.opening_stock), 10000);
        assert.equal(Number(pnl2324.payload.data.trading_account.credit.closing_stock.total), 14000);
        assert.equal(Number(pnl2324.payload.data.profit_and_loss.net_profit), 9000);

        // Verify FY 2024-25 P&L does NOT leak FY 2023-24 Sales!
        const pnl2425 = await callReportCtrl(getProfitAndLoss, companyId, branchId, { from_date: '2024-04-01', to_date: '2025-03-31' });
        assert.equal(Number(pnl2425.payload.data.trading_account.credit.sales.total), 12000);
        assert.equal(Number(pnl2425.payload.data.trading_account.credit.closing_stock.total), 18500);
        assert.equal(Boolean(pnl2425.payload.data.trading_account.credit.closing_stock.ledgers.find((l) => l.ledger_name === 'Zero Valued Scrap Stock')?.is_explicit_zero), true);

        // Full Round-Trip Export -> Reimport in Isolated Company 2 -> Compare Financials
        const exportedXml = await exportTallyXml(client, companyId, { moduleType: 'AUTO_DETECT', branchId });
        assert.ok(exportedXml.includes('<LEDGERCLOSINGVALUES.LIST>'));
        assert.ok(exportedXml.includes('rt-led-inv-a'));
        assert.ok(exportedXml.includes('rt-vch-fy2425-1'));

        const { companyId: company2Id, branchId: branch2Id } = await createTestCompanyAndBranch(client, 'ReimportCo');
        const reimportExec = await executeTallyXmlImport(client, company2Id, null, {
            xmlContent: exportedXml,
            fileName: 'roundtrip_export.xml',
            moduleType: 'AUTO_DETECT',
            branchId: branch2Id,
            updateExistingLedgerOpening: true
        });
        assert.equal(reimportExec.summary.vouchers_created, 2);
        assert.equal(reimportExec.summary.closing_valuations_created, 3);

        const tb1 = await callReportCtrl(getTrialBalance, companyId, branchId, { as_on_date: '2025-03-31' });
        const tb2 = await callReportCtrl(getTrialBalance, company2Id, branch2Id, { as_on_date: '2025-03-31' });
        assert.equal(tb1.payload.data.totals.total_debit, tb2.payload.data.totals.total_debit);
        assert.equal(tb1.payload.data.totals.total_credit, tb2.payload.data.totals.total_credit);

        const bs1 = await callReportCtrl(getBalanceSheet, companyId, branchId, { as_on_date: '2025-03-31' });
        const bs2 = await callReportCtrl(getBalanceSheet, company2Id, branch2Id, { as_on_date: '2025-03-31' });
        assert.equal(bs1.payload.data.summary.total_assets, bs2.payload.data.summary.total_assets);
        assert.equal(bs1.payload.data.summary.total_liabilities, bs2.payload.data.summary.total_liabilities);
        assert.equal(bs2.payload.data.summary.is_balanced, true);
    });
});

test('Universal XML Engine: Real Workspace Master.xml + DayBook.xml End-to-End Reconciliation', async () => {
    const masterPath = path.resolve(process.cwd(), '../Master.xml');
    const dayBookPath = path.resolve(process.cwd(), '../DayBook.xml');
    if (!fs.existsSync(masterPath) || !fs.existsSync(dayBookPath)) {
        return; // Skip only if workspace XMLs are absent
    }

    try {
        await withIsolatedTransaction(async (client) => {
            const { companyId, branchId } = await createTestCompanyAndBranch(client, 'RealXmlAudit');

            const mBuf = fs.readFileSync(masterPath);
            const dBuf = fs.readFileSync(dayBookPath);

            const mExec = await executeTallyXmlImport(client, companyId, null, {
                xmlContent: mBuf,
                fileName: 'Master.xml',
                moduleType: 'AUTO_DETECT',
                branchId,
                updateExistingLedgerOpening: true
            });
            assert.equal(mExec.summary.errors.length, 0);
            assert.equal(mExec.summary.groups_created, 58);
            assert.equal(mExec.summary.closing_valuations_created, 1);

            const dExec = await executeTallyXmlImport(client, companyId, null, {
                xmlContent: dBuf,
                fileName: 'DayBook.xml',
                moduleType: 'AUTO_DETECT',
                branchId
            });
            assert.equal(dExec.summary.errors.length, 0);
            assert.equal(dExec.summary.vouchers_created, 810);

            // Idempotency re-import check
            const dDup = await executeTallyXmlImport(client, companyId, null, {
                xmlContent: dBuf,
                fileName: 'DayBook.xml',
                moduleType: 'AUTO_DETECT',
                branchId
            });
            assert.equal(dDup.summary.vouchers_created, 0);
            assert.equal(dDup.summary.vouchers_skipped, 810);

            const tb = await callReportCtrl(getTrialBalance, companyId, branchId, {
                as_on_date: '2025-03-31',
                from_date: '2024-04-01',
                to_date: '2025-03-31'
            });
            assert.equal(tb.payload.data.totals.is_balanced, true);
            assert.equal(tb.payload.data.totals.total_opening_debit, '1721824881.76');
            assert.equal(tb.payload.data.totals.total_opening_credit, '1721824881.76');
            assert.equal(tb.payload.data.totals.total_debit, '3747732850.54');
            assert.equal(tb.payload.data.totals.total_credit, '3747732850.54');

            const pnl = await callReportCtrl(getProfitAndLoss, companyId, branchId, {
                from_date: '2024-04-01',
                to_date: '2025-03-31'
            });
            assert.equal(pnl.payload.data.trading_account.debit.opening_stock, '74558900.00');
            assert.equal(pnl.payload.data.trading_account.credit.closing_stock.total, '85994550.00');
            assert.equal(pnl.payload.data.trading_account.gross_profit, '609484482.31');
            assert.equal(pnl.payload.data.profit_and_loss.net_profit, '27756756.04');

            const bs = await callReportCtrl(getBalanceSheet, companyId, branchId, {
                as_on_date: '2025-03-31'
            });
            assert.equal(bs.payload.data.summary.is_balanced, true);
            assert.equal(bs.payload.data.summary.difference, '0.00');
            assert.equal(Number(bs.payload.data.assets.current_assets.stock_in_hand.total), 85994550);
            assert.equal(Number(bs.payload.data.liabilities.profit_and_loss.total), 27756756.04);

            const dbk = await callReportCtrl(getDayBook, companyId, branchId, {
                from_date: '2025-03-01',
                to_date: '2025-03-31'
            });
            assert.equal(dbk.payload.data.count, 810);
            assert.equal(dbk.payload.data.total_debit, '4224951458.62');
            assert.equal(dbk.payload.data.total_credit, '4224951458.62');
        });
    } finally {
        await pool.end();
    }
});
