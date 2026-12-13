import {
    getCompanyGroupsHierarchy,
    resolveGroupClassification
} from './AccountGroupService.js';

const createServiceError = (message, statusCode = 400, details = null) => {
    const err = new Error(message);
    err.statusCode = statusCode;
    if (details) err.details = details;
    return err;
};

const SCALE = 10000;
export const scale4 = (val) => Math.round((Number(val) || 0) * SCALE);
export const unscale4 = (scaled) => +(scaled / SCALE).toFixed(4);
export const round2 = (val) => Math.round(((Number(val) || 0) + Number.EPSILON) * 100) / 100;

/**
 * Authoritative Signed Balance Formula (Stage 7.1 & 7.3):
 *   Signed Closing Balance = Opening Debit - Opening Credit + Period Debits - Period Credits
 *   Positive (> 0) = Debit (DR) balance
 *   Negative (< 0) = Credit (CR) balance
 *
 * Preserves actual opposite balances (customer credit, supplier debit, bank overdraft,
 * negative cash requiring investigation, input tax vs payable) without masking sign via Math.abs().
 */
export const computeSignedLedgerBalance = ({
    openingBalance = 0,
    openingBalanceType = 'DR',
    priorDebit = 0,
    priorCredit = 0,
    periodDebit = 0,
    periodCredit = 0,
    effectiveNature = 'ASSET',
    capabilities = {},
    isReservedSystemAccount = false
} = {}) => {
    const baseAbsScaled = Math.abs(scale4(openingBalance));
    const baseSignedScaled = String(openingBalanceType || 'DR').trim().toUpperCase() === 'CR'
        ? -baseAbsScaled
        : baseAbsScaled;

    const priorSignedScaled = scale4(priorDebit) - scale4(priorCredit);
    const openingSignedScaled = baseSignedScaled + priorSignedScaled;

    const periodDrScaled = scale4(periodDebit);
    const periodCrScaled = scale4(periodCredit);
    const closingSignedScaled = openingSignedScaled + periodDrScaled - periodCrScaled;

    const isCreditNormal = ['LIABILITY', 'INCOME'].includes(effectiveNature) && !capabilities.is_misc_expenses_asset;
    const zeroDefaultSide = isReservedSystemAccount ? 'CR' : (isCreditNormal ? 'CR' : 'DR');

    const openingSigned = unscale4(openingSignedScaled);
    const closingSigned = unscale4(closingSignedScaled);
    const periodDr = unscale4(periodDrScaled);
    const periodCr = unscale4(periodCrScaled);

    const openingDebit = openingSignedScaled > 0 ? round2(openingSigned) : 0;
    const openingCredit = openingSignedScaled < 0 ? round2(Math.abs(openingSigned)) : 0;
    const closingDebit = closingSignedScaled > 0 ? round2(closingSigned) : 0;
    const closingCredit = closingSignedScaled < 0 ? round2(Math.abs(closingSigned)) : 0;

    const openingBalanceOut = round2(Math.abs(openingSigned));
    const openingBalanceTypeOut = openingSignedScaled === 0 ? zeroDefaultSide : (openingSignedScaled > 0 ? 'DR' : 'CR');

    const closingBalanceOut = round2(Math.abs(closingSigned));
    const closingBalanceTypeOut = closingSignedScaled === 0 ? zeroDefaultSide : (closingSignedScaled > 0 ? 'DR' : 'CR');

    // Opposite balance & negative-cash anomaly detection (Stage 7.3)
    const normalSide = isCreditNormal ? 'CR' : 'DR';
    const isOppositeBalance = closingSignedScaled !== 0 && (
        (normalSide === 'DR' && closingSignedScaled < 0) ||
        (normalSide === 'CR' && closingSignedScaled > 0)
    );

    let oppositeClassification = null;
    if (capabilities.is_cash && closingSignedScaled < 0) {
        oppositeClassification = 'NEGATIVE_CASH_INVESTIGATION';
    } else if (capabilities.is_bank && !capabilities.is_bank_od && closingSignedScaled < 0) {
        oppositeClassification = 'BANK_OVERDRAFT_BALANCE';
    } else if (capabilities.is_bank_od && closingSignedScaled > 0) {
        oppositeClassification = 'BANK_OD_DEBIT_SURPLUS';
    } else if (capabilities.is_sundry_debtor && closingSignedScaled < 0) {
        oppositeClassification = 'CUSTOMER_CREDIT_BALANCE';
    } else if (capabilities.is_sundry_creditor && closingSignedScaled > 0) {
        oppositeClassification = 'SUPPLIER_DEBIT_BALANCE';
    } else if (capabilities.is_duties_taxes && closingSignedScaled > 0) {
        oppositeClassification = 'TAX_INPUT_CREDIT';
    } else if (capabilities.is_duties_taxes && closingSignedScaled < 0) {
        oppositeClassification = 'TAX_PAYABLE';
    } else if (isOppositeBalance) {
        oppositeClassification = 'OPPOSITE_BALANCE';
    }

    const requiresInvestigation = Boolean(capabilities.is_cash && closingSignedScaled < 0);

    return {
        signed_opening: openingSigned,
        signed_closing: closingSigned,
        opening_balance: openingBalanceOut,
        opening_balance_type: openingBalanceTypeOut,
        opening_debit: openingDebit,
        opening_credit: openingCredit,
        period_debit: round2(periodDr),
        period_credit: round2(periodCr),
        closing_debit: closingDebit,
        closing_credit: closingCredit,
        closing_balance: closingBalanceOut,
        closing_balance_type: closingBalanceTypeOut,
        is_opposite_balance: isOppositeBalance,
        opposite_classification: oppositeClassification,
        requires_investigation: requiresInvestigation
    };
};

/**
 * Resolve financial year boundaries and reporting period dates safely using PostgreSQL date formatting.
 */
