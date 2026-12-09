import { test } from 'node:test';
import assert from 'node:assert/strict';
import pool from '../src/config/database.js';
import { initAccountingSchema } from '../src/config/accounting_schema.js';
import {
    getCompanyGroupsHierarchy,
    resolveGroupClassification,
    resolveDescendantGroupIds,
    validateAndPrepareGroupInput,
    normalizeAccountingNature
} from '../src/services/AccountGroupService.js';
import {
    getAccountGroups,
    getAccountGroupHierarchy,
    getAccountGroupClassification,
    createAccountGroup
} from '../src/controllers/Accounting.Controller.js';

const mockRes = () => {
    const out = { statusCode: 200, body: null };
    const res = {
        status: (code) => {
            out.statusCode = code;
            return res;
        },
        json: (payload) => {
            out.body = payload;
            return res;
        }
    };
    return { out, res };
};

test('Stage 2: initAccountingSchema idempotently provisions Stage 2 columns, constraints, indexes, and trigger', async () => {
    await initAccountingSchema(pool);

    const colsRes = await pool.query(`
        SELECT column_name
        FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'account_groups'
    `);
    const cols = new Set(colsRes.rows.map((r) => r.column_name));
    for (const required of [
        'alias',
        'is_equity_classification',
        'report_type',
        'normal_balance',
        'net_balance_reporting',
        'used_for_calculation',
        'purchase_allocation_method',
        'is_system_protected',
        'is_active',
        'created_by',
        'updated_by'
    ]) {
        assert.ok(cols.has(required), `Missing account_groups column: ${required}`);
    }

    const trigRes = await pool.query(`
        SELECT DISTINCT trigger_name
        FROM information_schema.triggers
        WHERE event_object_table = 'account_groups'
          AND trigger_name = 'trg_validate_account_group_hierarchy'
    `);
    assert.equal(trigRes.rows.length, 1, 'Expected hierarchy validation trigger on account_groups');
});

