import pool from '../config/database.js';
import { resolveAccountGroupId } from '../services/ForeignKeyResolver.js';
import { ensureAccountingPeriodsForYear, resolveFinancialYearForDate } from '../services/AccountingPosting.js';
import {
    getCompanyGroupsHierarchy,
    resolveGroupClassification,
    validateAndPrepareGroupInput,
    recordAccountingAudit,
    getGroupAlterImpact,
    validateGroupDeletion
} from '../services/AccountGroupService.js';
import {
    computeSignedLedgerBalance,
    getCompanyLedgerBalances,
    getRecursiveGroupBalances,
    getGroupLedgers,
    getGroupSummary,
    recalculateLedgerBalanceCentral,
    reconcileCompanyLedgerBalances,
    resolvePeriodStockValuation,
    scale4,
    unscale4,
    round2
} from '../services/AccountingBalanceService.js';
import {
    enrichLedgersWithAncestry,
    resolveFilterGroupIds,
    validateAndPrepareLedgerInput,
    validateVoucherLedgersForPosting,
    generateLedgerMigrationAssessment
} from '../services/LedgerService.js';
import {
    getEligibleLedgersForVoucher,
    validateVoucherPayload
} from '../services/VoucherService.js';

// Helper: Recalculate and persist a ledger's current_balance and current_balance_type
export const recalculateLedgerBalance = async (client, ledgerId, companyId) => {
    return recalculateLedgerBalanceCentral(client, ledgerId, companyId);
};

// Helper: Resolve strict tenant branch scope (locked for branch users, optional filter for Company Admin)
const resolveBranchScope = (req) => {
    if (req.scopeBranchId) return Number(req.scopeBranchId);
    if (req.user?.branch_id) return Number(req.user.branch_id);
    const raw = req.query?.branch_id ?? req.body?.branch_id ?? null;
    return raw ? Number(raw) : null;
};

// Helper: Generate voucher number
const generateVoucherNumber = async (client, companyId, branchId, voucherCode) => {
    const year = new Date().getFullYear();
    const countRes = await client.query(
        `SELECT COUNT(*)::INT AS cnt FROM vouchers WHERE company_id = $1 AND voucher_number LIKE $2`,
        [companyId, `${voucherCode}-${year}-%`]
    );
    const seq = (countRes.rows[0].cnt + 1).toString().padStart(4, '0');
    return `${voucherCode}-${year}-${seq}`;
};

// 1. Get Chart of Accounts (Hierarchical Tree or Flat)
export const getChartOfAccounts = async (req, res) => {
    try {
        const companyId = req.scopeCompanyId || req.query.company_id || req.user?.company_id;
        const branchId = resolveBranchScope(req);
        if (!companyId) {
            return res.status(400).json({ success: false, message: 'Company ID is required' });
        }

        // Fetch all active groups (predefined company templates + strictly branch-scoped custom groups)
        const groupsRes = await pool.query(`
            SELECT * FROM account_groups 
            WHERE (company_id = $1 OR company_id IS NULL)
              AND ($2::BIGINT IS NULL OR branch_id IS NULL OR branch_id = $2::BIGINT)
              AND COALESCE(is_active, TRUE) = TRUE
            ORDER BY nature, group_name ASC
        `, [companyId, branchId]);

        // Real-time physical inventory valuation
        const stockRawRes = await pool.query(`
            SELECT COALESCE(SUM(available_quantity * unit_cost), 0)::NUMERIC(16,2) AS val
            FROM raw_material_inventory WHERE company_id = $1 AND ($2::BIGINT IS NULL OR branch_id = $2::BIGINT) AND available_quantity > 0
        `, [companyId, branchId]);
        const stockFgRes = await pool.query(`
            SELECT COALESCE(SUM(available_quantity * unit_cost), 0)::NUMERIC(16,2) AS val
            FROM product_inventory WHERE company_id = $1 AND ($2::BIGINT IS NULL OR branch_id = $2::BIGINT) AND available_quantity > 0
        `, [companyId, branchId]);
        const rawStockVal = parseFloat(stockRawRes.rows[0]?.val || 0);
        const fgStockVal = parseFloat(stockFgRes.rows[0]?.val || 0);

        const balanceBundle = await getCompanyLedgerBalances(pool, companyId, {
            branchId,
            includeInactive: true,
            includeReserved: true,
            nominalScopeFromFyStart: false
        });
        const stockValuation = await resolvePeriodStockValuation(pool, companyId, {
            branchId,
            balanceBundle
        });
        const manualValByLedgerId = new Map(
            (stockValuation.closing_stock_ledgers || [])
                .filter((s) => s.source_type === 'MANUAL_STOCK_VALUATION')
                .map((s) => [String(s.ledger_id), Number(s.amount || 0)])
        );

        const finalLedgers = balanceBundle.ledgers.map(ledger => {
            if (ledger.capabilities?.is_stock || ['GRP-STOCK', 'STOCK_IN_HAND'].includes(ledger.group_code)) {
                let stockVal = ledger.closing_balance;
                if (manualValByLedgerId.has(String(ledger.ledger_id))) {
                    stockVal = manualValByLedgerId.get(String(ledger.ledger_id));
                } else if (ledger.ledger_code === 'LED-STOCK-RAW') {
                    stockVal = rawStockVal;
                } else if (ledger.ledger_code === 'LED-STOCK-FG') {
                    stockVal = fgStockVal;
                }
                return {
                    ...ledger,
                    current_balance: Math.abs(stockVal).toFixed(2),
                    current_balance_type: stockVal < 0 ? 'CR' : 'DR'
                };
            }
            return {
                ...ledger,
                current_balance: ledger.closing_balance.toFixed(2),
                current_balance_type: ledger.closing_balance_type
            };
        });

        return res.json({
            success: true,
            data: {
                groups: groupsRes.rows,
                ledgers: finalLedgers
            }
        });
    } catch (error) {
        console.error('Error in getChartOfAccounts:', error);
        return res.status(500).json({ success: false, message: error.message || 'Internal Server Error' });
    }
};

// 2. Get All Account Groups (with recursive classification, primary root, and capabilities)
export const getAccountGroups = async (req, res) => {
    try {
        const companyId = req.scopeCompanyId || req.query.company_id || req.user?.company_id;
        if (!companyId) {
            return res.status(400).json({ success: false, message: 'Company ID is required' });
        }
        const includeInactive = req.query.include_inactive === 'true';
        const branchId = resolveBranchScope(req);
        const rows = await getCompanyGroupsHierarchy(pool, companyId, { includeInactive, branchId });
        return res.json({ success: true, count: rows.length, data: rows });
    } catch (error) {
        console.error('Error in getAccountGroups:', error);
        return res.status(error.statusCode || 500).json({ success: false, message: error.message });
    }
};

// 2a. Get Nested Account Group Hierarchy Tree
export const getAccountGroupHierarchy = async (req, res) => {
    try {
        const companyId = req.scopeCompanyId || req.query.company_id || req.user?.company_id;
        if (!companyId) {
            return res.status(400).json({ success: false, message: 'Company ID is required' });
        }
        const includeInactive = req.query.include_inactive === 'true';
        const flat = await getCompanyGroupsHierarchy(pool, companyId, { includeInactive });
        const nodeMap = new Map(flat.map((g) => [String(g.group_id), { ...g, children: [] }]));
        const tree = [];
        for (const item of flat) {
            const node = nodeMap.get(String(item.group_id));
            if (item.parent_group_id && nodeMap.has(String(item.parent_group_id))) {
                nodeMap.get(String(item.parent_group_id)).children.push(node);
            } else {
                tree.push(node);
            }
        }
        return res.json({ success: true, data: { tree, groups: flat } });
    } catch (error) {
        console.error('Error in getAccountGroupHierarchy:', error);
        return res.status(error.statusCode || 500).json({ success: false, message: error.message });
    }
};

// 2b. Resolve Effective Classification for a Specific Group
export const getAccountGroupClassification = async (req, res) => {
    try {
        const companyId = req.scopeCompanyId || req.query.company_id || req.user?.company_id;
        const { group_id } = req.params;
        const classification = await resolveGroupClassification(pool, companyId, group_id);
        return res.json({ success: true, data: classification });
    } catch (error) {
        console.error('Error in getAccountGroupClassification:', error);
        return res.status(error.statusCode || 500).json({ success: false, message: error.message });
    }
};

// 2c. Get Group Summary (Consolidated sub-ledger & Nett DR/CR aware)
export const getAccountGroupSummary = async (req, res) => {
    try {
        const companyId = req.scopeCompanyId || req.query.company_id || req.user?.company_id;
        if (!companyId) {
            return res.status(400).json({ success: false, message: 'Company ID is required' });
        }
        const groupId = req.params.group_id || req.query.group_id || null;
        const fromDate = req.query.from_date || null;
        const toDate = req.query.to_date || null;
        const asOnDate = req.query.as_on_date || null;
        const financialYearId = req.query.financial_year_id || null;
        const branchId = resolveBranchScope(req);
        const includeDescendants = req.query.include_descendants === undefined
            ? null
            : req.query.include_descendants === 'true';
        const summary = await getGroupSummary(pool, companyId, {
            groupId,
            fromDate,
            toDate,
            asOnDate,
            financialYearId,
            branchId,
            includeDescendants
        });
        return res.json({ success: true, data: summary });
    } catch (error) {
        console.error('Error in getAccountGroupSummary:', error);
        return res.status(error.statusCode || 500).json({ success: false, message: error.message });
    }
};

// 2d. Get Single Group Display Details (classification, child groups, direct/subtree ledgers)
export const getAccountGroupById = async (req, res) => {
    try {
        const companyId = req.scopeCompanyId || req.query.company_id || req.user?.company_id;
        const { group_id } = req.params;
        const includeDescendants = req.query.include_descendants === 'true'
            ? true
            : req.query.include_descendants === 'false'
            ? false
            : null;
        const fromDate = req.query.from_date || null;
        const toDate = req.query.to_date || null;
        const asOnDate = req.query.as_on_date || null;
        const financialYearId = req.query.financial_year_id || null;
        const branchId = resolveBranchScope(req);
        if (branchId) {
            const grpCheck = await pool.query(`SELECT branch_id FROM account_groups WHERE group_id = $1 AND company_id = $2`, [group_id, companyId]);
            if (grpCheck.rows[0]?.branch_id && Number(grpCheck.rows[0].branch_id) !== branchId) {
                return res.status(403).json({ success: false, message: 'Access denied: group belongs to another branch.' });
            }
        }
        const summary = await getGroupSummary(pool, companyId, {
            groupId: group_id,
            fromDate,
            toDate,
            asOnDate,
            financialYearId,
            branchId,
            includeDescendants: includeDescendants === null ? false : includeDescendants
        });
        const ledgerBundle = await getGroupLedgers(pool, companyId, group_id, {
            includeDescendants: includeDescendants === null ? true : includeDescendants,
            fromDate,
            toDate,
            asOnDate,
            financialYearId,
            branchId
        });
        return res.json({
            success: true,
            data: {
                ...summary,
                direct_ledgers: summary.ledgers,
                classification: ledgerBundle.classification,
                ledgers: includeDescendants === false ? summary.ledgers : ledgerBundle.ledgers
            }
        });
    } catch (error) {
        console.error('Error in getAccountGroupById:', error);
        return res.status(error.statusCode || 500).json({ success: false, message: error.message });
    }
};

// 2e. Get Group-Wise Ledger List
export const getAccountGroupLedgers = async (req, res) => {
    try {
        const companyId = req.scopeCompanyId || req.query.company_id || req.user?.company_id;
        const { group_id } = req.params;
        const includeDescendants = req.query.include_descendants !== 'false';
        const data = await getGroupLedgers(pool, companyId, group_id, {
            includeDescendants,
            fromDate: req.query.from_date || null,
            toDate: req.query.to_date || null,
            asOnDate: req.query.as_on_date || null,
            financialYearId: req.query.financial_year_id || null,
            branchId: resolveBranchScope(req)
        });
        return res.json({ success: true, data });
    } catch (error) {
        console.error('Error in getAccountGroupLedgers:', error);
        return res.status(error.statusCode || 500).json({ success: false, message: error.message });
    }
};

// 3. Create Primary or Custom Subgroup (Enforcing Nature & Reporting Inheritance)
export const createAccountGroup = async (req, res) => {
    const client = await pool.connect();
    try {
        const companyId = req.scopeCompanyId || req.body.company_id || req.user?.company_id;
        if (!companyId) {
            return res.status(400).json({ success: false, message: 'Company ID is required' });
        }
        if (req.user?.role === 'employee') {
            return res.status(403).json({ success: false, message: 'Permission denied to create accounting groups.' });
        }

        const branchId = resolveBranchScope(req);
        await client.query('BEGIN');
        const prepared = await validateAndPrepareGroupInput(client, companyId, { ...req.body, branch_id: branchId });

        const result = await client.query(`
            INSERT INTO account_groups (
                company_id, branch_id, parent_group_id, group_name, alias, group_code,
                nature, is_equity_classification, report_type, normal_balance,
                affects_gross_profit, is_sub_ledger, net_balance_reporting,
                used_for_calculation, purchase_allocation_method,
                is_system_group, is_system_protected, is_active, created_by
            ) VALUES (
                $1, $2, $3, $4, $5, $6,
                $7, $8, $9, $10,
                $11, $12, $13,
                $14, $15,
                FALSE, FALSE, TRUE, $16
            )
            RETURNING *
        `, [
            companyId,
            prepared.branch_id ?? null,
            prepared.parent_group_id,
            prepared.group_name,
            prepared.alias,
            prepared.group_code,
            prepared.nature,
            prepared.is_equity_classification,
            prepared.report_type,
            prepared.normal_balance,
            prepared.affects_gross_profit,
            prepared.is_sub_ledger,
            prepared.net_balance_reporting,
            prepared.used_for_calculation,
            prepared.purchase_allocation_method,
            req.user?.employee_id || null
        ]);

        const created = result.rows[0];
        await recordAccountingAudit(client, {
            companyId,
            entityName: 'account_groups',
            entityId: created.group_id,
            actionType: 'INSERT',
            postState: created,
            performedBy: req.user?.employee_id || null,
            clientIp: req.ip
        });

        await client.query('COMMIT');
        const classification = await resolveGroupClassification(pool, companyId, created.group_id);

        return res.status(201).json({
            success: true,
            message: 'Account group created successfully',
            data: {
                ...created,
                classification
            }
        });
    } catch (error) {
        await client.query('ROLLBACK');
        console.error('Error in createAccountGroup:', error);
        return res.status(error.statusCode || 500).json({ success: false, message: error.message });
    } finally {
        client.release();
    }
};

// 3a. Analyze Group Alteration Impact Preview
export const previewAccountGroupAlterImpact = async (req, res) => {
    try {
        const companyId = req.scopeCompanyId || req.body.company_id || req.query.company_id || req.user?.company_id;
        const { group_id } = req.params;
        const impact = await getGroupAlterImpact(pool, companyId, group_id, req.body);
        return res.json({ success: true, data: impact });
    } catch (error) {
        console.error('Error in previewAccountGroupAlterImpact:', error);
        return res.status(error.statusCode || 500).json({ success: false, message: error.message });
    }
};

// 3b. Alter Custom Account Group (with Impact Analysis, Incompatibility Checks & Audit History)
export const updateAccountGroup = async (req, res) => {
    const client = await pool.connect();
    try {
        const companyId = req.scopeCompanyId || req.body.company_id || req.user?.company_id;
        const { group_id } = req.params;
        if (!companyId || !group_id) {
            return res.status(400).json({ success: false, message: 'Company ID and Group ID are required.' });
        }
        if (req.user?.role === 'employee') {
            return res.status(403).json({ success: false, message: 'Permission denied to alter accounting groups.' });
        }

        await client.query('BEGIN');
        const branchId = resolveBranchScope(req);
        if (branchId) {
            const ownCheck = await client.query(`SELECT branch_id FROM account_groups WHERE group_id = $1 AND company_id = $2`, [group_id, companyId]);
            if (ownCheck.rows[0] && String(ownCheck.rows[0].branch_id || '') !== String(branchId)) {
                await client.query('ROLLBACK');
                return res.status(403).json({ success: false, message: 'Access denied: cannot alter a group outside your branch.' });
            }
        }
        const impact = await getGroupAlterImpact(client, companyId, group_id, req.body);

        if (impact.incompatible_ledgers.length > 0) {
            await client.query('ROLLBACK');
            return res.status(400).json({
                success: false,
                message: `Cannot reclassify group: ${impact.incompatible_ledgers[0].ledger_name} (${impact.incompatible_ledgers[0].reason})`,
                incompatible_ledgers: impact.incompatible_ledgers
            });
        }

        if (impact.requires_confirmation && !req.body.confirm_impact) {
            await client.query('ROLLBACK');
            return res.status(409).json({
                success: false,
                requires_confirmation: true,
                message: 'Reclassification affects existing ledgers, child groups, or financial reports. Confirm impact to proceed.',
                impact
            });
        }

        const p = impact.prepared;
        const updatedRes = await client.query(`
            UPDATE account_groups
            SET parent_group_id = $1,
                group_name = $2,
                alias = $3,
                group_code = $4,
                nature = $5,
                is_equity_classification = $6,
                report_type = $7,
                normal_balance = $8,
                affects_gross_profit = $9,
                is_sub_ledger = $10,
                net_balance_reporting = $11,
                used_for_calculation = $12,
                purchase_allocation_method = $13,
                updated_at = CURRENT_TIMESTAMP
            WHERE group_id = $14 AND company_id = $15
            RETURNING *
        `, [
            p.parent_group_id,
            p.group_name,
            p.alias,
            p.group_code,
            p.nature,
            p.is_equity_classification,
            p.report_type,
            p.normal_balance,
            p.affects_gross_profit,
            p.is_sub_ledger,
            p.net_balance_reporting,
            p.used_for_calculation,
            p.purchase_allocation_method,
            group_id,
            companyId
        ]);

        // Cascade inherited nature / report / GP to any nested child custom groups
        const childIds = impact.affected_descendant_groups.map((d) => d.group_id);
        if (childIds.length > 0 && impact.is_material_change) {
            await client.query(`
                UPDATE account_groups
                SET nature = $1,
                    is_equity_classification = $2,
                    report_type = $3,
                    normal_balance = $4,
                    affects_gross_profit = $5,
                    updated_at = CURRENT_TIMESTAMP
                WHERE group_id = ANY($6::BIGINT[]) AND company_id = $7 AND COALESCE(is_system_group, FALSE) = FALSE
            `, [p.nature, p.is_equity_classification, p.report_type, p.normal_balance, p.affects_gross_profit, childIds, companyId]);
        }

        const updated = updatedRes.rows[0];
        await recordAccountingAudit(client, {
            companyId,
            entityName: 'account_groups',
            entityId: updated.group_id,
            actionType: 'ALTER',
            preState: impact.existing_group,
            postState: {
                ...updated,
                alter_reason: req.body.reason || null,
                affected_ledgers_count: impact.affected_ledgers.length,
                affected_voucher_count: impact.affected_voucher_count
            },
            performedBy: req.user?.employee_id || null,
            clientIp: req.ip
        });

        await client.query('COMMIT');
        const classification = await resolveGroupClassification(pool, companyId, updated.group_id);
        return res.json({
            success: true,
            message: 'Account group updated successfully',
            data: { ...updated, classification, impact }
        });
    } catch (error) {
        await client.query('ROLLBACK');
        console.error('Error in updateAccountGroup:', error);
        return res.status(error.statusCode || 500).json({ success: false, message: error.message });
    } finally {
        client.release();
    }
};

// 3c. Delete Eligible Custom Account Group
export const deleteAccountGroup = async (req, res) => {
    const client = await pool.connect();
    try {
        const companyId = req.scopeCompanyId || req.query.company_id || req.user?.company_id;
        const { group_id } = req.params;
        if (!companyId || !group_id) {
            return res.status(400).json({ success: false, message: 'Company ID and Group ID are required.' });
        }
        if (req.user?.role === 'employee') {
            return res.status(403).json({ success: false, message: 'Permission denied to delete accounting groups.' });
        }

        const branchId = resolveBranchScope(req);
        await client.query('BEGIN');
        if (branchId) {
            const ownCheck = await client.query(`SELECT branch_id FROM account_groups WHERE group_id = $1 AND company_id = $2`, [group_id, companyId]);
            if (ownCheck.rows[0] && String(ownCheck.rows[0].branch_id || '') !== String(branchId)) {
                await client.query('ROLLBACK');
                return res.status(403).json({ success: false, message: 'Access denied: cannot delete a group outside your branch.' });
            }
        }
        const group = await validateGroupDeletion(client, companyId, group_id);
        await client.query(`DELETE FROM account_groups WHERE group_id = $1 AND company_id = $2`, [group_id, companyId]);
        await recordAccountingAudit(client, {
            companyId,
            entityName: 'account_groups',
            entityId: group.group_id,
            actionType: 'DELETE',
            preState: group,
            performedBy: req.user?.employee_id || null,
            clientIp: req.ip
        });
        await client.query('COMMIT');
        return res.json({ success: true, message: `Account group "${group.group_name}" deleted successfully.` });
    } catch (error) {
        await client.query('ROLLBACK');
        console.error('Error in deleteAccountGroup:', error);
        return res.status(error.statusCode || 500).json({ success: false, message: error.message });
    } finally {
        client.release();
    }
};

