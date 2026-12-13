import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import jwt from 'jsonwebtoken';
import pool from '../src/config/database.js';
import { config } from '../src/config/env.js';
import { initAccountingSchema } from '../src/config/accounting_schema.js';
import app from '../src/app.js';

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
            if (cmd === 'BEGIN') return origClientQuery(`SAVEPOINT sp_rbac_${++savepointIdx}`);
            if (cmd === 'COMMIT') return origClientQuery(`RELEASE SAVEPOINT sp_rbac_${savepointIdx--}`);
            if (cmd === 'ROLLBACK') {
                if (savepointIdx > 0) return origClientQuery(`ROLLBACK TO SAVEPOINT sp_rbac_${savepointIdx--}`);
                return { rows: [] };
            }
        }
        return origClientQuery(sql, params);
    };

    const server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    const baseUrl = `http://127.0.0.1:${port}`;

    const apiReq = async (routePath, { method = 'GET', token = null, body = null, headers = {} } = {}) => {
        const reqHeaders = { ...headers };
        if (token) reqHeaders.Authorization = `Bearer ${token}`;
        let payloadBody;
        if (body !== null && body !== undefined) {
            if (typeof body === 'string') {
                payloadBody = body;
            } else {
                reqHeaders['Content-Type'] = 'application/json';
                payloadBody = JSON.stringify(body);
            }
        }
        const resp = await fetch(`${baseUrl}${routePath}`, {
            method,
            headers: reqHeaders,
            body: payloadBody
        });
        const text = await resp.text();
        let json = null;
        try {
            json = JSON.parse(text);
        } catch {
            json = { raw: text };
        }
        return { status: resp.status, body: json, text };
    };

    try {
        return await runFn({ client, apiReq });
    } finally {
        await new Promise((resolve) => server.close(resolve));
        pool.connect = origConnect;
        pool.query = origQuery;
        client.query = origClientQuery;
        await origClientQuery('ROLLBACK');
        client.release();
    }
};

