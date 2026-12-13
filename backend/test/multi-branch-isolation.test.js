import test from 'node:test';
import assert from 'node:assert/strict';
import pool from '../src/config/database.js';
import { initAccountingSchema } from '../src/config/accounting_schema.js';
import { enforceTenantScope } from '../src/middleware/auth.js';
import { createCompany } from '../src/controllers/Company.Controller.js';
import { createBranch, getBranches, bulkImportBranches } from '../src/controllers/Branch.Controller.js';
import {
    createAccountGroup,
    getAccountGroups,
    createLedger,
    getLedgers,
    getLedgerById,
    updateLedger,
    deleteLedger,
    getLedgerStatement,
    createVoucher,
    getTrialBalance,
    getProfitAndLoss,
    getBalanceSheet,
    getDayBook
} from '../src/controllers/Accounting.Controller.js';
import {
    executeTallyXmlImport,
    exportTallyXml
} from '../src/services/TallyXmlService.js';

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
            if (cmd === 'BEGIN') return origClientQuery(`SAVEPOINT sp_iso_${++savepointIdx}`);
            if (cmd === 'COMMIT') return origClientQuery(`RELEASE SAVEPOINT sp_iso_${savepointIdx--}`);
            if (cmd === 'ROLLBACK') {
                if (savepointIdx > 0) return origClientQuery(`ROLLBACK TO SAVEPOINT sp_iso_${savepointIdx--}`);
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
        await origClientQuery('ROLLBACK');
        client.release();
    }
};

const makeRes = () => {
    const res = {
        statusCode: 200,
        body: null,
        status(code) {
            this.statusCode = code;
            return this;
        },
        json(payload) {
            this.body = payload;
            return this;
        }
    };
    return res;
};

const runMiddleware = (middleware, req) => new Promise((resolve) => {
    const res = makeRes();
    let nextCalled = false;
    middleware(req, res, () => {
        nextCalled = true;
        resolve({ nextCalled, res });
    }).then(() => {
        if (!nextCalled) resolve({ nextCalled, res });
    });
});

