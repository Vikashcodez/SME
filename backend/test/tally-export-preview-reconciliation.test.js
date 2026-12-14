import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import pool from '../src/config/database.js';
import { config } from '../src/config/env.js';
import { initAccountingSchema, seedStandardAccountingMasters } from '../src/config/accounting_schema.js';
import app from '../src/app.js';
import {
    parseXmlToTree,
    findNodes,
    getChildText,
    getChildren,
    parseDecimalAmount
} from '../src/services/XmlParserCore.js';
import {
    previewTallyXmlImport,
    executeTallyXmlImport,
    exportTallyXmlWithMeta
} from '../src/services/TallyXmlService.js';
import {
    previewTallyXmlExport
} from '../src/services/TallyExportPreviewService.js';
import {
    getTrialBalance,
    getProfitAndLoss,
    getBalanceSheet,
    getLedgerStatement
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
            if (cmd === 'BEGIN') return origClientQuery(`SAVEPOINT sp_exp_${++savepointIdx}`);
            if (cmd === 'COMMIT') return origClientQuery(`RELEASE SAVEPOINT sp_exp_${savepointIdx--}`);
            if (cmd === 'ROLLBACK') {
                if (savepointIdx > 0) return origClientQuery(`ROLLBACK TO SAVEPOINT sp_exp_${savepointIdx--}`);
                return { rows: [] };
            }
        }
        return origClientQuery(sql, params);
    };

    try {
        return await runFn(client);
    } finally {
        client.query = origClientQuery;
        await origClientQuery('ROLLBACK');
        pool.connect = origConnect;
        pool.query = origQuery;
        client.release();
    }
};

const parseIndependentTallyXml = (xmlStr) => {
    const tree = parseXmlToTree(xmlStr);
    const groupNodes = findNodes(tree, 'GROUP');
    const ledgerNodes = findNodes(tree, 'LEDGER');
    const stockNodes = findNodes(tree, 'STOCKITEM');
    const voucherNodes = findNodes(tree, 'VOUCHER');

    let openingDr = 0;
    let openingCr = 0;
    let closingValuationsCount = 0;
    const ledgers = [];

    for (const ln of ledgerNodes) {
        const name = ln.attrs?.NAME || getChildText(ln, 'NAME');
        const opRaw = getChildText(ln, 'OPENINGBALANCE') || '0';
        const opParsed = parseDecimalAmount(opRaw, null, true);
        if (opParsed.amount > 0) {
            if (opParsed.side === 'DR') openingDr += opParsed.amount;
            else openingCr += opParsed.amount;
        }
        const cvList = getChildren(ln, 'LEDGERCLOSINGVALUES.LIST');
        closingValuationsCount += cvList.length;
        ledgers.push({
            name,
            opening: opParsed.amount,
            openingType: opParsed.side,
            valuationsCount: cvList.length
        });
    }

    let txDebit = 0;
    let txCredit = 0;
    let totalEntries = 0;
    const vouchers = [];
    for (const vn of voucherNodes) {
        const entries = getChildren(vn, 'ALLLEDGERENTRIES.LIST');
        let vDr = 0;
        let vCr = 0;
        for (const en of entries) {
            const isDeemed = String(getChildText(en, 'ISDEEMEDPOSITIVE') || '').toLowerCase() === 'yes';
            const amtRaw = getChildText(en, 'AMOUNT') || '0';
            const parsed = parseDecimalAmount(amtRaw, isDeemed, true);
            if (parsed.side === 'DR') {
                vDr += parsed.amount;
                txDebit += parsed.amount;
            } else {
                vCr += parsed.amount;
                txCredit += parsed.amount;
            }
            totalEntries += 1;
        }
        vouchers.push({
            voucherNumber: getChildText(vn, 'VOUCHERNUMBER'),
            voucherType: getChildText(vn, 'VOUCHERTYPENAME') || vn.attrs?.VCHTYPE,
            vDr: +vDr.toFixed(2),
            vCr: +vCr.toFixed(2),
            entriesCount: entries.length
        });
    }

    return {
        groupsCount: groupNodes.length,
        ledgersCount: ledgerNodes.length,
        stockItemsCount: stockNodes.length,
        closingValuationsCount,
        openingDebit: +openingDr.toFixed(2),
        openingCredit: +openingCr.toFixed(2),
        vouchersCount: voucherNodes.length,
        totalEntries,
        txDebit: +txDebit.toFixed(2),
        txCredit: +txCredit.toFixed(2),
        ledgers,
        vouchers
    };
};

test.before(async () => {
    await initAccountingSchema(pool);
});

test('1. Real DB Company (152) Preview vs Exported XML Exact Parity & Contextual Separation', async () => {
    const compCheck = await pool.query('SELECT company_id FROM companies WHERE company_id = 152 LIMIT 1');
    if (compCheck.rows.length === 0) {
        return; // Skip cleanly if Test Crop (152) is not present in another environment
    }
    const fyRes = await pool.query(
        `SELECT financial_year_id FROM financial_years WHERE company_id = 152 ORDER BY is_current DESC, start_date ASC LIMIT 1`
    );
    const fyId = fyRes.rows[0]?.financial_year_id || null;

    // A. MASTER_DATA Preview & Export Parity
    const masterPrev = await previewTallyXmlExport(pool, 152, {
        moduleType: 'MASTER_DATA',
        financialYearId: fyId
    });
    assert.equal(masterPrev.selection.context_mode, 'MASTER_ONLY');
    assert.equal(masterPrev.validation.can_export, true, 'Company 152 Master export must pass validation');
    assert.equal(masterPrev.reports.trial_balance.totals.total_period_debit, '0.00', 'Master-only context excludes voucher movements');

    const masterXmlRes = await exportTallyXmlWithMeta(pool, 152, {
        moduleType: 'MASTER_DATA',
        financialYearId: fyId,
        expectedSnapshotHash: masterPrev.snapshot_hash
    });
    const parsedMaster = parseIndependentTallyXml(masterXmlRes.xml);

    assert.equal(parsedMaster.groupsCount, masterPrev.master_preview.total_groups, 'Group count mismatch between Preview and Master XML');
    assert.equal(parsedMaster.ledgersCount, masterPrev.master_preview.total_ledgers, 'Ledger count mismatch between Preview and Master XML');
    assert.ok(Math.abs(parsedMaster.openingDebit - parseFloat(masterPrev.master_preview.total_opening_debit)) <= 0.05, 'Opening Debit mismatch');
    assert.ok(Math.abs(parsedMaster.openingCredit - parseFloat(masterPrev.master_preview.total_opening_credit)) <= 0.05, 'Opening Credit mismatch');
    assert.equal(parsedMaster.vouchersCount, 0, 'Master XML must not include vouchers');

    // B. DAY_BOOK Preview & Export Parity
    const txPrev = await previewTallyXmlExport(pool, 152, {
        moduleType: 'DAY_BOOK',
        financialYearId: fyId
    });
    assert.equal(txPrev.selection.context_mode, 'TRANSACTION_ONLY');
    assert.equal(txPrev.validation.can_export, true);
    assert.equal(txPrev.reports.reconciliation.dependencies.requires_existing_masters, true);
    assert.equal(txPrev.reports.trial_balance.totals.opening_balances_excluded, true);

    const txXmlRes = await exportTallyXmlWithMeta(pool, 152, {
        moduleType: 'DAY_BOOK',
        financialYearId: fyId,
        expectedSnapshotHash: txPrev.snapshot_hash
    });
    const parsedTx = parseIndependentTallyXml(txXmlRes.xml);

    assert.equal(parsedTx.vouchersCount, txPrev.transaction_preview.total_vouchers, 'Voucher count mismatch');
    assert.equal(parsedTx.totalEntries, txPrev.transaction_preview.total_entries, 'Voucher entries mismatch');
    assert.ok(Math.abs(parsedTx.txDebit - parseFloat(txPrev.transaction_preview.total_debit)) <= 0.05, 'Transaction Debit mismatch');
    assert.ok(Math.abs(parsedTx.txCredit - parseFloat(txPrev.transaction_preview.total_credit)) <= 0.05, 'Transaction Credit mismatch');

    // C. COMBINED Preview & Export Parity
    const combPrev = await previewTallyXmlExport(pool, 152, {
        moduleType: 'COMBINED',
        financialYearId: fyId
    });
    assert.equal(combPrev.selection.context_mode, 'COMBINED');
    assert.equal(combPrev.validation.can_export, true, 'Combined preview on Company 152 must pass reconciliation');
    assert.equal(combPrev.reports.trial_balance.totals.is_balanced, true, 'Combined Trial Balance must balance');
    assert.equal(combPrev.reports.balance_sheet.is_balanced, true, 'Combined Balance Sheet must balance');

    const combXmlRes = await exportTallyXmlWithMeta(pool, 152, {
        moduleType: 'COMBINED',
        financialYearId: fyId,
        expectedSnapshotHash: combPrev.snapshot_hash
    });
    const parsedComb = parseIndependentTallyXml(combXmlRes.xml);
    assert.equal(parsedComb.groupsCount, combPrev.master_preview.total_groups);
    assert.equal(parsedComb.ledgersCount, combPrev.master_preview.total_ledgers);
    assert.equal(parsedComb.vouchersCount, combPrev.transaction_preview.total_vouchers);
});