export const resolveReportingPeriodContext = async (
    db,
    companyId,
    { financialYearId = null, fromDate = null, toDate = null, asOnDate = null } = {}
) => {
    let fyRow = null;

    if (financialYearId) {
        const res = await db.query(`
            SELECT financial_year_id, year_label, is_current, is_closed,
                   to_char(start_date, 'YYYY-MM-DD') AS start_date,
                   to_char(end_date, 'YYYY-MM-DD') AS end_date,
                   to_char(COALESCE(books_beginning_from, start_date), 'YYYY-MM-DD') AS books_beginning_from
            FROM financial_years
            WHERE company_id = $1 AND financial_year_id = $2
            LIMIT 1
        `, [companyId, Number(financialYearId)]);
        fyRow = res.rows[0] || null;
        if (!fyRow) {
            throw createServiceError(`Financial year ${financialYearId} not found for this company.`, 404);
        }
    } else {
        const probeDate = toDate || asOnDate || fromDate || null;
        if (probeDate) {
            const res = await db.query(`
                SELECT financial_year_id, year_label, is_current, is_closed,
                       to_char(start_date, 'YYYY-MM-DD') AS start_date,
                       to_char(end_date, 'YYYY-MM-DD') AS end_date,
                       to_char(COALESCE(books_beginning_from, start_date), 'YYYY-MM-DD') AS books_beginning_from
                FROM financial_years
                WHERE company_id = $1 AND $2::DATE BETWEEN start_date AND end_date
                ORDER BY start_date DESC
                LIMIT 1
            `, [companyId, probeDate]);
            fyRow = res.rows[0] || null;
        }
        if (!fyRow) {
            const currRes = await db.query(`
                SELECT financial_year_id, year_label, is_current, is_closed,
                       to_char(start_date, 'YYYY-MM-DD') AS start_date,
                       to_char(end_date, 'YYYY-MM-DD') AS end_date,
                       to_char(COALESCE(books_beginning_from, start_date), 'YYYY-MM-DD') AS books_beginning_from
                FROM financial_years
                WHERE company_id = $1
                ORDER BY is_current DESC, start_date DESC
                LIMIT 1
            `, [companyId]);
            fyRow = currRes.rows[0] || null;
        }
    }

    const effectiveToDate = toDate || asOnDate || (financialYearId && fyRow ? fyRow.end_date : null);
    const effectiveFromDate = fromDate || (financialYearId && fyRow ? fyRow.start_date : null);

    return {
        financial_year_id: fyRow ? Number(fyRow.financial_year_id) : null,
        year_label: fyRow?.year_label || null,
        fy_start_date: fyRow?.start_date || null,
        fy_end_date: fyRow?.end_date || null,
        books_beginning_from: fyRow?.books_beginning_from || null,
        is_closed: Boolean(fyRow?.is_closed),
        effective_from_date: effectiveFromDate,
        effective_to_date: effectiveToDate
    };
};

/**
 * Authoritative single-query ledger balance aggregator.
 * Supports period slicing, FY boundary scoping for nominal Income/Expense accounts vs
 * permanent Balance Sheet carry-forward, Branch filtering, and Cost Centre filtering.
 */
