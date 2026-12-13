/**
 * Centralized Accounting Nature & Recursive Group Classification Service
 * Single source of truth for Tally-style hierarchical group traversal,
 * accounting nature inheritance, effective primary group resolution,
 * financial reporting classification, and ledger capability resolution.
 */

export const ACCOUNTING_NATURES = ['ASSET', 'LIABILITY', 'INCOME', 'EXPENSE'];

export const PURCHASE_ALLOCATION_METHODS = ['NONE', 'BY_QUANTITY', 'BY_VALUE'];

export const NATURE_METADATA = {
    ASSET: {
        nature: 'ASSET',
        label: 'Assets',
        report_type: 'BALANCE_SHEET',
        normal_balance: 'DR'
    },
    LIABILITY: {
        nature: 'LIABILITY',
        label: 'Liabilities',
        report_type: 'BALANCE_SHEET',
        normal_balance: 'CR'
    },
    INCOME: {
        nature: 'INCOME',
        label: 'Income',
        report_type: 'PROFIT_AND_LOSS',
        normal_balance: 'CR'
    },
    EXPENSE: {
        nature: 'EXPENSE',
        label: 'Expenses',
        report_type: 'PROFIT_AND_LOSS',
        normal_balance: 'DR'
    }
};

/**
 * Maps both canonical Tally system codes and legacy GRP-* codes to standardized system roles
 * so existing company masters and new 28-group Tally hierarchies resolve uniformly.
 */
export const SYSTEM_ROLE_ALIASES = {
    BRANCH_DIVISIONS: ['BRANCH_DIVISIONS', 'BRANCH / DIVISIONS'],
    CAPITAL_ACCOUNT: ['CAPITAL_ACCOUNT', 'GRP-EQUITY', 'CAPITAL ACCOUNT'],
    CURRENT_ASSETS: ['CURRENT_ASSETS', 'GRP-CA', 'CURRENT ASSETS'],
    CURRENT_LIABILITIES: ['CURRENT_LIABILITIES', 'GRP-CL', 'CURRENT LIABILITIES'],
    FIXED_ASSETS: ['FIXED_ASSETS', 'GRP-FA', 'FIXED ASSETS'],
    INVESTMENTS: ['INVESTMENTS', 'GRP-INV', 'INVESTMENTS'],
    LOANS_LIABILITY: ['LOANS_LIABILITY', 'GRP-LOAN', 'LOANS (LIABILITY)'],
    MISC_EXPENSES_ASSET: ['MISC_EXPENSES_ASSET', 'MISC. EXPENSES (ASSET)'],
    SUSPENSE_ACCOUNT: ['SUSPENSE_ACCOUNT', 'SUSPENSE A/C'],
    SALES_ACCOUNTS: ['SALES_ACCOUNTS', 'GRP-SALES', 'SALES ACCOUNTS'],
    PURCHASE_ACCOUNTS: ['PURCHASE_ACCOUNTS', 'GRP-PURCHASE', 'PURCHASE ACCOUNTS'],
    DIRECT_INCOMES: ['DIRECT_INCOMES', 'GRP-DIR-INC', 'DIRECT INCOMES'],
    INDIRECT_INCOMES: ['INDIRECT_INCOMES', 'GRP-INDIR-INC', 'INDIRECT INCOMES'],
    DIRECT_EXPENSES: ['DIRECT_EXPENSES', 'GRP-DIR-EXP', 'DIRECT EXPENSES'],
    INDIRECT_EXPENSES: ['INDIRECT_EXPENSES', 'GRP-INDIR-EXP', 'INDIRECT EXPENSES'],
    BANK_ACCOUNTS: ['BANK_ACCOUNTS', 'GRP-BANK', 'BANK ACCOUNTS'],
    CASH_IN_HAND: ['CASH_IN_HAND', 'GRP-CASH', 'CASH-IN-HAND'],
    DEPOSITS_ASSET: ['DEPOSITS_ASSET', 'DEPOSITS (ASSET)'],
    LOANS_ADVANCES_ASSET: ['LOANS_ADVANCES_ASSET', 'LOANS & ADVANCES (ASSET)'],
    STOCK_IN_HAND: ['STOCK_IN_HAND', 'GRP-STOCK', 'STOCK-IN-HAND'],
    SUNDRY_DEBTORS: ['SUNDRY_DEBTORS', 'GRP-DEBTORS', 'SUNDRY DEBTORS'],
    DUTIES_TAXES: ['DUTIES_TAXES', 'GRP-TAXES', 'DUTIES & TAXES'],
    PROVISIONS: ['PROVISIONS'],
    SUNDRY_CREDITORS: ['SUNDRY_CREDITORS', 'GRP-CREDITORS', 'SUNDRY CREDITORS'],
    RESERVES_SURPLUS: ['RESERVES_SURPLUS', 'RESERVES & SURPLUS'],
    BANK_OD: ['BANK_OD', 'BANK OD A/C', 'BANK OCC A/C'],
    SECURED_LOANS: ['SECURED_LOANS', 'SECURED LOANS'],
    UNSECURED_LOANS: ['UNSECURED_LOANS', 'UNSECURED LOANS']
};

const CODE_TO_CANONICAL_ROLE = (() => {
    const map = new Map();
    for (const [role, aliases] of Object.entries(SYSTEM_ROLE_ALIASES)) {
        for (const alias of aliases) {
            map.set(String(alias).toUpperCase(), role);
        }
    }
    return map;
})();

export const LEGACY_WRAPPER_CODES = new Set(['GRP-ASSET', 'GRP-LIAB', 'GRP-INCOME', 'GRP-EXPENSE']);

/**
 * Authoritative 28 Predefined TallyPrime Accounting Groups:
 * - 15 Predefined Primary Groups (parent_code = null)
 * - 13 Predefined Subgroups (parent_code = primary system code)
 */
