import test from 'node:test';
import assert from 'node:assert/strict';
import pool from '../src/config/database.js';
import { initAccountingSchema } from '../src/config/accounting_schema.js';
import { ensurePredefinedTallyGroups } from '../src/services/AccountGroupService.js';
import { ensurePredefinedSystemLedgers } from '../src/services/LedgerService.js';
import {
    computeSignedLedgerBalance,
    getCompanyLedgerBalances,
    getRecursiveGroupBalances,
    recalculateLedgerBalanceCentral,
    applyLedgerDeltaCentral,
    reconcileCompanyLedgerBalances
} from '../src/services/AccountingBalanceService.js';
import {
    getCentralizedLedgerBalances,
    getCentralizedGroupBalances,
    reconcileLedgerBalances
} from '../src/controllers/Accounting.Controller.js';

const mockReqRes = ({ body = {}, query = {}, user = { company_id: 1, role: 'admin' } } = {}) => {
    const req = { body, query, user, scopeCompanyId: user?.company_id || 1, ip: '127.0.0.1' };
    const res = {
        statusCode: 200,
        payload: null,
        status(code) { this.statusCode = code; return this; },
        json(data) { this.payload = data; return this; }
    };
    return { req, res };
};

test('Stage 7: Signed Balance Formula & Opposite Balance Preservation (No Bank/Cash DR Masking)', () => {
    // 1. Standard Debtor with advance credit
    const custCredit = computeSignedLedgerBalance({
        openingBalance: 1000,
        openingBalanceType: 'DR',
        priorDebit: 0,
        priorCredit: 2500,
        periodDebit: 500,
        periodCredit: 0,
        effectiveNature: 'ASSET',
        capabilities: { is_sundry_debtor: true }
    });
    assert.equal(custCredit.signed_opening, -1500);
    assert.equal(custCredit.opening_debit, 0);
    assert.equal(custCredit.opening_credit, 1500);
    assert.equal(custCredit.signed_closing, -1000);
    assert.equal(custCredit.closing_balance, 1000);
    assert.equal(custCredit.closing_balance_type, 'CR');
    assert.equal(custCredit.is_opposite_balance, true);
    assert.equal(custCredit.opposite_classification, 'CUSTOMER_CREDIT_BALANCE');
    assert.equal(custCredit.requires_investigation, false);

    // 2. Supplier with advance paid (debit balance)
    const vendDebit = computeSignedLedgerBalance({
        openingBalance: 5000,
        openingBalanceType: 'CR',
        periodDebit: 8000,
        periodCredit: 0,
        effectiveNature: 'LIABILITY',
        capabilities: { is_sundry_creditor: true }
    });
    assert.equal(vendDebit.closing_balance, 3000);
    assert.equal(vendDebit.closing_balance_type, 'DR');
    assert.equal(vendDebit.opposite_classification, 'SUPPLIER_DEBIT_BALANCE');

    // 3. Overdrawn regular Bank account preserves CR sign (not masked to DR)
    const bankOd = computeSignedLedgerBalance({
        openingBalance: 10000,
        openingBalanceType: 'DR',
        periodDebit: 0,
        periodCredit: 14500,
        effectiveNature: 'ASSET',
        capabilities: { is_bank: true, is_bank_od: false }
    });
    assert.equal(bankOd.closing_balance, 4500);
    assert.equal(bankOd.closing_balance_type, 'CR');
    assert.equal(bankOd.opposite_classification, 'BANK_OVERDRAFT_BALANCE');

    // 4. Negative Cash balance preserved as CR & flagged for investigation
    const negCash = computeSignedLedgerBalance({
        openingBalance: 500,
        openingBalanceType: 'DR',
        periodDebit: 0,
        periodCredit: 900,
        effectiveNature: 'ASSET',
        capabilities: { is_cash: true }
    });
    assert.equal(negCash.closing_balance, 400);
    assert.equal(negCash.closing_balance_type, 'CR');
    assert.equal(negCash.opposite_classification, 'NEGATIVE_CASH_INVESTIGATION');
    assert.equal(negCash.requires_investigation, true);
});

