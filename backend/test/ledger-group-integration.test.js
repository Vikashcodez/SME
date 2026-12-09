import test from 'node:test';
import assert from 'node:assert/strict';
import pool from '../src/config/database.js';
import { initAccountingSchema } from '../src/config/accounting_schema.js';
import {
    ensurePredefinedSystemLedgers,
    enrichLedgersWithAncestry,
    resolveFilterGroupIds,
    validateAndPrepareLedgerInput,
    validateVoucherLedgersForPosting,
    generateLedgerMigrationAssessment
} from '../src/services/LedgerService.js';
import { ensurePredefinedTallyGroups, recordAccountingAudit } from '../src/services/AccountGroupService.js';
import {
    createLedger,
    updateLedger,
    deleteLedger,
    getLedgers,
    getBankAccounts,
    previewLedgerAlterImpact,
    getLedgerMigrationAssessment
} from '../src/controllers/Accounting.Controller.js';

const mockReqRes = ({ body = {}, params = {}, query = {}, user = { company_id: 1, role: 'admin', employee_id: null } } = {}) => {
    const req = { body, params, query, user, scopeCompanyId: user?.company_id || 1, ip: '127.0.0.1' };
    const res = {
        statusCode: 200,
        payload: null,
        status(code) { this.statusCode = code; return this; },
        json(data) { this.payload = data; return this; }
    };
    return { req, res };
};

test('Stage 5: Schema, System Ledgers (Cash & Reserved P&L), and DB Routine-Posting Block', async () => {
    await initAccountingSchema(pool);

    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        // Re-running ensurePredefinedSystemLedgers on existing Company 1 must remain strictly idempotent
        const firstRun = await ensurePredefinedSystemLedgers(client, 1);
        const secondRun = await ensurePredefinedSystemLedgers(client, 1);

        assert.equal(Number(firstRun.cashLedger.ledger_id), Number(secondRun.cashLedger.ledger_id));
        assert.equal(Number(firstRun.pnlLedger.ledger_id), Number(secondRun.pnlLedger.ledger_id));
        assert.equal(firstRun.cashLedger.ledger_code, 'LED-CASH-MAIN');
        assert.equal(firstRun.pnlLedger.group_id, null);
        assert.equal(firstRun.pnlLedger.is_reserved_system_account, true);

        // Predefined group count must remain strictly 28 (no extra group created for P&L A/c)
        const grpCount = await client.query(`
            SELECT COUNT(*)::INT AS cnt
            FROM account_groups
            WHERE company_id = 1 AND is_system_group = TRUE AND COALESCE(is_active, TRUE) = TRUE
        `);
        assert.equal(grpCount.rows[0].cnt, 28);

        // Fresh isolated company initializes both Cash (under Cash-in-hand) & Profit & Loss A/c (under Primary)
        const compRes = await client.query(`
            INSERT INTO companies (company_name, company_code, phone_number, email_id)
            VALUES ('Stage5 Sys Ledger Test Co', 'S5SYS_TMP', '9999000501', 's5sys_tmp@test.local')
            RETURNING company_id
        `);
        const newCid = compRes.rows[0].company_id;
        const { groups_by_code } = await ensurePredefinedTallyGroups(client, newCid);
        const sysLedgers = await ensurePredefinedSystemLedgers(client, newCid, groups_by_code);
        assert.equal(sysLedgers.cashLedger.ledger_name, 'Cash');
        assert.equal(Number(sysLedgers.cashLedger.group_id), Number(groups_by_code.CASH_IN_HAND));
        assert.equal(sysLedgers.pnlLedger.ledger_name, 'Profit & Loss A/c');
        assert.equal(sysLedgers.pnlLedger.group_id, null);
        assert.equal(sysLedgers.pnlLedger.is_reserved_system_account, true);

        // Service guard must block routine voucher posting to Profit & Loss A/c
        await assert.rejects(
            () => validateVoucherLedgersForPosting(client, newCid, [sysLedgers.cashLedger.ledger_id, sysLedgers.pnlLedger.ledger_id], 'MANUAL'),
            /Routine voucher posting is prohibited on reserved system ledger/
        );

        // DB trigger guard must ALSO block direct INSERT into voucher_lines against Profit & Loss A/c
        const vtRes = await client.query(`
            INSERT INTO voucher_types (company_id, voucher_type_code, voucher_type_name, base_category, affects_inventory)
            VALUES ($1, 'VCH-JOURNAL', 'Journal', 'JOURNAL', FALSE)
            RETURNING voucher_type_id
        `, [newCid]);
        const fyRes = await client.query(`
            INSERT INTO financial_years (company_id, year_label, start_date, end_date, is_current)
            VALUES ($1, 'FY 2026-27', '2026-04-01', '2027-03-31', TRUE)
            RETURNING financial_year_id
        `, [newCid]);
        const vRes = await client.query(`
            INSERT INTO vouchers (company_id, financial_year_id, voucher_type_id, voucher_number, voucher_date, source_module, is_posted)
            VALUES ($1, $2, $3, 'JRN-S5-001', '2026-05-01', 'MANUAL', FALSE)
            RETURNING voucher_id
        `, [newCid, fyRes.rows[0].financial_year_id, vtRes.rows[0].voucher_type_id]);

        await client.query('SAVEPOINT sp_pnl_trigger');
        await assert.rejects(
            () => client.query(`
                INSERT INTO voucher_lines (voucher_id, line_number, ledger_id, debit_amount, credit_amount)
                VALUES ($1, 1, $2, 100.00, 0)
            `, [vRes.rows[0].voucher_id, sysLedgers.pnlLedger.ledger_id]),
            /Routine voucher posting is prohibited on reserved system ledger/
        );
        await client.query('ROLLBACK TO SAVEPOINT sp_pnl_trigger');

        // Ordinary ledger without group_id must fail DB constraint
        await client.query('SAVEPOINT sp_null_group');
        await assert.rejects(
            () => client.query(`
                INSERT INTO ledgers (company_id, group_id, ledger_name, ledger_code)
                VALUES ($1, NULL, 'Orphan Ledger', 'LED-ORPH-1')
            `, [newCid]),
            /Ordinary ledger|ck_ledgers_ordinary_requires_group|null/i
        );
        await client.query('ROLLBACK TO SAVEPOINT sp_null_group');

        await client.query('ROLLBACK');
    } finally {
        await client.query('ROLLBACK').catch(() => {});
        client.release();
    }
});