export const TALLY_28_PREDEFINED_GROUPS = [
    // --- 15 Predefined Primary Groups ---
    { group_name: 'Branch / Divisions', system_group_code: 'BRANCH_DIVISIONS', legacy_codes: [], parent_code: null, nature: 'LIABILITY', is_equity_classification: false, affects_gross_profit: false },
    { group_name: 'Capital Account', system_group_code: 'CAPITAL_ACCOUNT', legacy_codes: ['GRP-EQUITY'], alias: 'Equity & Capital', parent_code: null, nature: 'LIABILITY', is_equity_classification: true, affects_gross_profit: false },
    { group_name: 'Current Assets', system_group_code: 'CURRENT_ASSETS', legacy_codes: ['GRP-CA'], parent_code: null, nature: 'ASSET', is_equity_classification: false, affects_gross_profit: false },
    { group_name: 'Current Liabilities', system_group_code: 'CURRENT_LIABILITIES', legacy_codes: ['GRP-CL'], parent_code: null, nature: 'LIABILITY', is_equity_classification: false, affects_gross_profit: false },
    { group_name: 'Fixed Assets', system_group_code: 'FIXED_ASSETS', legacy_codes: ['GRP-FA'], parent_code: null, nature: 'ASSET', is_equity_classification: false, affects_gross_profit: false },
    { group_name: 'Investments', system_group_code: 'INVESTMENTS', legacy_codes: ['GRP-INV'], parent_code: null, nature: 'ASSET', is_equity_classification: false, affects_gross_profit: false },
    { group_name: 'Loans (Liability)', system_group_code: 'LOANS_LIABILITY', legacy_codes: ['GRP-LOAN'], alias: 'Loans & Borrowings', parent_code: null, nature: 'LIABILITY', is_equity_classification: false, affects_gross_profit: false },
    { group_name: 'Misc. Expenses (ASSET)', system_group_code: 'MISC_EXPENSES_ASSET', legacy_codes: [], parent_code: null, nature: 'ASSET', is_equity_classification: false, affects_gross_profit: false },
    { group_name: 'Suspense A/c', system_group_code: 'SUSPENSE_ACCOUNT', legacy_codes: [], parent_code: null, nature: 'LIABILITY', is_equity_classification: false, affects_gross_profit: false },
    { group_name: 'Sales Accounts', system_group_code: 'SALES_ACCOUNTS', legacy_codes: ['GRP-SALES'], parent_code: null, nature: 'INCOME', is_equity_classification: false, affects_gross_profit: true },
    { group_name: 'Purchase Accounts', system_group_code: 'PURCHASE_ACCOUNTS', legacy_codes: ['GRP-PURCHASE'], parent_code: null, nature: 'EXPENSE', is_equity_classification: false, affects_gross_profit: true },
    { group_name: 'Direct Incomes', system_group_code: 'DIRECT_INCOMES', legacy_codes: ['GRP-DIR-INC'], parent_code: null, nature: 'INCOME', is_equity_classification: false, affects_gross_profit: true },
    { group_name: 'Indirect Incomes', system_group_code: 'INDIRECT_INCOMES', legacy_codes: ['GRP-INDIR-INC'], parent_code: null, nature: 'INCOME', is_equity_classification: false, affects_gross_profit: false },
    { group_name: 'Direct Expenses', system_group_code: 'DIRECT_EXPENSES', legacy_codes: ['GRP-DIR-EXP'], parent_code: null, nature: 'EXPENSE', is_equity_classification: false, affects_gross_profit: true },
    { group_name: 'Indirect Expenses', system_group_code: 'INDIRECT_EXPENSES', legacy_codes: ['GRP-INDIR-EXP'], parent_code: null, nature: 'EXPENSE', is_equity_classification: false, affects_gross_profit: false },

    // --- 13 Predefined Subgroups ---
    { group_name: 'Bank Accounts', system_group_code: 'BANK_ACCOUNTS', legacy_codes: ['GRP-BANK'], parent_code: 'CURRENT_ASSETS', nature: 'ASSET', is_equity_classification: false, affects_gross_profit: false },
    { group_name: 'Cash-in-hand', system_group_code: 'CASH_IN_HAND', legacy_codes: ['GRP-CASH'], alias: 'Cash-in-Hand', parent_code: 'CURRENT_ASSETS', nature: 'ASSET', is_equity_classification: false, affects_gross_profit: false },
    { group_name: 'Deposits (Asset)', system_group_code: 'DEPOSITS_ASSET', legacy_codes: [], parent_code: 'CURRENT_ASSETS', nature: 'ASSET', is_equity_classification: false, affects_gross_profit: false },
    { group_name: 'Loans & Advances (Asset)', system_group_code: 'LOANS_ADVANCES_ASSET', legacy_codes: [], parent_code: 'CURRENT_ASSETS', nature: 'ASSET', is_equity_classification: false, affects_gross_profit: false },
    { group_name: 'Stock-in-hand', system_group_code: 'STOCK_IN_HAND', legacy_codes: ['GRP-STOCK'], alias: 'Stock-in-Hand', parent_code: 'CURRENT_ASSETS', nature: 'ASSET', is_equity_classification: false, affects_gross_profit: false },
    { group_name: 'Sundry Debtors', system_group_code: 'SUNDRY_DEBTORS', legacy_codes: ['GRP-DEBTORS'], alias: 'Sundry Debtors (Customers)', parent_code: 'CURRENT_ASSETS', nature: 'ASSET', is_equity_classification: false, affects_gross_profit: false },
    { group_name: 'Duties & Taxes', system_group_code: 'DUTIES_TAXES', legacy_codes: ['GRP-TAXES', 'DUTIES_AND_TAXES'], alias: 'Duties & Taxes (GST/TDS)', parent_code: 'CURRENT_LIABILITIES', nature: 'LIABILITY', is_equity_classification: false, affects_gross_profit: false },
    { group_name: 'Provisions', system_group_code: 'PROVISIONS', legacy_codes: [], parent_code: 'CURRENT_LIABILITIES', nature: 'LIABILITY', is_equity_classification: false, affects_gross_profit: false },
    { group_name: 'Sundry Creditors', system_group_code: 'SUNDRY_CREDITORS', legacy_codes: ['GRP-CREDITORS'], alias: 'Sundry Creditors (Suppliers)', parent_code: 'CURRENT_LIABILITIES', nature: 'LIABILITY', is_equity_classification: false, affects_gross_profit: false },
    { group_name: 'Reserves & Surplus', system_group_code: 'RESERVES_SURPLUS', legacy_codes: [], parent_code: 'CAPITAL_ACCOUNT', nature: 'LIABILITY', is_equity_classification: true, affects_gross_profit: false },
    { group_name: 'Bank OD A/c', system_group_code: 'BANK_OD', legacy_codes: [], alias: 'Bank OCC A/c', parent_code: 'LOANS_LIABILITY', nature: 'LIABILITY', is_equity_classification: false, affects_gross_profit: false },
    { group_name: 'Secured Loans', system_group_code: 'SECURED_LOANS', legacy_codes: [], parent_code: 'LOANS_LIABILITY', nature: 'LIABILITY', is_equity_classification: false, affects_gross_profit: false },
    { group_name: 'Unsecured Loans', system_group_code: 'UNSECURED_LOANS', legacy_codes: [], parent_code: 'LOANS_LIABILITY', nature: 'LIABILITY', is_equity_classification: false, affects_gross_profit: false }
];

const createServiceError = (message, statusCode = 400) => {
    const err = new Error(message);
    err.statusCode = statusCode;
    return err;
};

/**
 * Normalize an incoming or legacy accounting nature into Tally's four fundamental natures.
 * Capital & Equity retain isEquityClassification = true while carrying LIABILITY nature.
 */