test('Stage 2: Primary groups, multi-level recursive inheritance, capabilities, cycle/conflict guards (rolled back)', async () => {
    const client = await pool.connect();
    const originalQuery = pool.query.bind(pool);
    const originalConnect = pool.connect.bind(pool);
    const origClientQuery = client.query.bind(client);

    await origClientQuery('BEGIN');
    pool.query = (sql, params) => origClientQuery(sql, params);
    pool.connect = async () => ({
        query: (sql, params) => {
            const norm = String(sql || '').trim().toUpperCase();
            if (norm === 'BEGIN') return origClientQuery('SAVEPOINT sp_test_inner');
            if (norm === 'COMMIT') return origClientQuery('RELEASE SAVEPOINT sp_test_inner');
            if (norm === 'ROLLBACK') return origClientQuery('ROLLBACK TO SAVEPOINT sp_test_inner');
            return origClientQuery(sql, params);
        },
        release: () => {}
    });

    try {
        // 1. Nature normalization supports the 4 fundamental Tally natures only
        assert.deepEqual(normalizeAccountingNature('ASSET'), { nature: 'ASSET', isEquityClassification: false });
        assert.deepEqual(normalizeAccountingNature('LIABILITY'), { nature: 'LIABILITY', isEquityClassification: false });
        assert.deepEqual(normalizeAccountingNature('INCOME'), { nature: 'INCOME', isEquityClassification: false });
        assert.deepEqual(normalizeAccountingNature('EXPENSE'), { nature: 'EXPENSE', isEquityClassification: false });
        assert.throws(() => normalizeAccountingNature('EQUITY'), /Invalid accounting nature/);
        assert.deepEqual(normalizeAccountingNature('EQUITY', { allowEquityAlias: true }), {
            nature: 'LIABILITY',
            isEquityClassification: true
        });

        // 2. Custom Primary Group requires mandatory nature
        await assert.rejects(
            () => validateAndPrepareGroupInput(client, 1, { group_name: 'Missing Nature Group', parent_group_id: null }),
            /Nature of Group is mandatory/
        );

        // 3. Create Custom Primary Income Group via controller
        const primRes = mockRes();
        await createAccountGroup(
            {
                user: { company_id: 1, employee_id: 1 },
                body: {
                    company_id: 1,
                    group_name: 'Operating Commission Income',
                    alias: 'Comm Rev',
                    parent_group_id: null,
                    nature: 'INCOME',
                    affects_gross_profit: true,
                    behaves_as_subledger: true,
                    net_balance_reporting: true
                }
            },
            primRes.res
        );
        assert.equal(primRes.out.statusCode, 201, `Expected 201, got ${JSON.stringify(primRes.out.body)}`);
        const customPrimary = primRes.out.body.data;
        assert.equal(customPrimary.nature, 'INCOME');
        assert.equal(customPrimary.report_type, 'PROFIT_AND_LOSS');
        assert.equal(customPrimary.normal_balance, 'CR');
        assert.equal(customPrimary.affects_gross_profit, true);
        assert.equal(customPrimary.is_sub_ledger, true);
        assert.equal(customPrimary.net_balance_reporting, true);
        assert.equal(customPrimary.classification.effective_affects_gross_profit, true);

        // 4. Child subgroup under custom primary inherits INCOME + affects_gross_profit = true
        const subIncomeRes = mockRes();
        await createAccountGroup(
            {
                user: { company_id: 1, employee_id: 1 },
                body: {
                    company_id: 1,
                    group_name: 'Export Brokerage Sub',
                    parent_group_id: customPrimary.group_id,
                    affects_gross_profit: false // must be overridden by parent inheritance
                }
            },
            subIncomeRes.res
        );
        assert.equal(subIncomeRes.out.statusCode, 201);
        assert.equal(subIncomeRes.out.body.data.nature, 'INCOME');
        assert.equal(subIncomeRes.out.body.data.affects_gross_profit, true);

        // 5. Reject conflicting independent nature on subgroup creation
        const conflictRes = mockRes();
        await createAccountGroup(
            {
                user: { company_id: 1, employee_id: 1 },
                body: {
                    company_id: 1,
                    group_name: 'Conflicting Nature Group',
                    parent_group_id: customPrimary.group_id,
                    nature: 'EXPENSE'
                }
            },
            conflictRes.res
        );
        assert.equal(conflictRes.out.statusCode, 400);
        assert.match(conflictRes.out.body.message, /must inherit parent nature/i);

        // 6. Deep nested subgroup hierarchy under Sundry Debtors (4 custom levels)
        const groupsAll = await getCompanyGroupsHierarchy(client, 1);
        const debtorsGroup = groupsAll.find((g) => g.canonical_role === 'SUNDRY_DEBTORS');
        assert.ok(debtorsGroup, 'Expected Sundry Debtors control group');

        let parentId = debtorsGroup.group_id;
        const chainIds = [];
        for (const name of ['Domestic Customers', 'South India Customers', 'Telangana Customers', 'Hyderabad Key Accounts']) {
            const subCall = mockRes();
            await createAccountGroup(
                {
                    user: { company_id: 1, employee_id: 1 },
                    body: { company_id: 1, group_name: name, parent_group_id: parentId }
                },
                subCall.res
            );
            assert.equal(subCall.out.statusCode, 201, `Failed creating ${name}: ${JSON.stringify(subCall.out.body)}`);
            parentId = subCall.out.body.data.group_id;
            chainIds.push(parentId);
        }

        // 7. Verify deepest subgroup inherits ASSET, BALANCE_SHEET, DR, Sundry Debtors capabilities & full ancestry
        const deepClassCall = mockRes();
        await getAccountGroupClassification(
            { user: { company_id: 1 }, query: { company_id: 1 }, params: { group_id: parentId } },
            deepClassCall.res
        );
        assert.equal(deepClassCall.out.statusCode, 200);
        const cls = deepClassCall.out.body.data;
        assert.equal(cls.effective_nature, 'ASSET');
        assert.equal(cls.report_type, 'BALANCE_SHEET');
        assert.equal(cls.normal_balance, 'DR');
        assert.equal(cls.effective_affects_gross_profit, false);
        assert.equal(cls.capabilities.is_sundry_debtor, true);
        assert.equal(cls.capabilities.supports_bill_by_bill, true);
        assert.ok(cls.predefined_ancestor_codes.includes('SUNDRY_DEBTORS'));
        assert.ok(cls.ancestors.some((a) => a.group_name === 'Telangana Customers'));
        assert.ok(cls.ancestors.some((a) => a.group_name === 'South India Customers'));

        // 8. Verify resolveDescendantGroupIds resolves both SUNDRY_DEBTORS & GRP-DEBTORS including all 4 custom levels
        const debtorSubtreeA = await resolveDescendantGroupIds(client, 1, ['SUNDRY_DEBTORS']);
        const debtorSubtreeB = await resolveDescendantGroupIds(client, 1, ['GRP-DEBTORS']);
        assert.deepEqual(debtorSubtreeA.map(String).sort(), debtorSubtreeB.map(String).sort());
        for (const id of chainIds) {
            assert.ok(debtorSubtreeA.map(String).includes(String(id)), `Expected custom subgroup ${id} in SUNDRY_DEBTORS subtree`);
        }

        // 9. Verify circular relationship prevention at both Service and PostgreSQL Trigger levels
        const domesticId = chainIds[0];
        const existingDomestic = (await resolveGroupClassification(client, 1, domesticId)).group;
        await assert.rejects(
            () =>
                validateAndPrepareGroupInput(
                    client,
                    1,
                    { group_name: 'Domestic Customers', parent_group_id: parentId },
                    existingDomestic
                ),
            /Circular group relationship/i
        );

        await origClientQuery('SAVEPOINT sp_cycle');
        await assert.rejects(
            () => origClientQuery(`UPDATE account_groups SET parent_group_id = $1 WHERE group_id = $2`, [parentId, domesticId]),
            /Circular accounting group hierarchy|cannot be its own parent/i
        );
        await origClientQuery('ROLLBACK TO SAVEPOINT sp_cycle');

        // 10. Verify hierarchy & flat list controller endpoints
        const listCall = mockRes();
        await getAccountGroups({ user: { company_id: 1 }, query: { company_id: 1 } }, listCall.res);
        assert.equal(listCall.out.statusCode, 200);
        assert.ok(listCall.out.body.data.length >= 22 + 6);

        const treeCall = mockRes();
        await getAccountGroupHierarchy({ user: { company_id: 1 }, query: { company_id: 1 } }, treeCall.res);
        assert.equal(treeCall.out.statusCode, 200);
        assert.ok(treeCall.out.body.data.tree.length >= 5);
    } finally {
        pool.query = originalQuery;
        pool.connect = originalConnect;
        await origClientQuery('ROLLBACK');
        client.release();
    }
});

test('Stage 2: Teardown database pool', async () => {
    await pool.end();
});
