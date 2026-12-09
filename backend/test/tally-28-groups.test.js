import { test } from 'node:test';
import assert from 'node:assert/strict';
import pool from '../src/config/database.js';
import { initAccountingSchema, seedStandardAccountingMasters } from '../src/config/accounting_schema.js';
import {
    TALLY_28_PREDEFINED_GROUPS,
    ensurePredefinedTallyGroups,
    validateAndPrepareGroupInput,
    resolveGroupClassification
} from '../src/services/AccountGroupService.js';

test('Stage 3: Existing company initializes all 28 predefined Tally groups (15 Primary + 13 Subgroups) idempotently', async () => {
    await initAccountingSchema(pool);

    const verifyCounts = async () => {
        const res = await pool.query(`
            SELECT group_id, parent_group_id, group_name, group_code, system_group_code,
                   nature, is_equity_classification, report_type, normal_balance,
                   affects_gross_profit, is_system_group, is_system_protected, is_active
            FROM account_groups
            WHERE company_id = 1 AND is_system_group = TRUE AND COALESCE(is_active, TRUE) = TRUE
            ORDER BY group_id ASC
        `);
        return res.rows;
    };

    const groups = await verifyCounts();
    assert.equal(groups.length, 28, `Expected exactly 28 predefined active groups, got ${groups.length}`);

    const primaries = groups.filter((g) => g.parent_group_id === null);
    const subgroups = groups.filter((g) => g.parent_group_id !== null);
    assert.equal(primaries.length, 15, `Expected 15 predefined primary groups, got ${primaries.length}`);
    assert.equal(subgroups.length, 13, `Expected 13 predefined subgroups, got ${subgroups.length}`);

    const bySysCode = new Map(groups.map((g) => [g.system_group_code, g]));
    for (const def of TALLY_28_PREDEFINED_GROUPS) {
        const actual = bySysCode.get(def.system_group_code);
        assert.ok(actual, `Missing predefined group ${def.system_group_code} (${def.group_name})`);
        assert.equal(actual.group_name, def.group_name);
        assert.equal(actual.nature, def.nature);
        assert.equal(actual.is_equity_classification, Boolean(def.is_equity_classification));
        assert.equal(actual.affects_gross_profit, Boolean(def.affects_gross_profit));
        assert.equal(actual.is_system_protected, true);
        if (def.parent_code === null) {
            assert.equal(actual.parent_group_id, null, `Expected ${def.group_name} to be Primary`);
        } else {
            const expectedParent = bySysCode.get(def.parent_code);
            assert.ok(expectedParent, `Parent ${def.parent_code} missing`);
            assert.equal(
                String(actual.parent_group_id),
                String(expectedParent.group_id),
                `Expected ${def.group_name} under ${def.parent_code}`
            );
        }
    }

    // Preserve all existing ordinary ledgers for Company 1 (reserved Profit & Loss A/c sits directly under Primary)
    const ledgerCheck = await pool.query(`
        SELECT COUNT(*)::INT AS total,
               COUNT(*) FILTER (WHERE ag.group_id IS NULL OR COALESCE(ag.is_active, TRUE) = FALSE)::INT AS orphan_or_inactive
        FROM ledgers l
        LEFT JOIN account_groups ag ON ag.group_id = l.group_id
        WHERE l.company_id = 1
          AND COALESCE(l.is_reserved_system_account, FALSE) = FALSE
    `);
    assert.equal(ledgerCheck.rows[0].orphan_or_inactive, 0, 'All existing ledgers must stay mapped to active groups');
    assert.ok(ledgerCheck.rows[0].total >= 315, 'Existing ledgers must be preserved');

    // Run schema init a second time to verify idempotency (no duplicates)
    await initAccountingSchema(pool);
    const afterReRun = await verifyCounts();
    assert.equal(afterReRun.length, 28);
});