test('Stage 7: Recursive Hierarchy, Multi-FY Carry-Forward vs Nominal Boundary, Cost Centre, Draft/Cancel Exclusion', async () => {
    await initAccountingSchema(pool);

    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        const compRes = await client.query(`
            INSERT INTO companies (company_name, company_code, phone_number, email_id)
            VALUES ('Stage7 Balance Co', 'S7BAL_TMP', '9999000701', 's7bal_tmp@test.local')
            RETURNING company_id
        `);
        const cid = compRes.rows[0].company_id;
        const { groups_by_code } = await ensurePredefinedTallyGroups(client, cid);
        const sysLedgers = await ensurePredefinedSystemLedgers(client, cid, groups_by_code);

        // Two branches & a cost centre
        const br1 = await client.query(`
            INSERT INTO branches (company_id, branch_name, branch_code, phone_number, email_id)
            VALUES ($1, 'Head Office', 'S7HO_TMP', '9999000702', 's7ho_tmp@test.local') RETURNING branch_id
        `, [cid]);
        const ccCat = await client.query(`
            INSERT INTO cost_categories (company_id, category_name)
            VALUES ($1, 'Department') RETURNING cost_category_id
        `, [cid]);
        const ccSales = await client.query(`
            INSERT INTO cost_centres (company_id, cost_category_id, cost_centre_name, cost_centre_code)
            VALUES ($1, $2, 'Sales Ops', 'CC-SLS') RETURNING cost_centre_id
        `, [cid, ccCat.rows[0].cost_category_id]);

        // Two Financial Years: FY 2025-26 & FY 2026-27
        const fyPrev = await client.query(`
            INSERT INTO financial_years (company_id, year_label, start_date, end_date, is_current, is_closed)
            VALUES ($1, 'FY 2025-26', '2025-04-01', '2026-03-31', FALSE, TRUE) RETURNING financial_year_id
        `, [cid]);
        const fyCurr = await client.query(`
            INSERT INTO financial_years (company_id, year_label, start_date, end_date, is_current, is_closed)
            VALUES ($1, 'FY 2026-27', '2026-04-01', '2027-03-31', TRUE, FALSE) RETURNING financial_year_id
        `, [cid]);
        const vtJrn = await client.query(`
            INSERT INTO voucher_types (company_id, voucher_type_code, voucher_type_name, base_category, affects_inventory)
            VALUES ($1, 'VCH-JOURNAL', 'Journal', 'JOURNAL', FALSE) RETURNING voucher_type_id
        `, [cid]);

        // Direct ledger under Sundry Debtors + Nested subgroup under Sundry Debtors
        const custSub = await client.query(`
            INSERT INTO account_groups (company_id, parent_group_id, group_name, group_code, nature)
            VALUES ($1, $2, 'Key Accounts', 'S7_KEY', 'ASSET') RETURNING group_id
        `, [cid, groups_by_code.SUNDRY_DEBTORS]);

        const directDebtor = await client.query(`
            INSERT INTO ledgers (company_id, group_id, ledger_name, ledger_code, opening_balance, opening_balance_type)
            VALUES ($1, $2, 'Direct Debtor', 'S7-DR-1', 1000, 'DR') RETURNING ledger_id
        `, [cid, groups_by_code.SUNDRY_DEBTORS]);
        const nestedDebtor = await client.query(`
            INSERT INTO ledgers (company_id, group_id, ledger_name, ledger_code, opening_balance, opening_balance_type)
            VALUES ($1, $2, 'Nested Debtor', 'S7-DR-2', 2000, 'DR') RETURNING ledger_id
        `, [cid, custSub.rows[0].group_id]);
        const salesLedger = await client.query(`
            INSERT INTO ledgers (company_id, group_id, ledger_name, ledger_code)
            VALUES ($1, $2, 'Domestic Sales', 'S7-SAL-1') RETURNING ledger_id
        `, [cid, groups_by_code.SALES_ACCOUNTS]);
        const capitalLedger = await client.query(`
            INSERT INTO ledgers (company_id, group_id, ledger_name, ledger_code, opening_balance, opening_balance_type)
            VALUES ($1, $2, 'Share Capital', 'S7-CAP-1', 3000, 'CR') RETURNING ledger_id
        `, [cid, groups_by_code.CAPITAL_ACCOUNT]);

        // FY 2025-26 posted transaction: Direct Debtor DR 4000 / Domestic Sales CR 4000
        const v1 = await client.query(`
            INSERT INTO vouchers (company_id, branch_id, financial_year_id, voucher_type_id, voucher_number, voucher_date, is_posted)
            VALUES ($1, $2, $3, $4, 'S7-25-01', '2026-02-15', TRUE) RETURNING voucher_id
        `, [cid, br1.rows[0].branch_id, fyPrev.rows[0].financial_year_id, vtJrn.rows[0].voucher_type_id]);
        await client.query(`
            INSERT INTO voucher_lines (voucher_id, line_number, ledger_id, debit_amount, credit_amount)
            VALUES ($1, 1, $2, 4000, 0), ($1, 2, $3, 0, 4000)
        `, [v1.rows[0].voucher_id, directDebtor.rows[0].ledger_id, salesLedger.rows[0].ledger_id]);

        // FY 2026-27 Q1 posted transaction (April): Nested Debtor DR 1500 / Domestic Sales CR 1500 (allocated to CC)
        const v2 = await client.query(`
            INSERT INTO vouchers (company_id, branch_id, financial_year_id, voucher_type_id, voucher_number, voucher_date, is_posted)
            VALUES ($1, $2, $3, $4, 'S7-26-01', '2026-04-20', TRUE) RETURNING voucher_id
        `, [cid, br1.rows[0].branch_id, fyCurr.rows[0].financial_year_id, vtJrn.rows[0].voucher_type_id]);
        const v2Lines = await client.query(`
            INSERT INTO voucher_lines (voucher_id, line_number, ledger_id, debit_amount, credit_amount)
            VALUES ($1, 1, $2, 1500, 0), ($1, 2, $3, 0, 1500) RETURNING line_id, ledger_id
        `, [v2.rows[0].voucher_id, nestedDebtor.rows[0].ledger_id, salesLedger.rows[0].ledger_id]);
        for (const lRow of v2Lines.rows) {
            await client.query(`
                INSERT INTO voucher_line_cost_allocations (voucher_line_id, cost_centre_id, allocated_amount)
                VALUES ($1, $2, 1500)
            `, [lRow.line_id, ccSales.rows[0].cost_centre_id]);
        }

        // FY 2026-27 Q2 posted Cash overdraft test: Cash CR 250 against Direct Debtor DR 250
        const v3 = await client.query(`
            INSERT INTO vouchers (company_id, branch_id, financial_year_id, voucher_type_id, voucher_number, voucher_date, is_posted)
            VALUES ($1, $2, $3, $4, 'S7-26-02', '2026-07-10', TRUE) RETURNING voucher_id
        `, [cid, br1.rows[0].branch_id, fyCurr.rows[0].financial_year_id, vtJrn.rows[0].voucher_type_id]);
        await client.query(`
            INSERT INTO voucher_lines (voucher_id, line_number, ledger_id, debit_amount, credit_amount)
            VALUES ($1, 1, $2, 250, 0), ($1, 2, $3, 0, 250)
        `, [v3.rows[0].voucher_id, directDebtor.rows[0].ledger_id, sysLedgers.cashLedger.ledger_id]);

        // Unposted Draft & Cancelled vouchers MUST be ignored cleanly
        const vDraft = await client.query(`
            INSERT INTO vouchers (company_id, branch_id, financial_year_id, voucher_type_id, voucher_number, voucher_date, is_posted)
            VALUES ($1, $2, $3, $4, 'S7-DRAFT-1', '2026-07-15', FALSE) RETURNING voucher_id
        `, [cid, br1.rows[0].branch_id, fyCurr.rows[0].financial_year_id, vtJrn.rows[0].voucher_type_id]);
        await client.query(`
            INSERT INTO voucher_lines (voucher_id, line_number, ledger_id, debit_amount, credit_amount)
            VALUES ($1, 1, $2, 9999, 0), ($1, 2, $3, 0, 9999)
        `, [vDraft.rows[0].voucher_id, capitalLedger.rows[0].ledger_id, salesLedger.rows[0].ledger_id]);

        const vCancel = await client.query(`
            INSERT INTO vouchers (company_id, branch_id, financial_year_id, voucher_type_id, voucher_number, voucher_date, is_posted, is_cancelled)
            VALUES ($1, $2, $3, $4, 'S7-CANC-1', '2026-07-16', FALSE, TRUE) RETURNING voucher_id
        `, [cid, br1.rows[0].branch_id, fyCurr.rows[0].financial_year_id, vtJrn.rows[0].voucher_type_id]);
        await client.query(`
            INSERT INTO voucher_lines (voucher_id, line_number, ledger_id, debit_amount, credit_amount)
            VALUES ($1, 1, $2, 8888, 0), ($1, 2, $3, 0, 8888)
        `, [vCancel.rows[0].voucher_id, capitalLedger.rows[0].ledger_id, salesLedger.rows[0].ledger_id]);

        // Query Q2 of FY 2026-27 (2026-07-01 .. 2026-09-30):
        // - Direct Debtor (Permanent Asset): Opening = base 1000 + FY25 4000 = 5000 DR; Period = 250 DR; Closing = 5250 DR
        // - Nested Debtor (Permanent Asset): Opening = base 2000 + FY26 Q1 1500 = 3500 DR; Period = 0; Closing = 3500 DR
        // - Domestic Sales (Nominal Income): FY start 2026-04-01 -> FY25 4000 is excluded from FY26-27; prior in FY26 Q1 = 1500 CR; Period Q2 = 0; Closing = 1500 CR
        // - Cash (0 op - 250 cr = -250 CR): Negative Cash flagged for investigation!
        const q2 = await getCompanyLedgerBalances(client, cid, {
            financialYearId: fyCurr.rows[0].financial_year_id,
            fromDate: '2026-07-01',
            toDate: '2026-09-30'
        });
        const byId = new Map(q2.ledgers.map((l) => [Number(l.ledger_id), l]));

        const d1 = byId.get(Number(directDebtor.rows[0].ledger_id));
        assert.equal(d1.opening_balance, 5000);
        assert.equal(d1.period_debit, 250);
        assert.equal(d1.closing_balance, 5250);

        const d2 = byId.get(Number(nestedDebtor.rows[0].ledger_id));
        assert.equal(d2.opening_balance, 3500);
        assert.equal(d2.closing_balance, 3500);

        const sal = byId.get(Number(salesLedger.rows[0].ledger_id));
        assert.equal(sal.opening_balance, 1500);
        assert.equal(sal.opening_balance_type, 'CR');
        assert.equal(sal.closing_balance, 1500);
        assert.equal(sal.closing_balance_type, 'CR');

        const cashRow = byId.get(Number(sysLedgers.cashLedger.ledger_id));
        assert.equal(cashRow.closing_balance, 250);
        assert.equal(cashRow.closing_balance_type, 'CR');
        assert.equal(cashRow.requires_investigation, true);

        // Recursive Group Aggregation Check (Sundry Debtors = direct 5250 + nested 3500 = 8750; Current Assets = Debtors 8750 - Cash 250 = 8500 net)
        const grpTree = await getRecursiveGroupBalances(client, cid, {
            financialYearId: fyCurr.rows[0].financial_year_id,
            toDate: '2026-09-30'
        });
        const debtorsGroup = grpTree.groups.find((g) => g.system_group_code === 'SUNDRY_DEBTORS');
        const caGroup = grpTree.groups.find((g) => g.system_group_code === 'CURRENT_ASSETS');
        assert.equal(debtorsGroup.direct_ledger_count, 1);
        assert.equal(debtorsGroup.recursive_ledger_count, 2);
        assert.equal(debtorsGroup.closing_debit, '8750.00');
        assert.equal(caGroup.closing_debit, '8750.00');
        assert.equal(caGroup.closing_credit, '250.00');
        assert.equal(caGroup.net_closing_balance, '8500.00');
        assert.equal(caGroup.anomaly_count, 1);

        // Cost centre filter returns strictly v2's 1500 activity
        const ccFiltered = await getCompanyLedgerBalances(client, cid, {
            financialYearId: fyCurr.rows[0].financial_year_id,
            costCentreId: ccSales.rows[0].cost_centre_id
        });
        const ccNested = ccFiltered.ledgers.find((l) => Number(l.ledger_id) === Number(nestedDebtor.rows[0].ledger_id));
        assert.equal(ccNested.period_debit, 1500);

        // Central recalculate & applyDelta preserve CR Cash balance instead of Math.abs masking
        const recCash = await recalculateLedgerBalanceCentral(client, sysLedgers.cashLedger.ledger_id, cid);
        assert.equal(recCash.current_balance, 250);
        assert.equal(recCash.current_balance_type, 'CR');

        const deltaCash = await applyLedgerDeltaCentral(client, cid, sysLedgers.cashLedger.ledger_id, 100, 0);
        assert.equal(deltaCash.current_balance, 150);
        assert.equal(deltaCash.current_balance_type, 'CR');

        await client.query('ROLLBACK');
    } finally {
        await client.query('ROLLBACK').catch(() => {});
        client.release();
    }
});

test('Stage 7: Live Company 1 Controllers & Read-Only Reconciliation Audit', async () => {
    const ledCall = mockReqRes({ query: { company_id: 1 } });
    await getCentralizedLedgerBalances(ledCall.req, ledCall.res);
    assert.equal(ledCall.res.statusCode, 200);
    assert.ok(ledCall.res.payload.data.ledgers.length >= 316);

    const grpCall = mockReqRes({ query: { company_id: 1 } });
    await getCentralizedGroupBalances(grpCall.req, grpCall.res);
    assert.equal(grpCall.res.statusCode, 200);
    assert.ok(grpCall.res.payload.data.groups.length >= 28);
    assert.ok(grpCall.res.payload.data.grand_totals);

    // Read-only reconciliation (repair: false preserves live DB state)
    const recCall = mockReqRes({ body: { company_id: 1, repair: false } });
    await reconcileLedgerBalances(recCall.req, recCall.res);
    assert.equal(recCall.res.statusCode, 200);
    assert.ok(recCall.res.payload.data.total_ledgers_checked >= 316);
});

test.after(async () => {
    await pool.end();
});