export const normalizeAccountingNature = (rawNature, { allowEquityAlias = false } = {}) => {
    if (!rawNature) {
        throw createServiceError('Accounting nature is required (ASSET, LIABILITY, INCOME, or EXPENSE).', 400);
    }
    const upper = String(rawNature).trim().toUpperCase();
    if (upper === 'ASSET' || upper === 'ASSETS') {
        return { nature: 'ASSET', isEquityClassification: false };
    }
    if (upper === 'LIABILITY' || upper === 'LIABILITIES') {
        return { nature: 'LIABILITY', isEquityClassification: false };
    }
    if (upper === 'INCOME' || upper === 'INCOMES') {
        return { nature: 'INCOME', isEquityClassification: false };
    }
    if (upper === 'EXPENSE' || upper === 'EXPENSES') {
        return { nature: 'EXPENSE', isEquityClassification: false };
    }
    if (upper === 'EQUITY' && allowEquityAlias) {
        return { nature: 'LIABILITY', isEquityClassification: true };
    }
    throw createServiceError(
        `Invalid accounting nature "${rawNature}". Allowed values: ASSET, LIABILITY, INCOME, EXPENSE.`,
        400
    );
};

export const getNatureMetadata = (nature) => {
    const normalized = normalizeAccountingNature(nature, { allowEquityAlias: true });
    const meta = NATURE_METADATA[normalized.nature];
    return {
        ...meta,
        is_equity_classification: normalized.isEquityClassification
    };
};

export const resolveCanonicalRole = (groupCode, groupName = '') => {
    const byCode = CODE_TO_CANONICAL_ROLE.get(String(groupCode || '').trim().toUpperCase());
    if (byCode) return byCode;
    const byName = CODE_TO_CANONICAL_ROLE.get(String(groupName || '').trim().toUpperCase());
    return byName || null;
};

/**
 * Derive effective ledger & voucher capabilities from the full list of canonical ancestor roles.
 */
export const deriveCapabilitiesFromRoles = (canonicalRoles = [], { effectiveNature, affectsGrossProfit = false } = {}) => {
    const roleSet = new Set(canonicalRoles.filter(Boolean));
    const has = (r) => roleSet.has(r);

    const isSundryDebtor = has('SUNDRY_DEBTORS');
    const isSundryCreditor = has('SUNDRY_CREDITORS');
    const isBankOd = has('BANK_OD');
    const isBank = has('BANK_ACCOUNTS') || isBankOd;
    const isCash = has('CASH_IN_HAND');
    const isDutiesTaxes = has('DUTIES_TAXES');
    const isSales = has('SALES_ACCOUNTS');
    const isPurchase = has('PURCHASE_ACCOUNTS');
    const isStock = has('STOCK_IN_HAND');
    const isFixedAsset = has('FIXED_ASSETS');
    const isInvestments = has('INVESTMENTS');
    const isDepositsAsset = has('DEPOSITS_ASSET');
    const isLoansAdvancesAsset = has('LOANS_ADVANCES_ASSET');
    const isMiscExpensesAsset = has('MISC_EXPENSES_ASSET');
    const isCapital = has('CAPITAL_ACCOUNT');
    const isReservesSurplus = has('RESERVES_SURPLUS');
    const isProvisions = has('PROVISIONS');
    const isLoansLiability = has('LOANS_LIABILITY') || has('SECURED_LOANS') || has('UNSECURED_LOANS') || isBankOd;
    const isBranchDivisions = has('BRANCH_DIVISIONS');
    const isSuspense = has('SUSPENSE_ACCOUNT');
    const isDirectIncome = has('DIRECT_INCOMES') || isSales;
    const isIndirectIncome = has('INDIRECT_INCOMES');
    const isDirectExpense = has('DIRECT_EXPENSES') || isPurchase;
    const isIndirectExpense = has('INDIRECT_EXPENSES');

    return {
        is_sundry_debtor: isSundryDebtor,
        is_sundry_creditor: isSundryCreditor,
        is_bank: isBank,
        is_bank_od: isBankOd,
        is_cash: isCash,
        is_duties_taxes: isDutiesTaxes,
        is_sales: isSales,
        is_purchase: isPurchase,
        is_stock: isStock,
        is_fixed_asset: isFixedAsset,
        is_investments: isInvestments,
        is_deposits_asset: isDepositsAsset,
        is_loans_advances_asset: isLoansAdvancesAsset,
        is_misc_expenses_asset: isMiscExpensesAsset,
        is_capital: isCapital,
        is_reserves_surplus: isReservesSurplus,
        is_provisions: isProvisions,
        is_loans_liability: isLoansLiability,
        is_branch_divisions: isBranchDivisions,
        is_suspense: isSuspense,
        is_direct_income: isDirectIncome,
        is_indirect_income: isIndirectIncome,
        is_direct_expense: isDirectExpense,
        is_indirect_expense: isIndirectExpense,
        affects_gross_profit: Boolean(affectsGrossProfit),
        supports_bill_by_bill: isSundryDebtor || isSundryCreditor,
        supports_reconciliation: isBank,
        supports_tax_details: isDutiesTaxes || isSales || isPurchase || effectiveNature === 'EXPENSE' || effectiveNature === 'INCOME',
        supports_inventory: isStock || isSales || isPurchase,
        supports_cost_centres: effectiveNature === 'INCOME' || effectiveNature === 'EXPENSE',
        eligible_for_contra: isCash || isBank
    };
};

/**
 * Retrieve the full company group hierarchy using a PostgreSQL recursive CTE.
 * Resolves ancestors, primary group, effective nature, equity flag, report classification, and capabilities.
 */