test('Stage 3: New company initialization, protection rules, and custom subgroups (rolled back)', async () => {
    const client = await pool.connect();
    await client.query('BEGIN');

    try {
        // 1. Simulate fresh company creation
        const compRes = await client.query(`
            INSERT INTO companies (company_name, company_code, phone_number, email_id, company_type)
            VALUES ('Tally Verification Ltd', 'TVL-STAGE3', '9999900001', 'tvl-stage3@example.com', 'both')
            RETURNING company_id
        `);
        const newCompanyId = compRes.rows[0].company_id;

        await seedStandardAccountingMasters(client, newCompanyId);

        const grpRes = await client.query(`
            SELECT * FROM account_groups
            WHERE company_id = $1 AND is_system_group = TRUE AND COALESCE(is_active, TRUE) = TRUE
        `, [newCompanyId]);
        assert.equal(grpRes.rows.length, 28);
        assert.equal(grpRes.rows.filter((g) => g.parent_group_id === null).length, 15);
        assert.equal(grpRes.rows.filter((g) => g.parent_group_id !== null).length, 13);

        // Verify idempotency on new company
        await ensurePredefinedTallyGroups(client, newCompanyId);
        const grpRes2 = await client.query(`
            SELECT COUNT(*)::INT AS cnt FROM account_groups
            WHERE company_id = $1 AND is_system_group = TRUE AND COALESCE(is_active, TRUE) = TRUE
        `, [newCompanyId]);
        assert.equal(grpRes2.rows[0].cnt, 28);

        // Verify ZERO dummy commercial data created (0 customers, 0 vendors, 0 vouchers)
        const dummyChecks = await Promise.all([
            client.query('SELECT COUNT(*)::INT AS cnt FROM customer_profiles WHERE company_id = $1', [newCompanyId]),
            client.query('SELECT COUNT(*)::INT AS cnt FROM vendor_profiles WHERE company_id = $1', [newCompanyId]),
            client.query('SELECT COUNT(*)::INT AS cnt FROM vouchers WHERE company_id = $1', [newCompanyId])
        ]);
        assert.equal(dummyChecks[0].rows[0].cnt, 0);
        assert.equal(dummyChecks[1].rows[0].cnt, 0);
        assert.equal(dummyChecks[2].rows[0].cnt, 0);

        // 2. Verify predefined group protection rules (Service + DB Trigger)
        const debtors = grpRes.rows.find((g) => g.system_group_code === 'SUNDRY_DEBTORS');
        const indirectExp = grpRes.rows.find((g) => g.system_group_code === 'INDIRECT_EXPENSES');

        await assert.rejects(
            () =>
                validateAndPrepareGroupInput(
                    client,
                    newCompanyId,
                    { group_name: debtors.group_name, parent_group_id: indirectExp.group_id },
                    debtors
                ),
            /Parent relationship of a predefined system group cannot be changed/i
        );

        await assert.rejects(
            () =>
                validateAndPrepareGroupInput(
                    client,
                    newCompanyId,
                    { group_name: debtors.group_name, system_group_code: 'CUSTOM_X' },
                    debtors
                ),
            /Predefined system group identifier cannot be changed/i
        );

        await assert.rejects(
            () =>
                validateAndPrepareGroupInput(
                    client,
                    newCompanyId,
                    { group_name: debtors.group_name, nature: 'EXPENSE' },
                    debtors
                ),
            /Accounting nature of a predefined system group cannot be changed/i
        );

        await client.query(`SET LOCAL app.allow_system_group_migration = 'off'`);
        await client.query('SAVEPOINT sp_del_prot');
        await assert.rejects(
            () => client.query('DELETE FROM account_groups WHERE group_id = $1', [debtors.group_id]),
            /cannot be deleted/i
        );
        await client.query('ROLLBACK TO SAVEPOINT sp_del_prot');

        await client.query('SAVEPOINT sp_upd_prot');
        await assert.rejects(
            () => client.query(`UPDATE account_groups SET nature = 'EXPENSE' WHERE group_id = $1`, [debtors.group_id]),
            /cannot be altered/i
        );
        await client.query('ROLLBACK TO SAVEPOINT sp_upd_prot');

        // 3. Adding custom subgroup under Direct Expenses inherits affects_gross_profit = TRUE
        //    and leaves predefined group count strictly at 28
        const directExp = grpRes.rows.find((g) => g.system_group_code === 'DIRECT_EXPENSES');
        const customPrepared = await validateAndPrepareGroupInput(client, newCompanyId, {
            group_name: 'Factory Power & Fuel',
            parent_group_id: directExp.group_id
        });
        assert.equal(customPrepared.affects_gross_profit, true);
        const insCustom = await client.query(`
            INSERT INTO account_groups (
                company_id, parent_group_id, group_name, group_code,
                nature, is_equity_classification, report_type, normal_balance,
                affects_gross_profit, is_system_group, is_system_protected, is_active
            ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, FALSE, FALSE, TRUE)
            RETURNING group_id
        `, [
            newCompanyId,
            customPrepared.parent_group_id,
            customPrepared.group_name,
            customPrepared.group_code,
            customPrepared.nature,
            customPrepared.is_equity_classification,
            customPrepared.report_type,
            customPrepared.normal_balance,
            customPrepared.affects_gross_profit
        ]);
        const customCls = await resolveGroupClassification(client, newCompanyId, insCustom.rows[0].group_id);
        assert.equal(customCls.effective_affects_gross_profit, true);
        assert.equal(customCls.effective_nature, 'EXPENSE');

        const predefCountAfterCustom = await client.query(`
            SELECT COUNT(*)::INT AS cnt FROM account_groups
            WHERE company_id = $1 AND is_system_group = TRUE AND COALESCE(is_active, TRUE) = TRUE
        `, [newCompanyId]);
        assert.equal(predefCountAfterCustom.rows[0].cnt, 28);
    } finally {
        await client.query('ROLLBACK');
        client.release();
    }
});

test('Stage 3: Teardown database pool', async () => {
    await pool.end();
});