// 3d. Multi-Group Atomic Creation
export const bulkCreateAccountGroups = async (req, res) => {
    const client = await pool.connect();
    try {
        const companyId = req.scopeCompanyId || req.body.company_id || req.user?.company_id;
        const { items = [] } = req.body;
        if (!companyId || !Array.isArray(items) || items.length === 0) {
            return res.status(400).json({ success: false, message: 'Company ID and non-empty group items array are required.' });
        }
        if (req.user?.role === 'employee') {
            return res.status(403).json({ success: false, message: 'Permission denied.' });
        }

        await client.query('BEGIN');
        const createdList = [];
        for (let i = 0; i < items.length; i++) {
            const prepared = await validateAndPrepareGroupInput(client, companyId, items[i]);
            const code = items[i].group_code
                ? prepared.group_code
                : `GRP_USR_${Date.now().toString(36).toUpperCase()}_${i + 1}`;
            const ins = await client.query(`
                INSERT INTO account_groups (
                    company_id, parent_group_id, group_name, alias, group_code,
                    nature, is_equity_classification, report_type, normal_balance,
                    affects_gross_profit, is_sub_ledger, net_balance_reporting,
                    used_for_calculation, purchase_allocation_method,
                    is_system_group, is_system_protected, is_active
                ) VALUES (
                    $1, $2, $3, $4, $5,
                    $6, $7, $8, $9,
                    $10, $11, $12,
                    $13, $14,
                    FALSE, FALSE, TRUE
                ) RETURNING *
            `, [
                companyId,
                prepared.parent_group_id,
                prepared.group_name,
                prepared.alias,
                code,
                prepared.nature,
                prepared.is_equity_classification,
                prepared.report_type,
                prepared.normal_balance,
                prepared.affects_gross_profit,
                prepared.is_sub_ledger,
                prepared.net_balance_reporting,
                prepared.used_for_calculation,
                prepared.purchase_allocation_method
            ]);
            createdList.push(ins.rows[0]);
            await recordAccountingAudit(client, {
                companyId,
                entityName: 'account_groups',
                entityId: ins.rows[0].group_id,
                actionType: 'INSERT',
                postState: ins.rows[0],
                performedBy: req.user?.employee_id || null,
                clientIp: req.ip
            });
        }
        await client.query('COMMIT');
        return res.status(201).json({
            success: true,
            message: `${createdList.length} account group(s) created successfully.`,
            data: createdList
        });
    } catch (error) {
        await client.query('ROLLBACK');
        console.error('Error in bulkCreateAccountGroups:', error);
        return res.status(error.statusCode || 500).json({ success: false, message: error.message });
    } finally {
        client.release();
    }
};

// 3e. Multi-Group Atomic Alteration
export const bulkUpdateAccountGroups = async (req, res) => {
    const client = await pool.connect();
    try {
        const companyId = req.scopeCompanyId || req.body.company_id || req.user?.company_id;
        const { items = [], confirm_impact = false } = req.body;
        if (!companyId || !Array.isArray(items) || items.length === 0) {
            return res.status(400).json({ success: false, message: 'Company ID and non-empty group items array are required.' });
        }
        if (req.user?.role === 'employee') {
            return res.status(403).json({ success: false, message: 'Permission denied.' });
        }

        await client.query('BEGIN');
        const updatedList = [];
        for (const item of items) {
            if (!item.group_id) throw new Error('Each item must contain group_id.');
            const impact = await getGroupAlterImpact(client, companyId, item.group_id, item);
            if (impact.incompatible_ledgers.length > 0) {
                await client.query('ROLLBACK');
                return res.status(400).json({
                    success: false,
                    message: `Group "${impact.existing_group.group_name}": ${impact.incompatible_ledgers[0].reason}`
                });
            }
            if (impact.requires_confirmation && !confirm_impact) {
                await client.query('ROLLBACK');
                return res.status(409).json({
                    success: false,
                    requires_confirmation: true,
                    message: `Reclassification of "${impact.existing_group.group_name}" affects existing ledgers or reports. Confirm to proceed.`,
                    impact
                });
            }
            const p = impact.prepared;
            const upd = await client.query(`
                UPDATE account_groups
                SET parent_group_id = $1, group_name = $2, alias = $3, group_code = $4,
                    nature = $5, is_equity_classification = $6, report_type = $7, normal_balance = $8,
                    affects_gross_profit = $9, is_sub_ledger = $10, net_balance_reporting = $11,
                    used_for_calculation = $12, purchase_allocation_method = $13, updated_at = CURRENT_TIMESTAMP
                WHERE group_id = $14 AND company_id = $15
                RETURNING *
            `, [
                p.parent_group_id, p.group_name, p.alias, p.group_code,
                p.nature, p.is_equity_classification, p.report_type, p.normal_balance,
                p.affects_gross_profit, p.is_sub_ledger, p.net_balance_reporting,
                p.used_for_calculation, p.purchase_allocation_method, item.group_id, companyId
            ]);
            updatedList.push(upd.rows[0]);
            await recordAccountingAudit(client, {
                companyId,
                entityName: 'account_groups',
                entityId: upd.rows[0].group_id,
                actionType: 'ALTER',
                preState: impact.existing_group,
                postState: upd.rows[0],
                performedBy: req.user?.employee_id || null,
                clientIp: req.ip
            });
        }
        await client.query('COMMIT');
        return res.json({
            success: true,
            message: `${updatedList.length} account group(s) updated successfully.`,
            data: updatedList
        });
    } catch (error) {
        await client.query('ROLLBACK');
        console.error('Error in bulkUpdateAccountGroups:', error);
        return res.status(error.statusCode || 500).json({ success: false, message: error.message });
    } finally {
        client.release();
    }
};

// 4. Get Ledgers List with ancestry filters & accurate balances
export const getLedgers = async (req, res) => {
    try {
        const companyId = req.scopeCompanyId || req.query.company_id || req.user?.company_id;
        const branchId = resolveBranchScope(req);
        const groupId = req.query.group_id;
        const groupCode = req.query.group_code;
        const nature = req.query.nature ? String(req.query.nature).trim().toUpperCase() : null;
        const search = req.query.search;
        const isActive = req.query.is_active;

        const targetGroupIds = (groupId || groupCode)
            ? await resolveFilterGroupIds(pool, companyId, { groupId, groupCode })
            : null;

        const isMinimal = req.query.minimal === 'true' || req.query.minimal === '1';

        let query = isMinimal
            ? `
            SELECT
                l.ledger_id, l.company_id, l.branch_id, l.group_id, l.ledger_name, l.ledger_code,
                l.opening_balance, l.opening_balance_type, l.current_balance, l.current_balance_type,
                l.is_active, l.is_reserved_system_account, l.system_role,
                COALESCE(ag.group_name, 'Primary') AS group_name,
                COALESCE(ag.group_code, 'PRIMARY') AS group_code,
                ag.system_group_code,
                COALESCE(ag.nature, 'LIABILITY') AS nature,
                0::INT AS total_transactions,
                0::NUMERIC(16,2) AS total_debit,
                0::NUMERIC(16,2) AS total_credit
            FROM ledgers l
            LEFT JOIN account_groups ag ON l.group_id = ag.group_id
            WHERE l.company_id = $1
              AND ($2::BIGINT IS NULL OR l.branch_id = $2::BIGINT)
            `
            : `
            WITH lstats AS (
                SELECT
                    vl.ledger_id,
                    COUNT(*)::INT AS total_transactions,
                    COALESCE(SUM(vl.debit_amount), 0)::NUMERIC(16,2) AS total_debit,
                    COALESCE(SUM(vl.credit_amount), 0)::NUMERIC(16,2) AS total_credit
                FROM voucher_lines vl
                INNER JOIN vouchers v ON vl.voucher_id = v.voucher_id
                WHERE v.company_id = $1
                  AND v.is_posted = TRUE
                  AND COALESCE(v.is_cancelled, FALSE) = FALSE
                  AND ($2::BIGINT IS NULL OR v.branch_id = $2::BIGINT)
                GROUP BY vl.ledger_id
            )
            SELECT 
                l.*,
                COALESCE(ag.group_name, 'Primary') AS group_name,
                COALESCE(ag.group_code, 'PRIMARY') AS group_code,
                ag.system_group_code,
                COALESCE(ag.nature, 'LIABILITY') AS nature,
                COALESCE(ls.total_transactions, 0) AS total_transactions,
                COALESCE(ls.total_debit, 0) AS total_debit,
                COALESCE(ls.total_credit, 0) AS total_credit
            FROM ledgers l
            LEFT JOIN account_groups ag ON l.group_id = ag.group_id
            LEFT JOIN lstats ls ON ls.ledger_id = l.ledger_id
            WHERE l.company_id = $1
              AND ($2::BIGINT IS NULL OR l.branch_id = $2::BIGINT)
        `;
        const params = [companyId, branchId];

        if (Array.isArray(targetGroupIds)) {
            if (targetGroupIds.length === 0) {
                return res.json({ success: true, count: 0, data: [] });
            }
            params.push(targetGroupIds);
            query += ` AND l.group_id = ANY($${params.length}::BIGINT[])`;
        }
        if (isActive !== undefined && isActive !== '') {
            params.push(isActive === 'true' || isActive === true);
            query += ` AND l.is_active = $${params.length}`;
        }
        if (search) {
            params.push(`%${search}%`);
            query += ` AND (l.ledger_name ILIKE $${params.length} OR l.ledger_code ILIKE $${params.length} OR COALESCE(l.alias, '') ILIKE $${params.length})`;
        }

        query += ` ORDER BY l.ledger_name ASC`;

        const result = await pool.query(query, params);
        const enriched = await enrichLedgersWithAncestry(pool, companyId, result.rows, branchId);

        let rows = enriched.map(l => {
            const computed = computeSignedLedgerBalance({
                openingBalance: l.opening_balance,
                openingBalanceType: l.opening_balance_type,
                periodDebit: l.total_debit,
                periodCredit: l.total_credit,
                effectiveNature: l.effective_nature || l.nature,
                capabilities: l.capabilities,
                isReservedSystemAccount: Boolean(l.is_reserved_system_account)
            });

            return {
                ...l,
                ...computed,
                current_balance: computed.closing_balance.toFixed(2),
                current_balance_type: computed.closing_balance_type
            };
        });

        if (nature) {
            rows = rows.filter((r) => (r.effective_nature || r.nature) === nature);
        }

        return res.json({ success: true, count: rows.length, data: rows });
    } catch (error) {
        console.error('Error in getLedgers:', error);
        return res.status(500).json({ success: false, message: error.message });
    }
};

// 4a. Get Single Ledger Details
export const getLedgerById = async (req, res) => {
    try {
        const { ledger_id } = req.params;
        const companyId = req.scopeCompanyId || req.query.company_id || req.user?.company_id;
        const branchId = resolveBranchScope(req);

        const result = await pool.query(`
            SELECT l.*, COALESCE(ag.group_name, 'Primary') AS group_name,
                COALESCE(ag.group_code, 'PRIMARY') AS group_code,
                ag.system_group_code,
                COALESCE(ag.nature, 'LIABILITY') AS nature,
                COALESCE((
                    SELECT COUNT(*)::INT 
                    FROM voucher_lines vl 
                    JOIN vouchers v ON vl.voucher_id = v.voucher_id 
                    WHERE vl.ledger_id = l.ledger_id AND v.is_posted = TRUE AND COALESCE(v.is_cancelled, FALSE) = FALSE AND ($3::BIGINT IS NULL OR v.branch_id = $3::BIGINT)
                ), 0) AS total_transactions,
                COALESCE((
                    SELECT SUM(vl.debit_amount)::NUMERIC(16,2)
                    FROM voucher_lines vl 
                    JOIN vouchers v ON vl.voucher_id = v.voucher_id 
                    WHERE vl.ledger_id = l.ledger_id AND v.is_posted = TRUE AND COALESCE(v.is_cancelled, FALSE) = FALSE AND ($3::BIGINT IS NULL OR v.branch_id = $3::BIGINT)
                ), 0) AS total_debit,
                COALESCE((
                    SELECT SUM(vl.credit_amount)::NUMERIC(16,2)
                    FROM voucher_lines vl 
                    JOIN vouchers v ON vl.voucher_id = v.voucher_id 
                    WHERE vl.ledger_id = l.ledger_id AND v.is_posted = TRUE AND COALESCE(v.is_cancelled, FALSE) = FALSE AND ($3::BIGINT IS NULL OR v.branch_id = $3::BIGINT)
                ), 0) AS total_credit
            FROM ledgers l
            LEFT JOIN account_groups ag ON l.group_id = ag.group_id
            WHERE l.ledger_id = $1 AND l.company_id = $2
              AND ($3::BIGINT IS NULL OR l.branch_id = $3::BIGINT)
        `, [ledger_id, companyId, branchId]);

        if (result.rows.length === 0) {
            return res.status(404).json({ success: false, message: 'Ledger not found.' });
        }

        const [l] = await enrichLedgersWithAncestry(pool, companyId, result.rows, branchId);
        const computed = computeSignedLedgerBalance({
            openingBalance: l.opening_balance,
            openingBalanceType: l.opening_balance_type,
            periodDebit: l.total_debit,
            periodCredit: l.total_credit,
            effectiveNature: l.effective_nature || l.nature,
            capabilities: l.capabilities,
            isReservedSystemAccount: Boolean(l.is_reserved_system_account)
        });

        return res.json({
            success: true,
            data: {
                ...l,
                ...computed,
                current_balance: computed.closing_balance.toFixed(2),
                current_balance_type: computed.closing_balance_type
            }
        });
    } catch (error) {
        console.error('Error in getLedgerById:', error);
        return res.status(500).json({ success: false, message: error.message });
    }
};

// 5. Create Standard / Custom Ledger (Group-Inheritance Aware)
export const createLedger = async (req, res) => {
    const client = await pool.connect();
    try {
        const companyId = req.scopeCompanyId || req.body.company_id || req.user?.company_id;
        if (!companyId) {
            return res.status(400).json({ success: false, message: 'Company ID is required' });
        }

        const branchId = resolveBranchScope(req);
        await client.query('BEGIN');
        const prepared = await validateAndPrepareLedgerInput(client, companyId, { ...req.body, branch_id: branchId }, null);
        const { sanitized, syncBankAccount } = prepared;
        const opDate = sanitized.opening_balance_date || new Date().toISOString().split('T')[0];

        const result = await client.query(`
            INSERT INTO ledgers (
                company_id, branch_id, group_id, ledger_name, alias, ledger_code, currency_code,
                opening_balance, opening_balance_type, opening_balance_date, notes,
                current_balance, current_balance_type,
                maintain_bill_by_bill, default_credit_period_days, credit_limit,
                tax_type, is_cost_centres_applicable, is_reconciliation_enabled,
                mailing_details, banking_details, tax_details,
                created_by, updated_by, is_active, is_system_defined
            ) VALUES (
                $1, $2, $3, $4, $5, $6, 'INR',
                $7, $8, $9, $10,
                $7, $8,
                $11, $12, $13,
                $14, $15, $16,
                $17, $18, $19,
                $20, $20, $21, FALSE
            ) RETURNING *
        `, [
            companyId,
            sanitized.branch_id ?? null,
            sanitized.group_id,
            sanitized.ledger_name,
            sanitized.alias,
            sanitized.ledger_code,
            sanitized.opening_balance,
            sanitized.opening_balance_type,
            opDate,
            sanitized.notes,
            sanitized.maintain_bill_by_bill,
            sanitized.default_credit_period_days,
            sanitized.credit_limit,
            sanitized.tax_type,
            sanitized.is_cost_centres_applicable,
            sanitized.is_reconciliation_enabled,
            sanitized.mailing_details ? JSON.stringify(sanitized.mailing_details) : null,
            sanitized.banking_details ? JSON.stringify(sanitized.banking_details) : null,
            sanitized.tax_details ? JSON.stringify(sanitized.tax_details) : null,
            req.user?.employee_id || null,
            sanitized.is_active
        ]);

        const created = result.rows[0];
        if (syncBankAccount) {
            await client.query(`
                INSERT INTO bank_accounts (
                    company_id, ledger_id, bank_name, account_number, ifsc_code,
                    branch_name, account_type, account_holder_name, is_active
                ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, TRUE)
            `, [
                companyId,
                created.ledger_id,
                syncBankAccount.bank_name,
                syncBankAccount.account_number,
                syncBankAccount.ifsc_code,
                syncBankAccount.branch_name,
                syncBankAccount.account_type,
                syncBankAccount.account_holder_name
            ]);
        }

        await recordAccountingAudit(client, {
            companyId,
            entityName: 'ledgers',
            entityId: created.ledger_id,
            actionType: 'INSERT',
            postState: created,
            performedBy: req.user?.employee_id || null,
            clientIp: req.ip
        });

        await client.query('COMMIT');
        const [enriched] = await enrichLedgersWithAncestry(pool, companyId, [created]);
        return res.status(201).json({ success: true, message: 'Ledger created successfully', data: enriched });
    } catch (error) {
        await client.query('ROLLBACK');
        console.error('Error in createLedger:', error);
        if (error.code === '23505') {
            return res.status(409).json({ success: false, message: 'Ledger name or code already exists in this company.' });
        }
        return res.status(error.statusCode || 500).json({ success: false, message: error.message });
    } finally {
        client.release();
    }
};

// 5a-preview. Preview Ledger Alteration Impact before committing group change
export const previewLedgerAlterImpact = async (req, res) => {
    try {
        const { ledger_id } = req.params;
        const companyId = req.scopeCompanyId || req.body.company_id || req.user?.company_id;
        if (!companyId || !ledger_id) {
            return res.status(400).json({ success: false, message: 'Company ID and Ledger ID are required.' });
        }

        const existingRes = await pool.query(`
            SELECT l.*, COALESCE(ag.group_name, 'Primary') AS group_name, COALESCE(ag.nature, 'LIABILITY') AS nature
            FROM ledgers l
            LEFT JOIN account_groups ag ON l.group_id = ag.group_id
            WHERE l.ledger_id = $1 AND l.company_id = $2
        `, [ledger_id, companyId]);
        if (existingRes.rows.length === 0) {
            return res.status(404).json({ success: false, message: 'Ledger not found.' });
        }

        const prepared = await validateAndPrepareLedgerInput(pool, companyId, req.body, existingRes.rows[0]);
        return res.json({
            success: true,
            data: prepared.impact,
            classification: prepared.classification,
            capabilities: prepared.capabilities
        });
    } catch (error) {
        return res.status(error.statusCode || 500).json({ success: false, message: error.message });
    }
};

// 5b. Update Ledger (with group validation, impact check & audit history)
export const updateLedger = async (req, res) => {
    const client = await pool.connect();
    try {
        const { ledger_id } = req.params;
        const companyId = req.scopeCompanyId || req.body.company_id || req.user?.company_id;
        const confirmImpact = Boolean(req.body.confirm_impact);

        if (!companyId || !ledger_id) {
            return res.status(400).json({ success: false, message: 'Company ID and Ledger ID are required.' });
        }

        await client.query('BEGIN');

        const existingRes = await client.query(`
            SELECT l.*, COALESCE(ag.group_name, 'Primary') AS group_name, COALESCE(ag.nature, 'LIABILITY') AS nature
            FROM ledgers l
            LEFT JOIN account_groups ag ON l.group_id = ag.group_id
            WHERE l.ledger_id = $1 AND l.company_id = $2
              AND ($3::BIGINT IS NULL OR l.branch_id = $3::BIGINT)
            FOR UPDATE OF l
        `, [ledger_id, companyId, resolveBranchScope(req)]);
        if (existingRes.rows.length === 0) {
            await client.query('ROLLBACK');
            return res.status(404).json({ success: false, message: 'Ledger not found.' });
        }
        const existing = existingRes.rows[0];

        const prepared = await validateAndPrepareLedgerInput(client, companyId, req.body, existing);
        const { sanitized, impact, syncBankAccount } = prepared;

        if (impact.requires_confirmation && !confirmImpact) {
            await client.query('ROLLBACK');
            return res.status(409).json({
                success: false,
                requires_confirmation: true,
                message: 'Reclassifying this ledger changes its accounting nature/reporting treatment on existing transactions. Confirm to proceed.',
                data: impact
            });
        }

        const opDate = sanitized.opening_balance_date || existing.opening_balance_date || new Date().toISOString().split('T')[0];

        await client.query(`
            UPDATE ledgers SET
                group_id = $1,
                ledger_name = $2,
                alias = $3,
                ledger_code = $4,
                opening_balance = $5,
                opening_balance_type = $6,
                opening_balance_date = $7,
                notes = $8,
                maintain_bill_by_bill = $9,
                default_credit_period_days = $10,
                credit_limit = $11,
                tax_type = $12,
                is_cost_centres_applicable = $13,
                is_reconciliation_enabled = $14,
                mailing_details = $15,
                banking_details = $16,
                tax_details = $17,
                updated_by = $18,
                is_active = $19,
                updated_at = CURRENT_TIMESTAMP
            WHERE ledger_id = $20 AND company_id = $21
        `, [
            sanitized.group_id,
            sanitized.ledger_name,
            sanitized.alias,
            sanitized.ledger_code,
            sanitized.opening_balance,
            sanitized.opening_balance_type,
            opDate,
            sanitized.notes,
            sanitized.maintain_bill_by_bill,
            sanitized.default_credit_period_days,
            sanitized.credit_limit,
            sanitized.tax_type,
            sanitized.is_cost_centres_applicable,
            sanitized.is_reconciliation_enabled,
            sanitized.mailing_details ? JSON.stringify(sanitized.mailing_details) : null,
            sanitized.banking_details ? JSON.stringify(sanitized.banking_details) : null,
            sanitized.tax_details ? JSON.stringify(sanitized.tax_details) : null,
            req.user?.employee_id || null,
            sanitized.is_active,
            ledger_id,
            companyId
        ]);

        if (syncBankAccount) {
            const existingBank = await client.query('SELECT bank_account_id FROM bank_accounts WHERE ledger_id = $1 LIMIT 1', [ledger_id]);
            if (existingBank.rows.length > 0) {
                await client.query(`
                    UPDATE bank_accounts
                    SET bank_name = $1, account_number = $2, ifsc_code = $3,
                        branch_name = $4, account_type = $5, account_holder_name = $6
                    WHERE bank_account_id = $7
                `, [
                    syncBankAccount.bank_name,
                    syncBankAccount.account_number,
                    syncBankAccount.ifsc_code,
                    syncBankAccount.branch_name,
                    syncBankAccount.account_type,
                    syncBankAccount.account_holder_name,
                    existingBank.rows[0].bank_account_id
                ]);
            } else {
                await client.query(`
                    INSERT INTO bank_accounts (
                        company_id, ledger_id, bank_name, account_number, ifsc_code,
                        branch_name, account_type, account_holder_name, is_active
                    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, TRUE)
                `, [
                    companyId,
                    ledger_id,
                    syncBankAccount.bank_name,
                    syncBankAccount.account_number,
                    syncBankAccount.ifsc_code,
                    syncBankAccount.branch_name,
                    syncBankAccount.account_type,
                    syncBankAccount.account_holder_name
                ]);
            }
        }

        await recalculateLedgerBalance(client, ledger_id, companyId);

        const updatedRes = await client.query(`
            SELECT l.*, COALESCE(ag.group_name, 'Primary') AS group_name,
                   COALESCE(ag.group_code, 'PRIMARY') AS group_code,
                   ag.system_group_code,
                   COALESCE(ag.nature, 'LIABILITY') AS nature
            FROM ledgers l
            LEFT JOIN account_groups ag ON l.group_id = ag.group_id
            WHERE l.ledger_id = $1
        `, [ledger_id]);

        await recordAccountingAudit(client, {
            companyId,
            entityName: 'ledgers',
            entityId: ledger_id,
            actionType: 'ALTER',
            preState: existing,
            postState: updatedRes.rows[0],
            performedBy: req.user?.employee_id || null,
            clientIp: req.ip
        });

        await client.query('COMMIT');
        const [enriched] = await enrichLedgersWithAncestry(pool, companyId, updatedRes.rows);
        return res.json({ success: true, message: 'Ledger updated successfully', data: enriched, impact });
    } catch (error) {
        await client.query('ROLLBACK');
        console.error('Error in updateLedger:', error);
        if (error.code === '23505') {
            return res.status(409).json({ success: false, message: 'Ledger name or code already exists in this company.' });
        }
        return res.status(error.statusCode || 500).json({ success: false, message: error.message });
    } finally {
        client.release();
    }
};