export const getCompanyLedgerBalances = async (
    db,
    companyId,
    {
        financialYearId = null,
        fromDate = null,
        toDate = null,
        asOnDate = null,
        branchId = null,
        costCentreId = null,
        groupIds = null,
        includeInactive = true,
        includeReserved = true,
        nominalScopeFromFyStart = true
    } = {}
) => {
    if (!companyId) throw createServiceError('Company ID is required.', 400);

    const periodCtx = await resolveReportingPeriodContext(db, companyId, {
        financialYearId,
        fromDate,
        toDate,
        asOnDate
    });
    const resolvedBranchId = branchId ? Number(branchId) : null;
    const hierarchy = await getCompanyGroupsHierarchy(db, companyId, { includeInactive: true, branchId: resolvedBranchId });
    const groupById = new Map(hierarchy.map((g) => [Number(g.group_id), g]));

    const effFrom = periodCtx.effective_from_date;
    const effTo = periodCtx.effective_to_date;
    const fyStart = periodCtx.fy_start_date;

    const activeClause = includeInactive ? '' : 'AND l.is_active = TRUE';
    const reservedClause = includeReserved ? '' : 'AND COALESCE(l.is_reserved_system_account, FALSE) = FALSE';
    const groupClause = Array.isArray(groupIds)
        ? (groupIds.length === 0 ? 'AND 1 = 0' : 'AND l.group_id = ANY($7::BIGINT[])')
        : '';

    const params = [
        companyId,
        effFrom || null,
        effTo || null,
        fyStart || null,
        branchId ? Number(branchId) : null,
        costCentreId ? Number(costCentreId) : null
    ];
    if (Array.isArray(groupIds) && groupIds.length > 0) {
        params.push(groupIds.map((id) => Number(id)));
    }

    // Separate prior movements vs period movements cleanly in SQL using indexes on vouchers
    // Note: when nominalScopeFromFyStart is true and fyStart exists, nominal (INCOME/EXPENSE)
    // prior/period movements start from fyStart instead of accumulating closed prior-year nominal movements.
    const nominalFloorExpr = nominalScopeFromFyStart && fyStart
        ? 'AND v.voucher_date >= $4::DATE'
        : '';

    const lineAmountDrExpr = costCentreId
        ? 'COALESCE(vlca.allocated_amount, 0)'
        : 'vl.debit_amount';
    const lineAmountCrExpr = costCentreId
        ? 'CASE WHEN vl.credit_amount > 0 THEN COALESCE(vlca.allocated_amount, 0) ELSE 0 END'
        : 'vl.credit_amount';
    const lineActualDrExpr = costCentreId
        ? 'CASE WHEN vl.debit_amount > 0 THEN COALESCE(vlca.allocated_amount, 0) ELSE 0 END'
        : 'vl.debit_amount';
    const ccJoinClause = costCentreId
        ? 'LEFT JOIN voucher_line_cost_allocations vlca ON vlca.voucher_line_id = vl.line_id AND vlca.cost_centre_id = $6::BIGINT'
        : '';
    const ccWhereClause = costCentreId
        ? 'AND vlca.cost_centre_id IS NOT NULL'
        : 'AND ($6::BIGINT IS NULL OR TRUE)';

    const { rows } = await db.query(`
        WITH aggregated_lines AS (
            SELECT
                vl.ledger_id,
                COALESCE(SUM(CASE
                    WHEN ($2::DATE IS NOT NULL AND v.voucher_date < $2::DATE) THEN ${lineActualDrExpr}
                    ELSE 0
                END), 0)::NUMERIC(18,4) AS perm_prior_dr,
                COALESCE(SUM(CASE
                    WHEN ($2::DATE IS NOT NULL AND v.voucher_date < $2::DATE) THEN ${lineAmountCrExpr}
                    ELSE 0
                END), 0)::NUMERIC(18,4) AS perm_prior_cr,
                COALESCE(SUM(CASE
                    WHEN ($2::DATE IS NOT NULL AND v.voucher_date < $2::DATE ${nominalFloorExpr}) THEN ${lineActualDrExpr}
                    ELSE 0
                END), 0)::NUMERIC(18,4) AS nom_prior_dr,
                COALESCE(SUM(CASE
                    WHEN ($2::DATE IS NOT NULL AND v.voucher_date < $2::DATE ${nominalFloorExpr}) THEN ${lineAmountCrExpr}
                    ELSE 0
                END), 0)::NUMERIC(18,4) AS nom_prior_cr,
                COALESCE(SUM(CASE
                    WHEN ($2::DATE IS NULL OR v.voucher_date >= $2::DATE)
                     AND ($3::DATE IS NULL OR v.voucher_date <= $3::DATE)
                    THEN ${costCentreId ? lineActualDrExpr : lineAmountDrExpr}
                    ELSE 0
                END), 0)::NUMERIC(18,4) AS perm_period_dr,
                COALESCE(SUM(CASE
                    WHEN ($2::DATE IS NULL OR v.voucher_date >= $2::DATE)
                     AND ($3::DATE IS NULL OR v.voucher_date <= $3::DATE)
                    THEN ${lineAmountCrExpr}
                    ELSE 0
                END), 0)::NUMERIC(18,4) AS perm_period_cr,
                COALESCE(SUM(CASE
                    WHEN ($2::DATE IS NULL OR v.voucher_date >= $2::DATE)
                     AND ($3::DATE IS NULL OR v.voucher_date <= $3::DATE)
                     ${nominalFloorExpr}
                    THEN ${costCentreId ? lineActualDrExpr : lineAmountDrExpr}
                    ELSE 0
                END), 0)::NUMERIC(18,4) AS nom_period_dr,
                COALESCE(SUM(CASE
                    WHEN ($2::DATE IS NULL OR v.voucher_date >= $2::DATE)
                     AND ($3::DATE IS NULL OR v.voucher_date <= $3::DATE)
                     ${nominalFloorExpr}
                    THEN ${lineAmountCrExpr}
                    ELSE 0
                END), 0)::NUMERIC(18,4) AS nom_period_cr,
                COUNT(DISTINCT CASE
                    WHEN ($2::DATE IS NULL OR v.voucher_date >= $2::DATE)
                     AND ($3::DATE IS NULL OR v.voucher_date <= $3::DATE)
                    THEN v.voucher_id
                END)::INT AS period_voucher_count,
                COUNT(DISTINCT v.voucher_id)::INT AS total_voucher_count
            FROM voucher_lines vl
            INNER JOIN vouchers v
                ON v.voucher_id = vl.voucher_id
               AND v.company_id = $1
               AND v.is_posted = TRUE
               AND COALESCE(v.is_cancelled, FALSE) = FALSE
            ${ccJoinClause}
            WHERE ($5::BIGINT IS NULL OR v.branch_id = $5::BIGINT)
              AND ($4::DATE IS NULL OR TRUE)
              ${ccWhereClause}
            GROUP BY vl.ledger_id
        )
        SELECT
            l.*,
            lob.opening_balance AS fy_opening_balance,
            lob.opening_balance_type AS fy_opening_balance_type,
            (lob.opening_balance_id IS NOT NULL) AS has_fy_opening_override,
            COALESCE(ag.group_name, 'Primary') AS group_name,
            COALESCE(ag.group_code, 'PRIMARY') AS group_code,
            ag.system_group_code,
            COALESCE(ag.nature, 'LIABILITY') AS raw_group_nature,
            COALESCE(al.perm_prior_dr, 0) AS perm_prior_dr,
            COALESCE(al.perm_prior_cr, 0) AS perm_prior_cr,
            COALESCE(al.nom_prior_dr, 0) AS nom_prior_dr,
            COALESCE(al.nom_prior_cr, 0) AS nom_prior_cr,
            COALESCE(al.perm_period_dr, 0) AS perm_period_dr,
            COALESCE(al.perm_period_cr, 0) AS perm_period_cr,
            COALESCE(al.nom_period_dr, 0) AS nom_period_dr,
            COALESCE(al.nom_period_cr, 0) AS nom_period_cr,
            COALESCE(al.period_voucher_count, 0) AS period_voucher_count,
            COALESCE(al.total_voucher_count, 0) AS total_voucher_count
        FROM ledgers l
        LEFT JOIN account_groups ag ON ag.group_id = l.group_id
        LEFT JOIN aggregated_lines al ON al.ledger_id = l.ledger_id
        LEFT JOIN ledger_opening_balances lob
               ON lob.ledger_id = l.ledger_id
              AND lob.company_id = $1
              AND lob.financial_year_id = ${periodCtx.financial_year_id ? Number(periodCtx.financial_year_id) : 'NULL::BIGINT'}
              AND COALESCE(lob.branch_id, 0::BIGINT) = COALESCE($5::BIGINT, lob.branch_id, 0::BIGINT)
        WHERE l.company_id = $1
          AND ($5::BIGINT IS NULL OR l.branch_id = $5::BIGINT)
          ${activeClause}
          ${reservedClause}
          ${groupClause}
        ORDER BY COALESCE(ag.group_name, 'Primary') ASC, l.ledger_name ASC
    `, params);

    const includeBranchOpening = !costCentreId;

    const ledgers = rows.map((row) => {
        const isReserved = Boolean(row.is_reserved_system_account) || row.system_role === 'PROFIT_AND_LOSS';
        const groupInfo = row.group_id ? groupById.get(Number(row.group_id)) : null;
        const effectiveNature = isReserved
            ? 'LIABILITY'
            : (groupInfo?.effective_nature || groupInfo?.nature || row.raw_group_nature || 'ASSET');
        const isNominal = ['INCOME', 'EXPENSE'].includes(effectiveNature) && !isReserved;
        const caps = groupInfo?.capabilities || {};

        // Use FY-scoped opening balance override when present (prevents multi-FY carry-forward double counting)
        const effectiveBaseOpening = row.has_fy_opening_override ? row.fy_opening_balance : row.opening_balance;
        const effectiveBaseOpeningType = row.has_fy_opening_override ? row.fy_opening_balance_type : row.opening_balance_type;
        const useFyScopedPrior = Boolean(row.has_fy_opening_override) || (isNominal && nominalScopeFromFyStart && fyStart);

        const priorDr = useFyScopedPrior ? row.nom_prior_dr : row.perm_prior_dr;
        const priorCr = useFyScopedPrior ? row.nom_prior_cr : row.perm_prior_cr;
        const perDr = useFyScopedPrior ? row.nom_period_dr : row.perm_period_dr;
        const perCr = useFyScopedPrior ? row.nom_period_cr : row.perm_period_cr;

        // Strictly pre-FY nominal activity (vouchers before current FY start) when no explicit FY opening override exists
        const priorFyDr = (!row.has_fy_opening_override && isNominal && nominalScopeFromFyStart && fyStart)
            ? Math.max(0, round2((Number(row.perm_prior_dr || 0) + Number(row.perm_period_dr || 0)) - (Number(row.nom_prior_dr || 0) + Number(row.nom_period_dr || 0))))
            : 0;
        const priorFyCr = (!row.has_fy_opening_override && isNominal && nominalScopeFromFyStart && fyStart)
            ? Math.max(0, round2((Number(row.perm_prior_cr || 0) + Number(row.perm_period_cr || 0)) - (Number(row.nom_prior_cr || 0) + Number(row.nom_period_cr || 0))))
            : 0;

        const computed = computeSignedLedgerBalance({
            openingBalance: includeBranchOpening ? effectiveBaseOpening : 0,
            openingBalanceType: effectiveBaseOpeningType,
            priorDebit: effFrom ? priorDr : 0,
            priorCredit: effFrom ? priorCr : 0,
            periodDebit: perDr,
            periodCredit: perCr,
            effectiveNature,
            capabilities: caps,
            isReservedSystemAccount: isReserved
        });

        return {
            ...row,
            group_name: isReserved ? 'Primary' : (groupInfo?.group_name || row.group_name),
            group_code: isReserved ? 'PRIMARY' : (groupInfo?.group_code || row.group_code),
            system_group_code: isReserved ? 'PRIMARY' : (groupInfo?.system_group_code || row.system_group_code),
            effective_nature: effectiveNature,
            nature: effectiveNature,
            is_equity_classification: Boolean(groupInfo?.is_equity_classification || isReserved),
            report_type: isReserved ? 'PROFIT_AND_LOSS' : (groupInfo?.report_type || 'BALANCE_SHEET'),
            effective_affects_gross_profit: Boolean(groupInfo?.effective_affects_gross_profit ?? groupInfo?.affects_gross_profit),
            primary_group_id: groupInfo?.primary_group_id || null,
            primary_group_name: isReserved ? 'Primary' : (groupInfo?.primary_group_name || 'Primary'),
            primary_group_code: isReserved ? 'PRIMARY' : (groupInfo?.primary_group_code || 'PRIMARY'),
            hierarchy_path: isReserved ? 'Primary' : (groupInfo?.hierarchy_path || row.group_name),
            ancestor_ids: groupInfo?.path_ids || [],
            predefined_ancestor_codes: groupInfo?.predefined_ancestor_codes || [],
            capabilities: caps,
            voucher_count: row.total_voucher_count,
            prior_fy_debit: priorFyDr,
            prior_fy_credit: priorFyCr,
            signed_closing_balance: computed.signed_closing,
            ...computed
        };
    });

    return {
        period_context: periodCtx,
        hierarchy,
        ledgers,
        opening_balances_excluded: !includeBranchOpening
    };
};

