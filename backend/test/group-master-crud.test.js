import { test } from 'node:test';
import assert from 'node:assert/strict';
import pool from '../src/config/database.js';
import { initAccountingSchema } from '../src/config/accounting_schema.js';
import { computePurchaseAllocation } from '../src/services/AccountGroupService.js';
import {
    createAccountGroup,
    getAccountGroupById,
    getAccountGroupSummary,
    getAccountGroupLedgers,
    updateAccountGroup,
    deleteAccountGroup,
    bulkCreateAccountGroups,
    bulkUpdateAccountGroups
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

test('Stage 4: computePurchaseAllocation distributes extra charges accurately by quantity and value', () => {
    const items = [
        { billed_quantity: 2, taxable_amount: 300 },
        { billed_quantity: 8, taxable_amount: 700 }
    ];
    assert.deepEqual(computePurchaseAllocation(items, 100, 'BY_QUANTITY'), [20, 80]);
    assert.deepEqual(computePurchaseAllocation(items, 100, 'BY_VALUE'), [30, 70]);
    const roundingSafe = computePurchaseAllocation(
        [{ billed_quantity: 1 }, { billed_quantity: 1 }, { billed_quantity: 1 }],
        10,
        'BY_QUANTITY'
    );
    assert.equal(+roundingSafe.reduce((s, n) => s + n, 0).toFixed(2), 10);
});

test('Stage 4: Group Master CRUD, Nett/Sub-ledger Summary, Impact Guard, Audit Logs, Multi-Group, Delete (rolled back)', async () => {
    await initAccountingSchema(pool);

    const client = await pool.connect();
    const originalConnect = pool.connect.bind(pool);
    const originalQuery = pool.query.bind(pool);
    const origClientQuery = client.query.bind(client);

    await origClientQuery('BEGIN');

    let spCounter = 0;
    const spStack = [];
    const wrappedClientQuery = async (sql, params) => {
        if (typeof sql === 'string') {
            const cmd = sql.trim().toUpperCase();
            if (cmd === 'BEGIN') {
                const name = `sp4_${++spCounter}`;
                spStack.push(name);
                return origClientQuery(`SAVEPOINT ${name}`);
            }
            if (cmd === 'COMMIT') {
                const name = spStack.pop();
                return name ? origClientQuery(`RELEASE SAVEPOINT ${name}`) : { rows: [] };
            }
            if (cmd === 'ROLLBACK') {
                const name = spStack.pop();
                return name ? origClientQuery(`ROLLBACK TO SAVEPOINT ${name}`) : { rows: [] };
            }
        }
        return origClientQuery(sql, params);
    };

    const txClientProxy = {
        query: wrappedClientQuery,
        release: () => {}
    };
    pool.connect = async () => txClientProxy;
    pool.query = wrappedClientQuery;

    try {
        // 1. Create custom Primary Expense group with Purchase Allocation BY_QUANTITY
        const pCall = mockRes();
        await createAccountGroup(
            {
                user: { company_id: 1, employee_id: 1, role: 'company_admin' },
                ip: '127.0.0.1',
                body: {
                    company_id: 1,
                    group_name: 'Plant Freight & Clearing',
                    alias: 'Inbound Freight',
                    parent_group_id: null,
                    nature: 'EXPENSE',
                    affects_gross_profit: true,
                    used_for_calculation: true,
                    purchase_allocation_method: 'BY_QUANTITY',
                    is_sub_ledger: true,
                    net_balance_reporting: false
                }
            },
            pCall.res
        );
        assert.equal(pCall.out.statusCode, 201);
        const freightGroup = pCall.out.body.data;
        assert.equal(freightGroup.purchase_allocation_method, 'BY_QUANTITY');
        assert.equal(freightGroup.is_sub_ledger, true);

        // Verify INSERT audit log written
        const auditIns = await origClientQuery(
            `SELECT action_type FROM accounting_audit_logs WHERE entity_name = 'account_groups' AND entity_id = $1`,
            [freightGroup.group_id]
        );
        assert.equal(auditIns.rows[0]?.action_type, 'INSERT');

        // 2. Create child custom subgroup + 2 ledgers with opposite balances (1000 DR & 400 CR)
        const cCall = mockRes();
        await createAccountGroup(
            {
                user: { company_id: 1, employee_id: 1, role: 'company_admin' },
                ip: '127.0.0.1',
                body: {
                    company_id: 1,
                    group_name: 'Port Handling Charges',
                    parent_group_id: freightGroup.group_id,
                    net_balance_reporting: false
                }
            },
            cCall.res
        );
        assert.equal(cCall.out.statusCode, 201);
        const portGroup = cCall.out.body.data;

        await origClientQuery(`
            INSERT INTO ledgers (company_id, group_id, ledger_name, ledger_code, opening_balance, opening_balance_type, current_balance, current_balance_type, is_active)
            VALUES
              (1, $1, 'Wharfage Expense', 'LED-STAGE4-W1', 1000, 'DR', 1000, 'DR', TRUE),
              (1, $1, 'Port Rebate Recovery', 'LED-STAGE4-W2', 400, 'CR', 400, 'CR', TRUE)
        `, [portGroup.group_id]);

        // 3. Verify Gross DR/CR reporting when net_balance_reporting = false
        const sumGrossCall = mockRes();
        await getAccountGroupSummary({ user: { company_id: 1 }, query: { company_id: 1 }, params: { group_id: portGroup.group_id } }, sumGrossCall.res);
        assert.equal(sumGrossCall.out.statusCode, 200);
        assert.equal(sumGrossCall.out.body.data.group.closing_debit, '1000.00');
        assert.equal(sumGrossCall.out.body.data.group.closing_credit, '400.00');

        // 4. Alter portGroup to net_balance_reporting = true (no reclassification -> no confirmation needed)
        const netToggleCall = mockRes();
        await updateAccountGroup(
            {
                user: { company_id: 1, employee_id: 1, role: 'company_admin' },
                params: { group_id: portGroup.group_id },
                body: {
                    company_id: 1,
                    group_name: 'Port Handling Charges',
                    parent_group_id: freightGroup.group_id,
                    net_balance_reporting: true
                }
            },
            netToggleCall.res
        );
        assert.equal(netToggleCall.out.statusCode, 200);

        const sumNetCall = mockRes();
        await getAccountGroupSummary({ user: { company_id: 1 }, query: { company_id: 1 }, params: { group_id: portGroup.group_id } }, sumNetCall.res);
        assert.equal(sumNetCall.out.body.data.group.closing_debit, '600.00');
        assert.equal(sumNetCall.out.body.data.group.closing_credit, '0.00');
        assert.equal(sumNetCall.out.body.data.ledgers.length, 2, 'Underlying individual ledgers remain preserved');

        // 5. Display Group & Group-wise Ledger List
        const dispCall = mockRes();
        await getAccountGroupById({ user: { company_id: 1 }, query: { company_id: 1 }, params: { group_id: freightGroup.group_id } }, dispCall.res);
        assert.equal(dispCall.out.statusCode, 200);
        assert.equal(dispCall.out.body.data.child_groups.length, 1);
        assert.equal(dispCall.out.body.data.ledgers.length, 2);

        const listLedCall = mockRes();
        await getAccountGroupLedgers({ user: { company_id: 1 }, query: { company_id: 1 }, params: { group_id: freightGroup.group_id } }, listLedCall.res);
        assert.equal(listLedCall.out.statusCode, 200);
        assert.equal(listLedCall.out.body.data.ledgers.length, 2);

        // 6. Alter Group material reclassification requires confirmation (409 -> then 200 with confirm_impact: true + cascades + audit log)
        const directIncRes = await origClientQuery(`SELECT group_id FROM account_groups WHERE company_id = 1 AND system_group_code = 'INDIRECT_INCOMES'`);
        const indirectIncomeId = directIncRes.rows[0].group_id;

        const alterUnconfirmed = mockRes();
        await updateAccountGroup(
            {
                user: { company_id: 1, employee_id: 1, role: 'company_admin' },
                params: { group_id: freightGroup.group_id },
                body: {
                    company_id: 1,
                    group_name: 'Plant Freight & Clearing',
                    parent_group_id: indirectIncomeId
                }
            },
            alterUnconfirmed.res
        );
        assert.equal(alterUnconfirmed.out.statusCode, 409);
        assert.equal(alterUnconfirmed.out.body.requires_confirmation, true);
        assert.equal(alterUnconfirmed.out.body.impact.affected_ledgers.length, 2);
        assert.equal(alterUnconfirmed.out.body.impact.affected_descendant_groups.length, 1);

        const alterConfirmed = mockRes();
        await updateAccountGroup(
            {
                user: { company_id: 1, employee_id: 1, role: 'company_admin' },
                params: { group_id: freightGroup.group_id },
                body: {
                    company_id: 1,
                    group_name: 'Plant Freight & Clearing',
                    parent_group_id: indirectIncomeId,
                    confirm_impact: true,
                    reason: 'Reclassified in Stage 4 test'
                }
            },
            alterConfirmed.res
        );
        assert.equal(alterConfirmed.out.statusCode, 200);
        assert.equal(alterConfirmed.out.body.data.nature, 'INCOME');

        // 7. Deletion restrictions: cannot delete parent with child, cannot delete group with ledgers, cannot delete predefined
        const delParentFail = mockRes();
        await deleteAccountGroup({ user: { company_id: 1, role: 'company_admin' }, query: { company_id: 1 }, params: { group_id: freightGroup.group_id } }, delParentFail.res);
        assert.equal(delParentFail.out.statusCode, 400);

        const delLedgerGroupFail = mockRes();
        await deleteAccountGroup({ user: { company_id: 1, role: 'company_admin' }, query: { company_id: 1 }, params: { group_id: portGroup.group_id } }, delLedgerGroupFail.res);
        assert.equal(delLedgerGroupFail.out.statusCode, 400);

        const delPredefFail = mockRes();
        await deleteAccountGroup({ user: { company_id: 1, role: 'company_admin' }, query: { company_id: 1 }, params: { group_id: indirectIncomeId } }, delPredefFail.res);
        assert.equal(delPredefFail.out.statusCode, 403);

        // 8. Multi-Group Create, Alter & Delete eligible custom empty group
        const multiC = mockRes();
        await bulkCreateAccountGroups(
            {
                user: { company_id: 1, employee_id: 1, role: 'company_admin' },
                body: {
                    company_id: 1,
                    items: [
                        { group_name: 'Batch Branch A', parent_group_id: null, nature: 'LIABILITY' },
                        { group_name: 'Batch Branch B', parent_group_id: null, nature: 'ASSET' }
                    ]
                }
            },
            multiC.res
        );
        assert.equal(multiC.out.statusCode, 201);
        assert.equal(multiC.out.body.data.length, 2);

        const batchA = multiC.out.body.data[0];
        const multiU = mockRes();
        await bulkUpdateAccountGroups(
            {
                user: { company_id: 1, employee_id: 1, role: 'company_admin' },
                body: {
                    company_id: 1,
                    items: [{ group_id: batchA.group_id, group_name: 'Batch Branch A Updated', parent_group_id: null, nature: 'LIABILITY', is_sub_ledger: true }]
                }
            },
            multiU.res
        );
        assert.equal(multiU.out.statusCode, 200);
        assert.equal(multiU.out.body.data[0].is_sub_ledger, true);

        const delSuccess = mockRes();
        await deleteAccountGroup({ user: { company_id: 1, employee_id: 1, role: 'company_admin' }, query: { company_id: 1 }, params: { group_id: batchA.group_id } }, delSuccess.res);
        assert.equal(delSuccess.out.statusCode, 200);
    } finally {
        pool.connect = originalConnect;
        pool.query = originalQuery;
        await origClientQuery('ROLLBACK');
        client.release();
    }
});

test('Stage 4: Teardown database pool', async () => {
    await pool.end();
});