// 5c. Delete Ledger with Accounting Rule Validations & Audit Log
export const deleteLedger = async (req, res) => {
    const client = await pool.connect();
    try {
        const { ledger_id } = req.params;
        const companyId = req.scopeCompanyId || req.query.company_id || req.user?.company_id;

        if (!companyId || !ledger_id) {
            return res.status(400).json({ success: false, message: 'Company ID and Ledger ID are required.' });
        }

        await client.query('BEGIN');
        const ledRes = await client.query(
            `SELECT * FROM ledgers WHERE ledger_id = $1 AND company_id = $2 AND ($3::BIGINT IS NULL OR branch_id = $3::BIGINT) FOR UPDATE`,
            [ledger_id, companyId, resolveBranchScope(req)]
        );
        if (ledRes.rows.length === 0) {
            await client.query('ROLLBACK');
            return res.status(404).json({ success: false, message: 'Ledger not found.' });
        }
        const ledger = ledRes.rows[0];

        const systemLedgerCodes = [
            'LED-CASH-MAIN', 'LED-BANK-MAIN', 'LED-SALES-GEN', 'LED-PURCH-GEN',
            'LED-TAX-OUT-CGST', 'LED-TAX-OUT-SGST', 'LED-TAX-OUT-IGST',
            'LED-TAX-IN-CGST', 'LED-TAX-IN-SGST', 'LED-TAX-IN-IGST',
            'LED-ROUND-OFF', 'LED-EXP-GEN', 'LED-PNL-SYS'
        ];
        if (
            ledger.is_reserved_system_account ||
            ledger.system_role ||
            ledger.is_system_defined ||
            systemLedgerCodes.includes(ledger.ledger_code)
        ) {
            await client.query('ROLLBACK');
            return res.status(400).json({
                success: false,
                message: 'System-defined or reserved accounts cannot be deleted.'
            });
        }

        const transCount = await client.query(
            `SELECT COUNT(*)::INT AS cnt FROM voucher_lines WHERE ledger_id = $1`,
            [ledger_id]
        );
        if (transCount.rows[0].cnt > 0) {
            await client.query('ROLLBACK');
            return res.status(400).json({
                success: false,
                message: `Cannot delete ledger "${ledger.ledger_name}" because it has ${transCount.rows[0].cnt} recorded accounting transaction(s). You can deactivate it instead.`
            });
        }

        const bankCheck = await client.query(`SELECT bank_account_id FROM bank_accounts WHERE ledger_id = $1 LIMIT 1`, [ledger_id]);
        if (bankCheck.rows.length > 0) {
            await client.query('ROLLBACK');
            return res.status(400).json({ success: false, message: 'Cannot delete ledger because it is linked to a Bank Account.' });
        }
        const custCheck = await client.query(`SELECT customer_id FROM customer_profiles WHERE ledger_id = $1 LIMIT 1`, [ledger_id]);
        if (custCheck.rows.length > 0) {
            await client.query('ROLLBACK');
            return res.status(400).json({ success: false, message: 'Cannot delete ledger because it is linked to a Customer Profile.' });
        }
        const vendCheck = await client.query(`SELECT vendor_profile_id FROM vendor_profiles WHERE ledger_id = $1 LIMIT 1`, [ledger_id]);
        if (vendCheck.rows.length > 0) {
            await client.query('ROLLBACK');
            return res.status(400).json({ success: false, message: 'Cannot delete ledger because it is linked to a Vendor Profile.' });
        }

        await client.query(`DELETE FROM ledgers WHERE ledger_id = $1 AND company_id = $2`, [ledger_id, companyId]);
        await recordAccountingAudit(client, {
            companyId,
            entityName: 'ledgers',
            entityId: ledger_id,
            actionType: 'DELETE',
            preState: ledger,
            performedBy: req.user?.employee_id || null,
            clientIp: req.ip
        });

        await client.query('COMMIT');
        return res.json({ success: true, message: `Ledger "${ledger.ledger_name}" deleted successfully.` });
    } catch (error) {
        await client.query('ROLLBACK');
        console.error('Error in deleteLedger:', error);
        if (error.code === '23503') {
            return res.status(400).json({ success: false, message: 'Cannot delete ledger because other accounting or commercial records reference it.' });
        }
        return res.status(500).json({ success: false, message: error.message });
    } finally {
        client.release();
    }
};

// 5a. Get bank accounts with their linked ledger balances (ancestry-aware across Bank & Bank OD subgroups)
export const getBankAccounts = async (req, res) => {
    try {
        const companyId = req.scopeCompanyId || req.query.company_id || req.user?.company_id;
        const branchId = resolveBranchScope(req);
        if (!companyId) {
            return res.status(400).json({ success: false, message: 'Company ID is required' });
        }

        const bankGroupIds = await resolveFilterGroupIds(pool, companyId, { groupCode: 'BANK_ACCOUNTS,BANK_OD' });
        if (!bankGroupIds || bankGroupIds.length === 0) {
            return res.json({ success: true, data: [] });
        }

        const result = await pool.query(`
            SELECT 
                COALESCE(ba.bank_account_id, l.ledger_id) AS bank_account_id,
                ba.bank_account_id AS registered_bank_account_id,
                l.company_id,
                l.ledger_id,
                COALESCE(ba.bank_name, l.ledger_name) AS bank_name,
                COALESCE(ba.account_number, l.ledger_code) AS account_number,
                ba.ifsc_code,
                ba.branch_name,
                ba.account_holder_name,
                COALESCE(ba.account_type, 'CURRENT') AS account_type,
                COALESCE(ba.is_active, l.is_active) AS is_active,
                l.ledger_name,
                l.ledger_code,
                l.current_balance,
                l.current_balance_type,
                l.opening_balance,
                l.opening_balance_type
            FROM ledgers l
            JOIN account_groups ag ON l.group_id = ag.group_id
            LEFT JOIN bank_accounts ba ON ba.ledger_id = l.ledger_id AND ba.company_id = l.company_id
            WHERE l.company_id = $1 
              AND l.group_id = ANY($2::BIGINT[])
              AND ($3::BIGINT IS NULL OR l.branch_id = $3::BIGINT)
              AND l.is_active = TRUE
            ORDER BY (ba.bank_account_id IS NOT NULL) DESC, COALESCE(ba.bank_name, l.ledger_name) ASC
        `, [companyId, bankGroupIds, branchId]);

        return res.json({ success: true, data: result.rows });
    } catch (error) {
        console.error('Error in getBankAccounts:', error);
        return res.status(500).json({ success: false, message: error.message });
    }
};

// 5b. Create a bank account and its corresponding Bank Accounts ledger
export const createBankAccount = async (req, res) => {
    const client = await pool.connect();
    try {
        const {
            bank_name,
            account_number,
            ifsc_code,
            branch_name,
            account_type = 'CURRENT',
            account_holder_name,
            opening_balance = 0,
            opening_balance_type = 'DR'
        } = req.body;
        const companyId = req.scopeCompanyId || req.body.company_id || req.user?.company_id;
        const branchId = resolveBranchScope(req);
        const balance = Number(opening_balance);

        if (!companyId || !bank_name?.trim() || !account_number?.trim() || !ifsc_code?.trim()) {
            return res.status(400).json({
                success: false,
                message: 'Company ID, bank name, account number, and IFSC code are required'
            });
        }
        if (!['CURRENT', 'SAVINGS', 'OVERDRAFT', 'CASH_CREDIT'].includes(account_type)) {
            return res.status(400).json({ success: false, message: 'Invalid bank account type' });
        }
        if (!Number.isFinite(balance) || balance < 0) {
            return res.status(400).json({ success: false, message: 'Opening balance must be a non-negative number' });
        }
        if (!['DR', 'CR'].includes(opening_balance_type)) {
            return res.status(400).json({ success: false, message: 'Opening balance type must be DR or CR' });
        }
        const effectiveOpeningType = ['OVERDRAFT', 'CASH_CREDIT'].includes(account_type)
            ? 'CR'
            : 'DR';

        await client.query('BEGIN');
        const groupCode = ['OVERDRAFT', 'CASH_CREDIT'].includes(account_type) ? 'BANK_OD' : 'BANK_ACCOUNTS';
        const groupResult = await client.query(
            `SELECT group_id FROM account_groups
             WHERE company_id = $1
               AND (branch_id IS NULL OR ($3::BIGINT IS NOT NULL AND branch_id = $3::BIGINT))
               AND COALESCE(is_active, TRUE) = TRUE
               AND (
                   system_group_code = $2
                   OR ($2 = 'BANK_ACCOUNTS' AND group_code IN ('GRP-BANK', 'BANK_ACCOUNTS'))
                   OR ($2 = 'BANK_OD' AND group_code = 'BANK_OD')
               )
             ORDER BY (system_group_code = $2) DESC
             LIMIT 1`,
            [companyId, groupCode, branchId]
        );
        if (groupResult.rows.length === 0) {
            await client.query('ROLLBACK');
            return res.status(400).json({ success: false, message: 'Bank Accounts group is not configured for this company' });
        }

        const ledgerName = `${bank_name.trim()} - ${account_number.trim().slice(-4)}`;
        const ledgerCode = `LED-BANK-${Date.now().toString().slice(-8)}`;
        const ledgerResult = await client.query(`
            INSERT INTO ledgers (
                company_id, branch_id, group_id, ledger_name, ledger_code, opening_balance,
                opening_balance_type, current_balance, current_balance_type, tax_type, is_active
            ) VALUES ($1, $2, $3, $4, $5, $6, $7, $6, $7, 'NONE', TRUE)
            RETURNING *
        `, [companyId, branchId, groupResult.rows[0].group_id, ledgerName, ledgerCode, balance, effectiveOpeningType]);

        const bankResult = await client.query(`
            INSERT INTO bank_accounts (
                company_id, ledger_id, bank_name, account_number, ifsc_code,
                branch_name, account_type, account_holder_name, is_active
            ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, TRUE)
            RETURNING *
        `, [
            companyId,
            ledgerResult.rows[0].ledger_id,
            bank_name.trim(),
            account_number.trim(),
            ifsc_code.trim().toUpperCase(),
            branch_name?.trim() || null,
            account_type,
            account_holder_name?.trim() || null
        ]);

        await client.query('COMMIT');
        return res.status(201).json({
            success: true,
            message: 'Bank account and ledger created successfully',
            data: { ...bankResult.rows[0], ledger: ledgerResult.rows[0] }
        });
    } catch (error) {
        await client.query('ROLLBACK');
        console.error('Error in createBankAccount:', error);
        if (error.code === '23505') {
            return res.status(409).json({ success: false, message: 'A bank account with this account number already exists' });
        }
        return res.status(500).json({ success: false, message: error.message });
    } finally {
        client.release();
    }
};

// 6. Get Ledger Statement (Running Debit/Credit Ledger Book)
export const getLedgerStatement = async (req, res) => {
    try {
        const { ledger_id } = req.params;
        const { from_date, to_date, voucher_type, financial_year_id } = req.query;
        const companyId = req.scopeCompanyId || req.query.company_id || req.user?.company_id;
        const branchId = resolveBranchScope(req);

        // Fetch ledger basic info (LEFT JOIN supports reserved Primary ledgers with group_id IS NULL)
        const ledgerRes = await pool.query(`
            SELECT l.*, COALESCE(ag.group_name, 'Primary') AS group_name, COALESCE(ag.nature, 'LIABILITY') AS nature
            FROM ledgers l
            LEFT JOIN account_groups ag ON l.group_id = ag.group_id
            WHERE l.ledger_id = $1 AND l.company_id = $2
              AND ($3::BIGINT IS NULL OR l.branch_id = $3::BIGINT)
        `, [ledger_id, companyId, branchId]);

        if (ledgerRes.rows.length === 0) {
            return res.status(404).json({ success: false, message: 'Ledger not found' });
        }
        const ledger = ledgerRes.rows[0];
        const isDebitNature = ['ASSET', 'EXPENSE'].includes(ledger.nature);

        // Date range determination
        let effectiveFromDate = from_date ? String(from_date).slice(0, 10) : null;
        let effectiveToDate = to_date ? String(to_date).slice(0, 10) : null;

        if (financial_year_id) {
            const fyRes = await pool.query(
                `SELECT TO_CHAR(start_date, 'YYYY-MM-DD') AS start_date, TO_CHAR(end_date, 'YYYY-MM-DD') AS end_date FROM financial_years WHERE financial_year_id = $1 AND company_id = $2`,
                [financial_year_id, companyId]
            );
            if (fyRes.rows.length > 0) {
                if (!effectiveFromDate) effectiveFromDate = fyRes.rows[0].start_date;
                if (!effectiveToDate) effectiveToDate = fyRes.rows[0].end_date;
            }
        }

        // 1. Resolve Period Opening Balance via Centralized Multi-FY Carry-Forward Engine
        const statementBundle = await getCompanyLedgerBalances(pool, companyId, {
            financialYearId: financial_year_id || null,
            fromDate: effectiveFromDate,
            toDate: effectiveToDate,
            branchId,
            includeInactive: true,
            includeReserved: true,
            nominalScopeFromFyStart: true
        });
        const centralLedger = statementBundle.ledgers.find((l) => String(l.ledger_id) === String(ledger_id));
        const openingSummary = centralLedger || computeSignedLedgerBalance({
            openingBalance: ledger.opening_balance,
            openingBalanceType: ledger.opening_balance_type,
            effectiveNature: ledger.nature,
            isReservedSystemAccount: Boolean(ledger.is_reserved_system_account)
        });
        let runningSigned = Number(openingSummary.signed_opening || 0);
        const periodOpeningBalance = Number(openingSummary.opening_balance || 0);
        const periodOpeningBalanceType = openingSummary.opening_balance_type || 'DR';
        if (!effectiveFromDate && statementBundle.period_context?.fy_start_date) {
            effectiveFromDate = statementBundle.period_context.fy_start_date;
        }
        if (!effectiveToDate && statementBundle.period_context?.effective_to_date) {
            effectiveToDate = statementBundle.period_context.effective_to_date;
        }

        // 2. Fetch voucher lines for this ledger within the range
        let query = `
            SELECT 
                vl.line_id,
                vl.voucher_id,
                v.voucher_number,
                v.voucher_date,
                v.reference_number,
                vt.voucher_type_name,
                vt.voucher_type_code,
                vl.debit_amount,
                vl.credit_amount,
                vl.narration AS line_narration,
                v.narration AS voucher_narration,
                (
                    SELECT STRING_AGG(DISTINCT l2.ledger_name, ', ')
                    FROM voucher_lines vl2
                    JOIN ledgers l2 ON vl2.ledger_id = l2.ledger_id
                    WHERE vl2.voucher_id = v.voucher_id AND vl2.ledger_id != $1
                ) AS contra_ledgers
            FROM voucher_lines vl
            JOIN vouchers v ON vl.voucher_id = v.voucher_id
            JOIN voucher_types vt ON v.voucher_type_id = vt.voucher_type_id
            WHERE vl.ledger_id = $1 AND v.company_id = $2
              AND v.is_posted = TRUE AND COALESCE(v.is_cancelled, FALSE) = FALSE
              AND ($3::BIGINT IS NULL OR v.branch_id = $3::BIGINT)
        `;
        const params = [ledger_id, companyId, branchId];

        if (effectiveFromDate) {
            params.push(effectiveFromDate);
            query += ` AND v.voucher_date >= $${params.length}`;
        }
        if (effectiveToDate) {
            params.push(effectiveToDate);
            query += ` AND v.voucher_date <= $${params.length}`;
        }
        if (voucher_type) {
            const cleanVT = voucher_type.trim().toUpperCase();
            const vtNoPrefix = cleanVT.replace(/^VCH-/, '');
            const vtWithPrefix = `VCH-${vtNoPrefix}`;
            params.push(cleanVT, vtWithPrefix, vtNoPrefix);
            query += ` AND (
                UPPER(vt.voucher_type_code) = $${params.length - 2}
                OR UPPER(vt.voucher_type_code) = $${params.length - 1}
                OR UPPER(vt.base_category) = $${params.length}
            )`;
        }

        query += ` ORDER BY v.voucher_date ASC, v.voucher_id ASC, vl.line_number ASC`;

        const linesRes = await pool.query(query, params);

        let totalDebit = 0;
        let totalCredit = 0;

        const transactions = linesRes.rows.map(line => {
            const dr = parseFloat(line.debit_amount) || 0;
            const cr = parseFloat(line.credit_amount) || 0;
            totalDebit += dr;
            totalCredit += cr;
            runningSigned = +(runningSigned + dr - cr).toFixed(4);

            const particulars = line.contra_ledgers || line.line_narration || line.voucher_narration || line.voucher_type_name;

            return {
                ...line,
                particulars,
                running_balance: Math.abs(runningSigned).toFixed(2),
                running_balance_type: runningSigned === 0 ? (isDebitNature ? 'DR' : 'CR') : (runningSigned > 0 ? 'DR' : 'CR')
            };
        });

        const closingBalance = Math.abs(runningSigned);
        const closingBalanceType = runningSigned === 0 ? (isDebitNature ? 'DR' : 'CR') : (runningSigned > 0 ? 'DR' : 'CR');

        return res.json({
            success: true,
            data: {
                ledger,
                base_opening_balance: ledger.opening_balance,
                base_opening_balance_type: ledger.opening_balance_type,
                period_opening_balance: periodOpeningBalance.toFixed(2),
                period_opening_balance_type: periodOpeningBalanceType,
                from_date: effectiveFromDate || null,
                to_date: effectiveToDate || null,
                transactions,
                totals: {
                    total_debit: totalDebit.toFixed(2),
                    total_credit: totalCredit.toFixed(2),
                    closing_balance: closingBalance.toFixed(2),
                    closing_balance_type: closingBalanceType
                }
            }
        });

    } catch (error) {
        console.error('Error in getLedgerStatement:', error);
        return res.status(error.statusCode || 500).json({ success: false, message: error.message, ...(error.details ? { details: error.details } : {}) });
    }
};

// 7. Create Double-Entry Voucher (Manual Journal, Payment, Receipt, Contra)
// 7a. Get Group-Aware Eligible Ledgers for Voucher Type & Line Role
export const getEligibleVoucherLedgers = async (req, res) => {
    try {
        const companyId = req.scopeCompanyId || req.query.company_id || req.user?.company_id;
        const branchId = resolveBranchScope(req);
        const voucherType = req.query.voucher_type || req.query.voucher_type_code || 'JOURNAL';
        const role = req.query.role || 'ANY';
        const search = req.query.search || '';
        const ledgers = await getEligibleLedgersForVoucher(pool, companyId, { voucherType, role, search, branchId });
        return res.json({ success: true, count: ledgers.length, data: ledgers });
    } catch (error) {
        return res.status(error.statusCode || 500).json({ success: false, message: error.message });
    }
};

