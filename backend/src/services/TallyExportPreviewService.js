import crypto from 'crypto';
import { getCompanyGroupsHierarchy } from './AccountGroupService.js';
import {
    computeSignedLedgerBalance,
    resolveReportingPeriodContext,
    round2,
    scale4,
    unscale4
} from './AccountingBalanceService.js';

/**
 * Stage 3 Centralized Voucher Posting Aggregator (exact decimal arithmetic via scale4/unscale4).
 * Aggregates Debit, Credit, Difference, and Individual Balance Status across normalized vouchers
 * without dropping any valid special/reserved/primary/custom ledger posting.
 */
export const summarizeVoucherPostings = (vouchers = []) => {
    let totalDebit4 = 0;
    let totalCredit4 = 0;
    let totalEntries = 0;
    const unbalancedVouchers = [];

    for (const v of vouchers) {
        const lines = Array.isArray(v?.lines) ? v.lines : [];
        let vDebit4 = 0;
        let vCredit4 = 0;
        for (const ln of lines) {
            vDebit4 += scale4(ln.debit_amount || 0);
            vCredit4 += scale4(ln.credit_amount || 0);
            totalEntries += 1;
        }
        totalDebit4 += vDebit4;
        totalCredit4 += vCredit4;

        const diff4 = Math.abs(vDebit4 - vCredit4);
        if (diff4 > 100 || lines.length < 2) {
            unbalancedVouchers.push({
                voucher_number: v?.voucher_number || 'UNKNOWN',
                voucher_date: v?.voucher_date || null,
                voucher_type: v?.voucher_type_raw || v?.voucher_type_name || v?.voucher_type || 'Voucher',
                debit: round2(unscale4(vDebit4)).toFixed(2),
                credit: round2(unscale4(vCredit4)).toFixed(2),
                difference: round2(unscale4(diff4)).toFixed(2),
                entries_count: lines.length
            });
        }
    }

    const totalDebit = round2(unscale4(totalDebit4));
    const totalCredit = round2(unscale4(totalCredit4));
    const diff = round2(Math.abs(unscale4(totalDebit4 - totalCredit4)));
    return {
        vouchers_count: vouchers.length,
        entries_count: totalEntries,
        debit_total: totalDebit.toFixed(2),
        credit_total: totalCredit.toFixed(2),
        difference: diff.toFixed(2),
        is_balanced: Math.abs(totalDebit4 - totalCredit4) <= 100 && unbalancedVouchers.length === 0,
        unbalanced_vouchers: unbalancedVouchers
    };
};

const createServiceError = (message, statusCode = 400, details = null) => {
    const err = new Error(message);
    err.statusCode = statusCode;
    if (details) err.details = details;
    return err;
};

export const normalizeExportModuleType = (rawType = 'MASTER_DATA') => {
    const upper = String(rawType || 'MASTER_DATA').trim().toUpperCase();
    if (['AUTO_DETECT', 'UNIVERSAL_XML', 'COMBINED', 'MASTERS_AND_TRANSACTIONS', 'BOTH'].includes(upper)) {
        return 'COMBINED';
    }
    if (['MASTER_DATA', 'DAY_BOOK', 'TRIAL_BALANCE', 'BALANCE_SHEET', 'PROFIT_AND_LOSS'].includes(upper)) {
        return upper;
    }
    throw createServiceError(`Unsupported export module type: ${rawType}`, 400);
};

const toIsoDate = (val) => {
    if (!val) return null;
    if (val instanceof Date && !Number.isNaN(val.getTime())) {
        return val.toISOString().split('T')[0];
    }
    const str = String(val).trim();
    const match = str.match(/^(\d{4}-\d{2}-\d{2})/);
    return match ? match[1] : null;
};

const toTallyDate = (isoDate) => (isoDate ? String(isoDate).replace(/-/g, '') : '');

/**
 * Resolve Company, optional Branch, optional Financial Year, and exact effective Date Range.
 */
const resolveExportContext = async (db, companyId, {
    branchId = null,
    financialYearId = null,
    fromDate = null,
    toDate = null
} = {}) => {
    const compRes = await db.query(
        `SELECT company_id, company_name, is_active FROM companies WHERE company_id = $1 LIMIT 1`,
        [companyId]
    );
    if (compRes.rows.length === 0) {
        throw createServiceError('Authorized company was not found.', 404);
    }
    const company = compRes.rows[0];

    let branch = null;
    const resolvedBranchId = branchId ? Number(branchId) : null;
    if (resolvedBranchId) {
        const brRes = await db.query(
            `SELECT branch_id, company_id, branch_name, branch_code, is_active
             FROM branches WHERE branch_id = $1 AND company_id = $2 LIMIT 1`,
            [resolvedBranchId, companyId]
        );
        if (brRes.rows.length === 0) {
            throw createServiceError('Branch does not belong to the authorized company.', 403);
        }
        branch = brRes.rows[0];
    }

    let financialYear = null;
    if (financialYearId) {
        const fyRes = await db.query(
            `SELECT financial_year_id, year_label,
                    TO_CHAR(start_date, 'YYYY-MM-DD') AS start_date,
                    TO_CHAR(end_date, 'YYYY-MM-DD') AS end_date,
                    is_current, is_closed
             FROM financial_years
             WHERE financial_year_id = $1 AND company_id = $2
             LIMIT 1`,
            [Number(financialYearId), companyId]
        );
        if (fyRes.rows.length === 0) {
            throw createServiceError('Financial year not found for this company.', 404);
        }
        financialYear = fyRes.rows[0];
    }

    const reqFrom = toIsoDate(fromDate);
    const reqTo = toIsoDate(toDate);

    if (!financialYear && (reqFrom || reqTo)) {
        const periodCtx = await resolveReportingPeriodContext(db, companyId, {
            fromDate: reqFrom,
            toDate: reqTo,
            allowReversedDateRange: true
        });
        if (periodCtx.financial_year_id || periodCtx.fy_start_date) {
            financialYear = {
                financial_year_id: periodCtx.financial_year_id || null,
                year_label: periodCtx.year_label,
                start_date: periodCtx.fy_start_date,
                end_date: periodCtx.fy_end_date,
                is_current: null,
                is_closed: null
            };
        }
    }

    const effFromDate = reqFrom || (financialYearId ? financialYear?.start_date : null) || null;
    const effToDate = reqTo || (financialYearId ? financialYear?.end_date : null) || null;

    return {
        company,
        branch,
        resolvedBranchId,
        financialYear,
        effFromDate,
        effToDate,
        explicitFromDate: reqFrom,
        explicitToDate: reqTo
    };
};

/**
 * Single Source of Truth extractor used by BOTH Preview & XML Generator.
 * Ensures 100% parity between displayed preview totals/objects and downloaded Tally XML.
 */