/**
 * Calculate recursive group balances cleanly using Direct Ledger Balances + Child Group Balances.
 * Never double counts nested subgroups across hierarchy totals.
 */
export const getRecursiveGroupBalances = async (
    db,
    companyId,
    {
        groupId = null,
        financialYearId = null,
        fromDate = null,
        toDate = null,
        asOnDate = null,
        branchId = null,
        costCentreId = null,
        includeInactive = false,
        nominalScopeFromFyStart = true
    } = {}
) => {
    const bundle = await getCompanyLedgerBalances(db, companyId, {
        financialYearId,
        fromDate,
        toDate,
        asOnDate,
        branchId,
        costCentreId,
        includeInactive: true,
        includeReserved: true,
        nominalScopeFromFyStart
    });

    const groups = bundle.hierarchy.filter((g) => (includeInactive ? true : g.is_active !== false));
    const directByGroup = new Map();

    for (const l of bundle.ledgers) {
        if (!l.group_id) continue;
        const gid = String(l.group_id);
        if (!directByGroup.has(gid)) {
            directByGroup.set(gid, {
                directLedgerCount: 0,
                openingSigned: 0,
                periodDr: 0,
                periodCr: 0,
                grossClosingDr: 0,
                grossClosingCr: 0,
                anomalyCount: 0
            });
        }
        const bucket = directByGroup.get(gid);
        bucket.directLedgerCount += 1;
        bucket.openingSigned += Number(l.signed_opening || 0);
        bucket.periodDr += Number(l.period_debit || 0);
        bucket.periodCr += Number(l.period_credit || 0);
        if (l.signed_closing >= 0) bucket.grossClosingDr += Number(l.closing_debit || 0);
        else bucket.grossClosingCr += Number(l.closing_credit || 0);
        if (l.requires_investigation) bucket.anomalyCount += 1;
    }

    const childrenByParent = new Map();
    const activeIdSet = new Set(groups.map((g) => String(g.group_id)));
    for (const g of groups) {
        const pidKey = g.parent_group_id && activeIdSet.has(String(g.parent_group_id))
            ? String(g.parent_group_id)
            : 'ROOT';
        if (!childrenByParent.has(pidKey)) childrenByParent.set(pidKey, []);
        childrenByParent.get(pidKey).push(g);
    }

    const computedMap = new Map();
    const computeNode = (g) => {
        const gid = String(g.group_id);
        if (computedMap.has(gid)) return computedMap.get(gid);

        const direct = directByGroup.get(gid) || {
            directLedgerCount: 0,
            openingSigned: 0,
            periodDr: 0,
            periodCr: 0,
            grossClosingDr: 0,
            grossClosingCr: 0,
            anomalyCount: 0
        };

        let openingSigned = direct.openingSigned;
        let periodDr = direct.periodDr;
        let periodCr = direct.periodCr;
        let grossDr = direct.grossClosingDr;
        let grossCr = direct.grossClosingCr;
        let recursiveLedgerCount = direct.directLedgerCount;
        let anomalyCount = direct.anomalyCount;

        for (const child of childrenByParent.get(gid) || []) {
            const cSum = computeNode(child);
            openingSigned += cSum._openingSigned;
            periodDr += cSum._periodDr;
            periodCr += cSum._periodCr;
            grossDr += cSum._grossDr;
            grossCr += cSum._grossCr;
            recursiveLedgerCount += cSum.recursive_ledger_count;
            anomalyCount += cSum.anomaly_count;
        }

        const netSigned = round2(openingSigned + periodDr - periodCr);
        const netDr = netSigned > 0 ? netSigned : 0;
        const netCr = netSigned < 0 ? Math.abs(netSigned) : 0;
        const grossDrFixed = round2(grossDr);
        const grossCrFixed = round2(grossCr);

        const displayDr = g.net_balance_reporting ? netDr : grossDrFixed;
        const displayCr = g.net_balance_reporting ? netCr : grossCrFixed;

        const node = {
            ...g,
            direct_ledger_count: direct.directLedgerCount,
            recursive_ledger_count: recursiveLedgerCount,
            opening_debit: (openingSigned > 0 ? round2(openingSigned) : 0).toFixed(2),
            opening_credit: (openingSigned < 0 ? round2(Math.abs(openingSigned)) : 0).toFixed(2),
            period_debit: round2(periodDr).toFixed(2),
            period_credit: round2(periodCr).toFixed(2),
            gross_debit: grossDrFixed.toFixed(2),
            gross_credit: grossCrFixed.toFixed(2),
            net_debit: netDr.toFixed(2),
            net_credit: netCr.toFixed(2),
            closing_debit: displayDr.toFixed(2),
            closing_credit: displayCr.toFixed(2),
            net_closing_balance: Math.abs(netSigned).toFixed(2),
            net_closing_type: netSigned >= 0 ? 'DR' : 'CR',
            signed_closing: netSigned,
            is_subledger_consolidated: Boolean(g.is_sub_ledger),
            anomaly_count: anomalyCount,
            _openingSigned: openingSigned,
            _periodDr: periodDr,
            _periodCr: periodCr,
            _grossDr: grossDr,
            _grossCr: grossCr
        };
        computedMap.set(gid, node);
        return node;
    };

    for (const g of groups) computeNode(g);

    // Grand totals summed strictly across TOP-LEVEL ROOT groups only (no parent+child double counting)
    const roots = childrenByParent.get('ROOT') || [];
    let grandOpSigned = 0;
    let grandPeriodDr = 0;
    let grandPeriodCr = 0;
    let grandGrossDr = 0;
    let grandGrossCr = 0;
    for (const r of roots) {
        const node = computedMap.get(String(r.group_id));
        if (!node) continue;
        grandOpSigned += node._openingSigned;
        grandPeriodDr += node._periodDr;
        grandPeriodCr += node._periodCr;
        grandGrossDr += node._grossDr;
        grandGrossCr += node._grossCr;
    }

    const cleanGroups = Array.from(computedMap.values()).map(
        ({ _openingSigned, _periodDr, _periodCr, _grossDr, _grossCr, ...rest }) => rest
    );

    return {
        period_context: bundle.period_context,
        groups: cleanGroups,
        ledgers: bundle.ledgers,
        grand_totals: {
            opening_debit: (grandOpSigned > 0 ? round2(grandOpSigned) : 0).toFixed(2),
            opening_credit: (grandOpSigned < 0 ? round2(Math.abs(grandOpSigned)) : 0).toFixed(2),
            period_debit: round2(grandPeriodDr).toFixed(2),
            period_credit: round2(grandPeriodCr).toFixed(2),
            closing_debit: round2(grandGrossDr).toFixed(2),
            closing_credit: round2(grandGrossCr).toFixed(2)
        },
        ...(groupId ? { requested_group_id: Number(groupId) } : {})
    };
};