// 8. Create Double-Entry Accounting Voucher (Group-Aware, Exact Decimal & Atomic)
export const createVoucher = async (req, res) => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        const {
            voucher_type_code, // JOURNAL, PAYMENT, RECEIPT, CONTRA, CREDIT_NOTE, DEBIT_NOTE
            voucher_date = new Date().toISOString().split('T')[0],
            reference_number,
            reference_date,
            narration,
            lines = [], // [{ ledger_id, debit_amount, credit_amount, narration }]
            bill_allocations = [],
            original_voucher_id = null,
            is_draft = false
        } = req.body;

        const idempotencyKey = (req.body.idempotency_key || req.headers['x-idempotency-key'] || '').toString().trim() || null;
        const companyId = req.scopeCompanyId || req.body.company_id || req.user?.company_id;
        const branchId = resolveBranchScope(req);
        let createdBy = req.user?.employee_id || null;
        if (createdBy) {
            const empCheck = await client.query('SELECT employee_id FROM employees WHERE employee_id = $1 LIMIT 1', [createdBy]);
            if (empCheck.rows.length === 0) createdBy = null;
        }

        if (!companyId || !voucher_type_code || !Array.isArray(lines) || lines.length < 2) {
            await client.query('ROLLBACK');
            return res.status(400).json({
                success: false,
                message: 'Company ID, Voucher Type, and at least 2 voucher lines are required.'
            });
        }

        // Duplicate submission / idempotency guard
        if (idempotencyKey) {
            const dupRes = await client.query(
                `SELECT * FROM vouchers WHERE company_id = $1 AND idempotency_key = $2 LIMIT 1`,
                [companyId, idempotencyKey]
            );
            if (dupRes.rows.length > 0) {
                await client.query('ROLLBACK');
                return res.status(200).json({
                    success: true,
                    idempotent_replay: true,
                    message: `Voucher ${dupRes.rows[0].voucher_number} was already submitted.`,
                    data: dupRes.rows[0]
                });
            }
        }

        // Fetch voucher type (support codes like 'CONTRA', 'VCH-CONTRA', or base category)
        const cleanCode = voucher_type_code.trim().toUpperCase();
        const codeWithoutPrefix = cleanCode.replace(/^VCH-/, '');
        const codeWithPrefix = `VCH-${codeWithoutPrefix}`;

        const vtRes = await client.query(
            `SELECT voucher_type_id, voucher_type_code, base_category FROM voucher_types
             WHERE (company_id = $1 OR company_id IS NULL)
               AND (
                 UPPER(voucher_type_code) = $2
                 OR UPPER(voucher_type_code) = $3
                 OR UPPER(base_category) = $4
               )
             ORDER BY company_id NULLS LAST LIMIT 1`,
            [companyId, cleanCode, codeWithPrefix, codeWithoutPrefix]
        );
        if (vtRes.rows.length === 0) {
            await client.query('ROLLBACK');
            return res.status(400).json({ success: false, message: `Invalid voucher type: ${voucher_type_code}` });
        }
        const matchedVoucherType = vtRes.rows[0];
        const voucherTypeId = matchedVoucherType.voucher_type_id;
        const sourceModule = req.body?.source_module || 'MANUAL';

        // Group-aware validation (double-entry exact balance, ancestry eligibility, reserved P&L guard, branch ownership, bill allocations)
        await validateVoucherPayload(client, companyId, {
            voucherTypeCode: matchedVoucherType.base_category || matchedVoucherType.voucher_type_code,
            lines,
            billAllocations: bill_allocations,
            sourceModule,
            originalVoucherId: original_voucher_id ? Number(original_voucher_id) : null,
            branchId
        });

        const shouldPost = !Boolean(is_draft);
        const fyContext = await resolveFinancialYearForDate(client, companyId, voucher_date);
        const voucherCodeForNumber = matchedVoucherType.voucher_type_code || codeWithPrefix;
        const voucherNumber = await generateVoucherNumber(client, companyId, branchId, voucherCodeForNumber);

        // Insert Voucher Header
        const voucherRes = await client.query(`
            INSERT INTO vouchers (
                company_id, branch_id, financial_year_id, voucher_type_id, voucher_number, voucher_date,
                reference_number, reference_date, narration, source_module,
                original_voucher_id, idempotency_key,
                is_posted, created_by, posted_by, posted_at
            ) VALUES (
                $1, $2, $3, $4, $5, $6,
                $7, $8, $9, $10,
                $11, $12,
                $13, $14, $15, $16
            ) RETURNING *
        `, [
            companyId, branchId, fyContext.financial_year_id, voucherTypeId, voucherNumber, voucher_date,
            reference_number || null, reference_date || null, narration || null, sourceModule,
            original_voucher_id ? Number(original_voucher_id) : null, idempotencyKey,
            shouldPost, createdBy, shouldPost ? createdBy : null, shouldPost ? new Date() : null
        ]);
        const voucher = voucherRes.rows[0];

        // Insert Voucher Lines and track affected ledgers
        const affectedLedgerIds = new Set();
        for (let i = 0; i < lines.length; i++) {
            const line = lines[i];
            const dr = parseFloat(line.debit_amount) || 0;
            const cr = parseFloat(line.credit_amount) || 0;

            await client.query(`
                INSERT INTO voucher_lines (
                    voucher_id, line_number, ledger_id, debit_amount, credit_amount, narration
                ) VALUES ($1, $2, $3, $4, $5, $6)
            `, [
                voucher.voucher_id,
                i + 1,
                line.ledger_id,
                dr,
                cr,
                line.narration || narration || null
            ]);

            affectedLedgerIds.add(line.ledger_id);
        }

        // Recalculate balances strictly for posted vouchers
        if (shouldPost) {
            for (const ledgerId of affectedLedgerIds) {
                await recalculateLedgerBalance(client, ledgerId, companyId);
            }
        }

        // Bill Allocations if any
        if (Array.isArray(bill_allocations) && bill_allocations.length > 0) {
            for (const ba of bill_allocations) {
                const billRef = ba.bill_reference_no || ba.bill_reference_number;
                const allocAmt = parseFloat(ba.amount || ba.allocated_amount);
                if (billRef && allocAmt > 0) {
                    await client.query(`
                        INSERT INTO bill_allocations (
                            voucher_line_id, ledger_id, reference_type, bill_reference_no,
                            amount, dr_cr
                        ) VALUES (
                            (SELECT line_id FROM voucher_lines WHERE voucher_id = $1 AND ledger_id = $2 LIMIT 1),
                            $2, $3, $4, $5, $6
                        )
                    `, [
                        voucher.voucher_id,
                        ba.ledger_id,
                        ba.reference_type || 'AGST_REF',
                        billRef,
                        allocAmt,
                        ba.dr_cr || ba.allocation_type || 'DR'
                    ]);
                }
            }
        }

        await recordAccountingAudit(client, {
            companyId,
            entityName: 'vouchers',
            entityId: voucher.voucher_id,
            actionType: shouldPost ? 'POST' : 'INSERT',
            postState: { voucher, lines },
            performedBy: createdBy,
            clientIp: req.ip
        });

        await client.query('COMMIT');
        return res.status(201).json({
            success: true,
            message: shouldPost ? 'Voucher posted successfully with double-entry validation' : 'Voucher saved as draft',
            data: voucher
        });

    } catch (error) {
        await client.query('ROLLBACK');
        console.error('Error in createVoucher:', error);
        if (error.code === '23505' && error.constraint === 'uq_vouchers_company_idempotency') {
            return res.status(409).json({ success: false, message: 'Duplicate voucher submission prevented.' });
        }
        return res.status(error.statusCode || 500).json({ success: false, message: error.message || 'Internal Server Error' });
    } finally {
        client.release();
    }
};

// 8. Get Vouchers List
export const getVouchers = async (req, res) => {
    try {
        const companyId = req.scopeCompanyId || req.query.company_id || req.user?.company_id;
        const branchId = resolveBranchScope(req);
        const voucherType = req.query.voucher_type;
        const fromDate = req.query.from_date;
        const toDate = req.query.to_date;
        const search = req.query.search;

        let query = `
            SELECT 
                v.*,
                vt.voucher_type_name,
                vt.voucher_type_code,
                e.first_name || ' ' || COALESCE(e.last_name, '') AS created_by_name
            FROM vouchers v
            JOIN voucher_types vt ON v.voucher_type_id = vt.voucher_type_id
            LEFT JOIN employees e ON v.created_by = e.employee_id
            WHERE v.company_id = $1
              AND ($2::BIGINT IS NULL OR v.branch_id = $2::BIGINT)
        `;
        const params = [companyId, branchId];

        if (voucherType) {
            const cleanVT = voucherType.trim().toUpperCase();
            const vtNoPrefix = cleanVT.replace(/^VCH-/, '');
            const vtWithPrefix = `VCH-${vtNoPrefix}`;
            params.push(cleanVT, vtWithPrefix, vtNoPrefix);
            query += ` AND (
                UPPER(vt.voucher_type_code) = $${params.length - 2}
                OR UPPER(vt.voucher_type_code) = $${params.length - 1}
                OR UPPER(vt.base_category) = $${params.length}
            )`;
        }
        if (fromDate) {
            params.push(fromDate);
            query += ` AND v.voucher_date >= $${params.length}`;
        }
        if (toDate) {
            params.push(toDate);
            query += ` AND v.voucher_date <= $${params.length}`;
        }
        if (search) {
            params.push(`%${search}%`);
            query += ` AND (v.voucher_number ILIKE $${params.length} OR v.reference_number ILIKE $${params.length} OR v.narration ILIKE $${params.length})`;
        }

        query += ` ORDER BY v.voucher_date DESC, v.voucher_id DESC LIMIT 100`;

        const result = await pool.query(query, params);
        return res.json({ success: true, count: result.rows.length, data: result.rows });
    } catch (error) {
        console.error('Error in getVouchers:', error);
        return res.status(500).json({ success: false, message: error.message });
    }
};

// 9. Get Single Voucher with Lines
export const getVoucherById = async (req, res) => {
    try {
        const { id } = req.params;
        const companyId = req.scopeCompanyId || req.query.company_id || req.user?.company_id;
        const branchId = resolveBranchScope(req);
        const vRes = await pool.query(`
            SELECT 
                v.*,
                vt.voucher_type_name,
                vt.voucher_type_code,
                e.first_name || ' ' || COALESCE(e.last_name, '') AS created_by_name
            FROM vouchers v
            JOIN voucher_types vt ON v.voucher_type_id = vt.voucher_type_id
            LEFT JOIN employees e ON v.created_by = e.employee_id
            WHERE v.voucher_id = $1 AND v.company_id = $2
              AND ($3::BIGINT IS NULL OR v.branch_id = $3::BIGINT)
        `, [id, companyId, branchId]);

        if (vRes.rows.length === 0) {
            return res.status(404).json({ success: false, message: 'Voucher not found' });
        }

        const linesRes = await pool.query(`
            SELECT 
                vl.*,
                l.ledger_name,
                l.ledger_code,
                COALESCE(ag.group_name, 'Primary') AS group_name,
                ag.group_code,
                ag.system_group_code,
                ag.nature
            FROM voucher_lines vl
            JOIN ledgers l ON vl.ledger_id = l.ledger_id
            LEFT JOIN account_groups ag ON l.group_id = ag.group_id
            WHERE vl.voucher_id = $1
            ORDER BY vl.line_number ASC
        `, [id]);

        return res.json({
            success: true,
            data: {
                ...vRes.rows[0],
                lines: linesRes.rows
            }
        });
    } catch (error) {
        console.error('Error in getVoucherById:', error);
        return res.status(500).json({ success: false, message: error.message });
    }
};

// 9a. Update Voucher (Double-entry validation, balance recalculation)
export const updateVoucher = async (req, res) => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const { id } = req.params;
        const companyId = req.scopeCompanyId || req.body.company_id || req.user?.company_id;
        const {
            voucher_date,
            reference_number,
            reference_date,
            narration,
            lines = []
        } = req.body;

        if (!companyId) {
            await client.query('ROLLBACK');
            return res.status(400).json({ success: false, message: 'Company ID is required' });
        }

        // Fetch existing voucher + voucher type metadata (enforcing branch isolation)
        const branchId = resolveBranchScope(req);
        const vRes = await client.query(
            `SELECT v.*, vt.voucher_type_code, vt.base_category
             FROM vouchers v
             JOIN voucher_types vt ON vt.voucher_type_id = v.voucher_type_id
             WHERE v.voucher_id = $1 AND v.company_id = $2
               AND ($3::BIGINT IS NULL OR v.branch_id = $3::BIGINT)
             FOR UPDATE OF v`,
            [id, companyId, branchId]
        );
        if (vRes.rows.length === 0) {
            await client.query('ROLLBACK');
            return res.status(404).json({ success: false, message: 'Voucher not found' });
        }
        const existingVoucher = vRes.rows[0];

        if (existingVoucher.is_cancelled || existingVoucher.is_reversed) {
            await client.query('ROLLBACK');
            return res.status(400).json({
                success: false,
                message: 'Reversed or cancelled vouchers cannot be edited.'
            });
        }

        if (existingVoucher.source_module === 'SALES_INVOICE' || existingVoucher.source_module === 'PURCHASE_INVOICE' || existingVoucher.source_module === 'PURCHASE_BILL') {
            await client.query('ROLLBACK');
            return res.status(400).json({
                success: false,
                message: `This voucher was automatically generated by ${existingVoucher.source_module}. Please edit it via that module.`
            });
        }

        // Validate updated voucher lines & group rules
        await validateVoucherPayload(client, companyId, {
            voucherTypeCode: existingVoucher.base_category || existingVoucher.voucher_type_code,
            lines,
            billAllocations: req.body.bill_allocations || [],
            sourceModule: existingVoucher.source_module || 'MANUAL',
            originalVoucherId: existingVoucher.original_voucher_id || null,
            existingVoucherId: Number(id),
            branchId: existingVoucher.branch_id || branchId
        });

        // Collect existing ledger IDs to recalculate later
        const oldLinesRes = await client.query(
            `SELECT * FROM voucher_lines WHERE voucher_id = $1 ORDER BY line_number ASC`,
            [id]
        );
        const affectedLedgerIds = new Set(oldLinesRes.rows.map(r => r.ledger_id));

        // Validate target FY & period unlock state
        const targetVoucherDate = voucher_date || (existingVoucher.voucher_date?.toISOString ? existingVoucher.voucher_date.toISOString().split('T')[0] : existingVoucher.voucher_date);
        const fyContext = await resolveFinancialYearForDate(client, companyId, targetVoucherDate);

        // Update voucher header
        await client.query(`
            UPDATE vouchers
            SET voucher_date = COALESCE($1, voucher_date),
                reference_number = COALESCE($2, reference_number),
                reference_date = $3,
                narration = COALESCE($4, narration),
                financial_year_id = $5,
                updated_at = CURRENT_TIMESTAMP
            WHERE voucher_id = $6
        `, [voucher_date || null, reference_number || null, reference_date || null, narration || null, fyContext.financial_year_id, id]);

        // Unpost voucher temporarily so line updates/deletion do not trigger premature balance checks
        await client.query(`UPDATE vouchers SET is_posted = FALSE WHERE voucher_id = $1`, [id]);

        // Delete old bill_allocations and voucher_lines
        await client.query(
            `DELETE FROM bill_allocations WHERE voucher_line_id IN (SELECT line_id FROM voucher_lines WHERE voucher_id = $1)`,
            [id]
        );
        await client.query(`DELETE FROM voucher_lines WHERE voucher_id = $1`, [id]);

        // Insert new lines
        for (let i = 0; i < lines.length; i++) {
            const line = lines[i];
            affectedLedgerIds.add(line.ledger_id);
            await client.query(`
                INSERT INTO voucher_lines (
                    voucher_id, line_number, ledger_id, debit_amount, credit_amount, narration
                ) VALUES ($1, $2, $3, $4, $5, $6)
            `, [
                id,
                i + 1,
                line.ledger_id,
                parseFloat(line.debit_amount) || 0,
                parseFloat(line.credit_amount) || 0,
                line.narration || narration || null
            ]);
        }

        const shouldRemainPosted = req.body.is_draft !== undefined ? !Boolean(req.body.is_draft) : Boolean(existingVoucher.is_posted);
        await client.query(`UPDATE vouchers SET is_posted = $1 WHERE voucher_id = $2`, [shouldRemainPosted, id]);

        // Recalculate balances for all affected ledgers (old and new)
        for (const ledgerId of affectedLedgerIds) {
            await recalculateLedgerBalance(client, ledgerId, companyId);
        }

        await recordAccountingAudit(client, {
            companyId,
            entityName: 'vouchers',
            entityId: id,
            actionType: 'ALTER',
            preState: { voucher: existingVoucher, lines: oldLinesRes.rows },
            postState: { voucher_date: targetVoucherDate, reference_number, narration, lines, is_posted: shouldRemainPosted },
            performedBy: req.user?.employee_id || null,
            clientIp: req.ip
        });

        await client.query('COMMIT');
        return res.json({ success: true, message: 'Voucher updated successfully' });
    } catch (error) {
        await client.query('ROLLBACK');
        console.error('Error in updateVoucher:', error);
        return res.status(error.statusCode || 500).json({ success: false, message: error.message });
    } finally {
        client.release();
    }
};

// 9b. Delete Voucher (Safely delete manual vouchers and recalculate balances)
export const deleteVoucher = async (req, res) => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const { id } = req.params;
        const companyId = req.scopeCompanyId || req.user?.company_id;

        const branchId = resolveBranchScope(req);
        const vRes = await client.query(
            `SELECT * FROM vouchers WHERE voucher_id = $1 AND company_id = $2 AND ($3::BIGINT IS NULL OR branch_id = $3::BIGINT) FOR UPDATE`,
            [id, companyId, branchId]
        );
        if (vRes.rows.length === 0) {
            await client.query('ROLLBACK');
            return res.status(404).json({ success: false, message: 'Voucher not found' });
        }
        const voucher = vRes.rows[0];

        if (voucher.source_module === 'SALES_INVOICE' || voucher.source_module === 'PURCHASE_INVOICE' || voucher.source_module === 'PURCHASE_BILL') {
            await client.query('ROLLBACK');
            return res.status(400).json({
                success: false,
                message: `This voucher was automatically generated by ${voucher.source_module} and cannot be deleted here.`
            });
        }

        // Collect affected ledger IDs
        const oldLinesRes = await client.query(
            `SELECT DISTINCT ledger_id FROM voucher_lines WHERE voucher_id = $1`,
            [id]
        );
        const affectedLedgerIds = oldLinesRes.rows.map(r => r.ledger_id);

        // Unpost voucher temporarily to satisfy trigger
        await client.query(`UPDATE vouchers SET is_posted = FALSE WHERE voucher_id = $1`, [id]);

        // Delete bill_allocations and voucher_lines
        await client.query(
            `DELETE FROM bill_allocations WHERE voucher_line_id IN (SELECT line_id FROM voucher_lines WHERE voucher_id = $1)`,
            [id]
        );
        await client.query(`DELETE FROM voucher_lines WHERE voucher_id = $1`, [id]);
        await client.query(`DELETE FROM vouchers WHERE voucher_id = $1`, [id]);

        // Recalculate balances for all affected ledgers
        for (const ledgerId of affectedLedgerIds) {
            await recalculateLedgerBalance(client, ledgerId, companyId);
        }

        await recordAccountingAudit(client, {
            companyId,
            entityName: 'vouchers',
            entityId: id,
            actionType: 'DELETE',
            preState: voucher,
            performedBy: req.user?.employee_id || null,
            clientIp: req.ip
        });

        await client.query('COMMIT');
        return res.json({ success: true, message: `Voucher ${voucher.voucher_number} deleted successfully` });
    } catch (error) {
        await client.query('ROLLBACK');
        console.error('Error in deleteVoucher:', error);
        return res.status(500).json({ success: false, message: error.message });
    } finally {
        client.release();
    }
};