test('Stage 16 Security & RBAC: Super Admin, Company Admin, Branch Admin, JWT/Session Revocation & Cross-Tenant Isolation', async () => {
    await initAccountingSchema(pool);

    await withIsolatedTransaction(async ({ client, apiReq }) => {
        const ts = Date.now();
        const suffix = String(ts).slice(-6);

        // ------------------------------------------------------------------
        // 1. Unauthenticated requests MUST return 401
        // ------------------------------------------------------------------
        for (const p of ['/api/auth/verify', '/api/companies', '/api/branches', '/api/accounting/reports/trial-balance']) {
            const unauth = await apiReq(p);
            assert.equal(unauth.status, 401, `Expected 401 for unauthenticated GET ${p}, got ${unauth.status}`);
        }

        // ------------------------------------------------------------------
        // 2. Real Super Admin Authentication (.env credentials) & Least Privilege
        // ------------------------------------------------------------------
        const badSa = await apiReq('/api/auth/login', {
            method: 'POST',
            body: { email: config.superAdmin.email, password: 'WrongPassword!999' }
        });
        assert.equal(badSa.status, 401);

        const saLogin = await apiReq('/api/auth/login', {
            method: 'POST',
            body: { email: config.superAdmin.email, password: config.superAdmin.password }
        });
        assert.equal(saLogin.status, 200, `Super Admin login failed: ${JSON.stringify(saLogin.body)}`);
        const saToken = saLogin.body.data.token;
        assert.equal(saLogin.body.data.user.canonical_role, 'SUPER_ADMIN');
        assert.equal(saLogin.body.data.user.company_id, null);
        assert.equal(saLogin.body.data.user.branch_id, null);

        // Create isolated Companies A & B via Super Admin HTTP API
        const compARes = await apiReq('/api/companies', {
            method: 'POST',
            token: saToken,
            body: {
                company_name: `Alpha Sec Corp ${suffix}`,
                company_code: `ASC${suffix}`,
                company_type: 'both',
                phone_number: `91${suffix}01`,
                email_id: `alpha_admin_${suffix}@example.com`,
                admin_password: 'Password@123'
            }
        });
        assert.equal(compARes.status, 201, `Create Company A failed: ${JSON.stringify(compARes.body)}`);
        const compAId = compARes.body.data.company_id;

        const compBRes = await apiReq('/api/companies', {
            method: 'POST',
            token: saToken,
            body: {
                company_name: `Beta Sec Corp ${suffix}`,
                company_code: `BSC${suffix}`,
                company_type: 'manufacturing',
                phone_number: `91${suffix}02`,
                email_id: `beta_admin_${suffix}@example.com`,
                admin_password: 'Password@123'
            }
        });
        assert.equal(compBRes.status, 201);
        const compBId = compBRes.body.data.company_id;

        // Super Admin Company Overview includes branch counts, status summary & Company Admin info
        const overviewRes = await apiReq('/api/companies', { token: saToken });
        assert.equal(overviewRes.status, 200);
        assert.ok(overviewRes.body.summary.total_companies >= 2);
        const overviewCompA = overviewRes.body.data.find((c) => Number(c.company_id) === Number(compAId));
        assert.ok(overviewCompA);
        assert.equal(overviewCompA.company_admin.email, `alpha_admin_${suffix}@example.com`);
        assert.equal(overviewCompA.company_admin.password, undefined);

        // Super Admin RESTRICTIONS: NO accounting, NO vouchers, NO ledgers, NO Trial Balance/P&L/BS, NO XML, NO branch operational endpoints
        const saForbiddenPaths = [
            '/api/branches',
            '/api/accounting/groups',
            '/api/accounting/ledgers',
            '/api/accounting/vouchers',
            '/api/accounting/reports/trial-balance',
            '/api/accounting/reports/profit-loss',
            '/api/accounting/reports/balance-sheet',
            '/api/accounting/reports/day-book',
            '/api/accounting/tally-imports/export',
            '/api/sales/invoices',
            '/api/purchases/invoices',
            '/api/employees'
        ];
        for (const p of saForbiddenPaths) {
            const blocked = await apiReq(p, { token: saToken });
            assert.equal(blocked.status, 403, `Super Admin must receive 403 on ${p}, got ${blocked.status}`);
        }

        // ------------------------------------------------------------------
        // 3. Company Admin Authentication, Branch Management & Accounting Denial
        // ------------------------------------------------------------------
        const caLogin = await apiReq('/api/auth/login', {
            method: 'POST',
            body: { email: `alpha_admin_${suffix}@example.com`, password: 'Password@123' }
        });
        assert.equal(caLogin.status, 200);
        const caToken = caLogin.body.data.token;
        assert.equal(caLogin.body.data.user.canonical_role, 'COMPANY_ADMIN');
        assert.equal(Number(caLogin.body.data.user.company_id), Number(compAId));
        assert.equal(caLogin.body.data.user.branch_id, null);

        // Company Admin can view ONLY own company profile & branches
        const myCompRes = await apiReq('/api/companies/my-company', { token: caToken });
        assert.equal(myCompRes.status, 200);
        assert.equal(Number(myCompRes.body.data.company_id), Number(compAId));

        // Company Admin creates two Branches (Branch A1 & Branch A2) with Branch Admins
        const brA1Create = await apiReq('/api/branches', {
            method: 'POST',
            token: caToken,
            body: {
                branch_name: 'Alpha North Branch',
                branch_code: `ANB${suffix}`,
                address: 'North Ave',
                phone_number: `92${suffix}01`,
                email_id: `branch_a1_${suffix}@example.com`,
                password: 'Password@123'
            }
        });
        assert.equal(brA1Create.status, 201);
        assert.equal(brA1Create.body.data.employee.password, undefined, 'Create branch must NEVER return hashed password');
        const branchA1Id = brA1Create.body.data.branch.branch_id;

        const brA2Create = await apiReq('/api/branches', {
            method: 'POST',
            token: caToken,
            body: {
                branch_name: 'Alpha South Branch',
                branch_code: `ASB${suffix}`,
                address: 'South Ave',
                phone_number: `92${suffix}02`,
                email_id: `branch_a2_${suffix}@example.com`,
                password: 'Password@123'
            }
        });
        assert.equal(brA2Create.status, 201);
        const branchA2Id = brA2Create.body.data.branch.branch_id;

        // Company Admin lists branches of Company A (includes summary + Branch Admin details)
        const brListCA = await apiReq(`/api/branches/company?company_id=${compAId}`, { token: caToken });
        assert.equal(brListCA.status, 200);
        assert.ok(brListCA.body.summary.total_branches >= 3);

        // Company Admin CANNOT access Super Admin routes or another Company (Company B)
        for (const p of ['/api/companies', `/api/companies/${compBId}`, `/api/branches/company?company_id=${compBId}`]) {
            const blocked = await apiReq(p, { token: caToken });
            assert.equal(blocked.status, 403, `Company Admin must get 403 on ${p}, got ${blocked.status}`);
        }
        const createOtherComp = await apiReq('/api/companies', {
            method: 'POST',
            token: caToken,
            body: { company_name: 'Rogue Co', company_code: `ROG${suffix}`, phone_number: '9999999999', email_id: 'r@x.co', admin_password: 'Password@123' }
        });
        assert.equal(createOtherComp.status, 403);

        // Company Admin CANNOT impersonate/access Branch Accounting, Vouchers, Reports, or XML Interchange
        const caForbiddenAccounting = [
            '/api/accounting/ledgers',
            '/api/accounting/vouchers',
            '/api/accounting/reports/trial-balance',
            '/api/accounting/reports/profit-loss',
            '/api/accounting/reports/balance-sheet',
            '/api/accounting/reports/day-book',
            '/api/accounting/tally-imports/export',
            '/api/sales/invoices',
            '/api/purchases/invoices'
        ];
        for (const p of caForbiddenAccounting) {
            const blocked = await apiReq(p, { token: caToken });
            assert.equal(blocked.status, 403, `Company Admin must get 403 on branch accounting ${p}, got ${blocked.status}`);
        }

        // ------------------------------------------------------------------
        // 4. Branch Admin Login, Operations & Strict Branch Switching Prevention
        // ------------------------------------------------------------------
        const ba1Login = await apiReq('/api/auth/login', {
            method: 'POST',
            body: { email: `branch_a1_${suffix}@example.com`, password: 'Password@123' }
        });
        assert.equal(ba1Login.status, 200);
        const ba1Token = ba1Login.body.data.token;
        assert.equal(ba1Login.body.data.user.canonical_role, 'BRANCH_ADMIN');
        assert.equal(Number(ba1Login.body.data.user.company_id), Number(compAId));
        assert.equal(Number(ba1Login.body.data.user.branch_id), Number(branchA1Id));

        const ba2Login = await apiReq('/api/auth/login', {
            method: 'POST',
            body: { email: `branch_a2_${suffix}@example.com`, password: 'Password@123' }
        });
        assert.equal(ba2Login.status, 200);
        const ba2Token = ba2Login.body.data.token;

        // Branch A1 cannot access Super Admin or Company Admin endpoints
        assert.equal((await apiReq('/api/companies', { token: ba1Token })).status, 403);
        assert.equal((await apiReq('/api/branches', { method: 'POST', token: ba1Token, body: { branch_name: 'Illegal' } })).status, 403);
        assert.equal((await apiReq(`/api/branches/${branchA1Id}`, { method: 'PUT', token: ba1Token, body: { branch_name: 'Hacked' } })).status, 403);
        assert.equal((await apiReq(`/api/branches/${branchA2Id}`, { token: ba1Token })).status, 403);

        // GET /api/branches for Branch A1 returns strictly ONLY Branch A1
        const ba1Branches = await apiReq('/api/branches', { token: ba1Token });
        assert.equal(ba1Branches.status, 200);
        assert.equal(ba1Branches.body.data.length, 1);
        assert.equal(Number(ba1Branches.body.data[0].branch_id), Number(branchA1Id));

        // Branch switching attempts via query params, body, or custom headers MUST FAIL with 403
        assert.equal((await apiReq(`/api/accounting/ledgers?branch_id=${branchA2Id}`, { token: ba1Token })).status, 403);
        assert.equal((await apiReq('/api/accounting/ledgers', { token: ba1Token, headers: { 'x-branch-id': String(branchA2Id) } })).status, 403);
        assert.equal((await apiReq(`/api/accounting/reports/trial-balance?company_id=${compBId}`, { token: ba1Token })).status, 403);
        assert.equal((await apiReq('/api/accounting/reports/trial-balance', { token: ba1Token, headers: { 'x-company-id': String(compBId) } })).status, 403);

        // Branch A2 creates a custom ledger & voucher, Branch A1 creates its own isolated ledger
        const grpResA2 = await apiReq('/api/accounting/groups', { token: ba2Token });
        assert.equal(grpResA2.status, 200);
        const debtorGrpA2 = grpResA2.body.data.find((g) => g.system_group_code === 'SUNDRY_DEBTORS');
        assert.ok(debtorGrpA2);

        const ledA2Create = await apiReq('/api/accounting/ledgers', {
            method: 'POST',
            token: ba2Token,
            body: {
                ledger_name: `Branch2 Secret Debtor ${suffix}`,
                ledger_code: `B2SD-${suffix}`,
                group_id: debtorGrpA2.group_id,
                opening_balance: 5000,
                opening_balance_type: 'DR'
            }
        });
        assert.equal(ledA2Create.status, 201);
        const ledA2Id = ledA2Create.body.data.ledger_id;

        // Branch A1 attempting direct resource IDOR against Branch A2 ledger/role/department/employee MUST fail (403/404)
        assert.equal((await apiReq(`/api/accounting/ledgers/${ledA2Id}`, { token: ba1Token })).status, 404);
        assert.equal((await apiReq(`/api/accounting/ledgers/${ledA2Id}`, { method: 'DELETE', token: ba1Token })).status, 404);
        assert.equal((await apiReq(`/api/roles/getRolesByBranch/${branchA2Id}`, { token: ba1Token })).status, 403);
        assert.equal((await apiReq(`/api/departments/branch/${branchA2Id}`, { token: ba1Token })).status, 403);

        // Branch A1 creating an employee cannot read Branch A2's Branch Admin via employee IDOR
        const ba2EmpId = ba2Login.body.data.user.employee_id;
        assert.equal((await apiReq(`/api/employees/${ba2EmpId}`, { token: ba1Token })).status, 404);
        assert.equal((await apiReq(`/api/employees/reset-password/${ba2EmpId}`, { method: 'PUT', token: ba1Token })).status, 404);

        // Branch A1 Trial Balance & XML Export MUST NOT include Branch A2's ledger!
        const tbA1 = await apiReq('/api/accounting/reports/trial-balance?as_on_date=2026-12-31', { token: ba1Token });
        assert.equal(tbA1.status, 200);
        const tbA1LedNames = (tbA1.body.data?.ledgers || []).map((l) => l.ledger_name);
        assert.ok(!tbA1LedNames.includes(`Branch2 Secret Debtor ${suffix}`), 'Branch 1 Trial Balance must not include Branch 2 ledger');

        const expA1 = await apiReq('/api/accounting/tally-imports/export?module_type=AUTO_DETECT', { token: ba1Token });
        assert.equal(expA1.status, 200);
        assert.ok(!expA1.text.includes(`Branch2 Secret Debtor ${suffix}`), 'Branch 1 XML export must not leak Branch 2 ledger');

        // ------------------------------------------------------------------
        // 5. JWT Tampering, Logout Revocation & Account/Branch Deactivation
        // ------------------------------------------------------------------
        const tamperedJwt = jwt.sign(
            { ...ba1Login.body.data.user, role: 'super_admin', is_super_admin: true, canonical_role: 'SUPER_ADMIN' },
            'wrong-secret-key'
        );
        assert.equal((await apiReq('/api/companies', { token: tamperedJwt })).status, 401);

        // Revoke Branch A2 session via explicit logout -> reusing old token MUST fail 401
        const ba2VerifyBefore = await apiReq('/api/auth/verify', { token: ba2Token });
        assert.equal(ba2VerifyBefore.status, 200);
        const ba2Logout = await apiReq('/api/auth/logout', { method: 'POST', token: ba2Token });
        assert.equal(ba2Logout.status, 200);
        const ba2VerifyAfter = await apiReq('/api/auth/verify', { token: ba2Token });
        assert.equal(ba2VerifyAfter.status, 401, 'Token must be rejected immediately after /auth/logout');

        // Company Admin deactivates Branch A1 -> Branch A1 active session MUST immediately return 401 AND new login MUST return 403
        const deactBrA1 = await apiReq(`/api/branches/${branchA1Id}/status`, {
            method: 'PATCH',
            token: caToken,
            body: { is_active: false }
        });
        assert.equal(deactBrA1.status, 200);
        assert.equal((await apiReq('/api/accounting/ledgers', { token: ba1Token })).status, 401);
        const ba1ReloginBlocked = await apiReq('/api/auth/login', {
            method: 'POST',
            body: { email: `branch_a1_${suffix}@example.com`, password: 'Password@123' }
        });
        assert.equal(ba1ReloginBlocked.status, 403);

        // Super Admin deactivates Company A -> Company Admin active session MUST immediately return 401 AND new login MUST return 403
        const deactCompA = await apiReq(`/api/companies/${compAId}/status`, {
            method: 'PATCH',
            token: saToken,
            body: { is_active: false }
        });
        assert.equal(deactCompA.status, 200);
        assert.equal((await apiReq('/api/branches', { token: caToken })).status, 401);
        const caReloginBlocked = await apiReq('/api/auth/login', {
            method: 'POST',
            body: { email: `alpha_admin_${suffix}@example.com`, password: 'Password@123' }
        });
        assert.equal(caReloginBlocked.status, 403);

        // ------------------------------------------------------------------
        // 6. Database Trigger Integrity: Cross-Company Branch Reference Blocked
        // ------------------------------------------------------------------
        await client.query('BEGIN');
        try {
            await assert.rejects(
                client.query(
                    `INSERT INTO employees (company_id, branch_id, first_name, employee_code, email, phone_number, password)
                     VALUES ($1, $2, 'CrossCoEmp', $3, $4, $5, 'x')`,
                    [compBId, branchA1Id, `CCE-${suffix}`, `cce_${suffix}@example.com`, `93${suffix}99`]
                ),
                /Cross-company branch assignment is prohibited/
            );
        } finally {
            await client.query('ROLLBACK');
        }
    });
});