test('2. Toggle Openings / Valuations, Dated Closing Stock in P&L/BS & Full Isolated Reimport Round-Trip', async () => {
    await withIsolatedTransaction(async (client) => {
        const compRes = await client.query(
            `INSERT INTO companies (company_name, company_code, phone_number, email_id, is_active)
             VALUES ('Export RoundTrip Co', 'ERC-01', '9000000001', 'erc@tectum.local', TRUE) RETURNING company_id`
        );
        const companyId = compRes.rows[0].company_id;
        const brRes = await client.query(
            `INSERT INTO branches (company_id, branch_name, branch_code, phone_number, email_id, is_active)
             VALUES ($1, 'Main Export Branch', 'EXP-MAIN', '9000000002', 'exp@tectum.local', TRUE) RETURNING branch_id`,
            [companyId]
        );
        const branchId = brRes.rows[0].branch_id;
        await seedStandardAccountingMasters(client, companyId);

        const fyRes = await client.query(
            `INSERT INTO financial_years (company_id, year_label, start_date, end_date, is_current)
             VALUES ($1, 'FY 2025-2026', '2025-04-01', '2026-03-31', TRUE) RETURNING financial_year_id`,
            [companyId]
        );
        const fyId = fyRes.rows[0].financial_year_id;

        const grpRes = await client.query(
            `SELECT group_id, group_code FROM account_groups WHERE company_id = $1`,
            [companyId]
        );
        const gByCode = new Map(grpRes.rows.map((r) => [r.group_code, r.group_id]));

        // Balanced openings: Cash 100,000 Dr + Stock 40,000 Dr = Capital 140,000 Cr
        const insertLedger = async (name, code, gCode, op, opType) => {
            const r = await client.query(`
                INSERT INTO ledgers (company_id, branch_id, group_id, ledger_name, ledger_code, opening_balance, opening_balance_type, current_balance, current_balance_type, is_active)
                VALUES ($1,$2,$3,$4,$5,$6,$7,$6,$7,TRUE) RETURNING ledger_id
            `, [companyId, branchId, gByCode.get(gCode), name, code, op, opType]);
            return r.rows[0].ledger_id;
        };

        const cashId = await insertLedger('Cash Vault', 'CASH-01', 'CASH_IN_HAND', 100000, 'DR');
        const stockId = await insertLedger('Merchandise Stock', 'STK-01', 'STOCK_IN_HAND', 40000, 'DR');
        const capId = await insertLedger('Owner Capital', 'CAP-01', 'CAPITAL_ACCOUNT', 140000, 'CR');
        const purchId = await insertLedger('Trade Purchases', 'PUR-01', 'PURCHASE_ACCOUNTS', 0, 'DR');
        const salesId = await insertLedger('Trade Sales', 'SAL-01', 'SALES_ACCOUNTS', 0, 'CR');
        const rentId = await insertLedger('Shop Rent Exp', 'EXP-01', 'INDIRECT_EXPENSES', 0, 'DR');

        // Dated Closing Stock Valuation: 65,000 on 2026-03-31
        await client.query(`
            INSERT INTO ledger_closing_valuations (company_id, branch_id, financial_year_id, ledger_id, valuation_type, valuation_date, amount, balance_type)
            VALUES ($1, $2, $3, $4, 'CLOSING_STOCK', '2026-03-31', 65000.00, 'DR')
        `, [companyId, branchId, fyId, stockId]);

        const vtRes = await client.query(`SELECT voucher_type_id, voucher_type_code FROM voucher_types`);
        const vtMap = new Map(vtRes.rows.map((r) => [r.voucher_type_code, r.voucher_type_id]));

        const postV = async (vNo, vDate, vTypeCode, drId, crId, amt, narr) => {
            const vr = await client.query(`
                INSERT INTO vouchers (company_id, branch_id, financial_year_id, voucher_type_id, voucher_number, voucher_date, narration, is_posted)
                VALUES ($1,$2,$3,$4,$5,$6,$7,TRUE) RETURNING voucher_id
            `, [companyId, branchId, fyId, vtMap.get(vTypeCode), vNo, vDate, narr]);
            await client.query(`
                INSERT INTO voucher_lines (voucher_id, line_number, ledger_id, debit_amount, credit_amount)
                VALUES ($1, 1, $2, $3, 0), ($1, 2, $4, 0, $3)
            `, [vr.rows[0].voucher_id, drId, amt, crId]);
        };

        // Purchase 50,000 (cash), Sales 85,000 (cash), Rent 10,000 (cash)
        await postV('PUR-1001', '2025-07-15', 'VCH-PURCHASE', purchId, cashId, 50000, 'Stock replenishment');
        await postV('SAL-2001', '2025-11-20', 'VCH-SALES', cashId, salesId, 85000, 'Retail invoice');
        await postV('PAY-3001', '2026-02-10', 'VCH-PAYMENT', rentId, cashId, 10000, 'Annual shop rent');

        // Verify Combined Export Preview
        const prev = await previewTallyXmlExport(client, companyId, {
            moduleType: 'COMBINED',
            branchId,
            financialYearId: fyId
        });

        assert.equal(prev.validation.can_export, true);
        assert.equal(prev.summary.opening_stock_value, '40000.00');
        assert.equal(prev.summary.closing_stock_value, '65000.00');
        // COGS = 40,000 + 50,000 - 65,000 = 25,000; Gross Profit = 85,000 - 25,000 = 60,000; Net Profit = 60,000 - 10,000 = 50,000
        assert.equal(prev.reports.profit_and_loss.cost_of_goods_sold, '25000.00');
        assert.equal(prev.reports.profit_and_loss.gross_profit, '60000.00');
        assert.equal(prev.reports.profit_and_loss.net_profit, '50000.00');
        // Cash = 100,000 - 50,000 + 85,000 - 10,000 = 125,000; Inventory = 65,000 -> Total Assets = 190,000; Capital (140,000) + Net Profit (50,000) = 190,000
        assert.equal(prev.reports.balance_sheet.total_assets, '190000.00');
        assert.equal(prev.reports.balance_sheet.total_equity_and_liabilities, '190000.00');
        assert.equal(prev.reports.balance_sheet.is_balanced, true);

        // Verify includeOpeningBalances = false & includeClosingValuations = false affect BOTH preview & XML identically
        const noObPrev = await previewTallyXmlExport(client, companyId, {
            moduleType: 'MASTER_DATA',
            branchId,
            financialYearId: fyId,
            includeOpeningBalances: false,
            includeClosingValuations: false
        });
        assert.equal(noObPrev.master_preview.total_opening_debit, '0.00');
        assert.equal(noObPrev.master_preview.closing_valuations_count, 0);
        const noObXml = await exportTallyXmlWithMeta(client, companyId, {
            moduleType: 'MASTER_DATA',
            branchId,
            financialYearId: fyId,
            includeOpeningBalances: false,
            includeClosingValuations: false,
            expectedSnapshotHash: noObPrev.snapshot_hash
        });
        const parsedNoOb = parseIndependentTallyXml(noObXml.xml);
        assert.equal(parsedNoOb.openingDebit, 0);
        assert.equal(parsedNoOb.openingCredit, 0);
        assert.equal(parsedNoOb.closingValuationsCount, 0);

        // Export Combined XML and Reimport into Clean Target Company!
        const fullXmlRes = await exportTallyXmlWithMeta(client, companyId, {
            moduleType: 'COMBINED',
            branchId,
            financialYearId: fyId,
            expectedSnapshotHash: prev.snapshot_hash
        });

        const targetCompRes = await client.query(
            `INSERT INTO companies (company_name, company_code, phone_number, email_id, is_active)
             VALUES ('Export RoundTrip Target', 'ERT-02', '9000000003', 'ert@tectum.local', TRUE) RETURNING company_id`
        );
        const targetCompId = targetCompRes.rows[0].company_id;
        const targetBrRes = await client.query(
            `INSERT INTO branches (company_id, branch_name, branch_code, phone_number, email_id, is_active)
             VALUES ($1, 'Target Branch', 'TGT-01', '9000000004', 'tgt@tectum.local', TRUE) RETURNING branch_id`,
            [targetCompId]
        );
        const targetBrId = targetBrRes.rows[0].branch_id;
        await seedStandardAccountingMasters(client, targetCompId);
        await client.query(`
            INSERT INTO financial_years (company_id, year_label, start_date, end_date, is_current)
            VALUES ($1, 'FY 2025-2026', '2025-04-01', '2026-03-31', TRUE)
        `, [targetCompId]);

        const reimpExec = await executeTallyXmlImport(client, targetCompId, null, {
            moduleType: 'AUTO_DETECT',
            xmlContent: Buffer.from(fullXmlRes.xml, 'utf8'),
            branchId: targetBrId,
            importGroups: true,
            importLedgers: true,
            importClosingValuations: true,
            importVouchers: true
        });
        const targetFyRes = await client.query(
            `SELECT financial_year_id FROM financial_years WHERE company_id = $1 AND year_label = 'FY 2025-2026' LIMIT 1`,
            [targetCompId]
        );
        const targetFyId = targetFyRes.rows[0].financial_year_id;

        const reimportPrev = await previewTallyXmlExport(client, targetCompId, {
            moduleType: 'COMBINED',
            branchId: targetBrId,
            financialYearId: targetFyId
        });
        assert.equal(reimportPrev.transaction_preview.total_vouchers, 3);
        assert.equal(reimportPrev.summary.closing_stock_value, '65000.00');
        assert.equal(reimportPrev.reports.profit_and_loss.net_profit, '50000.00');
        assert.equal(reimportPrev.reports.balance_sheet.total_assets, '190000.00');
        assert.equal(reimportPrev.reports.balance_sheet.total_equity_and_liabilities, '190000.00');
    });
});

test('3. HTTP Export Workflow: Snapshot Invalidation (409), Validation Block (422), Bundle Export & History Logging', async () => {
    await withIsolatedTransaction(async (client) => {
        const compRes = await client.query(`INSERT INTO companies (company_name, company_code, phone_number, email_id, is_active) VALUES ('HTTP Export Guard Co', 'HEG-01', '9000000005', 'heg@tectum.local', TRUE) RETURNING company_id`);
        const companyId = compRes.rows[0].company_id;
        const compOtherRes = await client.query(`INSERT INTO companies (company_name, company_code, phone_number, email_id, is_active) VALUES ('Other Guard Co', 'OGC-02', '9000000006', 'ogc@tectum.local', TRUE) RETURNING company_id`);
        const otherCompanyId = compOtherRes.rows[0].company_id;

        const brRes = await client.query(`INSERT INTO branches (company_id, branch_name, branch_code, phone_number, email_id, is_active) VALUES ($1, 'Guard Branch', 'GRD-1', '9000000007', 'grd@tectum.local', TRUE) RETURNING branch_id`, [companyId]);
        const branchId = brRes.rows[0].branch_id;
        await seedStandardAccountingMasters(client, companyId);

        const pwdHash = await bcrypt.hash('TestPass#123', 10);
        const empRes = await client.query(`
            INSERT INTO employees (company_id, branch_id, first_name, employee_code, phone_number, email, password, role, is_baranch_admin, is_active)
            VALUES ($1, $2, 'Export', 'EMP-EXP-1', '9000000008', 'export.guard@tectum.local', $3, 'manager', TRUE, TRUE)
            RETURNING employee_id, email
        `, [companyId, branchId, pwdHash]);
        const empId = empRes.rows[0].employee_id;

        const sessId = `sess_${crypto.randomUUID()}`;
        await client.query(`
            INSERT INTO user_sessions (session_id, user_type, employee_id, email, canonical_role, company_id, branch_id, expires_at)
            VALUES ($1, 'EMPLOYEE', $2, $3, 'BRANCH_ADMIN', $4, $5, NOW() + INTERVAL '2 hours')
        `, [sessId, empId, empRes.rows[0].email, companyId, branchId]);

        const token = jwt.sign({
            user_id: empId,
            employee_id: empId,
            email: empRes.rows[0].email,
            role: 'manager',
            canonical_role: 'BRANCH_ADMIN',
            is_baranch_admin: true,
            company_id: companyId,
            branch_id: branchId,
            session_id: sessId,
            token_version: 1
        }, config.jwt.secret, { expiresIn: '1h' });

        // Seed 1 balanced transaction + FY
        const fyRes = await client.query(`
            INSERT INTO financial_years (company_id, year_label, start_date, end_date, is_current)
            VALUES ($1, 'FY 2025-2026', '2025-04-01', '2026-03-31', TRUE) RETURNING financial_year_id
        `, [companyId]);
        const fyId = fyRes.rows[0].financial_year_id;

        const grpRes = await client.query(
            `SELECT group_id, group_code FROM account_groups WHERE company_id = $1`,
            [companyId]
        );
        const gByCode = new Map(grpRes.rows.map((r) => [r.group_code, r.group_id]));
        const cashLedRes = await client.query(`
            INSERT INTO ledgers (company_id, branch_id, group_id, ledger_name, ledger_code, opening_balance, opening_balance_type, current_balance, current_balance_type, is_active)
            VALUES ($1, $2, $3, 'Guard Branch Cash', 'GRD-CASH', 0, 'DR', 0, 'DR', TRUE) RETURNING ledger_id
        `, [companyId, branchId, gByCode.get('CASH_IN_HAND')]);
        const salesLedRes = await client.query(`
            INSERT INTO ledgers (company_id, branch_id, group_id, ledger_name, ledger_code, opening_balance, opening_balance_type, current_balance, current_balance_type, is_active)
            VALUES ($1, $2, $3, 'Guard Branch Sales', 'GRD-SALES', 0, 'CR', 0, 'CR', TRUE) RETURNING ledger_id
        `, [companyId, branchId, gByCode.get('SALES_ACCOUNTS')]);
        const lMap = new Map([
            ['LED-CASH-MAIN', cashLedRes.rows[0].ledger_id],
            ['LED-SALES-GEN', salesLedRes.rows[0].ledger_id]
        ]);
        const vtRes = await client.query(`SELECT voucher_type_id FROM voucher_types WHERE voucher_type_code = 'VCH-SALES' LIMIT 1`);

        const vr = await client.query(`
            INSERT INTO vouchers (company_id, branch_id, financial_year_id, voucher_type_id, voucher_number, voucher_date, narration, is_posted)
            VALUES ($1, $2, $3, $4, 'GRD-SAL-1', '2025-08-01', 'Guard test sale', TRUE) RETURNING voucher_id
        `, [companyId, branchId, fyId, vtRes.rows[0].voucher_type_id]);
        await client.query(`
            INSERT INTO voucher_lines (voucher_id, line_number, ledger_id, debit_amount, credit_amount)
            VALUES ($1, 1, $2, 2500.00, 0), ($1, 2, $3, 0, 2500.00)
        `, [vr.rows[0].voucher_id, lMap.get('LED-CASH-MAIN'), lMap.get('LED-SALES-GEN')]);

        const server = http.createServer(app);
        await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
        const { port } = server.address();
        const apiReq = async (reqPath, { method = 'GET', body = null } = {}) => {
            const res = await fetch(`http://127.0.0.1:${port}${reqPath}`, {
                method,
                headers: {
                    Authorization: `Bearer ${token}`,
                    ...(body ? { 'Content-Type': 'application/json' } : {})
                },
                body: body ? JSON.stringify(body) : undefined
            });
            const text = await res.text();
            let json = null;
            try { json = JSON.parse(text); } catch { /* xml */ }
            return { status: res.status, json, text };
        };

        try {
            // 1. Preview Export
            const prevRes = await apiReq('/api/accounting/tally-imports/export-preview', {
                method: 'POST',
                body: { company_id: companyId, branch_id: branchId, module_type: 'COMBINED', financial_year_id: fyId }
            });
            assert.equal(prevRes.status, 200);
            const snapHash = prevRes.json.data.snapshot_hash;
            assert.ok(snapHash);
            assert.equal(prevRes.json.data.validation.can_export, true);

            // 2. Atomic Download Both Bundle + History Check
            const bundleRes = await apiReq('/api/accounting/tally-imports/export-bundle', {
                method: 'POST',
                body: {
                    company_id: companyId,
                    branch_id: branchId,
                    module_type: 'COMBINED',
                    financial_year_id: fyId,
                    expected_snapshot_hash: snapHash
                }
            });
            assert.equal(bundleRes.status, 200);
            const pM = parseIndependentTallyXml(bundleRes.json.data.master_xml);
            const pT = parseIndependentTallyXml(bundleRes.json.data.transaction_xml);
            assert.equal(pM.ledgersCount, prevRes.json.data.master_preview.total_ledgers);
            assert.equal(pT.vouchersCount, 1);

            const histRes = await apiReq(`/api/accounting/tally-imports/export-history?company_id=${companyId}`);
            assert.equal(histRes.status, 200);
            assert.equal(histRes.json.data.length, 1);
            assert.equal(histRes.json.data[0].download_target, 'BOTH_BUNDLE');

            // 3. Cross-company tampering attempt returns 403
            const crossRes = await apiReq(`/api/accounting/tally-imports/export-preview`, {
                method: 'POST',
                body: { company_id: otherCompanyId, module_type: 'COMBINED' }
            });
            assert.equal(crossRes.status, 403);

            // 4. Mutate accounting data -> stale snapshot_hash MUST fail 409 Conflict!
            await client.query(`UPDATE ledgers SET opening_balance = 500 WHERE ledger_id = $1`, [lMap.get('LED-CASH-MAIN')]);
            const staleRes = await apiReq(
                `/api/accounting/tally-imports/export?module_type=COMBINED&financial_year_id=${fyId}&expected_snapshot_hash=${snapHash}`
            );
            assert.equal(staleRes.status, 409, 'Mutated ledger after preview must invalidate export snapshot with 409');

            // 5. Inject unbalanced voucher -> validation MUST fail & HTTP export MUST block with 422!
            const badVr = await client.query(`
                INSERT INTO vouchers (company_id, branch_id, financial_year_id, voucher_type_id, voucher_number, voucher_date, narration, is_posted)
                VALUES ($1, $2, $3, $4, 'GRD-BAD-1', '2025-08-05', 'Broken entry', TRUE) RETURNING voucher_id
            `, [companyId, branchId, fyId, vtRes.rows[0].voucher_type_id]);
            await client.query(`
                INSERT INTO voucher_lines (voucher_id, line_number, ledger_id, debit_amount, credit_amount)
                VALUES ($1, 1, $2, 999.00, 0), ($1, 2, $3, 0, 500.00)
            `, [badVr.rows[0].voucher_id, lMap.get('LED-CASH-MAIN'), lMap.get('LED-SALES-GEN')]);

            const badPrev = await apiReq('/api/accounting/tally-imports/export-preview', {
                method: 'POST',
                body: { company_id: companyId, branch_id: branchId, module_type: 'COMBINED', financial_year_id: fyId }
            });
            assert.equal(badPrev.status, 200);
            assert.equal(badPrev.json.data.validation.can_export, false);
            assert.ok(badPrev.json.data.validation.errors.some((e) => e.code === 'UNBALANCED_VOUCHERS'));

            const blockedDownload = await apiReq(
                `/api/accounting/tally-imports/export?module_type=COMBINED&financial_year_id=${fyId}`
            );
            assert.equal(blockedDownload.status, 422, 'Unbalanced voucher must block XML download with 422');
        } finally {
            server.closeAllConnections?.();
            server.close();
        }
    });
});

