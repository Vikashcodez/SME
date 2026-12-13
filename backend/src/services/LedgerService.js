import {
    getCompanyGroupsHierarchy,
    resolveGroupClassification,
    resolveDescendantGroupIds,
    deriveCapabilitiesFromRoles
} from './AccountGroupService.js';

const createServiceError = (message, statusCode = 400, details = null) => {
    const err = new Error(message);
    err.statusCode = statusCode;
    if (details) err.details = details;
    return err;
};

const VALID_TAX_TYPES = new Set(['CGST', 'SGST', 'IGST', 'CESS', 'TDS', 'TCS', 'GST', 'NONE']);

const LEGACY_GROUP_CODE_ALIASES = {
    'GRP-CASH': ['CASH_IN_HAND'],
    'CASH_IN_HAND': ['CASH_IN_HAND'],
    'GRP-BANK': ['BANK_ACCOUNTS', 'BANK_OD'],
    'BANK_ACCOUNTS': ['BANK_ACCOUNTS'],
    'BANK_OD': ['BANK_OD'],
    'GRP-BANK-OD': ['BANK_OD'],
    'GRP-AR': ['SUNDRY_DEBTORS'],
    'SUNDRY_DEBTORS': ['SUNDRY_DEBTORS'],
    'GRP-AP': ['SUNDRY_CREDITORS'],
    'SUNDRY_CREDITORS': ['SUNDRY_CREDITORS'],
    'GRP-SALES': ['SALES_ACCOUNTS'],
    'SALES_ACCOUNTS': ['SALES_ACCOUNTS'],
    'GRP-PURCH': ['PURCHASE_ACCOUNTS'],
    'PURCHASE_ACCOUNTS': ['PURCHASE_ACCOUNTS'],
    'GRP-TAX': ['DUTIES_TAXES'],
    'DUTIES_TAXES': ['DUTIES_TAXES'],
    'GRP-STOCK': ['STOCK_IN_HAND'],
    'STOCK_IN_HAND': ['STOCK_IN_HAND'],
    'GRP-FA': ['FIXED_ASSETS'],
    'FIXED_ASSETS': ['FIXED_ASSETS'],
    'GRP-CA': ['CURRENT_ASSETS'],
    'CURRENT_ASSETS': ['CURRENT_ASSETS'],
    'GRP-CL': ['CURRENT_LIABILITIES'],
    'CURRENT_LIABILITIES': ['CURRENT_LIABILITIES'],
    'GRP-CAPITAL': ['CAPITAL_ACCOUNT'],
    'CAPITAL_ACCOUNT': ['CAPITAL_ACCOUNT'],
    'GRP-RESERVES': ['RESERVES_SURPLUS'],
    'RESERVES_SURPLUS': ['RESERVES_SURPLUS'],
    'GRP-LOAN': ['LOANS_LIABILITY'],
    'LOANS_LIABILITY': ['LOANS_LIABILITY'],
    'GRP-INV': ['INVESTMENTS'],
    'INVESTMENTS': ['INVESTMENTS'],
    'GRP-INC-DIR': ['DIRECT_INCOMES'],
    'DIRECT_INCOMES': ['DIRECT_INCOMES'],
    'GRP-INC-IND': ['INDIRECT_INCOMES'],
    'INDIRECT_INCOMES': ['INDIRECT_INCOMES'],
    'GRP-EXP-DIR': ['DIRECT_EXPENSES'],
    'DIRECT_EXPENSES': ['DIRECT_EXPENSES'],
    'GRP-EXP-IND': ['INDIRECT_EXPENSES'],
    'INDIRECT_EXPENSES': ['INDIRECT_EXPENSES'],
    'GRP-DEP': ['DEPOSITS_ASSET'],
    'DEPOSITS_ASSET': ['DEPOSITS_ASSET'],
    'GRP-LOANS-ADV': ['LOANS_ADVANCES_ASSET'],
    'LOANS_ADVANCES_ASSET': ['LOANS_ADVANCES_ASSET'],
    'GRP-PROV': ['PROVISIONS'],
    'PROVISIONS': ['PROVISIONS'],
    'GRP-SEC-LOANS': ['SECURED_LOANS'],
    'SECURED_LOANS': ['SECURED_LOANS'],
    'GRP-UNSEC-LOANS': ['UNSECURED_LOANS'],
    'UNSECURED_LOANS': ['UNSECURED_LOANS'],
    'GRP-BRANCH': ['BRANCH_DIVISIONS'],
    'BRANCH_DIVISIONS': ['BRANCH_DIVISIONS'],
    'GRP-SUSPENSE': ['SUSPENSE_ACCOUNT'],
    'SUSPENSE_ACCOUNT': ['SUSPENSE_ACCOUNT'],
    'GRP-MISC-EXP': ['MISC_EXPENSES_ASSET'],
    'MISC_EXPENSES_ASSET': ['MISC_EXPENSES_ASSET']
};

/**
 * Augment group capabilities with ledger-form behaviour flags driven by full ancestry.
 */
export const buildLedgerCapabilities = (classification, isReservedSystemAccount = false) => {
    if (isReservedSystemAccount || !classification) {
        return {
            is_reserved_system_account: Boolean(isReservedSystemAccount),
            supports_bill_by_bill: false,
            supports_reconciliation: false,
            supports_banking_details: false,
            supports_tax_details: false,
            supports_mailing_details: false,
            supports_inventory: false,
            supports_cost_centres: false,
            supports_routine_posting: !isReservedSystemAccount,
            eligible_for_contra: false
        };
    }

    const baseCaps = classification.capabilities || deriveCapabilitiesFromRoles(
        classification.predefined_ancestor_codes || classification.canonical_roles || [],
        {
            effectiveNature: classification.effective_nature,
            affectsGrossProfit: classification.effective_affects_gross_profit ?? classification.affects_gross_profit
        }
    );

    const supportsMailingDetails = Boolean(
        baseCaps.is_sundry_debtor ||
        baseCaps.is_sundry_creditor ||
        baseCaps.is_capital ||
        baseCaps.is_loans_liability ||
        baseCaps.is_branch_divisions ||
        baseCaps.is_loans_advances_asset
    );

    return {
        ...baseCaps,
        is_reserved_system_account: false,
        supports_banking_details: Boolean(baseCaps.is_bank),
        supports_mailing_details: supportsMailingDetails,
        supports_routine_posting: true
    };
};