/**
 * Group-wise Ledger List backed by the centralized balance engine.
 */
export const getGroupLedgers = async (
    db,
    companyId,
    groupId,
    {
        includeDescendants = true,
        financialYearId = null,
        fromDate = null,
        toDate = null,
        asOnDate = null,
        branchId = null,
        costCentreId = null
    } = {}
) => {
    const cls = await resolveGroupClassification(db, companyId, groupId);
    const targetIds = includeDescendants ? cls.descendant_group_ids : [cls.group.group_id];

    const bundle = await getCompanyLedgerBalances(db, companyId, {
        financialYearId,
        fromDate,
        toDate,
        asOnDate,
        branchId,
        costCentreId,
        groupIds: targetIds
    });

    const formatted = bundle.ledgers.map((l) => ({
        ...l,
        opening_debit: l.opening_debit.toFixed(2),
        opening_credit: l.opening_credit.toFixed(2),
        period_debit: l.period_debit.toFixed(2),
        period_credit: l.period_credit.toFixed(2),
        closing_debit: l.closing_debit.toFixed(2),
        closing_credit: l.closing_credit.toFixed(2),
        closing_balance: l.closing_balance.toFixed(2)
    }));

    return { classification: cls, ledgers: formatted };
};

/**
 * Recursive Group Summary backed by the centralized balance engine (preserves Stage 4 contract).
 */