test('4. Import Preview Financial Forecast: Present + XML Added = Projected TB, P&L & Balance Sheet Match Actual Post-Import State', async () => {
    await withIsolatedTransaction(async (client) => {
        const compRes = await client.query(
            `INSERT INTO companies (company_name, company_code, phone_number, email_id, is_active)
             VALUES ('Import Impact Co', 'IMP-04', '9000000010', 'imp04@tectum.local', TRUE) RETURNING company_id`
        );
        const companyId = compRes.rows[0].company_id;
        const brRes = await client.query(
            `INSERT INTO branches (company_id, branch_name, branch_code, phone_number, email_id, is_active)
             VALUES ($1, 'Impact Branch', 'IMP-BR', '9000000011', 'impbr@tectum.local', TRUE) RETURNING branch_id`,
            [companyId]
        );
        const branchId = brRes.rows[0].branch_id;
        await seedStandardAccountingMasters(client, companyId);

        const fyRes = await client.query(`
            INSERT INTO financial_years (company_id, year_label, start_date, end_date, is_current)
            VALUES ($1, 'FY 2025-2026', '2025-04-01', '2026-03-31', TRUE) RETURNING financial_year_id
        `, [companyId]);
        const fyId = fyRes.rows[0].financial_year_id;

        const grpRes = await client.query(`SELECT group_id, group_code FROM account_groups WHERE company_id = $1`, [companyId]);
        const gByCode = new Map(grpRes.rows.map((r) => [r.group_code, r.group_id]));

        // Present baseline: Cash 100,000 DR, Owner Capital 100,000 CR, plus 1 existing Sale 20,000 CR
        const insLed = async (name, code, gCode, op, opType) => {
            const r = await client.query(`
                INSERT INTO ledgers (company_id, branch_id, group_id, ledger_name, ledger_code, opening_balance, opening_balance_type, current_balance, current_balance_type, is_active)
                VALUES ($1,$2,$3,$4,$5,$6,$7,$6,$7,TRUE) RETURNING ledger_id
            `, [companyId, branchId, gByCode.get(gCode), name, code, op, opType]);
            return r.rows[0].ledger_id;
        };
        const cashId = await insLed('Cash Vault', 'IMP-CASH', 'CASH_IN_HAND', 100000, 'DR');
        await insLed('Owner Capital', 'IMP-CAP', 'CAPITAL_ACCOUNT', 100000, 'CR');
        const salesId = await insLed('Baseline Sales', 'IMP-SAL', 'SALES_ACCOUNTS', 0, 'CR');
        const vtRes = await client.query(`SELECT voucher_type_id, voucher_type_code FROM voucher_types`);
        const vtMap = new Map(vtRes.rows.map((r) => [r.voucher_type_code, r.voucher_type_id]));

        const baseVr = await client.query(`
            INSERT INTO vouchers (company_id, branch_id, financial_year_id, voucher_type_id, voucher_number, voucher_date, narration, is_posted)
            VALUES ($1, $2, $3, $4, 'BASE-SAL-1', '2025-05-10', 'Existing baseline sale', TRUE) RETURNING voucher_id
        `, [companyId, branchId, fyId, vtMap.get('VCH-SALES')]);
        await client.query(`
            INSERT INTO voucher_lines (voucher_id, line_number, ledger_id, debit_amount, credit_amount)
            VALUES ($1, 1, $2, 20000.00, 0), ($1, 2, $3, 0, 20000.00)
        `, [baseVr.rows[0].voucher_id, cashId, salesId]);

        const xmlPayload = `<ENVELOPE>
  <HEADER><TALLYREQUEST>Import Data</TALLYREQUEST></HEADER>
  <BODY>
    <IMPORTDATA>
      <REQUESTDESC><REPORTNAME>All Masters and Vouchers</REPORTNAME></REQUESTDESC>
      <REQUESTDATA>
        <TALLYMESSAGE>
          <GROUP NAME="Hardware Inventory" ACTION="Create">
            <GUID>imp-grp-hw-1</GUID>
            <NAME>Hardware Inventory</NAME>
            <PARENT>Stock-in-Hand</PARENT>
          </GROUP>
        </TALLYMESSAGE>
        <TALLYMESSAGE>
          <LEDGER NAME="Hardware Stock" ACTION="Create">
            <GUID>imp-led-stk-1</GUID>
            <NAME>Hardware Stock</NAME>
            <PARENT>Hardware Inventory</PARENT>
            <OPENINGBALANCE>-15000.00</OPENINGBALANCE>
            <LEDGERCLOSINGVALUES.LIST>
              <DATE>20260331</DATE>
              <AMOUNT>-25000.00</AMOUNT>
            </LEDGERCLOSINGVALUES.LIST>
          </LEDGER>
        </TALLYMESSAGE>
        <TALLYMESSAGE>
          <LEDGER NAME="Partner Capital" ACTION="Create">
            <GUID>imp-led-cap-2</GUID>
            <NAME>Partner Capital</NAME>
            <PARENT>Capital Account</PARENT>
            <OPENINGBALANCE>15000.00</OPENINGBALANCE>
          </LEDGER>
        </TALLYMESSAGE>
        <TALLYMESSAGE>
          <LEDGER NAME="Wholesale Purchases" ACTION="Create">
            <GUID>imp-led-pur-1</GUID>
            <NAME>Wholesale Purchases</NAME>
            <PARENT>Purchase Accounts</PARENT>
            <OPENINGBALANCE>0.00</OPENINGBALANCE>
          </LEDGER>
        </TALLYMESSAGE>
        <TALLYMESSAGE>
          <LEDGER NAME="Inbound Freight" ACTION="Create">
            <GUID>imp-led-frt-1</GUID>
            <NAME>Inbound Freight</NAME>
            <PARENT>Direct Expenses</PARENT>
            <OPENINGBALANCE>0.00</OPENINGBALANCE>
          </LEDGER>
        </TALLYMESSAGE>
        <TALLYMESSAGE>
          <VOUCHER VCHTYPE="Purchase" ACTION="Create">
            <GUID>imp-vch-pur-1</GUID>
            <DATE>20250815</DATE>
            <VOUCHERTYPENAME>Purchase</VOUCHERTYPENAME>
            <VOUCHERNUMBER>IMP-PUR-01</VOUCHERNUMBER>
            <ALLLEDGERENTRIES.LIST><LEDGERNAME>Wholesale Purchases</LEDGERNAME><ISDEEMEDPOSITIVE>Yes</ISDEEMEDPOSITIVE><AMOUNT>-30000.00</AMOUNT></ALLLEDGERENTRIES.LIST>
            <ALLLEDGERENTRIES.LIST><LEDGERNAME>Cash Vault</LEDGERNAME><ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE><AMOUNT>30000.00</AMOUNT></ALLLEDGERENTRIES.LIST>
          </VOUCHER>
        </TALLYMESSAGE>
        <TALLYMESSAGE>
          <VOUCHER VCHTYPE="Payment" ACTION="Create">
            <GUID>imp-vch-pay-1</GUID>
            <DATE>20250901</DATE>
            <VOUCHERTYPENAME>Payment</VOUCHERTYPENAME>
            <VOUCHERNUMBER>IMP-PAY-01</VOUCHERNUMBER>
            <ALLLEDGERENTRIES.LIST><LEDGERNAME>Inbound Freight</LEDGERNAME><ISDEEMEDPOSITIVE>Yes</ISDEEMEDPOSITIVE><AMOUNT>-5000.00</AMOUNT></ALLLEDGERENTRIES.LIST>
            <ALLLEDGERENTRIES.LIST><LEDGERNAME>Cash Vault</LEDGERNAME><ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE><AMOUNT>5000.00</AMOUNT></ALLLEDGERENTRIES.LIST>
          </VOUCHER>
        </TALLYMESSAGE>
        <TALLYMESSAGE>
          <VOUCHER VCHTYPE="Sales" ACTION="Create">
            <GUID>imp-vch-sal-1</GUID>
            <DATE>20251110</DATE>
            <VOUCHERTYPENAME>Sales</VOUCHERTYPENAME>
            <VOUCHERNUMBER>IMP-SAL-01</VOUCHERNUMBER>
            <ALLLEDGERENTRIES.LIST><LEDGERNAME>Cash Vault</LEDGERNAME><ISDEEMEDPOSITIVE>Yes</ISDEEMEDPOSITIVE><AMOUNT>-55000.00</AMOUNT></ALLLEDGERENTRIES.LIST>
            <ALLLEDGERENTRIES.LIST><LEDGERNAME>Baseline Sales</LEDGERNAME><ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE><AMOUNT>55000.00</AMOUNT></ALLLEDGERENTRIES.LIST>
          </VOUCHER>
        </TALLYMESSAGE>
      </REQUESTDATA>
    </IMPORTDATA>
  </BODY>
</ENVELOPE>`;

        // 1. Preview Import Impact BEFORE any commit
        const impPrev = await previewTallyXmlImport(client, companyId, {
            xmlContent: xmlPayload,
            moduleType: 'AUTO_DETECT',
            branchId
        });

        assert.ok(impPrev.financial_impact, 'financial_impact must be computed in previewTallyXmlImport');
        const fi = impPrev.financial_impact;

        // Present Baseline
        assert.equal(fi.overview.sales.present, '20000.00');
        assert.equal(fi.overview.purchases.present, '0.00');
        assert.equal(fi.overview.closing_stock.present, '0.00');
        assert.equal(fi.overview.net_profit.present, '20000.00');
        assert.equal(fi.overview.total_assets.present, '120000.00');

        // Added by XML
        assert.equal(fi.counts_delta.groups_added, 1);
        assert.equal(fi.counts_delta.ledgers_created, 4);
        assert.equal(fi.counts_delta.vouchers_applied, 3);
        assert.equal(fi.overview.sales.added, '55000.00');
        assert.equal(fi.overview.purchases.added, '30000.00');
        assert.equal(fi.profit_and_loss.direct_expenses.added, '5000.00');
        assert.equal(fi.overview.closing_stock.added, '25000.00');
        assert.equal(fi.overview.net_profit.added, '30000.00');
        assert.equal(fi.overview.total_assets.added, '45000.00');

        // Projected After Import
        assert.equal(fi.overview.sales.projected, '75000.00');
        assert.equal(fi.profit_and_loss.opening_stock.projected, '15000.00');
        assert.equal(fi.profit_and_loss.cost_of_goods_sold.projected, '25000.00');
        assert.equal(fi.overview.gross_profit.projected, '50000.00');
        assert.equal(fi.overview.net_profit.projected, '50000.00');
        assert.equal(fi.overview.total_assets.projected, '165000.00');
        assert.equal(fi.overview.total_equity_and_liabilities.projected, '165000.00');
        assert.equal(fi.balance_sheet.difference.projected, '0.00');

        // 2. Execute Actual Import and confirm Real Post-Import Financials MATCH Forecast 100%!
        await executeTallyXmlImport(client, companyId, null, {
            xmlContent: xmlPayload,
            moduleType: 'AUTO_DETECT',
            branchId
        });

        const postActual = await previewTallyXmlExport(client, companyId, {
            moduleType: 'COMBINED',
            branchId,
            financialYearId: fyId
        });
        assert.equal(postActual.reports.profit_and_loss.sales_accounts.total, fi.overview.sales.projected);
        assert.equal(postActual.reports.profit_and_loss.cost_of_goods_sold, fi.profit_and_loss.cost_of_goods_sold.projected);
        assert.equal(postActual.reports.profit_and_loss.net_profit, fi.overview.net_profit.projected);
        assert.equal(postActual.reports.balance_sheet.total_assets, fi.overview.total_assets.projected);
        assert.equal(postActual.reports.balance_sheet.total_equity_and_liabilities, fi.overview.total_equity_and_liabilities.projected);
        assert.equal(postActual.reports.trial_balance.totals.total_debit, fi.trial_balance.totals.closing_debit.projected);
        assert.equal(postActual.reports.trial_balance.totals.total_credit, fi.trial_balance.totals.closing_credit.projected);

        // 3. Re-uploading the SAME XML shows ZERO added (duplicate skip protection!)
        const dupPrev = await previewTallyXmlImport(client, companyId, {
            xmlContent: xmlPayload,
            moduleType: 'AUTO_DETECT',
            branchId
        });
        assert.equal(dupPrev.financial_impact.overview.sales.added, '0.00');
        assert.equal(dupPrev.financial_impact.overview.net_profit.added, '0.00');
        assert.equal(dupPrev.financial_impact.overview.total_assets.added, '0.00');
        assert.equal(dupPrev.financial_impact.overview.total_assets.projected, '165000.00');
    });
});