/**
 * Ensure Tally's two predefined system ledgers exist idempotently for a company:
 * 1. Cash (under Cash-in-hand) - reuses existing cash ledger if already present (e.g. LED-CASH-MAIN).
 * 2. Profit & Loss A/c - reserved system ledger directly under Primary (group_id = NULL, no extra group).
 */
export const ensurePredefinedSystemLedgers = async (client, companyId, groupsByCode = null, branchId = null) => {
    if (!companyId) throw createServiceError('Company ID is required to initialize system ledgers.', 400);
    const resolvedBranchId = branchId ? Number(branchId) : null;

    let cashGroupId = groupsByCode?.CASH_IN_HAND || null;
    if (!cashGroupId) {
        const cashGroupRes = await client.query(`
            SELECT group_id
            FROM account_groups
            WHERE company_id = $1
              AND COALESCE(is_active, TRUE) = TRUE
              AND (branch_id IS NULL OR branch_id = $2::BIGINT)
              AND (system_group_code = 'CASH_IN_HAND' OR group_code IN ('CASH_IN_HAND', 'GRP-CASH'))
            ORDER BY (system_group_code = 'CASH_IN_HAND') DESC, group_id ASC
            LIMIT 1
        `, [companyId, resolvedBranchId]);
        cashGroupId = cashGroupRes.rows[0]?.group_id || null;
    }

    // 1. System Cash Ledger (scoped per company + branch partition without creating duplicates)
    let cashLedgerRes = await client.query(`
        SELECT ledger_id, ledger_name, ledger_code, group_id, system_role, branch_id
        FROM ledgers
        WHERE company_id = $1
          AND COALESCE(branch_id, 0::BIGINT) = COALESCE($2::BIGINT, 0::BIGINT)
          AND system_role = 'CASH'
        ORDER BY ledger_id ASC
        LIMIT 1
    `, [companyId, resolvedBranchId]);

    let cashLedger = cashLedgerRes.rows[0] || null;
    if (!cashLedger && cashGroupId) {
        const existingCashCandidate = await client.query(`
            SELECT l.ledger_id, l.ledger_name, l.ledger_code, l.group_id, l.system_role
            FROM ledgers l
            LEFT JOIN account_groups ag ON ag.group_id = l.group_id
            WHERE l.company_id = $1
              AND COALESCE(l.branch_id, 0::BIGINT) = COALESCE($2::BIGINT, 0::BIGINT)
              AND (
                  l.ledger_code = 'LED-CASH-MAIN'
                  OR LOWER(TRIM(l.ledger_name)) IN ('cash', 'cash account', 'cash in hand', 'cash-in-hand')
                  OR ag.system_group_code = 'CASH_IN_HAND'
                  OR ag.group_code IN ('CASH_IN_HAND', 'GRP-CASH')
              )
            ORDER BY
                (l.ledger_code = 'LED-CASH-MAIN') DESC,
                (LOWER(TRIM(l.ledger_name)) = 'cash') DESC,
                (LOWER(TRIM(l.ledger_name)) = 'cash account') DESC,
                l.ledger_id ASC
            LIMIT 1
        `, [companyId, resolvedBranchId]);

        if (existingCashCandidate.rows.length > 0) {
            const candidate = existingCashCandidate.rows[0];
            const updatedCash = await client.query(`
                UPDATE ledgers
                SET system_role = 'CASH',
                    is_system_defined = TRUE,
                    updated_at = CURRENT_TIMESTAMP
                WHERE ledger_id = $1
                RETURNING ledger_id, ledger_name, ledger_code, group_id, system_role, branch_id
            `, [candidate.ledger_id]);
            cashLedger = updatedCash.rows[0];
        } else {
            const insertedCash = await client.query(`
                INSERT INTO ledgers (
                    company_id, branch_id, group_id, ledger_name, ledger_code,
                    opening_balance, opening_balance_type,
                    current_balance, current_balance_type,
                    tax_type, is_active, is_system_defined,
                    system_role, is_reserved_system_account,
                    notes
                ) VALUES (
                    $1, $2, $3, 'Cash', 'LED-CASH-MAIN',
                    0.0000, 'DR',
                    0.0000, 'DR',
                    'NONE', TRUE, TRUE,
                    'CASH', FALSE,
                    'Predefined Tally system Cash ledger under Cash-in-hand'
                )
                RETURNING ledger_id, ledger_name, ledger_code, group_id, system_role, branch_id
            `, [companyId, resolvedBranchId, cashGroupId]);
            cashLedger = insertedCash.rows[0];
        }
    }

    // 2. Reserved Profit & Loss A/c System Ledger (under Primary, group_id = NULL, isolated per branch)
    let pnlLedgerRes = await client.query(`
        SELECT ledger_id, ledger_name, ledger_code, group_id, system_role, is_reserved_system_account, branch_id
        FROM ledgers
        WHERE company_id = $1
          AND COALESCE(branch_id, 0::BIGINT) = COALESCE($2::BIGINT, 0::BIGINT)
          AND system_role = 'PROFIT_AND_LOSS'
        ORDER BY ledger_id ASC
        LIMIT 1
    `, [companyId, resolvedBranchId]);

    let pnlLedger = pnlLedgerRes.rows[0] || null;
    if (!pnlLedger) {
        const existingPnlCandidate = await client.query(`
            SELECT ledger_id, ledger_name, ledger_code
            FROM ledgers
            WHERE company_id = $1
              AND COALESCE(branch_id, 0::BIGINT) = COALESCE($2::BIGINT, 0::BIGINT)
              AND (
                  ledger_code = 'LED-PNL-SYS'
                  OR LOWER(TRIM(ledger_name)) IN ('profit & loss a/c', 'profit and loss a/c', 'profit & loss account', 'profit and loss')
              )
            ORDER BY (ledger_code = 'LED-PNL-SYS') DESC, ledger_id ASC
            LIMIT 1
        `, [companyId, resolvedBranchId]);

        if (existingPnlCandidate.rows.length > 0) {
            const candidate = existingPnlCandidate.rows[0];
            const updatedPnl = await client.query(`
                UPDATE ledgers
                SET system_role = 'PROFIT_AND_LOSS',
                    is_reserved_system_account = TRUE,
                    is_system_defined = TRUE,
                    group_id = NULL,
                    is_active = TRUE,
                    updated_at = CURRENT_TIMESTAMP
                WHERE ledger_id = $1
                RETURNING ledger_id, ledger_name, ledger_code, group_id, system_role, is_reserved_system_account, branch_id
            `, [candidate.ledger_id]);
            pnlLedger = updatedPnl.rows[0];
        } else {
            const insertedPnl = await client.query(`
                INSERT INTO ledgers (
                    company_id, branch_id, group_id, ledger_name, ledger_code,
                    opening_balance, opening_balance_type,
                    current_balance, current_balance_type,
                    tax_type, is_active, is_system_defined,
                    system_role, is_reserved_system_account,
                    notes
                ) VALUES (
                    $1, $2, NULL, 'Profit & Loss A/c', 'LED-PNL-SYS',
                    0.0000, 'CR',
                    0.0000, 'CR',
                    'NONE', TRUE, TRUE,
                    'PROFIT_AND_LOSS', TRUE,
                    'Reserved system ledger under Primary for Profit & Loss'
                )
                RETURNING ledger_id, ledger_name, ledger_code, group_id, system_role, is_reserved_system_account, branch_id
            `, [companyId, resolvedBranchId]);
            pnlLedger = insertedPnl.rows[0];
        }
    }

    return { cashLedger, pnlLedger };
};

