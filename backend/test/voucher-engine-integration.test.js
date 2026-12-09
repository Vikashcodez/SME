import test from 'node:test';
import assert from 'node:assert/strict';
import pool from '../src/config/database.js';
import { initAccountingSchema } from '../src/config/accounting_schema.js';
import { ensurePredefinedTallyGroups } from '../src/services/AccountGroupService.js';
import { ensurePredefinedSystemLedgers } from '../src/services/LedgerService.js';
import {
    getEligibleLedgersForVoucher,
    validateVoucherPayload
} from '../src/services/VoucherService.js';
import {
    getEligibleVoucherLedgers,
    createVoucher,
    getVoucherById,
    updateVoucher,
    postVoucherDraft,
    cancelVoucher,
    reverseVoucher
} from '../src/controllers/Accounting.Controller.js';

const mockReqRes = ({ body = {}, params = {}, query = {}, headers = {}, user = { company_id: 1, role: 'admin', employee_id: null } } = {}) => {
    const req = { body, params, query, headers, user, scopeCompanyId: user?.company_id || 1, ip: '127.0.0.1' };
    const res = {
        statusCode: 200,
        payload: null,
        status(code) { this.statusCode = code; return this; },
        json(data) { this.payload = data; return this; }
    };
    return { req, res };
};