export const getGroupSummary = async (
    db,
    companyId,
    {
        groupId = null,
        financialYearId = null,
        fromDate = null,
        toDate = null,
        asOnDate = null,
        branchId = null,
        costCentreId = null,
        includeDescendants = null
    } = {}
) => {
    const res = await getRecursiveGroupBalances(db, companyId, {
        groupId,
        financialYearId,
        fromDate,
        toDate,
        asOnDate,
        branchId,
        costCentreId
    });

    if (groupId) {
        const target = res.groups.find((s) => String(s.group_id) === String(groupId));
        if (!target) throw createServiceError(`Accounting group ${groupId} not found.`, 404);
        const resolveDesc = includeDescendants === null || includeDescendants === undefined
            ? Boolean(target.is_sub_ledger)
            : Boolean(includeDescendants);
        const directLedgers = await getGroupLedgers(db, companyId, groupId, {
            includeDescendants: resolveDesc,
            financialYearId,
            fromDate,
            toDate,
            asOnDate,
            branchId,
            costCentreId
        });
        const childSummaries = res.groups.filter((s) => String(s.parent_group_id || '') === String(groupId));
        return {
            group: target,
            child_groups: childSummaries,
            ledgers: directLedgers.ledgers
        };
    }

    return res.groups;
};

/**
 * Recalculate and persist a single ledger's authoritative current_balance and current_balance_type
 * strictly from its base opening_balance + posted non-cancelled voucher_lines.
 */
export const recalculateLedgerBalanceCentral = async (client, ledgerId, companyId) => {
    const ledRes = await client.query(`
        SELECT l.ledger_id, l.company_id, l.group_id, l.opening_balance, l.opening_balance_type,
               l.is_reserved_system_account,
               COALESCE(ag.nature, 'LIABILITY') AS nature,
               COALESCE(ag.system_group_code, ag.group_code, 'PRIMARY') AS group_code
        FROM ledgers l
        LEFT JOIN account_groups ag ON l.group_id = ag.group_id
        WHERE l.ledger_id = $1 AND (l.company_id = $2 OR $2 IS NULL)
        FOR UPDATE OF l
    `, [ledgerId, companyId]);

    if (ledRes.rows.length === 0) return null;
    const led = ledRes.rows[0];

    const transRes = await client.query(`
        SELECT
            COALESCE(SUM(vl.debit_amount), 0)::NUMERIC(18,4) AS total_dr,
            COALESCE(SUM(vl.credit_amount), 0)::NUMERIC(18,4) AS total_cr
        FROM voucher_lines vl
        INNER JOIN vouchers v ON vl.voucher_id = v.voucher_id
        WHERE vl.ledger_id = $1
          AND v.is_posted = TRUE
          AND COALESCE(v.is_cancelled, FALSE) = FALSE
    `, [ledgerId]);

    const computed = computeSignedLedgerBalance({
        openingBalance: led.opening_balance,
        openingBalanceType: led.opening_balance_type,
        periodDebit: transRes.rows[0].total_dr,
        periodCredit: transRes.rows[0].total_cr,
        effectiveNature: led.nature,
        isReservedSystemAccount: Boolean(led.is_reserved_system_account)
    });

    const newBal = Math.abs(computed.signed_closing);
    const newBalType = computed.closing_balance_type;

    await client.query(`
        UPDATE ledgers
        SET current_balance = $1, current_balance_type = $2, updated_at = CURRENT_TIMESTAMP
        WHERE ledger_id = $3
    `, [newBal, newBalType, ledgerId]);

    return { current_balance: newBal, current_balance_type: newBalType, ...computed };
};

/**
 * Transactional incremental delta updater aligned with unified signed balance convention.
 */
export const applyLedgerDeltaCentral = async (client, companyId, ledgerId, debit = 0, credit = 0) => {
    const result = await client.query(`
        SELECT l.opening_balance, l.opening_balance_type,
               l.current_balance, l.current_balance_type,
               l.is_reserved_system_account,
               COALESCE(ag.nature, 'LIABILITY') AS nature
        FROM ledgers l
        LEFT JOIN account_groups ag ON ag.group_id = l.group_id
        WHERE l.ledger_id = $1 AND l.company_id = $2
        FOR UPDATE OF l
    `, [ledgerId, companyId]);

    if (result.rows.length === 0) {
        throw new Error(`Ledger ${ledgerId} is not part of this company.`);
    }

    const ledger = result.rows[0];
    const currentAbsScaled = Math.abs(scale4(ledger.current_balance));
    const currentSignedScaled = ledger.current_balance_type === 'CR' ? -currentAbsScaled : currentAbsScaled;
    const nextSignedScaled = currentSignedScaled + scale4(debit) - scale4(credit);

    const isCreditNormal = ['LIABILITY', 'INCOME'].includes(ledger.nature) && !ledger.is_reserved_system_account;
    const nextType = nextSignedScaled === 0
        ? (isCreditNormal ? 'CR' : 'DR')
        : (nextSignedScaled > 0 ? 'DR' : 'CR');
    const nextBalance = unscale4(Math.abs(nextSignedScaled));

    await client.query(
        `UPDATE ledgers SET current_balance = $1, current_balance_type = $2, updated_at = CURRENT_TIMESTAMP WHERE ledger_id = $3`,
        [nextBalance, nextType, ledgerId]
    );
    return { current_balance: nextBalance, current_balance_type: nextType };
};