/**
 * Enrich ledger rows with full group ancestry classification and capabilities.
 */
export const enrichLedgersWithAncestry = async (db, companyId, ledgerRows = [], branchId = null) => {
    if (!Array.isArray(ledgerRows) || ledgerRows.length === 0) return [];
    const groups = await getCompanyGroupsHierarchy(db, companyId, { includeInactive: true, branchId });
    const byId = new Map(groups.map((g) => [Number(g.group_id), g]));

    return ledgerRows.map((row) => {
        const isReserved = Boolean(row.is_reserved_system_account) || row.system_role === 'PROFIT_AND_LOSS';
        const groupInfo = row.group_id ? byId.get(Number(row.group_id)) : null;

        if (isReserved || !groupInfo) {
            return {
                ...row,
                group_name: row.group_name || 'Primary',
                group_code: row.group_code || 'PRIMARY',
                system_group_code: isReserved ? 'PRIMARY' : row.system_group_code || null,
                effective_nature: row.nature || 'LIABILITY',
                nature: row.nature || 'LIABILITY',
                is_equity_classification: isReserved ? true : Boolean(row.is_equity_classification),
                report_type: isReserved ? 'PROFIT_AND_LOSS' : (row.report_type || 'BALANCE_SHEET'),
                affects_gross_profit: false,
                primary_group_id: null,
                primary_group_name: 'Primary',
                primary_group_code: 'PRIMARY',
                hierarchy_path: isReserved ? 'Primary' : (row.group_name || 'Primary'),
                ancestor_ids: [],
                is_reserved_system_account: isReserved,
                capabilities: buildLedgerCapabilities(null, isReserved)
            };
        }

        const effectiveNature = groupInfo.effective_nature || groupInfo.nature || row.nature;
        const primaryGroupObj = groupInfo.primary_group_id ? byId.get(Number(groupInfo.primary_group_id)) : null;
        return {
            ...row,
            group_name: groupInfo.group_name,
            group_code: groupInfo.group_code,
            system_group_code: groupInfo.system_group_code,
            nature: effectiveNature,
            effective_nature: effectiveNature,
            is_equity_classification: Boolean(groupInfo.is_equity_classification),
            report_type: groupInfo.report_type,
            affects_gross_profit: Boolean(groupInfo.effective_affects_gross_profit ?? groupInfo.affects_gross_profit),
            primary_group_id: groupInfo.primary_group_id,
            primary_group_name: groupInfo.primary_group_name,
            primary_group_code: primaryGroupObj?.system_group_code || groupInfo.primary_group_code,
            hierarchy_path: groupInfo.hierarchy_path,
            ancestor_ids: groupInfo.path_ids || [],
            is_reserved_system_account: false,
            capabilities: buildLedgerCapabilities(groupInfo, false)
        };
    });
};

/**
 * Resolve all descendant group IDs matching group_id or group_code filter (including custom nested subgroups).
 */