test('Stage 6: Centralized Voucher Service Eligibility, Exact Decimal Balance & Reserved P&L Protection', async () => {
    await initAccountingSchema(pool);

    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        const compRes = await client.query(`
            INSERT INTO companies (company_name, company_code, phone_number, email_id)
            VALUES ('Stage6 Voucher Co', 'S6VCH_TMP', '9999000601', 's6vch_tmp@test.local')
            RETURNING company_id
        `);
        const cid = compRes.rows[0].company_id;
        const { groups_by_code } = await ensurePredefinedTallyGroups(client, cid);
        const sysLedgers = await ensurePredefinedSystemLedgers(client, cid, groups_by_code);

        // Nested custom subgroups under Bank Accounts, Sundry Debtors, Sundry Creditors, Indirect Expenses, Sales Accounts
        const bankSub = await client.query(`
            INSERT INTO account_groups (company_id, parent_group_id, group_name, group_code, nature)
            VALUES ($1, $2, 'Regional Treasury Banks', 'S6_TREAS', 'ASSET') RETURNING group_id
        `, [cid, groups_by_code.BANK_ACCOUNTS]);
        const custSub = await client.query(`
            INSERT INTO account_groups (company_id, parent_group_id, group_name, group_code, nature)
            VALUES ($1, $2, 'Export Debtors', 'S6_EXP_DR', 'ASSET') RETURNING group_id
        `, [cid, groups_by_code.SUNDRY_DEBTORS]);
        const vendSub = await client.query(`
            INSERT INTO account_groups (company_id, parent_group_id, group_name, group_code, nature)
            VALUES ($1, $2, 'Import Vendors', 'S6_IMP_CR', 'LIABILITY') RETURNING group_id
        `, [cid, groups_by_code.SUNDRY_CREDITORS]);

        const bankL = await client.query(`
            INSERT INTO ledgers (company_id, group_id, ledger_name, ledger_code)
            VALUES ($1, $2, 'Treasury Axis Bank', 'S6-BANK-1') RETURNING ledger_id
        `, [cid, bankSub.rows[0].group_id]);
        const odL = await client.query(`
            INSERT INTO ledgers (company_id, group_id, ledger_name, ledger_code)
            VALUES ($1, $2, 'SBI OD Account', 'S6-OD-1') RETURNING ledger_id
        `, [cid, groups_by_code.BANK_OD]);
        const debtorL = await client.query(`
            INSERT INTO ledgers (company_id, group_id, ledger_name, ledger_code)
            VALUES ($1, $2, 'Global Buyers Ltd', 'S6-CUST-1') RETURNING ledger_id
        `, [cid, custSub.rows[0].group_id]);
        const creditorL = await client.query(`
            INSERT INTO ledgers (company_id, group_id, ledger_name, ledger_code)
            VALUES ($1, $2, 'Euro Parts GmbH', 'S6-VEND-1') RETURNING ledger_id
        `, [cid, vendSub.rows[0].group_id]);
        const salesL = await client.query(`
            INSERT INTO ledgers (company_id, group_id, ledger_name, ledger_code)
            VALUES ($1, $2, 'Export Sales', 'S6-SAL-1') RETURNING ledger_id
        `, [cid, groups_by_code.SALES_ACCOUNTS]);
        const expL = await client.query(`
            INSERT INTO ledgers (company_id, group_id, ledger_name, ledger_code)
            VALUES ($1, $2, 'Warehouse Electricity', 'S6-EXP-1') RETURNING ledger_id
        `, [cid, groups_by_code.INDIRECT_EXPENSES]);

        // 1. Eligible Ledgers: CONTRA includes Cash, nested Treasury Bank, Bank OD; excludes Debtor/Sales/P&L
        const contraEligible = await getEligibleLedgersForVoucher(client, cid, { voucherType: 'CONTRA' });
        const contraIds = new Set(contraEligible.map((l) => Number(l.ledger_id)));
        assert.ok(contraIds.has(Number(sysLedgers.cashLedger.ledger_id)));
        assert.ok(contraIds.has(Number(bankL.rows[0].ledger_id)));
        assert.ok(contraIds.has(Number(odL.rows[0].ledger_id)));
        assert.ok(!contraIds.has(Number(debtorL.rows[0].ledger_id)));
        assert.ok(!contraIds.has(Number(salesL.rows[0].ledger_id)));
        assert.ok(!contraIds.has(Number(sysLedgers.pnlLedger.ledger_id)));

        // 2. CONTRA validation: valid Cash -> nested Bank works; Expense or self-transfer rejected
        await validateVoucherPayload(client, cid, {
            voucherTypeCode: 'CONTRA',
            lines: [
                { ledger_id: bankL.rows[0].ledger_id, debit_amount: 5000, credit_amount: 0 },
                { ledger_id: sysLedgers.cashLedger.ledger_id, debit_amount: 0, credit_amount: 5000 }
            ]
        });

        await assert.rejects(
            () => validateVoucherPayload(client, cid, {
                voucherTypeCode: 'CONTRA',
                lines: [
                    { ledger_id: bankL.rows[0].ledger_id, debit_amount: 500, credit_amount: 0 },
                    { ledger_id: expL.rows[0].ledger_id, debit_amount: 0, credit_amount: 500 }
                ]
            }),
            /not a Cash-in-hand, Bank Account, or Bank OD account/
        );

        await assert.rejects(
            () => validateVoucherPayload(client, cid, {
                voucherTypeCode: 'CONTRA',
                lines: [
                    { ledger_id: bankL.rows[0].ledger_id, debit_amount: 500, credit_amount: 0 },
                    { ledger_id: bankL.rows[0].ledger_id, debit_amount: 0, credit_amount: 500 }
                ]
            }),
            /two distinct Cash or Bank accounts/
        );

        // 3. PAYMENT validation: requires settlement Cash/Bank/OD account; accepts creditor in nested subgroup
        await validateVoucherPayload(client, cid, {
            voucherTypeCode: 'PAYMENT',
            lines: [
                { ledger_id: creditorL.rows[0].ledger_id, debit_amount: 1200.55, credit_amount: 0 },
                { ledger_id: bankL.rows[0].ledger_id, debit_amount: 0, credit_amount: 1200.55 }
            ]
        });

        await assert.rejects(
            () => validateVoucherPayload(client, cid, {
                voucherTypeCode: 'PAYMENT',
                lines: [
                    { ledger_id: creditorL.rows[0].ledger_id, debit_amount: 1000, credit_amount: 0 },
                    { ledger_id: expL.rows[0].ledger_id, debit_amount: 0, credit_amount: 1000 }
                ]
            }),
            /must include at least one Cash-in-hand, Bank Account, or Bank OD/
        );

        // 4. RECEIPT validation: requires settlement Cash/Bank account; accepts debtor in nested subgroup
        await validateVoucherPayload(client, cid, {
            voucherTypeCode: 'RECEIPT',
            lines: [
                { ledger_id: bankL.rows[0].ledger_id, debit_amount: 0.30, credit_amount: 0 },
                { ledger_id: debtorL.rows[0].ledger_id, debit_amount: 0, credit_amount: 0.10 },
                { ledger_id: debtorL.rows[0].ledger_id, debit_amount: 0, credit_amount: 0.20 }
            ]
        });

        // 5. Float drift tolerance: unbalanced 100 vs 99.9999 rejected
        await assert.rejects(
            () => validateVoucherPayload(client, cid, {
                voucherTypeCode: 'JOURNAL',
                lines: [
                    { ledger_id: expL.rows[0].ledger_id, debit_amount: 100, credit_amount: 0 },
                    { ledger_id: creditorL.rows[0].ledger_id, debit_amount: 0, credit_amount: 99.999 }
                ]
            }),
            /Double entry mismatch/
        );

        // 6. JOURNAL permits legitimate adjustments (including opposite-side creditor debit & debtor credit), blocks P&L A/c
        await validateVoucherPayload(client, cid, {
            voucherTypeCode: 'JOURNAL',
            lines: [
                { ledger_id: creditorL.rows[0].ledger_id, debit_amount: 450, credit_amount: 0 },
                { ledger_id: debtorL.rows[0].ledger_id, debit_amount: 0, credit_amount: 450 }
            ]
        });

        await assert.rejects(
            () => validateVoucherPayload(client, cid, {
                voucherTypeCode: 'JOURNAL',
                lines: [
                    { ledger_id: expL.rows[0].ledger_id, debit_amount: 450, credit_amount: 0 },
                    { ledger_id: sysLedgers.pnlLedger.ledger_id, debit_amount: 0, credit_amount: 450 }
                ]
            }),
            /Routine voucher posting is prohibited on reserved system ledger/
        );

        await client.query('ROLLBACK');
    } finally {
        await client.query('ROLLBACK').catch(() => {});
        client.release();
    }
});