/**
 * Reconcile cached ledgers.current_balance against authoritative voucher_lines
 * and surface opposite/negative cash anomalies without silently mutating historical opening rows.
 */
export const reconcileCompanyLedgerBalances = async (db, companyId, { repair = false } = {}) => {
    const bundle = await getCompanyLedgerBalances(db, companyId, {
        includeInactive: true,
        includeReserved: true,
        nominalScopeFromFyStart: false
    });

    const drifts = [];
    const anomalies = [];

    for (const l of bundle.ledgers) {
        const storedBal = round2(l.current_balance);
        const storedType = l.current_balance_type || 'DR';
        const storedSigned = storedType === 'CR' ? -storedBal : storedBal;
        const authSigned = round2(l.signed_closing);

        if (Math.abs(storedSigned - authSigned) > 0.01) {
            drifts.push({
                ledger_id: Number(l.ledger_id),
                ledger_code: l.ledger_code,
                ledger_name: l.ledger_name,
                stored_balance: storedBal.toFixed(2),
                stored_type: storedType,
                authoritative_balance: l.closing_balance.toFixed(2),
                authoritative_type: l.closing_balance_type,
                difference: round2(authSigned - storedSigned).toFixed(2)
            });
        }

        if (l.is_opposite_balance || l.requires_investigation) {
            anomalies.push({
                ledger_id: Number(l.ledger_id),
                ledger_code: l.ledger_code,
                ledger_name: l.ledger_name,
                group_name: l.group_name,
                classification: l.opposite_classification,
                requires_investigation: l.requires_investigation,
                closing_balance: l.closing_balance.toFixed(2),
                closing_balance_type: l.closing_balance_type
            });
        }
    }

    let repairedCount = 0;
    if (repair && drifts.length > 0 && typeof db.connect === 'function') {
        const client = await db.connect();
        try {
            await client.query('BEGIN');
            for (const d of drifts) {
                await recalculateLedgerBalanceCentral(client, d.ledger_id, companyId);
                repairedCount += 1;
            }
            await client.query('COMMIT');
        } catch (err) {
            await client.query('ROLLBACK');
            throw err;
        } finally {
            client.release();
        }
    }

    return {
        company_id: Number(companyId),
        total_ledgers_checked: bundle.ledgers.length,
        drift_count: drifts.length,
        repaired_count: repairedCount,
        drifts,
        anomaly_count: anomalies.length,
        anomalies
    };
};

/**
 * Resolve authoritative Opening Stock & Closing Stock Valuations across:
 * 1. Integrated physical inventory (`raw_material_inventory` + `product_inventory`)
 * 2. Generic dated stock ledger valuations (`ledger_closing_valuations` via `STOCK_IN_HAND` group hierarchy)
 * 3. Perpetual stock ledger balances (where stock ledgers have posted vouchers without manual valuations)
 *
 * Strictly distinguishes Missing vs Explicit Zero vs Positive vs Negative valuations,
 * never hardcodes ledger names, and never double-counts inventory.
 */