test('5. HTTP Multi-Branch Isolation on Import Financial Forecast, Export Preview, and Export History', async () => {
    await withIsolatedTransaction(async (client) => {
        const compRes = await client.query(
            `INSERT INTO companies (company_name, company_code, phone_number, email_id, is_active)
             VALUES ('Branch Iso XML Co', 'BIX-05', '9000000020', 'bix05@tectum.local', TRUE) RETURNING company_id`
        );
        const companyId = compRes.rows[0].company_id;

        const br1Res = await client.query(
            `INSERT INTO branches (company_id, branch_name, branch_code, phone_number, email_id, is_active)
             VALUES ($1, 'North Branch', 'BIX-N', '9000000021', 'n@bix.local', TRUE) RETURNING branch_id`,
            [companyId]
        );
        const br2Res = await client.query(
            `INSERT INTO branches (company_id, branch_name, branch_code, phone_number, email_id, is_active)
             VALUES ($1, 'South Branch', 'BIX-S', '9000000022', 's@bix.local', TRUE) RETURNING branch_id`,
            [companyId]
        );
        const br1Id = br1Res.rows[0].branch_id;
        const br2Id = br2Res.rows[0].branch_id;
        await seedStandardAccountingMasters(client, companyId);

        const fyRes = await client.query(`
            INSERT INTO financial_years (company_id, year_label, start_date, end_date, is_current)
            VALUES ($1, 'FY 2025-2026', '2025-04-01', '2026-03-31', TRUE) RETURNING financial_year_id
        `, [companyId]);
        const fyId = fyRes.rows[0].financial_year_id;

        const grpRes = await client.query(`SELECT group_id, group_code FROM account_groups WHERE company_id = $1`, [companyId]);
        const gByCode = new Map(grpRes.rows.map((r) => [r.group_code, r.group_id]));

        // Branch 1 vs Branch 2 isolated ledgers & vouchers
        const insLed = async (brId, name, code, gCode, op, opType) => {
            const r = await client.query(`
                INSERT INTO ledgers (company_id, branch_id, group_id, ledger_name, ledger_code, opening_balance, opening_balance_type, current_balance, current_balance_type, is_active)
                VALUES ($1,$2,$3,$4,$5,$6,$7,$6,$7,TRUE) RETURNING ledger_id
            `, [companyId, brId, gByCode.get(gCode), name, code, op, opType]);
            return r.rows[0].ledger_id;
        };
        const br1Cash = await insLed(br1Id, 'North Cash', 'N-CASH', 'CASH_IN_HAND', 50000, 'DR');
        await insLed(br1Id, 'North Capital', 'N-CAP', 'CAPITAL_ACCOUNT', 50000, 'CR');
        const br1Sales = await insLed(br1Id, 'North Sales', 'N-SAL', 'SALES_ACCOUNTS', 0, 'CR');

        const br2Cash = await insLed(br2Id, 'South Secret Cash', 'S-CASH', 'CASH_IN_HAND', 900000, 'DR');
        await insLed(br2Id, 'South Secret Capital', 'S-CAP', 'CAPITAL_ACCOUNT', 900000, 'CR');
        const br2Sales = await insLed(br2Id, 'South Secret Sales', 'S-SAL', 'SALES_ACCOUNTS', 0, 'CR');

        const vtRes = await client.query(`SELECT voucher_type_id FROM voucher_types WHERE voucher_type_code = 'VCH-SALES' LIMIT 1`);
        const v1 = await client.query(`
            INSERT INTO vouchers (company_id, branch_id, financial_year_id, voucher_type_id, voucher_number, voucher_date, narration, is_posted)
            VALUES ($1,$2,$3,$4,'N-SAL-1','2025-06-15','North sale',TRUE) RETURNING voucher_id
        `, [companyId, br1Id, fyId, vtRes.rows[0].voucher_type_id]);
        await client.query(`INSERT INTO voucher_lines (voucher_id, line_number, ledger_id, debit_amount, credit_amount) VALUES ($1,1,$2,10000,0),($1,2,$3,0,10000)`, [v1.rows[0].voucher_id, br1Cash, br1Sales]);

        const v2 = await client.query(`
            INSERT INTO vouchers (company_id, branch_id, financial_year_id, voucher_type_id, voucher_number, voucher_date, narration, is_posted)
            VALUES ($1,$2,$3,$4,'S-SAL-1','2025-06-20','South sale',TRUE) RETURNING voucher_id
        `, [companyId, br2Id, fyId, vtRes.rows[0].voucher_type_id]);
        await client.query(`INSERT INTO voucher_lines (voucher_id, line_number, ledger_id, debit_amount, credit_amount) VALUES ($1,1,$2,250000,0),($1,2,$3,0,250000)`, [v2.rows[0].voucher_id, br2Cash, br2Sales]);

        const pwdHash = await bcrypt.hash('BranchPass#1', 10);
        const mkAdmin = async (brId, code, email, phone) => {
            const e = await client.query(`
                INSERT INTO employees (company_id, branch_id, first_name, employee_code, phone_number, email, password, role, is_baranch_admin, is_active)
                VALUES ($1,$2,'Admin',$3,$4,$5,$6,'manager',TRUE,TRUE) RETURNING employee_id, email
            `, [companyId, brId, code, phone, email, pwdHash]);
            const empId = e.rows[0].employee_id;
            const sessId = `sess_${crypto.randomUUID()}`;
            await client.query(`
                INSERT INTO user_sessions (session_id, user_type, employee_id, email, canonical_role, company_id, branch_id, expires_at)
                VALUES ($1,'EMPLOYEE',$2,$3,'BRANCH_ADMIN',$4,$5,NOW() + INTERVAL '2 hours')
            `, [sessId, empId, email, companyId, brId]);
            return jwt.sign({
                user_id: empId, employee_id: empId, email, role: 'manager', canonical_role: 'BRANCH_ADMIN',
                is_baranch_admin: true, company_id: companyId, branch_id: brId, session_id: sessId, token_version: 1
            }, config.jwt.secret, { expiresIn: '1h' });
        };

        const br1Token = await mkAdmin(br1Id, 'EMP-N1', 'north@bix.local', '9000000091');
        const br2Token = await mkAdmin(br2Id, 'EMP-S1', 'south@bix.local', '9000000092');

        const server = http.createServer(app);
        await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
        const { port } = server.address();
        const apiReq = async (reqPath, token, { method = 'GET', body = null } = {}) => {
            const res = await fetch(`http://127.0.0.1:${port}${reqPath}`, {
                method,
                headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
                body: body ? JSON.stringify(body) : undefined
            });
            const text = await res.text();
            let json = null;
            try { json = JSON.parse(text); } catch { /* xml */ }
            return { status: res.status, json, text };
        };

        try {
            const xmlUpdateNorth = `<ENVELOPE>
  <HEADER><TALLYREQUEST>Import Data</TALLYREQUEST></HEADER>
  <BODY><IMPORTDATA><REQUESTDESC><REPORTNAME>All Masters and Vouchers</REPORTNAME></REQUESTDESC><REQUESTDATA>
    <TALLYMESSAGE><LEDGER NAME="North Cash" ACTION="Alter"><NAME>North Cash</NAME><PARENT>Cash-in-Hand</PARENT><OPENINGBALANCE>-60000.00</OPENINGBALANCE></LEDGER></TALLYMESSAGE>
    <TALLYMESSAGE><LEDGER NAME="North Capital" ACTION="Alter"><NAME>North Capital</NAME><PARENT>Capital Account</PARENT><OPENINGBALANCE>60000.00</OPENINGBALANCE></LEDGER></TALLYMESSAGE>
    <TALLYMESSAGE><VOUCHER VCHTYPE="Sales" ACTION="Create"><DATE>20250910</DATE><VOUCHERTYPENAME>Sales</VOUCHERTYPENAME><VOUCHERNUMBER>N-SAL-2</VOUCHERNUMBER>
      <ALLLEDGERENTRIES.LIST><LEDGERNAME>North Cash</LEDGERNAME><ISDEEMEDPOSITIVE>Yes</ISDEEMEDPOSITIVE><AMOUNT>-15000.00</AMOUNT></ALLLEDGERENTRIES.LIST>
      <ALLLEDGERENTRIES.LIST><LEDGERNAME>North Sales</LEDGERNAME><ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE><AMOUNT>15000.00</AMOUNT></ALLLEDGERENTRIES.LIST>
    </VOUCHER></TALLYMESSAGE>
  </REQUESTDATA></IMPORTDATA></BODY>
</ENVELOPE>`;

            // Tampering branch_id=br2Id in request body must be strictly rejected with 403 Forbidden by enforceTenantScope!
            const impTamper = await apiReq('/api/accounting/tally-imports/preview', br1Token, {
                method: 'POST',
                body: { company_id: companyId, branch_id: br2Id, xml_content: xmlUpdateNorth, update_existing_ledger_opening: false }
            });
            assert.equal(impTamper.status, 403, 'Cross-branch branch_id tampering must return 403 Forbidden');

            // Authorized Branch 1 preview with update_existing_ledger_opening=false keeps branch strictly locked to br1Id
            const impNoOverwrite = await apiReq('/api/accounting/tally-imports/preview', br1Token, {
                method: 'POST',
                body: { company_id: companyId, branch_id: br1Id, xml_content: xmlUpdateNorth, update_existing_ledger_opening: false }
            });
            assert.equal(impNoOverwrite.status, 200);
            const fiNoOb = impNoOverwrite.json.data.financial_impact;
            assert.equal(fiNoOb.period_context.branch_id, Number(br1Id), 'Session branch must override client branch_id');
            assert.equal(fiNoOb.overview.sales.present, '10000.00', 'Branch 1 Present Sales must NOT include Branch 2 250,000 sale');
            assert.equal(fiNoOb.overview.sales.added, '15000.00');
            assert.equal(fiNoOb.overview.sales.projected, '25000.00');
            assert.equal(fiNoOb.overview.opening_debit.added, '0.00', 'Opening diff must not add when update_existing_ledger_opening=false');
            assert.ok(!fiNoOb.trial_balance.ledgers.some((l) => l.ledger_name === 'South Secret Cash'));

            // Now with update_existing_ledger_opening = true -> Opening DR/CR adds +10,000 cleanly
            const impWithOverwrite = await apiReq('/api/accounting/tally-imports/preview', br1Token, {
                method: 'POST',
                body: { company_id: companyId, branch_id: br1Id, xml_content: xmlUpdateNorth, update_existing_ledger_opening: true }
            });
            assert.equal(impWithOverwrite.status, 200);
            assert.equal(impWithOverwrite.json.data.financial_impact.overview.opening_debit.added, '10000.00');
            assert.equal(impWithOverwrite.json.data.financial_impact.overview.opening_credit.added, '10000.00');

            // Export Preview & Download for Branch 2 must not appear in Branch 1 Export History
            const br2Prev = await apiReq('/api/accounting/tally-imports/export-preview', br2Token, {
                method: 'POST',
                body: { company_id: companyId, module_type: 'COMBINED', financial_year_id: fyId }
            });
            assert.equal(br2Prev.status, 200);
            assert.equal(br2Prev.json.data.summary.total_transaction_debit, '250000.00');

            const br2Exp = await apiReq(
                `/api/accounting/tally-imports/export?module_type=COMBINED&financial_year_id=${fyId}&expected_snapshot_hash=${br2Prev.json.data.snapshot_hash}`,
                br2Token
            );
            assert.equal(br2Exp.status, 200);
            assert.ok(!br2Exp.text.includes('North Cash'), 'Branch 2 XML export must never contain Branch 1 ledgers');

            const br1Hist = await apiReq(`/api/accounting/tally-imports/export-history`, br1Token);
            const br2Hist = await apiReq(`/api/accounting/tally-imports/export-history`, br2Token);
            assert.equal(br1Hist.json.data.length, 0, 'Branch 1 history must not see Branch 2 export audit logs');
            assert.equal(br2Hist.json.data.length, 1);
        } finally {
            server.closeAllConnections?.();
            server.close();
        }
    });
});