export const getCompanyGroupsHierarchy = async (db, companyId, { includeInactive = false, branchId = null } = {}) => {
    if (!companyId) throw createServiceError('Company ID is required.', 400);

    const activeFilter = includeInactive ? '' : 'AND COALESCE(ag.is_active, TRUE) = TRUE';
    const resolvedBranchId = branchId ? Number(branchId) : null;

    const { rows } = await db.query(`
        WITH RECURSIVE group_tree AS (
            SELECT
                ag.*,
                0 AS depth,
                ARRAY[ag.group_id] AS path_ids,
                ARRAY[ag.group_code::TEXT] AS path_codes,
                ARRAY[ag.group_name::TEXT] AS path_names,
                ag.group_name::TEXT AS hierarchy_path,
                ag.group_id AS root_group_id,
                ag.group_code::TEXT AS root_group_code,
                ag.group_name::TEXT AS root_group_name,
                CASE WHEN ag.nature = 'EQUITY' THEN 'LIABILITY' ELSE ag.nature END AS effective_nature_calc,
                (COALESCE(ag.is_equity_classification, FALSE) OR ag.nature = 'EQUITY' OR ag.group_code IN ('GRP-EQUITY', 'CAPITAL_ACCOUNT', 'RESERVES_SURPLUS')) AS effective_equity_calc,
                COALESCE(ag.affects_gross_profit, FALSE) AS effective_gp_calc,
                COALESCE(ag.is_sub_ledger, FALSE) AS effective_subledger_calc,
                COALESCE(ag.net_balance_reporting, FALSE) AS effective_net_bal_calc
            FROM account_groups ag
            WHERE (ag.company_id = $1 OR ag.company_id IS NULL)
              AND ($2::BIGINT IS NULL OR ag.branch_id IS NULL OR ag.branch_id = $2::BIGINT)
              AND ag.parent_group_id IS NULL
              ${activeFilter}

            UNION ALL

            SELECT
                child.*,
                parent.depth + 1 AS depth,
                parent.path_ids || child.group_id,
                parent.path_codes || child.group_code::TEXT,
                parent.path_names || child.group_name::TEXT,
                parent.hierarchy_path || ' > ' || child.group_name::TEXT,
                parent.root_group_id,
                parent.root_group_code,
                parent.root_group_name,
                -- Inherit effective nature cleanly (normalize legacy wrapper/EQUITY while preserving child distinction under legacy 5-root wrapper until Stage 3 migration)
                CASE
                    WHEN parent.effective_nature_calc = 'EQUITY' THEN 'LIABILITY'
                    ELSE parent.effective_nature_calc
                END AS effective_nature_calc,
                (
                    parent.effective_equity_calc
                    OR COALESCE(child.is_equity_classification, FALSE)
                    OR child.nature = 'EQUITY'
                    OR child.group_code IN ('GRP-EQUITY', 'CAPITAL_ACCOUNT', 'RESERVES_SURPLUS')
                ) AS effective_equity_calc,
                CASE
                    WHEN parent.effective_nature_calc NOT IN ('INCOME', 'EXPENSE') THEN FALSE
                    WHEN child.is_system_group = TRUE AND parent.group_code IN ('GRP-INCOME', 'GRP-EXPENSE') THEN COALESCE(child.affects_gross_profit, FALSE)
                    ELSE parent.effective_gp_calc
                END AS effective_gp_calc,
                (parent.effective_subledger_calc OR COALESCE(child.is_sub_ledger, FALSE)) AS effective_subledger_calc,
                (parent.effective_net_bal_calc OR COALESCE(child.net_balance_reporting, FALSE)) AS effective_net_bal_calc
            FROM account_groups child
            INNER JOIN group_tree parent ON child.parent_group_id = parent.group_id
            WHERE (child.company_id = $1 OR child.company_id IS NULL)
              AND ($2::BIGINT IS NULL OR child.branch_id IS NULL OR child.branch_id = $2::BIGINT)
              AND NOT (child.group_id = ANY(parent.path_ids))
              ${activeFilter.replaceAll('ag.', 'child.')}
        )
        SELECT
            gt.*,
            pag.group_name AS parent_group_name,
            pag.group_code AS parent_group_code,
            (SELECT COUNT(*)::INT FROM ledgers l WHERE l.group_id = gt.group_id AND l.company_id = $1 AND ($2::BIGINT IS NULL OR l.branch_id = $2::BIGINT)) AS total_ledgers,
            (SELECT COUNT(*)::INT FROM account_groups cg WHERE cg.parent_group_id = gt.group_id AND (cg.company_id = $1 OR cg.company_id IS NULL) AND ($2::BIGINT IS NULL OR cg.branch_id IS NULL OR cg.branch_id = $2::BIGINT) AND COALESCE(cg.is_active, TRUE) = TRUE) AS child_group_count
        FROM group_tree gt
        LEFT JOIN account_groups pag ON pag.group_id = gt.parent_group_id
        ORDER BY gt.hierarchy_path ASC
    `, [companyId, resolvedBranchId]);

    const byId = new Map(rows.map((r) => [String(r.group_id), r]));

    return rows.map((row) => {
        const canonicalRoles = row.path_codes
            .map((c, idx) => {
                if (idx === row.path_codes.length - 1 && row.system_group_code) {
                    return row.system_group_code;
                }
                return resolveCanonicalRole(c, row.path_names[idx]);
            })
            .filter(Boolean);
        const canonicalRole = row.system_group_code || resolveCanonicalRole(row.group_code, row.group_name);
        const effNature = row.effective_nature_calc;
        const meta = NATURE_METADATA[effNature] || NATURE_METADATA.ASSET;
        const capabilities = deriveCapabilitiesFromRoles(canonicalRoles, {
            effectiveNature: effNature,
            affectsGrossProfit: row.effective_gp_calc
        });

        // Resolve primary group (skipping legacy synthetic wrapper GRP-ASSET/LIAB/INCOME/EXPENSE if present)
        let primaryIdx = 0;
        if (row.path_codes.length > 1 && LEGACY_WRAPPER_CODES.has(row.path_codes[0])) {
            primaryIdx = 1;
        }
        const primaryGroupId = row.path_ids[primaryIdx];
        const primaryGroupObj = byId.get(String(primaryGroupId));

        return {
            ...row,
            nature: effNature,
            raw_nature: row.nature,
            effective_nature: effNature,
            is_equity_classification: Boolean(row.effective_equity_calc),
            report_type: meta.report_type,
            normal_balance: meta.normal_balance,
            effective_affects_gross_profit: Boolean(row.effective_gp_calc),
            behaves_as_subledger: Boolean(row.is_sub_ledger),
            effective_behaves_as_subledger: Boolean(row.effective_subledger_calc),
            effective_net_balance_reporting: Boolean(row.effective_net_bal_calc),
            canonical_role: canonicalRole,
            predefined_ancestor_codes: canonicalRoles,
            primary_group_id: primaryGroupId,
            primary_group_name: primaryGroupObj?.group_name || row.root_group_name,
            primary_group_code: primaryGroupObj?.group_code || row.root_group_code,
            capabilities
        };
    });
};

/**
 * Resolve complete classification metadata (immediate parent, root primary group,
 * ancestor chain, descendant subtree IDs, effective nature, gross profit, and capabilities)
 * for a single accounting group.
 */
export const resolveGroupClassification = async (db, companyId, groupId) => {
    if (!companyId || !groupId) {
        throw createServiceError('Company ID and Group ID are required.', 400);
    }

    const hierarchy = await getCompanyGroupsHierarchy(db, companyId, { includeInactive: true });
    const target = hierarchy.find((g) => String(g.group_id) === String(groupId));
    if (!target) {
        throw createServiceError(`Accounting group ${groupId} does not exist for this company.`, 404);
    }

    const byId = new Map(hierarchy.map((g) => [String(g.group_id), g]));
    const ancestors = (target.path_ids || [])
        .map((id) => byId.get(String(id)))
        .filter(Boolean)
        .map((g) => ({
            group_id: g.group_id,
            group_name: g.group_name,
            group_code: g.group_code,
            canonical_role: g.canonical_role,
            depth: g.depth,
            nature: g.effective_nature
        }));

    // Descendants via recursive CTE
    const descRes = await db.query(`
        WITH RECURSIVE subtree AS (
            SELECT ag.group_id, ag.parent_group_id, ag.group_name, ag.group_code, ag.is_active, 0 AS rel_depth, ARRAY[ag.group_id] AS visited
            FROM account_groups ag
            WHERE ag.group_id = $1 AND (ag.company_id = $2 OR ag.company_id IS NULL)
            UNION ALL
            SELECT child.group_id, child.parent_group_id, child.group_name, child.group_code, child.is_active, s.rel_depth + 1, s.visited || child.group_id
            FROM account_groups child
            INNER JOIN subtree s ON child.parent_group_id = s.group_id
            WHERE (child.company_id = $2 OR child.company_id IS NULL)
              AND NOT (child.group_id = ANY(s.visited))
        )
        SELECT group_id, parent_group_id, group_name, group_code, is_active, rel_depth
        FROM subtree
        ORDER BY rel_depth ASC, group_name ASC
    `, [groupId, companyId]);

    const immediateParent = target.parent_group_id ? byId.get(String(target.parent_group_id)) || null : null;

    return {
        group: target,
        immediate_parent: immediateParent
            ? {
                  group_id: immediateParent.group_id,
                  group_name: immediateParent.group_name,
                  group_code: immediateParent.group_code
              }
            : null,
        root_primary_group: {
            group_id: target.primary_group_id,
            group_name: target.primary_group_name,
            group_code: target.primary_group_code
        },
        ancestors,
        descendants: descRes.rows,
        descendant_group_ids: descRes.rows.map((r) => r.group_id),
        effective_nature: target.effective_nature,
        is_equity_classification: target.is_equity_classification,
        report_type: target.report_type,
        normal_balance: target.normal_balance,
        effective_affects_gross_profit: target.effective_affects_gross_profit,
        predefined_ancestor_codes: target.predefined_ancestor_codes,
        capabilities: target.capabilities
    };
};