// 10. Trial Balance Report (Fully integrated with Opening Balances, Vouchers, and P&L)
export const getTrialBalance = async (req, res) => {
    try {
        const companyId = req.scopeCompanyId || req.query.company_id || req.user?.company_id;
        const financialYearId = req.query.financial_year_id || null;
        const requestedAsOnDate = req.query.as_on_date || null;
        const fromDate = req.query.from_date || null;
        const toDate = req.query.to_date || null;
        const branchId = resolveBranchScope(req);

        const bundle = await getRecursiveGroupBalances(pool, companyId, {
            asOnDate: requestedAsOnDate || (financialYearId ? null : new Date().toISOString().split('T')[0]),
            fromDate,
            toDate,
            financialYearId,
            branchId,
            includeInactive: true
        });
        const asOnDate = requestedAsOnDate || bundle.period_context?.effective_to_date || new Date().toISOString().split('T')[0];

        let totalOpeningDebit4 = 0;
        let totalOpeningCredit4 = 0;
        let totalPeriodDebit4 = 0;
        let totalPeriodCredit4 = 0;
        let totalClosingDebit4 = 0;
        let totalClosingCredit4 = 0;

        let totalIncome = 0;
        let totalExpense = 0;
        let totalAssets = 0;
        let totalLiabilities = 0;
        let totalEquity = 0;

        const rows = [];
        for (const r of bundle.ledgers) {
            if (r.is_reserved_system_account && Number(r.opening_debit || 0) === 0 && Number(r.opening_credit || 0) === 0 && Number(r.period_debit || 0) === 0 && Number(r.period_credit || 0) === 0) {
                continue;
            }
            const opDr4 = scale4(r.opening_debit || 0);
            const opCr4 = scale4(r.opening_credit || 0);
            const pDr4 = scale4(r.period_debit || 0);
            const pCr4 = scale4(r.period_credit || 0);
            const closingDebit4 = scale4(r.closing_debit || 0);
            const closingCredit4 = scale4(r.closing_credit || 0);
            const effNature = r.effective_nature || r.nature;

            totalOpeningDebit4 += opDr4;
            totalOpeningCredit4 += opCr4;
            totalPeriodDebit4 += pDr4;
            totalPeriodCredit4 += pCr4;
            totalClosingDebit4 += closingDebit4;
            totalClosingCredit4 += closingCredit4;

            const closingDebit = round2(unscale4(closingDebit4));
            const closingCredit = round2(unscale4(closingCredit4));

            if (effNature === 'INCOME') {
                totalIncome += closingCredit - closingDebit;
            } else if (effNature === 'EXPENSE') {
                totalExpense += closingDebit - closingCredit;
            } else if (effNature === 'ASSET') {
                totalAssets += closingDebit - closingCredit;
            } else if (effNature === 'LIABILITY') {
                if (r.is_equity_classification || (r.predefined_ancestor_codes || []).includes('CAPITAL_ACCOUNT')) {
                    totalEquity += closingCredit - closingDebit;
                } else {
                    totalLiabilities += closingCredit - closingDebit;
                }
            } else if (effNature === 'EQUITY') {
                totalEquity += closingCredit - closingDebit;
            }

            const {
                capabilities: _omitCaps,
                mailing_details: _omitMail,
                banking_details: _omitBank,
                tax_details: _omitTax,
                notes: _omitNotes,
                ...slimRow
            } = r;
            rows.push({
                ...slimRow,
                nature: effNature,
                opening_debit: round2(unscale4(opDr4)).toFixed(2),
                opening_credit: round2(unscale4(opCr4)).toFixed(2),
                period_debit: round2(unscale4(pDr4)).toFixed(2),
                period_credit: round2(unscale4(pCr4)).toFixed(2),
                closing_debit: closingDebit.toFixed(2),
                closing_credit: closingCredit.toFixed(2),
                closing_balance: (parseFloat(r.closing_balance) || 0).toFixed(2),
                closing_balance_type: r.closing_balance_type || (closingDebit >= closingCredit ? 'DR' : 'CR')
            });
        }

        const totalOpeningDebit = round2(unscale4(totalOpeningDebit4));
        const totalOpeningCredit = round2(unscale4(totalOpeningCredit4));
        const totalPeriodDebit = round2(unscale4(totalPeriodDebit4));
        const totalPeriodCredit = round2(unscale4(totalPeriodCredit4));
        let totalClosingDebit = round2(unscale4(totalClosingDebit4));
        let totalClosingCredit = round2(unscale4(totalClosingCredit4));

        // Calculate opening imbalance dynamically using final effective opening balances
        const rawOpeningDiff4 = totalOpeningDebit4 - totalOpeningCredit4;
        const rawOpeningDiff = round2(unscale4(rawOpeningDiff4));
        const hasOpeningDiff = Math.abs(rawOpeningDiff) >= 0.01;
        let openingDiffAmount = 0;
        let openingDiffSide = 'CR';

        if (hasOpeningDiff) {
            openingDiffAmount = Math.abs(rawOpeningDiff);
            const isExcessDebit = rawOpeningDiff > 0;
            openingDiffSide = isExcessDebit ? 'CR' : 'DR';

            rows.push({
                ledger_id: 'tally-diff-opening',
                ledger_name: 'Diff. in Opening Balances',
                ledger_code: 'DIFF-OP-BAL',
                group_name: 'Opening Balance Equity / Suspense',
                hierarchy_path: 'Opening Balance Discrepancy',
                nature: 'EQUITY',
                is_system_defined: true,
                is_balancing_account: true,
                opening_balance: openingDiffAmount.toFixed(2),
                opening_balance_type: openingDiffSide,
                opening_debit: isExcessDebit ? '0.00' : openingDiffAmount.toFixed(2),
                opening_credit: isExcessDebit ? openingDiffAmount.toFixed(2) : '0.00',
                period_debit: '0.00',
                period_credit: '0.00',
                closing_debit: isExcessDebit ? '0.00' : openingDiffAmount.toFixed(2),
                closing_credit: isExcessDebit ? openingDiffAmount.toFixed(2) : '0.00',
                closing_balance: openingDiffAmount.toFixed(2),
                closing_balance_type: openingDiffSide
            });

            if (isExcessDebit) {
                totalClosingCredit = round2(totalClosingCredit + openingDiffAmount);
                totalEquity += openingDiffAmount;
            } else {
                totalClosingDebit = round2(totalClosingDebit + openingDiffAmount);
                totalEquity -= openingDiffAmount;
            }
        }

        const netProfitLoss = +(totalIncome - totalExpense).toFixed(2);
        const closingDiff = Math.abs(round2(totalClosingDebit - totalClosingCredit));

        return res.json({
            success: true,
            data: {
                as_on_date: asOnDate,
                period_context: bundle.period_context,
                rows,
                group_summary: bundle.groups,
                totals: {
                    total_opening_debit: totalOpeningDebit.toFixed(2),
                    total_opening_credit: totalOpeningCredit.toFixed(2),
                    opening_balances_excluded: Boolean(bundle.opening_balances_excluded),
                    opening_difference: Math.abs(rawOpeningDiff).toFixed(2),
                    has_opening_difference: hasOpeningDiff,
                    opening_difference_side: openingDiffSide,
                    total_period_debit: totalPeriodDebit.toFixed(2),
                    total_period_credit: totalPeriodCredit.toFixed(2),
                    total_debit: totalClosingDebit.toFixed(2),
                    total_credit: totalClosingCredit.toFixed(2),
                    closing_difference: closingDiff.toFixed(2),
                    difference: closingDiff.toFixed(2),
                    is_balanced: closingDiff < 0.05
                },
                profit_and_loss_summary: {
                    total_income: totalIncome.toFixed(2),
                    total_expense: totalExpense.toFixed(2),
                    net_profit_loss: Math.abs(netProfitLoss).toFixed(2),
                    is_profit: netProfitLoss >= 0
                },
                balance_sheet_summary: {
                    total_assets: totalAssets.toFixed(2),
                    total_liabilities: totalLiabilities.toFixed(2),
                    total_equity: totalEquity.toFixed(2)
                }
            }
        });

    } catch (error) {
        console.error('Error in getTrialBalance:', error);
        return res.status(error.statusCode || 500).json({ success: false, message: error.message, ...(error.details ? { details: error.details } : {}) });
    }
};

// 11. Day Book (Daily Chronological Voucher Register)
export const getDayBook = async (req, res) => {
    try {
        const companyId = req.scopeCompanyId || req.query.company_id || req.user?.company_id;
        const branchId = resolveBranchScope(req);
        const date = req.query.date;
        const financialYearId = req.query.financial_year_id;
        let fromDate = req.query.from_date || date || null;
        let toDate = req.query.to_date || date || null;
        const voucherType = req.query.voucher_type;

        let activeFy = null;
        if (financialYearId) {
            const fyRes = await pool.query(`
                SELECT financial_year_id, year_label,
                       TO_CHAR(start_date, 'YYYY-MM-DD') AS start_date,
                       TO_CHAR(end_date, 'YYYY-MM-DD') AS end_date,
                       is_current, is_closed
                FROM financial_years
                WHERE financial_year_id = $1 AND company_id = $2
            `, [financialYearId, companyId]);
            activeFy = fyRes.rows[0] || null;
        }
        if (!fromDate) fromDate = activeFy?.start_date || new Date().toISOString().split('T')[0];
        if (!toDate) toDate = activeFy?.end_date || date || fromDate;

        if (activeFy && ((fromDate && (fromDate < activeFy.start_date || fromDate > activeFy.end_date)) || (toDate && (toDate < activeFy.start_date || toDate > activeFy.end_date)))) {
            return res.status(400).json({
                success: false,
                message: `Selected date range (${fromDate} to ${toDate}) falls outside ${activeFy.year_label} (${activeFy.start_date} to ${activeFy.end_date}).`
            });
        }
        if (fromDate > toDate) {
            return res.status(400).json({
                success: false,
                message: 'From date cannot be after To date.'
            });
        }

        let query = `
            SELECT 
                v.voucher_id,
                v.voucher_number,
                TO_CHAR(v.voucher_date, 'YYYY-MM-DD') AS voucher_date,
                v.reference_number,
                v.narration,
                v.is_posted,
                v.source_module,
                vt.voucher_type_name,
                vt.voucher_type_code,
                vt.base_category,
                e.first_name || ' ' || COALESCE(e.last_name, '') AS created_by_name,
                COALESCE(SUM(vl.debit_amount), 0)::NUMERIC(16,2) AS total_debit,
                COALESCE(SUM(vl.credit_amount), 0)::NUMERIC(16,2) AS total_credit
            FROM vouchers v
            JOIN voucher_types vt ON v.voucher_type_id = vt.voucher_type_id
            LEFT JOIN employees e ON v.created_by = e.employee_id
            LEFT JOIN voucher_lines vl ON v.voucher_id = vl.voucher_id
            WHERE v.company_id = $1
              AND v.is_posted = TRUE
              AND COALESCE(v.is_cancelled, FALSE) = FALSE
              AND ($4::BIGINT IS NULL OR v.branch_id = $4::BIGINT)
              AND v.voucher_date >= $2
              AND v.voucher_date <= $3
        `;
        const params = [companyId, fromDate, toDate, branchId];

        if (voucherType) {
            const cleanVT = voucherType.trim().toUpperCase();
            const vtNoPrefix = cleanVT.replace(/^VCH-/, '');
            const vtWithPrefix = `VCH-${vtNoPrefix}`;
            params.push(cleanVT, vtWithPrefix, vtNoPrefix);
            query += ` AND (
                UPPER(vt.voucher_type_code) = $${params.length - 2}
                OR UPPER(vt.voucher_type_code) = $${params.length - 1}
                OR UPPER(vt.base_category) = $${params.length}
            )`;
        }

        query += ` GROUP BY v.voucher_id, vt.voucher_type_name, vt.voucher_type_code, vt.base_category, e.first_name, e.last_name ORDER BY v.voucher_date DESC, v.voucher_id DESC`;

        const [vouchersRes, cashBankGroupIds] = await Promise.all([
            pool.query(query, params),
            resolveFilterGroupIds(pool, companyId, { groupCode: 'CASH_IN_HAND,BANK_ACCOUNTS' })
        ]);

        let openingCash = 0;
        if (cashBankGroupIds?.length && !voucherType) {
            const cbBundle = await getCompanyLedgerBalances(pool, companyId, {
                financialYearId: financialYearId || null,
                fromDate,
                toDate,
                branchId,
                groupIds: cashBankGroupIds,
                includeInactive: false,
                includeReserved: false
            });
            openingCash = cbBundle.ledgers.reduce((s, l) => s + Number(l.signed_opening || 0), 0);
        } else if (cashBankGroupIds?.length) {
            const openingCashRes = await pool.query(`
                SELECT COALESCE(SUM(
                    CASE WHEN l.opening_balance_type = 'CR'
                        THEN -l.opening_balance
                        ELSE l.opening_balance
                    END
                ), 0)::NUMERIC(16,2) AS opening_cash
                FROM ledgers l
                WHERE l.company_id = $1
                  AND l.group_id = ANY($2::BIGINT[])
                  AND ($3::BIGINT IS NULL OR l.branch_id = $3::BIGINT)
                  AND l.is_active = TRUE
            `, [companyId, cashBankGroupIds, branchId]);
            openingCash = parseFloat(openingCashRes.rows[0]?.opening_cash || 0);
        }

        const cashMovementParams = [companyId, toDate, cashBankGroupIds || [], branchId];
        let cashMovementQuery = cashBankGroupIds?.length
            ? `
                SELECT TO_CHAR(v.voucher_date, 'YYYY-MM-DD') AS voucher_date,
                       COALESCE(SUM(vl.debit_amount - vl.credit_amount), 0)::NUMERIC(16,2) AS movement
                FROM vouchers v
                JOIN voucher_lines vl ON vl.voucher_id = v.voucher_id
                JOIN ledgers l ON l.ledger_id = vl.ledger_id
                WHERE v.company_id = $1
                  AND v.is_posted = TRUE
                  AND COALESCE(v.is_cancelled, FALSE) = FALSE
                  AND ($4::BIGINT IS NULL OR v.branch_id = $4::BIGINT)
                  AND v.voucher_date <= $2
                  AND l.group_id = ANY($3::BIGINT[])
            `
            : `SELECT NULL::text AS voucher_date, 0::NUMERIC(16,2) AS movement WHERE FALSE`;
        if (voucherType && cashBankGroupIds?.length) {
            const cleanVT = voucherType.trim().toUpperCase();
            const vtNoPrefix = cleanVT.replace(/^VCH-/, '');
            const vtWithPrefix = `VCH-${vtNoPrefix}`;
            cashMovementParams.push(cleanVT, vtWithPrefix, vtNoPrefix);
            cashMovementQuery += ` AND v.voucher_type_id IN (
                SELECT voucher_type_id
                FROM voucher_types
                WHERE (
                    UPPER(voucher_type_code) = $${cashMovementParams.length - 2}
                    OR UPPER(voucher_type_code) = $${cashMovementParams.length - 1}
                    OR UPPER(base_category) = $${cashMovementParams.length}
                )
                  AND (company_id = $1 OR company_id IS NULL)
            )`;
        }
        if (cashBankGroupIds?.length) {
            cashMovementQuery += ' GROUP BY v.voucher_date ORDER BY v.voucher_date ASC';
        }
        const cashMovementsRes = await pool.query(cashMovementQuery, cashBankGroupIds?.length ? cashMovementParams : []);

        const movementByDate = new Map(cashMovementsRes.rows.map((row) => {
            const date = row.voucher_date.toISOString
                ? row.voucher_date.toISOString().split('T')[0]
                : String(row.voucher_date).split('T')[0];
            return [date, parseFloat(row.movement) || 0];
        }));
        const balanceDates = new Set([
            ...cashMovementsRes.rows.map((row) => row.voucher_date.toISOString
                ? row.voucher_date.toISOString().split('T')[0]
                : String(row.voucher_date).split('T')[0]),
            ...vouchersRes.rows.map((row) => row.voucher_date.toISOString
                ? row.voucher_date.toISOString().split('T')[0]
                : String(row.voucher_date).split('T')[0])
        ]);
        // When openingCash was pre-resolved as-of fromDate via getCompanyLedgerBalances, only accumulate
        // movements from >= fromDate forward; otherwise (voucherType filtered) start from base openingCash.
        let runningCash = openingCash;
        const dailyBalances = [];
        for (const date of Array.from(balanceDates).sort()) {
            if (date > toDate) continue;
            const movement = movementByDate.get(date) || 0;
            if (!voucherType && date < fromDate) continue;
            const openingBalance = runningCash;
            runningCash += movement;
            if (date >= fromDate && date <= toDate) {
                dailyBalances.push({
                    date,
                    opening_balance: openingBalance.toFixed(2),
                    movement: movement.toFixed(2),
                    closing_balance: runningCash.toFixed(2),
                    opening_balance_type: openingBalance >= 0 ? 'DR' : 'CR',
                    closing_balance_type: runningCash >= 0 ? 'DR' : 'CR'
                });
            }
        }

        // Fetch lines for these vouchers
        const voucherIds = vouchersRes.rows.map(v => v.voucher_id);
        let linesByVoucher = {};
        if (voucherIds.length > 0) {
            const linesRes = await pool.query(`
                SELECT 
                    vl.line_id,
                    vl.voucher_id,
                    vl.line_number,
                    vl.ledger_id,
                    vl.debit_amount,
                    vl.credit_amount,
                    vl.narration,
                    TO_CHAR(vl.effective_date, 'YYYY-MM-DD') AS effective_date,
                    l.ledger_name,
                    l.ledger_code,
                    ag.group_name,
                    ag.nature
                FROM voucher_lines vl
                JOIN ledgers l ON vl.ledger_id = l.ledger_id
                JOIN account_groups ag ON l.group_id = ag.group_id
                WHERE vl.voucher_id = ANY($1)
                ORDER BY vl.line_number ASC
            `, [voucherIds]);

            for (const line of linesRes.rows) {
                if (!linesByVoucher[line.voucher_id]) {
                    linesByVoucher[line.voucher_id] = [];
                }
                linesByVoucher[line.voucher_id].push(line);
            }
        }

        let totalDebitSum = 0;
        let totalCreditSum = 0;
        const vouchers = vouchersRes.rows.map(v => {
            let lines = linesByVoucher[v.voucher_id] || [];
            const debitLines = lines.filter(l => parseFloat(l.debit_amount) > 0);
            const creditLines = lines.filter(l => parseFloat(l.credit_amount) > 0);
            let particulars = '';
            if (v.source_module === 'MANUFACTURING') {
                particulars = 'Manufacturing / Production Journal';
            } else if (v.base_category === 'SALES' || v.base_category === 'RECEIPT') {
                particulars = debitLines[0]?.ledger_name || creditLines[0]?.ledger_name || 'Voucher Entry';
            } else {
                particulars = creditLines[0]?.ledger_name || debitLines[0]?.ledger_name || 'Voucher Entry';
            }
            totalDebitSum += parseFloat(v.total_debit) || 0;
            totalCreditSum += parseFloat(v.total_credit) || 0;

            return {
                ...v,
                particulars,
                total_amount: v.total_debit,
                lines
            };
        });

        return res.json({
            success: true,
            data: {
                from_date: fromDate,
                to_date: toDate,
                financial_year: activeFy,
                count: vouchers.length,
                total_amount: totalDebitSum.toFixed(2),
                total_debit: totalDebitSum.toFixed(2),
                total_credit: totalCreditSum.toFixed(2),
                daily_balances: dailyBalances,
                vouchers
            }
        });
    } catch (error) {
        console.error('Error in getDayBook:', error);
        return res.status(500).json({ success: false, message: error.message });
    }
};

// 12. Profit & Loss Account (Trading & P&L Statement)
export const getProfitAndLoss = async (req, res) => {
    try {
        const companyId = req.scopeCompanyId || req.query.company_id || req.user?.company_id;
        const branchId = resolveBranchScope(req);
        const financialYearId = req.query.financial_year_id || null;
        const today = new Date();
        const fiscalYearStart = today.getMonth() >= 3 ? today.getFullYear() : today.getFullYear() - 1;
        const requestedFrom = req.query.from_date || null;
        const requestedTo = req.query.to_date || null;

        // 1. Authoritative Ledger Balances (FY-scoped for nominal accounts with dynamic carry-forward) + Tax Group IDs
        const [balanceBundle, taxGroupIds] = await Promise.all([
            getCompanyLedgerBalances(pool, companyId, {
                financialYearId,
                fromDate: requestedFrom,
                toDate: requestedTo || (financialYearId ? null : today.toISOString().split('T')[0]),
                branchId,
                nominalScopeFromFyStart: true,
                includeInactive: true,
                includeReserved: false
            }),
            resolveFilterGroupIds(pool, companyId, { groupCode: 'DUTIES_TAXES' })
        ]);
        const periodCtx = balanceBundle.period_context || {};
        const fromDate = requestedFrom || periodCtx.effective_from_date || periodCtx.fy_start_date || `${fiscalYearStart}-04-01`;
        const toDate = requestedTo || periodCtx.effective_to_date || periodCtx.fy_end_date || today.toISOString().split('T')[0];

        // 2. Authoritative Period Opening & Closing Stock Valuation (Integrated Inventory + Dated Stock Valuations)
        const stockVal = await resolvePeriodStockValuation(pool, companyId, {
            financialYearId,
            fromDate,
            toDate,
            branchId,
            balanceBundle
        });
        const rawVal = stockVal.raw_materials;
        const fgVal = stockVal.finished_goods;
        const openingStock = stockVal.opening_stock;
        const closingStock = stockVal.closing_stock;

        const includeNominalOpening = !periodCtx.fy_start_date || fromDate <= periodCtx.fy_start_date;

        // 3. Classify Income & Expense ledgers strictly by recursive Group Ancestry & effective_affects_gross_profit
        let totalPurchases = 0;
        const purchaseLedgers = [];
        let totalDirectExpenses = 0;
        const directExpenseLedgers = [];
        let totalSales = 0;
        const salesLedgers = [];
        let totalIndirectIncomes = 0;
        const indirectIncomeLedgers = [];
        let totalIndirectExpenses = 0;
        const indirectExpenseLedgers = [];

        for (const row of balanceBundle.ledgers) {
            const effNature = row.effective_nature || row.nature;
            if (effNature !== 'INCOME' && effNature !== 'EXPENSE') continue;

            const ancestors = row.predefined_ancestor_codes || [];
            const deb = parseFloat(row.period_debit) || 0;
            const cred = parseFloat(row.period_credit) || 0;
            const baseOpDr = includeNominalOpening
                ? (parseFloat(row.effective_fy_opening_signed) || 0)
                : 0;

            if (effNature === 'INCOME') {
                const netIncome = +(cred - deb - baseOpDr).toFixed(2);
                if (netIncome === 0) continue;
                const affectsGp = Boolean(row.effective_affects_gross_profit) ||
                    ancestors.includes('SALES_ACCOUNTS') ||
                    ancestors.includes('DIRECT_INCOMES');
                if (affectsGp) {
                    totalSales += netIncome;
                    salesLedgers.push({ ...row, amount: netIncome.toFixed(2) });
                } else {
                    totalIndirectIncomes += netIncome;
                    indirectIncomeLedgers.push({ ...row, amount: netIncome.toFixed(2) });
                }
            } else {
                const netExpense = +(deb - cred + baseOpDr).toFixed(2);
                if (netExpense === 0) continue;
                if (ancestors.includes('PURCHASE_ACCOUNTS') || row.group_code === 'GRP-PURCHASE') {
                    totalPurchases += netExpense;
                    purchaseLedgers.push({ ...row, amount: netExpense.toFixed(2) });
                } else if (Boolean(row.effective_affects_gross_profit) || ancestors.includes('DIRECT_EXPENSES')) {
                    totalDirectExpenses += netExpense;
                    directExpenseLedgers.push({ ...row, amount: netExpense.toFixed(2) });
                } else {
                    totalIndirectExpenses += netExpense;
                    indirectExpenseLedgers.push({ ...row, amount: netExpense.toFixed(2) });
                }
            }
        }

        const tradingCreditTotal = +(totalSales + closingStock).toFixed(2);
        const tradingDebitTotal = +(openingStock + totalPurchases + totalDirectExpenses).toFixed(2);
        const grossProfit = +(tradingCreditTotal - tradingDebitTotal).toFixed(2);

        const plCreditTotal = +(grossProfit + totalIndirectIncomes).toFixed(2);
        const netProfit = +(plCreditTotal - totalIndirectExpenses).toFixed(2);

        // 4. Query Duties & Taxes summary across DUTIES_TAXES ancestry (strictly excluded from P&L)
        const taxFlowsRes = taxGroupIds?.length
            ? await pool.query(`
                SELECT 
                    l.ledger_code,
                    l.ledger_name,
                    l.tax_type,
                    COALESCE(SUM(vl.debit_amount), 0)::NUMERIC(16,2) AS debit_sum,
                    COALESCE(SUM(vl.credit_amount), 0)::NUMERIC(16,2) AS credit_sum
                FROM ledgers l
                JOIN voucher_lines vl ON l.ledger_id = vl.ledger_id
                JOIN vouchers v ON vl.voucher_id = v.voucher_id AND v.is_posted = TRUE AND COALESCE(v.is_cancelled, FALSE) = FALSE
                WHERE l.company_id = $1
                  AND ($5::BIGINT IS NULL OR v.branch_id = $5::BIGINT)
                  AND v.voucher_date >= $2
                  AND v.voucher_date <= $3
                  AND l.group_id = ANY($4::BIGINT[])
                GROUP BY l.ledger_code, l.ledger_name, l.tax_type
            `, [companyId, fromDate, toDate, taxGroupIds, branchId])
            : { rows: [] };

        let outputGstCollected = 0;
        let inputGstPaid = 0;
        const taxLedgers = [];
        for (const t of taxFlowsRes.rows) {
            const dr = parseFloat(t.debit_sum) || 0;
            const cr = parseFloat(t.credit_sum) || 0;
            const netCr = +(cr - dr).toFixed(2);
            if (netCr > 0 || t.ledger_code?.includes('OUT')) {
                outputGstCollected += Math.max(0, netCr);
            } else if (netCr < 0 || t.ledger_code?.includes('-IN-')) {
                inputGstPaid += Math.max(0, -netCr);
            }
            if (dr !== 0 || cr !== 0) {
                taxLedgers.push({ ...t, net_amount: netCr.toFixed(2) });
            }
        }
        outputGstCollected = +outputGstCollected.toFixed(2);
        inputGstPaid = +inputGstPaid.toFixed(2);
        const netGstPayable = +(outputGstCollected - inputGstPaid).toFixed(2);

        return res.json({
            success: true,
            data: {
                from_date: fromDate,
                to_date: toDate,
                tax_summary: {
                    output_gst_collected: outputGstCollected.toFixed(2),
                    input_gst_credit: inputGstPaid.toFixed(2),
                    net_gst_payable: netGstPayable.toFixed(2),
                    ledgers: taxLedgers
                },
                trading_account: {
                    debit: {
                        opening_stock: openingStock.toFixed(2),
                        purchases: {
                            total: totalPurchases.toFixed(2),
                            ledgers: purchaseLedgers
                        },
                        direct_expenses: {
                            total: totalDirectExpenses.toFixed(2),
                            ledgers: directExpenseLedgers
                        },
                        total_debit: tradingDebitTotal.toFixed(2)
                    },
                    credit: {
                        sales: {
                            total: totalSales.toFixed(2),
                            ledgers: salesLedgers
                        },
                        closing_stock: {
                            total: closingStock.toFixed(2),
                            raw_materials: rawVal.toFixed(2),
                            finished_goods: fgVal.toFixed(2),
                            manual_valuations: stockVal.manual_valuations.toFixed(2),
                            perpetual_ledger_stock: stockVal.perpetual_ledger_stock.toFixed(2),
                            valuation_status: stockVal.valuation_status,
                            ledgers: stockVal.closing_stock_ledgers,
                            missing_valuation_ledgers: stockVal.missing_valuation_ledgers
                        },
                        total_credit: tradingCreditTotal.toFixed(2)
                    },
                    gross_profit: grossProfit.toFixed(2),
                    is_gross_profit: grossProfit >= 0
                },
                profit_and_loss: {
                    credit: {
                        gross_profit_brought_down: grossProfit.toFixed(2),
                        indirect_incomes: {
                            total: totalIndirectIncomes.toFixed(2),
                            ledgers: indirectIncomeLedgers
                        },
                        total_credit: plCreditTotal.toFixed(2)
                    },
                    debit: {
                        indirect_expenses: {
                            total: totalIndirectExpenses.toFixed(2),
                            ledgers: indirectExpenseLedgers
                        },
                        total_debit: totalIndirectExpenses.toFixed(2)
                    },
                    net_profit: netProfit.toFixed(2),
                    is_net_profit: netProfit >= 0
                }
            }
        });
    } catch (error) {
        console.error('Error in getProfitAndLoss:', error);
        return res.status(error.statusCode || 500).json({ success: false, message: error.message, ...(error.details ? { details: error.details } : {}) });
    }
};