test('6. Validation Edge Cases (Empty Export, Invalid Date Range, Circular Group) & Multi-FY Isolation', async () => {
    await withIsolatedTransaction(async (client) => {
        const compRes = await client.query(
            `INSERT INTO companies (company_name, company_code, phone_number, email_id, is_active)
             VALUES ('Edge Guard Co', 'EDG-06', '9000000030', 'edg06@tectum.local', TRUE) RETURNING company_id`
        );
        const companyId = compRes.rows[0].company_id;
        const brRes = await client.query(
            `INSERT INTO branches (company_id, branch_name, branch_code, phone_number, email_id, is_active)
             VALUES ($1, 'Edge Branch', 'EDG-BR', '9000000031', 'edgbr@tectum.local', TRUE) RETURNING branch_id`,
            [companyId]
        );
        const branchId = brRes.rows[0].branch_id;
        await seedStandardAccountingMasters(client, companyId);

        const fy1Res = await client.query(`
            INSERT INTO financial_years (company_id, year_label, start_date, end_date, is_current)
            VALUES ($1, 'FY 2024-2025', '2024-04-01', '2025-03-31', FALSE) RETURNING financial_year_id
        `, [companyId]);
        const fy2Res = await client.query(`
            INSERT INTO financial_years (company_id, year_label, start_date, end_date, is_current)
            VALUES ($1, 'FY 2025-2026', '2025-04-01', '2026-03-31', TRUE) RETURNING financial_year_id
        `, [companyId]);
        const fy1Id = fy1Res.rows[0].financial_year_id;
        const fy2Id = fy2Res.rows[0].financial_year_id;

        // A. Empty Transaction Export must fail validation with EMPTY_TRANSACTION_EXPORT
        const emptyTxPrev = await previewTallyXmlExport(client, companyId, {
            moduleType: 'DAY_BOOK', branchId, financialYearId: fy2Id
        });
        assert.equal(emptyTxPrev.validation.can_export, false);
        assert.ok(emptyTxPrev.validation.errors.some((e) => e.code === 'EMPTY_TRANSACTION_EXPORT'));

        // B. Invalid Date Range (fromDate > toDate) must fail validation with INVALID_DATE_RANGE
        const badDatePrev = await previewTallyXmlExport(client, companyId, {
            moduleType: 'MASTER_DATA', branchId, fromDate: '2025-12-31', toDate: '2025-04-01'
        });
        assert.equal(badDatePrev.validation.can_export, false);
        assert.ok(badDatePrev.validation.errors.some((e) => e.code === 'INVALID_DATE_RANGE'));

        // C. Multi-FY Nominal Isolation in Import Forecast:
        // Post 40,000 FY1 sale, then preview an XML importing 18,000 FY2 sale -> Present FY2 sales MUST be 0.00 (not 40,000!)
        const grpRes = await client.query(`SELECT group_id, group_code FROM account_groups WHERE company_id = $1`, [companyId]);
        const gByCode = new Map(grpRes.rows.map((r) => [r.group_code, r.group_id]));
        const mkLed = async (name, code, gCode) => {
            const r = await client.query(`
                INSERT INTO ledgers (company_id, branch_id, group_id, ledger_name, ledger_code, opening_balance, opening_balance_type, current_balance, current_balance_type, is_active)
                VALUES ($1,$2,$3,$4,$5,0,'DR',0,'DR',TRUE) RETURNING ledger_id
            `, [companyId, branchId, gByCode.get(gCode), name, code]);
            return r.rows[0].ledger_id;
        };
        const cashId = await mkLed('Edge Cash', 'EDG-CASH', 'CASH_IN_HAND');
        const salesId = await mkLed('Edge Sales', 'EDG-SAL', 'SALES_ACCOUNTS');
        const vtRes = await client.query(`SELECT voucher_type_id FROM voucher_types WHERE voucher_type_code = 'VCH-SALES' LIMIT 1`);
        const fy1Vr = await client.query(`
            INSERT INTO vouchers (company_id, branch_id, financial_year_id, voucher_type_id, voucher_number, voucher_date, narration, is_posted)
            VALUES ($1,$2,$3,$4,'FY1-SAL-1','2024-12-10','Prior FY sale',TRUE) RETURNING voucher_id
        `, [companyId, branchId, fy1Id, vtRes.rows[0].voucher_type_id]);
        await client.query(`INSERT INTO voucher_lines (voucher_id, line_number, ledger_id, debit_amount, credit_amount) VALUES ($1,1,$2,40000,0),($1,2,$3,0,40000)`, [fy1Vr.rows[0].voucher_id, cashId, salesId]);

        const fy2ImportXml = `<ENVELOPE>
  <HEADER><TALLYREQUEST>Import Data</TALLYREQUEST></HEADER>
  <BODY><IMPORTDATA><REQUESTDESC><REPORTNAME>All Vouchers</REPORTNAME></REQUESTDESC><REQUESTDATA>
    <TALLYMESSAGE><VOUCHER VCHTYPE="Sales" ACTION="Create"><DATE>20250601</DATE><VOUCHERTYPENAME>Sales</VOUCHERTYPENAME><VOUCHERNUMBER>FY2-SAL-1</VOUCHERNUMBER>
      <ALLLEDGERENTRIES.LIST><LEDGERNAME>Edge Cash</LEDGERNAME><ISDEEMEDPOSITIVE>Yes</ISDEEMEDPOSITIVE><AMOUNT>-18000.00</AMOUNT></ALLLEDGERENTRIES.LIST>
      <ALLLEDGERENTRIES.LIST><LEDGERNAME>Edge Sales</LEDGERNAME><ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE><AMOUNT>18000.00</AMOUNT></ALLLEDGERENTRIES.LIST>
    </VOUCHER></TALLYMESSAGE>
  </REQUESTDATA></IMPORTDATA></BODY>
</ENVELOPE>`;

        const fy2Prev = await previewTallyXmlImport(client, companyId, {
            xmlContent: fy2ImportXml, moduleType: 'DAY_BOOK', branchId
        });
        assert.equal(fy2Prev.financial_impact.period_context.financial_year_label, 'FY 2025-2026');
        assert.equal(fy2Prev.financial_impact.overview.sales.present, '0.00', 'FY2 Present Sales must exclude FY1 sales');
        assert.equal(fy2Prev.financial_impact.overview.sales.added, '18000.00');
        assert.equal(fy2Prev.financial_impact.overview.sales.projected, '18000.00');
        // Cash carries forward 40,000 + 18,000 = 58,000; Retained prior-period P&L 40,000 + FY2 net profit 18,000 = 58,000!
        assert.equal(fy2Prev.financial_impact.overview.total_assets.present, '40000.00');
        assert.equal(fy2Prev.financial_impact.overview.total_assets.added, '18000.00');
        assert.equal(fy2Prev.financial_impact.overview.total_assets.projected, '58000.00');
        assert.equal(fy2Prev.financial_impact.balance_sheet.difference.projected, '0.00');
    });
});

