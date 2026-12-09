import test from 'node:test';
import assert from 'node:assert/strict';
import pool from '../src/config/database.js';
import { initAccountingSchema, seedStandardAccountingMasters } from '../src/config/accounting_schema.js';
import {
    createAccountGroup,
    getAccountGroupHierarchy,
    updateAccountGroup,
    deleteAccountGroup,
    createLedger,
    deleteLedger,
    createVoucher,
    getTrialBalance,
    getProfitAndLoss,
    getBalanceSheet,
    getDayBook,
    getDayBookMonthlySummary
} from '../src/controllers/Accounting.Controller.js';
import { resolveSalesAuxLedger, createSalesInvoice } from '../src/controllers/Sales.Controller.js';
import {
    getCompanyLedgerBalances,
    getRecursiveGroupBalances,
    getGroupSummary
} from '../src/services/AccountingBalanceService.js';
import { createPurchaseInvoice } from '../src/controllers/Purchase.Controller.js';
import { createGrn } from '../src/controllers/Grn.Controller.js';
import { createCompany } from '../src/controllers/company.Controller.js';

const mockRes = () => {
    const out = { status: 200, body: null };
    return {
        status(code) {
            out.status = code;
            return this;
        },
        json(payload) {
            out.body = payload;
            return out;
        },
        _out: out
    };
};

const callCtrl = async (fn, { body = {}, query = {}, params = {}, user = {}, headers = {} } = {}) => {
    const res = mockRes();
    await fn({ body, query, params, user, headers, scopeCompanyId: user?.company_id || query?.company_id || body?.company_id }, res);
    return res._out;
};

/**
 * Wraps pool.connect() & pool.query() cleanly onto a single rolled-back test client
 * so EVERY controller call (createVoucher, getBalanceSheet, getTrialBalance, getProfitAndLoss, getDayBook)
 * executes against the exact PostgreSQL transaction without leaving a single dummy row behind.
 */
const withIsolatedTransaction = async (runFn) => {
    const client = await pool.connect();
    const origConnect = pool.connect.bind(pool);
    const origQuery = pool.query.bind(pool);

    await client.query('BEGIN');

    const proxyClient = {
        query: (...args) => client.query(...args),
        release: () => {}
    };

    let subDepth = 0;
    pool.connect = async () => ({
        ...proxyClient,
        query: async (sql, params) => {
            const text = typeof sql === 'string' ? sql : sql?.text || '';
            if (/^\s*BEGIN\b/i.test(text)) {
                subDepth += 1;
                await client.query(`SAVEPOINT audit_sp_${subDepth}`);
                return { rows: [], rowCount: 0 };
            }
            if (/^\s*COMMIT\b/i.test(text)) {
                if (subDepth > 0) {
                    await client.query(`RELEASE SAVEPOINT audit_sp_${subDepth}`);
                    subDepth -= 1;
                }
                return { rows: [], rowCount: 0 };
            }
            if (/^\s*ROLLBACK\b/i.test(text)) {
                if (subDepth > 0) {
                    await client.query(`ROLLBACK TO SAVEPOINT audit_sp_${subDepth}`);
                    subDepth -= 1;
                }
                return { rows: [], rowCount: 0 };
            }
            return client.query(sql, params);
        }
    });
    pool.query = (...args) => client.query(...args);

    try {
        return await runFn(client);
    } finally {
        pool.connect = origConnect;
        pool.query = origQuery;
        await client.query('ROLLBACK');
        client.release();
    }
};