export const resolveFilterGroupIds = async (db, companyId, { groupId = null, groupCode = null } = {}) => {
    const identifiers = [];
    if (groupId) identifiers.push(Number(groupId));
    if (groupCode) {
        const rawCodes = String(groupCode)
            .split(',')
            .map((c) => c.trim().toUpperCase())
            .filter(Boolean);
        for (const code of rawCodes) {
            identifiers.push(code);
            const mapped = LEGACY_GROUP_CODE_ALIASES[code];
            if (mapped) identifiers.push(...mapped);
        }
    }
    if (identifiers.length === 0) return null;
    const ids = await resolveDescendantGroupIds(db, companyId, Array.from(new Set(identifiers)));
    return ids.map((id) => Number(id));
};

/**
 * Calculate impact and validate compatibility before creating or updating a ledger.
 */
export const validateAndPrepareLedgerInput = async (db, companyId, payload = {}, existingLedger = null) => {
    if (!companyId) throw createServiceError('Company ID is required.', 400);

    const isUpdate = Boolean(existingLedger);
    const isReserved = Boolean(existingLedger?.is_reserved_system_account) || existingLedger?.system_role === 'PROFIT_AND_LOSS';

    const ledgerName = payload.ledger_name !== undefined
        ? String(payload.ledger_name).trim()
        : (existingLedger?.ledger_name || '');

    if (!ledgerName) {
        throw createServiceError('Ledger Name is required.', 400);
    }

    const alias = payload.alias !== undefined
        ? (String(payload.alias || '').trim() || null)
        : (existingLedger?.alias ?? null);

    const openingBalance = payload.opening_balance !== undefined
        ? parseFloat(payload.opening_balance) || 0
        : (parseFloat(existingLedger?.opening_balance) || 0);

    if (!Number.isFinite(openingBalance) || openingBalance < 0) {
        throw createServiceError('Opening balance must be a valid non-negative number.', 400);
    }

    const openingBalanceTypeRaw = payload.opening_balance_type !== undefined
        ? String(payload.opening_balance_type || '').trim().toUpperCase()
        : (existingLedger?.opening_balance_type || 'DR');

    if (!['DR', 'CR'].includes(openingBalanceTypeRaw)) {
        throw createServiceError('Opening balance type must be DR or CR.', 400);
    }

    const creditPeriodDays = payload.default_credit_period_days !== undefined
        ? parseInt(payload.default_credit_period_days, 10) || 0
        : (parseInt(existingLedger?.default_credit_period_days, 10) || 0);

    if (creditPeriodDays < 0) {
        throw createServiceError('Credit period days cannot be negative.', 400);
    }

    const creditLimit = payload.credit_limit !== undefined
        ? parseFloat(payload.credit_limit) || 0
        : (parseFloat(existingLedger?.credit_limit) || 0);

    if (creditLimit < 0) {
        throw createServiceError('Credit limit cannot be negative.', 400);
    }

    // Reserved system account protections
    if (isReserved) {
        if (payload.group_id !== undefined && payload.group_id !== null && String(payload.group_id).trim() !== '') {
            throw createServiceError('Reserved system account "Profit & Loss A/c" cannot be assigned under another accounting group.', 400);
        }
        if (payload.is_active === false) {
            throw createServiceError('Reserved system account "Profit & Loss A/c" cannot be deactivated.', 400);
        }
        if (payload.ledger_name !== undefined && ledgerName !== existingLedger.ledger_name) {
            throw createServiceError('Reserved system account name cannot be altered.', 400);
        }

        return {
            sanitized: {
                group_id: null,
                ledger_name: existingLedger.ledger_name,
                alias,
                ledger_code: existingLedger.ledger_code,
                opening_balance: openingBalance,
                opening_balance_type: openingBalanceTypeRaw,
                opening_balance_date: payload.opening_balance_date !== undefined ? (payload.opening_balance_date || null) : (existingLedger.opening_balance_date || null),
                notes: payload.notes !== undefined ? (payload.notes || null) : (existingLedger.notes || null),
                maintain_bill_by_bill: false,
                default_credit_period_days: 0,
                credit_limit: 0,
                is_cost_centres_applicable: false,
                is_reconciliation_enabled: false,
                tax_type: 'NONE',
                is_active: true,
                mailing_details: existingLedger.mailing_details || null,
                banking_details: existingLedger.banking_details || null,
                tax_details: existingLedger.tax_details || null
            },
            classification: null,
            capabilities: buildLedgerCapabilities(null, true),
            impact: {
                ledger_id: existingLedger.ledger_id,
                group_changed: false,
                nature_changed: false,
                report_changed: false,
                gross_profit_changed: false,
                voucher_count: 0,
                material_change: false,
                requires_confirmation: false,
                warnings: []
            },
            syncBankAccount: null
        };
    }

    const targetGroupIdRaw = payload.group_id !== undefined ? payload.group_id : existingLedger?.group_id;
    const targetGroupId = targetGroupIdRaw ? Number(targetGroupIdRaw) : null;
    if (!targetGroupId || !Number.isInteger(targetGroupId)) {
        throw createServiceError('An ordinary accounting ledger must belong to a valid Accounting Group.', 400);
    }

    // Resolve complete ancestry & validate ownership/active state
    let rawClassification;
    try {
        rawClassification = await resolveGroupClassification(db, companyId, targetGroupId);
    } catch (err) {
        throw createServiceError(err.message || 'Invalid Accounting Group selected.', err.statusCode || 400);
    }

    const targetGroup = rawClassification.group || rawClassification;
    const classification = {
        ...targetGroup,
        group_name: targetGroup.group_name,
        is_active: targetGroup.is_active,
        effective_nature: rawClassification.effective_nature || targetGroup.effective_nature || targetGroup.nature,
        report_type: rawClassification.report_type || targetGroup.report_type,
        affects_gross_profit: Boolean(
            rawClassification.effective_affects_gross_profit ?? targetGroup.effective_affects_gross_profit ?? targetGroup.affects_gross_profit
        ),
        primary_group_id: rawClassification.root_primary_group?.group_id || targetGroup.primary_group_id || null,
        primary_group_name: rawClassification.root_primary_group?.group_name || targetGroup.primary_group_name || null,
        primary_group_code: rawClassification.root_primary_group?.group_code || targetGroup.primary_group_code || null,
        predefined_ancestor_codes: rawClassification.predefined_ancestor_codes || targetGroup.predefined_ancestor_codes || [],
        capabilities: rawClassification.capabilities || targetGroup.capabilities
    };

    if (classification.is_active === false && (!isUpdate || Number(existingLedger.group_id) !== targetGroupId)) {
        throw createServiceError(`Cannot assign ledger to inactive group "${classification.group_name}".`, 400);
    }

    const capabilities = buildLedgerCapabilities(classification, false);

    // Protect system Cash ledger against non-Cash reclassification
    if (isUpdate && existingLedger.system_role === 'CASH' && !capabilities.is_cash) {
        throw createServiceError('System Cash ledger must remain under Cash-in-hand or a descendant subgroup.', 400);
    }

    const resolvedBranchId = existingLedger
        ? (existingLedger.branch_id ? Number(existingLedger.branch_id) : null)
        : (payload.branch_id ? Number(payload.branch_id) : null);

    if (classification.branch_id !== null && classification.branch_id !== undefined && String(classification.branch_id) !== String(resolvedBranchId || '')) {
        throw createServiceError(`Accounting group "${classification.group_name}" belongs to another branch.`, 403);
    }

    // Duplicate name check (exclude self on update, scoped per company + branch)
    const dupCheck = await db.query(`
        SELECT ledger_id
        FROM ledgers
        WHERE company_id = $1
          AND COALESCE(branch_id, 0::BIGINT) = COALESCE($4::BIGINT, 0::BIGINT)
          AND LOWER(TRIM(ledger_name)) = LOWER(TRIM($2))
          AND ($3::BIGINT IS NULL OR ledger_id <> $3)
        LIMIT 1
    `, [companyId, ledgerName, existingLedger?.ledger_id || null, resolvedBranchId]);
    if (dupCheck.rows.length > 0) {
        throw createServiceError(`A ledger named "${ledgerName}" already exists in this branch.`, 409);
    }

    const maintainBillByBill = payload.maintain_bill_by_bill !== undefined
        ? Boolean(payload.maintain_bill_by_bill)
        : Boolean(existingLedger?.maintain_bill_by_bill);

    const isCostCentresApplicable = payload.is_cost_centres_applicable !== undefined
        ? Boolean(payload.is_cost_centres_applicable)
        : Boolean(existingLedger?.is_cost_centres_applicable);

    const isReconciliationEnabled = payload.is_reconciliation_enabled !== undefined
        ? Boolean(payload.is_reconciliation_enabled)
        : Boolean(existingLedger?.is_reconciliation_enabled ?? capabilities.supports_reconciliation);

    const taxTypeRaw = payload.tax_type !== undefined
        ? String(payload.tax_type || 'NONE').trim().toUpperCase()
        : (existingLedger?.tax_type || 'NONE');

    if (!VALID_TAX_TYPES.has(taxTypeRaw)) {
        throw createServiceError(`Invalid tax_type "${taxTypeRaw}".`, 400);
    }

    // Group capability vs linked record checks
    if (isUpdate && Number(existingLedger.group_id) !== targetGroupId) {
        const [custRes, vendRes, bankRes] = await Promise.all([
            db.query('SELECT customer_id FROM customer_profiles WHERE ledger_id = $1 LIMIT 1', [existingLedger.ledger_id]),
            db.query('SELECT vendor_profile_id FROM vendor_profiles WHERE ledger_id = $1 LIMIT 1', [existingLedger.ledger_id]),
            db.query('SELECT bank_account_id FROM bank_accounts WHERE ledger_id = $1 LIMIT 1', [existingLedger.ledger_id])
        ]);

        if (custRes.rows.length > 0 && !capabilities.is_sundry_debtor) {
            throw createServiceError(
                'This ledger is linked to a Customer Profile and can only belong to Sundry Debtors or its subgroups.',
                400
            );
        }
        if (vendRes.rows.length > 0 && !capabilities.is_sundry_creditor) {
            throw createServiceError(
                'This ledger is linked to a Vendor Profile and can only belong to Sundry Creditors or its subgroups.',
                400
            );
        }
        if (bankRes.rows.length > 0 && !capabilities.is_bank) {
            throw createServiceError(
                'This ledger is linked to a Bank Account and can only belong to Bank Accounts / Bank OD A/c or their subgroups.',
                400
            );
        }
    }

    if (maintainBillByBill && !capabilities.supports_bill_by_bill) {
        if (payload.maintain_bill_by_bill === true) {
            throw createServiceError(
                `Bill-by-bill tracking is only supported under Sundry Debtors or Sundry Creditors (selected "${classification.group_name}").`,
                400
            );
        }
    }

    if (taxTypeRaw !== 'NONE' && !capabilities.supports_tax_details) {
        throw createServiceError(
            `Statutory tax classification (${taxTypeRaw}) is incompatible with accounting group "${classification.group_name}".`,
            400
        );
    }

    // Determine ledger alteration financial report impact
    let impact = {
        ledger_id: existingLedger?.ledger_id || null,
        group_changed: false,
        previous_group_id: existingLedger?.group_id || null,
        previous_group_name: null,
        new_group_id: targetGroupId,
        new_group_name: classification.group_name,
        previous_nature: null,
        new_nature: classification.effective_nature,
        previous_report: null,
        new_report: classification.report_type,
        nature_changed: false,
        report_changed: false,
        gross_profit_changed: false,
        voucher_count: 0,
        material_change: false,
        requires_confirmation: false,
        warnings: []
    };

    if (isUpdate && Number(existingLedger.group_id) !== targetGroupId) {
        let prevCls = null;
        if (existingLedger.group_id) {
            try {
                prevCls = await resolveGroupClassification(db, companyId, Number(existingLedger.group_id));
            } catch {
                prevCls = null;
            }
        }
        const vCountRes = await db.query(
            `SELECT COUNT(*)::INT AS cnt FROM voucher_lines WHERE ledger_id = $1`,
            [existingLedger.ledger_id]
        );
        const voucherCount = vCountRes.rows[0]?.cnt || 0;
        const prevNature = prevCls?.effective_nature || prevCls?.group?.nature || existingLedger.nature || null;
        const prevReport = prevCls?.report_type || prevCls?.group?.report_type || null;
        const prevGp = Boolean(prevCls?.effective_affects_gross_profit ?? prevCls?.group?.affects_gross_profit);
        const natureChanged = Boolean(prevNature && prevNature !== classification.effective_nature);
        const reportChanged = Boolean(prevReport && prevReport !== classification.report_type);
        const gpChanged = prevGp !== Boolean(classification.affects_gross_profit);
        const warnings = [];

        if (natureChanged) {
            warnings.push(`Accounting nature changes from ${prevNature} to ${classification.effective_nature}.`);
        }
        if (reportChanged) {
            warnings.push(`Primary financial report shifts from ${prevReport} to ${classification.report_type}.`);
        }
        if (gpChanged) {
            warnings.push(`Gross profit impact changes (${prevGp ? 'Yes' : 'No'} → ${classification.affects_gross_profit ? 'Yes' : 'No'}).`);
        }
        if (voucherCount > 0) {
            warnings.push(`${voucherCount} existing voucher posting(s) will be reclassified dynamically in reports.`);
        }

        const materialChange = natureChanged || reportChanged || gpChanged;
        impact = {
            ...impact,
            group_changed: true,
            previous_group_name: prevCls?.group_name || existingLedger.group_name || null,
            previous_nature: prevNature,
            previous_report: prevReport,
            nature_changed: natureChanged,
            report_changed: reportChanged,
            gross_profit_changed: gpChanged,
            voucher_count: voucherCount,
            material_change: materialChange,
            requires_confirmation: Boolean(materialChange && voucherCount > 0),
            warnings
        };
    }

    const mailingDetails = payload.mailing_details !== undefined
        ? (payload.mailing_details && Object.values(payload.mailing_details).some((v) => String(v || '').trim() !== '') ? payload.mailing_details : null)
        : (existingLedger?.mailing_details ?? null);

    const bankingDetails = payload.banking_details !== undefined
        ? (payload.banking_details && Object.values(payload.banking_details).some((v) => String(v || '').trim() !== '') ? payload.banking_details : null)
        : (existingLedger?.banking_details ?? null);

    const taxDetails = payload.tax_details !== undefined
        ? (payload.tax_details && Object.values(payload.tax_details).some((v) => String(v || '').trim() !== '') ? payload.tax_details : null)
        : (existingLedger?.tax_details ?? null);

    const syncBankAccount = (capabilities.is_bank && bankingDetails?.account_number && bankingDetails?.ifsc_code)
        ? {
            bank_name: String(bankingDetails.bank_name || ledgerName).trim(),
            account_number: String(bankingDetails.account_number).trim(),
            ifsc_code: String(bankingDetails.ifsc_code).trim().toUpperCase(),
            branch_name: bankingDetails.branch_name ? String(bankingDetails.branch_name).trim() : null,
            account_holder_name: bankingDetails.account_holder_name ? String(bankingDetails.account_holder_name).trim() : null,
            account_type: ['CURRENT', 'SAVINGS', 'OVERDRAFT', 'CASH_CREDIT'].includes(String(bankingDetails.account_type || '').toUpperCase())
                ? String(bankingDetails.account_type).toUpperCase()
                : (capabilities.is_bank_od ? 'OVERDRAFT' : 'CURRENT')
        }
        : null;

    const ledgerCode = payload.ledger_code
        ? String(payload.ledger_code).trim().toUpperCase()
        : (existingLedger?.ledger_code || `LED-${Math.floor(100000 + Math.random() * 900000)}`);

    return {
        sanitized: {
            branch_id: resolvedBranchId,
            group_id: targetGroupId,
            ledger_name: ledgerName,
            alias,
            ledger_code: ledgerCode,
            opening_balance: openingBalance,
            opening_balance_type: openingBalanceTypeRaw,
            opening_balance_date: payload.opening_balance_date !== undefined
                ? (payload.opening_balance_date || null)
                : (existingLedger?.opening_balance_date || null),
            notes: payload.notes !== undefined ? (payload.notes || null) : (existingLedger?.notes ?? null),
            maintain_bill_by_bill: capabilities.supports_bill_by_bill ? maintainBillByBill : false,
            default_credit_period_days: capabilities.supports_bill_by_bill ? creditPeriodDays : 0,
            credit_limit: capabilities.supports_bill_by_bill ? creditLimit : 0,
            is_cost_centres_applicable: capabilities.supports_cost_centres ? isCostCentresApplicable : false,
            is_reconciliation_enabled: capabilities.supports_reconciliation ? isReconciliationEnabled : false,
            tax_type: capabilities.supports_tax_details ? taxTypeRaw : 'NONE',
            is_active: payload.is_active !== undefined ? Boolean(payload.is_active) : (existingLedger?.is_active ?? true),
            mailing_details: capabilities.supports_mailing_details ? mailingDetails : null,
            banking_details: capabilities.supports_banking_details ? bankingDetails : null,
            tax_details: capabilities.supports_tax_details ? taxDetails : null
        },
        classification,
        capabilities,
        impact,
        syncBankAccount
    };
};