test('7. Special Reserved Ledger Journal Postings, Non-Journal Block, Cancelled/Conflict Vouchers, Unmapped Classification & Post-Import DB Reconciliation', async () => {
    await withIsolatedTransaction(async (client) => {
        const compRes = await client.query(
            `INSERT INTO companies (company_name, company_code, phone_number, email_id, is_active)
             VALUES ('Special Ledger Co', 'SPC-07', '9000000040', 'spc07@tectum.local', TRUE) RETURNING company_id`
        );
        const companyId = compRes.rows[0].company_id;
        const brRes = await client.query(
            `INSERT INTO branches (company_id, branch_name, branch_code, phone_number, email_id, is_active)
             VALUES ($1, 'Special Branch', 'SPC-BR', '9000000041', 'spcbr@tectum.local', TRUE) RETURNING branch_id`,
            [companyId]
        );
        const branchId = brRes.rows[0].branch_id;
        await seedStandardAccountingMasters(client, companyId);

        const fyRes = await client.query(`
            INSERT INTO financial_years (company_id, year_label, start_date, end_date, is_current)
            VALUES ($1, 'FY 2025-2026', '2025-04-01', '2026-03-31', TRUE) RETURNING financial_year_id
        `, [companyId]);
        const fyId = fyRes.rows[0].financial_year_id;

        const grpRes = await client.query(`SELECT group_id, group_code FROM account_groups WHERE company_id = $1`, [companyId]);
        const gByCode = new Map(grpRes.rows.map((r) => [r.group_code, r.group_id]));

        // Reserve & Cash & Capital ledgers + Reserved "Profit & Loss A/c"
        const insLed = async (name, code, gCode, op, opType) => {
            const r = await client.query(`
                INSERT INTO ledgers (company_id, branch_id, group_id, ledger_name, ledger_code, opening_balance, opening_balance_type, current_balance, current_balance_type, is_active)
                VALUES ($1,$2,$3,$4,$5,$6,$7,$6,$7,TRUE) RETURNING ledger_id
            `, [companyId, branchId, gByCode.get(gCode), name, code, op, opType]);
            return r.rows[0].ledger_id;
        };
        const cashId = await insLed('Special Cash', 'SPC-CASH', 'CASH_IN_HAND', 50000, 'DR');
        await insLed('Reserve Appropriation', 'SPC-RES', 'RESERVES_SURPLUS', 0, 'CR');
        await insLed('Owner Equity', 'SPC-CAP', 'CAPITAL_ACCOUNT', 50000, 'CR');
        await insLed('Misc Sales', 'SPC-SAL', 'SALES_ACCOUNTS', 0, 'CR');

        // Seed 1 existing voucher that will be CANCELLED by XML and 1 that has CONFLICT amount
        const vtRes = await client.query(`SELECT voucher_type_id, voucher_type_code FROM voucher_types`);
        const vtMap = new Map(vtRes.rows.map((r) => [r.voucher_type_code, r.voucher_type_id]));

        const cancelTarget = await client.query(`
            INSERT INTO vouchers (company_id, branch_id, financial_year_id, voucher_type_id, voucher_number, voucher_date, narration, tally_guid, is_posted)
            VALUES ($1,$2,$3,$4,'CNL-1','2025-07-01','To cancel','guid-cancel-1',TRUE) RETURNING voucher_id
        `, [companyId, branchId, fyId, vtMap.get('VCH-SALES')]);
        const salesIdRes = await client.query(`SELECT ledger_id FROM ledgers WHERE company_id=$1 AND ledger_code='SPC-SAL'`, [companyId]);
        await client.query(`INSERT INTO voucher_lines (voucher_id, line_number, ledger_id, debit_amount, credit_amount) VALUES ($1,1,$2,2000,0),($1,2,$3,0,2000)`, [cancelTarget.rows[0].voucher_id, cashId, salesIdRes.rows[0].ledger_id]);

        const conflictTarget = await client.query(`
            INSERT INTO vouchers (company_id, branch_id, financial_year_id, voucher_type_id, voucher_number, voucher_date, narration, tally_guid, is_posted)
            VALUES ($1,$2,$3,$4,'CNF-1','2025-07-05','Conflict voucher','guid-conflict-1',TRUE) RETURNING voucher_id
        `, [companyId, branchId, fyId, vtMap.get('VCH-SALES')]);
        await client.query(`INSERT INTO voucher_lines (voucher_id, line_number, ledger_id, debit_amount, credit_amount) VALUES ($1,1,$2,3000,0),($1,2,$3,0,3000)`, [conflictTarget.rows[0].voucher_id, cashId, salesIdRes.rows[0].ledger_id]);

        // XML contains:
        // 1) Journal Credit of 25,000.00 to Reserved "Profit & Loss A/c" (must be ACCEPTED cleanly!)
        // 2) Normal Sales of 12,000.00
        // 3) Invalid non-Journal Sales posting to "Profit & Loss A/c" (must be flagged ERROR_RESERVED_LEDGER_NON_JOURNAL)
        // 4) Cancelled Sales 'CNL-1' (CANCEL_EXISTING)
        // 5) Conflict Sales 'CNF-1' with altered amount 4,500 vs DB 3,000 (CONFLICT_VOUCHER)
        // 6) Unmapped tags across FINANCIALLY_SIGNIFICANT, ACCOUNTING_CONFIG & OPTIONAL_METADATA
        const xmlSpecial = `<ENVELOPE>
  <HEADER><TALLYREQUEST>Import Data</TALLYREQUEST></HEADER>
  <BODY><IMPORTDATA><REQUESTDESC><REPORTNAME>All Vouchers</REPORTNAME></REQUESTDESC><REQUESTDATA>
    <TALLYMESSAGE>
      <VOUCHER VCHTYPE="Journal" ACTION="Create">
        <GUID>guid-jrn-pnl-1</GUID>
        <DATE>20250801</DATE>
        <VOUCHERTYPENAME>Journal</VOUCHERTYPENAME>
        <VOUCHERNUMBER>JRN-PNL-1</VOUCHERNUMBER>
        <GSTREGISTRATION>Telangana Registration</GSTREGISTRATION>
        <FORJOBCOSTING>No</FORJOBCOSTING>
        <CUSTOMSURCHARGEAMOUNT>125.50</CUSTOMSURCHARGEAMOUNT>
        <ALLLEDGERENTRIES.LIST><LEDGERNAME>Reserve Appropriation</LEDGERNAME><ISDEEMEDPOSITIVE>Yes</ISDEEMEDPOSITIVE><AMOUNT>-25000.00</AMOUNT></ALLLEDGERENTRIES.LIST>
        <ALLLEDGERENTRIES.LIST><LEDGERNAME>Profit &amp; Loss A/c</LEDGERNAME><ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE><AMOUNT>25000.00</AMOUNT></ALLLEDGERENTRIES.LIST>
      </VOUCHER>
    </TALLYMESSAGE>
    <TALLYMESSAGE>
      <VOUCHER VCHTYPE="Sales" ACTION="Create">
        <GUID>guid-sal-valid-1</GUID>
        <DATE>20250802</DATE>
        <VOUCHERTYPENAME>Sales</VOUCHERTYPENAME>
        <VOUCHERNUMBER>SAL-OK-1</VOUCHERNUMBER>
        <ALLLEDGERENTRIES.LIST><LEDGERNAME>Special Cash</LEDGERNAME><ISDEEMEDPOSITIVE>Yes</ISDEEMEDPOSITIVE><AMOUNT>-12000.00</AMOUNT></ALLLEDGERENTRIES.LIST>
        <ALLLEDGERENTRIES.LIST><LEDGERNAME>Misc Sales</LEDGERNAME><ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE><AMOUNT>12000.00</AMOUNT></ALLLEDGERENTRIES.LIST>
      </VOUCHER>
    </TALLYMESSAGE>
    <TALLYMESSAGE>
      <VOUCHER VCHTYPE="Sales" ACTION="Create">
        <GUID>guid-sal-bad-pnl</GUID>
        <DATE>20250803</DATE>
        <VOUCHERTYPENAME>Sales</VOUCHERTYPENAME>
        <VOUCHERNUMBER>SAL-BAD-PNL</VOUCHERNUMBER>
        <ALLLEDGERENTRIES.LIST><LEDGERNAME>Special Cash</LEDGERNAME><ISDEEMEDPOSITIVE>Yes</ISDEEMEDPOSITIVE><AMOUNT>-900.00</AMOUNT></ALLLEDGERENTRIES.LIST>
        <ALLLEDGERENTRIES.LIST><LEDGERNAME>Profit &amp; Loss A/c</LEDGERNAME><ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE><AMOUNT>900.00</AMOUNT></ALLLEDGERENTRIES.LIST>
      </VOUCHER>
    </TALLYMESSAGE>
    <TALLYMESSAGE>
      <VOUCHER VCHTYPE="Sales" ACTION="Cancel">
        <GUID>guid-cancel-1</GUID>
        <DATE>20250701</DATE>
        <VOUCHERTYPENAME>Sales</VOUCHERTYPENAME>
        <VOUCHERNUMBER>CNL-1</VOUCHERNUMBER>
        <ISCANCELLED>Yes</ISCANCELLED>
        <ALLLEDGERENTRIES.LIST><LEDGERNAME>Special Cash</LEDGERNAME><ISDEEMEDPOSITIVE>Yes</ISDEEMEDPOSITIVE><AMOUNT>-2000.00</AMOUNT></ALLLEDGERENTRIES.LIST>
        <ALLLEDGERENTRIES.LIST><LEDGERNAME>Misc Sales</LEDGERNAME><ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE><AMOUNT>2000.00</AMOUNT></ALLLEDGERENTRIES.LIST>
      </VOUCHER>
    </TALLYMESSAGE>
    <TALLYMESSAGE>
      <VOUCHER VCHTYPE="Sales" ACTION="Alter">
        <GUID>guid-conflict-1</GUID>
        <DATE>20250705</DATE>
        <VOUCHERTYPENAME>Sales</VOUCHERTYPENAME>
        <VOUCHERNUMBER>CNF-1</VOUCHERNUMBER>
        <ALLLEDGERENTRIES.LIST><LEDGERNAME>Special Cash</LEDGERNAME><ISDEEMEDPOSITIVE>Yes</ISDEEMEDPOSITIVE><AMOUNT>-4500.00</AMOUNT></ALLLEDGERENTRIES.LIST>
        <ALLLEDGERENTRIES.LIST><LEDGERNAME>Misc Sales</LEDGERNAME><ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE><AMOUNT>4500.00</AMOUNT></ALLLEDGERENTRIES.LIST>
      </VOUCHER>
    </TALLYMESSAGE>
  </REQUESTDATA></IMPORTDATA></BODY>
</ENVELOPE>`;

        const prev = await previewTallyXmlImport(client, companyId, {
            xmlContent: xmlSpecial,
            moduleType: 'DAY_BOOK',
            branchId
        });

        // 1. Validate actions per voucher
        const byNo = new Map(prev.preview.vouchers.map((v) => [v.voucher_number, v]));
        assert.equal(byNo.get('JRN-PNL-1').action, 'CREATE');
        assert.equal(byNo.get('SAL-OK-1').action, 'CREATE');
        assert.equal(byNo.get('SAL-BAD-PNL').action, 'ERROR_RESERVED_LEDGER_NON_JOURNAL');
        assert.equal(byNo.get('CNL-1').action, 'CANCEL_EXISTING');
        assert.equal(byNo.get('CNF-1').action, 'CONFLICT_VOUCHER');

        // 2. Verify Applied on Import (accepted = JRN-PNL-1 (25,000) + SAL-OK-1 (12,000) = 37,000 DR == 37,000 CR!)
        // Reserve Profit & Loss A/c credit MUST NOT be dropped!
        const sb = prev.financial_impact.summary_breakdown;
        assert.equal(sb.accepted.vouchers_create, 2);
        assert.equal(sb.accepted.vouchers_cancel, 1);
        assert.equal(sb.accepted.debit_total, '37000.00');
        assert.equal(sb.accepted.credit_total, '37000.00');
        assert.equal(sb.accepted.difference, '0.00');
        assert.equal(sb.accepted.is_balanced, true);
        assert.equal(sb.skipped_and_rejected.conflict_count, 1);
        assert.equal(sb.skipped_and_rejected.invalid_rejected_count, 1);

        // 3. Projected TB & BS must reconcile cleanly with Profit & Loss A/c retained credit included!
        assert.equal(prev.financial_impact.trial_balance.totals.difference.projected, '0.00');
        assert.equal(prev.financial_impact.balance_sheet.difference.projected, '0.00');
        assert.equal(prev.pre_import_reconciliation.is_reconciled, true);

        // 4. Verify dynamic Unmapped Fields classification
        const uSum = prev.validation.unmapped_fields_summary;
        assert.equal(uSum.financially_significant_count, 1, 'CUSTOMSURCHARGEAMOUNT=125.50 classified FINANCIALLY_SIGNIFICANT');
        assert.equal(uSum.accounting_config_count, 1, 'GSTREGISTRATION=Telangana Registration classified ACCOUNTING_CONFIG');
        assert.equal(uSum.optional_metadata_count, 1, 'FORJOBCOSTING=No classified OPTIONAL_METADATA');

        // 5. Execute actual DB import and verify Post-Import Reconciliation
        const execRes = await executeTallyXmlImport(client, companyId, null, {
            xmlContent: xmlSpecial,
            moduleType: 'DAY_BOOK',
            branchId
        });
        assert.equal(execRes.summary.vouchers_created, 2);
        assert.equal(execRes.summary.vouchers_cancelled, 1);
        assert.equal(execRes.reconciliation_summary.actual_vouchers_inserted, 2);
        assert.equal(execRes.reconciliation_summary.actual_debit_total, '37000.00');
        assert.equal(execRes.reconciliation_summary.actual_credit_total, '37000.00');
        assert.equal(execRes.reconciliation_summary.difference, '0.00');
        assert.equal(execRes.reconciliation_summary.is_balanced, true);
    });
});