export const resolvePeriodStockValuation = async (
    db,
    companyId,
    {
        financialYearId = null,
        fromDate = null,
        toDate = null,
        asOnDate = null,
        branchId = null,
        balanceBundle = null
    } = {}
) => {
    if (!companyId) throw createServiceError('Company ID is required.', 400);
    const resolvedBranchId = branchId ? Number(branchId) : null;

    const bundle = balanceBundle || await getCompanyLedgerBalances(db, companyId, {
        financialYearId,
        fromDate,
        toDate,
        asOnDate,
        branchId: resolvedBranchId,
        includeInactive: true,
        includeReserved: false,
        nominalScopeFromFyStart: true
    });

    const periodCtx = bundle.period_context || {};
    const effFrom = periodCtx.effective_from_date || fromDate || periodCtx.fy_start_date || null;
    const effTo = periodCtx.effective_to_date || toDate || asOnDate || new Date().toISOString().split('T')[0];

    const [rawStockRes, fgStockRes, valuationsRes] = await Promise.all([
        db.query(
            `SELECT COALESCE(SUM(available_quantity * unit_cost), 0)::NUMERIC(18,4) AS val
             FROM raw_material_inventory
             WHERE company_id = $1 AND ($2::BIGINT IS NULL OR branch_id = $2::BIGINT) AND available_quantity > 0`,
            [companyId, resolvedBranchId]
        ),
        db.query(
            `SELECT COALESCE(SUM(available_quantity * unit_cost), 0)::NUMERIC(18,4) AS val
             FROM product_inventory
             WHERE company_id = $1 AND ($2::BIGINT IS NULL OR branch_id = $2::BIGINT) AND available_quantity > 0`,
            [companyId, resolvedBranchId]
        ),
        db.query(
            `SELECT valuation_id, ledger_id, financial_year_id, valuation_type,
                    TO_CHAR(valuation_date, 'YYYY-MM-DD') AS valuation_date,
                    amount, balance_type, source_format
             FROM ledger_closing_valuations
             WHERE company_id = $1
               AND is_active = TRUE
               AND ($2::BIGINT IS NULL OR branch_id IS NULL OR branch_id = $2::BIGINT)
               AND valuation_date <= $3::DATE
             ORDER BY valuation_date DESC, valuation_id DESC`,
            [companyId, resolvedBranchId, effTo]
        )
    ]);

    const rawVal = round2(rawStockRes.rows[0]?.val || 0);
    const fgVal = round2(fgStockRes.rows[0]?.val || 0);
    const integratedVal = round2(rawVal + fgVal);

    const stockLedgers = (bundle.ledgers || []).filter(
        (l) => l.capabilities?.is_stock ||
            (l.predefined_ancestor_codes || []).includes('STOCK_IN_HAND') ||
            ['GRP-STOCK', 'STOCK_IN_HAND'].includes(l.group_code)
    );

    // Group valuations by ledger_id (already ordered valuation_date DESC)
    const stockPeriodStart = effFrom || periodCtx.fy_start_date || null;
    const fyStartBoundary = periodCtx.fy_start_date || effFrom || null;
    const latestValByLedger = new Map();
    const priorValByLedger = new Map();
    const fyEntryValByLedger = new Map();
    for (const v of valuationsRes.rows) {
        const lid = String(v.ledger_id);
        if (!latestValByLedger.has(lid)) {
            latestValByLedger.set(lid, v);
        }
        if (stockPeriodStart && v.valuation_date < stockPeriodStart) {
            if (!priorValByLedger.has(lid)) priorValByLedger.set(lid, v);
        }
        if (fyStartBoundary && v.valuation_date < fyStartBoundary) {
            if (!fyEntryValByLedger.has(lid)) fyEntryValByLedger.set(lid, v);
        }
    }

    let openingStock = 0;
    let baseOpeningStock = 0;
    let fyEntryStock = 0;
    let manualClosingStock = 0;
    let perpetualClosingStock = 0;
    const closingStockLedgers = [];
    const missingValuationLedgers = [];
    const explicitZeroLedgers = [];

    if (rawVal !== 0) {
        closingStockLedgers.push({
            ledger_id: 'rm-stock',
            ledger_name: 'Raw material inventory',
            source_type: 'INTEGRATED_INVENTORY',
            amount: rawVal.toFixed(2)
        });
    }
    if (fgVal !== 0) {
        closingStockLedgers.push({
            ledger_id: 'fg-stock',
            ledger_name: 'Finished goods inventory',
            source_type: 'INTEGRATED_INVENTORY',
            amount: fgVal.toFixed(2)
        });
    }

    for (const l of stockLedgers) {
        const lid = String(l.ledger_id);
        const lBaseOpen = Number(l.signed_opening || 0);
        baseOpeningStock += lBaseOpen;

        const fyEntryVal = fyEntryValByLedger.get(lid);
        if (fyEntryVal && !l.has_fy_opening_override) {
            const feSigned = fyEntryVal.balance_type === 'CR' ? -Number(fyEntryVal.amount) : Number(fyEntryVal.amount);
            fyEntryStock += feSigned;
        } else {
            fyEntryStock += lBaseOpen;
        }

        const priorVal = priorValByLedger.get(lid);
        if (priorVal) {
            const pSigned = priorVal.balance_type === 'CR' ? -Number(priorVal.amount) : Number(priorVal.amount);
            openingStock += pSigned;
        } else {
            openingStock += lBaseOpen;
        }

        const latestVal = latestValByLedger.get(lid);
        if (latestVal) {
            const valAmt = round2(latestVal.amount);
            const signedVal = latestVal.balance_type === 'CR' ? -valAmt : valAmt;
            manualClosingStock += signedVal;
            if (valAmt === 0) {
                explicitZeroLedgers.push({
                    ledger_id: l.ledger_id,
                    ledger_name: l.ledger_name,
                    valuation_date: latestVal.valuation_date
                });
            }
            closingStockLedgers.push({
                ledger_id: l.ledger_id,
                ledger_name: l.ledger_name,
                group_name: l.group_name,
                valuation_date: latestVal.valuation_date,
                valuation_type: latestVal.valuation_type,
                source_type: 'MANUAL_STOCK_VALUATION',
                is_explicit_zero: valAmt === 0,
                amount: signedVal.toFixed(2)
            });
        } else if (l.ledger_code === 'LED-STOCK-RAW' || l.ledger_code === 'LED-STOCK-FG') {
            // Covered by integrated physical inventory (rawVal + fgVal)
            continue;
        } else if ((l.total_voucher_count || 0) > 0) {
            const bookStock = round2(l.signed_closing || 0);
            perpetualClosingStock += bookStock;
            if (bookStock !== 0) {
                closingStockLedgers.push({
                    ledger_id: l.ledger_id,
                    ledger_name: l.ledger_name,
                    group_name: l.group_name,
                    source_type: 'PERPETUAL_LEDGER_BALANCE',
                    amount: bookStock.toFixed(2)
                });
            }
        } else {
            missingValuationLedgers.push({
                ledger_id: l.ledger_id,
                ledger_name: l.ledger_name,
                opening_balance: round2(l.signed_opening || 0)
            });
        }
    }

    openingStock = round2(openingStock);
    baseOpeningStock = round2(baseOpeningStock);
    fyEntryStock = round2(fyEntryStock);
    const priorFyStockAdjustment = round2(fyEntryStock - baseOpeningStock);
    manualClosingStock = round2(manualClosingStock);
    perpetualClosingStock = round2(perpetualClosingStock);
    const closingStockTotal = round2(integratedVal + manualClosingStock + perpetualClosingStock);

    let valuationStatus = 'NOT_APPLICABLE';
    if (closingStockLedgers.length > 0 && missingValuationLedgers.length === 0) valuationStatus = 'VALUED';
    else if (closingStockLedgers.length > 0 && missingValuationLedgers.length > 0) valuationStatus = 'PARTIAL';
    else if (explicitZeroLedgers.length > 0) valuationStatus = 'EXPLICIT_ZERO';
    else if (missingValuationLedgers.length > 0) valuationStatus = 'MISSING_VALUATION';

    return {
        opening_stock: openingStock,
        base_opening_stock: baseOpeningStock,
        prior_fy_stock_adjustment: priorFyStockAdjustment,
        closing_stock: closingStockTotal,
        raw_materials: rawVal,
        finished_goods: fgVal,
        manual_valuations: manualClosingStock,
        perpetual_ledger_stock: perpetualClosingStock,
        closing_stock_ledgers: closingStockLedgers,
        missing_valuation_ledgers: missingValuationLedgers,
        explicit_zero_ledgers: explicitZeroLedgers,
        valuation_status: valuationStatus,
        as_on_date: effTo
    };
};

export default {
    computeSignedLedgerBalance,
    resolveReportingPeriodContext,
    getCompanyLedgerBalances,
    getRecursiveGroupBalances,
    getGroupLedgers,
    getGroupSummary,
    recalculateLedgerBalanceCentral,
    applyLedgerDeltaCentral,
    reconcileCompanyLedgerBalances,
    resolvePeriodStockValuation
};