/**
 * Resolve all active group IDs (including nested custom subgroups) matching any
 * supplied canonical roles, legacy group_codes, or numeric group_ids.
 */
export const resolveDescendantGroupIds = async (db, companyId, identifiers = []) => {
    if (!companyId || !Array.isArray(identifiers) || identifiers.length === 0) return [];
    const normalizedKeys = new Set();
    for (const raw of identifiers) {
        if (raw === null || raw === undefined) continue;
        const key = String(raw).trim().toUpperCase();
        if (!key) continue;
        normalizedKeys.add(key);
        const role = resolveCanonicalRole(key);
        if (role && SYSTEM_ROLE_ALIASES[role]) {
            for (const alias of SYSTEM_ROLE_ALIASES[role]) normalizedKeys.add(alias.toUpperCase());
        }
    }

    const hierarchy = await getCompanyGroupsHierarchy(db, companyId, { includeInactive: false });
    const seedIds = hierarchy
        .filter(
            (g) =>
                normalizedKeys.has(String(g.group_id)) ||
                normalizedKeys.has(String(g.group_code || '').toUpperCase()) ||
                normalizedKeys.has(String(g.group_name || '').toUpperCase()) ||
                (g.canonical_role && normalizedKeys.has(g.canonical_role))
        )
        .map((g) => String(g.group_id));

    if (seedIds.length === 0) return [];

    const seedSet = new Set(seedIds);
    return hierarchy
        .filter((g) => (g.path_ids || []).some((pid) => seedSet.has(String(pid))))
        .map((g) => g.group_id);
};

/**
 * Validate and prepare group creation / update payloads implementing:
 * - Mandatory explicit nature for Primary Groups (ASSET, LIABILITY, INCOME, EXPENSE)
 * - Automatic parent nature, gross profit, equity & reporting inheritance for Subgroups
 * - Protection against self-parenting, cycles, cross-company parents, and duplicate names
 */