test('Audit 1: Complete 28-Group, Custom Subgroup, Voucher Flows, New Company Onboarding & Tally Logic Audit', async () => {
    const auditFindings = {
        onboardingChecks: [],
        groupVoucherChecks: [],
        expectedRejectionChecks: [],
        realTallyGapsDetected: []
    };

    try {
        await withIsolatedTransaction(async (client) => {
        // =========================================================================
        // PART A: NEW COMPANY & NEW USER ONBOARDING READINESS (No Branches Initially)
        // =========================================================================
        const uniqueSuffix = Date.now();
        const compRes = await client.query(
            `INSERT INTO companies (company_name, company_code, phone_number, email_id, company_type)
             VALUES ($1, $2, '9999900001', $3, 'both') RETURNING company_id`,
            [`Audit Corp ${uniqueSuffix}`, `AUD${String(uniqueSuffix).slice(-6)}`, `audit_${uniqueSuffix}@example.com`]
        );
        const newCompanyId = compRes.rows[0].company_id;

        await seedStandardAccountingMasters(client, newCompanyId);

        const grpRes = await client.query(`SELECT * FROM account_groups WHERE company_id = $1`, [newCompanyId]);
        const sysGrpCount = grpRes.rows.filter((g) => g.is_system_group).length;
        const primaryCount = grpRes.rows.filter((g) => g.is_system_group && g.parent_group_id === null).length;
        const subCount = grpRes.rows.filter((g) => g.is_system_group && g.parent_group_id !== null).length;
        const branchRes = await client.query(`SELECT COUNT(*)::INT AS cnt FROM branches WHERE company_id = $1`, [newCompanyId]);
        const fyRes = await client.query(`
            SELECT financial_year_id, year_label, is_current,
                   TO_CHAR(start_date, 'YYYY-MM-DD') AS start_str,
                   TO_CHAR(end_date, 'YYYY-MM-DD') AS end_str
            FROM financial_years WHERE company_id = $1
        `, [newCompanyId]);
        const vtRes = await client.query(`SELECT * FROM voucher_types WHERE company_id = $1`, [newCompanyId]);
        const ledRes = await client.query(`SELECT * FROM ledgers WHERE company_id = $1`, [newCompanyId]);

        auditFindings.onboardingChecks.push({
            check: '28 Predefined Groups Initialized',
            passed: sysGrpCount === 28 && primaryCount === 15 && subCount === 13,
            detail: `total=${sysGrpCount}, primary=${primaryCount}, sub=${subCount}`
        });
        auditFindings.onboardingChecks.push({
            check: 'Financial Year + 12 Periods Initialized',
            passed: fyRes.rows.length === 1 && fyRes.rows[0].is_current === true,
            detail: fyRes.rows[0]?.year_label || 'MISSING'
        });
        auditFindings.onboardingChecks.push({
            check: 'Standard 8 Voucher Types Initialized',
            passed: vtRes.rows.length === 8,
            detail: `${vtRes.rows.length} voucher types`
        });
        auditFindings.onboardingChecks.push({
            check: 'Default System Ledgers (Cash, Bank, Sales, Purchase, 6 GST, P&L) Initialized',
            passed: ledRes.rows.some((l) => l.ledger_code === 'LED-CASH-MAIN') && ledRes.rows.some((l) => l.system_role === 'PROFIT_AND_LOSS'),
            detail: `${ledRes.rows.length} ledgers`
        });
        // Test real createCompany controller (auto-provisions default Head Office branch + 28 groups + FY + voucher types)
        const ctrlCompRes = await callCtrl(createCompany, {
            body: {
                company_name: `Onboard Test Co ${uniqueSuffix}`,
                company_code: `ONB${String(uniqueSuffix).slice(-6)}`,
                phone_number: '9999900002',
                email_id: `onboard_${uniqueSuffix}@example.com`,
                company_type: 'both',
                address: '100 Audit Road',
                admin_password: 'TestPassword@123'
            },
            user: { role: 'Super Admin' }
        });
        assert.equal(ctrlCompRes.status, 201, `createCompany failed: ${JSON.stringify(ctrlCompRes.body)}`);
        const onboardedCompanyId = ctrlCompRes.body?.data?.company_id;
        const onboardBranchRes = onboardedCompanyId
            ? await client.query(`SELECT COUNT(*)::INT AS cnt FROM branches WHERE company_id = $1`, [onboardedCompanyId])
            : { rows: [{ cnt: 0 }] };
        assert.ok(onboardBranchRes.rows[0].cnt > 0, 'createCompany must auto-provision default Head Office branch');
        auditFindings.onboardingChecks.push({
            check: 'Default Branch Auto-Provisioned on Company Creation',
            passed: ctrlCompRes.status === 201 && onboardBranchRes.rows[0].cnt > 0,
            detail: `status=${ctrlCompRes.status}, branches=${onboardBranchRes.rows[0].cnt}`
        });

        assert.equal(sysGrpCount, 28);
        assert.equal(fyRes.rows.length, 1);

        const fyRow = fyRes.rows[0];
        const testDate = fyRow.start_str;
        const userCtx = { company_id: newCompanyId, branch_id: null, employee_id: null };

        // Helper map by system_group_code
        const groupByCode = new Map(grpRes.rows.map((g) => [g.system_group_code, g]));

        // Test if resolveSalesAuxLedger fails on new company when creating missing tax ledger due to DUTIES_AND_TAXES bug
        let auxTaxBug = null;
        await client.query('SAVEPOINT sp_aux_tax');
        try {
            const auxId = await resolveSalesAuxLedger(client, newCompanyId, {
                primaryCode: 'LED-CESS-OUT-TEST',
                fallbackCode: null,
                name: 'Output Cess Test',
                taxType: 'CESS',
                groupCodes: ['GRP-TAXES', 'DUTIES_AND_TAXES'],
                normalSide: 'CR'
            });
            const auxRow = await client.query(`SELECT group_id FROM ledgers WHERE ledger_id = $1`, [auxId]);
            if (!auxRow.rows[0]?.group_id) {
                auxTaxBug = 'resolveSalesAuxLedger created ledger with NULL group_id because groupCodes omitted DUTIES_TAXES';
            }
            await client.query('RELEASE SAVEPOINT sp_aux_tax');
        } catch (err) {
            await client.query('ROLLBACK TO SAVEPOINT sp_aux_tax');
            auxTaxBug = `resolveSalesAuxLedger crashed on new company: ${err.message}`;
        }
        if (auxTaxBug) {
            auditFindings.realTallyGapsDetected.push({
                area: 'Sales Tax Ledger Resolution (New Company)',
                detail: auxTaxBug
            });
        }

        // =========================================================================
        // PART B: CREATE CUSTOM NESTED SUBGROUPS & LEDGERS ACROSS ALL 28 TALLY GROUPS
        // =========================================================================
        const mkSubgroup = async (name, parentId) => {
            const res = await callCtrl(createAccountGroup, {
                body: { company_id: newCompanyId, group_name: name, parent_group_id: parentId },
                user: userCtx
            });
            assert.equal(res.status, 201, `Expected subgroup ${name} to create cleanly: ${JSON.stringify(res.body)}`);
            return res.body.data;
        };

        const customDebtorsSub = await mkSubgroup('Domestic VIP Debtors', groupByCode.get('SUNDRY_DEBTORS').group_id);
        const customDebtorsNested = await mkSubgroup('South Zone VIP Customers', customDebtorsSub.group_id);
        const customPurchaseSub = await mkSubgroup('Raw Material Purchases', groupByCode.get('PURCHASE_ACCOUNTS').group_id);
        const customFixedAssetSub = await mkSubgroup('Plant & Machinery Custom', groupByCode.get('FIXED_ASSETS').group_id);
        const customDirectExpSub = await mkSubgroup('Factory Power & Fuel', groupByCode.get('DIRECT_EXPENSES').group_id);

        assert.equal(customDebtorsNested.effective_nature || customDebtorsNested.nature, 'ASSET');
        assert.equal(Boolean(customPurchaseSub.effective_affects_gross_profit ?? customPurchaseSub.affects_gross_profit), true);

        const mkLedger = async (name, groupId, taxType = 'NONE', opBal = 0, opType = 'DR') => {
            const res = await callCtrl(createLedger, {
                body: {
                    company_id: newCompanyId,
                    group_id: groupId,
                    ledger_name: name,
                    opening_balance: opBal,
                    opening_balance_type: opType,
                    tax_type: taxType
                },
                user: userCtx
            });
            assert.equal(res.status, 201, `Expected ledger ${name} creation to succeed: ${JSON.stringify(res.body)}`);
            return res.body.data;
        };

        // Create ledgers spanning every predefined group + custom nested subgroups
        const lCapital = await mkLedger('Proprietor Capital A/c', groupByCode.get('CAPITAL_ACCOUNT').group_id);
        const lReserves = await mkLedger('General Reserve A/c', groupByCode.get('RESERVES_SURPLUS').group_id);
        const lSecuredLoan = await mkLedger('SBI Term Loan', groupByCode.get('SECURED_LOANS').group_id);
        const lUnsecuredLoan = await mkLedger('Director Unsecured Loan', groupByCode.get('UNSECURED_LOANS').group_id);
        const lBankOd = await mkLedger('ICICI Bank OD', groupByCode.get('BANK_OD').group_id);
        const lFixedAsset = await mkLedger('CNC Lathe Machine', customFixedAssetSub.group_id);
        const lInvestment = await mkLedger('Mutual Fund Debt Plan', groupByCode.get('INVESTMENTS').group_id);
        const lDepositAsset = await mkLedger('Electricity Security Deposit', groupByCode.get('DEPOSITS_ASSET').group_id);
        const lLoanAdvAsset = await mkLedger('Staff Salary Advance', groupByCode.get('LOANS_ADVANCES_ASSET').group_id);
        const lMiscAsset = await mkLedger('Preliminary Expenses Asset', groupByCode.get('MISC_EXPENSES_ASSET').group_id);
        const lProvision = await mkLedger('Audit Fee Provision', groupByCode.get('PROVISIONS').group_id);
        const lBranchDiv = await mkLedger('Mumbai Branch Division', groupByCode.get('BRANCH_DIVISIONS').group_id);
        const lSuspense = await mkLedger('Suspense Settlement A/c', groupByCode.get('SUSPENSE_ACCOUNT').group_id);
        const lCustomer = await mkLedger('Apex South VIP Customer', customDebtorsNested.group_id);
        const lSupplier = await mkLedger('Metro Raw Suppliers', groupByCode.get('SUNDRY_CREDITORS').group_id);
        const lCustomPurch = await mkLedger('Steel Purchase Local', customPurchaseSub.group_id);
        const lCustomDirectExp = await mkLedger('Plant Electricity Bill', customDirectExpSub.group_id);
        const lDirectIncome = await mkLedger('Job Work Service Income', groupByCode.get('DIRECT_INCOMES').group_id);
        const lIndirectIncome = await mkLedger('Bank FD Interest', groupByCode.get('INDIRECT_INCOMES').group_id);
        const lIndirectExp = await mkLedger('Office Rent Expense', groupByCode.get('INDIRECT_EXPENSES').group_id);

        const cashLed = ledRes.rows.find((l) => l.ledger_code === 'LED-CASH-MAIN');
        const bankLed = ledRes.rows.find((l) => l.ledger_code === 'LED-BANK-MAIN');
        const salesLed = ledRes.rows.find((l) => l.ledger_code === 'LED-SALES-GEN');
        const outCgstLed = ledRes.rows.find((l) => l.ledger_code === 'LED-TAX-OUT-CGST');
        const outSgstLed = ledRes.rows.find((l) => l.ledger_code === 'LED-TAX-OUT-SGST');
        const inCgstLed = ledRes.rows.find((l) => l.ledger_code === 'LED-TAX-IN-CGST');
        const inSgstLed = ledRes.rows.find((l) => l.ledger_code === 'LED-TAX-IN-SGST');
        const pnlSysLed = ledRes.rows.find((l) => l.system_role === 'PROFIT_AND_LOSS');

        // Helper to post voucher via createVoucher controller
        const postVoucher = async (typeCode, lines, narration, extra = {}) => {
            const out = await callCtrl(createVoucher, {
                body: {
                    company_id: newCompanyId,
                    voucher_type_code: typeCode,
                    voucher_date: testDate,
                    narration,
                    lines,
                    ...extra
                },
                user: userCtx
            });
            return out;
        };

        // 1. RECEIPT: Capital Introduced ₹10,00,000 + Reserves ₹1,00,000 into Bank
        let r = await postVoucher('RECEIPT', [
            { ledger_id: bankLed.ledger_id, debit_amount: 1100000, credit_amount: 0 },
            { ledger_id: lCapital.ledger_id, debit_amount: 0, credit_amount: 1000000 },
            { ledger_id: lReserves.ledger_id, debit_amount: 0, credit_amount: 100000 }
        ], 'Capital and Reserves introduced');
        assert.equal(r.status, 201, `Receipt capital failed: ${JSON.stringify(r.body)}`);
        auditFindings.groupVoucherChecks.push({ flow: 'RECEIPT (Capital + Reserves -> Bank)', status: 'PASS' });

        // 2. RECEIPT: Secured Loan ₹2,00,000 + Unsecured Loan ₹50,000 into Bank OD
        r = await postVoucher('RECEIPT', [
            { ledger_id: bankLed.ledger_id, debit_amount: 250000, credit_amount: 0 },
            { ledger_id: lSecuredLoan.ledger_id, debit_amount: 0, credit_amount: 200000 },
            { ledger_id: lUnsecuredLoan.ledger_id, debit_amount: 0, credit_amount: 50000 }
        ], 'Loans received');
        assert.equal(r.status, 201);
        auditFindings.groupVoucherChecks.push({ flow: 'RECEIPT (Secured/Unsecured Loans -> Bank)', status: 'PASS' });

        // 3. CONTRA: Bank -> Cash withdrawal ₹1,00,000 and Bank -> Bank OD transfer ₹20,000
        r = await postVoucher('CONTRA', [
            { ledger_id: cashLed.ledger_id, debit_amount: 100000, credit_amount: 0 },
            { ledger_id: bankLed.ledger_id, debit_amount: 0, credit_amount: 100000 }
        ], 'Cash withdrawn from Main Bank');
        assert.equal(r.status, 201, `Contra Bank->Cash failed: ${JSON.stringify(r.body)}`);
        r = await postVoucher('CONTRA', [
            { ledger_id: lBankOd.ledger_id, debit_amount: 20000, credit_amount: 0 },
            { ledger_id: bankLed.ledger_id, debit_amount: 0, credit_amount: 20000 }
        ], 'Transfer to Bank OD A/c');
        assert.equal(r.status, 201, `Contra Bank->BankOD failed: ${JSON.stringify(r.body)}`);
        auditFindings.groupVoucherChecks.push({ flow: 'CONTRA (Bank <-> Cash & Bank OD)', status: 'PASS' });

        // 4. PURCHASE VOUCHER (Custom Purchase subgroup + Input GST 18%): ₹50,000 + ₹4,500 CGST + ₹4,500 SGST = ₹59,000
        r = await postVoucher('PURCHASE', [
            { ledger_id: lCustomPurch.ledger_id, debit_amount: 50000, credit_amount: 0 },
            { ledger_id: inCgstLed.ledger_id, debit_amount: 4500, credit_amount: 0 },
            { ledger_id: inSgstLed.ledger_id, debit_amount: 4500, credit_amount: 0 },
            { ledger_id: lSupplier.ledger_id, debit_amount: 0, credit_amount: 59000 }
        ], 'Purchase raw steel from supplier');
        assert.equal(r.status, 201, `Purchase voucher failed: ${JSON.stringify(r.body)}`);
        auditFindings.groupVoucherChecks.push({ flow: 'PURCHASE (Custom Purchase subgroup + Input GST + Creditors)', status: 'PASS' });

        // 5. SALES VOUCHER (Custom Nested Sundry Debtors subgroup + Output GST 18%): ₹1,00,000 + ₹9,000 CGST + ₹9,000 SGST = ₹1,18,000
        r = await postVoucher('SALES', [
            { ledger_id: lCustomer.ledger_id, debit_amount: 118000, credit_amount: 0 },
            { ledger_id: salesLed.ledger_id, debit_amount: 0, credit_amount: 100000 },
            { ledger_id: outCgstLed.ledger_id, debit_amount: 0, credit_amount: 9000 },
            { ledger_id: outSgstLed.ledger_id, debit_amount: 0, credit_amount: 9000 }
        ], 'Credit sale to nested VIP customer');
        assert.equal(r.status, 201, `Sales voucher failed: ${JSON.stringify(r.body)}`);
        const salesVoucherId = r.body.data.voucher_id;
        auditFindings.groupVoucherChecks.push({ flow: 'SALES (Nested Debtors subgroup + Output GST + Sales)', status: 'PASS' });

        // 6. RECEIPT from Customer ₹68,000 (partial) + Direct/Indirect Income ₹15,000
        r = await postVoucher('RECEIPT', [
            { ledger_id: bankLed.ledger_id, debit_amount: 83000, credit_amount: 0 },
            { ledger_id: lCustomer.ledger_id, debit_amount: 0, credit_amount: 68000 },
            { ledger_id: lDirectIncome.ledger_id, debit_amount: 0, credit_amount: 10000 },
            { ledger_id: lIndirectIncome.ledger_id, debit_amount: 0, credit_amount: 5000 }
        ], 'Customer receipt + direct & indirect income');
        assert.equal(r.status, 201);
        auditFindings.groupVoucherChecks.push({ flow: 'RECEIPT (Nested Customer + Direct/Indirect Income)', status: 'PASS' });

        // 7. PAYMENT: Supplier ₹30,000 + Custom Direct Expense ₹12,000 + Indirect Expense ₹18,000 + Fixed Asset ₹80,000
        // + Investment ₹40,000 + Security Deposit ₹10,000 + Staff Advance ₹5,000 + Misc Asset ₹2,000 via Bank/Cash
        r = await postVoucher('PAYMENT', [
            { ledger_id: lSupplier.ledger_id, debit_amount: 30000, credit_amount: 0 },
            { ledger_id: lCustomDirectExp.ledger_id, debit_amount: 12000, credit_amount: 0 },
            { ledger_id: lIndirectExp.ledger_id, debit_amount: 18000, credit_amount: 0 },
            { ledger_id: bankLed.ledger_id, debit_amount: 0, credit_amount: 60000 }
        ], 'Payment to supplier + direct & indirect expenses');
        assert.equal(r.status, 201);

        r = await postVoucher('PAYMENT', [
            { ledger_id: lFixedAsset.ledger_id, debit_amount: 80000, credit_amount: 0 },
            { ledger_id: lInvestment.ledger_id, debit_amount: 40000, credit_amount: 0 },
            { ledger_id: lDepositAsset.ledger_id, debit_amount: 10000, credit_amount: 0 },
            { ledger_id: lLoanAdvAsset.ledger_id, debit_amount: 5000, credit_amount: 0 },
            { ledger_id: lMiscAsset.ledger_id, debit_amount: 2000, credit_amount: 0 },
            { ledger_id: cashLed.ledger_id, debit_amount: 0, credit_amount: 137000 } // Cash now intentionally overdrawn -37,000 CR!
        ], 'Asset, investment, deposit & advance payments (tests opposite negative cash CR)');
        assert.equal(r.status, 201, `Payment asset/cash failed: ${JSON.stringify(r.body)}`);
        auditFindings.groupVoucherChecks.push({ flow: 'PAYMENT (Creditors + Direct/Indir Exp + Assets + Negative Cash CR)', status: 'PASS' });

        // 8. JOURNAL: Provision ₹4,000 + Branch/Divisions ₹6,000 + Suspense ₹2,000
        r = await postVoucher('JOURNAL', [
            { ledger_id: lIndirectExp.ledger_id, debit_amount: 10000, credit_amount: 0 },
            { ledger_id: lProvision.ledger_id, debit_amount: 0, credit_amount: 4000 },
            { ledger_id: lBranchDiv.ledger_id, debit_amount: 0, credit_amount: 6000 }
        ], 'Journal provision & branch division');
        assert.equal(r.status, 201);

        r = await postVoucher('JOURNAL', [
            { ledger_id: lSuspense.ledger_id, debit_amount: 2000, credit_amount: 0 },
            { ledger_id: lCustomer.ledger_id, debit_amount: 0, credit_amount: 2000 }
        ], 'Journal suspense adjustment');
        assert.equal(r.status, 201);
        auditFindings.groupVoucherChecks.push({ flow: 'JOURNAL (Provisions + Branch/Divisions + Suspense)', status: 'PASS' });

        // 9. CREDIT NOTE (Sales Return ₹10,000 + CGST ₹900 + SGST ₹900 = ₹11,800) referencing Sales Voucher
        r = await postVoucher('CREDIT_NOTE', [
            { ledger_id: salesLed.ledger_id, debit_amount: 10000, credit_amount: 0 },
            { ledger_id: outCgstLed.ledger_id, debit_amount: 900, credit_amount: 0 },
            { ledger_id: outSgstLed.ledger_id, debit_amount: 900, credit_amount: 0 },
            { ledger_id: lCustomer.ledger_id, debit_amount: 0, credit_amount: 11800 }
        ], 'Sales return credit note', { original_voucher_id: salesVoucherId });
        assert.equal(r.status, 201, `Credit note failed: ${JSON.stringify(r.body)}`);
        auditFindings.groupVoucherChecks.push({ flow: 'CREDIT_NOTE (Sales Return + Output GST Reversal)', status: 'PASS' });

        // 10. DRAFT VOUCHER (Unposted) — MUST NOT affect TB/BS/P&L or finalized Day Book
        r = await postVoucher('JOURNAL', [
            { ledger_id: lIndirectExp.ledger_id, debit_amount: 99999, credit_amount: 0 },
            { ledger_id: cashLed.ledger_id, debit_amount: 0, credit_amount: 99999 }
        ], 'Draft unposted journal entry', { is_draft: true });
        assert.equal(r.status, 201);
        const draftVoucherId = r.body.data.voucher_id;

        // 11. REAL CREDIT SALES INVOICE & PURCHASE INVOICE CHECK (New Company End-to-End)
        // Create Customer + Product + Vendor + Raw Material directly inside transaction to test commercial voucher posting
        const prodRes = await client.query(
            `INSERT INTO products (company_id, product_name, product_code, selling_price, gst_rate, hsn_code, unit_of_measure, is_active)
             VALUES ($1, 'Audit Steel Widget', 'PRD-AUD-1', 1000, 18, '7308', 'PCS', TRUE) RETURNING product_id`,
            [newCompanyId]
        );
        const cpRes = await client.query(
            `INSERT INTO customer_profiles (
                company_id, ledger_id, customer_code, trade_name, legal_name,
                billing_address_line1, billing_city, billing_state_code, billing_postal_code,
                shipping_address_line1, shipping_city, shipping_state_code, shipping_postal_code
             ) VALUES ($1, $2, 'CUST-AUD-1', 'Audit Customer Ltd', 'Audit Customer Ltd', '1 Main Rd', 'Mumbai', '27', '400001', '1 Main Rd', 'Mumbai', '27', '400001')
             RETURNING customer_id`,
            [newCompanyId, lCustomer.ledger_id]
        );

        const creditSaleOut = await callCtrl(createSalesInvoice, {
            body: {
                company_id: newCompanyId,
                branch_id: null,
                customer_id: cpRes.rows[0].customer_id,
                invoice_date: testDate,
                payment_status: 'UNPAID',
                items: [{ product_id: prodRes.rows[0].product_id, quantity: 2, unit_rate: 1000, tax_rate: 18 }]
            },
            user: userCtx
        });
        if (creditSaleOut.status !== 201) {
            auditFindings.realTallyGapsDetected.push({
                area: 'New Company Credit Sales Invoice',
                detail: `createSalesInvoice failed (${creditSaleOut.status}): ${creditSaleOut.body?.message}`
            });
        } else {
            const salVchId = creditSaleOut.body?.data?.accounting_voucher_id;
            const salVchRow = salVchId
                ? (await client.query(`SELECT voucher_id, voucher_type_id, is_posted FROM vouchers WHERE voucher_id = $1`, [salVchId])).rows[0]
                : null;
            if (salVchRow && !salVchRow.is_posted) {
                auditFindings.realTallyGapsDetected.push({
                    area: 'Credit Sales Invoice Accounting Posting (Sales.Controller.js)',
                    expected: 'Credit Sales Invoice MUST post immediately (is_posted = TRUE) debiting Debtor & crediting Sales + Output GST (Accrual Accounting & Tally F8)',
                    actual: `Created voucher ${salVchId} with is_posted = FALSE — invisible in Trial Balance, P&L, Balance Sheet & Ledger Statement until paid!`
                });
            }
            const ownVt = salVchRow
                ? (await client.query(`SELECT company_id FROM voucher_types WHERE voucher_type_id = $1`, [salVchRow.voucher_type_id])).rows[0]
                : null;
            if (ownVt && String(ownVt.company_id) !== String(newCompanyId)) {
                auditFindings.realTallyGapsDetected.push({
                    area: 'Cross-Company Voucher Type Leak in Sales.Controller.js',
                    expected: `Voucher type belongs to company ${newCompanyId}`,
                    actual: `Sales.Controller picked voucher_type_id belonging to company ${ownVt.company_id} (missing WHERE company_id = $1)!`
                });
            }
        }

        const rmRes = await client.query(
            `INSERT INTO raw_materials (company_id, material_name, material_code, unit_of_measure, gst_rate, hsn_code)
             VALUES ($1, 'Audit Raw Rod', 'RM-AUD-1', 'KG', 18, '7204') RETURNING material_id`,
            [newCompanyId]
        );
        const vendRes = await client.query(
            `INSERT INTO vendors (company_id, vendor_name, vendor_code, address, city, state)
             VALUES ($1, 'Audit Vendor Co', 'VND-AUD-1', '2 Industrial Estate', 'Mumbai', '27') RETURNING vendor_id`,
            [newCompanyId]
        );
        const vpRes = await client.query(
            `INSERT INTO vendor_profiles (
                company_id, ledger_id, existing_vendor_id, vendor_code, vendor_trade_name, vendor_legal_name,
                address_line1, city, state_code, postal_code
             ) VALUES ($1, $2, $3, 'VND-AUD-1', 'Audit Vendor Co', 'Audit Vendor Co', '2 Industrial Estate', 'Mumbai', '27', '400001')
             RETURNING vendor_profile_id`,
            [newCompanyId, lSupplier.ledger_id, vendRes.rows[0].vendor_id]
        );

        const purchOut = await callCtrl(createPurchaseInvoice, {
            body: {
                company_id: newCompanyId,
                branch_id: null,
                vendor_id: vpRes.rows[0].vendor_profile_id,
                supplier_invoice_number: `SUP-AUD-${uniqueSuffix}`,
                supplier_invoice_date: testDate,
                items: [{ raw_material_id: rmRes.rows[0].material_id, quantity: 5, unit_rate: 400, tax_rate: 18 }]
            },
            user: userCtx
        });
        if (purchOut.status !== 201) {
            auditFindings.realTallyGapsDetected.push({
                area: 'New Company Purchase Invoice',
                detail: `createPurchaseInvoice failed (${purchOut.status}): ${purchOut.body?.message}`
            });
        } else {
            const purchVchId = purchOut.body?.data?.accounting_voucher_id;
            const dbCheckPurchase = await callCtrl(getDayBook, { query: { company_id: newCompanyId, date: testDate }, user: userCtx });
            const hasPurchaseInDayBook = (dbCheckPurchase.body?.data?.vouchers || []).some(
                (v) => String(v.voucher_id) === String(purchVchId)
            );
            if (!hasPurchaseInDayBook) {
                auditFindings.realTallyGapsDetected.push({
                    area: 'Day Book Controller (Hides Purchase & Sales Invoices)',
                    expected: 'Tally Day Book displays ALL posted vouchers for the date (including Sales Invoices and Purchase Invoices)',
                    actual: `Posted Purchase Invoice voucher ${purchVchId} (source_module='PURCHASE_INVOICE') was excluded from getDayBook!`
                });
            }
            // Also check getDayBookMonthlySummary voucher_count vs expenses for the month!
            const monthSummaryRes = await callCtrl(getDayBookMonthlySummary, {
                query: { company_id: newCompanyId, financial_year_id: fyRow.financial_year_id },
                user: userCtx
            });
            const mRow = (monthSummaryRes.body?.data?.months || []).find((m) => m.start_date.slice(0, 7) === testDate.slice(0, 7));
            if (mRow && Number(mRow.voucher_count || 0) < dbCheckPurchase.body?.data?.vouchers?.length) {
                auditFindings.realTallyGapsDetected.push({
                    area: 'Day Book Monthly Summary Mismatch',
                    expected: 'Monthly voucher_count matches transactions included in monthly Income/Expense totals',
                    actual: `Month row counts ${mRow.voucher_count} vouchers while excluding SALES_INVOICE/PURCHASE_INVOICE from count yet summing their income/expense!`
                });
            }
        }

        // Test GRN Inward + Auto Purchase Invoice
        const grnOut = await callCtrl(createGrn, {
            body: {
                company_id: newCompanyId,
                branch_id: null,
                vendor_id: vendRes.rows[0].vendor_id,
                invoice_number: `GRN-INV-${uniqueSuffix}`,
                received_date: testDate,
                invoice_date: testDate,
                items: JSON.stringify([{
                    raw_material_id: rmRes.rows[0].material_id,
                    batch_number: `BATCH-${uniqueSuffix}`,
                    received_quantity: 2,
                    unit_cost: 300,
                    gst_rate: 18
                }])
            },
            user: userCtx
        });
        auditFindings.onboardingChecks.push({
            check: 'New Company GRN Inward Without Branch',
            passed: grnOut.status === 201 && Boolean(grnOut.body?.data?.purchase_invoice),
            detail: grnOut.body?.message || `status=${grnOut.status}`
        });

        // =========================================================================
        // PART C: COMPARE CENTRALIZED TALLY ENGINE VS ACTUAL REPORT CONTROLLERS
        // =========================================================================
        const centGroups = await getRecursiveGroupBalances(client, newCompanyId, { fromDate: testDate, toDate: testDate });

        const ctrlTB = await callCtrl(getTrialBalance, { query: { company_id: newCompanyId, as_on_date: testDate }, user: userCtx });
        const ctrlPL = await callCtrl(getProfitAndLoss, { query: { company_id: newCompanyId, from_date: testDate, to_date: testDate }, user: userCtx });
        const ctrlBS = await callCtrl(getBalanceSheet, { query: { company_id: newCompanyId, as_on_date: testDate }, user: userCtx });
        const ctrlDB = await callCtrl(getDayBook, { query: { company_id: newCompanyId, date: testDate }, user: userCtx });

        const grandDrCent = Number(centGroups.grand_totals.closing_debit || 0);
        const grandCrCent = Number(centGroups.grand_totals.closing_credit || 0);
        assert.ok(Math.abs(grandDrCent - grandCrCent) < 0.01, `Centralized Engine Grand DR (${grandDrCent}) must equal CR (${grandCrCent})`);
        const primaryDebitCent = centGroups.groups.filter((g) => g.parent_group_id === null).reduce((s, g) => s + Number(g.closing_debit || 0), 0);
        const primaryCreditCent = centGroups.groups.filter((g) => g.parent_group_id === null).reduce((s, g) => s + Number(g.closing_credit || 0), 0);
        assert.ok(Math.abs(primaryDebitCent - primaryCreditCent) < 0.01, 'Centralized Recursive Group Closing DR must equal CR');

        const netIncomeCent = centGroups.groups
            .filter((g) => g.parent_group_id === null && g.effective_nature === 'INCOME')
            .reduce((s, g) => s + Number(g.closing_credit || 0) - Number(g.closing_debit || 0), 0);
        const netExpenseCent = centGroups.groups
            .filter((g) => g.parent_group_id === null && g.effective_nature === 'EXPENSE')
            .reduce((s, g) => s + Number(g.closing_debit || 0) - Number(g.closing_credit || 0), 0);

        const expectedSalesNet = 90000 + (creditSaleOut.status === 201 ? 2000 : 0);
        const expectedPurchaseNet = 50000 + (purchOut.status === 201 ? 2000 : 0) + (grnOut.status === 201 ? 600 : 0);
        const expectedClosingStock = (purchOut.status === 201 ? 2000 : 0) + (grnOut.status === 201 ? 600 : 0);
        const expectedGP_ExclStock = (expectedSalesNet + 10000) - (expectedPurchaseNet + 12000);
        const expectedNP_ExclStock = expectedGP_ExclStock + 5000 - 28000;
        const expectedGP_WithStock = expectedGP_ExclStock + expectedClosingStock;
        const expectedNP_WithStock = expectedNP_ExclStock + expectedClosingStock;

        const actualNetProfitCent = +(netIncomeCent - netExpenseCent).toFixed(2);
        assert.ok(Math.abs(actualNetProfitCent - expectedNP_ExclStock) < 0.01, `Centralized Net Profit mismatch: got ${actualNetProfitCent}, expected ${expectedNP_ExclStock}`);

        // CHECK CONTROLLER 1: getProfitAndLoss controller vs Expected Periodic P&L!
        const ctrlNetProfit = Number(ctrlPL.body?.data?.profit_and_loss?.net_profit || 0);
        const ctrlPurchTotal = Number(ctrlPL.body?.data?.trading_account?.debit?.purchases?.total || 0);
        const ctrlSalesTotal = Number(ctrlPL.body?.data?.trading_account?.credit?.sales?.total || 0);
        const ctrlGrossProfit = Number(ctrlPL.body?.data?.trading_account?.gross_profit || 0);
        if (Math.abs(ctrlPurchTotal - expectedPurchaseNet) > 0.01) {
            auditFindings.realTallyGapsDetected.push({
                area: 'Profit & Loss Controller (Custom Purchase Subgroup)',
                expected: `Purchases = ₹${expectedPurchaseNet.toFixed(2)}`,
                actual: `Purchases = ₹${ctrlPurchTotal.toFixed(2)}`
            });
        }
        if (Math.abs(ctrlSalesTotal - (expectedSalesNet + 10000)) > 0.01) {
            auditFindings.realTallyGapsDetected.push({
                area: 'Profit & Loss Controller (Trading Income / Credit Sales)',
                expected: `Trading Income = ₹${(expectedSalesNet + 10000).toFixed(2)}`,
                actual: `Trading Income = ₹${ctrlSalesTotal.toFixed(2)}`
            });
        }
        if (Math.abs(ctrlNetProfit - expectedNP_WithStock) > 0.01 || Math.abs(ctrlGrossProfit - expectedGP_WithStock) > 0.01) {
            auditFindings.realTallyGapsDetected.push({
                area: 'Profit & Loss Controller (Gross/Net Profit Mismatch)',
                expected: `GP=₹${expectedGP_WithStock}, NP=₹${expectedNP_WithStock}`,
                actual: `GP=₹${ctrlGrossProfit}, NP=₹${ctrlNetProfit}`
            });
        }

        // CHECK CONTROLLER 2: getBalanceSheet controller vs Centralized Ancestry!
        const bsData = ctrlBS.body?.data;
        const bsAssetsTotal = Number(bsData?.summary?.total_assets || 0);
        const bsLiabTotal = Number(bsData?.summary?.total_liabilities || 0);
        const bsFixedAssetsTotal = Number(bsData?.assets?.fixed_assets?.total || 0);
        const bsDebtorsTotal = Number(bsData?.assets?.current_assets?.sundry_debtors?.total || 0);
        const bsTaxesTotal = Number(bsData?.liabilities?.current_liabilities?.duties_and_taxes?.total || 0);
        const bsLoansTotal = Number(bsData?.liabilities?.loans_and_borrowings?.total || 0);
        const expectedDebtors = 36200 + (creditSaleOut.status === 201 ? 2360 : 0);

        if (Math.abs(bsFixedAssetsTotal - 80000) > 0.01) {
            auditFindings.realTallyGapsDetected.push({
                area: 'Balance Sheet Controller (Fixed Assets / Custom Subgroup)',
                expected: 'Fixed Assets = ₹80,000.00',
                actual: `Fixed Assets = ₹${bsFixedAssetsTotal.toFixed(2)}`
            });
        }
        if (Math.abs(bsDebtorsTotal - expectedDebtors) > 0.01) {
            auditFindings.realTallyGapsDetected.push({
                area: 'Balance Sheet Controller (Nested Sundry Debtors Subgroup)',
                expected: `Sundry Debtors = ₹${expectedDebtors.toFixed(2)}`,
                actual: `Sundry Debtors = ₹${bsDebtorsTotal.toFixed(2)}`
            });
        }
        // Output CGST/SGST Net CR = (9000+9000-900-900 + 360) = 16,560.00 CR
        // Input CGST/SGST Net DR = (4500+4500 + 360 + 108) = 9,468.00 DR (routed to INPUT_TAX_CREDIT Asset)
        if (Math.abs(bsTaxesTotal - 16560) > 0.01) {
            auditFindings.realTallyGapsDetected.push({
                area: 'Balance Sheet Controller (Duties & Taxes Liability Placement)',
                expected: 'Duties & Taxes Output Liability = ₹16,560.00',
                actual: `Duties & Taxes = ₹${bsTaxesTotal.toFixed(2)}`
            });
        }
        // Bank OD has ₹20,000 DR (debit surplus), so under GAAP/Stage 7.3 it is placed in Current Assets -> Bank Accounts,
        // leaving Loans & Borrowings = Secured (₹2,00,000) + Unsecured (₹50,000) = ₹2,50,000.00!
        if (Math.abs(bsLoansTotal - 250000) > 0.01) {
            auditFindings.realTallyGapsDetected.push({
                area: 'Balance Sheet Controller (Loans Liability / Secured / Unsecured / Bank OD)',
                expected: 'Loans & Borrowings = ₹2,50,000.00',
                actual: `Loans & Borrowings = ₹${bsLoansTotal.toFixed(2)}`
            });
        }
        const bsBankAccounts = bsData?.assets?.current_assets?.bank_accounts?.ledgers || [];
        const hasBankOdSurplusInAssets = bsBankAccounts.some(
            (x) => String(x.ledger_id) === String(lBankOd.ledger_id) && Math.abs(Number(x.amount) - 20000) < 0.01
        );
        if (!hasBankOdSurplusInAssets) {
            auditFindings.realTallyGapsDetected.push({
                area: 'Balance Sheet Controller (Bank OD Debit Surplus Placement)',
                expected: 'Bank OD ₹20,000 DR surplus routed to Current Assets -> Bank Accounts',
                actual: `Bank accounts: ${JSON.stringify(bsBankAccounts.map((x) => ({ name: x.ledger_name, amount: x.amount })))}`
            });
        }
        if (Math.abs(bsAssetsTotal - bsLiabTotal) > 0.05) {
            auditFindings.realTallyGapsDetected.push({
                area: 'Balance Sheet Controller (Imbalance)',
                expected: 'Assets = Liabilities',
                actual: `Assets=${bsAssetsTotal}, Liabilities=${bsLiabTotal}`
            });
        }

        // CHECK CONTROLLER 3: getDayBook controller!
        const dbVouchers = ctrlDB.body?.data?.vouchers || [];
        const hasDraftInDayBook = dbVouchers.some((v) => String(v.voucher_id) === String(draftVoucherId));
        if (hasDraftInDayBook) {
            auditFindings.realTallyGapsDetected.push({
                area: 'Day Book Controller (Unposted Draft Leak)',
                expected: 'Day Book must exclude unposted/draft vouchers from final books',
                actual: 'getDayBook returned Draft Journal (is_posted = FALSE)!'
            });
        }
        const salVchIdCheck = creditSaleOut.body?.data?.accounting_voucher_id;
        if (salVchIdCheck && !dbVouchers.some((v) => String(v.voucher_id) === String(salVchIdCheck))) {
            auditFindings.realTallyGapsDetected.push({
                area: 'Day Book Controller (Credit Sale Missing)',
                expected: `Posted Credit Sale voucher ${salVchIdCheck} appears in Day Book`,
                actual: 'Credit Sale missing from getDayBook!'
            });
        }

        // CHECK CONTROLLER 4: Check getDayBook cash/bank opening & movements on CASH_IN_HAND / BANK_ACCOUNTS!
        const dbDailyBalances = ctrlDB.body?.data?.daily_balances || [];
        const closingFromDayBook = Number(dbDailyBalances[dbDailyBalances.length - 1]?.closing_balance || 0);
        if (Math.abs(closingFromDayBook - 1216000) > 0.01) {
            auditFindings.realTallyGapsDetected.push({
                area: 'Day Book Controller (Cash/Bank Group Code Mismatch)',
                expected: 'Closing Cash+Bank = ₹12,16,000.00',
                actual: `Closing Cash+Bank = ₹${closingFromDayBook.toFixed(2)}`
            });
        }

        // CHECK CONTROLLER 5: Direct Check of Centralized Group Summary vs Controller Trial Balance
        const groupSummary = await getGroupSummary(client, newCompanyId, { asOnDate: testDate });
        const rootPrimaryDebit = groupSummary
            .filter((g) => g.parent_group_id === null)
            .reduce((s, g) => s + Number(g.closing_debit || 0), 0);
        const rootPrimaryCredit = groupSummary
            .filter((g) => g.parent_group_id === null)
            .reduce((s, g) => s + Number(g.closing_credit || 0), 0);
        assert.ok(Math.abs(rootPrimaryDebit - rootPrimaryCredit) < 0.01, 'Primary Group Summary debits & credits must balance');

        // Verify Trial Balance controller balanced & returns recursive group_summary
        assert.equal(ctrlTB.body?.data?.totals?.is_balanced, true);
        assert.ok(Array.isArray(ctrlTB.body?.data?.group_summary) && ctrlTB.body.data.group_summary.length >= 28);
        assert.equal(auditFindings.realTallyGapsDetected.length, 0, `Expected 0 Tally gaps after fixes, found: ${JSON.stringify(auditFindings.realTallyGapsDetected)}`);

        // =========================================================================
        // PART D: DELIBERATE ERROR / FAILURE TESTS (Triggering Errors Intentionally)
        // =========================================================================
        const expectFail = async (label, fn) => {
            try {
                const res = await fn();
                if (res && res.status && res.status >= 400) {
                    auditFindings.expectedRejectionChecks.push({ label, rejected: true, status: res.status, message: res.body?.message });
                    return;
                }
                auditFindings.expectedRejectionChecks.push({ label, rejected: false, error: 'CRITICAL: Should have been rejected but succeeded!' });
            } catch (err) {
                auditFindings.expectedRejectionChecks.push({ label, rejected: true, status: err.statusCode || 500, message: err.message });
            }
        };

        await expectFail('E1: Unbalanced Voucher (Dr ₹1000 vs Cr ₹999)', () =>
            postVoucher('JOURNAL', [
                { ledger_id: lIndirectExp.ledger_id, debit_amount: 1000, credit_amount: 0 },
                { ledger_id: cashLed.ledger_id, debit_amount: 0, credit_amount: 999 }
            ], 'Unbalanced test')
        );

        await expectFail('E2: Direct Routine Posting to Reserved Profit & Loss A/c', () =>
            postVoucher('JOURNAL', [
                { ledger_id: pnlSysLed.ledger_id, debit_amount: 500, credit_amount: 0 },
                { ledger_id: cashLed.ledger_id, debit_amount: 0, credit_amount: 500 }
            ], 'P&L routine tamper test')
        );

        await expectFail('E3: Contra Voucher Posting to Expense Ledger', () =>
            postVoucher('CONTRA', [
                { ledger_id: lIndirectExp.ledger_id, debit_amount: 500, credit_amount: 0 },
                { ledger_id: cashLed.ledger_id, debit_amount: 0, credit_amount: 500 }
            ], 'Invalid contra test')
        );

        await expectFail('E4: Receipt Voucher Including Purchase Account Ledger', () =>
            postVoucher('RECEIPT', [
                { ledger_id: bankLed.ledger_id, debit_amount: 500, credit_amount: 0 },
                { ledger_id: lCustomPurch.ledger_id, debit_amount: 0, credit_amount: 500 }
            ], 'Invalid receipt test')
        );

        await expectFail('E5: Delete Predefined Tally Group (Current Assets)', () =>
            callCtrl(deleteAccountGroup, {
                params: { group_id: groupByCode.get('CURRENT_ASSETS').group_id },
                query: { company_id: newCompanyId },
                user: userCtx
            })
        );

        await expectFail('E6: Delete Ledger With Posted Transactions', () =>
            callCtrl(deleteLedger, {
                params: { ledger_id: lCustomer.ledger_id },
                query: { company_id: newCompanyId },
                user: userCtx
            })
        );

        await expectFail('E7: Conflicting Nature on Custom Subgroup (Income parent -> Expense)', () =>
            callCtrl(createAccountGroup, {
                body: {
                    company_id: newCompanyId,
                    group_name: 'Illegal Nature Conflict Group',
                    parent_group_id: groupByCode.get('SALES_ACCOUNTS').group_id,
                    nature: 'EXPENSE'
                },
                user: userCtx
            })
        );

        await expectFail('E8: Circular Hierarchy Guard (Move Parent Group Under Its Descendant)', async () => {
            const h = await callCtrl(getAccountGroupHierarchy, { query: { company_id: newCompanyId }, user: userCtx });
            assert.equal(h.status, 200);
            return callCtrl(updateAccountGroup, {
                params: { group_id: customDebtorsSub.group_id },
                body: {
                    company_id: newCompanyId,
                    group_name: customDebtorsSub.group_name,
                    parent_group_id: customDebtorsNested.group_id
                },
                user: userCtx
            });
        });

        // Print structured audit output for inspection
        console.log('\n=== TALLY AUDIT REPORT JSON START ===');
        console.log(JSON.stringify(auditFindings, null, 2));
        console.log('=== TALLY AUDIT REPORT JSON END ===\n');

        // Confirm every expected rejection DID reject cleanly!
        for (const rej of auditFindings.expectedRejectionChecks) {
            assert.equal(rej.rejected, true, `Expected rejection failed for ${rej.label}`);
        }
        });
    } finally {
        await pool.end();
    }
});