test('Stage 5: Dynamic Ancestry Inheritance, Capability Detection, Alteration Impact & Audit Logs', async () => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        const compRes = await client.query(`
            INSERT INTO companies (company_name, company_code, phone_number, email_id)
            VALUES ('Stage5 Ancestry Co', 'S5ANC_TMP', '9999000502', 's5anc_tmp@test.local')
            RETURNING company_id
        `);
        const cid = compRes.rows[0].company_id;
        const { groups_by_code } = await ensurePredefinedTallyGroups(client, cid);
        await ensurePredefinedSystemLedgers(client, cid, groups_by_code);

        // Create 3-level nested subgroup under Sundry Debtors: Sundry Debtors -> Domestic Customers -> South Zone -> Hyderabad Retail
        const g1 = await client.query(`
            INSERT INTO account_groups (company_id, parent_group_id, group_name, group_code, nature)
            VALUES ($1, $2, 'Domestic Customers', 'S5_DOM', 'ASSET') RETURNING group_id
        `, [cid, groups_by_code.SUNDRY_DEBTORS]);
        const g2 = await client.query(`
            INSERT INTO account_groups (company_id, parent_group_id, group_name, group_code, nature)
            VALUES ($1, $2, 'South Zone Debtors', 'S5_SOUTH', 'ASSET') RETURNING group_id
        `, [cid, g1.rows[0].group_id]);
        const g3 = await client.query(`
            INSERT INTO account_groups (company_id, parent_group_id, group_name, group_code, nature)
            VALUES ($1, $2, 'Hyderabad Retail Debtors', 'S5_HYD', 'ASSET') RETURNING group_id
        `, [cid, g2.rows[0].group_id]);

        const nestedDebtorGroupId = g3.rows[0].group_id;

        // Custom subgroup under Bank OD A/c
        const odSub = await client.query(`
            INSERT INTO account_groups (company_id, parent_group_id, group_name, group_code, nature)
            VALUES ($1, $2, 'Working Capital OD Facilities', 'S5_WC_OD', 'LIABILITY') RETURNING group_id
        `, [cid, groups_by_code.BANK_OD]);

        // Prepare ledger under 3-level nested Sundry Debtors subgroup
        const preparedDebtor = await validateAndPrepareLedgerInput(client, cid, {
            group_id: nestedDebtorGroupId,
            ledger_name: 'Deccan Retailers Pvt Ltd',
            alias: 'Deccan',
            opening_balance: 25000,
            opening_balance_type: 'DR',
            maintain_bill_by_bill: true,
            default_credit_period_days: 30,
            credit_limit: 500000
        });
        assert.equal(preparedDebtor.classification.effective_nature, 'ASSET');
        assert.equal(preparedDebtor.classification.primary_group_code, 'CURRENT_ASSETS');
        assert.equal(preparedDebtor.capabilities.is_sundry_debtor, true);
        assert.equal(preparedDebtor.capabilities.supports_bill_by_bill, true);
        assert.equal(preparedDebtor.capabilities.supports_mailing_details, true);

        const debtorIns = await client.query(`
            INSERT INTO ledgers (
                company_id, group_id, ledger_name, alias, ledger_code,
                opening_balance, opening_balance_type, current_balance, current_balance_type,
                maintain_bill_by_bill, default_credit_period_days, credit_limit, tax_type
            ) VALUES ($1, $2, $3, $4, 'LED-DECCAN-01', 25000, 'DR', 25000, 'DR', TRUE, 30, 500000, 'NONE')
            RETURNING *
        `, [cid, nestedDebtorGroupId, 'Deccan Retailers Pvt Ltd', 'Deccan']);
        const debtorLedger = debtorIns.rows[0];

        const [enrichedDebtor] = await enrichLedgersWithAncestry(client, cid, [debtorLedger]);
        assert.equal(enrichedDebtor.effective_nature, 'ASSET');
        assert.equal(enrichedDebtor.capabilities.is_sundry_debtor, true);
        assert.match(enrichedDebtor.hierarchy_path, /Current Assets > Sundry Debtors > Domestic Customers > South Zone Debtors > Hyderabad Retail Debtors/);

        // Descendant filter from SUNDRY_DEBTORS must find ledger inside 3-level nested subgroup
        const debtorGroupFilter = await resolveFilterGroupIds(client, cid, { groupCode: 'SUNDRY_DEBTORS' });
        assert.ok(debtorGroupFilter.includes(Number(nestedDebtorGroupId)));

        // Custom Bank OD subgroup inherits Bank + OD + Loan capabilities
        const preparedOd = await validateAndPrepareLedgerInput(client, cid, {
            group_id: odSub.rows[0].group_id,
            ledger_name: 'SBI Cash Credit OD',
            opening_balance: 100000,
            opening_balance_type: 'CR',
            banking_details: {
                bank_name: 'State Bank of India',
                account_number: '309988776655',
                ifsc_code: 'SBIN0001234',
                account_type: 'OVERDRAFT'
            }
        });
        assert.equal(preparedOd.capabilities.is_bank, true);
        assert.equal(preparedOd.capabilities.is_bank_od, true);
        assert.equal(preparedOd.capabilities.eligible_for_contra, true);
        assert.ok(preparedOd.syncBankAccount);
        assert.equal(preparedOd.syncBankAccount.account_type, 'OVERDRAFT');

        // Incompatible Customer Profile reclassification must be blocked
        await client.query(`
            INSERT INTO customer_profiles (
                company_id, ledger_id, customer_code, trade_name, legal_name,
                billing_address_line1, billing_city, billing_state_code, billing_postal_code,
                shipping_address_line1, shipping_city, shipping_state_code, shipping_postal_code
            ) VALUES (
                $1, $2, 'CUST-DECCAN', 'Deccan Retailers', 'Deccan Retailers Pvt Ltd',
                '101 MG Road', 'Hyderabad', '36', '500001',
                '101 MG Road', 'Hyderabad', '36', '500001'
            )
        `, [cid, debtorLedger.ledger_id]);
        await assert.rejects(
            () => validateAndPrepareLedgerInput(client, cid, { group_id: groups_by_code.INDIRECT_EXPENSES }, debtorLedger),
            /linked to a Customer Profile/
        );

        // Alteration impact detection when posted voucher exists
        const vt = await client.query(`
            INSERT INTO voucher_types (company_id, voucher_type_code, voucher_type_name, base_category, affects_inventory)
            VALUES ($1, 'VCH-JOURNAL', 'Journal', 'JOURNAL', FALSE) RETURNING voucher_type_id
        `, [cid]);
        const fy = await client.query(`
            INSERT INTO financial_years (company_id, year_label, start_date, end_date, is_current)
            VALUES ($1, 'FY 2026-27', '2026-04-01', '2027-03-31', TRUE) RETURNING financial_year_id
        `, [cid]);
        const expLedger = await client.query(`
            INSERT INTO ledgers (company_id, group_id, ledger_name, ledger_code)
            VALUES ($1, $2, 'Courier Charges', 'LED-COUR-1') RETURNING *
        `, [cid, groups_by_code.INDIRECT_EXPENSES]);
        const vch = await client.query(`
            INSERT INTO vouchers (company_id, financial_year_id, voucher_type_id, voucher_number, voucher_date, is_posted)
            VALUES ($1, $2, $3, 'JRN-S5-002', '2026-06-01', TRUE) RETURNING voucher_id
        `, [cid, fy.rows[0].financial_year_id, vt.rows[0].voucher_type_id]);
        await client.query(`
            INSERT INTO voucher_lines (voucher_id, line_number, ledger_id, debit_amount, credit_amount)
            VALUES ($1, 1, $2, 500, 0), ($1, 2, $3, 0, 500)
        `, [vch.rows[0].voucher_id, expLedger.rows[0].ledger_id, debtorLedger.ledger_id]);

        const expImpact = await validateAndPrepareLedgerInput(
            client,
            cid,
            { group_id: groups_by_code.FIXED_ASSETS },
            expLedger.rows[0]
        );
        assert.equal(expImpact.impact.nature_changed, true);
        assert.equal(expImpact.impact.report_changed, true);
        assert.equal(expImpact.impact.requires_confirmation, true);
        assert.equal(expImpact.impact.voucher_count, 1);

        await client.query('ROLLBACK');
    } finally {
        await client.query('ROLLBACK').catch(() => {});
        client.release();
    }
});