export const validateAndPrepareGroupInput = async (db, companyId, payload = {}, existingGroup = null) => {
    // Enforce predefined protection rules before any alteration
    if (existingGroup && (existingGroup.is_system_group || existingGroup.is_system_protected)) {
        const reqUnder =
            payload.parent_group_id === '' || String(payload.parent_group_id || '').trim().toUpperCase() === 'PRIMARY'
                ? null
                : payload.parent_group_id;
        if (payload.parent_group_id !== undefined && String(reqUnder || '') !== String(existingGroup.parent_group_id || '')) {
            throw createServiceError('Parent relationship of a predefined system group cannot be changed.', 403);
        }
        if (payload.system_group_code && payload.system_group_code !== existingGroup.system_group_code) {
            throw createServiceError('Predefined system group identifier cannot be changed.', 403);
        }
        if (payload.group_code && payload.group_code.trim().toUpperCase() !== String(existingGroup.group_code).toUpperCase()) {
            throw createServiceError('Predefined group code cannot be changed.', 403);
        }
        if (payload.nature !== undefined && payload.nature !== null && String(payload.nature).trim() !== '') {
            const normSupplied = normalizeAccountingNature(payload.nature, { allowEquityAlias: true }).nature;
            const normExisting = normalizeAccountingNature(existingGroup.nature, { allowEquityAlias: true }).nature;
            if (normSupplied !== normExisting) {
                throw createServiceError('Accounting nature of a predefined system group cannot be changed.', 403);
            }
        }
    }

    const groupName = String(payload.group_name || '').trim();
    if (!groupName) {
        throw createServiceError('Group Name is required.', 400);
    }

    const rawUnder = payload.parent_group_id;
    const isPrimary =
        rawUnder === null ||
        rawUnder === undefined ||
        rawUnder === '' ||
        String(rawUnder).trim().toUpperCase() === 'PRIMARY';

    const parentGroupId = isPrimary ? null : rawUnder;

    const rawBranchId = existingGroup
        ? (existingGroup.branch_id ?? null)
        : (payload.branch_id ? Number(payload.branch_id) : null);

    // Duplicate name check (case-insensitive) within company + branch partition
    const dupCheck = await db.query(
        `SELECT group_id FROM account_groups
         WHERE company_id = $1
           AND COALESCE(branch_id, 0::BIGINT) = COALESCE($4::BIGINT, 0::BIGINT)
           AND LOWER(TRIM(group_name)) = LOWER($2)
           AND ($3::BIGINT IS NULL OR group_id <> $3::BIGINT)
         LIMIT 1`,
        [companyId, groupName, existingGroup?.group_id || null, rawBranchId]
    );
    if (dupCheck.rows.length > 0) {
        throw createServiceError(`Accounting group "${groupName}" already exists in this branch.`, 409);
    }

    let resolvedNature;
    let isEquityClassification = Boolean(payload.is_equity_classification);
    let affectsGrossProfit = Boolean(payload.affects_gross_profit);
    let resolvedParent = null;

    if (parentGroupId === null) {
        // Primary Group creation requires explicit nature from the 4 fundamental Tally natures
        if (!payload.nature) {
            throw createServiceError('Nature of Group is mandatory for Primary Groups (ASSET, LIABILITY, INCOME, EXPENSE).', 400);
        }
        const norm = normalizeAccountingNature(payload.nature, { allowEquityAlias: false });
        resolvedNature = norm.nature;
        if (resolvedNature !== 'LIABILITY') {
            isEquityClassification = false;
        }
        if (!['INCOME', 'EXPENSE'].includes(resolvedNature)) {
            affectsGrossProfit = false;
        }
    } else {
        if (existingGroup && String(parentGroupId) === String(existingGroup.group_id)) {
            throw createServiceError('An accounting group cannot be placed under itself.', 400);
        }

        const parentRes = await db.query(
            `SELECT group_id, company_id, branch_id, is_active FROM account_groups WHERE group_id = $1`,
            [parentGroupId]
        );
        if (parentRes.rows.length === 0) {
            throw createServiceError('Selected parent group not found.', 400);
        }
        const parentRow = parentRes.rows[0];
        if (parentRow.company_id !== null && String(parentRow.company_id) !== String(companyId)) {
            throw createServiceError('Parent group does not belong to this company.', 403);
        }
        if (parentRow.branch_id !== null && String(parentRow.branch_id) !== String(rawBranchId || '')) {
            throw createServiceError('Parent group belongs to another branch.', 403);
        }
        if (parentRow.is_active === false) {
            throw createServiceError('Cannot create or move a group under an inactive parent group.', 400);
        }

        // Reject circular hierarchy if updating
        if (existingGroup) {
            const existingClass = await resolveGroupClassification(db, companyId, existingGroup.group_id);
            const descIds = new Set(existingClass.descendant_group_ids.map((id) => String(id)));
            if (descIds.has(String(parentGroupId))) {
                throw createServiceError('Circular group relationship is not allowed: target parent is a descendant of this group.', 400);
            }
        }

        resolvedParent = await resolveGroupClassification(db, companyId, parentGroupId);

        // Reject independent conflicting nature if caller explicitly supplied one that differs
        if (payload.nature !== undefined && payload.nature !== null && String(payload.nature).trim() !== '') {
            const supplied = normalizeAccountingNature(payload.nature, { allowEquityAlias: true });
            if (supplied.nature !== resolvedParent.effective_nature) {
                throw createServiceError(
                    `Subgroup "${groupName}" must inherit parent nature "${resolvedParent.effective_nature}"; independent nature "${supplied.nature}" is not allowed.`,
                    400
                );
            }
        }

        resolvedNature = resolvedParent.effective_nature;
        isEquityClassification = resolvedParent.is_equity_classification;
        affectsGrossProfit = resolvedParent.effective_affects_gross_profit;
    }

    const meta = NATURE_METADATA[resolvedNature];
    const purchaseAllocRaw = String(payload.purchase_allocation_method || existingGroup?.purchase_allocation_method || 'NONE')
        .trim()
        .toUpperCase();
    if (!PURCHASE_ALLOCATION_METHODS.includes(purchaseAllocRaw)) {
        throw createServiceError(`Invalid purchase allocation method "${purchaseAllocRaw}".`, 400);
    }

    const effectiveCode = payload.group_code
        ? String(payload.group_code).trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '_')
        : existingGroup?.group_code || `GRP_USR_${Date.now().toString(36).toUpperCase()}`;

    const codeDupCheck = await db.query(
        `SELECT group_id FROM account_groups
         WHERE company_id = $1
           AND COALESCE(branch_id, 0::BIGINT) = COALESCE($4::BIGINT, 0::BIGINT)
           AND UPPER(group_code) = UPPER($2)
           AND ($3::BIGINT IS NULL OR group_id <> $3::BIGINT)
         LIMIT 1`,
        [companyId, effectiveCode, existingGroup?.group_id || null, rawBranchId]
    );
    if (codeDupCheck.rows.length > 0) {
        throw createServiceError(`Group code "${effectiveCode}" already exists in this branch.`, 409);
    }

    return {
        group_name: groupName,
        alias: payload.alias !== undefined ? (String(payload.alias || '').trim() || null) : existingGroup?.alias || null,
        group_code: effectiveCode,
        branch_id: rawBranchId,
        parent_group_id: parentGroupId,
        nature: resolvedNature,
        is_equity_classification: isEquityClassification,
        report_type: meta.report_type,
        normal_balance: meta.normal_balance,
        affects_gross_profit: affectsGrossProfit,
        is_sub_ledger: Boolean(payload.behaves_as_subledger ?? payload.is_sub_ledger ?? existingGroup?.is_sub_ledger ?? false),
        net_balance_reporting: Boolean(payload.net_balance_reporting ?? existingGroup?.net_balance_reporting ?? false),
        used_for_calculation: Boolean(payload.used_for_calculation ?? existingGroup?.used_for_calculation ?? false),
        purchase_allocation_method: purchaseAllocRaw,
        parent_classification: resolvedParent
    };
};

/**
 * Idempotently initializes all 28 predefined TallyPrime accounting groups (15 Primary + 13 Subgroups)
 * for a company, safely promoting/preserving existing group IDs and retiring 5 legacy synthetic wrappers
 * only after confirming zero direct ledgers or orphaned children remain.
 */
