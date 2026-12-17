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
    { financialYearId = null, fromDate = null, toDate = null, asOnDate = null, allowReversedDateRange = false } = {}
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

            // If company defines financial years but the probed date falls in an intermediate/subsequent
            // year without an explicit financial_years row, synthesize its fiscal boundaries cleanly
            // instead of falling back to an unrelated is_current FY row.
            if (!fyRow) {
                const patternRes = await db.query(`
                    SELECT to_char(start_date, 'MM-DD') AS start_mmdd,
                           to_char(end_date, 'MM-DD') AS end_mmdd
                    FROM financial_years
                    WHERE company_id = $1
                    ORDER BY is_current DESC, start_date ASC
                    LIMIT 1
                `, [companyId]);
                if (patternRes.rows.length > 0) {
                    const [sMon, sDay] = String(patternRes.rows[0].start_mmdd || '04-01').split('-').map(Number);
                    const [pYear, pMon, pDay] = String(probeDate).slice(0, 10).split('-').map(Number);
                    if (pYear && pMon && pDay && sMon && sDay) {
                        const startYear = (pMon > sMon || (pMon === sMon && pDay >= sDay)) ? pYear : pYear - 1;
                        const synStartDt = new Date(Date.UTC(startYear, sMon - 1, sDay));
                        const synEndDt = new Date(Date.UTC(startYear + 1, sMon - 1, sDay - 1));
                        const synStart = synStartDt.toISOString().slice(0, 10);
                        const synEnd = synEndDt.toISOString().slice(0, 10);
                        fyRow = {
                            financial_year_id: null,
                            year_label: sMon === 1 && sDay === 1 ? `FY ${startYear}` : `FY ${startYear}-${startYear + 1}`,
                            start_date: synStart,
                            end_date: synEnd,
                            books_beginning_from: synStart,
                            is_current: false,
                            is_closed: false
                        };
                    }
                }
            }
        }
        if (!fyRow && !probeDate) {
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

    const reqFromDate = fromDate ? String(fromDate).slice(0, 10) : null;
    const reqToDate = toDate ? String(toDate).slice(0, 10) : null;
    const reqAsOnDate = asOnDate ? String(asOnDate).slice(0, 10) : null;

    if (financialYearId && fyRow) {
        const outOfRangeDates = [
            reqFromDate && (reqFromDate < fyRow.start_date || reqFromDate > fyRow.end_date) ? reqFromDate : null,
            reqToDate && (reqToDate < fyRow.start_date || reqToDate > fyRow.end_date) ? reqToDate : null,
            reqAsOnDate && (reqAsOnDate < fyRow.start_date || reqAsOnDate > fyRow.end_date) ? reqAsOnDate : null
        ].filter(Boolean);
        if (outOfRangeDates.length > 0) {
            throw createServiceError(
                `Selected report date (${outOfRangeDates.join(', ')}) falls outside ${fyRow.year_label} (${fyRow.start_date} to ${fyRow.end_date}).`,
                400,
                {
                    code: 'DATE_OUTSIDE_FINANCIAL_YEAR',
                    financial_year_id: Number(fyRow.financial_year_id),
                    year_label: fyRow.year_label,
                    fy_start_date: fyRow.start_date,
                    fy_end_date: fyRow.end_date
                }
            );
        }
    }

    const effectiveToDate = reqToDate || reqAsOnDate || (financialYearId && fyRow ? fyRow.end_date : null);
    const effectiveFromDate = reqFromDate || (fyRow && (!effectiveToDate || effectiveToDate >= fyRow.start_date) ? fyRow.start_date : null);

    if (!allowReversedDateRange && effectiveFromDate && effectiveToDate && effectiveFromDate > effectiveToDate) {
        throw createServiceError(
            `From date (${effectiveFromDate}) cannot be after To / As on date (${effectiveToDate}).`,
            400,
            { code: 'INVALID_REPORT_DATE_RANGE' }
        );
    }

    return {
        financial_year_id: fyRow && fyRow.financial_year_id !== null ? Number(fyRow.financial_year_id) : null,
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
    const carryForwardActive = Boolean(nominalScopeFromFyStart && !costCentreId && (fyStart || effFrom));

    // Determine whether the company/branch has any prior financial years, vouchers, closing valuations,
    // or explicit FY opening snapshots on or before target fyStart.
    let ctxFlags = {
        has_prior_fy: false,
        has_prior_vouchers: false,
        has_prior_valuations: false,
        latest_lob_fy_start: null
    };
    if (carryForwardActive && fyStart) {
        const flagRes = await db.query(`
            SELECT
                EXISTS(SELECT 1 FROM financial_years WHERE company_id = $1 AND start_date < $2::DATE) AS has_prior_fy,
                EXISTS(
                    SELECT 1 FROM vouchers
                    WHERE company_id = $1 AND is_posted = TRUE AND COALESCE(is_cancelled, FALSE) = FALSE
                      AND ($3::BIGINT IS NULL OR branch_id = $3::BIGINT)
                      AND voucher_date < $2::DATE
                ) AS has_prior_vouchers,
                EXISTS(
                    SELECT 1 FROM ledger_closing_valuations
                    WHERE company_id = $1 AND is_active = TRUE
                      AND ($3::BIGINT IS NULL OR branch_id IS NULL OR branch_id = $3::BIGINT)
                      AND valuation_date < $2::DATE
                ) AS has_prior_valuations,
                (
                    SELECT to_char(MAX(lfy.start_date), 'YYYY-MM-DD')
                    FROM ledger_opening_balances lob
                    INNER JOIN financial_years lfy ON lfy.financial_year_id = lob.financial_year_id
                    WHERE lob.company_id = $1
                      AND ($3::BIGINT IS NULL OR lob.branch_id IS NULL OR lob.branch_id = $3::BIGINT)
                      AND lfy.start_date <= $2::DATE
                ) AS latest_lob_fy_start
        `, [companyId, fyStart, resolvedBranchId]);
        ctxFlags = flagRes.rows[0] || ctxFlags;
    }

    const companyHasPriorPeriod = Boolean(
        carryForwardActive && fyStart && (
            ctxFlags.has_prior_fy ||
            ctxFlags.has_prior_vouchers ||
            ctxFlags.has_prior_valuations ||
            (ctxFlags.latest_lob_fy_start && ctxFlags.latest_lob_fy_start < fyStart)
        )
    );

    const activeClause = includeInactive ? '' : 'AND l.is_active = TRUE';
    const reservedClause = includeReserved ? '' : 'AND COALESCE(l.is_reserved_system_account, FALSE) = FALSE';
    const groupClause = Array.isArray(groupIds)
        ? (groupIds.length === 0 ? 'AND 1 = 0' : 'AND l.group_id = ANY($8::BIGINT[])')
        : '';

    const params = [
        companyId,
        effFrom || null,
        effTo || null,
        fyStart || null,
        resolvedBranchId,
        costCentreId ? Number(costCentreId) : null,
        (carryForwardActive && ctxFlags.latest_lob_fy_start) ? ctxFlags.latest_lob_fy_start : null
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
    const lineGroupFilterExpr = (Array.isArray(groupIds) && groupIds.length > 0 && !includeReserved && !costCentreId)
        ? 'AND vl.ledger_id IN (SELECT lflt.ledger_id FROM ledgers lflt WHERE lflt.company_id = $1 AND lflt.group_id = ANY($8::BIGINT[]))'
        : '';
    const anchorDateFloorExpr = carryForwardActive
        ? 'AND (COALESCE(alob.lob_fy_start_date, $7::DATE) IS NULL OR v.voucher_date >= COALESCE(alob.lob_fy_start_date, $7::DATE))'
        : '';

    const { rows } = await db.query(`
        WITH anchor_lobs AS MATERIALIZED (
            SELECT DISTINCT ON (lob.ledger_id)
                   lob.ledger_id,
                   lob.opening_balance_id,
                   lob.financial_year_id AS lob_fy_id,
                   lob.opening_balance AS lob_ob,
                   lob.opening_balance_type AS lob_ob_type,
                   lfy.start_date AS lob_fy_start_date,
                   to_char(lfy.start_date, 'YYYY-MM-DD') AS lob_fy_start
            FROM ledger_opening_balances lob
            INNER JOIN financial_years lfy ON lfy.financial_year_id = lob.financial_year_id
            WHERE lob.company_id = $1
              AND ($5::BIGINT IS NULL OR lob.branch_id IS NULL OR lob.branch_id = $5::BIGINT)
              AND ($4::DATE IS NULL OR lfy.start_date <= $4::DATE)
            ORDER BY lob.ledger_id,
                     lfy.start_date DESC,
                     (lob.branch_id = $5::BIGINT) DESC NULLS LAST,
                     lob.branch_id DESC NULLS LAST,
                     lob.opening_balance_id DESC
        ),
        prior_fy_vals AS MATERIALIZED (
            SELECT DISTINCT ON (lcv.ledger_id)
                   lcv.ledger_id,
                   lcv.amount AS val_amount,
                   lcv.balance_type AS val_balance_type,
                   to_char(lcv.valuation_date, 'YYYY-MM-DD') AS val_date
            FROM ledger_closing_valuations lcv
            WHERE lcv.company_id = $1
              AND lcv.is_active = TRUE
              AND ($5::BIGINT IS NULL OR lcv.branch_id IS NULL OR lcv.branch_id = $5::BIGINT)
              AND ($4::DATE IS NOT NULL AND lcv.valuation_date < $4::DATE)
            ORDER BY lcv.ledger_id, lcv.valuation_date DESC, lcv.valuation_id DESC
        ),
        aggregated_lines AS MATERIALIZED (
            SELECT
                vl.ledger_id,
                COALESCE(SUM(CASE
                    WHEN ($2::DATE IS NOT NULL AND v.voucher_date < $2::DATE ${anchorDateFloorExpr}) THEN ${lineActualDrExpr}
                    ELSE 0
                END), 0)::NUMERIC(18,4) AS perm_prior_dr,
                COALESCE(SUM(CASE
                    WHEN ($2::DATE IS NOT NULL AND v.voucher_date < $2::DATE ${anchorDateFloorExpr}) THEN ${lineAmountCrExpr}
                    ELSE 0
                END), 0)::NUMERIC(18,4) AS perm_prior_cr,
                COALESCE(SUM(CASE
                    WHEN ($4::DATE IS NOT NULL AND v.voucher_date < $4::DATE ${anchorDateFloorExpr}) THEN ${lineActualDrExpr}
                    ELSE 0
                END), 0)::NUMERIC(18,4) AS pre_fy_dr,
                COALESCE(SUM(CASE
                    WHEN ($4::DATE IS NOT NULL AND v.voucher_date < $4::DATE ${anchorDateFloorExpr}) THEN ${lineAmountCrExpr}
                    ELSE 0
                END), 0)::NUMERIC(18,4) AS pre_fy_cr,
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
                     ${anchorDateFloorExpr}
                    THEN ${costCentreId ? lineActualDrExpr : lineAmountDrExpr}
                    ELSE 0
                END), 0)::NUMERIC(18,4) AS perm_period_dr,
                COALESCE(SUM(CASE
                    WHEN ($2::DATE IS NULL OR v.voucher_date >= $2::DATE)
                     AND ($3::DATE IS NULL OR v.voucher_date <= $3::DATE)
                     ${anchorDateFloorExpr}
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
            LEFT JOIN anchor_lobs alob ON alob.ledger_id = vl.ledger_id
            WHERE ($5::BIGINT IS NULL OR v.branch_id = $5::BIGINT)
              AND ($4::DATE IS NULL OR TRUE)
              AND ($7::DATE IS NULL OR TRUE)
              ${ccWhereClause}
              ${lineGroupFilterExpr}
            GROUP BY vl.ledger_id
        )
        SELECT
            l.*,
            alob.lob_fy_id,
            alob.lob_fy_start,
            alob.lob_ob AS anchor_opening_balance,
            alob.lob_ob_type AS anchor_opening_balance_type,
            (alob.opening_balance_id IS NOT NULL AND $4::DATE IS NOT NULL AND alob.lob_fy_start = to_char($4::DATE, 'YYYY-MM-DD')) AS has_fy_opening_override,
            (alob.opening_balance_id IS NOT NULL) AS has_anchor_lob,
            pfv.val_amount AS prior_fy_val_amount,
            pfv.val_balance_type AS prior_fy_val_type,
            pfv.val_date AS prior_fy_val_date,
            COALESCE(ag.group_name, 'Primary') AS group_name,
            COALESCE(ag.group_code, 'PRIMARY') AS group_code,
            ag.system_group_code,
            COALESCE(ag.nature, 'LIABILITY') AS raw_group_nature,
            COALESCE(al.perm_prior_dr, 0) AS perm_prior_dr,
            COALESCE(al.perm_prior_cr, 0) AS perm_prior_cr,
            COALESCE(al.pre_fy_dr, 0) AS pre_fy_dr,
            COALESCE(al.pre_fy_cr, 0) AS pre_fy_cr,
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
        LEFT JOIN anchor_lobs alob ON alob.ledger_id = l.ledger_id
        LEFT JOIN prior_fy_vals pfv ON pfv.ledger_id = l.ledger_id
        WHERE l.company_id = $1
          AND ($5::BIGINT IS NULL OR l.branch_id = $5::BIGINT)
          ${activeClause}
          ${reservedClause}
          ${groupClause}
        ORDER BY COALESCE(ag.group_name, 'Primary') ASC, l.ledger_name ASC
    `, params);

    const includeBranchOpening = !costCentreId;
    const isRequestedFyExplicitSnapshot = Boolean(
        carryForwardActive && fyStart && ctxFlags.latest_lob_fy_start && ctxFlags.latest_lob_fy_start === fyStart
    );

    let priorFyNominalVouchersNet4 = 0;
    let priorFyNominalResetNet4 = 0;
    let priorFyStockAdjustment4 = 0;

    // First pass: resolve anchor openings, nominal resets, stock valuation carry-forwards,
    // and accumulate unclosed prior-FY P&L components with exact integer arithmetic.
    const intermediate = rows.map((row) => {
        const isReserved = Boolean(row.is_reserved_system_account) || row.system_role === 'PROFIT_AND_LOSS';
        const groupInfo = row.group_id ? groupById.get(Number(row.group_id)) : null;
        const effectiveNature = isReserved
            ? 'LIABILITY'
            : (groupInfo?.effective_nature || groupInfo?.nature || row.raw_group_nature || 'ASSET');
        const isNominal = ['INCOME', 'EXPENSE'].includes(effectiveNature) && !isReserved;
        const caps = groupInfo?.capabilities || {};
        const isStockLedger = !isReserved && (
            Boolean(caps.is_stock) ||
            (groupInfo?.predefined_ancestor_codes || []).includes('STOCK_IN_HAND') ||
            ['GRP-STOCK', 'STOCK_IN_HAND'].includes(groupInfo?.group_code || row.group_code)
        );

        const rawAnchorBal = (carryForwardActive && row.has_anchor_lob) ? row.anchor_opening_balance : row.opening_balance;
        const rawAnchorType = (carryForwardActive && row.has_anchor_lob) ? row.anchor_opening_balance_type : row.opening_balance_type;
        const rawAnchorAbs4 = Math.abs(scale4(rawAnchorBal));
        const rawAnchorSigned4 = String(rawAnchorType || 'DR').trim().toUpperCase() === 'CR' ? -rawAnchorAbs4 : rawAnchorAbs4;

        const hasExactFyOverride = Boolean(row.has_fy_opening_override);
        const ledgerAnchorBeforeFy = Boolean(
            (row.lob_fy_start && fyStart && row.lob_fy_start < fyStart) ||
            companyHasPriorPeriod
        );

        // 1. Nominal accounts (Income/Expense) MUST reset to 0 entering any subsequent FY
        //    unless an explicit FY opening override exists for this exact target FY.
        let effectiveBaseOpening = rawAnchorBal;
        let effectiveBaseOpeningType = rawAnchorType || 'DR';
        let nominalWasReset = false;

        if (carryForwardActive && isNominal && !hasExactFyOverride && ledgerAnchorBeforeFy) {
            effectiveBaseOpening = 0;
            nominalWasReset = true;
        }

        // Track pre-FY nominal profit & reset historical nominal opening balances (when before latest snapshot)
        if (carryForwardActive && isNominal && !hasExactFyOverride && companyHasPriorPeriod && !isRequestedFyExplicitSnapshot) {
            priorFyNominalVouchersNet4 += (scale4(row.pre_fy_cr) - scale4(row.pre_fy_dr));
            const anchorBelongsBeforeTarget = Boolean(
                (row.lob_fy_start && row.lob_fy_start < fyStart) ||
                (!row.lob_fy_start && (!ctxFlags.latest_lob_fy_start || ctxFlags.latest_lob_fy_start < fyStart))
            );
            if (nominalWasReset && anchorBelongsBeforeTarget && rawAnchorAbs4 > 0) {
                // In profit terms (Credit positive / Debit negative): DR opening reduces profit, CR opening increases profit.
                priorFyNominalResetNet4 += (-rawAnchorSigned4);
            }
        }

        // 2. Stock-in-Hand carry-forward: previous FY dated Closing Stock valuation becomes
        //    this FY's Opening Stock when no explicit FY opening override exists.
        const rawStockBookAtFyStart4 = rawAnchorSigned4 + scale4(row.pre_fy_dr) - scale4(row.pre_fy_cr);
        let appliedPriorStockVal = false;
        if (
            carryForwardActive &&
            isStockLedger &&
            !hasExactFyOverride &&
            row.prior_fy_val_amount !== null &&
            row.prior_fy_val_amount !== undefined &&
            (!row.lob_fy_start || row.prior_fy_val_date >= row.lob_fy_start)
        ) {
            const valAbs4 = Math.abs(scale4(row.prior_fy_val_amount));
            const valSigned4 = String(row.prior_fy_val_type || 'DR').trim().toUpperCase() === 'CR' ? -valAbs4 : valAbs4;
            effectiveBaseOpening = unscale4(valAbs4);
            effectiveBaseOpeningType = valSigned4 < 0 ? 'CR' : 'DR';
            appliedPriorStockVal = true;

            if (!isRequestedFyExplicitSnapshot) {
                priorFyStockAdjustment4 += (valSigned4 - rawStockBookAtFyStart4);
            }
        }

        const useFyScopedPrior = Boolean(hasExactFyOverride) ||
            Boolean(appliedPriorStockVal) ||
            Boolean(isNominal && nominalScopeFromFyStart && fyStart);

        const priorDr = useFyScopedPrior ? row.nom_prior_dr : row.perm_prior_dr;
        const priorCr = useFyScopedPrior ? row.nom_prior_cr : row.perm_prior_cr;
        const perDr = (isNominal && nominalScopeFromFyStart && fyStart) ? row.nom_period_dr : row.perm_period_dr;
        const perCr = (isNominal && nominalScopeFromFyStart && fyStart) ? row.nom_period_cr : row.perm_period_cr;

        const baseOpAbs4 = Math.abs(scale4(effectiveBaseOpening));
        const baseOpSigned4 = String(effectiveBaseOpeningType || 'DR').trim().toUpperCase() === 'CR' ? -baseOpAbs4 : baseOpAbs4;

        const priorFyDr = (isNominal && nominalScopeFromFyStart && fyStart && !hasExactFyOverride)
            ? unscale4(scale4(row.pre_fy_dr))
            : 0;
        const priorFyCr = (isNominal && nominalScopeFromFyStart && fyStart && !hasExactFyOverride)
            ? unscale4(scale4(row.pre_fy_cr))
            : 0;

        return {
            row,
            isReserved,
            isNominal,
            isStockLedger,
            groupInfo,
            effectiveNature,
            caps,
            effectiveBaseOpening,
            effectiveBaseOpeningType,
            fyOpeningSigned: unscale4(baseOpSigned4),
            rawStockBookAtFyStart: unscale4(rawStockBookAtFyStart4),
            appliedPriorStockVal,
            nominalWasReset,
            priorDr,
            priorCr,
            perDr,
            perCr,
            priorFyDr,
            priorFyCr
        };
    });

    const totalPriorFyRetainedProfit4 = (carryForwardActive && companyHasPriorPeriod && !isRequestedFyExplicitSnapshot)
        ? (priorFyNominalVouchersNet4 + priorFyNominalResetNet4 + priorFyStockAdjustment4)
        : 0;

    // Identify target reserved Profit & Loss A/c ledger (prefer branch-specific over NULL-branch)
    let targetReservedItem = null;
    for (const item of intermediate) {
        if (!item.isReserved) continue;
        if (!targetReservedItem || (resolvedBranchId && Number(item.row.branch_id) === resolvedBranchId)) {
            targetReservedItem = item;
        }
    }

    const ledgers = intermediate.map((item) => {
        const { row, isReserved, groupInfo, effectiveNature, caps, priorDr, priorCr, perDr, perCr, priorFyDr, priorFyCr } = item;
        let effectiveOp = item.effectiveBaseOpening;
        let effectiveOpType = item.effectiveBaseOpeningType;
        let fyOpeningSigned = item.fyOpeningSigned;

        // Fold unclosed prior-FY retained profit/loss into the primary reserved Profit & Loss A/c ledger
        if (targetReservedItem && item === targetReservedItem && totalPriorFyRetainedProfit4 !== 0 && !row.has_fy_opening_override) {
            const existingOpAbs4 = Math.abs(scale4(effectiveOp));
            const existingOpSigned4 = String(effectiveOpType || 'CR').trim().toUpperCase() === 'CR' ? -existingOpAbs4 : existingOpAbs4;
            // Retained Profit (positive) increases Credit balance (more negative in DR-positive internal sign)
            const combinedOpSigned4 = existingOpSigned4 - totalPriorFyRetainedProfit4;
            effectiveOp = unscale4(Math.abs(combinedOpSigned4));
            effectiveOpType = combinedOpSigned4 <= 0 ? 'CR' : 'DR';
            fyOpeningSigned = unscale4(combinedOpSigned4);
        }

        const computed = computeSignedLedgerBalance({
            openingBalance: includeBranchOpening ? effectiveOp : 0,
            openingBalanceType: effectiveOpType,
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
            effective_fy_opening_signed: fyOpeningSigned,
            raw_stock_book_at_fy_start: item.rawStockBookAtFyStart,
            nominal_was_reset: item.nominalWasReset,
            applied_prior_stock_valuation: item.appliedPriorStockVal,
            signed_closing_balance: computed.signed_closing,
            ...computed
        };
    });

    // If the company has no reserved Profit & Loss A/c row in DB yet and prior-FY unclosed profit exists,
    // surface a virtual reserved Profit & Loss A/c row so Trial Balance & Balance Sheet stay unified.
    let priorAppliedLedgerId = targetReservedItem ? Number(targetReservedItem.row.ledger_id) : null;
    if (includeReserved && !targetReservedItem && totalPriorFyRetainedProfit4 !== 0 && includeBranchOpening) {
        const opAbs = round2(Math.abs(unscale4(totalPriorFyRetainedProfit4)));
        const opType = totalPriorFyRetainedProfit4 >= 0 ? 'CR' : 'DR';
        const computed = computeSignedLedgerBalance({
            openingBalance: opAbs,
            openingBalanceType: opType,
            effectiveNature: 'LIABILITY',
            isReservedSystemAccount: true
        });
        priorAppliedLedgerId = 'prior-fy-retained-pnl';
        ledgers.push({
            ledger_id: 'prior-fy-retained-pnl',
            company_id: Number(companyId),
            branch_id: resolvedBranchId,
            group_id: null,
            ledger_code: 'RETAINED-PNL',
            ledger_name: 'Profit & Loss A/c',
            group_name: 'Primary',
            group_code: 'PRIMARY',
            system_group_code: 'PRIMARY',
            effective_nature: 'LIABILITY',
            nature: 'LIABILITY',
            is_reserved_system_account: true,
            system_role: 'PROFIT_AND_LOSS',
            is_equity_classification: true,
            report_type: 'PROFIT_AND_LOSS',
            effective_affects_gross_profit: false,
            primary_group_id: null,
            primary_group_name: 'Primary',
            primary_group_code: 'PRIMARY',
            hierarchy_path: 'Primary',
            ancestor_ids: [],
            predefined_ancestor_codes: [],
            capabilities: {},
            opening_balance: opAbs.toFixed(4),
            opening_balance_type: opType,
            has_fy_opening_override: false,
            voucher_count: 0,
            prior_fy_debit: 0,
            prior_fy_credit: 0,
            effective_fy_opening_signed: computed.signed_opening,
            raw_stock_book_at_fy_start: 0,
            nominal_was_reset: false,
            applied_prior_stock_valuation: false,
            signed_closing_balance: computed.signed_closing,
            ...computed
        });
    }

    return {
        period_context: periodCtx,
        hierarchy,
        ledgers,
        opening_balances_excluded: !includeBranchOpening,
        carry_forward_summary: {
            applied: Boolean(carryForwardActive && companyHasPriorPeriod && !isRequestedFyExplicitSnapshot),
            company_has_prior_period: companyHasPriorPeriod,
            is_explicit_fy_snapshot: isRequestedFyExplicitSnapshot,
            prior_fy_retained_profit: round2(unscale4(totalPriorFyRetainedProfit4)),
            prior_fy_retained_applied_to_ledger_id: totalPriorFyRetainedProfit4 !== 0 ? priorAppliedLedgerId : null,
            prior_fy_nominal_vouchers_net: round2(unscale4(priorFyNominalVouchersNet4)),
            prior_fy_nominal_openings_reset_net: round2(unscale4(priorFyNominalResetNet4)),
            prior_fy_stock_adjustment: round2(unscale4(priorFyStockAdjustment4)),
            anchor_fy_start: ctxFlags.latest_lob_fy_start || null,
            target_fy_start: fyStart || null
        }
    };
};

// Primary rows always show one signed balance. Subgroups retain their reporting policy.
export const netGroupForDisplay = group =>
    group.parent_group_id == null || Boolean(group.effective_net_balance_reporting || group.net_balance_reporting);

// Keep contra balances in their own group. Callers handle stock, nominal and reserved ledgers first.
export const balanceSheetSection = ledger => {
    const roles = ledger.predefined_ancestor_codes || [];
    const code = ledger.group_code || ledger.group_info?.group_code;
    const nature = ledger.effective_nature || ledger.nature;
    if (roles.includes('CAPITAL_ACCOUNT') || roles.includes('RESERVES_SURPLUS') || ledger.is_equity_classification || nature === 'EQUITY') return 'capital_and_reserves';
    if (roles.some(r => ['BANK_OD', 'LOANS_LIABILITY', 'SECURED_LOANS', 'UNSECURED_LOANS'].includes(r)) || code === 'GRP-LOAN') return 'loans_and_borrowings';
    if (roles.includes('SUNDRY_CREDITORS') || code === 'GRP-CREDITORS') return 'sundry_creditors';
    if (roles.includes('DUTIES_TAXES') || code === 'GRP-TAXES') return 'duties_and_taxes';
    if (roles.includes('FIXED_ASSETS') || code === 'GRP-FA') return 'fixed_assets';
    if (roles.includes('INVESTMENTS') || code === 'GRP-INV') return 'investments';
    if (roles.includes('SUNDRY_DEBTORS') || code === 'GRP-DEBTORS') return 'sundry_debtors';
    if (roles.includes('CASH_IN_HAND') || code === 'GRP-CASH') return 'cash_in_hand';
    if (roles.includes('BANK_ACCOUNTS') || code === 'GRP-BANK') return 'bank_accounts';
    return nature === 'ASSET' ? 'other_assets' : 'other_liabilities';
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
        if (!l.group_id || l.is_reserved_system_account) continue;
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

        const displayDr = netGroupForDisplay(g) ? netDr : grossDrFixed;
        const displayCr = netGroupForDisplay(g) ? netCr : grossCrFixed;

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
    let grandClosingDr = 0;
    let grandClosingCr = 0;
    for (const r of roots) {
        const node = computedMap.get(String(r.group_id));
        if (!node) continue;
        grandOpSigned += node._openingSigned;
        grandPeriodDr += node._periodDr;
        grandPeriodCr += node._periodCr;
        grandClosingDr += Number(node.closing_debit);
        grandClosingCr += Number(node.closing_credit);
    }

    // Standalone P&L and unassigned ledgers are outside the group tree.
    for (const l of bundle.ledgers) {
        if (!l.is_reserved_system_account && activeIdSet.has(String(l.group_id))) continue;
        grandClosingDr += Number(l.closing_debit);
        grandClosingCr += Number(l.closing_credit);
        grandOpSigned += Number(l.signed_opening);
        grandPeriodDr += Number(l.period_debit);
        grandPeriodCr += Number(l.period_credit);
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
            closing_debit: round2(grandClosingDr).toFixed(2),
            closing_credit: round2(grandClosingCr).toFixed(2)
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
 * Batch recalculation of running current_balance for many ledgers in 3 queries instead of 3N queries.
 */
export const recalculateLedgerBalancesBatchCentral = async (client, ledgerIds, companyId) => {
    const ids = Array.from(new Set((ledgerIds || []).map((id) => Number(id)).filter((n) => Number.isFinite(n) && n > 0)));
    if (ids.length === 0) return 0;

    const ledRes = await client.query(`
        SELECT l.ledger_id, l.opening_balance, l.opening_balance_type, l.is_reserved_system_account,
               COALESCE(ag.nature, 'LIABILITY') AS nature
        FROM ledgers l
        LEFT JOIN account_groups ag ON l.group_id = ag.group_id
        WHERE l.ledger_id = ANY($1::BIGINT[]) AND (l.company_id = $2 OR $2 IS NULL)
    `, [ids, companyId]);

    if (ledRes.rows.length === 0) return 0;

    const transRes = await client.query(`
        SELECT vl.ledger_id,
               COALESCE(SUM(vl.debit_amount), 0)::NUMERIC(18,4) AS total_dr,
               COALESCE(SUM(vl.credit_amount), 0)::NUMERIC(18,4) AS total_cr
        FROM voucher_lines vl
        INNER JOIN vouchers v ON vl.voucher_id = v.voucher_id
        WHERE vl.ledger_id = ANY($1::BIGINT[])
          AND v.is_posted = TRUE
          AND COALESCE(v.is_cancelled, FALSE) = FALSE
        GROUP BY vl.ledger_id
    `, [ids]);

    const transByLedger = new Map(transRes.rows.map((r) => [String(r.ledger_id), r]));
    const updIds = [];
    const updBals = [];
    const updTypes = [];

    for (const led of ledRes.rows) {
        const tr = transByLedger.get(String(led.ledger_id));
        const computed = computeSignedLedgerBalance({
            openingBalance: led.opening_balance,
            openingBalanceType: led.opening_balance_type,
            periodDebit: tr ? tr.total_dr : 0,
            periodCredit: tr ? tr.total_cr : 0,
            effectiveNature: led.nature,
            isReservedSystemAccount: Boolean(led.is_reserved_system_account)
        });
        updIds.push(Number(led.ledger_id));
        updBals.push(Math.abs(computed.signed_closing));
        updTypes.push(computed.closing_balance_type);
    }

    await client.query(`
        UPDATE ledgers AS l
        SET current_balance = u.bal,
            current_balance_type = u.bal_type,
            updated_at = CURRENT_TIMESTAMP
        FROM UNNEST($1::BIGINT[], $2::NUMERIC(18,4)[], $3::VARCHAR(2)[]) AS u(ledger_id, bal, bal_type)
        WHERE l.ledger_id = u.ledger_id
    `, [updIds, updBals, updTypes]);

    return updIds.length;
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
        const lCurrentOpen = Number(l.signed_opening || 0);
        const lRawBookOpen = Number(l.raw_stock_book_at_fy_start ?? lCurrentOpen);
        baseOpeningStock += lRawBookOpen;

        const fyEntryVal = fyEntryValByLedger.get(lid);
        if (fyEntryVal && !l.has_fy_opening_override) {
            const feSigned = fyEntryVal.balance_type === 'CR' ? -Number(fyEntryVal.amount) : Number(fyEntryVal.amount);
            fyEntryStock += feSigned;
        } else {
            fyEntryStock += lRawBookOpen;
        }

        const priorVal = priorValByLedger.get(lid);
        if (priorVal && !l.has_fy_opening_override) {
            const pSigned = priorVal.balance_type === 'CR' ? -Number(priorVal.amount) : Number(priorVal.amount);
            openingStock += pSigned;
        } else {
            openingStock += lCurrentOpen;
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