// 13. Balance Sheet (Real Tally Double-Entry Format driven by Recursive Group Ancestry)
export const getBalanceSheet = async (req, res) => {
    try {
        const companyId = req.scopeCompanyId || req.query.company_id || req.user?.company_id;
        const branchId = resolveBranchScope(req);
        const financialYearId = req.query.financial_year_id || null;
        const requestedAsOnDate = req.query.as_on_date || null;

        const balanceBundle = await getCompanyLedgerBalances(pool, companyId, {
            financialYearId,
            asOnDate: requestedAsOnDate || (financialYearId ? null : new Date().toISOString().split('T')[0]),
            branchId,
            includeInactive: true,
            includeReserved: true,
            nominalScopeFromFyStart: true
        });
        const asOnDate = requestedAsOnDate || balanceBundle.period_context?.effective_to_date || new Date().toISOString().split('T')[0];

        const stockVal = await resolvePeriodStockValuation(pool, companyId, {
            financialYearId,
            asOnDate,
            branchId,
            balanceBundle
        });

        const rawStockVal = stockVal.raw_materials;
        const fgStockVal = stockVal.finished_goods;
        const physicalStockTotal = stockVal.closing_stock;
        const openingStock = stockVal.opening_stock;

        let netIncomeFromOps = 0;
        let netExpenseFromOps = 0;
        let priorFyNominalNet = 0;
        let openingDebit = 0;
        let openingCredit = 0;

        const liabilities = {
            capital_and_reserves: { total: 0, ledgers: [] },
            profit_and_loss: { total: 0, is_profit: true },
            loans_and_borrowings: { total: 0, ledgers: [] },
            current_liabilities: {
                total: 0,
                sundry_creditors: { total: 0, ledgers: [] },
                duties_and_taxes: { total: 0, ledgers: [] },
                other_liabilities: { total: 0, ledgers: [] }
            },
            total: 0
        };

        const assets = {
            fixed_assets: { total: 0, ledgers: [] },
            investments: { total: 0, ledgers: [] },
            current_assets: {
                total: 0,
                stock_in_hand: {
                    total: physicalStockTotal,
                    raw_material_valuation: rawStockVal.toFixed(2),
                    finished_goods_valuation: fgStockVal.toFixed(2),
                    manual_valuations: stockVal.manual_valuations.toFixed(2),
                    perpetual_ledger_stock: stockVal.perpetual_ledger_stock.toFixed(2),
                    valuation_status: stockVal.valuation_status,
                    ledgers: stockVal.closing_stock_ledgers,
                    missing_valuation_ledgers: stockVal.missing_valuation_ledgers
                },
                sundry_debtors: { total: 0, ledgers: [] },
                cash_in_hand: { total: 0, ledgers: [] },
                bank_accounts: { total: 0, ledgers: [] },
                other_assets: { total: 0, ledgers: [] }
            },
            total: 0
        };

        for (const l of balanceBundle.ledgers) {
            if (l.is_reserved_system_account) {
                openingDebit += parseFloat(l.opening_debit || 0);
                openingCredit += parseFloat(l.opening_credit || 0);
                const netResCr = -(parseFloat(l.signed_closing ?? l.signed_closing_balance) || 0);
                if (Math.abs(netResCr) > 0.001) {
                    liabilities.capital_and_reserves.total += netResCr;
                    liabilities.capital_and_reserves.ledgers.push({
                        ...l,
                        amount: netResCr.toFixed(2),
                        classification: 'RETAINED_PNL'
                    });
                }
                continue;
            }

            const effNature = l.effective_nature || l.nature;
            const ancestors = l.predefined_ancestor_codes || [];
            const opDr = parseFloat(l.opening_debit) || 0;
            const opCr = parseFloat(l.opening_credit) || 0;
            const netDr = parseFloat(l.signed_closing ?? l.signed_closing_balance) || 0;
            const netCr = -netDr;

            openingDebit += opDr;
            openingCredit += opCr;

            if (effNature === 'INCOME') {
                netIncomeFromOps += netCr;
                priorFyNominalNet += (parseFloat(l.prior_fy_credit) || 0) - (parseFloat(l.prior_fy_debit) || 0);
                continue;
            }
            if (effNature === 'EXPENSE') {
                netExpenseFromOps += netDr;
                priorFyNominalNet += (parseFloat(l.prior_fy_credit) || 0) - (parseFloat(l.prior_fy_debit) || 0);
                continue;
            }

            // Stock-in-hand physical valuation sits in stock_in_hand
            if (ancestors.includes('STOCK_IN_HAND') || l.group_code === 'GRP-STOCK') {
                continue;
            }

            if (ancestors.includes('CAPITAL_ACCOUNT') || ancestors.includes('RESERVES_SURPLUS') || l.is_equity_classification || effNature === 'EQUITY') {
                liabilities.capital_and_reserves.total += netCr;
                liabilities.capital_and_reserves.ledgers.push({ ...l, amount: netCr.toFixed(2) });
            } else if (ancestors.includes('BANK_OD')) {
                if (netCr >= 0) {
                    liabilities.loans_and_borrowings.total += netCr;
                    liabilities.loans_and_borrowings.ledgers.push({ ...l, amount: netCr.toFixed(2), classification: 'BANK_OVERDRAFT' });
                } else {
                    assets.current_assets.bank_accounts.total += netDr;
                    assets.current_assets.bank_accounts.ledgers.push({ ...l, amount: netDr.toFixed(2) });
                }
            } else if (ancestors.includes('LOANS_LIABILITY') || ancestors.includes('SECURED_LOANS') || ancestors.includes('UNSECURED_LOANS') || l.group_code === 'GRP-LOAN') {
                if (netCr >= 0) {
                    liabilities.loans_and_borrowings.total += netCr;
                    liabilities.loans_and_borrowings.ledgers.push({ ...l, amount: netCr.toFixed(2) });
                } else {
                    assets.current_assets.other_assets.total += netDr;
                    assets.current_assets.other_assets.ledgers.push({ ...l, amount: netDr.toFixed(2), classification: 'DEBIT_BALANCE' });
                }
            } else if (ancestors.includes('SUNDRY_CREDITORS') || l.group_code === 'GRP-CREDITORS') {
                if (netCr >= 0) {
                    liabilities.current_liabilities.sundry_creditors.total += netCr;
                    liabilities.current_liabilities.sundry_creditors.ledgers.push({ ...l, amount: netCr.toFixed(2) });
                } else {
                    assets.current_assets.other_assets.total += netDr;
                    assets.current_assets.other_assets.ledgers.push({ ...l, amount: netDr.toFixed(2), classification: 'ADVANCE_TO_SUPPLIERS' });
                }
            } else if (ancestors.includes('DUTIES_TAXES') || l.group_code === 'GRP-TAXES') {
                if (netCr >= 0) {
                    liabilities.current_liabilities.duties_and_taxes.total += netCr;
                    liabilities.current_liabilities.duties_and_taxes.ledgers.push({ ...l, amount: netCr.toFixed(2) });
                } else {
                    assets.current_assets.other_assets.total += netDr;
                    assets.current_assets.other_assets.ledgers.push({ ...l, amount: netDr.toFixed(2), classification: 'INPUT_TAX_CREDIT' });
                }
            } else if (ancestors.includes('FIXED_ASSETS') || l.group_code === 'GRP-FA') {
                if (netDr >= 0) {
                    assets.fixed_assets.total += netDr;
                    assets.fixed_assets.ledgers.push({ ...l, amount: netDr.toFixed(2) });
                } else {
                    liabilities.current_liabilities.other_liabilities.total += netCr;
                    liabilities.current_liabilities.other_liabilities.ledgers.push({ ...l, amount: netCr.toFixed(2), classification: 'CREDIT_BALANCE' });
                }
            } else if (ancestors.includes('INVESTMENTS') || l.group_code === 'GRP-INV') {
                if (netDr >= 0) {
                    assets.investments.total += netDr;
                    assets.investments.ledgers.push({ ...l, amount: netDr.toFixed(2) });
                } else {
                    liabilities.current_liabilities.other_liabilities.total += netCr;
                    liabilities.current_liabilities.other_liabilities.ledgers.push({ ...l, amount: netCr.toFixed(2), classification: 'CREDIT_BALANCE' });
                }
            } else if (ancestors.includes('SUNDRY_DEBTORS') || l.group_code === 'GRP-DEBTORS') {
                if (netDr >= 0) {
                    assets.current_assets.sundry_debtors.total += netDr;
                    assets.current_assets.sundry_debtors.ledgers.push({ ...l, amount: netDr.toFixed(2) });
                } else {
                    liabilities.current_liabilities.other_liabilities.total += netCr;
                    liabilities.current_liabilities.other_liabilities.ledgers.push({ ...l, amount: netCr.toFixed(2), classification: 'ADVANCE_FROM_CUSTOMERS' });
                }
            } else if (ancestors.includes('CASH_IN_HAND') || l.group_code === 'GRP-CASH') {
                if (netDr >= 0) {
                    assets.current_assets.cash_in_hand.total += netDr;
                    assets.current_assets.cash_in_hand.ledgers.push({ ...l, amount: netDr.toFixed(2) });
                } else {
                    liabilities.current_liabilities.other_liabilities.total += netCr;
                    liabilities.current_liabilities.other_liabilities.ledgers.push({ ...l, amount: netCr.toFixed(2), classification: 'OVERDRAWN_CASH_CR' });
                }
            } else if (ancestors.includes('BANK_ACCOUNTS') || l.group_code === 'GRP-BANK') {
                if (netDr >= 0) {
                    assets.current_assets.bank_accounts.total += netDr;
                    assets.current_assets.bank_accounts.ledgers.push({ ...l, amount: netDr.toFixed(2) });
                } else {
                    liabilities.loans_and_borrowings.total += netCr;
                    liabilities.loans_and_borrowings.ledgers.push({ ...l, amount: netCr.toFixed(2), classification: 'BANK_OVERDRAFT' });
                }
            } else if (effNature === 'ASSET') {
                if (netDr >= 0) {
                    assets.current_assets.other_assets.total += netDr;
                    assets.current_assets.other_assets.ledgers.push({ ...l, amount: netDr.toFixed(2) });
                } else {
                    liabilities.current_liabilities.other_liabilities.total += netCr;
                    liabilities.current_liabilities.other_liabilities.ledgers.push({ ...l, amount: netCr.toFixed(2), classification: 'CREDIT_BALANCE' });
                }
            } else {
                if (netCr >= 0) {
                    liabilities.current_liabilities.other_liabilities.total += netCr;
                    liabilities.current_liabilities.other_liabilities.ledgers.push({ ...l, amount: netCr.toFixed(2) });
                } else {
                    assets.current_assets.other_assets.total += netDr;
                    assets.current_assets.other_assets.ledgers.push({ ...l, amount: netDr.toFixed(2), classification: 'DEBIT_BALANCE' });
                }
            }
        }

        const currentPeriodNetProfit = +(netIncomeFromOps - netExpenseFromOps + (physicalStockTotal - openingStock)).toFixed(2);
        liabilities.profit_and_loss = {
            total: currentPeriodNetProfit,
            is_profit: currentPeriodNetProfit >= 0
        };

        // Only emit synthetic Prior-Period P&L if centralized engine did not already resolve carry-forward / explicit snapshot
        const priorFyHandledCentrally = Boolean(
            balanceBundle.carry_forward_summary?.applied ||
            balanceBundle.carry_forward_summary?.is_explicit_fy_snapshot
        );
        const priorFyRetainedProfit = priorFyHandledCentrally
            ? 0
            : +(priorFyNominalNet + (stockVal.prior_fy_stock_adjustment || 0)).toFixed(2);
        if (!priorFyHandledCentrally && Math.abs(priorFyRetainedProfit) > 0.001) {
            liabilities.capital_and_reserves.total += priorFyRetainedProfit;
            liabilities.capital_and_reserves.ledgers.push({
                ledger_id: 'prior-period-retained-pnl',
                ledger_name: 'Retained Prior-Period Profit & Loss',
                ledger_code: 'PRIOR-RET-PNL',
                amount: priorFyRetainedProfit.toFixed(2),
                classification: 'PRIOR_PERIOD_RETAINED_PNL'
            });
        }

        const openingDifference = +(openingDebit - openingCredit).toFixed(2);
        if (openingDifference > 0.001) {
            liabilities.capital_and_reserves.total += openingDifference;
            liabilities.capital_and_reserves.ledgers.push({
                ledger_id: 'tally-diff-opening',
                ledger_name: 'Diff. in Opening Balances',
                ledger_code: 'DIFF-OP-BAL',
                amount: openingDifference.toFixed(2),
                classification: 'OPENING_BALANCE_EQUITY'
            });
        } else if (openingDifference < -0.001) {
            const negativeOpeningDifference = Math.abs(openingDifference);
            assets.current_assets.other_assets.total += negativeOpeningDifference;
            assets.current_assets.other_assets.ledgers.push({
                ledger_id: 'tally-diff-opening',
                ledger_name: 'Diff. in Opening Balances',
                ledger_code: 'DIFF-OP-BAL',
                amount: negativeOpeningDifference.toFixed(2),
                classification: 'OPENING_BALANCE_ASSET'
            });
        }

        liabilities.current_liabilities.total = +(
            liabilities.current_liabilities.sundry_creditors.total +
            liabilities.current_liabilities.duties_and_taxes.total +
            liabilities.current_liabilities.other_liabilities.total
        ).toFixed(2);

        liabilities.total = +(
            liabilities.capital_and_reserves.total +
            liabilities.profit_and_loss.total +
            liabilities.loans_and_borrowings.total +
            liabilities.current_liabilities.total
        ).toFixed(2);

        assets.current_assets.total = +(
            assets.current_assets.stock_in_hand.total +
            assets.current_assets.sundry_debtors.total +
            assets.current_assets.cash_in_hand.total +
            assets.current_assets.bank_accounts.total +
            assets.current_assets.other_assets.total
        ).toFixed(2);

        assets.total = +(
            assets.fixed_assets.total +
            assets.investments.total +
            assets.current_assets.total
        ).toFixed(2);

        const workingCapital = +(assets.current_assets.total - liabilities.current_liabilities.total).toFixed(2);
        const diff = +(Math.abs(liabilities.total - assets.total)).toFixed(2);

        return res.json({
            success: true,
            data: {
                as_on_date: asOnDate,
                liabilities: {
                    ...liabilities,
                    capital_and_reserves_total: liabilities.capital_and_reserves.total.toFixed(2),
                    loans_total: liabilities.loans_and_borrowings.total.toFixed(2),
                    current_liabilities_total: liabilities.current_liabilities.total.toFixed(2),
                    total_liabilities: liabilities.total.toFixed(2)
                },
                assets: {
                    ...assets,
                    fixed_assets_total: assets.fixed_assets.total.toFixed(2),
                    investments_total: assets.investments.total.toFixed(2),
                    current_assets_total: assets.current_assets.total.toFixed(2),
                    total_assets: assets.total.toFixed(2)
                },
                summary: {
                    total_liabilities: liabilities.total.toFixed(2),
                    total_assets: assets.total.toFixed(2),
                    difference: diff.toFixed(2),
                    is_balanced: diff < 0.05,
                    opening_difference: Math.abs(openingDifference).toFixed(2),
                    has_opening_difference: Math.abs(openingDifference) > 0.001,
                    working_capital: workingCapital.toFixed(2)
                }
            }
        });
    } catch (error) {
        console.error('Error in getBalanceSheet:', error);
        return res.status(error.statusCode || 500).json({ success: false, message: error.message, ...(error.details ? { details: error.details } : {}) });
    }
};

// 14. Expense Statement (Direct vs. Indirect Breakdown)
export const getExpenseStatement = async (req, res) => {
    try {
        const companyId = req.query.company_id || req.user?.company_id;
        const today = new Date();
        const fiscalYearStart = today.getMonth() >= 3 ? today.getFullYear() : today.getFullYear() - 1;
        const fromDate = req.query.from_date || `${fiscalYearStart}-04-01`;
        const toDate = req.query.to_date || today.toISOString().split('T')[0];

        const expensesRes = await pool.query(`
            SELECT 
                l.ledger_id,
                l.ledger_name,
                l.ledger_code,
                ag.group_name,
                ag.group_code,
                ag.affects_gross_profit,
                COUNT(vl.line_id)::INT AS voucher_count,
                COALESCE(SUM(vl.debit_amount - vl.credit_amount), 0)::NUMERIC(16,2) AS total_expense
            FROM ledgers l
            JOIN account_groups ag ON l.group_id = ag.group_id
            JOIN voucher_lines vl ON l.ledger_id = vl.ledger_id
            JOIN vouchers v ON vl.voucher_id = v.voucher_id AND v.is_posted = TRUE
            WHERE l.company_id = $1 AND v.voucher_date >= $2 AND v.voucher_date <= $3
              AND ag.nature = 'EXPENSE'
            GROUP BY l.ledger_id, l.ledger_name, l.ledger_code, ag.group_name, ag.group_code, ag.affects_gross_profit
            ORDER BY ag.affects_gross_profit DESC, total_expense DESC
        `, [companyId, fromDate, toDate]);

        let directTotal = 0;
        let indirectTotal = 0;
        const directList = [];
        const indirectList = [];

        for (const exp of expensesRes.rows) {
            const amt = parseFloat(exp.total_expense) || 0;
            if (exp.affects_gross_profit || exp.group_code === 'GRP-DIR-EXP' || exp.group_code === 'GRP-PURCHASE') {
                directTotal += amt;
                directList.push(exp);
            } else {
                indirectTotal += amt;
                indirectList.push(exp);
            }
        }

        const grandTotal = +(directTotal + indirectTotal).toFixed(2);

        return res.json({
            success: true,
            data: {
                from_date: fromDate,
                to_date: toDate,
                direct_expenses: {
                    total: directTotal.toFixed(2),
                    count: directList.length,
                    ledgers: directList
                },
                indirect_expenses: {
                    total: indirectTotal.toFixed(2),
                    count: indirectList.length,
                    ledgers: indirectList
                },
                grand_total: grandTotal.toFixed(2)
            }
        });
    } catch (error) {
        console.error('Error in getExpenseStatement:', error);
        return res.status(500).json({ success: false, message: error.message });
    }
};