export const ensurePredefinedTallyGroups = async (client, companyId) => {
    if (!companyId) throw createServiceError('Company ID is required for predefined group initialization.', 400);

    await client.query(`SET LOCAL app.allow_system_group_migration = 'on'`);

    const upsertPredefinedGroup = async (def, parentGroupId) => {
        const meta = NATURE_METADATA[def.nature];
        const lookupCodes = [def.system_group_code, ...(def.legacy_codes || [])];

        const existingRes = await client.query(`
            SELECT * FROM account_groups
            WHERE company_id = $1
              AND (
                  system_group_code = $2
                  OR UPPER(group_code) = ANY($3)
                  OR LOWER(TRIM(group_name)) = LOWER($4)
              )
            ORDER BY (system_group_code = $2) DESC, group_id ASC
            LIMIT 1
        `, [companyId, def.system_group_code, lookupCodes, def.group_name]);

        if (existingRes.rows.length > 0) {
            const row = existingRes.rows[0];
            const preservedAlias =
                row.alias ||
                def.alias ||
                (row.group_name && row.group_name.toLowerCase() !== def.group_name.toLowerCase() ? row.group_name : null);

            const updated = await client.query(`
                UPDATE account_groups
                SET parent_group_id = $1,
                    group_name = $2,
                    alias = COALESCE($3, alias),
                    system_group_code = $4,
                    nature = $5,
                    is_equity_classification = $6,
                    report_type = $7,
                    normal_balance = $8,
                    affects_gross_profit = $9,
                    is_system_group = TRUE,
                    is_system_protected = TRUE,
                    is_active = TRUE,
                    updated_at = CURRENT_TIMESTAMP
                WHERE group_id = $10
                RETURNING group_id
            `, [
                parentGroupId,
                def.group_name,
                preservedAlias,
                def.system_group_code,
                def.nature,
                Boolean(def.is_equity_classification),
                meta.report_type,
                meta.normal_balance,
                Boolean(def.affects_gross_profit),
                row.group_id
            ]);
            return updated.rows[0].group_id;
        }

        const inserted = await client.query(`
            INSERT INTO account_groups (
                company_id, parent_group_id, group_name, alias, group_code, system_group_code,
                nature, is_equity_classification, report_type, normal_balance,
                affects_gross_profit, is_sub_ledger, net_balance_reporting, used_for_calculation,
                purchase_allocation_method, is_system_group, is_system_protected, is_active
            ) VALUES (
                $1, $2, $3, $4, $5, $5,
                $6, $7, $8, $9,
                $10, FALSE, FALSE, FALSE,
                'NONE', TRUE, TRUE, TRUE
            )
            RETURNING group_id
        `, [
            companyId,
            parentGroupId,
            def.group_name,
            def.alias || null,
            def.system_group_code,
            def.nature,
            Boolean(def.is_equity_classification),
            meta.report_type,
            meta.normal_balance,
            Boolean(def.affects_gross_profit)
        ]);
        return inserted.rows[0].group_id;
    };

    const resolvedIdsBySysCode = new Map();

    // Pass 1: Initialize all 15 Predefined Primary Groups (parent_group_id = NULL)
    for (const def of TALLY_28_PREDEFINED_GROUPS.filter((d) => d.parent_code === null)) {
        const gid = await upsertPredefinedGroup(def, null);
        resolvedIdsBySysCode.set(def.system_group_code, gid);
    }

    // Pass 2: Initialize all 13 Predefined Subgroups with exact Primary parent_group_id
    for (const def of TALLY_28_PREDEFINED_GROUPS.filter((d) => d.parent_code !== null)) {
        const parentId = resolvedIdsBySysCode.get(def.parent_code);
        if (!parentId) {
            throw createServiceError(`Parent predefined group "${def.parent_code}" could not be resolved.`, 500);
        }
        const gid = await upsertPredefinedGroup(def, parentId);
        resolvedIdsBySysCode.set(def.system_group_code, gid);
    }

    // Pass 3: Safely retire legacy 4 synthetic wrapper groups (GRP-ASSET, GRP-LIAB, GRP-INCOME, GRP-EXPENSE) if empty
    const legacyWrappers = await client.query(`
        SELECT ag.group_id, ag.group_code, ag.nature,
               (SELECT COUNT(*)::INT FROM ledgers l WHERE l.group_id = ag.group_id) AS ledger_cnt,
               (SELECT COUNT(*)::INT FROM account_groups ch WHERE ch.parent_group_id = ag.group_id AND COALESCE(ch.is_active, TRUE) = TRUE) AS child_cnt
        FROM account_groups ag
        WHERE ag.company_id = $1 AND ag.group_code = ANY($2)
    `, [companyId, Array.from(LEGACY_WRAPPER_CODES)]);

    for (const w of legacyWrappers.rows) {
        if (w.ledger_cnt === 0 && w.child_cnt === 0) {
            await client.query(`
                UPDATE account_groups
                SET is_system_group = FALSE,
                    is_system_protected = FALSE,
                    is_active = FALSE,
                    updated_at = CURRENT_TIMESTAMP
                WHERE group_id = $1
            `, [w.group_id]);
        }
    }

    // Pass 4: Validate exact 28 predefined Tally groups (15 primary + 13 subgroups)
    const verifyRes = await client.query(`
        SELECT
            COUNT(*)::INT AS total_predefined,
            COUNT(*) FILTER (WHERE parent_group_id IS NULL)::INT AS primary_count,
            COUNT(*) FILTER (WHERE parent_group_id IS NOT NULL)::INT AS subgroup_count
        FROM account_groups
        WHERE company_id = $1
          AND is_system_group = TRUE
          AND COALESCE(is_active, TRUE) = TRUE
    `, [companyId]);

    const { total_predefined, primary_count, subgroup_count } = verifyRes.rows[0];
    if (total_predefined !== 28 || primary_count !== 15 || subgroup_count !== 13) {
        throw createServiceError(
            `Predefined group verification failed for company ${companyId}: found ${total_predefined} (${primary_count} primary, ${subgroup_count} subgroup), expected 28 (15 primary, 13 subgroup).`,
            500
        );
    }

    return {
        total_predefined,
        primary_count,
        subgroup_count,
        groups_by_code: Object.fromEntries(resolvedIdsBySysCode.entries())
    };
};

/**
 * Persist an entry in accounting_audit_logs safely inside the current transaction or pool.
 */
export const recordAccountingAudit = async (
    db,
    { companyId, entityName, entityId, actionType, preState = null, postState = null, performedBy = null, clientIp = null }
) => {
    let validUserId = performedBy || null;
    if (validUserId) {
        const empCheck = await db.query('SELECT employee_id FROM employees WHERE employee_id = $1 LIMIT 1', [validUserId]);
        if (empCheck.rows.length === 0) validUserId = null;
    }
    await db.query(`
        INSERT INTO accounting_audit_logs (
            company_id, entity_name, entity_id, action_type, pre_state, post_state, performed_by, client_ip_address
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
    `, [
        companyId,
        entityName,
        entityId,
        actionType,
        preState ? JSON.stringify(preState) : null,
        postState ? JSON.stringify(postState) : null,
        validUserId,
        clientIp || null
    ]);
};

/**
 * Analyze expected financial reporting impact and ledger compatibility before altering a custom group.
 */