test('8. Real Master.xml + DayBook.xml Import Preview Reconciliation (Resolves Rs. 19,77,90,175.65 P&L A/c Journal Discrepancy)', async () => {
    const masterPath = path.resolve(process.cwd(), '../Master.xml');
    const dayBookPath = path.resolve(process.cwd(), '../DayBook.xml');
    if (!fs.existsSync(masterPath) || !fs.existsSync(dayBookPath)) {
        return; // Skip only if workspace XMLs are absent
    }

    await withIsolatedTransaction(async (client) => {
        const compRes = await client.query(
            `INSERT INTO companies (company_name, company_code, phone_number, email_id, is_active)
             VALUES ('LiveDayBook Co', 'LDB-08', '9000000050', 'ldb08@tectum.local', TRUE) RETURNING company_id`
        );
        const companyId = compRes.rows[0].company_id;
        const brRes = await client.query(
            `INSERT INTO branches (company_id, branch_name, branch_code, phone_number, email_id, is_active)
             VALUES ($1, 'HYD BRANCH', 'LDB-HYD', '9000000051', 'hyd08@tectum.local', TRUE) RETURNING branch_id`,
            [companyId]
        );
        const branchId = brRes.rows[0].branch_id;
        await seedStandardAccountingMasters(client, companyId);
        await client.query(`
            INSERT INTO financial_years (company_id, year_label, start_date, end_date, is_current)
            VALUES ($1, 'FY 2024-2025', '2024-04-01', '2025-03-31', TRUE)
        `, [companyId]);

        const mBuf = fs.readFileSync(masterPath);
        const dBuf = fs.readFileSync(dayBookPath);

        await executeTallyXmlImport(client, companyId, null, {
            xmlContent: mBuf,
            fileName: 'Master.xml',
            moduleType: 'AUTO_DETECT',
            branchId,
            updateExistingLedgerOpening: true
        });

        const dPrev = await previewTallyXmlImport(client, companyId, {
            xmlContent: dBuf,
            moduleType: 'AUTO_DETECT',
            branchId
        });

        // Applied on Import MUST match Source XML exactly (no missing 19,77,90,175.65 P&L credits!)
        assert.equal(dPrev.financial_impact.summary_breakdown.source.vouchers_count, 810);
        assert.equal(dPrev.financial_impact.summary_breakdown.accepted.vouchers_total, 810);
        assert.equal(dPrev.financial_impact.summary_breakdown.accepted.debit_total, dPrev.financial_impact.summary_breakdown.source.debit_total);
        assert.equal(dPrev.financial_impact.summary_breakdown.accepted.credit_total, dPrev.financial_impact.summary_breakdown.source.credit_total);
        assert.equal(dPrev.financial_impact.summary_breakdown.accepted.difference, '0.00');
        assert.equal(dPrev.financial_impact.counts_delta.voucher_debit_added, dPrev.financial_impact.counts_delta.voucher_credit_added);

        // Projected TB & Projected BS must reconcile cleanly with 0.00 difference
        assert.equal(dPrev.financial_impact.trial_balance.totals.closing_debit.projected, dPrev.financial_impact.trial_balance.totals.closing_credit.projected);
        assert.equal(dPrev.financial_impact.trial_balance.totals.difference.projected, '0.00');
        assert.equal(dPrev.financial_impact.balance_sheet.difference.projected, '0.00');
        assert.equal(dPrev.pre_import_reconciliation.is_reconciled, true);

        // Unmapped fields must NOT be truncated at hardcoded 50
        assert.ok(dPrev.validation.unsupported_or_unmapped_fields.length > 50);
        assert.ok(dPrev.validation.unmapped_fields_summary.total_count > 50);

        const dExec = await executeTallyXmlImport(client, companyId, null, {
            xmlContent: dBuf,
            fileName: 'DayBook.xml',
            moduleType: 'AUTO_DETECT',
            branchId
        });
        assert.equal(dExec.reconciliation_summary.actual_vouchers_inserted, 810);
        assert.equal(dExec.reconciliation_summary.actual_debit_total, dPrev.financial_impact.summary_breakdown.accepted.debit_total);
        assert.equal(dExec.reconciliation_summary.actual_credit_total, dPrev.financial_impact.summary_breakdown.accepted.credit_total);
        assert.equal(dExec.reconciliation_summary.is_balanced, true);

        // Verify Multi-FY Carry-Forward continuity on Real Master.xml + DayBook.xml -> FY 2025-2026 (synthetic) -> FY 2026-2027 (zero tx)
        const fy2627Res = await client.query(`
            INSERT INTO financial_years (company_id, year_label, start_date, end_date, is_current)
            VALUES ($1, 'FY 2026-2027', '2026-04-01', '2027-03-31', FALSE)
            ON CONFLICT (company_id, start_date, end_date)
            DO UPDATE SET year_label = EXCLUDED.year_label
            RETURNING financial_year_id
        `, [companyId]);
        const fy2627Id = fy2627Res.rows[0].financial_year_id;

        const callCtrl = async (fn, query) => {
            const out = { statusCode: 200, body: null };
            const res = {
                status(code) { out.statusCode = code; return this; },
                json(payload) { out.body = payload; return this; }
            };
            await fn({ scopeCompanyId: companyId, query: { company_id: companyId, branch_id: branchId, ...query }, user: { company_id: companyId, branch_id: branchId } }, res);
            return out;
        };

        const tb2627 = await callCtrl(getTrialBalance, { financial_year_id: fy2627Id, as_on_date: '2027-03-31' });
        assert.equal(tb2627.statusCode, 200);
        assert.equal(tb2627.body.data.totals.has_opening_difference, false);
        assert.equal(tb2627.body.data.totals.opening_difference, '0.00');
        assert.equal(tb2627.body.data.rows.some((r) => r.is_balancing_account), false, 'Must not emit Diff. in Opening Balances when opening balances reconcile');
        assert.equal(tb2627.body.data.totals.total_opening_debit, '2038219257.77');
        assert.equal(tb2627.body.data.totals.total_opening_credit, '2038219257.77');
        assert.equal(tb2627.body.data.totals.total_debit, '2038219257.77');
        assert.equal(tb2627.body.data.totals.total_credit, '2038219257.77');

        // Reject inconsistent FY + out-of-range report date combinations at the backend (400 DATE_OUTSIDE_FINANCIAL_YEAR)
        const mismatchTb = await callCtrl(getTrialBalance, { financial_year_id: fy2627Id, as_on_date: '2025-03-31' });
        assert.equal(mismatchTb.statusCode, 400);
        assert.equal(mismatchTb.body.details?.code, 'DATE_OUTSIDE_FINANCIAL_YEAR');
        const mismatchBs = await callCtrl(getBalanceSheet, { financial_year_id: fy2627Id, as_on_date: '2025-03-31' });
        assert.equal(mismatchBs.statusCode, 400);
        const defaultDateTb = await callCtrl(getTrialBalance, { financial_year_id: fy2627Id });
        assert.equal(defaultDateTb.statusCode, 200);
        assert.equal(defaultDateTb.body.data.as_on_date, '2027-03-31');
        assert.equal(defaultDateTb.body.data.totals.has_opening_difference, false);

        const pnl2627 = await callCtrl(getProfitAndLoss, { financial_year_id: fy2627Id, from_date: '2026-04-01', to_date: '2027-03-31' });
        assert.equal(pnl2627.statusCode, 200);
        assert.equal(pnl2627.body.data.trading_account.debit.opening_stock, '85994550.00');
        assert.equal(pnl2627.body.data.trading_account.credit.closing_stock.total, '85994550.00');
        assert.equal(pnl2627.body.data.profit_and_loss.debit.indirect_expenses.total, '0.00');
        assert.equal(pnl2627.body.data.profit_and_loss.net_profit, '0.00');

        const bs2627 = await callCtrl(getBalanceSheet, { financial_year_id: fy2627Id, as_on_date: '2027-03-31' });
        assert.equal(bs2627.statusCode, 200);
        assert.equal(bs2627.body.data.summary.is_balanced, true);
        assert.equal(bs2627.body.data.summary.has_opening_difference, false);
        assert.equal(bs2627.body.data.summary.total_assets, '2038219257.77');
        assert.equal(bs2627.body.data.summary.total_liabilities, '2038219257.77');
        assert.equal(Number(bs2627.body.data.liabilities.profit_and_loss.total), 0);

        // Synthetic intermediate year FY 2025-2026 (no financial_years row) must also reconcile identically!
        const tb2526 = await callCtrl(getTrialBalance, { as_on_date: '2026-03-31' });
        assert.equal(tb2526.body.data.totals.has_opening_difference, false);
        assert.equal(tb2526.body.data.totals.total_opening_debit, '2038219257.77');
        assert.equal(tb2526.body.data.totals.total_opening_credit, '2038219257.77');

        // Pre-Import Forecast in FY 2026-2027 must also reflect exact carried Present TB & BS
        const fy2627ImportXml = `<ENVELOPE><HEADER><TALLYREQUEST>Import Data</TALLYREQUEST></HEADER><BODY><IMPORTDATA><REQUESTDESC><REPORTNAME>Day Book</REPORTNAME></REQUESTDESC><REQUESTDATA><TALLYMESSAGE><VOUCHER VCHTYPE="Receipt" ACTION="Create"><DATE>20260415</DATE><VOUCHERTYPENAME>Receipt</VOUCHERTYPENAME><VOUCHERNUMBER>FY26-RCPT-1</VOUCHERNUMBER><ALLLEDGERENTRIES.LIST><LEDGERNAME>EPF EXCESS PAID</LEDGERNAME><ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE><AMOUNT>1000.00</AMOUNT></ALLLEDGERENTRIES.LIST><ALLLEDGERENTRIES.LIST><LEDGERNAME>CLOSING STOCK</LEDGERNAME><ISDEEMEDPOSITIVE>Yes</ISDEEMEDPOSITIVE><AMOUNT>-1000.00</AMOUNT></ALLLEDGERENTRIES.LIST></VOUCHER></TALLYMESSAGE></REQUESTDATA></IMPORTDATA></BODY></ENVELOPE>`;
        const fy2627Forecast = await previewTallyXmlImport(client, companyId, {
            xmlContent: fy2627ImportXml,
            moduleType: 'DAY_BOOK',
            branchId,
            financialYearId: fy2627Id
        });
        assert.equal(fy2627Forecast.financial_impact.trial_balance.totals.closing_debit.present, '2038219257.77');
        assert.equal(fy2627Forecast.financial_impact.trial_balance.totals.closing_credit.present, '2038219257.77');
        assert.equal(fy2627Forecast.financial_impact.overview.net_profit.present, '0.00');
        assert.equal(fy2627Forecast.financial_impact.balance_sheet.difference.present, '0.00');
    });
});