export const getDayBookMonthlySummary = async (req, res) => {
    try {
        const companyId = req.scopeCompanyId || req.query.company_id || req.user?.company_id;
        const branchId = resolveBranchScope(req);
        const requestedFyId = req.query.financial_year_id;
        const voucherType = req.query.voucher_type;

        if (!companyId) {
            return res.status(400).json({ success: false, message: 'Company ID is required.' });
        }

        // Resolve requested FY, or current FY, or latest FY (or auto-seed if none exist)
        let fyRes;
        if (requestedFyId) {
            fyRes = await pool.query(`
                SELECT fy.*,
                       TO_CHAR(fy.start_date, 'YYYY-MM-DD') AS start_date_str,
                       TO_CHAR(fy.end_date, 'YYYY-MM-DD') AS end_date_str,
                       TO_CHAR(COALESCE(fy.books_beginning_from, fy.start_date), 'YYYY-MM-DD') AS books_beginning_str
                FROM financial_years fy
                WHERE fy.company_id = $1 AND fy.financial_year_id = $2
                LIMIT 1
            `, [companyId, requestedFyId]);
        }
        if (!fyRes || fyRes.rows.length === 0) {
            fyRes = await pool.query(`
                SELECT fy.*,
                       TO_CHAR(fy.start_date, 'YYYY-MM-DD') AS start_date_str,
                       TO_CHAR(fy.end_date, 'YYYY-MM-DD') AS end_date_str,
                       TO_CHAR(COALESCE(fy.books_beginning_from, fy.start_date), 'YYYY-MM-DD') AS books_beginning_str
                FROM financial_years fy
                WHERE fy.company_id = $1
                ORDER BY fy.is_current DESC, (CURRENT_DATE BETWEEN fy.start_date AND fy.end_date) DESC, fy.start_date DESC
                LIMIT 1
            `, [companyId]);
        }

        let fyRow = fyRes.rows[0];
        if (!fyRow) {
            const client = await pool.connect();
            try {
                await client.query('BEGIN');
                const resolved = await resolveFinancialYearForDate(client, companyId, new Date().toISOString().split('T')[0]);
                await client.query('COMMIT');
                fyRow = {
                    ...resolved.financialYear,
                    start_date_str: resolved.financialYear.start_date,
                    end_date_str: resolved.financialYear.end_date,
                    books_beginning_str: resolved.financialYear.books_beginning_from
                };
            } catch (seedErr) {
                await client.query('ROLLBACK');
                throw seedErr;
            } finally {
                client.release();
            }
        }
        let periodsRes = await pool.query(`
            SELECT period_id, financial_year_id, period_number, is_locked,
                   TO_CHAR(start_date, 'YYYY-MM-DD') AS start_date,
                   TO_CHAR(end_date, 'YYYY-MM-DD') AS end_date,
                   TO_CHAR(start_date, 'Mon YYYY') AS month_label
            FROM accounting_periods
            WHERE financial_year_id = $1
            ORDER BY period_number ASC
        `, [fyRow.financial_year_id]);

        if (periodsRes.rows.length === 0) {
            await ensureAccountingPeriodsForYear(pool, fyRow.financial_year_id, fyRow.start_date_str, fyRow.end_date_str);
            periodsRes = await pool.query(`
                SELECT period_id, financial_year_id, period_number, is_locked,
                       TO_CHAR(start_date, 'YYYY-MM-DD') AS start_date,
                       TO_CHAR(end_date, 'YYYY-MM-DD') AS end_date,
                       TO_CHAR(start_date, 'Mon YYYY') AS month_label
                FROM accounting_periods
                WHERE financial_year_id = $1
                ORDER BY period_number ASC
            `, [fyRow.financial_year_id]);
        }

        const periods = periodsRes.rows;
        const fyFrom = fyRow.start_date_str;
        const fyTo = fyRow.end_date_str;

        // Resolve Cash & Bank group IDs across nested subgroups + Duties & Taxes ancestry
        const [cashBankIds, taxGroupIds] = await Promise.all([
            resolveFilterGroupIds(pool, companyId, { groupCode: 'CASH_IN_HAND,BANK_ACCOUNTS' }),
            resolveFilterGroupIds(pool, companyId, { groupCode: 'DUTIES_TAXES' })
        ]);
        const cashBankIdArr = cashBankIds || [];

        // Fetch monthly Income & Expense from all posted voucher lines in the FY (branch-isolated)
        const monthFlowParams = [companyId, fyFrom, fyTo, cashBankIdArr, branchId];
        let monthFlowQuery = `
            SELECT
                TO_CHAR(DATE_TRUNC('month', v.voucher_date), 'YYYY-MM') AS month_key,
                COUNT(DISTINCT v.voucher_id)::INT AS voucher_count,
                COALESCE(SUM(CASE WHEN ag.nature = 'INCOME' THEN (vl.credit_amount - vl.debit_amount) ELSE 0 END), 0)::NUMERIC(16,2) AS income_amount,
                COALESCE(SUM(CASE WHEN ag.nature = 'EXPENSE' THEN (vl.debit_amount - vl.credit_amount) ELSE 0 END), 0)::NUMERIC(16,2) AS expense_amount,
                COALESCE(SUM(CASE WHEN l.group_id = ANY($4::BIGINT[]) THEN (vl.debit_amount - vl.credit_amount) ELSE 0 END), 0)::NUMERIC(16,2) AS cash_bank_movement
            FROM vouchers v
            JOIN voucher_types vt ON v.voucher_type_id = vt.voucher_type_id
            LEFT JOIN voucher_lines vl ON vl.voucher_id = v.voucher_id
            LEFT JOIN ledgers l ON l.ledger_id = vl.ledger_id
            LEFT JOIN account_groups ag ON ag.group_id = l.group_id
            WHERE v.company_id = $1
              AND v.is_posted = TRUE
              AND COALESCE(v.is_cancelled, FALSE) = FALSE
              AND ($5::BIGINT IS NULL OR v.branch_id = $5::BIGINT)
              AND v.voucher_date >= $2
              AND v.voucher_date <= $3
        `;

        if (voucherType) {
            const cleanVT = voucherType.trim().toUpperCase();
            const vtNoPrefix = cleanVT.replace(/^VCH-/, '');
            const vtWithPrefix = `VCH-${vtNoPrefix}`;
            monthFlowParams.push(cleanVT, vtWithPrefix, vtNoPrefix);
            monthFlowQuery += ` AND (
                UPPER(vt.voucher_type_code) = $${monthFlowParams.length - 2}
                OR UPPER(vt.voucher_type_code) = $${monthFlowParams.length - 1}
                OR UPPER(vt.base_category) = $${monthFlowParams.length}
            )`;
        }
        monthFlowQuery += ` GROUP BY DATE_TRUNC('month', v.voucher_date)`;
        const monthFlowRes = await pool.query(monthFlowQuery, monthFlowParams);

        const flowByMonthKey = new Map(
            monthFlowRes.rows.map(r => [r.month_key, {
                voucher_count: parseInt(r.voucher_count, 10) || 0,
                income: parseFloat(r.income_amount) || 0,
                expense: parseFloat(r.expense_amount) || 0,
                cash_bank_movement: parseFloat(r.cash_bank_movement) || 0
            }])
        );

        const fyBalanceBundle = await getCompanyLedgerBalances(pool, companyId, {
            financialYearId: fyRow.financial_year_id,
            fromDate: fyFrom,
            toDate: fyTo,
            branchId,
            includeInactive: true,
            includeReserved: false,
            nominalScopeFromFyStart: true
        });
        const cashBankIdSet = new Set(cashBankIdArr.map((id) => String(id)));
        let runningCash = cashBankIdSet.size
            ? fyBalanceBundle.ledgers
                .filter((l) => l.is_active !== false && cashBankIdSet.has(String(l.group_id)))
                .reduce((s, l) => s + Number(l.signed_opening || 0), 0)
            : 0;
        let fyTotalIncome = 0;
        let fyTotalExpense = 0;
        let fyTotalVouchers = 0;

        const months = periods.map(p => {
            const mKey = p.start_date.slice(0, 7);
            const flow = flowByMonthKey.get(mKey) || { voucher_count: 0, income: 0, expense: 0, cash_bank_movement: 0 };
            const openingCash = runningCash;
            runningCash = +(runningCash + flow.cash_bank_movement).toFixed(2);
            const netPL = +(flow.income - flow.expense).toFixed(2);

            fyTotalIncome = +(fyTotalIncome + flow.income).toFixed(2);
            fyTotalExpense = +(fyTotalExpense + flow.expense).toFixed(2);
            fyTotalVouchers += flow.voucher_count;

            return {
                period_id: p.period_id,
                period_number: p.period_number,
                month_label: p.month_label,
                start_date: p.start_date,
                end_date: p.end_date,
                is_locked: p.is_locked,
                voucher_count: flow.voucher_count,
                income: flow.income.toFixed(2),
                expense: flow.expense.toFixed(2),
                net_profit_loss: netPL.toFixed(2),
                is_profit: netPL >= 0,
                opening_cash_bank: Math.abs(openingCash).toFixed(2),
                opening_cash_bank_type: openingCash >= 0 ? 'DR' : 'CR',
                closing_cash_bank: Math.abs(runningCash).toFixed(2),
                closing_cash_bank_type: runningCash >= 0 ? 'DR' : 'CR'
            };
        });

        // Also include Duties & Taxes summary & physical stock valuation for FY P&L Overview (branch-isolated)
        const taxFlowsRes = taxGroupIds?.length
            ? await pool.query(`
                SELECT l.ledger_code,
                       COALESCE(SUM(vl.debit_amount), 0)::NUMERIC(16,2) AS debit_sum,
                       COALESCE(SUM(vl.credit_amount), 0)::NUMERIC(16,2) AS credit_sum
                FROM ledgers l
                JOIN voucher_lines vl ON l.ledger_id = vl.ledger_id
                JOIN vouchers v ON vl.voucher_id = v.voucher_id AND v.is_posted = TRUE AND COALESCE(v.is_cancelled, FALSE) = FALSE
                WHERE l.company_id = $1 AND ($5::BIGINT IS NULL OR v.branch_id = $5::BIGINT)
                  AND v.voucher_date >= $2 AND v.voucher_date <= $3
                  AND l.group_id = ANY($4::BIGINT[])
                GROUP BY l.ledger_code
            `, [companyId, fyFrom, fyTo, taxGroupIds, branchId])
            : { rows: [] };

        let outputGstCollected = 0;
        let inputGstCredit = 0;
        for (const t of taxFlowsRes.rows) {
            const netCr = (parseFloat(t.credit_sum) || 0) - (parseFloat(t.debit_sum) || 0);
            if (netCr > 0 || t.ledger_code?.includes('OUT')) outputGstCollected += Math.max(0, netCr);
            else if (netCr < 0 || t.ledger_code?.includes('-IN-')) inputGstCredit += Math.max(0, -netCr);
        }

        const stockValSummary = await resolvePeriodStockValuation(pool, companyId, {
            financialYearId: fyRow.financial_year_id,
            fromDate: fyFrom,
            toDate: fyTo,
            branchId,
            balanceBundle: fyBalanceBundle
        });
        const closingStock = stockValSummary.closing_stock;
        const operatingNet = +(fyTotalIncome - fyTotalExpense).toFixed(2);

        return res.json({
            success: true,
            data: {
                financial_year: {
                    financial_year_id: fyRow.financial_year_id,
                    year_label: fyRow.year_label,
                    start_date: fyFrom,
                    end_date: fyTo,
                    books_beginning_from: fyRow.books_beginning_str || fyFrom,
                    is_current: Boolean(fyRow.is_current),
                    is_closed: Boolean(fyRow.is_closed)
                },
                months,
                pnl_overview: {
                    total_vouchers: fyTotalVouchers,
                    total_income: fyTotalIncome.toFixed(2),
                    total_expense: fyTotalExpense.toFixed(2),
                    operating_net_profit: operatingNet.toFixed(2),
                    is_operating_profit: operatingNet >= 0,
                    closing_stock: closingStock.toFixed(2),
                    net_with_stock: (operatingNet + closingStock).toFixed(2),
                    output_gst_collected: outputGstCollected.toFixed(2),
                    input_gst_credit: inputGstCredit.toFixed(2)
                }
            }
        });
    } catch (error) {
        console.error('Error in getDayBookMonthlySummary:', error);
        return res.status(500).json({ success: false, message: error.message });
    }
};

export const getFinancialYears = async (req, res) => {
    try {
        const companyId = req.scopeCompanyId || req.query.company_id || req.user?.company_id;
        if (!companyId) {
            return res.status(400).json({ success: false, message: 'Company ID is required.' });
        }

        // Auto-seed default Financial Year if company has none
        const countRes = await pool.query(`SELECT COUNT(*)::int AS cnt FROM financial_years WHERE company_id = $1`, [companyId]);
        if (countRes.rows[0].cnt === 0) {
            const client = await pool.connect();
            try {
                await client.query('BEGIN');
                await resolveFinancialYearForDate(client, companyId, new Date().toISOString().split('T')[0]);
                await client.query('COMMIT');
            } catch (e) {
                await client.query('ROLLBACK');
                throw e;
            } finally {
                client.release();
            }
        }

        const result = await pool.query(`
            SELECT
                fy.financial_year_id,
                fy.company_id,
                fy.year_label,
                TO_CHAR(fy.start_date, 'YYYY-MM-DD') AS start_date,
                TO_CHAR(fy.end_date, 'YYYY-MM-DD') AS end_date,
                TO_CHAR(COALESCE(fy.books_beginning_from, fy.start_date), 'YYYY-MM-DD') AS books_beginning_from,
                fy.is_current,
                fy.is_closed,
                fy.closed_at,
                COUNT(DISTINCT ap.period_id)::INT AS period_count,
                COUNT(DISTINCT ap.period_id) FILTER (WHERE ap.is_locked)::INT AS locked_period_count,
                (SELECT COUNT(*)::INT FROM vouchers v WHERE v.company_id = fy.company_id AND v.is_posted = TRUE AND v.voucher_date BETWEEN fy.start_date AND fy.end_date) AS voucher_count
            FROM financial_years fy
            LEFT JOIN accounting_periods ap ON ap.financial_year_id = fy.financial_year_id
            WHERE fy.company_id = $1
            GROUP BY fy.financial_year_id
            ORDER BY fy.is_current DESC, fy.start_date DESC
        `, [companyId]);

        // Load periods for each FY cleanly
        const fyIds = result.rows.map(r => r.financial_year_id);
        let periodsByFy = {};
        if (fyIds.length > 0) {
            for (const row of result.rows) {
                await ensureAccountingPeriodsForYear(pool, row.financial_year_id, row.start_date, row.end_date);
            }
            const periodsRes = await pool.query(`
                SELECT
                    period_id,
                    financial_year_id,
                    period_number,
                    TO_CHAR(start_date, 'YYYY-MM-DD') AS start_date,
                    TO_CHAR(end_date, 'YYYY-MM-DD') AS end_date,
                    TO_CHAR(start_date, 'Mon YYYY') AS month_label,
                    is_locked,
                    locked_at
                FROM accounting_periods
                WHERE financial_year_id = ANY($1)
                ORDER BY financial_year_id, period_number ASC
            `, [fyIds]);

            for (const p of periodsRes.rows) {
                if (!periodsByFy[p.financial_year_id]) periodsByFy[p.financial_year_id] = [];
                periodsByFy[p.financial_year_id].push(p);
            }
        }

        const data = result.rows.map(r => ({
            ...r,
            periods: periodsByFy[r.financial_year_id] || []
        }));

        return res.json({ success: true, data });
    } catch (error) {
        return res.status(500).json({ success: false, message: error.message });
    }
};

export const createFinancialYear = async (req, res) => {
    const client = await pool.connect();
    try {
        const companyId = req.scopeCompanyId || req.body.company_id || req.user?.company_id;
        const { year_label, start_date, end_date, books_beginning_from, set_as_current = false } = req.body;
        if (!companyId || !year_label || !start_date || !end_date || new Date(end_date) <= new Date(start_date)) {
            return res.status(400).json({ success: false, message: 'Valid company, label, start date, and end date (after start date) are required.' });
        }

        const effectiveBooksBeginning = books_beginning_from || start_date;
        if (effectiveBooksBeginning < start_date || effectiveBooksBeginning > end_date) {
            return res.status(400).json({ success: false, message: 'Books Beginning From date must fall within the Financial Year Start and End dates.' });
        }

        await client.query('BEGIN');

        // Prevent overlapping date ranges for the same company
        const overlapRes = await client.query(`
            SELECT year_label, TO_CHAR(start_date, 'YYYY-MM-DD') AS sd, TO_CHAR(end_date, 'YYYY-MM-DD') AS ed
            FROM financial_years
            WHERE company_id = $1 AND start_date <= $3::date AND end_date >= $2::date
            LIMIT 1
        `, [companyId, start_date, end_date]);
        if (overlapRes.rows.length > 0) {
            const ov = overlapRes.rows[0];
            await client.query('ROLLBACK');
            return res.status(400).json({
                success: false,
                message: `Date range overlaps with existing Financial Year "${ov.year_label}" (${ov.sd} to ${ov.ed}).`
            });
        }

        const existingCount = await client.query(`SELECT COUNT(*)::int AS cnt FROM financial_years WHERE company_id = $1`, [companyId]);
        const makeCurrent = Boolean(set_as_current) || existingCount.rows[0].cnt === 0;

        if (makeCurrent) {
            await client.query(`UPDATE financial_years SET is_current = FALSE WHERE company_id = $1`, [companyId]);
        }

        const yearRes = await client.query(`
            INSERT INTO financial_years (company_id, year_label, start_date, end_date, books_beginning_from, is_current)
            VALUES ($1, $2, $3, $4, $5, $6)
            RETURNING financial_year_id, company_id, year_label,
                      TO_CHAR(start_date, 'YYYY-MM-DD') AS start_date,
                      TO_CHAR(end_date, 'YYYY-MM-DD') AS end_date,
                      TO_CHAR(COALESCE(books_beginning_from, start_date), 'YYYY-MM-DD') AS books_beginning_from,
                      is_current, is_closed
        `, [companyId, year_label.trim(), start_date, end_date, effectiveBooksBeginning, makeCurrent]);

        const createdFy = yearRes.rows[0];
        await ensureAccountingPeriodsForYear(client, createdFy.financial_year_id, start_date, end_date);

        // Attach existing vouchers/invoices within this date range to this newly defined FY
        await client.query(`UPDATE vouchers SET financial_year_id = $1 WHERE company_id = $2 AND voucher_date BETWEEN $3::date AND $4::date AND financial_year_id IS NULL`, [createdFy.financial_year_id, companyId, start_date, end_date]);
        await client.query(`UPDATE sales_invoices SET financial_year_id = $1 WHERE company_id = $2 AND invoice_date BETWEEN $3::date AND $4::date AND financial_year_id IS NULL`, [createdFy.financial_year_id, companyId, start_date, end_date]);
        await client.query(`UPDATE purchase_invoices SET financial_year_id = $1 WHERE company_id = $2 AND supplier_invoice_date BETWEEN $3::date AND $4::date AND financial_year_id IS NULL`, [createdFy.financial_year_id, companyId, start_date, end_date]);

        await client.query('COMMIT');
        return res.status(201).json({ success: true, message: `Financial Year "${createdFy.year_label}" created with 12 monthly periods.`, data: createdFy });
    } catch (error) {
        await client.query('ROLLBACK');
        return res.status(400).json({ success: false, message: error.message });
    } finally {
        client.release();
    }
};

export const updateFinancialYear = async (req, res) => {
    const client = await pool.connect();
    try {
        const companyId = req.scopeCompanyId || req.body.company_id || req.user?.company_id;
        const fyId = req.params.financial_year_id;
        const { year_label, books_beginning_from, is_current } = req.body;

        await client.query('BEGIN');
        const existingRes = await client.query(`
            SELECT financial_year_id, year_label,
                   TO_CHAR(start_date, 'YYYY-MM-DD') AS start_date,
                   TO_CHAR(end_date, 'YYYY-MM-DD') AS end_date
            FROM financial_years WHERE financial_year_id = $1 AND company_id = $2 FOR UPDATE
        `, [fyId, companyId]);
        if (existingRes.rows.length === 0) {
            await client.query('ROLLBACK');
            return res.status(404).json({ success: false, message: 'Financial year not found.' });
        }
        const existing = existingRes.rows[0];
        if (books_beginning_from && (books_beginning_from < existing.start_date || books_beginning_from > existing.end_date)) {
            await client.query('ROLLBACK');
            return res.status(400).json({ success: false, message: 'Books Beginning From must be within the Financial Year date range.' });
        }

        if (is_current === true) {
            await client.query(`UPDATE financial_years SET is_current = FALSE WHERE company_id = $1`, [companyId]);
        }

        const updated = await client.query(`
            UPDATE financial_years
            SET year_label = COALESCE($1, year_label),
                books_beginning_from = COALESCE($2, books_beginning_from),
                is_current = COALESCE($3, is_current)
            WHERE financial_year_id = $4 AND company_id = $5
            RETURNING financial_year_id, company_id, year_label,
                      TO_CHAR(start_date, 'YYYY-MM-DD') AS start_date,
                      TO_CHAR(end_date, 'YYYY-MM-DD') AS end_date,
                      TO_CHAR(COALESCE(books_beginning_from, start_date), 'YYYY-MM-DD') AS books_beginning_from,
                      is_current, is_closed
        `, [year_label ? year_label.trim() : null, books_beginning_from || null, is_current === undefined ? null : Boolean(is_current), fyId, companyId]);

        await client.query('COMMIT');
        return res.json({ success: true, message: 'Financial year updated.', data: updated.rows[0] });
    } catch (error) {
        await client.query('ROLLBACK');
        return res.status(400).json({ success: false, message: error.message });
    } finally {
        client.release();
    }
};