export const getGroupAlterImpact = async (db, companyId, groupId, payload = {}) => {
    const existingRes = await db.query(
        `SELECT * FROM account_groups WHERE group_id = $1 AND company_id = $2`,
        [groupId, companyId]
    );
    if (existingRes.rows.length === 0) {
        throw createServiceError('Account group not found for this company.', 404);
    }
    const existingGroup = existingRes.rows[0];
    const currentCls = await resolveGroupClassification(db, companyId, groupId);
    const prepared = await validateAndPrepareGroupInput(db, companyId, payload, existingGroup);

    const descendantIds = currentCls.descendant_group_ids;
    const ledgersRes = await db.query(`
        SELECT l.ledger_id, l.ledger_name, l.ledger_code, l.group_id, l.tax_type,
               l.current_balance, l.current_balance_type,
               (SELECT bank_account_id FROM bank_accounts ba WHERE ba.ledger_id = l.ledger_id LIMIT 1) AS bank_account_id,
               (SELECT customer_id FROM customer_profiles cp WHERE cp.ledger_id = l.ledger_id LIMIT 1) AS customer_id,
               (SELECT vendor_profile_id FROM vendor_profiles vp WHERE vp.ledger_id = l.ledger_id LIMIT 1) AS vendor_profile_id
        FROM ledgers l
        WHERE l.company_id = $1 AND l.group_id = ANY($2::BIGINT[])
        ORDER BY l.ledger_name ASC
    `, [companyId, descendantIds]);

    const ledgerIds = ledgersRes.rows.map((l) => l.ledger_id);
    let affectedVoucherCount = 0;
    if (ledgerIds.length > 0) {
        const vCnt = await db.query(
            `SELECT COUNT(DISTINCT vl.voucher_id)::INT AS cnt
             FROM voucher_lines vl
             JOIN vouchers v ON v.voucher_id = vl.voucher_id
             WHERE vl.ledger_id = ANY($1::BIGINT[]) AND v.company_id = $2`,
            [ledgerIds, companyId]
        );
        affectedVoucherCount = vCnt.rows[0]?.cnt || 0;
    }

    const newRoles = prepared.parent_classification?.predefined_ancestor_codes || [];
    const newCaps = deriveCapabilitiesFromRoles(newRoles, {
        effectiveNature: prepared.nature,
        affectsGrossProfit: prepared.affects_gross_profit
    });

    const incompatibleLedgers = [];
    for (const l of ledgersRes.rows) {
        if (l.customer_id && !newCaps.is_sundry_debtor) {
            incompatibleLedgers.push({
                ledger_id: l.ledger_id,
                ledger_name: l.ledger_name,
                reason: 'Linked Customer profile requires Sundry Debtors hierarchy.'
            });
        }
        if (l.vendor_profile_id && !newCaps.is_sundry_creditor) {
            incompatibleLedgers.push({
                ledger_id: l.ledger_id,
                ledger_name: l.ledger_name,
                reason: 'Linked Vendor profile requires Sundry Creditors hierarchy.'
            });
        }
        if (l.bank_account_id && !newCaps.is_bank) {
            incompatibleLedgers.push({
                ledger_id: l.ledger_id,
                ledger_name: l.ledger_name,
                reason: 'Linked Bank Account requires Bank Accounts or Bank OD A/c hierarchy.'
            });
        }
        if (l.tax_type && l.tax_type !== 'NONE' && !newCaps.is_duties_taxes && prepared.nature !== 'EXPENSE') {
            incompatibleLedgers.push({
                ledger_id: l.ledger_id,
                ledger_name: l.ledger_name,
                reason: `Tax ledger (${l.tax_type}) cannot be reclassified to ${prepared.nature} outside Duties & Taxes.`
            });
        }
    }

    const natureChanged = currentCls.effective_nature !== prepared.nature;
    const reportChanged = currentCls.report_type !== prepared.report_type;
    const gpChanged = currentCls.effective_affects_gross_profit !== prepared.affects_gross_profit;
    const parentChanged = String(existingGroup.parent_group_id || '') !== String(prepared.parent_group_id || '');
    const isMaterialChange = natureChanged || reportChanged || gpChanged || parentChanged;

    const affectedDescendants = currentCls.descendants.filter((d) => String(d.group_id) !== String(groupId));

    return {
        existing_group: existingGroup,
        prepared,
        previous_classification: {
            effective_nature: currentCls.effective_nature,
            report_type: currentCls.report_type,
            affects_gross_profit: currentCls.effective_affects_gross_profit,
            hierarchy_path: currentCls.group.hierarchy_path
        },
        new_classification: {
            effective_nature: prepared.nature,
            report_type: prepared.report_type,
            affects_gross_profit: prepared.affects_gross_profit,
            parent_group_id: prepared.parent_group_id
        },
        affected_descendant_groups: affectedDescendants,
        affected_ledgers: ledgersRes.rows,
        affected_voucher_count: affectedVoucherCount,
        affected_reports: Array.from(new Set([
            currentCls.report_type,
            prepared.report_type,
            'TRIAL_BALANCE',
            'CHART_OF_ACCOUNTS'
        ])),
        incompatible_ledgers: incompatibleLedgers,
        is_material_change: isMaterialChange,
        requires_confirmation: isMaterialChange && (ledgersRes.rows.length > 0 || affectedVoucherCount > 0 || affectedDescendants.length > 0)
    };
};

/**
 * Validate whether a group can be safely deleted without cascading onto child groups, ledgers, or budgets.
 */
export const validateGroupDeletion = async (db, companyId, groupId) => {
    const res = await db.query(
        `SELECT * FROM account_groups WHERE group_id = $1 AND company_id = $2`,
        [groupId, companyId]
    );
    if (res.rows.length === 0) {
        throw createServiceError('Account group not found.', 404);
    }
    const group = res.rows[0];

    if (group.is_system_group || group.is_system_protected) {
        throw createServiceError(`Predefined group "${group.group_name}" cannot be deleted.`, 403);
    }

    const childRes = await db.query(
        `SELECT COUNT(*)::INT AS cnt FROM account_groups WHERE parent_group_id = $1`,
        [groupId]
    );
    if (childRes.rows[0].cnt > 0) {
        throw createServiceError(
            `Cannot delete "${group.group_name}" because it has ${childRes.rows[0].cnt} child subgroup(s). Delete or move subgroups first.`,
            400
        );
    }

    const ledgerRes = await db.query(
        `SELECT COUNT(*)::INT AS cnt FROM ledgers WHERE group_id = $1`,
        [groupId]
    );
    if (ledgerRes.rows[0].cnt > 0) {
        throw createServiceError(
            `Cannot delete "${group.group_name}" because ${ledgerRes.rows[0].cnt} ledger(s) are assigned to it.`,
            400
        );
    }

    const budgetRes = await db.query(
        `SELECT COUNT(*)::INT AS cnt FROM budgets WHERE group_id = $1`,
        [groupId]
    );
    if (budgetRes.rows[0].cnt > 0) {
        throw createServiceError(
            `Cannot delete "${group.group_name}" because it is referenced by ${budgetRes.rows[0].cnt} budget record(s).`,
            400
        );
    }

    return group;
};

/**
 * Allocate additional purchase charges across invoice lines by quantity or taxable value.
 */
export const computePurchaseAllocation = (items = [], extraChargeAmount = 0, method = 'NONE') => {
    const totalCharge = +(Number(extraChargeAmount) || 0).toFixed(2);
    if (totalCharge <= 0 || !items.length || !method || method === 'NONE') {
        return items.map(() => 0);
    }
    const normalizedMethod = String(method).toUpperCase();
    const weights = items.map((item) =>
        normalizedMethod === 'BY_QUANTITY'
            ? Math.max(0, parseFloat(item.billed_quantity || item.quantity || 0))
            : Math.max(0, parseFloat(item.taxable_amount || 0))
    );
    const totalWeight = weights.reduce((s, w) => s + w, 0);
    if (totalWeight <= 0) return items.map(() => 0);

    let allocatedSum = 0;
    return weights.map((w, idx) => {
        if (idx === weights.length - 1) {
            return +(totalCharge - allocatedSum).toFixed(2);
        }
        const share = +((totalCharge * w) / totalWeight).toFixed(2);
        allocatedSum = +(allocatedSum + share).toFixed(2);
        return share;
    });
};

export default {
    ACCOUNTING_NATURES,
    NATURE_METADATA,
    PURCHASE_ALLOCATION_METHODS,
    SYSTEM_ROLE_ALIASES,
    TALLY_28_PREDEFINED_GROUPS,
    normalizeAccountingNature,
    getNatureMetadata,
    resolveCanonicalRole,
    deriveCapabilitiesFromRoles,
    getCompanyGroupsHierarchy,
    resolveGroupClassification,
    resolveDescendantGroupIds,
    validateAndPrepareGroupInput,
    ensurePredefinedTallyGroups,
    recordAccountingAudit,
    getGroupAlterImpact,
    validateGroupDeletion,
    computePurchaseAllocation
};