export const extractTallyExportDataset = async (db, companyId, {
    moduleType = 'MASTER_DATA',
    financialYearId = null,
    fromDate = null,
    toDate = null,
    branchId = null,
    includeOpeningBalances = true,
    includeClosingValuations = true
} = {}) => {
    if (!companyId) throw createServiceError('Company ID is required.', 400);

    const normalizedModule = normalizeExportModuleType(moduleType);
    const exportsMasters = ['MASTER_DATA', 'COMBINED'].includes(normalizedModule);
    const exportsTransactions = ['DAY_BOOK', 'COMBINED'].includes(normalizedModule);
    const contextMode = exportsMasters && exportsTransactions
        ? 'COMBINED'
        : (exportsMasters ? 'MASTER_ONLY' : (exportsTransactions ? 'TRANSACTION_ONLY' : 'REPORT_ONLY'));

    const incOpenings = includeOpeningBalances !== false && includeOpeningBalances !== 'false';
    const incValuations = includeClosingValuations !== false && includeClosingValuations !== 'false';

    const ctx = await resolveExportContext(db, Number(companyId), {
        branchId,
        financialYearId,
        fromDate,
        toDate
    });

    const fyId = ctx.financialYear ? ctx.financialYear.financial_year_id : null;
    const fyStart = ctx.financialYear?.start_date || null;

    let ctxFlags = {
        has_prior_fy: false,
        has_prior_vouchers: false,
        has_prior_valuations: false,
        latest_lob_fy_start: null
    };
    if (fyStart) {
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
                    SELECT TO_CHAR(MAX(lfy.start_date), 'YYYY-MM-DD')
                    FROM ledger_opening_balances lob
                    INNER JOIN financial_years lfy ON lfy.financial_year_id = lob.financial_year_id
                    WHERE lob.company_id = $1
                      AND ($3::BIGINT IS NULL OR lob.branch_id IS NULL OR lob.branch_id = $3::BIGINT)
                      AND lfy.start_date <= $2::DATE
                ) AS latest_lob_fy_start
        `, [Number(companyId), fyStart, ctx.resolvedBranchId]);
        ctxFlags = flagRes.rows[0] || ctxFlags;
    }
    const anchorBoundaryDate = fyStart || ctx.effToDate || null;

    const [
        rawGroupsRes,
        hierarchyGroups,
        ledgersRes,
        valuationsRes,
        productsRes,
        rawMatStockRes,
        fgProductStockRes,
        vouchersRes
    ] = await Promise.all([
        db.query(`
            SELECT ag.group_id, ag.company_id, ag.branch_id, ag.group_code, ag.group_name, ag.system_group_code,
                   ag.parent_group_id, ag.nature, ag.alias, ag.tally_guid, ag.master_id, ag.remote_id,
                   pg.group_name AS parent_name, ag.is_sub_ledger, ag.affects_gross_profit, ag.net_balance_reporting,
                   ag.is_system_group, ag.is_active, ag.updated_at
            FROM account_groups ag
            LEFT JOIN account_groups pg ON pg.group_id = ag.parent_group_id
            WHERE ag.company_id = $1 AND ag.is_active = TRUE
              AND ($2::BIGINT IS NULL OR ag.branch_id IS NULL OR ag.branch_id = $2::BIGINT)
            ORDER BY ag.parent_group_id NULLS FIRST, ag.group_name ASC, ag.group_id ASC
        `, [Number(companyId), ctx.resolvedBranchId]),
        getCompanyGroupsHierarchy(db, Number(companyId), { includeInactive: false, branchId: ctx.resolvedBranchId }),
        db.query(`
            WITH fy_openings AS (
                SELECT DISTINCT ON (lob.ledger_id)
                       lob.ledger_id,
                       lob.financial_year_id AS lob_fy_id,
                       lob.opening_balance AS fy_ob,
                       lob.opening_balance_type AS fy_ob_type,
                       TO_CHAR(lfy.start_date, 'YYYY-MM-DD') AS lob_fy_start,
                       TO_CHAR(lob.effective_date, 'YYYY-MM-DD') AS fy_eff_date,
                       lob.updated_at AS lob_updated_at
                FROM ledger_opening_balances lob
                INNER JOIN financial_years lfy ON lfy.financial_year_id = lob.financial_year_id
                WHERE lob.company_id = $1
                  AND ($3::DATE IS NULL OR lfy.start_date <= $3::DATE)
                  AND ($2::BIGINT IS NULL OR lob.branch_id IS NULL OR lob.branch_id = $2::BIGINT)
                ORDER BY lob.ledger_id,
                         lfy.start_date DESC,
                         (lob.branch_id = $2::BIGINT) DESC NULLS LAST,
                         lob.branch_id DESC NULLS LAST,
                         lob.opening_balance_id DESC
            )
            SELECT l.ledger_id, l.company_id, l.branch_id, l.group_id, l.ledger_code, l.ledger_name, l.alias,
                   l.tally_guid, l.master_id, l.remote_id,
                   ag.group_name AS parent_name, ag.group_code AS parent_code,
                   l.opening_balance, l.opening_balance_type,
                   TO_CHAR(l.starting_from, 'YYYY-MM-DD') AS starting_from,
                   TO_CHAR(l.opening_balance_date, 'YYYY-MM-DD') AS opening_balance_date,
                   l.maintain_bill_by_bill, l.is_cost_centres_applicable, l.tax_type,
                   l.mailing_details, l.banking_details, l.tax_details,
                   l.is_reserved_system_account, l.system_role, l.updated_at,
                   fyo.lob_fy_id, fyo.lob_fy_start, fyo.fy_ob, fyo.fy_ob_type, fyo.fy_eff_date, fyo.lob_updated_at,
                   (fyo.ledger_id IS NOT NULL AND $4::DATE IS NOT NULL AND fyo.lob_fy_start = TO_CHAR($4::DATE, 'YYYY-MM-DD')) AS has_fy_opening_override,
                   (fyo.ledger_id IS NOT NULL) AS has_anchor_lob
            FROM ledgers l
            LEFT JOIN account_groups ag ON ag.group_id = l.group_id
            LEFT JOIN fy_openings fyo ON fyo.ledger_id = l.ledger_id
            WHERE l.company_id = $1 AND l.is_active = TRUE
              AND (
                  $2::BIGINT IS NULL
                  OR l.branch_id = $2::BIGINT
                  OR (COALESCE(l.is_reserved_system_account, FALSE) = TRUE AND l.branch_id IS NULL)
              )
            ORDER BY l.ledger_name ASC, l.ledger_id ASC
        `, [Number(companyId), ctx.resolvedBranchId, anchorBoundaryDate, fyStart]),
        db.query(`
            SELECT lcv.valuation_id, lcv.company_id, lcv.branch_id, lcv.ledger_id, lcv.financial_year_id,
                   lcv.valuation_type, TO_CHAR(lcv.valuation_date, 'YYYY-MM-DD') AS valuation_date,
                   TO_CHAR(lcv.valuation_date, 'YYYYMMDD') AS tally_date,
                   lcv.amount, lcv.balance_type, lcv.source_format, lcv.updated_at
            FROM ledger_closing_valuations lcv
            WHERE lcv.company_id = $1 AND lcv.is_active = TRUE
              AND ($2::BIGINT IS NULL OR lcv.branch_id IS NULL OR lcv.branch_id = $2::BIGINT)
              AND ($3::DATE IS NULL OR lcv.valuation_date <= $3::DATE)
            ORDER BY lcv.ledger_id ASC, lcv.valuation_date ASC, lcv.valuation_id ASC
        `, [Number(companyId), ctx.resolvedBranchId, ctx.effToDate]),
        db.query(`
            SELECT product_id, product_name, category, unit_of_measure, hsn_code, gst_rate, selling_price, tally_guid, updated_at
            FROM products
            WHERE company_id = $1 AND is_active = TRUE
              AND ($2::BIGINT IS NULL OR branch_id IS NULL OR branch_id = $2::BIGINT)
            ORDER BY product_name ASC, product_id ASC
        `, [Number(companyId), ctx.resolvedBranchId]),
        db.query(`
            SELECT COALESCE(SUM(available_quantity * unit_cost), 0)::NUMERIC(18,4) AS val
            FROM raw_material_inventory
            WHERE company_id = $1 AND ($2::BIGINT IS NULL OR branch_id = $2::BIGINT) AND available_quantity > 0
        `, [Number(companyId), ctx.resolvedBranchId]),
        db.query(`
            SELECT COALESCE(SUM(available_quantity * unit_cost), 0)::NUMERIC(18,4) AS val
            FROM product_inventory
            WHERE company_id = $1 AND ($2::BIGINT IS NULL OR branch_id = $2::BIGINT) AND available_quantity > 0
        `, [Number(companyId), ctx.resolvedBranchId]),
        db.query(`
            SELECT
                v.voucher_id, v.company_id, v.branch_id, v.financial_year_id,
                v.voucher_number,
                TO_CHAR(v.voucher_date, 'YYYY-MM-DD') AS voucher_date,
                TO_CHAR(v.voucher_date, 'YYYYMMDD') AS tally_date,
                TO_CHAR(COALESCE(v.effective_date, v.voucher_date), 'YYYYMMDD') AS tally_eff_date,
                TO_CHAR(COALESCE(v.effective_date, v.voucher_date), 'YYYY-MM-DD') AS effective_date,
                v.narration, v.reference_number,
                TO_CHAR(v.reference_date, 'YYYYMMDD') AS tally_ref_date,
                v.tally_guid, v.master_id, v.remote_id, v.updated_at,
                v.is_posted, COALESCE(v.is_cancelled, FALSE) AS is_cancelled,
                vt.voucher_type_id, vt.voucher_type_name, vt.voucher_type_code, vt.base_category,
                json_agg(
                    json_build_object(
                        'line_id', vl.line_id,
                        'line_number', vl.line_number,
                        'ledger_id', vl.ledger_id,
                        'ledger_name', l.ledger_name,
                        'ledger_company_id', l.company_id,
                        'ledger_branch_id', l.branch_id,
                        'ledger_active', l.is_active,
                        'debit_amount', vl.debit_amount,
                        'credit_amount', vl.credit_amount,
                        'bank_allocations', vl.bank_allocations,
                        'cost_centre_allocations', vl.cost_centre_allocations
                    ) ORDER BY vl.line_number ASC, vl.line_id ASC
                ) AS lines
            FROM vouchers v
            JOIN voucher_types vt ON vt.voucher_type_id = v.voucher_type_id
            LEFT JOIN voucher_lines vl ON vl.voucher_id = v.voucher_id
            LEFT JOIN ledgers l ON l.ledger_id = vl.ledger_id
            WHERE v.company_id = $1 AND v.is_posted = TRUE AND COALESCE(v.is_cancelled, FALSE) = FALSE
              AND ($2::BIGINT IS NULL OR v.branch_id = $2::BIGINT)
              AND ($3::DATE IS NULL OR v.voucher_date >= $3::DATE)
              AND ($4::DATE IS NULL OR v.voucher_date <= $4::DATE)
            GROUP BY v.voucher_id, vt.voucher_type_id, vt.voucher_type_name, vt.voucher_type_code, vt.base_category
            ORDER BY v.voucher_date ASC, v.voucher_id ASC
        `, [Number(companyId), ctx.resolvedBranchId, ctx.effFromDate, ctx.effToDate])
    ]);

    const hierarchyById = new Map(hierarchyGroups.map((g) => [String(g.group_id), g]));
    const rawGroupById = new Map(rawGroupsRes.rows.map((g) => [String(g.group_id), g]));

    // Build prior movement lookup (for COMBINED partial window reconciliation after FY start)
    const priorByLedger = new Map();
    if (ctx.effFromDate && contextMode === 'COMBINED') {
        const priorRes = await db.query(`
            WITH anchor_lobs AS (
                SELECT DISTINCT ON (lob.ledger_id)
                       lob.ledger_id, lfy.start_date AS lob_fy_start_date
                FROM ledger_opening_balances lob
                INNER JOIN financial_years lfy ON lfy.financial_year_id = lob.financial_year_id
                WHERE lob.company_id = $1
                  AND ($2::BIGINT IS NULL OR lob.branch_id IS NULL OR lob.branch_id = $2::BIGINT)
                  AND ($3::DATE IS NULL OR lfy.start_date <= $3::DATE)
                ORDER BY lob.ledger_id, lfy.start_date DESC
            )
            SELECT vl.ledger_id,
                   COALESCE(SUM(CASE WHEN (COALESCE(alob.lob_fy_start_date, $5::DATE) IS NULL OR v.voucher_date >= COALESCE(alob.lob_fy_start_date, $5::DATE)) THEN vl.debit_amount ELSE 0 END), 0)::NUMERIC(18,4) AS all_prior_dr,
                   COALESCE(SUM(CASE WHEN (COALESCE(alob.lob_fy_start_date, $5::DATE) IS NULL OR v.voucher_date >= COALESCE(alob.lob_fy_start_date, $5::DATE)) THEN vl.credit_amount ELSE 0 END), 0)::NUMERIC(18,4) AS all_prior_cr,
                   COALESCE(SUM(CASE WHEN ($3::DATE IS NULL OR v.voucher_date >= $3::DATE) THEN vl.debit_amount ELSE 0 END), 0)::NUMERIC(18,4) AS fy_prior_dr,
                   COALESCE(SUM(CASE WHEN ($3::DATE IS NULL OR v.voucher_date >= $3::DATE) THEN vl.credit_amount ELSE 0 END), 0)::NUMERIC(18,4) AS fy_prior_cr
            FROM voucher_lines vl
            JOIN vouchers v ON v.voucher_id = vl.voucher_id
            LEFT JOIN anchor_lobs alob ON alob.ledger_id = vl.ledger_id
            WHERE v.company_id = $1 AND v.is_posted = TRUE AND COALESCE(v.is_cancelled, FALSE) = FALSE
              AND ($2::BIGINT IS NULL OR v.branch_id = $2::BIGINT)
              AND v.voucher_date < $4::DATE
            GROUP BY vl.ledger_id
        `, [Number(companyId), ctx.resolvedBranchId, fyStart, ctx.effFromDate, ctxFlags.latest_lob_fy_start || null]);
        for (const r of priorRes.rows) {
            priorByLedger.set(String(r.ledger_id), r);
        }
    }

    // Also inspect pre-FY nominal totals for Balance Sheet retained P&L when combined across multiple FYs
    const preFyNominalByLedger = new Map();
    if (fyStart && contextMode === 'COMBINED') {
        const preFyRes = await db.query(`
            WITH anchor_lobs AS (
                SELECT DISTINCT ON (lob.ledger_id)
                       lob.ledger_id, lfy.start_date AS lob_fy_start_date
                FROM ledger_opening_balances lob
                INNER JOIN financial_years lfy ON lfy.financial_year_id = lob.financial_year_id
                WHERE lob.company_id = $1
                  AND ($2::BIGINT IS NULL OR lob.branch_id IS NULL OR lob.branch_id = $2::BIGINT)
                  AND lfy.start_date <= $3::DATE
                ORDER BY lob.ledger_id, lfy.start_date DESC
            )
            SELECT vl.ledger_id,
                   COALESCE(SUM(CASE WHEN (COALESCE(alob.lob_fy_start_date, $4::DATE) IS NULL OR v.voucher_date >= COALESCE(alob.lob_fy_start_date, $4::DATE)) THEN vl.debit_amount ELSE 0 END), 0)::NUMERIC(18,4) AS pre_dr,
                   COALESCE(SUM(CASE WHEN (COALESCE(alob.lob_fy_start_date, $4::DATE) IS NULL OR v.voucher_date >= COALESCE(alob.lob_fy_start_date, $4::DATE)) THEN vl.credit_amount ELSE 0 END), 0)::NUMERIC(18,4) AS pre_cr
            FROM voucher_lines vl
            JOIN vouchers v ON v.voucher_id = vl.voucher_id
            LEFT JOIN anchor_lobs alob ON alob.ledger_id = vl.ledger_id
            WHERE v.company_id = $1 AND v.is_posted = TRUE AND COALESCE(v.is_cancelled, FALSE) = FALSE
              AND ($2::BIGINT IS NULL OR v.branch_id = $2::BIGINT)
              AND v.voucher_date < $3::DATE
            GROUP BY vl.ledger_id
        `, [Number(companyId), ctx.resolvedBranchId, fyStart, ctxFlags.latest_lob_fy_start || null]);
        for (const r of preFyRes.rows) {
            preFyNominalByLedger.set(String(r.ledger_id), r);
        }
    }

    // Fetch bill_allocations for exported vouchers
    const voucherRows = vouchersRes.rows.map((v) => ({
        ...v,
        lines: Array.isArray(v.lines) ? v.lines.filter((ln) => ln && ln.line_id !== null) : []
    }));
    const vIds = voucherRows.map((v) => v.voucher_id);
    const billsByLine = new Map();
    if (vIds.length > 0 && exportsTransactions) {
        const billRes = await db.query(`
            SELECT ba.voucher_line_id, ba.reference_type, ba.bill_reference_no, ba.amount, ba.dr_cr
            FROM bill_allocations ba
            JOIN voucher_lines vl ON vl.line_id = ba.voucher_line_id
            WHERE vl.voucher_id = ANY($1::BIGINT[])
            ORDER BY ba.allocation_id ASC
        `, [vIds]);
        for (const b of billRes.rows) {
            if (!billsByLine.has(String(b.voucher_line_id))) billsByLine.set(String(b.voucher_line_id), []);
            billsByLine.get(String(b.voucher_line_id)).push(b);
        }
    }

    const valuationsAll = incValuations ? valuationsRes.rows : [];
    const valuationsByLedger = new Map();
    for (const v of valuationsAll) {
        const lid = String(v.ledger_id);
        if (!valuationsByLedger.has(lid)) valuationsByLedger.set(lid, []);
        valuationsByLedger.get(lid).push(v);
    }

    // Separate reserved Profit & Loss account vs exportable non-reserved ledgers
    const exportLedgers = [];
    const allLedgersEnriched = [];
    for (const l of ledgersRes.rows) {
        const isReserved = Boolean(l.is_reserved_system_account) || l.system_role === 'PROFIT_AND_LOSS';
        const gInfo = l.group_id ? hierarchyById.get(String(l.group_id)) : null;
        const effectiveOpeningBal = incOpenings
            ? Number(l.has_anchor_lob ? l.fy_ob : (l.opening_balance || 0))
            : 0;
        const effectiveOpeningType = (l.has_anchor_lob ? l.fy_ob_type : l.opening_balance_type) || 'DR';
        const effectiveDate = l.fy_eff_date || l.starting_from || l.opening_balance_date || ctx.financialYear?.start_date || null;
        const ledgerVals = valuationsByLedger.get(String(l.ledger_id)) || [];
        const latestVal = ledgerVals.length > 0 ? ledgerVals[ledgerVals.length - 1] : null;
        const priorPeriodVal = ctx.effFromDate
            ? [...ledgerVals].reverse().find((v) => v.valuation_date < ctx.effFromDate) || null
            : null;
        const priorFyVal = fyStart
            ? [...ledgerVals].reverse().find((v) => v.valuation_date < fyStart) || null
            : null;

        const enriched = {
            ...l,
            is_reserved: isReserved,
            group_info: gInfo,
            effective_nature: isReserved ? 'LIABILITY' : (gInfo?.effective_nature || gInfo?.nature || 'ASSET'),
            is_equity_classification: Boolean(gInfo?.is_equity_classification || isReserved),
            effective_affects_gross_profit: Boolean(gInfo?.effective_affects_gross_profit),
            predefined_ancestor_codes: gInfo?.predefined_ancestor_codes || [],
            capabilities: gInfo?.capabilities || {},
            primary_group_id: isReserved ? null : (gInfo?.primary_group_id || l.group_id),
            primary_group_name: isReserved ? 'Primary' : (gInfo?.primary_group_name || l.parent_name || 'Primary'),
            primary_group_code: isReserved ? 'PRIMARY' : (gInfo?.primary_group_code || l.parent_code || 'PRIMARY'),
            effective_opening_balance: effectiveOpeningBal,
            effective_opening_type: effectiveOpeningType,
            effective_date: effectiveDate,
            tally_effective_date: toTallyDate(effectiveDate),
            closing_valuations: ledgerVals,
            latest_closing_valuation: latestVal,
            prior_period_valuation: priorPeriodVal,
            prior_fy_valuation: priorFyVal
        };

        allLedgersEnriched.push(enriched);
        if (!isReserved) {
            exportLedgers.push(enriched);
        }
    }

    const activeDataset = {
        company: ctx.company,
        branch: ctx.branch,
        resolvedBranchId: ctx.resolvedBranchId,
        financialYear: ctx.financialYear,
        fromDate: ctx.effFromDate,
        toDate: ctx.effToDate,
        explicitFromDate: ctx.explicitFromDate,
        explicitToDate: ctx.explicitToDate,
        moduleType: normalizedModule,
        contextMode,
        exportsMasters,
        exportsTransactions,
        includeOpeningBalances: incOpenings,
        includeClosingValuations: incValuations,
        rawGroups: rawGroupsRes.rows,
        rawGroupById,
        hierarchyGroups,
        hierarchyById,
        exportGroups: exportsMasters ? rawGroupsRes.rows : [],
        exportLedgers: exportsMasters ? exportLedgers : [],
        allLedgers: allLedgersEnriched,
        exportValuations: exportsMasters ? valuationsAll : [],
        allValuations: valuationsAll,
        exportProducts: exportsMasters ? productsRes.rows : [],
        integratedInventory: {
            raw_materials: round2(rawMatStockRes.rows[0]?.val || 0),
            finished_goods: round2(fgProductStockRes.rows[0]?.val || 0)
        },
        exportVouchers: exportsTransactions ? voucherRows : [],
        allWindowVouchers: voucherRows,
        billsByLine,
        priorByLedger,
        preFyNominalByLedger,
        companyContextFlags: ctxFlags
    };

    activeDataset.snapshot_hash = computeExportSnapshotHash(activeDataset);
    return activeDataset;
};

/**
 * Deterministic SHA-256 fingerprint over the exact objects & amounts in this export scope.
 */
export const computeExportSnapshotHash = (dataset) => {
    const canonical = {
        company_id: Number(dataset.company.company_id),
        branch_id: dataset.resolvedBranchId,
        financial_year_id: dataset.financialYear ? Number(dataset.financialYear.financial_year_id) : null,
        from_date: dataset.fromDate,
        to_date: dataset.toDate,
        module_type: dataset.moduleType,
        include_opening_balances: dataset.includeOpeningBalances,
        include_closing_valuations: dataset.includeClosingValuations,
        groups: dataset.exportGroups.map((g) => [
            Number(g.group_id), g.parent_group_id ? Number(g.parent_group_id) : null, g.group_name, g.nature, g.updated_at ? new Date(g.updated_at).toISOString() : null
        ]),
        ledgers: dataset.exportLedgers.map((l) => [
            Number(l.ledger_id), l.group_id ? Number(l.group_id) : null, l.ledger_name, Number(l.effective_opening_balance).toFixed(4), l.effective_opening_type, l.effective_date, l.updated_at ? new Date(l.updated_at).toISOString() : null, l.lob_updated_at ? new Date(l.lob_updated_at).toISOString() : null
        ]),
        valuations: dataset.exportValuations.map((v) => [
            Number(v.valuation_id), Number(v.ledger_id), v.valuation_date, Number(v.amount).toFixed(4), v.balance_type, v.updated_at ? new Date(v.updated_at).toISOString() : null
        ]),
        products: dataset.exportProducts.map((p) => [
            Number(p.product_id), p.product_name, Number(p.selling_price || 0).toFixed(2), p.updated_at ? new Date(p.updated_at).toISOString() : null
        ]),
        vouchers: dataset.exportVouchers.map((v) => [
            Number(v.voucher_id), v.voucher_number, v.voucher_date, v.tally_eff_date, v.updated_at ? new Date(v.updated_at).toISOString() : null,
            (v.lines || []).map((ln) => [Number(ln.line_id), Number(ln.ledger_id), Number(ln.debit_amount || 0).toFixed(4), Number(ln.credit_amount || 0).toFixed(4)])
        ])
    };
    return crypto.createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
};

/**
 * Stage 3: Master XML Preview + Primary Group -> Subgroup -> Ledger Drill-down Tree.
 */
const buildMasterPreview = (dataset) => {
    const groups = dataset.exportGroups;
    const ledgers = dataset.exportLedgers;
    const valuations = dataset.exportValuations;

    let primaryCount = 0;
    let subgroupCount = 0;
    const nodeById = new Map();

    for (const g of groups) {
        const isPrimary = g.parent_group_id === null;
        if (isPrimary) primaryCount += 1;
        else subgroupCount += 1;
        nodeById.set(String(g.group_id), {
            group_id: g.group_id,
            group_name: g.group_name,
            group_code: g.group_code,
            parent_group_id: g.parent_group_id,
            nature: dataset.hierarchyById.get(String(g.group_id))?.effective_nature || g.nature,
            is_primary: isPrimary,
            subgroups: [],
            ledgers: [],
            opening_debit: 0,
            opening_credit: 0,
            closing_valuation_total: 0
        });
    }

    let ledgersWithOpening = 0;
    let ledgersWithoutOpening = 0;
    let totalOpeningDebit = 0;
    let totalOpeningCredit = 0;
    let openingStockValue = 0;
    let closingStockValue = 0;
    const valuationDatesSet = new Set();

    for (const v of valuations) {
        if (v.valuation_date) valuationDatesSet.add(v.valuation_date);
    }

    const ledgerRows = ledgers.map((l) => {
        const opBal = round2(l.effective_opening_balance || 0);
        const opType = l.effective_opening_type || 'DR';
        if (Math.abs(opBal) > 0.001) {
            ledgersWithOpening += 1;
            if (opType === 'DR') totalOpeningDebit += opBal;
            else totalOpeningCredit += opBal;
        } else {
            ledgersWithoutOpening += 1;
        }

        const isStockLedger = Boolean(l.capabilities?.is_stock) ||
            (l.predefined_ancestor_codes || []).includes('STOCK_IN_HAND') ||
            ['GRP-STOCK', 'STOCK_IN_HAND'].includes(l.group_info?.group_code);

        if (isStockLedger) {
            const signedOp = opType === 'CR' ? -opBal : opBal;
            if (l.prior_period_valuation) {
                const pv = Number(l.prior_period_valuation.amount || 0);
                openingStockValue += l.prior_period_valuation.balance_type === 'CR' ? -pv : pv;
            } else {
                openingStockValue += signedOp;
            }
            if (l.latest_closing_valuation) {
                const cv = Number(l.latest_closing_valuation.amount || 0);
                closingStockValue += l.latest_closing_valuation.balance_type === 'CR' ? -cv : cv;
            }
        }

        const latestCv = l.latest_closing_valuation;
        const cvAmount = latestCv ? round2(latestCv.amount) : null;
        const cvType = latestCv ? latestCv.balance_type : null;

        const row = {
            ledger_id: l.ledger_id,
            ledger_name: l.ledger_name,
            ledger_code: l.ledger_code,
            group_id: l.group_id,
            parent_group: l.parent_name || 'Primary',
            primary_group: l.primary_group_name || 'Primary',
            nature: l.effective_nature,
            opening_balance: opBal.toFixed(2),
            opening_balance_type: opType,
            effective_date: l.effective_date,
            closing_valuation: cvAmount !== null ? cvAmount.toFixed(2) : null,
            closing_valuation_type: cvType,
            closing_valuation_date: latestCv?.valuation_date || null,
            valuations_count: (l.closing_valuations || []).length,
            valuations: (l.closing_valuations || []).map((val) => ({
                valuation_date: val.valuation_date,
                valuation_type: val.valuation_type,
                amount: round2(val.amount).toFixed(2),
                balance_type: val.balance_type
            })),
            guid: l.tally_guid || null,
            is_stock_ledger: isStockLedger
        };

        const gNode = l.group_id ? nodeById.get(String(l.group_id)) : null;
        if (gNode) {
            gNode.ledgers.push(row);
            if (opType === 'DR') gNode.opening_debit = round2(gNode.opening_debit + opBal);
            else gNode.opening_credit = round2(gNode.opening_credit + opBal);
            if (cvAmount !== null) {
                gNode.closing_valuation_total = round2(gNode.closing_valuation_total + (cvType === 'CR' ? -cvAmount : cvAmount));
            }
        }
        return row;
    });

    totalOpeningDebit = round2(totalOpeningDebit);
    totalOpeningCredit = round2(totalOpeningCredit);
    const openingDiffSigned = round2(totalOpeningDebit - totalOpeningCredit);

    // Assemble hierarchy tree and roll up child group opening totals upward
    const roots = [];
    for (const node of nodeById.values()) {
        if (node.parent_group_id && nodeById.has(String(node.parent_group_id))) {
            nodeById.get(String(node.parent_group_id)).subgroups.push(node);
        } else {
            roots.push(node);
        }
    }

    const rollUpTreeNode = (node) => {
        let dr = node.opening_debit;
        let cr = node.opening_credit;
        let cv = node.closing_valuation_total;
        let ledgerTotalCount = node.ledgers.length;
        for (const sub of node.subgroups) {
            rollUpTreeNode(sub);
            dr += sub.total_opening_debit;
            cr += sub.total_opening_credit;
            cv += sub.total_closing_valuation;
            ledgerTotalCount += sub.total_ledgers_recursive;
        }
        node.total_opening_debit = round2(dr);
        node.total_opening_credit = round2(cr);
        node.total_closing_valuation = round2(cv);
        node.total_ledgers_recursive = ledgerTotalCount;
        node.subgroups.sort((a, b) => a.group_name.localeCompare(b.group_name));
    };
    roots.forEach(rollUpTreeNode);
    roots.sort((a, b) => a.group_name.localeCompare(b.group_name));

    const openingStockFinal = round2(openingStockValue);
    const closingStockFinal = round2(closingStockValue);

    return {
        included_in_export: dataset.exportsMasters,
        total_groups: groups.length,
        primary_groups_count: primaryCount,
        subgroups_count: subgroupCount,
        total_ledgers: ledgers.length,
        stock_items_count: dataset.exportProducts.length,
        ledgers_with_opening: ledgersWithOpening,
        ledgers_without_opening: ledgersWithoutOpening,
        total_opening_debit: totalOpeningDebit.toFixed(2),
        total_opening_credit: totalOpeningCredit.toFixed(2),
        opening_balance_difference: Math.abs(openingDiffSigned).toFixed(2),
        opening_balance_difference_signed: openingDiffSigned.toFixed(2),
        opening_difference_side: openingDiffSigned === 0 ? 'BALANCED' : (openingDiffSigned > 0 ? 'DR' : 'CR'),
        opening_stock_value: openingStockFinal.toFixed(2),
        closing_stock_value: closingStockFinal.toFixed(2),
        applicable_valuation_dates: Array.from(valuationDatesSet).sort(),
        closing_valuations_count: valuations.length,
        ledgers: ledgerRows,
        hierarchy_tree: roots
    };
};

/**
 * Stage 4: Transaction XML Preview + Voucher Type -> Voucher -> Ledger Entries Drill-down.
 */
const buildTransactionPreview = (dataset) => {
    const vouchers = dataset.exportVouchers;
    let totalEntries = 0;
    let totalDebit = 0;
    let totalCredit = 0;
    let minDate = null;
    let maxDate = null;

    const byTypeMap = new Map();
    const formattedVouchers = [];

    for (const v of vouchers) {
        const lines = (v.lines || []).map((ln) => {
            const dr = round2(ln.debit_amount || 0);
            const cr = round2(ln.credit_amount || 0);
            return {
                line_id: ln.line_id,
                ledger_id: ln.ledger_id,
                ledger_name: ln.ledger_name || 'Unknown Ledger',
                debit_amount: dr.toFixed(2),
                credit_amount: cr.toFixed(2),
                dr_cr: dr >= cr ? 'DR' : 'CR'
            };
        });

        const vDebit = round2(lines.reduce((s, l) => s + parseFloat(l.debit_amount), 0));
        const vCredit = round2(lines.reduce((s, l) => s + parseFloat(l.credit_amount), 0));
        totalEntries += lines.length;
        totalDebit = round2(totalDebit + vDebit);
        totalCredit = round2(totalCredit + vCredit);

        if (v.voucher_date) {
            if (!minDate || v.voucher_date < minDate) minDate = v.voucher_date;
            if (!maxDate || v.voucher_date > maxDate) maxDate = v.voucher_date;
        }

        const vItem = {
            voucher_id: v.voucher_id,
            voucher_number: v.voucher_number,
            voucher_date: v.voucher_date,
            effective_date: v.effective_date || v.voucher_date,
            voucher_type: v.voucher_type_name || 'Journal',
            voucher_type_code: v.voucher_type_code,
            base_category: v.base_category || 'OTHER',
            reference_number: v.reference_number || null,
            narration: v.narration || '',
            guid: v.tally_guid || null,
            total_debit: vDebit.toFixed(2),
            total_credit: vCredit.toFixed(2),
            difference: Math.abs(round2(vDebit - vCredit)).toFixed(2),
            is_balanced: Math.abs(round2(vDebit - vCredit)) <= 0.01,
            entries_count: lines.length,
            entries: lines
        };
        formattedVouchers.push(vItem);

        const typeKey = vItem.voucher_type;
        if (!byTypeMap.has(typeKey)) {
            byTypeMap.set(typeKey, {
                voucher_type: typeKey,
                base_category: vItem.base_category,
                count: 0,
                entries_count: 0,
                total_debit: 0,
                total_credit: 0,
                vouchers: []
            });
        }
        const bucket = byTypeMap.get(typeKey);
        bucket.count += 1;
        bucket.entries_count += lines.length;
        bucket.total_debit = round2(bucket.total_debit + vDebit);
        bucket.total_credit = round2(bucket.total_credit + vCredit);
        bucket.vouchers.push(vItem);
    }

    const voucherTypeBreakdown = Array.from(byTypeMap.values())
        .map((b) => ({
            ...b,
            total_debit: b.total_debit.toFixed(2),
            total_credit: b.total_credit.toFixed(2)
        }))
        .sort((a, b) => b.count - a.count || a.voucher_type.localeCompare(b.voucher_type));

    const diff = Math.abs(round2(totalDebit - totalCredit));

    return {
        included_in_export: dataset.exportsTransactions,
        total_vouchers: vouchers.length,
        total_entries: totalEntries,
        total_debit: totalDebit.toFixed(2),
        total_credit: totalCredit.toFixed(2),
        debit_credit_difference: diff.toFixed(2),
        is_balanced: diff <= 0.01,
        date_range: {
            requested_from_date: dataset.fromDate,
            requested_to_date: dataset.toDate,
            actual_min_date: minDate,
            actual_max_date: maxDate
        },
        voucher_type_breakdown: voucherTypeBreakdown,
        vouchers: formattedVouchers
    };
};

/**
 * Stages 5 & 6: Contextual Financial Reports (TB, P&L, Balance Sheet, Day Book)
 * and Ledger-by-Ledger Master vs Transaction Reconciliation.
 * Strictly separates Master-only, Transaction-only, and Combined contexts.
 */
const buildContextFinancialReports = (dataset, txPreview) => {
    const contextMode = dataset.contextMode; // 'MASTER_ONLY' | 'TRANSACTION_ONLY' | 'COMBINED'
    const fyStart = dataset.financialYear?.start_date || null;
    const includeMasterOpening = contextMode === 'MASTER_ONLY' || contextMode === 'COMBINED';
    const includeTxMovements = contextMode === 'TRANSACTION_ONLY' || contextMode === 'COMBINED';
    const includeClosingStock = contextMode === 'MASTER_ONLY' || contextMode === 'COMBINED';

    // Aggregate selected transaction DR/CR per ledger_id directly from exportVouchers (or allWindowVouchers)
    const periodTxByLedger = new Map();
    if (includeTxMovements) {
        for (const v of dataset.exportVouchers) {
            for (const ln of (v.lines || [])) {
                const lid = String(ln.ledger_id);
                if (!periodTxByLedger.has(lid)) periodTxByLedger.set(lid, { debit: 0, credit: 0 });
                const rec = periodTxByLedger.get(lid);
                rec.debit += Number(ln.debit_amount || 0);
                rec.credit += Number(ln.credit_amount || 0);
            }
        }
    }

    // Track referenced ledgers for Transaction-only dependency warnings
    const referencedLedgerIds = new Set();
    for (const v of dataset.exportVouchers) {
        for (const ln of (v.lines || [])) {
            if (ln.ledger_id) referencedLedgerIds.add(String(ln.ledger_id));
        }
    }

    const ledgerSummaries = [];
    const missingMasterDeps = [];
    let openingDepsCount = 0;

    // Group accumulator map (populated ONLY AFTER individual closing balances are computed)
    const groupAccum = new Map();
    for (const g of dataset.hierarchyGroups) {
        groupAccum.set(String(g.group_id), {
            group_id: g.group_id,
            group_name: g.group_name,
            group_code: g.group_code,
            parent_group_id: g.parent_group_id,
            hierarchy_path: g.hierarchy_path,
            effective_nature: g.effective_nature,
            primary_group_name: g.primary_group_name,
            opening_debit: 0,
            opening_credit: 0,
            period_debit: 0,
            period_credit: 0,
            closing_debit: 0,
            closing_credit: 0
        });
    }

    // Dynamic multi-FY carry-forward normalization for COMBINED reports (forecast / full-context)
    const ctxFlags = dataset.companyContextFlags || {};
    const carryForwardActive = Boolean(contextMode === 'COMBINED' && includeMasterOpening && fyStart);
    const companyHasPriorPeriod = Boolean(
        carryForwardActive && fyStart && (
            ctxFlags.has_prior_fy ||
            ctxFlags.has_prior_vouchers ||
            ctxFlags.has_prior_valuations ||
            (ctxFlags.latest_lob_fy_start && ctxFlags.latest_lob_fy_start < fyStart)
        )
    );
    const isRequestedFyExplicitSnapshot = Boolean(
        carryForwardActive && fyStart && ctxFlags.latest_lob_fy_start && ctxFlags.latest_lob_fy_start === fyStart
    );

    let preFyNomVouchersNet = 0;
    let preFyNomResetNet = 0;
    let preFyStockAdjNet = 0;
    const preparedLedgers = [];

    for (const l of dataset.allLedgers) {
        const lid = String(l.ledger_id);
        const tx = periodTxByLedger.get(lid) || { debit: 0, credit: 0 };
        const isReferenced = referencedLedgerIds.has(lid);
        const rawAnchorBal = Number(l.effective_opening_balance || 0);
        const rawAnchorType = l.effective_opening_type || 'DR';
        const rawAnchorSigned = (rawAnchorType === 'CR' ? -1 : 1) * Math.abs(rawAnchorBal);
        const isNominal = !l.is_reserved && ['INCOME', 'EXPENSE'].includes(l.effective_nature);
        const isStockLedger = !l.is_reserved && (
            Boolean(l.capabilities?.is_stock) ||
            (l.predefined_ancestor_codes || []).includes('STOCK_IN_HAND') ||
            ['GRP-STOCK', 'STOCK_IN_HAND'].includes(l.group_info?.group_code)
        );
        const priorRec = contextMode === 'COMBINED' ? (dataset.priorByLedger.get(lid) || null) : null;
        const preFyRec = dataset.preFyNominalByLedger.get(lid);
        const preFyDr = (contextMode === 'COMBINED' && fyStart && preFyRec) ? Number(preFyRec.pre_dr || 0) : 0;
        const preFyCr = (contextMode === 'COMBINED' && fyStart && preFyRec) ? Number(preFyRec.pre_cr || 0) : 0;

        let effectiveBaseOpBal = rawAnchorBal;
        let effectiveBaseOpType = rawAnchorType;
        let nominalWasReset = false;
        let appliedPriorStockVal = false;
        const ledgerAnchorBeforeFy = Boolean((l.lob_fy_start && fyStart && l.lob_fy_start < fyStart) || companyHasPriorPeriod);

        if (carryForwardActive && isNominal && !l.has_fy_opening_override && ledgerAnchorBeforeFy) {
            effectiveBaseOpBal = 0;
            nominalWasReset = true;
        }
        if (carryForwardActive && isNominal && !l.has_fy_opening_override && companyHasPriorPeriod && !isRequestedFyExplicitSnapshot) {
            preFyNomVouchersNet = round2(preFyNomVouchersNet + (preFyCr - preFyDr));
            const anchorBelongsBeforeTarget = Boolean(
                (l.lob_fy_start && l.lob_fy_start < fyStart) ||
                (!l.lob_fy_start && (!ctxFlags.latest_lob_fy_start || ctxFlags.latest_lob_fy_start < fyStart))
            );
            if (nominalWasReset && anchorBelongsBeforeTarget && Math.abs(rawAnchorSigned) > 0.0001) {
                preFyNomResetNet = round2(preFyNomResetNet - rawAnchorSigned);
            }
        }

        const rawStockBookAtFyStart = round2(rawAnchorSigned + preFyDr - preFyCr);
        if (
            carryForwardActive &&
            isStockLedger &&
            !l.has_fy_opening_override &&
            l.prior_fy_valuation &&
            (!l.lob_fy_start || l.prior_fy_valuation.valuation_date >= l.lob_fy_start)
        ) {
            const pfv = Number(l.prior_fy_valuation.amount || 0);
            const valSigned = l.prior_fy_valuation.balance_type === 'CR' ? -pfv : pfv;
            effectiveBaseOpBal = Math.abs(valSigned);
            effectiveBaseOpType = valSigned < 0 ? 'CR' : 'DR';
            appliedPriorStockVal = true;
            if (!isRequestedFyExplicitSnapshot) {
                preFyStockAdjNet = round2(preFyStockAdjNet + (valSigned - rawStockBookAtFyStart));
            }
        }

        const hasOp = Math.abs(effectiveBaseOpBal) > 0.001;
        const useFyScopedPrior = Boolean(l.has_fy_opening_override) || Boolean(appliedPriorStockVal) || (isNominal && Boolean(fyStart));
        const priorDr = priorRec ? Number(useFyScopedPrior ? priorRec.fy_prior_dr : priorRec.all_prior_dr) : 0;
        const priorCr = priorRec ? Number(useFyScopedPrior ? priorRec.fy_prior_cr : priorRec.all_prior_cr) : 0;

        preparedLedgers.push({
            l, tx, isReferenced, hasOp, isNominal, isStockLedger,
            effectiveBaseOpBal, effectiveBaseOpType, rawStockBookAtFyStart,
            priorDr, priorCr, preFyDr, preFyCr
        });
    }

    const totalPriorFyUnclosedProfit = (carryForwardActive && companyHasPriorPeriod && !isRequestedFyExplicitSnapshot)
        ? round2(preFyNomVouchersNet + preFyNomResetNet + preFyStockAdjNet)
        : 0;
    let targetReservedPrep = null;
    for (const item of preparedLedgers) {
        if (item.l.is_reserved) {
            targetReservedPrep = item;
            break;
        }
    }
    const priorProfitAppliedToReserved = Boolean(targetReservedPrep && Math.abs(totalPriorFyUnclosedProfit) > 0.001);

    for (const item of preparedLedgers) {
        const { l, tx, isReferenced, priorDr, priorCr, preFyDr, preFyCr } = item;
        let baseOpBal = item.effectiveBaseOpBal;
        let baseOpType = item.effectiveBaseOpType;

        if (targetReservedPrep && item === targetReservedPrep && Math.abs(totalPriorFyUnclosedProfit) > 0.001 && !l.has_fy_opening_override) {
            const existingSigned = (baseOpType === 'CR' ? -1 : 1) * Math.abs(baseOpBal);
            const combinedSigned = round2(existingSigned - totalPriorFyUnclosedProfit);
            baseOpBal = Math.abs(combinedSigned);
            baseOpType = combinedSigned <= 0 ? 'CR' : 'DR';
        }
        const hasOp = Math.abs(baseOpBal) > 0.001;

        if (l.is_reserved && !hasOp && priorDr === 0 && priorCr === 0 && tx.debit === 0 && tx.credit === 0) {
            continue;
        }
        if (contextMode === 'TRANSACTION_ONLY' && !isReferenced) {
            continue;
        }
        if (contextMode === 'TRANSACTION_ONLY' && isReferenced && Math.abs(Number(l.effective_opening_balance || 0)) > 0.001) {
            openingDepsCount += 1;
        }

        const computed = computeSignedLedgerBalance({
            openingBalance: includeMasterOpening ? baseOpBal : 0,
            openingBalanceType: baseOpType,
            priorDebit: contextMode === 'COMBINED' ? priorDr : 0,
            priorCredit: contextMode === 'COMBINED' ? priorCr : 0,
            periodDebit: tx.debit,
            periodCredit: tx.credit,
            effectiveNature: l.effective_nature,
            capabilities: l.capabilities,
            isReservedSystemAccount: Boolean(l.is_reserved)
        });

        const latestCv = includeClosingStock ? l.latest_closing_valuation : null;

        const ledgerItem = {
            ...l,
            raw_stock_book_at_fy_start: item.rawStockBookAtFyStart,
            opening_debit: computed.opening_debit,
            opening_credit: computed.opening_credit,
            prior_debit: round2(priorDr),
            prior_credit: round2(priorCr),
            period_debit: round2(tx.debit),
            period_credit: round2(tx.credit),
            closing_debit: computed.closing_debit,
            closing_credit: computed.closing_credit,
            signed_opening: computed.signed_opening,
            signed_closing: computed.signed_closing,
            closing_balance: computed.closing_balance,
            closing_balance_type: computed.closing_balance_type,
            prior_fy_nominal_dr: round2(preFyDr),
            prior_fy_nominal_cr: round2(preFyCr),
            closing_valuation_amount: latestCv ? round2(latestCv.amount) : null,
            closing_valuation_type: latestCv ? latestCv.balance_type : null,
            closing_valuation_date: latestCv ? latestCv.valuation_date : null
        };
        ledgerSummaries.push(ledgerItem);

        // Aggregate ledger balances into direct group FIRST, then propagate upward
        if (l.group_id && groupAccum.has(String(l.group_id))) {
            const gNode = groupAccum.get(String(l.group_id));
            gNode.opening_debit += computed.opening_debit;
            gNode.opening_credit += computed.opening_credit;
            gNode.period_debit += round2(tx.debit);
            gNode.period_credit += round2(tx.credit);
            gNode.closing_debit += computed.closing_debit;
            gNode.closing_credit += computed.closing_credit;
        }
    }

    // Check for any line whose ledger wasn't loaded (orphan/missing master)
    const loadedIds = new Set(ledgerSummaries.map((l) => String(l.ledger_id)));
    for (const v of dataset.exportVouchers) {
        for (const ln of (v.lines || [])) {
            if (!ln.ledger_id || !loadedIds.has(String(ln.ledger_id))) {
                missingMasterDeps.push({
                    voucher_number: v.voucher_number,
                    ledger_id: ln.ledger_id,
                    ledger_name: ln.ledger_name || 'Missing Ledger'
                });
            }
        }
    }

    // Aggregate Trial Balance totals from individual ledger closing balances
    let tbOpeningDr = 0;
    let tbOpeningCr = 0;
    let tbPeriodDr = 0;
    let tbPeriodCr = 0;
    let tbClosingDr = 0;
    let tbClosingCr = 0;

    const tbRows = [];
    for (const l of ledgerSummaries) {
        tbOpeningDr += l.opening_debit;
        tbOpeningCr += l.opening_credit;
        tbPeriodDr += l.period_debit;
        tbPeriodCr += l.period_credit;
        tbClosingDr += l.closing_debit;
        tbClosingCr += l.closing_credit;

        if (l.opening_debit !== 0 || l.opening_credit !== 0 || l.period_debit !== 0 || l.period_credit !== 0 || l.closing_debit !== 0 || l.closing_credit !== 0) {
            tbRows.push({
                ledger_id: l.ledger_id,
                ledger_name: l.ledger_name,
                ledger_code: l.ledger_code,
                group_id: l.group_id,
                group_name: l.parent_name || 'Primary',
                primary_group: l.primary_group_name,
                nature: l.effective_nature,
                opening_debit: l.opening_debit.toFixed(2),
                opening_credit: l.opening_credit.toFixed(2),
                period_debit: l.period_debit.toFixed(2),
                period_credit: l.period_credit.toFixed(2),
                closing_debit: l.closing_debit.toFixed(2),
                closing_credit: l.closing_credit.toFixed(2),
                closing_balance: l.closing_balance.toFixed(2),
                closing_balance_type: l.closing_balance_type
            });
        }
    }

    // Roll up group tree balances bottom-up
    const rolledGroupMap = new Map();
    for (const [gid, g] of groupAccum.entries()) {
        rolledGroupMap.set(gid, { ...g, direct_closing_debit: g.closing_debit, direct_closing_credit: g.closing_credit });
    }
    const orderedGroups = [...dataset.hierarchyGroups].sort((a, b) => (b.depth || 0) - (a.depth || 0));
    for (const g of orderedGroups) {
        if (g.parent_group_id && rolledGroupMap.has(String(g.parent_group_id)) && rolledGroupMap.has(String(g.group_id))) {
            const child = rolledGroupMap.get(String(g.group_id));
            const parent = rolledGroupMap.get(String(g.parent_group_id));
            parent.opening_debit += child.opening_debit;
            parent.opening_credit += child.opening_credit;
            parent.period_debit += child.period_debit;
            parent.period_credit += child.period_credit;
            parent.closing_debit += child.closing_debit;
            parent.closing_credit += child.closing_credit;
        }
    }

    const groupSummary = Array.from(rolledGroupMap.values())
        .map((g) => ({
            ...g,
            opening_debit: round2(g.opening_debit).toFixed(2),
            opening_credit: round2(g.opening_credit).toFixed(2),
            period_debit: round2(g.period_debit).toFixed(2),
            period_credit: round2(g.period_credit).toFixed(2),
            closing_debit: round2(g.closing_debit).toFixed(2),
            closing_credit: round2(g.closing_credit).toFixed(2)
        }))
        .filter((g) =>
            parseFloat(g.opening_debit) !== 0 ||
            parseFloat(g.opening_credit) !== 0 ||
            parseFloat(g.period_debit) !== 0 ||
            parseFloat(g.period_credit) !== 0 ||
            parseFloat(g.closing_debit) !== 0 ||
            parseFloat(g.closing_credit) !== 0
        );

    const tbOpeningDiff = round2(tbOpeningDr - tbOpeningCr);
    const tbClosingDiff = round2(tbClosingDr - tbClosingCr);

    const trialBalance = {
        context_mode: contextMode,
        is_partial_context: contextMode !== 'COMBINED',
        context_note: contextMode === 'MASTER_ONLY'
            ? 'Master-Only Trial Balance: shows opening balances from exported masters (0 voucher movement).'
            : (contextMode === 'TRANSACTION_ONLY'
                ? 'Transaction-Only Trial Balance: shows selected voucher movements only (opening balances excluded).'
                : 'Combined Reconciled Trial Balance: Master openings + prior FY activity + exported voucher movements.'),
        group_summary: groupSummary,
        rows: tbRows,
        totals: {
            total_opening_debit: round2(tbOpeningDr).toFixed(2),
            total_opening_credit: round2(tbOpeningCr).toFixed(2),
            opening_difference: Math.abs(tbOpeningDiff).toFixed(2),
            opening_difference_signed: tbOpeningDiff.toFixed(2),
            opening_balances_excluded: !includeMasterOpening,
            total_period_debit: round2(tbPeriodDr).toFixed(2),
            total_period_credit: round2(tbPeriodCr).toFixed(2),
            total_debit: round2(tbClosingDr).toFixed(2),
            total_credit: round2(tbClosingCr).toFixed(2),
            difference: Math.abs(tbClosingDiff).toFixed(2),
            difference_signed: tbClosingDiff.toFixed(2),
            is_balanced: Math.abs(tbClosingDiff) < 0.05
        }
    };

    // Stock valuation summary within selected context
    const stockLedgers = ledgerSummaries.filter((l) =>
        Boolean(l.capabilities?.is_stock) ||
        (l.predefined_ancestor_codes || []).includes('STOCK_IN_HAND') ||
        ['GRP-STOCK', 'STOCK_IN_HAND'].includes(l.group_info?.group_code)
    );
    let openingStock = 0;
    let closingStock = 0;
    let fyEntryStock = 0;
    let baseOpeningStock = 0;
    let manualValuationsTotal = 0;
    let perpetualStockTotal = 0;
    const closingStockLedgers = [];
    const missingValuationLedgers = [];
    const explicitZeroLedgers = [];

    const rawInvVal = contextMode === 'TRANSACTION_ONLY' ? 0 : dataset.integratedInventory.raw_materials;
    const fgInvVal = contextMode === 'TRANSACTION_ONLY' ? 0 : dataset.integratedInventory.finished_goods;
    const integratedStockTotal = round2(rawInvVal + fgInvVal);
    if (rawInvVal !== 0) {
        closingStockLedgers.push({ ledger_id: 'rm-stock', ledger_name: 'Raw Material Inventory', source_type: 'INTEGRATED_INVENTORY', amount: rawInvVal.toFixed(2) });
    }
    if (fgInvVal !== 0) {
        closingStockLedgers.push({ ledger_id: 'fg-stock', ledger_name: 'Finished Goods Inventory', source_type: 'INTEGRATED_INVENTORY', amount: fgInvVal.toFixed(2) });
    }

    for (const l of stockLedgers) {
        const lCurrentOpen = includeMasterOpening ? l.signed_opening : 0;
        const lRawBookOpen = includeMasterOpening ? (l.raw_stock_book_at_fy_start ?? lCurrentOpen) : 0;
        baseOpeningStock += lRawBookOpen;

        if (includeMasterOpening && l.prior_fy_valuation && !l.has_fy_opening_override) {
            const fv = Number(l.prior_fy_valuation.amount || 0);
            fyEntryStock += l.prior_fy_valuation.balance_type === 'CR' ? -fv : fv;
        } else {
            fyEntryStock += lRawBookOpen;
        }

        if (includeMasterOpening && l.prior_period_valuation && !l.has_fy_opening_override) {
            const pv = Number(l.prior_period_valuation.amount || 0);
            openingStock += pv === 0 ? 0 : (l.prior_period_valuation.balance_type === 'CR' ? -pv : pv);
        } else {
            openingStock += lCurrentOpen;
        }

        if (includeClosingStock && l.latest_closing_valuation) {
            const cv = round2(l.latest_closing_valuation.amount || 0);
            const signedCv = l.latest_closing_valuation.balance_type === 'CR' ? -cv : cv;
            manualValuationsTotal += signedCv;
            if (cv === 0) {
                explicitZeroLedgers.push({
                    ledger_id: l.ledger_id,
                    ledger_name: l.ledger_name,
                    valuation_date: l.latest_closing_valuation.valuation_date
                });
            }
            closingStockLedgers.push({
                ledger_id: l.ledger_id,
                ledger_name: l.ledger_name,
                valuation_date: l.latest_closing_valuation.valuation_date,
                source_type: 'MANUAL_STOCK_VALUATION',
                is_explicit_zero: cv === 0,
                amount: signedCv.toFixed(2)
            });
        } else if (l.ledger_code === 'LED-STOCK-RAW' || l.ledger_code === 'LED-STOCK-FG') {
            continue;
        } else if (l.period_debit !== 0 || l.period_credit !== 0 || l.prior_debit !== 0 || l.prior_credit !== 0) {
            const bookStock = round2(l.signed_closing || 0);
            perpetualStockTotal += bookStock;
            if (bookStock !== 0) {
                closingStockLedgers.push({
                    ledger_id: l.ledger_id,
                    ledger_name: l.ledger_name,
                    source_type: 'PERPETUAL_LEDGER_BALANCE',
                    amount: bookStock.toFixed(2)
                });
            }
        } else {
            missingValuationLedgers.push({
                ledger_id: l.ledger_id,
                ledger_name: l.ledger_name,
                opening_balance: round2(lCurrentOpen).toFixed(2)
            });
        }
    }

    openingStock = round2(openingStock);
    baseOpeningStock = round2(baseOpeningStock);
    fyEntryStock = round2(fyEntryStock);
    closingStock = round2(integratedStockTotal + manualValuationsTotal + perpetualStockTotal);
    const priorFyStockAdjustment = round2(fyEntryStock - baseOpeningStock);

    // Profit & Loss Account (Stage 5 B)
    const includeNominalOpening = includeMasterOpening && (!fyStart || !dataset.fromDate || dataset.fromDate <= fyStart);
    let totalSales = 0;
    let totalDirectIncomes = 0;
    let totalIndirectIncomes = 0;
    let totalPurchases = 0;
    let totalDirectExpenses = 0;
    let totalIndirectExpenses = 0;
    const salesLedgers = [];
    const directIncomeLedgers = [];
    const purchaseLedgers = [];
    const directExpenseLedgers = [];
    const indirectIncomeLedgers = [];
    const indirectExpenseLedgers = [];

    let cumulativeNomIncome = 0;
    let cumulativeNomExpense = 0;
    let priorFyNominalNet = 0;

    for (const l of ledgerSummaries) {
        if (!['INCOME', 'EXPENSE'].includes(l.effective_nature)) continue;
        const ancestors = l.predefined_ancestor_codes || [];

        const priorFyDr = l.prior_fy_nominal_dr || 0;
        const priorFyCr = l.prior_fy_nominal_cr || 0;
        if (l.effective_nature === 'INCOME') priorFyNominalNet += (priorFyCr - priorFyDr);
        else priorFyNominalNet -= (priorFyDr - priorFyCr);

        const baseOpDr = includeNominalOpening ? (l.opening_debit - l.opening_credit) : 0;
        const cumulativeSigned = (l.closing_debit - l.closing_credit);
        const totalPeriodOnlyDr = (l.period_debit - l.period_credit) + (l.prior_debit - l.prior_credit) + baseOpDr;

        if (l.effective_nature === 'INCOME') {
            cumulativeNomIncome += -cumulativeSigned;
            const netIncome = round2(-(includeTxMovements ? totalPeriodOnlyDr : baseOpDr));
            if (netIncome === 0) continue;
            if (ancestors.includes('SALES_ACCOUNTS') || l.group_code === 'GRP-SALES') {
                totalSales += netIncome;
                salesLedgers.push({ ledger_id: l.ledger_id, ledger_name: l.ledger_name, amount: netIncome.toFixed(2) });
            } else if (l.effective_affects_gross_profit || ancestors.includes('DIRECT_INCOMES')) {
                totalDirectIncomes += netIncome;
                directIncomeLedgers.push({ ledger_id: l.ledger_id, ledger_name: l.ledger_name, amount: netIncome.toFixed(2) });
            } else {
                totalIndirectIncomes += netIncome;
                indirectIncomeLedgers.push({ ledger_id: l.ledger_id, ledger_name: l.ledger_name, amount: netIncome.toFixed(2) });
            }
        } else {
            cumulativeNomExpense += cumulativeSigned;
            const netExpense = round2(includeTxMovements ? totalPeriodOnlyDr : baseOpDr);
            if (netExpense === 0) continue;
            if (ancestors.includes('PURCHASE_ACCOUNTS') || l.group_code === 'GRP-PURCHASE') {
                totalPurchases += netExpense;
                purchaseLedgers.push({ ledger_id: l.ledger_id, ledger_name: l.ledger_name, amount: netExpense.toFixed(2) });
            } else if (l.effective_affects_gross_profit || ancestors.includes('DIRECT_EXPENSES')) {
                totalDirectExpenses += netExpense;
                directExpenseLedgers.push({ ledger_id: l.ledger_id, ledger_name: l.ledger_name, amount: netExpense.toFixed(2) });
            } else {
                totalIndirectExpenses += netExpense;
                indirectExpenseLedgers.push({ ledger_id: l.ledger_id, ledger_name: l.ledger_name, amount: netExpense.toFixed(2) });
            }
        }
    }

    totalSales = round2(totalSales);
    totalDirectIncomes = round2(totalDirectIncomes);
    totalPurchases = round2(totalPurchases);
    totalDirectExpenses = round2(totalDirectExpenses);
    totalIndirectIncomes = round2(totalIndirectIncomes);
    totalIndirectExpenses = round2(totalIndirectExpenses);

    const cogs = round2(openingStock + totalPurchases + totalDirectExpenses - closingStock);
    const tradingCredit = round2(totalSales + totalDirectIncomes + closingStock);
    const tradingDebit = round2(openingStock + totalPurchases + totalDirectExpenses);
    const grossProfit = round2(tradingCredit - tradingDebit);
    const netProfit = round2(grossProfit + totalIndirectIncomes - totalIndirectExpenses);

    const profitAndLoss = {
        context_mode: contextMode,
        is_partial_context: contextMode !== 'COMBINED',
        context_note: contextMode === 'MASTER_ONLY'
            ? 'Master-Only P&L Preview: reflects master opening stock and exported closing valuations (no sales/purchase vouchers included).'
            : (contextMode === 'TRANSACTION_ONLY'
                ? 'Transaction-Only P&L Preview: reflects movement from selected vouchers only (opening/closing stock excluded).'
                : 'Combined Reconciled Trading & Profit & Loss Account.'),
        sales_accounts: { total: totalSales.toFixed(2), ledgers: salesLedgers },
        direct_incomes: { total: totalDirectIncomes.toFixed(2), ledgers: directIncomeLedgers },
        opening_stock: openingStock.toFixed(2),
        purchase_accounts: { total: totalPurchases.toFixed(2), ledgers: purchaseLedgers },
        direct_expenses: { total: totalDirectExpenses.toFixed(2), ledgers: directExpenseLedgers },
        closing_stock: {
            total: closingStock.toFixed(2),
            manual_valuations: round2(manualValuationsTotal).toFixed(2),
            integrated_inventory: integratedStockTotal.toFixed(2),
            perpetual_ledger_stock: round2(perpetualStockTotal).toFixed(2),
            ledgers: closingStockLedgers,
            missing_valuation_ledgers: missingValuationLedgers,
            explicit_zero_ledgers: explicitZeroLedgers
        },
        cost_of_goods_sold: cogs.toFixed(2),
        gross_profit: grossProfit.toFixed(2),
        is_gross_profit: grossProfit >= 0,
        indirect_incomes: { total: totalIndirectIncomes.toFixed(2), ledgers: indirectIncomeLedgers },
        indirect_expenses: { total: totalIndirectExpenses.toFixed(2), ledgers: indirectExpenseLedgers },
        net_profit: netProfit.toFixed(2),
        is_net_profit: netProfit >= 0
    };

    // Balance Sheet (Stage 5 C — strictly un-plugged real totals!)
    const bsAssets = {
        fixed_assets: { total: 0, ledgers: [] },
        inventory: { total: closingStock, ledgers: closingStockLedgers },
        investments: { total: 0, ledgers: [] },
        sundry_debtors: { total: 0, ledgers: [] },
        bank_and_cash: { total: 0, ledgers: [] },
        other_current_assets: { total: 0, ledgers: [] }
    };
    const bsLiabilities = {
        capital_and_reserves: { total: 0, ledgers: [] },
        loans_and_borrowings: { total: 0, ledgers: [] },
        sundry_creditors: { total: 0, ledgers: [] },
        duties_and_taxes: { total: 0, ledgers: [] },
        other_liabilities: { total: 0, ledgers: [] }
    };

    for (const l of ledgerSummaries) {
        if (l.is_reserved) {
            const netResCr = round2(l.closing_credit - l.closing_debit);
            if (Math.abs(netResCr) > 0.001) {
                bsLiabilities.capital_and_reserves.total += netResCr;
                bsLiabilities.capital_and_reserves.ledgers.push({
                    ledger_id: l.ledger_id,
                    ledger_name: l.ledger_name,
                    group_name: l.parent_name || 'Primary',
                    amount: netResCr.toFixed(2),
                    classification: 'RETAINED_PNL'
                });
            }
            continue;
        }
        if (['INCOME', 'EXPENSE'].includes(l.effective_nature)) continue;
        if (
            l.capabilities?.is_stock ||
            (l.predefined_ancestor_codes || []).includes('STOCK_IN_HAND') ||
            ['GRP-STOCK', 'STOCK_IN_HAND'].includes(l.group_info?.group_code)
        ) {
            continue; // Inventory handled explicitly by closingStock valuation
        }

        const ancestors = l.predefined_ancestor_codes || [];
        const netDr = round2(l.closing_debit - l.closing_credit);
        const netCr = round2(l.closing_credit - l.closing_debit);
        if (netDr === 0 && netCr === 0) continue;

        const pushAsset = (bucket, amt) => {
            bucket.total += amt;
            bucket.ledgers.push({ ledger_id: l.ledger_id, ledger_name: l.ledger_name, group_name: l.parent_name, amount: amt.toFixed(2) });
        };
        const pushLiab = (bucket, amt) => {
            bucket.total += amt;
            bucket.ledgers.push({ ledger_id: l.ledger_id, ledger_name: l.ledger_name, group_name: l.parent_name, amount: amt.toFixed(2) });
        };

        if (ancestors.includes('CAPITAL_ACCOUNT') || ancestors.includes('RESERVES_SURPLUS') || l.is_equity_classification || l.effective_nature === 'EQUITY') {
            pushLiab(bsLiabilities.capital_and_reserves, netCr);
        } else if (ancestors.includes('BANK_OD')) {
            if (netCr >= 0) pushLiab(bsLiabilities.loans_and_borrowings, netCr);
            else pushAsset(bsAssets.bank_and_cash, netDr);
        } else if (ancestors.includes('LOANS_LIABILITY') || ancestors.includes('SECURED_LOANS') || ancestors.includes('UNSECURED_LOANS') || l.group_code === 'GRP-LOAN') {
            if (netCr >= 0) pushLiab(bsLiabilities.loans_and_borrowings, netCr);
            else pushAsset(bsAssets.other_current_assets, netDr);
        } else if (ancestors.includes('SUNDRY_CREDITORS') || l.group_code === 'GRP-CREDITORS') {
            if (netCr >= 0) pushLiab(bsLiabilities.sundry_creditors, netCr);
            else pushAsset(bsAssets.other_current_assets, netDr);
        } else if (ancestors.includes('DUTIES_TAXES') || l.group_code === 'GRP-TAXES') {
            if (netCr >= 0) pushLiab(bsLiabilities.duties_and_taxes, netCr);
            else pushAsset(bsAssets.other_current_assets, netDr);
        } else if (ancestors.includes('FIXED_ASSETS') || l.group_code === 'GRP-FA') {
            if (netDr >= 0) pushAsset(bsAssets.fixed_assets, netDr);
            else pushLiab(bsLiabilities.other_liabilities, netCr);
        } else if (ancestors.includes('INVESTMENTS') || l.group_code === 'GRP-INV') {
            if (netDr >= 0) pushAsset(bsAssets.investments, netDr);
            else pushLiab(bsLiabilities.other_liabilities, netCr);
        } else if (ancestors.includes('SUNDRY_DEBTORS') || l.group_code === 'GRP-DEBTORS') {
            if (netDr >= 0) pushAsset(bsAssets.sundry_debtors, netDr);
            else pushLiab(bsLiabilities.other_liabilities, netCr);
        } else if (ancestors.includes('CASH_IN_HAND') || ancestors.includes('BANK_ACCOUNTS') || l.group_code === 'GRP-CASH' || l.group_code === 'GRP-BANK') {
            if (netDr >= 0) pushAsset(bsAssets.bank_and_cash, netDr);
            else pushLiab(bsLiabilities.loans_and_borrowings, netCr);
        } else if (l.effective_nature === 'ASSET') {
            if (netDr >= 0) pushAsset(bsAssets.other_current_assets, netDr);
            else pushLiab(bsLiabilities.other_liabilities, netCr);
        } else {
            if (netCr >= 0) pushLiab(bsLiabilities.other_liabilities, netCr);
            else pushAsset(bsAssets.other_current_assets, netDr);
        }
    }

    // Current period P&L and retained prior-period P&L without duplicating either
    const currentYearBsPnl = round2((cumulativeNomIncome - cumulativeNomExpense) + (closingStock - fyEntryStock));
    const retainedPriorPnl = priorProfitAppliedToReserved
        ? 0
        : (carryForwardActive ? totalPriorFyUnclosedProfit : round2(priorFyNominalNet + priorFyStockAdjustment));
    if (contextMode === 'COMBINED' && !priorProfitAppliedToReserved && Math.abs(retainedPriorPnl) > 0.001) {
        bsLiabilities.capital_and_reserves.total += retainedPriorPnl;
        bsLiabilities.capital_and_reserves.ledgers.push({
            ledger_id: 'retained-prior-pnl',
            ledger_name: 'Retained Prior-Period Profit & Loss',
            group_name: 'Reserves & Surplus',
            amount: retainedPriorPnl.toFixed(2)
        });
    }

    const effectiveBsProfit = contextMode === 'MASTER_ONLY'
        ? round2(closingStock - baseOpeningStock + round2(cumulativeNomIncome - cumulativeNomExpense))
        : (contextMode === 'TRANSACTION_ONLY'
            ? netProfit
            : currentYearBsPnl);

    const totalAssets = round2(
        bsAssets.fixed_assets.total +
        bsAssets.inventory.total +
        bsAssets.investments.total +
        bsAssets.sundry_debtors.total +
        bsAssets.bank_and_cash.total +
        bsAssets.other_current_assets.total
    );

    const totalEquityAndLiabilities = round2(
        bsLiabilities.capital_and_reserves.total +
        effectiveBsProfit +
        bsLiabilities.loans_and_borrowings.total +
        bsLiabilities.sundry_creditors.total +
        bsLiabilities.duties_and_taxes.total +
        bsLiabilities.other_liabilities.total
    );

    // Note: No artificial 'Diff in Opening Balances' plug is injected here!
    const bsDifference = round2(totalAssets - totalEquityAndLiabilities);

    const serializeBucket = (b) => ({ total: round2(b.total).toFixed(2), ledgers: b.ledgers });

    const balanceSheet = {
        context_mode: contextMode,
        is_partial_context: contextMode !== 'COMBINED',
        context_note: contextMode === 'MASTER_ONLY'
            ? 'Master-Only Balance Sheet: reflects opening asset/liability positions and exported closing stock valuations.'
            : (contextMode === 'TRANSACTION_ONLY'
                ? 'Transaction-Only Position Delta: reflects balance sheet movements from selected vouchers only (not a complete company Balance Sheet).'
                : 'Combined Reconciled Balance Sheet (unadjusted real totals; no artificial balancing plugs).'),
        assets: {
            fixed_assets: serializeBucket(bsAssets.fixed_assets),
            inventory: serializeBucket(bsAssets.inventory),
            investments: serializeBucket(bsAssets.investments),
            sundry_debtors: serializeBucket(bsAssets.sundry_debtors),
            bank_and_cash: serializeBucket(bsAssets.bank_and_cash),
            other_current_assets: serializeBucket(bsAssets.other_current_assets)
        },
        equity_and_liabilities: {
            capital_and_reserves: serializeBucket(bsLiabilities.capital_and_reserves),
            current_year_profit_loss: {
                total: effectiveBsProfit.toFixed(2),
                is_profit: effectiveBsProfit >= 0
            },
            loans_and_borrowings: serializeBucket(bsLiabilities.loans_and_borrowings),
            sundry_creditors: serializeBucket(bsLiabilities.sundry_creditors),
            duties_and_taxes: serializeBucket(bsLiabilities.duties_and_taxes),
            other_liabilities: serializeBucket(bsLiabilities.other_liabilities)
        },
        total_assets: totalAssets.toFixed(2),
        total_equity_and_liabilities: totalEquityAndLiabilities.toFixed(2),
        difference: bsDifference.toFixed(2),
        abs_difference: Math.abs(bsDifference).toFixed(2),
        is_balanced: Math.abs(bsDifference) < 0.05
    };

    // Stage 6: Ledger-by-Ledger Master vs Transaction Reconciliation
    const reconciliationRows = ledgerSummaries.map((l) => ({
        ledger_id: l.ledger_id,
        ledger_name: l.ledger_name,
        group_name: l.parent_name || 'Primary',
        primary_group: l.primary_group_name || 'Primary',
        nature: l.effective_nature,
        opening_debit: l.opening_debit.toFixed(2),
        opening_credit: l.opening_credit.toFixed(2),
        prior_debit: l.prior_debit.toFixed(2),
        prior_credit: l.prior_credit.toFixed(2),
        tx_debit: l.period_debit.toFixed(2),
        tx_credit: l.period_credit.toFixed(2),
        closing_debit: l.closing_debit.toFixed(2),
        closing_credit: l.closing_credit.toFixed(2),
        closing_balance: l.closing_balance.toFixed(2),
        closing_balance_type: l.closing_balance_type,
        closing_stock_valuation: l.closing_valuation_amount !== null ? l.closing_valuation_amount.toFixed(2) : null,
        closing_stock_type: l.closing_valuation_type,
        closing_stock_date: l.closing_valuation_date
    }));

    const reconciliation = {
        context_mode: contextMode,
        ledger_rows: reconciliationRows,
        group_rows: groupSummary,
        dependencies: {
            requires_existing_masters: contextMode === 'TRANSACTION_ONLY',
            required_ledgers_count: referencedLedgerIds.size,
            ledgers_with_openings_count: openingDepsCount,
            missing_master_ledgers: missingMasterDeps,
            note: contextMode === 'TRANSACTION_ONLY'
                ? `Transaction XML references ${referencedLedgerIds.size} ledger(s)${openingDepsCount > 0 ? ` (${openingDepsCount} carry opening balances in existing masters)` : ''}. Target Tally company must already have these Master Ledgers before importing Transaction XML.`
                : 'Self-contained export context.'
        }
    };

    const dayBook = {
        context_mode: contextMode,
        included_in_export: dataset.exportsTransactions,
        count: txPreview.total_vouchers,
        total_debit: txPreview.total_debit,
        total_credit: txPreview.total_credit,
        vouchers: txPreview.vouchers
    };

    return {
        trial_balance: trialBalance,
        profit_and_loss: profitAndLoss,
        balance_sheet: balanceSheet,
        day_book: dayBook,
        reconciliation
    };
};

/**
 * Stage 7: Comprehensive Pre-Export Accounting & Integrity Validation.
 */
const validateExportDataset = (dataset, masterPreview, txPreview, reports) => {
    const passed = [];
    const warnings = [];
    const errors = [];
    const dependencies = [];
    const discrepancies = [];

    // 1. Company & Branch Isolation
    const crossCompanyItems = [
        ...dataset.exportGroups.filter((g) => Number(g.company_id) !== Number(dataset.company.company_id)),
        ...dataset.exportLedgers.filter((l) => Number(l.company_id) !== Number(dataset.company.company_id)),
        ...dataset.exportVouchers.filter((v) => Number(v.company_id) !== Number(dataset.company.company_id))
    ];
    const crossBranchItems = dataset.resolvedBranchId
        ? [
            ...dataset.exportLedgers.filter((l) => l.branch_id !== null && Number(l.branch_id) !== dataset.resolvedBranchId),
            ...dataset.exportVouchers.filter((v) => v.branch_id !== null && Number(v.branch_id) !== dataset.resolvedBranchId)
        ]
        : [];
    if (crossCompanyItems.length > 0 || crossBranchItems.length > 0) {
        errors.push({
            code: 'TENANT_ISOLATION_VIOLATION',
            title: 'Cross-Tenant Record Leakage Detected',
            message: `Found ${crossCompanyItems.length} cross-company and ${crossBranchItems.length} cross-branch records in export set.`
        });
    } else {
        passed.push({
            code: 'TENANT_ISOLATION_OK',
            title: 'Company & Branch Isolation Verified',
            message: `All exported objects strictly scoped to ${dataset.company.company_name}${dataset.branch ? ` / ${dataset.branch.branch_name}` : ''}.`
        });
    }

    // 2. Empty Export Guard
    if (dataset.moduleType === 'MASTER_DATA' && masterPreview.total_ledgers === 0 && masterPreview.total_groups === 0) {
        errors.push({ code: 'EMPTY_MASTER_EXPORT', title: 'No Masters to Export', message: 'No active account groups or ledgers found in the selected company/branch.' });
    } else if (dataset.moduleType === 'DAY_BOOK' && txPreview.total_vouchers === 0) {
        errors.push({ code: 'EMPTY_TRANSACTION_EXPORT', title: 'No Vouchers in Selected Date Range', message: 'No posted vouchers match the selected branch, financial year, and date range.' });
    } else if (dataset.moduleType === 'COMBINED' && masterPreview.total_ledgers === 0 && txPreview.total_vouchers === 0) {
        errors.push({ code: 'EMPTY_COMBINED_EXPORT', title: 'No Accounting Data Found', message: 'Neither masters nor posted vouchers exist for this export selection.' });
    }

    // 3. Date Range & Financial Year Validation
    if (dataset.fromDate && dataset.toDate && dataset.fromDate > dataset.toDate) {
        errors.push({ code: 'INVALID_DATE_RANGE', title: 'Invalid Date Range', message: `From date (${dataset.fromDate}) is after To date (${dataset.toDate}).` });
    } else {
        passed.push({
            code: 'DATE_RANGE_OK',
            title: 'Date Range & Period Mapping Verified',
            message: `Export window: ${dataset.fromDate || 'Beginning'} to ${dataset.toDate || 'Latest'}${dataset.financialYear ? ` (${dataset.financialYear.year_label})` : ''}.`
        });
    }

    if (dataset.financialYear) {
        if ((dataset.fromDate && dataset.fromDate < dataset.financialYear.start_date) || (dataset.toDate && dataset.toDate > dataset.financialYear.end_date)) {
            warnings.push({
                code: 'OUTSIDE_FY_BOUNDS',
                title: 'Date Range Extends Outside Selected Financial Year',
                message: `Selected dates (${dataset.fromDate}..${dataset.toDate}) extend beyond ${dataset.financialYear.year_label} (${dataset.financialYear.start_date}..${dataset.financialYear.end_date}).`
            });
        }
        if (dataset.exportsTransactions && dataset.fromDate && dataset.fromDate > dataset.financialYear.start_date && dataset.contextMode === 'COMBINED') {
            warnings.push({
                code: 'PARTIAL_YEAR_WINDOW',
                title: 'Partial Financial Year Export Selected',
                message: `From date (${dataset.fromDate}) starts after FY beginning (${dataset.financialYear.start_date}). Trial Balance & Balance Sheet include pre-window FY movements separately in Reconciliation.`
            });
        }
    }

    // 4. Master Hierarchy Integrity (cycles + orphan parent + ledger without group)
    if (dataset.exportsMasters) {
        const orphanParents = [];
        const circularGroups = [];
        const idSet = dataset.rawGroupById;
        for (const g of dataset.exportGroups) {
            if (g.parent_group_id && !idSet.has(String(g.parent_group_id))) {
                orphanParents.push(g.group_name);
            }
            const seen = new Set([String(g.group_id)]);
            let curr = g.parent_group_id;
            while (curr) {
                if (seen.has(String(curr))) {
                    circularGroups.push(g.group_name);
                    break;
                }
                seen.add(String(curr));
                curr = idSet.get(String(curr))?.parent_group_id || null;
            }
        }
        const orphanLedgers = dataset.exportLedgers.filter((l) => !l.group_id || !idSet.has(String(l.group_id)));

        // Duplicate ledger name check in export scope
        const ledgerNameCounts = new Map();
        for (const l of dataset.exportLedgers) {
            const k = `${l.branch_id || 0}::${String(l.ledger_name || '').trim().toLowerCase()}`;
            ledgerNameCounts.set(k, (ledgerNameCounts.get(k) || 0) + 1);
        }
        const dupLedgers = Array.from(ledgerNameCounts.entries()).filter(([, c]) => c > 1);

        if (circularGroups.length > 0 || orphanParents.length > 0 || orphanLedgers.length > 0 || dupLedgers.length > 0) {
            errors.push({
                code: 'MASTER_HIERARCHY_CORRUPT',
                title: 'Master Hierarchy Integrity Failure',
                message: `Circular groups: ${circularGroups.length}, Missing parent groups: ${orphanParents.length}, Orphan ledgers: ${orphanLedgers.length}, Duplicate ledger names: ${dupLedgers.length}.`
            });
        } else {
            passed.push({
                code: 'MASTER_HIERARCHY_OK',
                title: 'Master Hierarchy Integrity Passed',
                message: `${dataset.exportGroups.length} groups (${masterPreview.primary_groups_count} primary, ${masterPreview.subgroups_count} subgroups) and ${dataset.exportLedgers.length} ledgers verified without cycles or orphans.`
            });
        }

        // Opening balance check
        const opDiffAbs = parseFloat(masterPreview.opening_balance_difference || 0);
        if (!dataset.includeOpeningBalances) {
            warnings.push({
                code: 'OPENINGS_EXCLUDED',
                title: 'Opening Balances Excluded by Export Setting',
                message: 'Ledgers will export with 0.00 opening balance as requested.'
            });
        } else if (opDiffAbs >= 0.05) {
            discrepancies.push({
                type: 'OPENING_BALANCE_DIFFERENCE',
                severity: 'WARNING',
                opening_debit: masterPreview.total_opening_debit,
                opening_credit: masterPreview.total_opening_credit,
                difference: masterPreview.opening_balance_difference,
                side: masterPreview.opening_difference_side,
                message: `Opening Debit (${masterPreview.total_opening_debit}) and Opening Credit (${masterPreview.total_opening_credit}) differ by ${masterPreview.opening_balance_difference} (${masterPreview.opening_difference_side}).`
            });
            warnings.push({
                code: 'OPENING_BALANCE_MISMATCH',
                title: 'Opening Balances Out of Balance',
                message: `Opening balance DR/CR difference of ${masterPreview.opening_balance_difference} (${masterPreview.opening_difference_side}) exists in master ledgers.`
            });
        } else {
            passed.push({
                code: 'OPENING_BALANCES_BALANCED',
                title: 'Opening Balances Reconciled',
                message: `Total Opening DR (${masterPreview.total_opening_debit}) equals Opening CR (${masterPreview.total_opening_credit}).`
            });
        }

        // Closing stock valuation checks
        if (!dataset.includeClosingValuations) {
            warnings.push({
                code: 'CLOSING_VALUATIONS_EXCLUDED',
                title: 'Closing Stock Valuations Excluded by Export Setting',
                message: 'Dated <LEDGERCLOSINGVALUES.LIST> tags will not be written to XML.'
            });
        } else if (reports.profit_and_loss.closing_stock.missing_valuation_ledgers.length > 0) {
            warnings.push({
                code: 'MISSING_STOCK_VALUATION',
                title: 'Stock Ledgers Missing Dated Closing Valuation',
                message: `${reports.profit_and_loss.closing_stock.missing_valuation_ledgers.length} Stock-in-Hand ledger(s) have no valuation record as of ${dataset.toDate || 'export date'}. Missing valuations are NOT treated as explicit zero.`
            });
        } else {
            passed.push({
                code: 'STOCK_VALUATION_OK',
                title: 'Closing Stock Valuations Verified',
                message: `${masterPreview.closing_valuations_count} dated stock valuation record(s) verified across ${masterPreview.applicable_valuation_dates.length} date(s).`
            });
        }
    }

    // 5. Transaction Validation (ledger refs, voucher balancing, duplicate voucher_number)
    if (dataset.exportsTransactions) {
        const unbalancedVouchers = txPreview.vouchers.filter((v) => !v.is_balanced || v.entries_count < 2);
        const missingLedgerLines = reports.reconciliation.dependencies.missing_master_ledgers || [];

        const vNumKeys = new Map();
        for (const v of dataset.exportVouchers) {
            const k = `${v.branch_id || 0}::${v.financial_year_id || 0}::${v.voucher_type_id}::${v.voucher_number}`;
            vNumKeys.set(k, (vNumKeys.get(k) || 0) + 1);
        }
        const dupVouchers = Array.from(vNumKeys.entries()).filter(([, c]) => c > 1);

        if (unbalancedVouchers.length > 0) {
            errors.push({
                code: 'UNBALANCED_VOUCHERS',
                title: 'Unbalanced or Incomplete Vouchers Detected',
                message: `${unbalancedVouchers.length} voucher(s) fail DR == CR balance or lack 2 accounting lines (first: ${unbalancedVouchers[0].voucher_number}).`
            });
        }
        if (missingLedgerLines.length > 0) {
            errors.push({
                code: 'MISSING_VOUCHER_LEDGER_REF',
                title: 'Voucher References Inactive or Missing Ledgers',
                message: `${missingLedgerLines.length} voucher line(s) reference ledgers missing from active branch masters.`
            });
        }
        if (dupVouchers.length > 0) {
            errors.push({
                code: 'DUPLICATE_VOUCHER_KEYS',
                title: 'Duplicate Voucher Numbers Found',
                message: `${dupVouchers.length} duplicate voucher key(s) detected inside the same branch, FY, and voucher type.`
            });
        }
        if (unbalancedVouchers.length === 0 && missingLedgerLines.length === 0 && dupVouchers.length === 0 && txPreview.total_vouchers > 0) {
            passed.push({
                code: 'VOUCHERS_BALANCED_OK',
                title: 'Voucher Balancing & Ledger References Passed',
                message: `${txPreview.total_vouchers} vouchers (${txPreview.total_entries} entries) strictly balanced: DR ${txPreview.total_debit} == CR ${txPreview.total_credit}.`
            });
        }

        if (dataset.contextMode === 'TRANSACTION_ONLY') {
            dependencies.push({
                code: 'MASTER_LEDGER_DEPENDENCY',
                required_ledgers_count: reports.reconciliation.dependencies.required_ledgers_count,
                ledgers_with_openings_count: reports.reconciliation.dependencies.ledgers_with_openings_count,
                message: reports.reconciliation.dependencies.note
            });
        }
    }

    // 6. Trial Balance & Balance Sheet Equation Verification (Combined Context)
    if (dataset.contextMode === 'COMBINED' && (masterPreview.total_ledgers > 0 || txPreview.total_vouchers > 0)) {
        const opDiffSigned = parseFloat(reports.trial_balance.totals.opening_difference_signed || 0);
        const tbClosingDiffSigned = parseFloat(reports.trial_balance.totals.difference_signed || 0);
        const bsDiffSigned = parseFloat(reports.balance_sheet.difference || 0);

        // Unexplained Trial Balance discrepancy beyond known Opening DR/CR delta
        const tbUnexplained = Math.abs(round2(tbClosingDiffSigned - opDiffSigned));
        // Expected real BS signed diff when Opening DR > CR: Liabilities missing CR or Assets inflated DR -> totalAssets - totalLiab === opDiffSigned
        const bsUnexplained = Math.abs(round2(bsDiffSigned - opDiffSigned));

        if (tbUnexplained >= 0.05) {
            discrepancies.push({
                type: 'TRIAL_BALANCE_MOVEMENT_MISMATCH',
                severity: 'ERROR',
                difference: tbUnexplained.toFixed(2),
                message: `Trial Balance closing difference (${tbClosingDiffSigned.toFixed(2)}) does not reconcile with opening difference (${opDiffSigned.toFixed(2)}) by ${tbUnexplained.toFixed(2)}.`
            });
            errors.push({
                code: 'TRIAL_BALANCE_RECONCILIATION_FAILED',
                title: 'Trial Balance Reconciliation Failed',
                message: `Unexplained Trial Balance discrepancy of ${tbUnexplained.toFixed(2)}.`
            });
        } else {
            passed.push({
                code: 'TRIAL_BALANCE_RECONCILED',
                title: 'Trial Balance Movements Reconciled',
                message: `Closing Trial Balance DR (${reports.trial_balance.totals.total_debit}) vs CR (${reports.trial_balance.totals.total_credit}) reconciles cleanly.`
            });
        }

        if (bsUnexplained >= 0.05) {
            discrepancies.push({
                type: 'BALANCE_SHEET_EQUATION_MISMATCH',
                severity: 'ERROR',
                difference: bsUnexplained.toFixed(2),
                message: `Balance Sheet Assets (${reports.balance_sheet.total_assets}) vs Equity & Liabilities (${reports.balance_sheet.total_equity_and_liabilities}) have an unexplained discrepancy of ${bsUnexplained.toFixed(2)}.`
            });
            errors.push({
                code: 'BALANCE_SHEET_RECONCILIATION_FAILED',
                title: 'Balance Sheet Equation Failed',
                message: `Balance Sheet differs unexpectedly by ${bsUnexplained.toFixed(2)} after P&L integration.`
            });
        } else {
            passed.push({
                code: 'BALANCE_SHEET_RECONCILED',
                title: 'Balance Sheet & P&L Reconciled',
                message: `Assets (${reports.balance_sheet.total_assets}) and Equity+Liabilities (${reports.balance_sheet.total_equity_and_liabilities}) reconcile cleanly with Net Profit ${reports.profit_and_loss.net_profit}.`
            });
        }
    }

    const status = errors.length > 0
        ? 'FAILED'
        : (warnings.length > 0 ? 'PASSED_WITH_WARNINGS' : 'PASSED');

    return {
        status,
        can_export: errors.length === 0,
        passed_count: passed.length,
        warning_count: warnings.length,
        error_count: errors.length,
        passed,
        warnings,
        errors,
        dependencies,
        discrepancies
    };
};

/**
 * Full Export Preview Orchestrator (POST /api/accounting/tally-imports/export-preview).
 */
export const previewTallyXmlExport = async (db, companyId, options = {}) => {
    const dataset = await extractTallyExportDataset(db, companyId, options);
    const masterPreview = buildMasterPreview(dataset);
    const transactionPreview = buildTransactionPreview(dataset);
    const reports = buildContextFinancialReports(dataset, transactionPreview);
    const validation = validateExportDataset(dataset, masterPreview, transactionPreview, reports);

    return {
        preview_generated_at: new Date().toISOString(),
        snapshot_hash: dataset.snapshot_hash,
        selection: {
            company_id: Number(dataset.company.company_id),
            company_name: dataset.company.company_name,
            branch_id: dataset.resolvedBranchId,
            branch_name: dataset.branch?.branch_name || 'All Authorized Branches',
            financial_year_id: dataset.financialYear ? Number(dataset.financialYear.financial_year_id) : null,
            financial_year_label: dataset.financialYear?.year_label || 'Custom / Unbounded',
            from_date: dataset.fromDate,
            to_date: dataset.toDate,
            module_type: dataset.moduleType,
            context_mode: dataset.contextMode,
            include_opening_balances: dataset.includeOpeningBalances,
            include_closing_valuations: dataset.includeClosingValuations
        },
        summary: {
            exports_masters: dataset.exportsMasters,
            exports_transactions: dataset.exportsTransactions,
            can_export: validation.can_export,
            validation_status: validation.status,
            total_groups: masterPreview.total_groups,
            total_ledgers: masterPreview.total_ledgers,
            total_vouchers: transactionPreview.total_vouchers,
            total_opening_debit: masterPreview.total_opening_debit,
            total_opening_credit: masterPreview.total_opening_credit,
            opening_stock_value: masterPreview.opening_stock_value,
            closing_stock_value: masterPreview.closing_stock_value,
            total_transaction_debit: transactionPreview.total_debit,
            total_transaction_credit: transactionPreview.total_credit
        },
        master_preview: masterPreview,
        transaction_preview: transactionPreview,
        reports,
        validation
    };
};

/**
 * Persist validated export event in tally_xml_exports audit log.
 */
export const recordTallyXmlExport = async (db, {
    companyId,
    branchId = null,
    financialYearId = null,
    financialYearLabel = null,
    exportType,
    downloadTarget = 'SINGLE',
    fromDate = null,
    toDate = null,
    includeOpeningBalances = true,
    includeClosingValuations = true,
    masterCount = 0,
    masterBreakdown = {},
    voucherCount = 0,
    financialTotals = {},
    validationStatus = 'PASSED',
    validationSummary = {},
    snapshotHash,
    exportedBy = null,
    exportedByName = null
}) => {
    const res = await db.query(`
        INSERT INTO tally_xml_exports (
            company_id, branch_id, financial_year_id, financial_year_label,
            export_type, download_target, from_date, to_date,
            include_opening_balances, include_closing_valuations,
            master_count, master_breakdown, voucher_count,
            financial_totals, validation_status, validation_summary,
            snapshot_hash, exported_by, exported_by_name
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13,$14::jsonb,$15,$16::jsonb,$17,$18,$19)
        RETURNING *
    `, [
        Number(companyId),
        branchId ? Number(branchId) : null,
        financialYearId ? Number(financialYearId) : null,
        financialYearLabel || null,
        exportType,
        downloadTarget,
        fromDate || null,
        toDate || null,
        Boolean(includeOpeningBalances),
        Boolean(includeClosingValuations),
        Number(masterCount || 0),
        JSON.stringify(masterBreakdown || {}),
        Number(voucherCount || 0),
        JSON.stringify(financialTotals || {}),
        validationStatus,
        JSON.stringify(validationSummary || {}),
        snapshotHash,
        exportedBy ? Number(exportedBy) : null,
        exportedByName || null
    ]);
    return res.rows[0];
};

export const listTallyXmlExports = async (db, companyId, { branchId = null, limit = 30 } = {}) => {
    const resolvedBranchId = branchId ? Number(branchId) : null;
    const res = await db.query(`
        SELECT e.*,
               c.company_name,
               b.branch_name,
               fy.year_label
        FROM tally_xml_exports e
        JOIN companies c ON c.company_id = e.company_id
        LEFT JOIN branches b ON b.branch_id = e.branch_id
        LEFT JOIN financial_years fy ON fy.financial_year_id = e.financial_year_id
        WHERE e.company_id = $1
          AND ($2::BIGINT IS NULL OR e.branch_id = $2::BIGINT)
        ORDER BY e.created_at DESC, e.export_id DESC
        LIMIT $3
    `, [Number(companyId), resolvedBranchId, Math.min(Math.max(Number(limit) || 30, 1), 100)]);
    return res.rows;
};

/**
 * Compute full Present (Current DB) -> Added from XML -> Projected (Post-Import)
 * Trial Balance, Profit & Loss, and Balance Sheet for XML Import Preview.
 * Uses the exact same extractTallyExportDataset + buildContextFinancialReports engine as live reports & export preview.
 */
export const buildImportFinancialImpact = async (db, companyId, {
    branchId = null,
    fromDate = null,
    toDate = null,
    groupPreview = [],
    ledgerPreview = [],
    closingValuationPreview = [],
    voucherPreview = [],
    importGroups = true,
    importLedgers = true,
    importClosingValuations = true,
    importVouchers = true,
    updateExistingLedgerOpening = false,
    autoCreateMissingLedgers = false,
    allowClosedFy = false
} = {}) => {
    const resolvedBranchId = branchId ? Number(branchId) : null;

    // 1. Resolve target financial year / date window dynamically from XML dates or company active FY
    let reqFrom = toIsoDate(fromDate);
    let reqTo = toIsoDate(toDate);
    let targetFyId = null;

    const validVoucherDates = (voucherPreview || [])
        .filter((v) => !String(v.action || '').startsWith('SKIP_CANCELLED') && !String(v.action || '').startsWith('SKIP_OPTIONAL') && v.voucher_date)
        .map((v) => v.voucher_date)
        .sort();
    const validValDates = (closingValuationPreview || [])
        .filter((c) => c.valuation_date)
        .map((c) => c.valuation_date)
        .sort();

    if (!reqFrom && !reqTo) {
        const probeDate = validVoucherDates[validVoucherDates.length - 1] || validValDates[validValDates.length - 1] || null;
        if (probeDate) {
            const fyMatch = await db.query(
                `SELECT financial_year_id, year_label, TO_CHAR(start_date, 'YYYY-MM-DD') AS start_date, TO_CHAR(end_date, 'YYYY-MM-DD') AS end_date
                 FROM financial_years
                 WHERE company_id = $1 AND start_date <= $2::DATE AND end_date >= $2::DATE
                 ORDER BY is_current DESC, start_date DESC LIMIT 1`,
                [Number(companyId), probeDate]
            );
            if (fyMatch.rows.length > 0) {
                targetFyId = Number(fyMatch.rows[0].financial_year_id);
                reqFrom = fyMatch.rows[0].start_date;
                reqTo = fyMatch.rows[0].end_date;
            } else {
                // New fiscal year not yet in DB — infer Indian/standard Apr-Mar FY window from probeDate
                const [yStr, mStr] = probeDate.split('-');
                const yr = Number(yStr);
                const mo = Number(mStr);
                const startYr = mo >= 4 ? yr : yr - 1;
                reqFrom = `${startYr}-04-01`;
                reqTo = `${startYr + 1}-03-31`;
            }
        } else {
            const curFy = await db.query(
                `SELECT financial_year_id, TO_CHAR(start_date, 'YYYY-MM-DD') AS start_date, TO_CHAR(end_date, 'YYYY-MM-DD') AS end_date
                 FROM financial_years WHERE company_id = $1 ORDER BY is_current DESC, start_date DESC LIMIT 1`,
                [Number(companyId)]
            );
            if (curFy.rows.length > 0) {
                targetFyId = Number(curFy.rows[0].financial_year_id);
                reqFrom = curFy.rows[0].start_date;
                reqTo = curFy.rows[0].end_date;
            }
        }
    }

    // 2. Present Baseline from live DB
    const presentDataset = await extractTallyExportDataset(db, Number(companyId), {
        moduleType: 'COMBINED',
        branchId: resolvedBranchId,
        financialYearId: targetFyId,
        fromDate: reqFrom,
        toDate: reqTo,
        includeOpeningBalances: true,
        includeClosingValuations: true
    });
    const presentTxPreview = buildTransactionPreview(presentDataset);
    const presentReports = buildContextFinancialReports(presentDataset, presentTxPreview);

    // 3. Build In-Memory Projected Dataset (Present + Importable XML Deltas only)
    const projRawGroups = presentDataset.rawGroups.map((g) => ({ ...g }));
    const projHierarchyGroups = presentDataset.hierarchyGroups.map((g) => ({ ...g }));
    const projGroupById = new Map(projHierarchyGroups.map((g) => [String(g.group_id), g]));
    const projGroupByName = new Map(projHierarchyGroups.map((g) => [String(g.group_name || '').trim().toLowerCase(), g]));
    const projGroupByCode = new Map();
    for (const g of projHierarchyGroups) {
        if (g.group_code) projGroupByCode.set(String(g.group_code).toUpperCase(), g);
        if (g.system_group_code) projGroupByCode.set(String(g.system_group_code).toUpperCase(), g);
    }

    let syntheticGroupSeq = -10000;
    if (importGroups) {
        const pendingGroups = groupPreview.filter((g) => ['CREATE', 'CREATE_UNDER_FALLBACK'].includes(g.action));
        let guard = pendingGroups.length + 2;
        const remaining = [...pendingGroups];
        while (remaining.length > 0 && guard-- > 0) {
            for (let i = remaining.length - 1; i >= 0; i--) {
                const g = remaining[i];
                const gKey = String(g.group_name || '').trim().toLowerCase();
                if (!gKey || projGroupByName.has(gKey)) {
                    remaining.splice(i, 1);
                    continue;
                }
                const parentKey = String(g.resolved_parent_name || g.parent_name || '').trim().toLowerCase();
                const parentObj = parentKey ? projGroupByName.get(parentKey) : null;
                if (!parentObj && g.resolved_parent_id) {
                    const byPid = projGroupById.get(String(g.resolved_parent_id));
                    if (byPid) {
                        // Resolved by id
                    }
                }
                const resolvedParent = parentObj || (g.resolved_parent_id ? projGroupById.get(String(g.resolved_parent_id)) : null);
                if (!resolvedParent && guard > 1 && parentKey && remaining.some((x) => String(x.group_name || '').trim().toLowerCase() === parentKey)) {
                    continue; // Wait for parent created in earlier pass
                }

                const newId = syntheticGroupSeq--;
                const effNature = resolvedParent?.effective_nature || g.inferred_nature || 'ASSET';
                const newGrp = {
                    group_id: newId,
                    company_id: Number(companyId),
                    branch_id: resolvedBranchId,
                    parent_group_id: resolvedParent ? resolvedParent.group_id : null,
                    group_name: g.group_name,
                    group_code: `XML-GRP-${Math.abs(newId)}`,
                    system_group_code: null,
                    nature: effNature,
                    effective_nature: effNature,
                    is_equity_classification: Boolean(resolvedParent?.is_equity_classification || effNature === 'EQUITY'),
                    effective_affects_gross_profit: Boolean(g.affects_gross_profit || resolvedParent?.effective_affects_gross_profit),
                    predefined_ancestor_codes: resolvedParent?.predefined_ancestor_codes || [],
                    capabilities: resolvedParent?.capabilities || {},
                    primary_group_id: resolvedParent?.primary_group_id || newId,
                    primary_group_name: resolvedParent?.primary_group_name || g.group_name,
                    primary_group_code: resolvedParent?.primary_group_code || `XML-GRP-${Math.abs(newId)}`,
                    hierarchy_path: resolvedParent ? `${resolvedParent.hierarchy_path} > ${g.group_name}` : g.group_name,
                    depth: resolvedParent ? (resolvedParent.depth || 0) + 1 : 0,
                    is_active: true
                };
                projRawGroups.push(newGrp);
                projHierarchyGroups.push(newGrp);
                projGroupById.set(String(newId), newGrp);
                projGroupByName.set(gKey, newGrp);
                remaining.splice(i, 1);
            }
        }
    }

    const projAllLedgers = presentDataset.allLedgers.map((l) => ({
        ...l,
        closing_valuations: [...(l.closing_valuations || [])],
        predefined_ancestor_codes: [...(l.predefined_ancestor_codes || [])]
    }));
    const projLedgerById = new Map(projAllLedgers.map((l) => [String(l.ledger_id), l]));
    const projLedgerByName = new Map(projAllLedgers.map((l) => [String(l.ledger_name || '').trim().toLowerCase(), l]));

    const addedLedgerKeys = new Set();
    const updatedLedgerKeys = new Set();
    let ledgersCreated = 0;
    let ledgersUpdated = 0;
    let addedOpeningDr = 0;
    let addedOpeningCr = 0;
    let syntheticLedgerSeq = -20000;

    if (importLedgers) {
        for (const l of ledgerPreview) {
            const lKey = String(l.ledger_name || '').trim().toLowerCase();
            if (!lKey || ['SKIP_RESERVED', 'SKIP_PREDEFINED', 'EXISTS'].includes(l.action)) continue;

            if (l.action === 'CREATE' || l.action === 'CREATE_UNDER_FALLBACK') {
                if (projLedgerByName.has(lKey)) continue;
                const grpNameKey = String(l.parent_group_name || l.resolved_group_name || '').trim().toLowerCase();
                const grpObj = projGroupByName.get(grpNameKey) || projGroupById.get(String(l.resolved_group_id || '')) || null;
                const newLid = syntheticLedgerSeq--;
                const opAmt = round2(l.opening_balance || 0);
                const opType = l.opening_balance_type === 'CR' ? 'CR' : 'DR';
                if (opAmt > 0) {
                    if (opType === 'DR') addedOpeningDr += opAmt;
                    else addedOpeningCr += opAmt;
                }

                const newLed = {
                    ledger_id: newLid,
                    company_id: Number(companyId),
                    branch_id: resolvedBranchId,
                    group_id: grpObj?.group_id || null,
                    ledger_code: `XML-LED-${Math.abs(newLid)}`,
                    ledger_name: l.ledger_name,
                    parent_name: grpObj?.group_name || l.parent_group_name || 'Primary',
                    parent_code: grpObj?.group_code || null,
                    group_code: grpObj?.group_code || null,
                    is_reserved: false,
                    group_info: grpObj,
                    effective_nature: grpObj?.effective_nature || l.inferred_nature || 'ASSET',
                    is_equity_classification: Boolean(grpObj?.is_equity_classification),
                    effective_affects_gross_profit: Boolean(grpObj?.effective_affects_gross_profit),
                    predefined_ancestor_codes: grpObj?.predefined_ancestor_codes || [],
                    capabilities: grpObj?.capabilities || {},
                    primary_group_id: grpObj?.primary_group_id || grpObj?.group_id || null,
                    primary_group_name: grpObj?.primary_group_name || grpObj?.group_name || 'Primary',
                    primary_group_code: grpObj?.primary_group_code || 'PRIMARY',
                    effective_opening_balance: opAmt,
                    effective_opening_type: opType,
                    effective_date: l.starting_from || reqFrom || null,
                    tally_effective_date: toTallyDate(l.starting_from || reqFrom),
                    has_fy_opening_override: false,
                    closing_valuations: [],
                    latest_closing_valuation: null,
                    prior_period_valuation: null,
                    prior_fy_valuation: null
                };
                projAllLedgers.push(newLed);
                projLedgerById.set(String(newLid), newLed);
                projLedgerByName.set(lKey, newLed);
                addedLedgerKeys.add(String(newLid));
                ledgersCreated += 1;
            } else if (l.action === 'EXISTS_OPENING_DIFF' && updateExistingLedgerOpening) {
                const target = (l.matched_ledger_id && projLedgerById.get(String(l.matched_ledger_id))) || projLedgerByName.get(lKey);
                if (target) {
                    const prevSigned = (target.effective_opening_type === 'CR' ? -1 : 1) * Number(target.effective_opening_balance || 0);
                    const nextSigned = (l.opening_balance_type === 'CR' ? -1 : 1) * round2(l.opening_balance || 0);
                    const delta = round2(nextSigned - prevSigned);
                    if (delta > 0) addedOpeningDr += delta;
                    else if (delta < 0) addedOpeningCr += Math.abs(delta);
                    target.effective_opening_balance = round2(l.opening_balance || 0);
                    target.effective_opening_type = l.opening_balance_type === 'CR' ? 'CR' : 'DR';
                    updatedLedgerKeys.add(String(target.ledger_id));
                    ledgersUpdated += 1;
                }
            }
        }
    }

    // Apply dated closing stock valuations
    let valuationsApplied = 0;
    const fyStart = presentDataset.financialYear?.start_date || reqFrom || null;
    if (importClosingValuations) {
        for (const cv of closingValuationPreview) {
            if (!['CREATE', 'UPDATE'].includes(cv.action)) continue;
            if (reqTo && cv.valuation_date && cv.valuation_date > reqTo) continue;
            const target = (cv.matched_ledger_id && projLedgerById.get(String(cv.matched_ledger_id))) ||
                projLedgerByName.get(String(cv.ledger_name || '').trim().toLowerCase());
            if (!target) continue;

            const vDate = cv.valuation_date || reqTo;
            if (!vDate) continue;
            const filtered = target.closing_valuations.filter((x) => !(x.valuation_date === vDate && x.valuation_type === (cv.valuation_type || 'CLOSING_STOCK')));
            filtered.push({
                valuation_id: -40000 - valuationsApplied,
                ledger_id: target.ledger_id,
                valuation_type: cv.valuation_type || 'CLOSING_STOCK',
                valuation_date: vDate,
                amount: round2(cv.amount || 0),
                balance_type: cv.balance_type === 'CR' ? 'CR' : 'DR'
            });
            filtered.sort((a, b) => String(a.valuation_date).localeCompare(String(b.valuation_date)));
            target.closing_valuations = filtered;
            target.latest_closing_valuation = filtered.length > 0 ? filtered[filtered.length - 1] : null;
            target.prior_period_valuation = reqFrom ? [...filtered].reverse().find((x) => x.valuation_date < reqFrom) || null : null;
            target.prior_fy_valuation = fyStart ? [...filtered].reverse().find((x) => x.valuation_date < fyStart) || null : null;
            updatedLedgerKeys.add(String(target.ledger_id));
            valuationsApplied += 1;
        }
    }

    // Apply vouchers (in-window directly into projected exportVouchers; pre-window into priorByLedger)
    let projVouchers = presentDataset.exportVouchers.map((v) => ({ ...v, lines: [...(v.lines || [])] }));
    const projPriorByLedger = new Map();
    for (const [k, val] of presentDataset.priorByLedger.entries()) {
        projPriorByLedger.set(k, { ...val });
    }

    let vouchersApplied = 0;
    let vouchersAcceptedCreate = 0;
    let vouchersAcceptedUpdate = 0;
    let vouchersCancelled = 0;
    let addedTxDebit4 = 0;
    let addedTxCredit4 = 0;
    let acceptedEntriesCount = 0;
    let cancelledDebit4 = 0;
    let cancelledCredit4 = 0;
    let duplicateSkippedCount = 0;
    let cancelledSkippedCount = 0;
    let optionalSkippedCount = 0;
    let invalidRejectedCount = 0;
    let conflictCount = 0;
    let skippedDebit4 = 0;
    let skippedCredit4 = 0;
    let rejectedDebit4 = 0;
    let rejectedCredit4 = 0;

    const acceptedVoucherPayloads = [];
    const acceptedDiscrepancyVouchers = [];
    const addedTxByLedger = new Map();
    let syntheticVoucherSeq = -30000;
    let syntheticLineSeq = -50000;

    const sourceSummary = summarizeVoucherPostings(voucherPreview);

    if (importVouchers) {
        const cancelledIds = new Set();
        for (const v of voucherPreview) {
            const rawVDr4 = (v.lines || []).reduce((s, ln) => s + scale4(ln.debit_amount || 0), 0);
            const rawVCr4 = (v.lines || []).reduce((s, ln) => s + scale4(ln.credit_amount || 0), 0);

            if (v.action === 'CANCEL_EXISTING') {
                const targetExisting = projVouchers.find((pv) => (
                    (v.matched_voucher_id && String(pv.voucher_id) === String(v.matched_voucher_id)) ||
                    (v.guid && pv.tally_guid && String(pv.tally_guid) === String(v.guid)) ||
                    (v.voucher_number && v.voucher_date && String(pv.voucher_number) === String(v.voucher_number) && String(pv.voucher_date) === String(v.voucher_date))
                ));
                if (v.matched_voucher_id) cancelledIds.add(String(v.matched_voucher_id));
                if (targetExisting?.voucher_id) cancelledIds.add(String(targetExisting.voucher_id));
                const existingDr4 = targetExisting ? (targetExisting.lines || []).reduce((s, ln) => s + scale4(ln.debit_amount || 0), 0) : 0;
                const existingCr4 = targetExisting ? (targetExisting.lines || []).reduce((s, ln) => s + scale4(ln.credit_amount || 0), 0) : 0;
                vouchersCancelled += 1;
                cancelledDebit4 += (rawVDr4 || existingDr4);
                cancelledCredit4 += (rawVCr4 || existingCr4);
                continue;
            }
            if (v.action === 'SKIP_EXISTING') {
                duplicateSkippedCount += 1;
                skippedDebit4 += rawVDr4;
                skippedCredit4 += rawVCr4;
                continue;
            }
            if (v.action === 'SKIP_CANCELLED') {
                cancelledSkippedCount += 1;
                skippedDebit4 += rawVDr4;
                skippedCredit4 += rawVCr4;
                continue;
            }
            if (v.action === 'SKIP_OPTIONAL') {
                optionalSkippedCount += 1;
                skippedDebit4 += rawVDr4;
                skippedCredit4 += rawVCr4;
                continue;
            }
            if (v.action === 'CONFLICT_VOUCHER') {
                conflictCount += 1;
                rejectedDebit4 += rawVDr4;
                rejectedCredit4 += rawVCr4;
                continue;
            }

            const canApply = v.action === 'CREATE' ||
                v.action === 'UPDATE' ||
                (v.action === 'READY_AUTO_LEDGER' && autoCreateMissingLedgers) ||
                (v.action === 'ERROR_CLOSED_FY' && allowClosedFy);
            if (!canApply) {
                invalidRejectedCount += 1;
                rejectedDebit4 += rawVDr4;
                rejectedCredit4 += rawVCr4;
                continue;
            }

            const mappedLines = [];
            let lineValidationError = null;
            for (const ln of (v.lines || [])) {
                const lKey = String(ln.ledger_name || '').trim().toLowerCase();
                let target = (ln.matched_ledger_id && projLedgerById.get(String(ln.matched_ledger_id))) || projLedgerByName.get(lKey);
                if (!target && autoCreateMissingLedgers) {
                    const grpObj = projGroupByCode.get(String(ln.inferred_group_code || '').toUpperCase()) ||
                        projGroupByName.get(String(ln.inferred_group_code || '').trim().toLowerCase()) || null;
                    const newLid = syntheticLedgerSeq--;
                    target = {
                        ledger_id: newLid,
                        company_id: Number(companyId),
                        branch_id: resolvedBranchId,
                        group_id: grpObj?.group_id || null,
                        ledger_code: `XML-AUTO-${Math.abs(newLid)}`,
                        ledger_name: ln.ledger_name,
                        parent_name: grpObj?.group_name || 'Primary',
                        group_code: grpObj?.group_code || null,
                        is_reserved: false,
                        group_info: grpObj,
                        effective_nature: grpObj?.effective_nature || (Number(ln.debit_amount || 0) > 0 ? 'EXPENSE' : 'INCOME'),
                        is_equity_classification: Boolean(grpObj?.is_equity_classification),
                        effective_affects_gross_profit: Boolean(grpObj?.effective_affects_gross_profit),
                        predefined_ancestor_codes: grpObj?.predefined_ancestor_codes || [],
                        capabilities: grpObj?.capabilities || {},
                        primary_group_id: grpObj?.primary_group_id || null,
                        primary_group_name: grpObj?.primary_group_name || 'Primary',
                        effective_opening_balance: 0,
                        effective_opening_type: 'DR',
                        effective_date: v.voucher_date,
                        has_fy_opening_override: false,
                        closing_valuations: [],
                        latest_closing_valuation: null,
                        prior_period_valuation: null,
                        prior_fy_valuation: null
                    };
                    projAllLedgers.push(target);
                    projLedgerById.set(String(newLid), target);
                    projLedgerByName.set(lKey, target);
                    addedLedgerKeys.add(String(newLid));
                    ledgersCreated += 1;
                }

                if (!target) {
                    lineValidationError = `Ledger "${ln.ledger_name}" could not be resolved for voucher "${v.voucher_number}".`;
                    break;
                }

                // Reserved system ledger policy (exact parity with executeTallyXmlImport):
                // Allowed in JOURNAL (YEAR_END_CLOSING / Appropriation), rejected in routine non-Journal vouchers.
                const isReservedTarget = Boolean(target.is_reserved) || Boolean(target.is_reserved_system_account) || target.system_role === 'PROFIT_AND_LOSS';
                if (isReservedTarget && v.voucher_type_code !== 'JOURNAL') {
                    lineValidationError = `Voucher "${v.voucher_number}" (${v.voucher_type_code}) cannot post to reserved system ledger "${target.ledger_name}" outside Journal vouchers.`;
                    break;
                }

                const dr = round2(unscale4(scale4(ln.debit_amount || 0)));
                const cr = round2(unscale4(scale4(ln.credit_amount || 0)));
                mappedLines.push({
                    line_id: syntheticLineSeq--,
                    ledger_id: target.ledger_id,
                    ledger_name: target.ledger_name,
                    debit_amount: dr,
                    credit_amount: cr,
                    is_reserved_target: isReservedTarget
                });
            }

            if (lineValidationError || mappedLines.length !== (v.lines || []).length) {
                invalidRejectedCount += 1;
                rejectedDebit4 += rawVDr4;
                rejectedCredit4 += rawVCr4;
                acceptedDiscrepancyVouchers.push({
                    voucher_number: v.voucher_number,
                    voucher_date: v.voucher_date,
                    reason: lineValidationError || 'Incomplete voucher lines during ledger resolution.'
                });
                continue;
            }

            const vDr4 = mappedLines.reduce((s, x) => s + scale4(x.debit_amount), 0);
            const vCr4 = mappedLines.reduce((s, x) => s + scale4(x.credit_amount), 0);
            if (Math.abs(vDr4 - vCr4) > 100) {
                invalidRejectedCount += 1;
                rejectedDebit4 += vDr4;
                rejectedCredit4 += vCr4;
                acceptedDiscrepancyVouchers.push({
                    voucher_number: v.voucher_number,
                    voucher_date: v.voucher_date,
                    reason: `Voucher DR ${unscale4(vDr4).toFixed(2)} != CR ${unscale4(vCr4).toFixed(2)}.`
                });
                continue;
            }

            // Record every accepted line's ledger movement for the forecast window
            for (const mln of mappedLines) {
                const lidStr = String(mln.ledger_id);
                if (!reqFrom || !v.voucher_date || (v.voucher_date >= reqFrom && (!reqTo || v.voucher_date <= reqTo))) {
                    const prevL = addedTxByLedger.get(lidStr) || { debit: 0, credit: 0 };
                    prevL.debit = round2(unscale4(scale4(prevL.debit) + scale4(mln.debit_amount)));
                    prevL.credit = round2(unscale4(scale4(prevL.credit) + scale4(mln.credit_amount)));
                    addedTxByLedger.set(lidStr, prevL);
                    updatedLedgerKeys.add(lidStr);
                }
            }

            vouchersApplied += 1;
            if (v.action === 'UPDATE') vouchersAcceptedUpdate += 1;
            else vouchersAcceptedCreate += 1;
            acceptedEntriesCount += mappedLines.length;
            addedTxDebit4 += vDr4;
            addedTxCredit4 += vCr4;
            acceptedVoucherPayloads.push({
                voucher_number: v.voucher_number,
                voucher_date: v.voucher_date,
                voucher_type_raw: v.voucher_type_raw,
                lines: mappedLines
            });

            if (reqFrom && v.voucher_date && v.voucher_date < reqFrom) {
                for (const ln of mappedLines) {
                    const lidStr = String(ln.ledger_id);
                    const prevP = projPriorByLedger.get(lidStr) || { all_prior_dr: 0, all_prior_cr: 0, fy_prior_dr: 0, fy_prior_cr: 0 };
                    prevP.all_prior_dr = round2(unscale4(scale4(prevP.all_prior_dr) + scale4(ln.debit_amount)));
                    prevP.all_prior_cr = round2(unscale4(scale4(prevP.all_prior_cr) + scale4(ln.credit_amount)));
                    if (!fyStart || v.voucher_date >= fyStart) {
                        prevP.fy_prior_dr = round2(unscale4(scale4(prevP.fy_prior_dr) + scale4(ln.debit_amount)));
                        prevP.fy_prior_cr = round2(unscale4(scale4(prevP.fy_prior_cr) + scale4(ln.credit_amount)));
                    }
                    projPriorByLedger.set(lidStr, prevP);
                }
            } else if (!reqTo || !v.voucher_date || v.voucher_date <= reqTo) {
                projVouchers.push({
                    voucher_id: syntheticVoucherSeq--,
                    voucher_number: v.voucher_number,
                    voucher_date: v.voucher_date,
                    effective_date: v.effective_date || v.voucher_date,
                    voucher_type_name: v.voucher_type_raw || 'Journal',
                    voucher_type_code: v.voucher_type_code,
                    base_category: v.voucher_type_code,
                    narration: v.narration || '',
                    lines: mappedLines
                });
            }
        }
        if (cancelledIds.size > 0) {
            projVouchers = projVouchers.filter((pv) => !cancelledIds.has(String(pv.voucher_id)));
        }
    } else if (voucherPreview.length > 0) {
        // When user explicitly unchecked "Store Date-wise Transactions", mark all vouchers as skipped in forecast
        skippedDebit4 = scale4(sourceSummary.debit_total);
        skippedCredit4 = scale4(sourceSummary.credit_total);
    }

    const addedTxDebit = round2(unscale4(addedTxDebit4));
    const addedTxCredit = round2(unscale4(addedTxCredit4));
    const acceptedPostingSummary = summarizeVoucherPostings(acceptedVoucherPayloads);

    const projectedDataset = {
        ...presentDataset,
        rawGroups: projRawGroups,
        rawGroupById: new Map(projRawGroups.map((g) => [String(g.group_id), g])),
        hierarchyGroups: projHierarchyGroups,
        hierarchyById: projGroupById,
        allLedgers: projAllLedgers,
        exportGroups: projRawGroups,
        exportLedgers: projAllLedgers.filter((l) => !l.is_reserved),
        exportVouchers: projVouchers,
        allWindowVouchers: projVouchers,
        priorByLedger: projPriorByLedger
    };

    const projectedTxPreview = buildTransactionPreview(projectedDataset);
    const projectedReports = buildContextFinancialReports(projectedDataset, projectedTxPreview);

    // 4. Compute Clean Comparison Helpers: Present -> Added -> Projected
    const num = (v) => round2(parseFloat(v || 0));
    const pair = (pVal, jVal) => {
        const p = num(pVal);
        const j = num(jVal);
        return { present: p.toFixed(2), added: round2(j - p).toFixed(2), projected: j.toFixed(2) };
    };

    // Merge Group Summary comparison
    const presGroupMap = new Map(presentReports.trial_balance.group_summary.map((g) => [String(g.group_id), g]));
    const projGroupSummaryMap = new Map(projectedReports.trial_balance.group_summary.map((g) => [String(g.group_id), g]));
    const mergedGroupIds = new Set([...presGroupMap.keys(), ...projGroupSummaryMap.keys()]);
    const tbGroupsComparison = [];
    for (const gid of mergedGroupIds) {
        const pg = presGroupMap.get(gid);
        const jg = projGroupSummaryMap.get(gid);
        const ref = jg || pg;
        const presNet = round2(num(pg?.closing_debit) - num(pg?.closing_credit));
        const projNet = round2(num(jg?.closing_debit) - num(jg?.closing_credit));
        const deltaNet = round2(projNet - presNet);
        tbGroupsComparison.push({
            group_id: ref.group_id,
            group_name: ref.group_name,
            hierarchy_path: ref.hierarchy_path,
            parent_group_id: ref.parent_group_id,
            effective_nature: ref.effective_nature,
            present_opening_debit: num(pg?.opening_debit).toFixed(2),
            present_opening_credit: num(pg?.opening_credit).toFixed(2),
            projected_opening_debit: num(jg?.opening_debit).toFixed(2),
            projected_opening_credit: num(jg?.opening_credit).toFixed(2),
            present_period_debit: num(pg?.period_debit).toFixed(2),
            present_period_credit: num(pg?.period_credit).toFixed(2),
            added_debit: round2(num(jg?.period_debit) - num(pg?.period_debit)).toFixed(2),
            added_credit: round2(num(jg?.period_credit) - num(pg?.period_credit)).toFixed(2),
            present_closing_debit: num(pg?.closing_debit).toFixed(2),
            present_closing_credit: num(pg?.closing_credit).toFixed(2),
            projected_closing_debit: num(jg?.closing_debit).toFixed(2),
            projected_closing_credit: num(jg?.closing_credit).toFixed(2),
            net_delta: Math.abs(deltaNet).toFixed(2),
            net_delta_side: deltaNet === 0 ? 'NONE' : (deltaNet > 0 ? 'DR' : 'CR'),
            is_changed: Math.abs(deltaNet) > 0.005 || Math.abs(num(jg?.period_debit) - num(pg?.period_debit)) > 0.005 || Math.abs(num(jg?.period_credit) - num(pg?.period_credit)) > 0.005
        });
    }
    tbGroupsComparison.sort((a, b) => String(a.hierarchy_path || a.group_name).localeCompare(String(b.hierarchy_path || b.group_name)));

    // Merge Ledger Summary comparison
    const presLedMap = new Map(presentReports.trial_balance.rows.map((r) => [String(r.ledger_id), r]));
    const projLedMap = new Map(projectedReports.trial_balance.rows.map((r) => [String(r.ledger_id), r]));
    const mergedLedIds = new Set([...presLedMap.keys(), ...projLedMap.keys()]);
    const tbLedgersComparison = [];
    for (const lid of mergedLedIds) {
        const pl = presLedMap.get(lid);
        const jl = projLedMap.get(lid);
        const ref = jl || pl;
        const addedTx = addedTxByLedger.get(lid) || { debit: 0, credit: 0 };
        const isNew = addedLedgerKeys.has(lid);
        const isUpdated = updatedLedgerKeys.has(lid) || addedTx.debit !== 0 || addedTx.credit !== 0;
        const presNet = round2(num(pl?.closing_debit) - num(pl?.closing_credit));
        const projNet = round2(num(jl?.closing_debit) - num(jl?.closing_credit));
        const deltaNet = round2(projNet - presNet);

        tbLedgersComparison.push({
            ledger_id: ref.ledger_id,
            ledger_name: ref.ledger_name,
            group_id: ref.group_id,
            group_name: ref.group_name,
            nature: ref.nature,
            change_status: isNew ? 'NEW' : (isUpdated || Math.abs(deltaNet) > 0.005 ? 'UPDATED' : 'UNCHANGED'),
            present_opening_debit: num(pl?.opening_debit).toFixed(2),
            present_opening_credit: num(pl?.opening_credit).toFixed(2),
            added_opening_debit: Math.max(0, round2(num(jl?.opening_debit) - num(pl?.opening_debit))).toFixed(2),
            added_opening_credit: Math.max(0, round2(num(jl?.opening_credit) - num(pl?.opening_credit))).toFixed(2),
            projected_opening_debit: num(jl?.opening_debit).toFixed(2),
            projected_opening_credit: num(jl?.opening_credit).toFixed(2),
            added_debit: round2(addedTx.debit).toFixed(2),
            added_credit: round2(addedTx.credit).toFixed(2),
            present_closing_debit: num(pl?.closing_debit).toFixed(2),
            present_closing_credit: num(pl?.closing_credit).toFixed(2),
            projected_closing_debit: num(jl?.closing_debit).toFixed(2),
            projected_closing_credit: num(jl?.closing_credit).toFixed(2),
            net_delta: Math.abs(deltaNet).toFixed(2),
            net_delta_side: deltaNet === 0 ? 'NONE' : (deltaNet > 0 ? 'DR' : 'CR')
        });
    }
    // Sort changed/new ledgers first so user immediately sees "how much I added"
    tbLedgersComparison.sort((a, b) => {
        const rank = (s) => (s === 'NEW' ? 0 : s === 'UPDATED' ? 1 : 2);
        return rank(a.change_status) - rank(b.change_status) || a.ledger_name.localeCompare(b.ledger_name);
    });

    const pPnl = presentReports.profit_and_loss;
    const jPnl = projectedReports.profit_and_loss;
    const pBs = presentReports.balance_sheet;
    const jBs = projectedReports.balance_sheet;
    const pTb = presentReports.trial_balance.totals;
    const jTb = projectedReports.trial_balance.totals;

    // Stage 6 Pre-Import Cross-Validation
    const preReconErrors = [];
    const preReconWarnings = [];
    const preReconChecks = [];

    if (acceptedDiscrepancyVouchers.length > 0) {
        preReconErrors.push({
            code: 'ACCEPTED_VOUCHER_LINE_DISCREPANCY',
            title: 'Accepted Voucher Resolution / Balance Failure',
            message: `${acceptedDiscrepancyVouchers.length} voucher(s) failed double-entry or ledger resolution (first: ${acceptedDiscrepancyVouchers[0].voucher_number} — ${acceptedDiscrepancyVouchers[0].reason}).`
        });
    } else if (vouchersApplied > 0) {
        preReconChecks.push({
            code: 'ALL_ACCEPTED_VOUCHERS_BALANCED',
            title: 'Accepted Vouchers Individually Balanced',
            message: `All ${vouchersApplied} accepted voucher(s) (${acceptedEntriesCount} entries) balanced cleanly within ₹0.01.`
        });
    }

    const acceptedDebitCreditDiff = Math.abs(round2(addedTxDebit - addedTxCredit));
    if (acceptedDebitCreditDiff > 0.01) {
        preReconErrors.push({
            code: 'APPLIED_DEBIT_CREDIT_MISMATCH',
            title: 'Applied on Import Debit vs Credit Discrepancy',
            message: `Accepted Debit (₹${addedTxDebit.toFixed(2)}) differs from Accepted Credit (₹${addedTxCredit.toFixed(2)}) by ₹${acceptedDebitCreditDiff.toFixed(2)}.`
        });
    } else {
        preReconChecks.push({
            code: 'APPLIED_ON_IMPORT_RECONCILED',
            title: 'Applied on Import DR/CR Reconciled',
            message: `Applied Debit (₹${addedTxDebit.toFixed(2)}) equals Applied Credit (₹${addedTxCredit.toFixed(2)}).`
        });
    }

    const presOpDiffSigned = parseFloat(pTb.opening_difference_signed || 0);
    const projOpDiffSigned = parseFloat(jTb.opening_difference_signed || 0);
    const projTbDiffSigned = parseFloat(jTb.difference_signed || 0);
    const projTbUnexplained = Math.abs(round2(projTbDiffSigned - projOpDiffSigned));
    const projBsDiffSigned = parseFloat(jBs.difference || 0);
    const projBsUnexplained = Math.abs(round2(projBsDiffSigned - projOpDiffSigned));

    if (projTbUnexplained >= 0.05) {
        preReconErrors.push({
            code: 'PROJECTED_TB_IMBALANCE',
            title: 'Projected Trial Balance Does Not Reconcile',
            message: `Projected Trial Balance unexplained difference of ₹${projTbUnexplained.toFixed(2)} (Closing Dr ${jTb.total_debit} vs Cr ${jTb.total_credit}).`
        });
    } else {
        preReconChecks.push({
            code: 'PROJECTED_TB_RECONCILED',
            title: 'Projected Trial Balance Reconciled',
            message: `Projected Closing DR (${jTb.total_debit}) vs CR (${jTb.total_credit}) reconciles cleanly.`
        });
    }

    if (projBsUnexplained >= 0.05) {
        preReconErrors.push({
            code: 'PROJECTED_BS_IMBALANCE',
            title: 'Projected Balance Sheet Equation Discrepancy',
            message: `Projected Assets (${jBs.total_assets}) vs Equity & Liabilities (${jBs.total_equity_and_liabilities}) differ unexpectedly by ₹${projBsUnexplained.toFixed(2)}.`
        });
    } else {
        preReconChecks.push({
            code: 'PROJECTED_BS_RECONCILED',
            title: 'Projected Balance Sheet & P&L Reconciled',
            message: `Projected Assets (${jBs.total_assets}) reconcile cleanly with Equity, Retained P&L & Liabilities (${jBs.total_equity_and_liabilities}).`
        });
    }

    if (Math.abs(projOpDiffSigned) >= 0.05 && Math.abs(projOpDiffSigned - presOpDiffSigned) >= 0.05) {
        preReconWarnings.push({
            code: 'PROJECTED_OPENING_DIFF',
            title: 'Opening Balance Difference in Imported Masters',
            message: `Opening Debit vs Credit differs by ₹${Math.abs(projOpDiffSigned).toFixed(2)} after applying master openings.`
        });
    }

    const summaryBreakdown = {
        source: {
            vouchers_count: sourceSummary.vouchers_count,
            entries_count: sourceSummary.entries_count,
            debit_total: sourceSummary.debit_total,
            credit_total: sourceSummary.credit_total,
            difference: sourceSummary.difference,
            is_balanced: sourceSummary.is_balanced
        },
        accepted: {
            vouchers_create: vouchersAcceptedCreate,
            vouchers_update: vouchersAcceptedUpdate,
            vouchers_cancel: vouchersCancelled,
            vouchers_total: vouchersApplied + vouchersCancelled,
            entries_count: acceptedEntriesCount,
            debit_total: addedTxDebit.toFixed(2),
            credit_total: addedTxCredit.toFixed(2),
            cancelled_debit_total: round2(unscale4(cancelledDebit4)).toFixed(2),
            cancelled_credit_total: round2(unscale4(cancelledCredit4)).toFixed(2),
            difference: acceptedDebitCreditDiff.toFixed(2),
            is_balanced: acceptedDebitCreditDiff <= 0.01 && acceptedDiscrepancyVouchers.length === 0
        },
        skipped_and_rejected: {
            duplicate_skipped_count: duplicateSkippedCount,
            cancelled_skipped_count: cancelledSkippedCount,
            optional_skipped_count: optionalSkippedCount,
            invalid_rejected_count: invalidRejectedCount,
            conflict_count: conflictCount,
            skipped_debit_total: round2(unscale4(skippedDebit4)).toFixed(2),
            skipped_credit_total: round2(unscale4(skippedCredit4)).toFixed(2),
            rejected_debit_total: round2(unscale4(rejectedDebit4)).toFixed(2),
            rejected_credit_total: round2(unscale4(rejectedCredit4)).toFixed(2)
        },
        net_financial_impact: {
            opening_debit_delta: pair(pTb.total_opening_debit, jTb.total_opening_debit).added,
            opening_credit_delta: pair(pTb.total_opening_credit, jTb.total_opening_credit).added,
            closing_stock_delta: pair(pPnl.closing_stock.total, jPnl.closing_stock.total).added,
            tb_closing_debit_delta: pair(pTb.total_debit, jTb.total_debit).added,
            tb_closing_credit_delta: pair(pTb.total_credit, jTb.total_credit).added,
            sales_delta: pair(pPnl.sales_accounts.total, jPnl.sales_accounts.total).added,
            purchases_delta: pair(pPnl.purchase_accounts.total, jPnl.purchase_accounts.total).added,
            net_profit_delta: pair(pPnl.net_profit, jPnl.net_profit).added,
            assets_delta: pair(pBs.total_assets, jBs.total_assets).added,
            liabilities_equity_delta: pair(pBs.total_equity_and_liabilities, jBs.total_equity_and_liabilities).added
        }
    };

    const preImportReconciliation = {
        is_reconciled: preReconErrors.length === 0,
        can_import: preReconErrors.length === 0,
        checks_count: preReconChecks.length,
        warning_count: preReconWarnings.length,
        error_count: preReconErrors.length,
        checks: preReconChecks,
        warnings: preReconWarnings,
        errors: preReconErrors,
        discrepancies: acceptedDiscrepancyVouchers
    };

    return {
        period_context: {
            company_id: Number(companyId),
            company_name: presentDataset.company.company_name,
            branch_id: resolvedBranchId,
            branch_name: presentDataset.branch?.branch_name || 'All Authorized Branches',
            financial_year_id: presentDataset.financialYear?.financial_year_id || null,
            financial_year_label: presentDataset.financialYear?.year_label || (reqFrom && reqTo ? `${reqFrom} to ${reqTo}` : 'Active Period'),
            from_date: reqFrom,
            to_date: reqTo
        },
        counts_delta: {
            groups_added: importGroups ? groupPreview.filter((g) => ['CREATE', 'CREATE_UNDER_FALLBACK'].includes(g.action)).length : 0,
            ledgers_created: ledgersCreated,
            ledgers_updated: ledgersUpdated,
            closing_valuations_applied: valuationsApplied,
            vouchers_applied: vouchersApplied,
            vouchers_cancelled: vouchersCancelled,
            opening_debit_added: round2(addedOpeningDr).toFixed(2),
            opening_credit_added: round2(addedOpeningCr).toFixed(2),
            voucher_debit_added: round2(addedTxDebit).toFixed(2),
            voucher_credit_added: round2(addedTxCredit).toFixed(2)
        },
        summary_breakdown: summaryBreakdown,
        pre_import_reconciliation: preImportReconciliation,
        overview: {
            opening_debit: pair(pTb.total_opening_debit, jTb.total_opening_debit),
            opening_credit: pair(pTb.total_opening_credit, jTb.total_opening_credit),
            closing_debit: pair(pTb.total_debit, jTb.total_debit),
            closing_credit: pair(pTb.total_credit, jTb.total_credit),
            sales: pair(pPnl.sales_accounts.total, jPnl.sales_accounts.total),
            purchases: pair(pPnl.purchase_accounts.total, jPnl.purchase_accounts.total),
            closing_stock: pair(pPnl.closing_stock.total, jPnl.closing_stock.total),
            gross_profit: pair(pPnl.gross_profit, jPnl.gross_profit),
            net_profit: pair(pPnl.net_profit, jPnl.net_profit),
            total_assets: pair(pBs.total_assets, jBs.total_assets),
            total_equity_and_liabilities: pair(pBs.total_equity_and_liabilities, jBs.total_equity_and_liabilities)
        },
        trial_balance: {
            groups: tbGroupsComparison,
            ledgers: tbLedgersComparison,
            totals: {
                opening_debit: pair(pTb.total_opening_debit, jTb.total_opening_debit),
                opening_credit: pair(pTb.total_opening_credit, jTb.total_opening_credit),
                period_debit: pair(pTb.total_period_debit, jTb.total_period_debit),
                period_credit: pair(pTb.total_period_credit, jTb.total_period_credit),
                closing_debit: pair(pTb.total_debit, jTb.total_debit),
                closing_credit: pair(pTb.total_credit, jTb.total_credit),
                difference: pair(pTb.difference, jTb.difference)
            },
            present_raw: presentReports.trial_balance,
            projected_raw: projectedReports.trial_balance
        },
        profit_and_loss: {
            sales_accounts: pair(pPnl.sales_accounts.total, jPnl.sales_accounts.total),
            direct_incomes: pair(pPnl.direct_incomes.total, jPnl.direct_incomes.total),
            opening_stock: pair(pPnl.opening_stock, jPnl.opening_stock),
            purchase_accounts: pair(pPnl.purchase_accounts.total, jPnl.purchase_accounts.total),
            direct_expenses: pair(pPnl.direct_expenses.total, jPnl.direct_expenses.total),
            closing_stock: pair(pPnl.closing_stock.total, jPnl.closing_stock.total),
            cost_of_goods_sold: pair(pPnl.cost_of_goods_sold, jPnl.cost_of_goods_sold),
            gross_profit: pair(pPnl.gross_profit, jPnl.gross_profit),
            indirect_incomes: pair(pPnl.indirect_incomes.total, jPnl.indirect_incomes.total),
            indirect_expenses: pair(pPnl.indirect_expenses.total, jPnl.indirect_expenses.total),
            net_profit: pair(pPnl.net_profit, jPnl.net_profit),
            present_raw: pPnl,
            projected_raw: jPnl
        },
        balance_sheet: {
            assets: {
                fixed_assets: pair(pBs.assets.fixed_assets.total, jBs.assets.fixed_assets.total),
                inventory: pair(pBs.assets.inventory.total, jBs.assets.inventory.total),
                investments: pair(pBs.assets.investments.total, jBs.assets.investments.total),
                sundry_debtors: pair(pBs.assets.sundry_debtors.total, jBs.assets.sundry_debtors.total),
                bank_and_cash: pair(pBs.assets.bank_and_cash.total, jBs.assets.bank_and_cash.total),
                other_current_assets: pair(pBs.assets.other_current_assets.total, jBs.assets.other_current_assets.total),
                total_assets: pair(pBs.total_assets, jBs.total_assets)
            },
            equity_and_liabilities: {
                capital_and_reserves: pair(pBs.equity_and_liabilities.capital_and_reserves.total, jBs.equity_and_liabilities.capital_and_reserves.total),
                current_year_profit_loss: pair(pBs.equity_and_liabilities.current_year_profit_loss.total, jBs.equity_and_liabilities.current_year_profit_loss.total),
                loans_and_borrowings: pair(pBs.equity_and_liabilities.loans_and_borrowings.total, jBs.equity_and_liabilities.loans_and_borrowings.total),
                sundry_creditors: pair(pBs.equity_and_liabilities.sundry_creditors.total, jBs.equity_and_liabilities.sundry_creditors.total),
                duties_and_taxes: pair(pBs.equity_and_liabilities.duties_and_taxes.total, jBs.equity_and_liabilities.duties_and_taxes.total),
                other_liabilities: pair(pBs.equity_and_liabilities.other_liabilities.total, jBs.equity_and_liabilities.other_liabilities.total),
                total_equity_and_liabilities: pair(pBs.total_equity_and_liabilities, jBs.total_equity_and_liabilities)
            },
            difference: pair(pBs.difference, jBs.difference),
            present_raw: pBs,
            projected_raw: jBs
        }
    };
};

export default {
    normalizeExportModuleType,
    extractTallyExportDataset,
    computeExportSnapshotHash,
    summarizeVoucherPostings,
    previewTallyXmlExport,
    recordTallyXmlExport,
    listTallyXmlExports,
    buildImportFinancialImpact
};