test('Stage 5: Controller End-to-End CRUD, Ancestry Bank/Ledger Queries, & Company 1 Migration Assessment', async () => {
    const tempCode = `LED-S5CTRL-${Date.now()}`;
    let createdLedgerId = null;

    // 1. Read-only migration assessment on Live Company 1 (must return all ledgers cleanly without modifying them)
    const assessReq = mockReqRes({ query: { company_id: 1 } });
    await getLedgerMigrationAssessment(assessReq.req, assessReq.res);
    assert.equal(assessReq.res.statusCode, 200);
    assert.equal(assessReq.res.payload.success, true);
    const assessment = assessReq.res.payload.data;
    assert.ok(assessment.total_ledgers >= 315);
    assert.equal(
        assessment.high_confidence + assessment.medium_confidence + assessment.low_confidence,
        assessment.total_ledgers
    );
    const pnlAssess = assessment.items.find((i) => i.proposed_system_group_code === 'PRIMARY');
    assert.ok(pnlAssess, 'Reserved Profit & Loss A/c should be included under Primary');

    // 2. Controller Create -> Update -> Impact Preview -> Audit -> Delete lifecycle on Company 1 (cleaned up at end)
    const expGrpRes = await pool.query(
        `SELECT group_id FROM account_groups WHERE company_id = 1 AND system_group_code = 'INDIRECT_EXPENSES' LIMIT 1`
    );
    const dirExpGrpRes = await pool.query(
        `SELECT group_id FROM account_groups WHERE company_id = 1 AND system_group_code = 'DIRECT_EXPENSES' LIMIT 1`
    );

    try {
        const createCall = mockReqRes({
            body: {
                company_id: 1,
                group_id: expGrpRes.rows[0].group_id,
                ledger_name: `Stage5 Verify Ledger ${Date.now()}`,
                alias: 'S5ALIAS',
                ledger_code: tempCode,
                opening_balance: 1500,
                opening_balance_type: 'DR',
                is_cost_centres_applicable: true
            }
        });
        await createLedger(createCall.req, createCall.res);
        assert.equal(createCall.res.statusCode, 201);
        createdLedgerId = createCall.res.payload.data.ledger_id;
        assert.equal(createCall.res.payload.data.effective_nature, 'EXPENSE');
        assert.equal(createCall.res.payload.data.capabilities.supports_cost_centres, true);

        // Alter preview before update
        const prevCall = mockReqRes({
            params: { ledger_id: createdLedgerId },
            body: { company_id: 1, group_id: dirExpGrpRes.rows[0].group_id }
        });
        await previewLedgerAlterImpact(prevCall.req, prevCall.res);
        assert.equal(prevCall.res.statusCode, 200);
        assert.equal(prevCall.res.payload.data.gross_profit_changed, true);

        // Update group to Direct Expenses
        const updCall = mockReqRes({
            params: { ledger_id: createdLedgerId },
            body: { company_id: 1, group_id: dirExpGrpRes.rows[0].group_id }
        });
        await updateLedger(updCall.req, updCall.res);
        assert.equal(updCall.res.statusCode, 200);
        assert.equal(updCall.res.payload.data.affects_gross_profit, true);

        // Ancestry-aware getLedgers query
        const listCall = mockReqRes({ query: { company_id: 1, group_code: 'DIRECT_EXPENSES', search: 'S5ALIAS' } });
        await getLedgers(listCall.req, listCall.res);
        assert.equal(listCall.res.statusCode, 200);
        assert.ok(listCall.res.payload.data.some((r) => Number(r.ledger_id) === Number(createdLedgerId)));

        // Ancestry-aware getBankAccounts returns success
        const bankCall = mockReqRes({ query: { company_id: 1 } });
        await getBankAccounts(bankCall.req, bankCall.res);
        assert.equal(bankCall.res.statusCode, 200);
        assert.equal(bankCall.res.payload.success, true);

        // Verify reserved Profit & Loss A/c cannot be deleted via controller
        const pnlDelCall = mockReqRes({ params: { ledger_id: pnlAssess.ledger_id }, query: { company_id: 1 } });
        await deleteLedger(pnlDelCall.req, pnlDelCall.res);
        assert.equal(pnlDelCall.res.statusCode, 400);

        // Clean up temporary ledger via deleteLedger
        const delCall = mockReqRes({ params: { ledger_id: createdLedgerId }, query: { company_id: 1 } });
        await deleteLedger(delCall.req, delCall.res);
        assert.equal(delCall.res.statusCode, 200);
        createdLedgerId = null;

        // Clean up test audit rows created for tempCode
        await pool.query(`DELETE FROM accounting_audit_logs WHERE company_id = 1 AND entity_name = 'ledgers' AND (post_state->>'ledger_code' = $1 OR pre_state->>'ledger_code' = $1)`, [tempCode]);
    } finally {
        if (createdLedgerId) {
            await pool.query(`DELETE FROM ledgers WHERE ledger_id = $1`, [createdLedgerId]);
            await pool.query(`DELETE FROM accounting_audit_logs WHERE company_id = 1 AND entity_name = 'ledgers' AND entity_id = $1`, [createdLedgerId]);
        }
    }
});

test.after(async () => {
    await pool.end();
});