test('Stage 14 Frontend Menu & Branch Switcher Removal Structural Contracts', () => {
    const saSidebar = fs.readFileSync(path.resolve('../frontend/src/components/layout/SuperAdmin/Sidebar.jsx'), 'utf8');
    assert.ok(saSidebar.includes('Company Overview'));
    assert.ok(saSidebar.includes('Add Company'));
    assert.ok(!saSidebar.includes('Data Import / Export'));

    const caSidebar = fs.readFileSync(path.resolve('../frontend/src/components/layout/CompanyAdmin/Sidebar.jsx'), 'utf8');
    assert.ok(caSidebar.includes('Company Dashboard'));
    assert.ok(caSidebar.includes('Add Branch'));
    assert.ok(!caSidebar.includes('Trial Balance'));
    assert.ok(!caSidebar.includes('Profit & Loss'));
    assert.ok(!caSidebar.includes('Balance Sheet'));
    assert.ok(!caSidebar.includes('Voucher Entry'));

    const headerFile = fs.readFileSync(path.resolve('../frontend/src/components/layout/TectumWorkspaceHeader.jsx'), 'utf8');
    assert.ok(!headerFile.includes('canSwitchBranch'));
    assert.ok(!headerFile.includes('tectum:branch-change'));
});

test('Teardown database pool for rbac-tenant-isolation suite', async () => {
    await pool.end();
});