test('Strict Multi-Company & 3-Branch Isolation + Tally Reconciliation (rolled back)', async () => {
    await initAccountingSchema(pool);

    try {
        await withIsolatedTransaction(async (client) => {
            const ts = Date.now();

            // 1. Onboard Company A & Company B via createCompany
            const resCompA = makeRes();
            await createCompany({
                body: {
                    company_name: `Alpha Corp ${ts}`,
                    company_code: `ALP${String(ts).slice(-5)}`,
                    company_type: 'both',
                    phone_number: '9800000001',
                    email_id: `alpha_${ts}@example.com`,
                    admin_password: 'Password@123'
                },
                user: { role: 'super_admin', is_super_admin: true }
            }, resCompA);
            assert.equal(resCompA.statusCode, 201, `Company A failed: ${JSON.stringify(resCompA.body)}`);
            const compAId = resCompA.body.data.company_id;
            const brA1Query = await client.query(`SELECT branch_id FROM branches WHERE company_id = $1 ORDER BY branch_id ASC LIMIT 1`, [compAId]);
            const branchA1Id = brA1Query.rows[0]?.branch_id;
            assert.ok(compAId && branchA1Id);

            const resCompB = makeRes();
            await createCompany({
                body: {
                    company_name: `Beta Corp ${ts}`,
                    company_code: `BET${String(ts).slice(-5)}`,
                    company_type: 'both',
                    phone_number: '9800000002',
                    email_id: `beta_${ts}@example.com`,
                    admin_password: 'Password@123'
                },
                user: { role: 'super_admin', is_super_admin: true }
            }, resCompB);
            assert.equal(resCompB.statusCode, 201, `Company B failed: ${JSON.stringify(resCompB.body)}`);
            const compBId = resCompB.body.data.company_id;
            const brB1Query = await client.query(`SELECT branch_id FROM branches WHERE company_id = $1 ORDER BY branch_id ASC LIMIT 1`, [compBId]);
            const branchB1Id = brB1Query.rows[0]?.branch_id;
            assert.ok(compBId && branchB1Id);

            // 2. Create 2 more branches in Company A (total 3 branches in Company A)
            const resBrA2 = makeRes();
            await createBranch({
                scopeCompanyId: compAId,
                user: { company_id: compAId, role: 'Company Admin', is_super_admin: false },
                body: {
                    branch_name: 'South Branch',
                    branch_code: `BRS${String(ts).slice(-4)}`,
                    address: 'South St',
                    phone_number: '9800000003',
                    email_id: `south_${ts}@example.com`,
                    password: 'Password@123'
                }
            }, resBrA2);
            assert.equal(resBrA2.statusCode, 201, `Branch A2 failed: ${JSON.stringify(resBrA2.body)}`);
            const branchA2Id = resBrA2.body.data.branch.branch_id;

            const resBrA3 = makeRes();
            await createBranch({
                scopeCompanyId: compAId,
                user: { company_id: compAId, role: 'Company Admin', is_super_admin: false },
                body: {
                    branch_name: 'East Branch',
                    branch_code: `BRE${String(ts).slice(-4)}`,
                    address: 'East St',
                    phone_number: '9800000004',
                    email_id: `east_${ts}@example.com`,
                    password: 'Password@123'
                }
            }, resBrA3);
            assert.equal(resBrA3.statusCode, 201, `Branch A3 failed: ${JSON.stringify(resBrA3.body)}`);
            const branchA3Id = resBrA3.body.data.branch.branch_id;

            // Verify every branch has its own zero-balance Cash & Profit & Loss A/c and nothing else
            for (const [cid, bid] of [[compAId, branchA1Id], [compAId, branchA2Id], [compAId, branchA3Id], [compBId, branchB1Id]]) {
                const sysLedRes = await client.query(
                    `SELECT ledger_id, ledger_name, system_role, opening_balance, current_balance, branch_id
                     FROM ledgers WHERE company_id = $1 AND branch_id = $2`,
                    [cid, bid]
                );
                assert.equal(sysLedRes.rows.length, 2, `Branch ${bid} should initialize strictly with Cash and Profit & Loss A/c`);
                const roles = sysLedRes.rows.map((r) => r.system_role).sort();
                assert.deepEqual(roles, ['CASH', 'PROFIT_AND_LOSS']);
                for (const r of sysLedRes.rows) {
                    assert.equal(Number(r.opening_balance), 0);
                    assert.equal(Number(r.current_balance), 0);
                }
            }

            // Look up active FY & predefined groups in Company A
            const fyResA = await client.query(`SELECT financial_year_id FROM financial_years WHERE company_id = $1 LIMIT 1`, [compAId]);
            const fyAId = fyResA.rows[0].financial_year_id;
            const grpMapA = new Map();
            const grpRowsA = await client.query(`SELECT group_id, system_group_code FROM account_groups WHERE company_id = $1`, [compAId]);
            grpRowsA.rows.forEach((r) => {
                if (r.system_group_code) grpMapA.set(r.system_group_code, r.group_id);
            });
            const grpMapB = new Map();
            const grpRowsB = await client.query(`SELECT group_id, system_group_code FROM account_groups WHERE company_id = $1`, [compBId]);
            grpRowsB.rows.forEach((r) => {
                if (r.system_group_code) grpMapB.set(r.system_group_code, r.group_id);
            });

            // 3. Branch user RBAC + enforceTenantScope tampering checks
            const branch1User = { employee_id: null, company_id: compAId, branch_id: branchA1Id, role: 'Branch Admin', is_super_admin: false };
            const branch2User = { employee_id: null, company_id: compAId, branch_id: branchA2Id, role: 'Branch Admin', is_super_admin: false };
            const branch3User = { employee_id: null, company_id: compAId, branch_id: branchA3Id, role: 'Branch Admin', is_super_admin: false };
            const compAAdmin = { employee_id: null, company_id: compAId, branch_id: null, role: 'Company Admin', is_super_admin: false };

            // Branch 1 tries to pass Branch 2's branch_id -> 403
            const mw1 = await runMiddleware(enforceTenantScope, { user: branch1User, query: { branch_id: String(branchA2Id) }, body: {}, params: {} });
            assert.equal(mw1.nextCalled, false);
            assert.equal(mw1.res.statusCode, 403);

            // Branch 1 tries to pass Company B's company_id -> 403
            const mw2 = await runMiddleware(enforceTenantScope, { user: branch1User, query: { company_id: String(compBId) }, body: {}, params: {} });
            assert.equal(mw2.nextCalled, false);
            assert.equal(mw2.res.statusCode, 403);

            // Company A Admin tries to access Company B's branch_id -> 403
            const mw3 = await runMiddleware(enforceTenantScope, { user: compAAdmin, query: { branch_id: String(branchB1Id) }, body: {}, params: {} });
            assert.equal(mw3.nextCalled, false);
            assert.equal(mw3.res.statusCode, 403);

            // Branch user trying to create or bulk import branches -> 403
            const brCreateBlocked = makeRes();
            await createBranch({ user: branch1User, scopeCompanyId: compAId, body: { branch_name: 'Rogue' } }, brCreateBlocked);
            assert.equal(brCreateBlocked.statusCode, 403);

            const brBulkBlocked = makeRes();
            await bulkImportBranches({ user: branch1User, scopeCompanyId: compAId, body: { items: [{ branch_name: 'Rogue' }] } }, brBulkBlocked);
            assert.equal(brBulkBlocked.statusCode, 403);

            // Branch user listing branches sees ONLY their own branch
            const brListRes = makeRes();
            await getBranches({ user: branch1User, scopeCompanyId: compAId, scopeBranchId: branchA1Id, query: {} }, brListRes);
            assert.equal(brListRes.statusCode, 200);
            assert.equal(brListRes.body.data.length, 1);
            assert.equal(brListRes.body.data[0].branch_id, branchA1Id);

            // 4. Same custom group name & ledger name/code across Branch 1, Branch 2, and Company B must succeed independently!
            const createGrpFor = async (cid, bid, user) => {
                const res = makeRes();
                await createAccountGroup({
                    user,
                    scopeCompanyId: cid,
                    scopeBranchId: bid,
                    body: {
                        group_name: 'Branch Custom Debtors',
                        group_code: 'BR_DEBT_CUST',
                        parent_group_id: (cid === compAId ? grpMapA : grpMapB).get('SUNDRY_DEBTORS'),
                        branch_id: bid
                    }
                }, res);
                assert.equal(res.statusCode, 201, `Custom group creation failed for company ${cid} branch ${bid}: ${JSON.stringify(res.body)}`);
                return res.body.data;
            };

            const grpA1 = await createGrpFor(compAId, branchA1Id, branch1User);
            const grpA2 = await createGrpFor(compAId, branchA2Id, branch2User);
            const grpB1 = await createGrpFor(compBId, branchB1Id, { company_id: compBId, branch_id: branchB1Id, role: 'Branch Admin' });
            assert.equal(Number(grpA1.branch_id), Number(branchA1Id));
            assert.equal(Number(grpA2.branch_id), Number(branchA2Id));
            assert.equal(Number(grpB1.branch_id), Number(branchB1Id));

            // Create same ledger name/code "Alpha Client" inside Branch 1, Branch 2, and Company B Branch 1
            const createLedFor = async (cid, bid, user, grpId, opBal) => {
                const res = makeRes();
                await createLedger({
                    user,
                    scopeCompanyId: cid,
                    scopeBranchId: bid,
                    body: {
                        ledger_name: 'Alpha Client',
                        ledger_code: 'LED-ACLIENT',
                        group_id: grpId,
                        opening_balance: opBal,
                        opening_balance_type: 'DR',
                        branch_id: bid
                    }
                }, res);
                assert.equal(res.statusCode, 201, `Ledger creation failed for company ${cid} branch ${bid}: ${JSON.stringify(res.body)}`);
                return res.body.data;
            };

            const ledA1 = await createLedFor(compAId, branchA1Id, branch1User, grpA1.group_id, 5000);
            const ledA2 = await createLedFor(compAId, branchA2Id, branch2User, grpA2.group_id, 25000);
            const ledB1 = await createLedFor(compBId, branchB1Id, { company_id: compBId, branch_id: branchB1Id, role: 'Branch Admin' }, grpB1.group_id, 90000);

            // Same ledger name inside SAME branch MUST still fail 409
            const dupSameBranch = makeRes();
            await createLedger({
                user: branch1User,
                scopeCompanyId: compAId,
                scopeBranchId: branchA1Id,
                body: {
                    ledger_name: 'Alpha Client',
                    ledger_code: 'LED-ACLIENT-DUP',
                    group_id: grpA1.group_id,
                    branch_id: branchA1Id
                }
            }, dupSameBranch);
            assert.equal(dupSameBranch.statusCode, 409);

            // Cross-branch ledger read/update/delete/statement MUST return 404 for Branch 1 accessing Branch 2's ledger
            for (const fn of [getLedgerById, updateLedger, deleteLedger, getLedgerStatement]) {
                const crossRes = makeRes();
                await fn({
                    user: branch1User,
                    scopeCompanyId: compAId,
                    scopeBranchId: branchA1Id,
                    params: { ledger_id: String(ledA2.ledger_id) },
                    query: {},
                    body: { ledger_name: 'Hacked Name' }
                }, crossRes);
                assert.equal(crossRes.statusCode, 404, `Cross-branch access to ${fn.name} must be rejected with 404`);
            }

            // Branch 1 user viewing groups/ledgers MUST NOT see Branch 2's custom group or ledgers
            const grpListA1 = makeRes();
            await getAccountGroups({ user: branch1User, scopeCompanyId: compAId, scopeBranchId: branchA1Id, query: {} }, grpListA1);
            const grpIdsA1 = grpListA1.body.data.map((g) => Number(g.group_id));
            assert.ok(grpIdsA1.includes(Number(grpA1.group_id)));
            assert.ok(!grpIdsA1.includes(Number(grpA2.group_id)), 'Branch 1 must not see Branch 2 custom groups');

            const ledListA1 = makeRes();
            await getLedgers({ user: branch1User, scopeCompanyId: compAId, scopeBranchId: branchA1Id, query: {} }, ledListA1);
            assert.ok(ledListA1.body.data.every((l) => Number(l.branch_id) === Number(branchA1Id)));

            // 5. Database triggers MUST block cross-company & cross-branch linkage even if called directly via SQL
            await client.query('BEGIN');
            try {
                await assert.rejects(
                    client.query(`
                        INSERT INTO ledgers (company_id, branch_id, group_id, ledger_name, ledger_code)
                        VALUES ($1, $2, $3, 'CrossCoFail', 'XCF')
                    `, [compAId, branchB1Id, grpMapA.get('CURRENT_ASSETS')]),
                    /Cross-company branch assignment is prohibited/
                );
            } finally {
                await client.query('ROLLBACK');
            }

            await client.query('BEGIN');
            try {
                await assert.rejects(
                    client.query(`
                        INSERT INTO ledgers (company_id, branch_id, group_id, ledger_name, ledger_code)
                        VALUES ($1, $2, $3, 'CrossBrGrpFail', 'XBGF')
                    `, [compAId, branchA1Id, grpA2.group_id]),
                    /Cross-branch group assignment is prohibited/
                );
            } finally {
                await client.query('ROLLBACK');
            }

            // Cross-branch voucher posting must be rejected by Voucher controller & DB trigger
            const capResA1 = makeRes();
            await createLedger({
                user: branch1User,
                scopeCompanyId: compAId,
                scopeBranchId: branchA1Id,
                body: { ledger_name: 'Branch1 Capital', ledger_code: 'B1-CAP', group_id: grpMapA.get('CAPITAL_ACCOUNT'), opening_balance: 5000, opening_balance_type: 'CR', branch_id: branchA1Id }
            }, capResA1);
            assert.equal(capResA1.statusCode, 201);

            const cashA1Res = await client.query(`SELECT ledger_id FROM ledgers WHERE company_id = $1 AND branch_id = $2 AND system_role = 'CASH'`, [compAId, branchA1Id]);
            const cashA1Id = cashA1Res.rows[0].ledger_id;

            const crossPostRes = makeRes();
            await createVoucher({
                user: branch1User,
                scopeCompanyId: compAId,
                scopeBranchId: branchA1Id,
                headers: {},
                body: {
                    voucher_type_code: 'RECEIPT',
                    voucher_date: '2026-06-15',
                    financial_year_id: fyAId,
                    branch_id: branchA1Id,
                    lines: [
                        { ledger_id: cashA1Id, debit_amount: 1000, credit_amount: 0 },
                        { ledger_id: ledA2.ledger_id, debit_amount: 0, credit_amount: 1000 }
                    ]
                }
            }, crossPostRes);
            assert.equal(crossPostRes.statusCode, 403, 'Voucher in Branch 1 must reject posting to Branch 2 ledger');

            // 6. Tally XML Interchange isolation across Branch 1 and Branch 2 (same Master & Transaction XML imported separately into two branches!)
            const masterXml = `<?xml version="1.0" encoding="UTF-8"?>
<ENVELOPE>
  <HEADER><TALLYREQUEST>Import Data</TALLYREQUEST></HEADER>
  <BODY>
    <IMPORTDATA>
      <REQUESTDESC><REPORTNAME>All Masters</REPORTNAME></REQUESTDESC>
      <REQUESTDATA>
        <TALLYMESSAGE>
          <GROUP NAME="Term Loans Secured" ACTION="Create">
            <NAME>Term Loans Secured</NAME>
            <PARENT>Loans &amp; Advances (Liability)</PARENT>
            <GUID>guid-grp-tls-001</GUID>
          </GROUP>
        </TALLYMESSAGE>
        <TALLYMESSAGE>
          <LEDGER NAME="Owner Capital Acct" ACTION="Create">
            <NAME>Owner Capital Acct</NAME>
            <PARENT>Capital Account</PARENT>
            <GUID>guid-led-cap-001</GUID>
            <OPENINGBALANCE>100000.00</OPENINGBALANCE>
          </LEDGER>
        </TALLYMESSAGE>
        <TALLYMESSAGE>
          <LEDGER NAME="Bank OD Facility" ACTION="Create">
            <NAME>Bank OD Facility</NAME>
            <PARENT>Term Loans Secured</PARENT>
            <GUID>guid-led-loan-001</GUID>
            <OPENINGBALANCE>50000.00</OPENINGBALANCE>
          </LEDGER>
        </TALLYMESSAGE>
        <TALLYMESSAGE>
          <LEDGER NAME="Plant Machinery" ACTION="Create">
            <NAME>Plant Machinery</NAME>
            <PARENT>Fixed Assets</PARENT>
            <GUID>guid-led-fa-001</GUID>
            <OPENINGBALANCE>-150000.00</OPENINGBALANCE>
          </LEDGER>
        </TALLYMESSAGE>
        <TALLYMESSAGE>
          <LEDGER NAME="Branch Sales Rev" ACTION="Create">
            <NAME>Branch Sales Rev</NAME>
            <PARENT>Sales Accounts</PARENT>
            <GUID>guid-led-sal-001</GUID>
            <OPENINGBALANCE>0</OPENINGBALANCE>
          </LEDGER>
        </TALLYMESSAGE>
        <TALLYMESSAGE>
          <LEDGER NAME="Office Utilities" ACTION="Create">
            <NAME>Office Utilities</NAME>
            <PARENT>Indirect Expenses</PARENT>
            <GUID>guid-led-exp-001</GUID>
            <OPENINGBALANCE>0</OPENINGBALANCE>
          </LEDGER>
        </TALLYMESSAGE>
      </REQUESTDATA>
    </IMPORTDATA>
  </BODY>
</ENVELOPE>`;

            const txnXml = `<?xml version="1.0" encoding="UTF-8"?>
<ENVELOPE>
  <HEADER><TALLYREQUEST>Import Data</TALLYREQUEST></HEADER>
  <BODY>
    <IMPORTDATA>
      <REQUESTDESC><REPORTNAME>Day Book</REPORTNAME></REQUESTDESC>
      <REQUESTDATA>
        <TALLYMESSAGE>
          <VOUCHER ACTION="Create">
            <DATE>20260710</DATE>
            <VOUCHERTYPENAME>Sales</VOUCHERTYPENAME>
            <VOUCHERNUMBER>SAL-T-01</VOUCHERNUMBER>
            <GUID>guid-vch-001</GUID>
            <ALLLEDGERENTRIES.LIST>
              <LEDGERNAME>Cash</LEDGERNAME>
              <ISDEEMEDPOSITIVE>Yes</ISDEEMEDPOSITIVE>
              <AMOUNT>-12000.00</AMOUNT>
            </ALLLEDGERENTRIES.LIST>
            <ALLLEDGERENTRIES.LIST>
              <LEDGERNAME>Branch Sales Rev</LEDGERNAME>
              <ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE>
              <AMOUNT>12000.00</AMOUNT>
            </ALLLEDGERENTRIES.LIST>
          </VOUCHER>
        </TALLYMESSAGE>
        <TALLYMESSAGE>
          <VOUCHER ACTION="Create">
            <DATE>20260715</DATE>
            <VOUCHERTYPENAME>Payment</VOUCHERTYPENAME>
            <VOUCHERNUMBER>PAY-T-01</VOUCHERNUMBER>
            <GUID>guid-vch-002</GUID>
            <ALLLEDGERENTRIES.LIST>
              <LEDGERNAME>Office Utilities</LEDGERNAME>
              <ISDEEMEDPOSITIVE>Yes</ISDEEMEDPOSITIVE>
              <AMOUNT>-4000.00</AMOUNT>
            </ALLLEDGERENTRIES.LIST>
            <ALLLEDGERENTRIES.LIST>
              <LEDGERNAME>Cash</LEDGERNAME>
              <ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE>
              <AMOUNT>4000.00</AMOUNT>
            </ALLLEDGERENTRIES.LIST>
          </VOUCHER>
        </TALLYMESSAGE>
      </REQUESTDATA>
    </IMPORTDATA>
  </BODY>
</ENVELOPE>`;

            const impB1M = await executeTallyXmlImport(client, compAId, branch1User.employee_id, {
                moduleType: 'MASTER_DATA',
                xmlContent: masterXml,
                branchId: branchA1Id
            });
            assert.equal(impB1M.summary.groups_created, 1);
            assert.equal(impB1M.summary.ledgers_created, 5);

            const impB1T = await executeTallyXmlImport(client, compAId, branch1User.employee_id, {
                moduleType: 'DAY_BOOK',
                xmlContent: txnXml,
                branchId: branchA1Id
            });
            assert.equal(impB1T.summary.vouchers_created, 2);

            // Re-importing the exact same GUIDs into Branch 2 MUST succeed independently without skipping or updating Branch 1!
            const impB2M = await executeTallyXmlImport(client, compAId, branch2User.employee_id, {
                moduleType: 'MASTER_DATA',
                xmlContent: masterXml,
                branchId: branchA2Id
            });
            assert.equal(impB2M.summary.groups_created, 1);
            assert.equal(impB2M.summary.ledgers_created, 5);

            const impB2T = await executeTallyXmlImport(client, compAId, branch2User.employee_id, {
                moduleType: 'DAY_BOOK',
                xmlContent: txnXml,
                branchId: branchA2Id
            });
            assert.equal(impB2T.summary.vouchers_created, 2);

            // Verify Branch 2 reports are completely isolated from Branch 1 (Branch 1 has Alpha Client 5k + Branch1 Cap 5k; Branch 2 has Alpha Client 25k)
            const tbB1Res = makeRes();
            await getTrialBalance({ user: branch1User, scopeCompanyId: compAId, scopeBranchId: branchA1Id, query: { financial_year_id: fyAId } }, tbB1Res);
            assert.equal(tbB1Res.statusCode, 200);
            assert.equal(tbB1Res.body.data.totals.is_balanced, true, 'Branch 1 Trial Balance must be balanced');
            // Tally Primary groups check: Loans (Liability) must include Term Loans Secured via "Loans & Advances (Liability)" alias!
            const tbB1LoanRow = tbB1Res.body.data.group_summary.find((g) => g.system_group_code === 'LOANS_LIABILITY');
            assert.ok(tbB1LoanRow, 'Loans & Advances (Liability) must map to LOANS_LIABILITY');
            assert.equal(Number(tbB1LoanRow.closing_credit), 50000);

            const tbB2Res = makeRes();
            await getTrialBalance({ user: branch2User, scopeCompanyId: compAId, scopeBranchId: branchA2Id, query: { financial_year_id: fyAId } }, tbB2Res);
            assert.equal(tbB2Res.statusCode, 200);
            // Branch 2 has Alpha Client (25k DR) without matching 25k CR, so opening_difference = 25000, showing Branch 1 & Branch 2 are NOT merged!
            assert.equal(Number(tbB1Res.body.data.totals.opening_difference), 0);
            assert.equal(Number(tbB2Res.body.data.totals.opening_difference), 25000);
            assert.equal(tbB2Res.body.data.totals.has_opening_difference, true);

            // Branch 3 (empty 3rd branch) must have ZERO transactions, ZERO balances, ZERO leaks!
            const tbB3Res = makeRes();
            await getTrialBalance({ user: branch3User, scopeCompanyId: compAId, scopeBranchId: branchA3Id, query: { financial_year_id: fyAId } }, tbB3Res);
            assert.equal(tbB3Res.statusCode, 200);
            assert.equal(Number(tbB3Res.body.data.totals.total_debit), 0);
            assert.equal(Number(tbB3Res.body.data.totals.total_credit), 0);

            const pnlB1 = makeRes();
            await getProfitAndLoss({ user: branch1User, scopeCompanyId: compAId, scopeBranchId: branchA1Id, query: { financial_year_id: fyAId } }, pnlB1);
            assert.equal(pnlB1.statusCode, 200);
            assert.equal(Number(pnlB1.body.data.profit_and_loss.net_profit), 8000, 'Branch 1 Net Profit should be 12000 - 4000 = 8000 (not 16000)');

            const bsB1 = makeRes();
            await getBalanceSheet({ user: branch1User, scopeCompanyId: compAId, scopeBranchId: branchA1Id, query: { financial_year_id: fyAId } }, bsB1);
            assert.equal(bsB1.statusCode, 200);
            assert.equal(Number(bsB1.body.data.summary.difference), 0, 'Branch 1 Balance Sheet must reconcile strictly to 0');
            assert.equal(bsB1.body.data.summary.is_balanced, true);

            const dbB3 = makeRes();
            await getDayBook({ user: branch3User, scopeCompanyId: compAId, scopeBranchId: branchA3Id, query: { financial_year_id: fyAId } }, dbB3);
            assert.equal(dbB3.statusCode, 200);
            assert.equal(dbB3.body.data.vouchers.length, 0, 'Untouched Branch 3 Day Book must be completely empty');

            // Export Tally XML for Branch 1 must count ONLY Branch 1 vouchers (2, not 4)
            const expB1Xml = await exportTallyXml(client, compAId, { moduleType: 'AUTO_DETECT', branchId: branchA1Id });
            const vchMatches = expB1Xml.match(/<VOUCHER /g) || [];
            assert.equal(vchMatches.length, 2, 'Tally export for Branch 1 must export ONLY Branch 1 vouchers');
        });
    } finally {
        await pool.end();
    }
});