export const setCurrentFinancialYear = async (req, res) => {
    const client = await pool.connect();
    try {
        const companyId = req.scopeCompanyId || req.body?.company_id || req.query?.company_id || req.user?.company_id;
        const fyId = req.params.financial_year_id;
        await client.query('BEGIN');
        const check = await client.query(`SELECT financial_year_id, year_label FROM financial_years WHERE financial_year_id = $1 AND company_id = $2 FOR UPDATE`, [fyId, companyId]);
        if (check.rows.length === 0) {
            await client.query('ROLLBACK');
            return res.status(404).json({ success: false, message: 'Financial Year not found.' });
        }
        await client.query(`UPDATE financial_years SET is_current = FALSE WHERE company_id = $1`, [companyId]);
        const updated = await client.query(`
            UPDATE financial_years SET is_current = TRUE
            WHERE financial_year_id = $1 AND company_id = $2
            RETURNING financial_year_id, company_id, year_label,
                      TO_CHAR(start_date, 'YYYY-MM-DD') AS start_date,
                      TO_CHAR(end_date, 'YYYY-MM-DD') AS end_date,
                      TO_CHAR(COALESCE(books_beginning_from, start_date), 'YYYY-MM-DD') AS books_beginning_from,
                      is_current, is_closed
        `, [fyId, companyId]);
        await client.query('COMMIT');
        return res.json({ success: true, message: `Switched active Financial Year to ${updated.rows[0].year_label}.`, data: updated.rows[0] });
    } catch (error) {
        await client.query('ROLLBACK');
        return res.status(400).json({ success: false, message: error.message });
    } finally {
        client.release();
    }
};

export const toggleFinancialYearClose = async (req, res) => {
    try {
        const companyId = req.scopeCompanyId || req.body?.company_id || req.user?.company_id;
        const fyId = req.params.financial_year_id;
        const close = req.body?.closed !== false;
        const empId = req.user?.employee_id || null;
        const updated = await pool.query(`
            UPDATE financial_years
            SET is_closed = $1,
                closed_at = CASE WHEN $1 THEN CURRENT_TIMESTAMP ELSE NULL END,
                closed_by = CASE WHEN $1 THEN $2 ELSE NULL END
            WHERE financial_year_id = $3 AND company_id = $4
            RETURNING financial_year_id, company_id, year_label,
                      TO_CHAR(start_date, 'YYYY-MM-DD') AS start_date,
                      TO_CHAR(end_date, 'YYYY-MM-DD') AS end_date,
                      is_current, is_closed, closed_at
        `, [close, empId, fyId, companyId]);
        if (updated.rows.length === 0) return res.status(404).json({ success: false, message: 'Financial Year not found.' });
        return res.json({
            success: true,
            message: `${updated.rows[0].year_label} has been ${close ? 'closed' : 'reopened'}.`,
            data: updated.rows[0]
        });
    } catch (error) {
        return res.status(400).json({ success: false, message: error.message });
    }
};

export const setPeriodLock = async (req, res) => {
    try {
        const companyId = req.scopeCompanyId || req.user?.company_id;
        const periodId = req.params.period_id;
        const locked = req.body.locked !== false;
        const result = await pool.query(`
            UPDATE accounting_periods ap
            SET is_locked = $1, locked_at = CASE WHEN $1 THEN CURRENT_TIMESTAMP ELSE NULL END,
                locked_by = CASE WHEN $1 THEN $2 ELSE NULL END
            FROM financial_years fy
            WHERE ap.period_id = $3 AND ap.financial_year_id = fy.financial_year_id AND fy.company_id = $4
            RETURNING ap.*
        `, [locked, req.user?.employee_id || null, periodId, companyId]);
        if (result.rows.length === 0) return res.status(404).json({ success: false, message: 'Accounting period not found.' });
        return res.json({ success: true, data: result.rows[0] });
    } catch (error) {
        return res.status(400).json({ success: false, message: error.message });
    }
};

// 9c. Post Draft Voucher Atomically
export const postVoucherDraft = async (req, res) => {
    const client = await pool.connect();
    try {
        const companyId = req.scopeCompanyId || req.user?.company_id;
        const voucherId = req.params.id;
        await client.query('BEGIN');

        const vRes = await client.query(
            `SELECT v.*, vt.voucher_type_code, vt.base_category
             FROM vouchers v
             JOIN voucher_types vt ON vt.voucher_type_id = v.voucher_type_id
             WHERE v.voucher_id = $1 AND v.company_id = $2 FOR UPDATE OF v`,
            [voucherId, companyId]
        );
        if (vRes.rows.length === 0) {
            await client.query('ROLLBACK');
            return res.status(404).json({ success: false, message: 'Voucher not found.' });
        }
        const v = vRes.rows[0];
        if (v.is_cancelled || v.is_reversed) {
            await client.query('ROLLBACK');
            return res.status(400).json({ success: false, message: 'Cancelled or reversed voucher cannot be posted.' });
        }
        if (v.is_posted) {
            await client.query('ROLLBACK');
            return res.status(409).json({ success: false, message: `Voucher "${v.voucher_number}" is already posted.` });
        }

        const linesRes = await client.query(`SELECT * FROM voucher_lines WHERE voucher_id = $1 ORDER BY line_number`, [voucherId]);
        await validateVoucherPayload(client, companyId, {
            voucherTypeCode: v.base_category || v.voucher_type_code,
            lines: linesRes.rows,
            sourceModule: v.source_module || 'MANUAL',
            originalVoucherId: v.original_voucher_id || null,
            existingVoucherId: Number(voucherId)
        });

        await resolveFinancialYearForDate(client, companyId, v.voucher_date);

        let postedBy = req.user?.employee_id || null;
        if (postedBy) {
            const emp = await client.query('SELECT employee_id FROM employees WHERE employee_id = $1 LIMIT 1', [postedBy]);
            if (emp.rows.length === 0) postedBy = null;
        }

        const updRes = await client.query(
            `UPDATE vouchers SET is_posted = TRUE, posted_by = $1, posted_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP WHERE voucher_id = $2 RETURNING *`,
            [postedBy, voucherId]
        );

        const uniqueLedgers = new Set(linesRes.rows.map((r) => r.ledger_id));
        for (const lid of uniqueLedgers) {
            await recalculateLedgerBalance(client, lid, companyId);
        }

        await recordAccountingAudit(client, {
            companyId,
            entityName: 'vouchers',
            entityId: voucherId,
            actionType: 'POST',
            preState: { is_posted: false },
            postState: updRes.rows[0],
            performedBy: postedBy,
            clientIp: req.ip
        });

        await client.query('COMMIT');
        return res.json({ success: true, message: `Voucher "${v.voucher_number}" posted.`, data: updRes.rows[0] });
    } catch (error) {
        await client.query('ROLLBACK');
        return res.status(error.statusCode || 400).json({ success: false, message: error.message });
    } finally {
        client.release();
    }
};

// 9d. Cancel Posted/Draft Voucher (Preserves Voucher Record & Reverses Ledger Effect Auditably)
export const cancelVoucher = async (req, res) => {
    const client = await pool.connect();
    try {
        const companyId = req.scopeCompanyId || req.user?.company_id;
        const voucherId = req.params.id;
        const reason = String(req.body?.reason || '').trim() || 'Cancelled via accounting lifecycle control';
        await client.query('BEGIN');

        const branchId = resolveBranchScope(req);
        const vRes = await client.query(
            `SELECT * FROM vouchers WHERE voucher_id = $1 AND company_id = $2 AND ($3::BIGINT IS NULL OR branch_id = $3::BIGINT) FOR UPDATE`,
            [voucherId, companyId, branchId]
        );
        if (vRes.rows.length === 0) {
            await client.query('ROLLBACK');
            return res.status(404).json({ success: false, message: 'Voucher not found.' });
        }
        const v = vRes.rows[0];
        if (v.is_cancelled) {
            await client.query('ROLLBACK');
            return res.status(409).json({ success: false, message: `Voucher "${v.voucher_number}" is already cancelled.` });
        }
        if (v.is_reversed) {
            await client.query('ROLLBACK');
            return res.status(400).json({ success: false, message: `Voucher "${v.voucher_number}" was already reversed and cannot be cancelled again.` });
        }

        let cancelledBy = req.user?.employee_id || null;
        if (cancelledBy) {
            const emp = await client.query('SELECT employee_id FROM employees WHERE employee_id = $1 LIMIT 1', [cancelledBy]);
            if (emp.rows.length === 0) cancelledBy = null;
        }

        const updRes = await client.query(`
            UPDATE vouchers
            SET is_posted = FALSE,
                is_cancelled = TRUE,
                cancelled_at = CURRENT_TIMESTAMP,
                cancelled_by = $1,
                cancellation_reason = $2,
                updated_at = CURRENT_TIMESTAMP
            WHERE voucher_id = $3
            RETURNING *
        `, [cancelledBy, reason, voucherId]);

        const linesRes = await client.query(`SELECT DISTINCT ledger_id FROM voucher_lines WHERE voucher_id = $1`, [voucherId]);
        for (const r of linesRes.rows) {
            await recalculateLedgerBalance(client, r.ledger_id, companyId);
        }

        await recordAccountingAudit(client, {
            companyId,
            entityName: 'vouchers',
            entityId: voucherId,
            actionType: 'CANCEL',
            preState: v,
            postState: updRes.rows[0],
            performedBy: cancelledBy,
            clientIp: req.ip
        });

        await client.query('COMMIT');
        return res.json({ success: true, message: `Voucher "${v.voucher_number}" cancelled safely.`, data: updRes.rows[0] });
    } catch (error) {
        await client.query('ROLLBACK');
        return res.status(error.statusCode || 400).json({ success: false, message: error.message });
    } finally {
        client.release();
    }
};

export const reverseVoucher = async (req, res) => {
    const client = await pool.connect();
    try {
        const companyId = req.scopeCompanyId || req.user?.company_id;
        const voucherId = req.params.id;
        const branchId = resolveBranchScope(req);
        await client.query('BEGIN');
        const originalRes = await client.query(`
            SELECT v.*, vt.base_category FROM vouchers v
            JOIN voucher_types vt ON vt.voucher_type_id = v.voucher_type_id
            WHERE v.voucher_id = $1 AND v.company_id = $2
              AND ($3::BIGINT IS NULL OR v.branch_id = $3::BIGINT)
            FOR UPDATE OF v
        `, [voucherId, companyId, branchId]);
        const original = originalRes.rows[0];
        if (!original) throw new Error('Voucher not found.');
        if (!original.is_posted || original.is_reversed || original.is_cancelled) {
            throw new Error('Only a posted, unreversed, active voucher can be reversed.');
        }

        const linesRes = await client.query(`SELECT * FROM voucher_lines WHERE voucher_id = $1 ORDER BY line_number`, [voucherId]);
        const voucherNumber = await generateVoucherNumber(
            client,
            companyId,
            original.branch_id,
            `${String(original.voucher_number || 'VCH').slice(0, 12)}-REV`
        );
        let reversalCreatedBy = req.user?.employee_id || null;
        if (reversalCreatedBy) {
            const empCheck = await client.query('SELECT employee_id FROM employees WHERE employee_id = $1 LIMIT 1', [reversalCreatedBy]);
            if (empCheck.rows.length === 0) reversalCreatedBy = null;
        }
        const reversalRes = await client.query(`
            INSERT INTO vouchers (
                company_id, branch_id, financial_year_id, voucher_type_id, voucher_number, voucher_date,
                narration, reference_number, source_module, source_document_id, original_voucher_id, is_posted, is_reversed,
                created_by, posted_by, posted_at
            ) VALUES ($1, $2, $3, $4, $5, CURRENT_DATE, $6, $7, 'MANUAL', $8, $8, TRUE, FALSE, $9, $9, CURRENT_TIMESTAMP)
            RETURNING *
        `, [companyId, original.branch_id, original.financial_year_id, original.voucher_type_id, voucherNumber,
            `Reversal of ${original.voucher_number}: ${original.narration || ''}`, original.voucher_number, voucherId,
            reversalCreatedBy]);
        const reversal = reversalRes.rows[0];

        const affectedLedgerIds = new Set();
        for (const line of linesRes.rows) {
            await client.query(`
                INSERT INTO voucher_lines (voucher_id, line_number, ledger_id, debit_amount, credit_amount, narration)
                VALUES ($1, $2, $3, $4, $5, $6)
            `, [reversal.voucher_id, line.line_number, line.ledger_id, line.credit_amount, line.debit_amount, 'Reversal entry']);
            affectedLedgerIds.add(line.ledger_id);
        }
        for (const ledgerId of affectedLedgerIds) {
            await recalculateLedgerBalance(client, ledgerId, companyId);
        }
        await client.query(`UPDATE vouchers SET is_reversed = TRUE, reversed_by_voucher_id = $1 WHERE voucher_id = $2`, [reversal.voucher_id, voucherId]);

        await recordAccountingAudit(client, {
            companyId,
            entityName: 'vouchers',
            entityId: voucherId,
            actionType: 'REVERSE',
            preState: original,
            postState: { reversal_voucher_id: reversal.voucher_id, reversal_voucher_number: reversal.voucher_number },
            performedBy: reversalCreatedBy,
            clientIp: req.ip
        });

        await client.query('COMMIT');
        return res.status(201).json({ success: true, data: reversal });
    } catch (error) {
        await client.query('ROLLBACK');
        return res.status(400).json({ success: false, message: error.message });
    } finally {
        client.release();
    }
};

// Bulk Import Ledgers from Excel / CSV
export const bulkImportLedgers = async (req, res) => {
    const client = await pool.connect();
    try {
        const companyId = req.scopeCompanyId || req.body.company_id || req.user?.company_id;
        const branchId = resolveBranchScope(req);
        if (!companyId) {
            return res.status(400).json({ success: false, message: 'Company ID is required.' });
        }

        const { items } = req.body;
        if (!Array.isArray(items) || items.length === 0) {
            return res.status(400).json({ success: false, message: 'No ledger items provided for import.' });
        }

        await client.query('BEGIN');

        let insertedCount = 0;
        let updatedCount = 0;
        const errors = [];

        for (let i = 0; i < items.length; i++) {
            const row = items[i];
            const rowNum = i + 1;

            const ledgerName = (row.ledger_name || row.name || '').trim();
            if (!ledgerName) {
                errors.push(`Row ${rowNum}: Ledger Name is required.`);
                continue;
            }

            let ledgerCode = (row.ledger_code || row.code || '').trim().toUpperCase();
            if (!ledgerCode) {
                ledgerCode = `LED-${Math.floor(1000 + Math.random() * 9000)}`;
            }

            // Resolve Account Group
            const groupId = await resolveAccountGroupId(client, companyId, row.account_group || row.group_name || row.group_code || row.group_id, branchId);
            if (!groupId) {
                errors.push(`Row ${rowNum}: Valid Account Group could not be resolved for "${row.account_group || 'blank'}".`);
                continue;
            }

            const openingBal = parseFloat(row.opening_balance || row.balance) || 0;
            const opType = (row.opening_balance_type || row.balance_type || 'DR').toUpperCase() === 'CR' ? 'CR' : 'DR';
            const notes = (row.notes || row.description || '').trim() || null;
            const creditLimit = parseFloat(row.credit_limit) || 0;
            const creditPeriod = parseInt(row.credit_period_days || row.credit_period) || 0;
            const taxType = (row.tax_type || 'NONE').toUpperCase().trim();
            const maintainBill = Boolean(row.maintain_bill_by_bill);

        const existing = await client.query(
            `SELECT ledger_id, is_reserved_system_account
             FROM ledgers
             WHERE company_id = $1
               AND (branch_id IS NOT DISTINCT FROM $4::BIGINT)
               AND (ledger_code = $2 OR ledger_name ILIKE $3)`,
            [companyId, ledgerCode, ledgerName, branchId]
        );

        if (existing.rows.length > 0) {
            if (existing.rows[0].is_reserved_system_account) {
                errors.push(`Row ${rowNum}: Reserved system ledger "${ledgerName}" cannot be modified via bulk import.`);
                continue;
            }
            await client.query(`
                    UPDATE ledgers SET
                        ledger_name = $1, group_id = $2, notes = COALESCE($3, notes),
                        credit_limit = $4, default_credit_period_days = $5,
                        tax_type = $6, maintain_bill_by_bill = $7, updated_at = CURRENT_TIMESTAMP
                    WHERE ledger_id = $8
                `, [
                    ledgerName, groupId, notes, creditLimit, creditPeriod,
                    taxType, maintainBill, existing.rows[0].ledger_id
                ]);
                updatedCount++;
            } else {
                await client.query(`
                    INSERT INTO ledgers (
                        company_id, branch_id, group_id, ledger_name, ledger_code, currency_code,
                        opening_balance, opening_balance_type, opening_balance_date, notes,
                        current_balance, current_balance_type,
                        maintain_bill_by_bill, default_credit_period_days, credit_limit,
                        tax_type, is_active, is_system_defined
                    ) VALUES (
                        $1, $2, $3, $4, $5, 'INR',
                        $6, $7, CURRENT_DATE, $8,
                        $6, $7,
                        $9, $10, $11,
                        $12, TRUE, FALSE
                    )
                `, [
                    companyId, branchId, groupId, ledgerName, ledgerCode,
                    openingBal, opType, notes,
                    maintainBill, creditPeriod, creditLimit,
                    taxType
                ]);
                insertedCount++;
            }
        }

        if (errors.length > 0 && insertedCount === 0 && updatedCount === 0) {
            await client.query('ROLLBACK');
            return res.status(400).json({ success: false, message: 'Import failed.', errors });
        }

        await client.query('COMMIT');
        return res.status(200).json({
            success: true,
            message: `Successfully processed ${insertedCount + updatedCount} ledgers (${insertedCount} added, ${updatedCount} updated).`,
            insertedCount,
            updatedCount,
            errors
        });
    } catch (error) {
        await client.query('ROLLBACK');
        console.error('Error in bulkImportLedgers:', error);
        return res.status(500).json({ success: false, message: 'Internal server error', error: error.message });
    } finally {
        client.release();
    }
};

// 14. Pre-Migration Read-Only Ledger Classification Assessment
export const getLedgerMigrationAssessment = async (req, res) => {
    try {
        const companyId = req.scopeCompanyId || req.query.company_id || req.user?.company_id;
        if (!companyId) {
            return res.status(400).json({ success: false, message: 'Company ID is required.' });
        }
        const assessment = await generateLedgerMigrationAssessment(pool, companyId);
        return res.json({ success: true, data: assessment });
    } catch (error) {
        console.error('Error in getLedgerMigrationAssessment:', error);
        return res.status(error.statusCode || 500).json({ success: false, message: error.message });
    }
};

// 15. Centralized Accounting Balance Engine Endpoints (Stage 7)
export const getCentralizedLedgerBalances = async (req, res) => {
    try {
        const companyId = req.scopeCompanyId || req.query.company_id || req.user?.company_id;
        const scopedBranchId = resolveBranchScope(req);
        const {
            financial_year_id,
            from_date,
            to_date,
            as_on_date,
            cost_centre_id,
            include_inactive,
            include_reserved
        } = req.query;
        const bundle = await getCompanyLedgerBalances(pool, companyId, {
            financialYearId: financial_year_id || null,
            fromDate: from_date || null,
            toDate: to_date || null,
            asOnDate: as_on_date || null,
            branchId: scopedBranchId || null,
            costCentreId: cost_centre_id || null,
            includeInactive: include_inactive !== 'false',
            includeReserved: include_reserved !== 'false'
        });
        return res.json({ success: true, data: bundle });
    } catch (error) {
        return res.status(error.statusCode || 500).json({ success: false, message: error.message });
    }
};

export const getCentralizedGroupBalances = async (req, res) => {
    try {
        const companyId = req.scopeCompanyId || req.query.company_id || req.user?.company_id;
        const scopedBranchId = resolveBranchScope(req);
        const { financial_year_id, from_date, to_date, as_on_date, cost_centre_id } = req.query;
        const summary = await getRecursiveGroupBalances(pool, companyId, {
            financialYearId: financial_year_id || null,
            fromDate: from_date || null,
            toDate: to_date || null,
            asOnDate: as_on_date || null,
            branchId: scopedBranchId || null,
            costCentreId: cost_centre_id || null
        });
        return res.json({ success: true, data: summary });
    } catch (error) {
        return res.status(error.statusCode || 500).json({ success: false, message: error.message });
    }
};

export const reconcileLedgerBalances = async (req, res) => {
    try {
        const companyId = req.scopeCompanyId || req.body?.company_id || req.query?.company_id || req.user?.company_id;
        const repair = Boolean(req.body?.repair);
        const report = await reconcileCompanyLedgerBalances(pool, companyId, { repair });
        return res.json({ success: true, data: report });
    } catch (error) {
        return res.status(error.statusCode || 500).json({ success: false, message: error.message });
    }
};