/**
 * Prevent routine voucher posting to reserved system accounts (e.g. Profit & Loss A/c).
 * Only dedicated YEAR_END_CLOSING postings are exempt.
 */
export const validateVoucherLedgersForPosting = async (db, companyId, ledgerIds = [], sourceModule = 'MANUAL', branchId = null) => {
    const uniqueIds = Array.from(new Set(ledgerIds.map((id) => Number(id)).filter((id) => Number.isInteger(id) && id > 0)));
    if (uniqueIds.length === 0) {
        throw createServiceError('Valid ledger references are required on every voucher line.', 400);
    }

    const { rows } = await db.query(`
        SELECT ledger_id, ledger_name, company_id, branch_id, group_id, is_active, is_reserved_system_account, system_role
        FROM ledgers
        WHERE company_id = $1 AND ledger_id = ANY($2::BIGINT[])
    `, [companyId, uniqueIds]);

    if (rows.length !== uniqueIds.length) {
        const found = new Set(rows.map((r) => Number(r.ledger_id)));
        const missing = uniqueIds.filter((id) => !found.has(id));
        throw createServiceError(`Ledger ID(s) [${missing.join(', ')}] do not belong to the active company.`, 400);
    }

    const resolvedBranch = branchId ? Number(branchId) : null;
    for (const row of rows) {
        if (resolvedBranch && row.branch_id !== null && Number(row.branch_id) !== resolvedBranch) {
            throw createServiceError(
                `Cross-branch ledger posting is prohibited: ledger "${row.ledger_name}" belongs to another branch.`,
                403
            );
        }
        if (!row.is_active) {
            throw createServiceError(`Ledger "${row.ledger_name}" is inactive and cannot be used in vouchers.`, 400);
        }
        if (row.is_reserved_system_account && sourceModule !== 'YEAR_END_CLOSING') {
            throw createServiceError(
                `Routine voucher posting is prohibited on reserved system ledger "${row.ledger_name}".`,
                400
            );
        }
        if (!row.is_reserved_system_account && !row.group_id) {
            throw createServiceError(
                `Ledger "${row.ledger_name}" has no accounting group assigned.`,
                400
            );
        }
    }
    return rows;
};