test('Stage 6: Voucher Lifecycle (Idempotency, Draft -> Post -> Alter -> CreditNote Ref -> Cancel -> Reverse) rolled back', async () => {
    const client = await pool.connect();
    const originalQuery = pool.query.bind(pool);
    const originalConnect = pool.connect.bind(pool);
    const origClientQuery = client.query.bind(client);

    await origClientQuery('BEGIN');
    pool.query = (sql, params) => origClientQuery(sql, params);
    pool.connect = async () => ({
        query: (sql, params) => {
            const norm = String(sql || '').trim().toUpperCase();
            if (norm === 'BEGIN') return origClientQuery('SAVEPOINT sp_s6_ctrl');
            if (norm === 'COMMIT') return origClientQuery('RELEASE SAVEPOINT sp_s6_ctrl');
            if (norm === 'ROLLBACK') return origClientQuery('ROLLBACK TO SAVEPOINT sp_s6_ctrl');
            return origClientQuery(sql, params);
        },
        release: () => {}
    });

    try {
        // Seed isolated test voucher types & financial year inside rolled-back Company 1 savepoint check or dedicated company
        const fyRes = await origClientQuery(`SELECT to_char(start_date + 1, 'YYYY-MM-DD') AS v_date FROM financial_years WHERE company_id = 1 AND is_current = TRUE LIMIT 1`);
        const vDate = fyRes.rows[0]?.v_date || '2026-04-02';

        const bankRes = await origClientQuery(`
            SELECT l.ledger_id FROM ledgers l
            JOIN account_groups ag ON ag.group_id = l.group_id
            WHERE l.company_id = 1 AND ag.system_group_code = 'BANK_ACCOUNTS' AND l.is_active = TRUE
            LIMIT 1
        `);
        const cashRes = await origClientQuery(`
            SELECT l.ledger_id FROM ledgers l
            WHERE l.company_id = 1 AND l.system_role = 'CASH' LIMIT 1
        `);
        const expRes = await origClientQuery(`
            SELECT l.ledger_id FROM ledgers l
            JOIN account_groups ag ON ag.group_id = l.group_id
            WHERE l.company_id = 1 AND ag.system_group_code = 'INDIRECT_EXPENSES' AND l.is_active = TRUE
            LIMIT 1
        `);
        const bankId = bankRes.rows[0].ledger_id;
        const cashId = cashRes.rows[0].ledger_id;
        const expId = expRes.rows[0].ledger_id;

        // 1. Controller eligible-ledgers endpoint
        const eligCall = mockReqRes({ query: { company_id: 1, voucher_type: 'CONTRA' } });
        await getEligibleVoucherLedgers(eligCall.req, eligCall.res);
        assert.equal(eligCall.res.statusCode, 200);
        assert.ok(eligCall.res.payload.data.every((l) => l.capabilities.eligible_for_contra));

        // 2. Draft voucher creation + post lifecycle
        const idemKey = `S6-IDEM-${Date.now()}`;
        const draftCall = mockReqRes({
            body: {
                company_id: 1,
                voucher_type_code: 'CONTRA',
                voucher_date: vDate,
                narration: 'Stage 6 Draft Cash Withdrawal',
                is_draft: true,
                idempotency_key: idemKey,
                lines: [
                    { ledger_id: cashId, debit_amount: 2000, credit_amount: 0 },
                    { ledger_id: bankId, debit_amount: 0, credit_amount: 2000 }
                ]
            }
        });
        await createVoucher(draftCall.req, draftCall.res);
        assert.equal(draftCall.res.statusCode, 201, `Draft fail: ${JSON.stringify(draftCall.res.payload)}`);
        const draftId = draftCall.res.payload.data.voucher_id;
        assert.equal(draftCall.res.payload.data.is_posted, false);

        // Idempotency replay returns existing voucher without creating a duplicate
        const replayCall = mockReqRes({
            body: {
                company_id: 1,
                voucher_type_code: 'CONTRA',
                voucher_date: vDate,
                idempotency_key: idemKey,
                lines: [
                    { ledger_id: cashId, debit_amount: 2000, credit_amount: 0 },
                    { ledger_id: bankId, debit_amount: 0, credit_amount: 2000 }
                ]
            }
        });
        await createVoucher(replayCall.req, replayCall.res);
        assert.equal(replayCall.res.statusCode, 200);
        assert.equal(replayCall.res.payload.idempotent_replay, true);
        assert.equal(String(replayCall.res.payload.data.voucher_id), String(draftId));

        // Post Draft
        const postCall = mockReqRes({ params: { id: draftId } });
        await postVoucherDraft(postCall.req, postCall.res);
        assert.equal(postCall.res.statusCode, 200);
        assert.equal(postCall.res.payload.data.is_posted, true);

        // Alter posted Journal voucher
        const jrnCall = mockReqRes({
            body: {
                company_id: 1,
                voucher_type_code: 'JOURNAL',
                voucher_date: vDate,
                narration: 'Stage 6 Journal Entry',
                lines: [
                    { ledger_id: expId, debit_amount: 750, credit_amount: 0 },
                    { ledger_id: bankId, debit_amount: 0, credit_amount: 750 }
                ]
            }
        });
        await createVoucher(jrnCall.req, jrnCall.res);
        assert.equal(jrnCall.res.statusCode, 201);
        const jrnId = jrnCall.res.payload.data.voucher_id;

        const updCall = mockReqRes({
            params: { id: jrnId },
            body: {
                company_id: 1,
                voucher_date: vDate,
                narration: 'Stage 6 Amended Journal',
                lines: [
                    { ledger_id: expId, debit_amount: 800, credit_amount: 0 },
                    { ledger_id: cashId, debit_amount: 0, credit_amount: 800 }
                ]
            }
        });
        await updateVoucher(updCall.req, updCall.res);
        assert.equal(updCall.res.statusCode, 200);

        const viewCall = mockReqRes({ params: { id: jrnId } });
        await getVoucherById(viewCall.req, viewCall.res);
        assert.equal(viewCall.res.statusCode, 200);
        assert.equal(viewCall.res.payload.data.lines.length, 2);

        // Reverse posted voucher (verifies non-'undefined' reversal voucher number & prevents double reversal)
        const revCall = mockReqRes({ params: { id: jrnId } });
        await reverseVoucher(revCall.req, revCall.res);
        assert.equal(revCall.res.statusCode, 201, `Reverse failed: ${JSON.stringify(revCall.res.payload)}`);
        assert.ok(!String(revCall.res.payload.data.voucher_number).startsWith('undefined'));

        const doubleRevCall = mockReqRes({ params: { id: jrnId } });
        await reverseVoucher(doubleRevCall.req, doubleRevCall.res);
        assert.equal(doubleRevCall.res.statusCode, 400);

        // Cancel draft-posted Contra voucher & prevent double cancel or editing cancelled voucher
        const cancelCall = mockReqRes({ params: { id: draftId }, body: { reason: 'Duplicate entry check' } });
        await cancelVoucher(cancelCall.req, cancelCall.res);
        assert.equal(cancelCall.res.statusCode, 200);
        assert.equal(cancelCall.res.payload.data.is_cancelled, true);
        assert.equal(cancelCall.res.payload.data.is_posted, false);

        const doubleCancel = mockReqRes({ params: { id: draftId }, body: { reason: 'Retry' } });
        await cancelVoucher(doubleCancel.req, doubleCancel.res);
        assert.equal(doubleCancel.res.statusCode, 409);

        const editCancelled = mockReqRes({
            params: { id: draftId },
            body: {
                company_id: 1,
                lines: [
                    { ledger_id: cashId, debit_amount: 100, credit_amount: 0 },
                    { ledger_id: bankId, debit_amount: 0, credit_amount: 100 }
                ]
            }
        });
        await updateVoucher(editCancelled.req, editCancelled.res);
        assert.equal(editCancelled.res.statusCode, 400);

        // Audit logs recorded for POST, ALTER, CANCEL, REVERSE
        const auditRes = await origClientQuery(`
            SELECT action_type FROM accounting_audit_logs
            WHERE company_id = 1 AND entity_name = 'vouchers' AND entity_id IN ($1, $2)
        `, [draftId, jrnId]);
        const actions = new Set(auditRes.rows.map((r) => r.action_type));
        assert.ok(actions.has('INSERT'));
        assert.ok(actions.has('POST'));
        assert.ok(actions.has('ALTER'));
        assert.ok(actions.has('CANCEL'));
        assert.ok(actions.has('REVERSE'));
    } finally {
        pool.query = originalQuery;
        pool.connect = originalConnect;
        await origClientQuery('ROLLBACK');
        client.release();
    }
});

test.after(async () => {
    await pool.end();
});