test('9. Multi-FY Carry-Forward Engine: Consecutive Zero-Tx Years, Nominal Reset, Dated Valuation Continuity, Loss Carry-Forward, Explicit Snapshot Guard & Read-Only Integrity', async () => {
    await withIsolatedTransaction(async (client) => {
        const compRes = await client.query(
            `INSERT INTO companies (company_name, company_code, phone_number, email_id, is_active)
             VALUES ('CarryForward Dynamics Co', 'CF-09', '9000000060', 'cf09@tectum.local', TRUE) RETURNING company_id`
        );
        const companyId = compRes.rows[0].company_id;
        const brRes = await client.query(
            `INSERT INTO branches (company_id, branch_name, branch_code, phone_number, email_id, is_active)
             VALUES ($1, 'Main Branch', 'CF-BR1', '9000000061', 'cfbr@tectum.local', TRUE) RETURNING branch_id`,
            [companyId]
        );
        const branchId = brRes.rows[0].branch_id;
        await seedStandardAccountingMasters(client, companyId);

        const upsertFy = async (label, sd, ed, isCurr) => (await client.query(`
            INSERT INTO financial_years (company_id, year_label, start_date, end_date, is_current)
            VALUES ($1,$2,$3,$4,$5)
            ON CONFLICT (company_id, start_date, end_date)
            DO UPDATE SET year_label = EXCLUDED.year_label, is_current = EXCLUDED.is_current
            RETURNING financial_year_id
        `, [companyId, label, sd, ed, isCurr])).rows[0].financial_year_id;
        const fy1 = await upsertFy('FY 2024-25', '2024-04-01', '2025-03-31', false);
        const fy2 = await upsertFy('FY 2025-26', '2025-04-01', '2026-03-31', false);
        const fy3 = await upsertFy('FY 2026-27', '2026-04-01', '2027-03-31', true);
        const fy4 = await upsertFy('FY 2027-28', '2027-04-01', '2028-03-31', false);

        // Import FY1 masters: Cash 10000 DR, Inventory Pool 5000 DR, Prior Prepaid Expense (Nominal!) 1000 DR, Share Capital 16000 CR + 2025-03-31 closing stock 7000 DR
        // Import FY1 vouchers: Sales 4000 CR / Cash 4000 DR -> FY1 Net Profit = 4000 (Sales) - 1000 (Expense Op) + (7000 - 5000 Stock gain) = 5000!
        const fy1Xml = `<ENVELOPE>
  <HEADER><TALLYREQUEST>Import Data</TALLYREQUEST></HEADER>
  <BODY><IMPORTDATA><REQUESTDESC><REPORTNAME>Combined</REPORTNAME></REQUESTDESC><REQUESTDATA>
    <TALLYMESSAGE>
      <LEDGER NAME="CF Cash"><PARENT>Cash-in-Hand</PARENT><STARTINGFROM>20240401</STARTINGFROM><OPENINGBALANCE>-10000.00</OPENINGBALANCE></LEDGER>
      <LEDGER NAME="CF Inventory"><PARENT>Stock-in-hand</PARENT><STARTINGFROM>20240401</STARTINGFROM><OPENINGBALANCE>-5000.00</OPENINGBALANCE>
        <LEDGERCLOSINGVALUES.LIST><DATE>20250331</DATE><AMOUNT>-7000.00</AMOUNT></LEDGERCLOSINGVALUES.LIST>
      </LEDGER>
      <LEDGER NAME="CF Historical Expense"><PARENT>Indirect Expenses</PARENT><STARTINGFROM>20240401</STARTINGFROM><OPENINGBALANCE>-1000.00</OPENINGBALANCE></LEDGER>
      <LEDGER NAME="CF Capital"><PARENT>Capital Account</PARENT><STARTINGFROM>20240401</STARTINGFROM><OPENINGBALANCE>16000.00</OPENINGBALANCE></LEDGER>
      <LEDGER NAME="CF Sales"><PARENT>Sales Accounts</PARENT><STARTINGFROM>20240401</STARTINGFROM><OPENINGBALANCE>0</OPENINGBALANCE></LEDGER>
      <VOUCHER VCHTYPE="Sales" ACTION="Create"><GUID>cf-vch-1</GUID><DATE>20241115</DATE><VOUCHERTYPENAME>Sales</VOUCHERTYPENAME><VOUCHERNUMBER>CF-1</VOUCHERNUMBER>
        <ALLLEDGERENTRIES.LIST><LEDGERNAME>CF Cash</LEDGERNAME><ISDEEMEDPOSITIVE>Yes</ISDEEMEDPOSITIVE><AMOUNT>-4000.00</AMOUNT></ALLLEDGERENTRIES.LIST>
        <ALLLEDGERENTRIES.LIST><LEDGERNAME>CF Sales</LEDGERNAME><ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE><AMOUNT>4000.00</AMOUNT></ALLLEDGERENTRIES.LIST>
      </VOUCHER>
    </TALLYMESSAGE>
  </REQUESTDATA></IMPORTDATA></BODY>
</ENVELOPE>`;
        await executeTallyXmlImport(client, companyId, null, {
            xmlContent: fy1Xml, fileName: 'cf_fy1.xml', moduleType: 'AUTO_DETECT', branchId, updateExistingLedgerOpening: true
        });

        const callCtrl = async (fn, params = {}, query = {}) => {
            const out = { statusCode: 200, body: null };
            const res = { status(c) { out.statusCode = c; return this; }, json(p) { out.body = payloadOr(p); return this; } };
            function payloadOr(p) { return p; }
            await fn({ params, scopeCompanyId: companyId, query: { company_id: companyId, branch_id: branchId, ...query }, user: { company_id: companyId, branch_id: branchId } }, res);
            return out;
        };

        const invLedgerId = (await client.query(`SELECT ledger_id FROM ledgers WHERE company_id=$1 AND ledger_name='CF Inventory'`, [companyId])).rows[0].ledger_id;
        const expLedgerId = (await client.query(`SELECT ledger_id FROM ledgers WHERE company_id=$1 AND ledger_name='CF Historical Expense'`, [companyId])).rows[0].ledger_id;

        // FY1 check: Net Profit = 5000, Assets = 14000 Cash + 7000 Stock = 21000
        const pnl1 = await callCtrl(getProfitAndLoss, {}, { financial_year_id: fy1, from_date: '2024-04-01', to_date: '2025-03-31' });
        assert.equal(pnl1.body.data.profit_and_loss.net_profit, '5000.00');
        const bs1 = await callCtrl(getBalanceSheet, {}, { financial_year_id: fy1, as_on_date: '2025-03-31' });
        assert.equal(bs1.body.data.summary.total_assets, '21000.00');
        assert.equal(bs1.body.data.summary.difference, '0.00');

        // FY2 (ZERO transactions): MUST carry Stock=7000, Cash=14000, Capital=16000, P&L=5000, reset Expense=0 -> TB 21000==21000 (diff 0)
        const tb2 = await callCtrl(getTrialBalance, {}, { financial_year_id: fy2, as_on_date: '2026-03-31' });
        assert.equal(tb2.body.data.totals.has_opening_difference, false);
        assert.equal(tb2.body.data.totals.total_opening_debit, '21000.00');
        assert.equal(tb2.body.data.totals.total_opening_credit, '21000.00');
        const pnl2 = await callCtrl(getProfitAndLoss, {}, { financial_year_id: fy2, from_date: '2025-04-01', to_date: '2026-03-31' });
        assert.equal(pnl2.body.data.trading_account.debit.opening_stock, '7000.00');
        assert.equal(pnl2.body.data.profit_and_loss.net_profit, '0.00');
        const bs2 = await callCtrl(getBalanceSheet, {}, { financial_year_id: fy2, as_on_date: '2026-03-31' });
        assert.equal(bs2.body.data.summary.total_assets, '21000.00');
        assert.equal(bs2.body.data.summary.total_liabilities, '21000.00');
        assert.equal(bs2.body.data.summary.has_opening_difference, false);

        // FY3: Post a Loss voucher (Expense 6500 DR / Cash 6500 CR) -> FY3 Net Loss = -6500; also verifies Statement opening balances!
        const stmtExp3 = await callCtrl(getLedgerStatement, { ledger_id: expLedgerId }, { financial_year_id: fy3, from_date: '2026-04-01', to_date: '2027-03-31' });
        assert.equal(stmtExp3.body.data.period_opening_balance, '0.00', 'Nominal expense must reset to 0 in FY3');
        const stmtInv3 = await callCtrl(getLedgerStatement, { ledger_id: invLedgerId }, { financial_year_id: fy3, from_date: '2026-04-01', to_date: '2027-03-31' });
        assert.equal(stmtInv3.body.data.period_opening_balance, '7000.00', 'Prior closing stock must be FY3 opening stock');

        await executeTallyXmlImport(client, companyId, null, {
            xmlContent: `<ENVELOPE><HEADER><TALLYREQUEST>Import Data</TALLYREQUEST></HEADER><BODY><IMPORTDATA><REQUESTDESC><REPORTNAME>Day Book</REPORTNAME></REQUESTDESC><REQUESTDATA><TALLYMESSAGE><VOUCHER VCHTYPE="Payment" ACTION="Create"><GUID>cf-vch-fy3</GUID><DATE>20260910</DATE><VOUCHERTYPENAME>Payment</VOUCHERTYPENAME><VOUCHERNUMBER>CF-FY3-1</VOUCHERNUMBER><ALLLEDGERENTRIES.LIST><LEDGERNAME>CF Historical Expense</LEDGERNAME><ISDEEMEDPOSITIVE>Yes</ISDEEMEDPOSITIVE><AMOUNT>-6500.00</AMOUNT></ALLLEDGERENTRIES.LIST><ALLLEDGERENTRIES.LIST><LEDGERNAME>CF Cash</LEDGERNAME><ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE><AMOUNT>6500.00</AMOUNT></ALLLEDGERENTRIES.LIST></VOUCHER></TALLYMESSAGE></REQUESTDATA></IMPORTDATA></BODY></ENVELOPE>`,
            fileName: 'cf_fy3.xml', moduleType: 'DAY_BOOK', branchId
        });
        const pnl3 = await callCtrl(getProfitAndLoss, {}, { financial_year_id: fy3, from_date: '2026-04-01', to_date: '2027-03-31' });
        assert.equal(pnl3.body.data.profit_and_loss.net_profit, '-6500.00');
        const bs3 = await callCtrl(getBalanceSheet, {}, { financial_year_id: fy3, as_on_date: '2027-03-31' });
        assert.equal(bs3.body.data.summary.total_assets, '14500.00', '7500 Cash + 7000 Stock');
        assert.equal(bs3.body.data.summary.total_liabilities, '14500.00', '16000 Cap + 5000 Retained - 6500 Loss');
        assert.equal(bs3.body.data.summary.difference, '0.00');

        // FY4 (ZERO transactions after FY3 loss): Opening Retained Loss net = 5000 - 6500 = -1500 DR on Profit & Loss A/c -> Opening TB 16000 == 16000 (diff 0), Assets 14500 == Liab+Eq 14500!
        const tb4 = await callCtrl(getTrialBalance, {}, { financial_year_id: fy4, as_on_date: '2028-03-31' });
        assert.equal(tb4.body.data.totals.has_opening_difference, false);
        assert.equal(tb4.body.data.totals.total_opening_debit, '16000.00', '7500 Cash + 7000 Stock + 1500 Accumulated Loss DR');
        assert.equal(tb4.body.data.totals.total_opening_credit, '16000.00', '16000 Share Capital CR');
        const bs4 = await callCtrl(getBalanceSheet, {}, { financial_year_id: fy4, as_on_date: '2028-03-31' });
        assert.equal(bs4.body.data.summary.total_assets, '14500.00');
        assert.equal(bs4.body.data.summary.total_liabilities, '14500.00');
        assert.equal(bs4.body.data.summary.difference, '0.00');

        // Verify Read-Only Guarantee: report calls wrote 0 rows into ledger_opening_balances / vouchers
        const lobCount = await client.query(`SELECT COUNT(DISTINCT financial_year_id)::int AS c FROM ledger_opening_balances WHERE company_id=$1`, [companyId]);
        assert.equal(lobCount.rows[0].c, 1, 'Live reports must calculate FY2/FY3/FY4 dynamically without writing snapshot rows');

        // Explicit Carry-Forward Master Snapshot in FY4: must NOT double-count FY1-FY3 P&L or old base openings!
        const fy4CarryXml = `<ENVELOPE>
  <HEADER><TALLYREQUEST>Import Data</TALLYREQUEST></HEADER>
  <BODY><IMPORTDATA><REQUESTDESC><REPORTNAME>Master Data</REPORTNAME></REQUESTDESC><REQUESTDATA>
    <TALLYMESSAGE>
      <LEDGER NAME="CF Cash"><PARENT>Cash-in-Hand</PARENT><STARTINGFROM>20270401</STARTINGFROM><OPENINGBALANCE>-7500.00</OPENINGBALANCE></LEDGER>
      <LEDGER NAME="CF Inventory"><PARENT>Stock-in-hand</PARENT><STARTINGFROM>20270401</STARTINGFROM><OPENINGBALANCE>-7000.00</OPENINGBALANCE></LEDGER>
      <LEDGER NAME="CF Historical Expense"><PARENT>Indirect Expenses</PARENT><STARTINGFROM>20270401</STARTINGFROM><OPENINGBALANCE>0.00</OPENINGBALANCE></LEDGER>
      <LEDGER NAME="CF Capital"><PARENT>Capital Account</PARENT><STARTINGFROM>20270401</STARTINGFROM><OPENINGBALANCE>16000.00</OPENINGBALANCE></LEDGER>
      <LEDGER NAME="Profit &amp; Loss A/c"><PARENT>Primary</PARENT><STARTINGFROM>20270401</STARTINGFROM><OPENINGBALANCE>-1500.00</OPENINGBALANCE></LEDGER>
    </TALLYMESSAGE>
  </REQUESTDATA></IMPORTDATA></BODY>
</ENVELOPE>`;
        await executeTallyXmlImport(client, companyId, null, {
            xmlContent: fy4CarryXml, fileName: 'cf_fy4_explicit.xml', moduleType: 'MASTER_DATA', branchId, updateExistingLedgerOpening: true
        });
        const tb4Explicit = await callCtrl(getTrialBalance, {}, { financial_year_id: fy4, as_on_date: '2028-03-31' });
        assert.equal(tb4Explicit.body.data.totals.has_opening_difference, false);
        assert.equal(tb4Explicit.body.data.totals.total_opening_debit, '16000.00', 'Must not double-count FY1-FY3 P&L when FY4 has explicit carry-forward snapshot');
        assert.equal(tb4Explicit.body.data.totals.total_opening_credit, '16000.00');
        const bs4Explicit = await callCtrl(getBalanceSheet, {}, { financial_year_id: fy4, as_on_date: '2028-03-31' });
        assert.equal(bs4Explicit.body.data.summary.total_assets, '14500.00');
        assert.equal(bs4Explicit.body.data.summary.total_liabilities, '14500.00');
        assert.equal(bs4Explicit.body.data.summary.difference, '0.00');
    });
});

test.after(async () => {
    await pool.end();
});