/**
 * Generate a read-only pre-migration classification mapping report for every existing ledger in a company.
 * Does NOT modify any ledger group assignment in the database.
 */
export const generateLedgerMigrationAssessment = async (db, companyId) => {
    if (!companyId) throw createServiceError('Company ID is required.', 400);

    const hierarchy = await getCompanyGroupsHierarchy(db, companyId, { includeInactive: true });

    const { rows: ledgers } = await db.query(`
        SELECT
            l.ledger_id,
            l.ledger_name,
            l.ledger_code,
            l.group_id,
            l.tax_type,
            l.opening_balance,
            l.opening_balance_type,
            l.current_balance,
            l.current_balance_type,
            l.is_system_defined,
            l.system_role,
            l.is_reserved_system_account,
            ag.group_name AS existing_group_name,
            ag.group_code AS existing_group_code,
            ag.system_group_code AS existing_system_group_code,
            ag.nature AS existing_nature,
            EXISTS(SELECT 1 FROM bank_accounts ba WHERE ba.ledger_id = l.ledger_id) AS has_bank_profile,
            EXISTS(SELECT 1 FROM customer_profiles cp WHERE cp.ledger_id = l.ledger_id) AS has_customer_profile,
            EXISTS(SELECT 1 FROM vendor_profiles vp WHERE vp.ledger_id = l.ledger_id) AS has_vendor_profile,
            COALESCE((SELECT COUNT(*)::INT FROM voucher_lines vl WHERE vl.ledger_id = l.ledger_id), 0) AS voucher_line_count
        FROM ledgers l
        LEFT JOIN account_groups ag ON ag.group_id = l.group_id
        WHERE l.company_id = $1
        ORDER BY ag.group_name NULLS FIRST, l.ledger_name ASC
    `, [companyId]);

    const groupBySysCode = {};
    for (const g of hierarchy) {
        if (g.system_group_code) groupBySysCode[g.system_group_code] = g;
    }

    const items = ledgers.map((l) => {
        const lowerName = String(l.ledger_name || '').toLowerCase();
        const existingSysCode = l.existing_system_group_code || null;
        let proposedCode = existingSysCode;
        let confidence = 'HIGH';
        let reason = 'Matches existing canonical Tally group assignment.';
        let requiresManual = false;
        let reportingImpact = 'NONE';

        if (l.is_reserved_system_account || l.system_role === 'PROFIT_AND_LOSS') {
            proposedCode = 'PRIMARY';
            confidence = 'HIGH';
            reason = 'Reserved Tally Profit & Loss A/c directly under Primary.';
        } else if (l.has_bank_profile) {
            const isOd = lowerName.includes('overdraft') || lowerName.includes('od account') || lowerName.includes('cash credit') || lowerName.includes(' cc ');
            proposedCode = isOd ? 'BANK_OD' : 'BANK_ACCOUNTS';
            confidence = 'HIGH';
            reason = 'Linked to Bank Account master profile.';
            if (existingSysCode !== proposedCode) reportingImpact = 'LIABILITY_VS_ASSET_RECLASSIFICATION';
        } else if (l.has_customer_profile) {
            proposedCode = 'SUNDRY_DEBTORS';
            confidence = 'HIGH';
            reason = 'Linked to Customer Profile.';
            if (existingSysCode !== 'SUNDRY_DEBTORS') reportingImpact = 'SUBGROUP_RECLASSIFICATION';
        } else if (l.has_vendor_profile) {
            proposedCode = 'SUNDRY_CREDITORS';
            confidence = 'HIGH';
            reason = 'Linked to Vendor Profile.';
            if (existingSysCode !== 'SUNDRY_CREDITORS') reportingImpact = 'SUBGROUP_RECLASSIFICATION';
        } else if (l.tax_type && l.tax_type !== 'NONE') {
            proposedCode = 'DUTIES_TAXES';
            confidence = 'HIGH';
            reason = `Ledger carries statutory tax_type (${l.tax_type}).`;
            if (existingSysCode !== 'DUTIES_TAXES') reportingImpact = 'TAX_GROUP_ALIGNMENT';
        } else if (existingSysCode === 'BANK_ACCOUNTS' && (lowerName.includes('fixed deposit') || lowerName.includes(' fd'))) {
            proposedCode = 'DEPOSITS_ASSET';
            confidence = 'MEDIUM';
            reason = 'Named Fixed Deposit under Bank Accounts; Tally typically classifies FDs under Deposits (Asset) or Bank Accounts.';
            requiresManual = true;
            reportingImpact = 'SUBGROUP_ONLY_WITHIN_CURRENT_ASSETS';
        } else if (existingSysCode === 'CURRENT_LIABILITIES' && (lowerName.includes('provision') || lowerName.includes('audit fees payable') || lowerName.includes('gratuity') || lowerName.includes('bonus payable'))) {
            proposedCode = 'PROVISIONS';
            confidence = 'MEDIUM';
            reason = 'Liability accrual/provision name currently under Current Liabilities; confirm whether Provisions subgroup applies.';
            requiresManual = true;
            reportingImpact = 'SUBGROUP_ONLY_WITHIN_CURRENT_LIABILITIES';
        } else if (existingSysCode === 'CURRENT_LIABILITIES' && lowerName.includes('loan')) {
            proposedCode = 'LOANS_LIABILITY';
            confidence = 'MEDIUM';
            reason = 'Name suggests loan obligation under Current Liabilities; confirm Secured/Unsecured Loans vs Current Liabilities.';
            requiresManual = true;
            reportingImpact = 'LIABILITY_CLASSIFICATION_SHIFT';
        } else if (existingSysCode === 'CURRENT_ASSETS' && (lowerName.includes('advance') || lowerName.includes('loan'))) {
            proposedCode = 'LOANS_ADVANCES_ASSET';
            confidence = 'MEDIUM';
            reason = 'Name indicates advance/loan receivable; confirm Loans & Advances (Asset) vs Current Assets.';
            requiresManual = true;
            reportingImpact = 'SUBGROUP_ONLY_WITHIN_CURRENT_ASSETS';
        } else if (existingSysCode === 'BANK_ACCOUNTS' && (lowerName.includes('wallet') || lowerName.includes('razorpay') || lowerName.includes('paytm') || lowerName.includes('upi'))) {
            proposedCode = 'BANK_ACCOUNTS';
            confidence = 'MEDIUM';
            reason = 'Digital wallet/clearing ledger under Bank Accounts; confirm Bank Accounts vs Current Assets.';
            requiresManual = true;
            reportingImpact = 'NONE';
        } else if (!existingSysCode || existingSysCode === 'SUSPENSE_ACCOUNT') {
            proposedCode = existingSysCode || null;
            confidence = 'LOW';
            reason = 'Ledger lacks an unambiguous canonical group mapping; requires manual review instead of auto-assigning Suspense A/c.';
            requiresManual = true;
            reportingImpact = 'REVIEW_REQUIRED';
        } else {
            reason = `Confirmed under canonical Tally group "${l.existing_group_name}".`;
        }

        const proposedGroup = proposedCode && proposedCode !== 'PRIMARY' ? groupBySysCode[proposedCode] : null;
        return {
            ledger_id: Number(l.ledger_id),
            ledger_code: l.ledger_code,
            ledger_name: l.ledger_name,
            existing_classification: {
                group_id: l.group_id ? Number(l.group_id) : null,
                group_name: l.existing_group_name || (l.is_reserved_system_account ? 'Primary' : 'Unassigned'),
                group_code: l.existing_group_code || null,
                system_group_code: existingSysCode,
                nature: l.existing_nature || null
            },
            proposed_group_id: proposedGroup ? Number(proposedGroup.group_id) : null,
            proposed_group_name: proposedCode === 'PRIMARY' ? 'Primary' : (proposedGroup?.group_name || l.existing_group_name || 'Manual Classification Required'),
            proposed_system_group_code: proposedCode,
            proposed_nature: proposedCode === 'PRIMARY' ? 'LIABILITY' : (proposedGroup?.effective_nature || proposedGroup?.nature || l.existing_nature || null),
            mapping_reason: reason,
            confidence,
            financial_reporting_impact: reportingImpact,
            requires_manual_confirmation: requiresManual,
            voucher_line_count: l.voucher_line_count
        };
    });

    const summary = {
        total_ledgers: items.length,
        high_confidence: items.filter((i) => i.confidence === 'HIGH').length,
        medium_confidence: items.filter((i) => i.confidence === 'MEDIUM').length,
        low_confidence: items.filter((i) => i.confidence === 'LOW').length,
        requires_manual_confirmation: items.filter((i) => i.requires_manual_confirmation).length
    };

    return {
        company_id: Number(companyId),
        ...summary,
        items
    };
};

export default {
    buildLedgerCapabilities,
    ensurePredefinedSystemLedgers,
    enrichLedgersWithAncestry,
    resolveFilterGroupIds,
    validateAndPrepareLedgerInput,
    validateVoucherLedgersForPosting,
    generateLedgerMigrationAssessment
};
