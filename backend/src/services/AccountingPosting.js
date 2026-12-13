import { applyLedgerDeltaCentral } from './AccountingBalanceService.js';

const STANDARD_ACCOUNT_GROUPS = {
    'GRP-DIR-EXP': { name: 'Direct Expenses', systemCode: 'DIRECT_EXPENSES', nature: 'EXPENSE', affects_gp: true },
    'GRP-INDIR-EXP': { name: 'Indirect Expenses', systemCode: 'INDIRECT_EXPENSES', nature: 'EXPENSE', affects_gp: false },
    'GRP-STOCK': { name: 'Stock-in-hand', systemCode: 'STOCK_IN_HAND', nature: 'ASSET', affects_gp: false },
    'GRP-CL': { name: 'Current Liabilities', systemCode: 'CURRENT_LIABILITIES', nature: 'LIABILITY', affects_gp: false },
    'GRP-CA': { name: 'Current Assets', systemCode: 'CURRENT_ASSETS', nature: 'ASSET', affects_gp: false },
    'GRP-SALES': { name: 'Sales Accounts', systemCode: 'SALES_ACCOUNTS', nature: 'INCOME', affects_gp: true },
    'GRP-PURCHASE': { name: 'Purchase Accounts', systemCode: 'PURCHASE_ACCOUNTS', nature: 'EXPENSE', affects_gp: true },
    'GRP-TAXES': { name: 'Duties & Taxes', systemCode: 'DUTIES_TAXES', nature: 'LIABILITY', affects_gp: false },
    'GRP-BANK': { name: 'Bank Accounts', systemCode: 'BANK_ACCOUNTS', nature: 'ASSET', affects_gp: false },
    'GRP-CASH': { name: 'Cash-in-hand', systemCode: 'CASH_IN_HAND', nature: 'ASSET', affects_gp: false },
    'GRP-CREDITORS': { name: 'Sundry Creditors', systemCode: 'SUNDRY_CREDITORS', nature: 'LIABILITY', affects_gp: false },
    'GRP-DEBTORS': { name: 'Sundry Debtors', systemCode: 'SUNDRY_DEBTORS', nature: 'ASSET', affects_gp: false }
};

const resolveLedger = async (client, companyId, code, name, groupCode, normalSide = 'DR') => {
    const existing = await client.query(
        `SELECT ledger_id FROM ledgers WHERE company_id = $1 AND ledger_code = $2`,
        [companyId, code]
    );
    if (existing.rows.length > 0) return existing.rows[0].ledger_id;

    const mapped = STANDARD_ACCOUNT_GROUPS[groupCode];
    const sysCode = mapped?.systemCode || groupCode;

    let group = await client.query(
        `SELECT group_id FROM account_groups 
         WHERE (company_id = $1 OR company_id IS NULL)
           AND COALESCE(is_active, TRUE) = TRUE
           AND (
               UPPER(COALESCE(system_group_code, '')) = UPPER($2)
               OR UPPER(group_code) = UPPER($3)
               OR UPPER(COALESCE(system_group_code, '')) = UPPER($3)
               OR group_name ILIKE $4
           )
         ORDER BY (company_id = $1) DESC NULLS LAST,
                  (UPPER(COALESCE(system_group_code, '')) = UPPER($2)) DESC
         LIMIT 1`,
        [companyId, sysCode, groupCode, `%${mapped?.name || groupCode}%`]
    );

    let groupId = group.rows[0]?.group_id;

    if (!groupId) {
        // Auto-provision standard group if missing
        const std = mapped || { name: groupCode, systemCode: sysCode, nature: 'EXPENSE', affects_gp: false };
        const newGroup = await client.query(`
            INSERT INTO account_groups (company_id, group_name, group_code, system_group_code, nature, affects_gross_profit, is_system_group, is_system_protected, is_active)
            VALUES ($1, $2, $3, $4, $5, $6, TRUE, TRUE, TRUE)
            ON CONFLICT (company_id, (COALESCE(branch_id, 0::BIGINT)), group_code) DO UPDATE SET group_name = EXCLUDED.group_name
            RETURNING group_id
        `, [companyId, std.name, sysCode, sysCode, std.nature, std.affects_gp]);
        groupId = newGroup.rows[0].group_id;
    }

    const created = await client.query(`
        INSERT INTO ledgers (
            company_id, group_id, ledger_name, ledger_code,
            opening_balance_type, current_balance_type, is_active
        ) VALUES ($1, $2, $3, $4, $5, $5, TRUE)
        ON CONFLICT (company_id, (COALESCE(branch_id, 0::BIGINT)), ledger_code) DO UPDATE SET ledger_name = EXCLUDED.ledger_name
        RETURNING ledger_id
    `, [companyId, groupId, name, code, normalSide]);
    return created.rows[0].ledger_id;
};

export const applyLedgerBalance = async (client, companyId, ledgerId, debit, credit) => {
    return applyLedgerDeltaCentral(client, companyId, ledgerId, debit, credit);
};

export const ensureAccountingPeriodsForYear = async (client, financialYearId, startDateStr, endDateStr) => {
    await client.query(`
        INSERT INTO accounting_periods (financial_year_id, period_number, start_date, end_date)
        SELECT $1, month_no,
               GREATEST($2::date, ($2::date + ((month_no - 1) || ' months')::interval)::date),
               LEAST($3::date, (($2::date + (month_no || ' months')::interval) - interval '1 day')::date)
        FROM generate_series(1, 12) AS month_no
        WHERE ($2::date + ((month_no - 1) || ' months')::interval)::date <= $3::date
        ON CONFLICT (financial_year_id, period_number) DO NOTHING
    `, [financialYearId, startDateStr, endDateStr]);
};

export const resolveFinancialYearForDate = async (client, companyId, rawDate, options = {}) => {
    const { enforceOpen = true, autoCreateMissingYear = false } = options;
    const dateStr = rawDate
        ? (typeof rawDate === 'string' ? rawDate.split('T')[0] : new Date(rawDate).toISOString().split('T')[0])
        : new Date().toISOString().split('T')[0];

    let fyRes = await client.query(`
        SELECT financial_year_id, company_id, year_label,
               TO_CHAR(start_date, 'YYYY-MM-DD') AS start_date,
               TO_CHAR(end_date, 'YYYY-MM-DD') AS end_date,
               TO_CHAR(COALESCE(books_beginning_from, start_date), 'YYYY-MM-DD') AS books_beginning_from,
               is_current, is_closed
        FROM financial_years
        WHERE company_id = $1 AND $2::date BETWEEN start_date AND end_date
        ORDER BY start_date DESC
        LIMIT 1
    `, [companyId, dateStr]);

    let fy = fyRes.rows[0];
    let autoCreated = false;

    if (!fy) {
        const countRes = await client.query(
            `SELECT COUNT(*)::int AS cnt FROM financial_years WHERE company_id = $1`,
            [companyId]
        );
        if (countRes.rows[0].cnt === 0 || autoCreateMissingYear) {
            const dt = new Date(`${dateStr}T00:00:00Z`);
            const yr = dt.getUTCFullYear();
            const startYr = dt.getUTCMonth() >= 3 ? yr : yr - 1;
            const endYr = startYr + 1;
            const sDate = `${startYr}-04-01`;
            const eDate = `${endYr}-03-31`;
            const label = `FY ${startYr}-${endYr}`;
            const isFirstFy = countRes.rows[0].cnt === 0;
            const inserted = await client.query(`
                INSERT INTO financial_years (company_id, year_label, start_date, end_date, books_beginning_from, is_current, is_closed)
                VALUES ($1, $2, $3, $4, $3, $5, FALSE)
                RETURNING financial_year_id, company_id, year_label,
                          TO_CHAR(start_date, 'YYYY-MM-DD') AS start_date,
                          TO_CHAR(end_date, 'YYYY-MM-DD') AS end_date,
                          TO_CHAR(COALESCE(books_beginning_from, start_date), 'YYYY-MM-DD') AS books_beginning_from,
                          is_current, is_closed
            `, [companyId, label, sDate, eDate, isFirstFy]);
            fy = inserted.rows[0];
            autoCreated = true;
            await ensureAccountingPeriodsForYear(client, fy.financial_year_id, sDate, eDate);
        } else {
            const err = new Error(`Transaction date ${dateStr} does not belong to any configured Financial Year. Please configure a Financial Year covering this date.`);
            err.statusCode = 400;
            throw err;
        }
    }

    if (enforceOpen && fy.is_closed) {
        const err = new Error(`Financial Year ${fy.year_label} is CLOSED. Reopen it in Financial Year Configuration to post entries on ${dateStr}.`);
        err.statusCode = 400;
        throw err;
    }

    if (enforceOpen && fy.books_beginning_from && dateStr < fy.books_beginning_from) {
        const err = new Error(`Date ${dateStr} is before Books Beginning From (${fy.books_beginning_from}) in ${fy.year_label}.`);
        err.statusCode = 400;
        throw err;
    }

    await ensureAccountingPeriodsForYear(client, fy.financial_year_id, fy.start_date, fy.end_date);

    const periodRes = await client.query(`
        SELECT period_id, period_number, is_locked,
               TO_CHAR(start_date, 'YYYY-MM-DD') AS start_date,
               TO_CHAR(end_date, 'YYYY-MM-DD') AS end_date
        FROM accounting_periods
        WHERE financial_year_id = $1 AND $2::date BETWEEN start_date AND end_date
        LIMIT 1
    `, [fy.financial_year_id, dateStr]);
    const period = periodRes.rows[0] || null;

    if (enforceOpen && period?.is_locked) {
        const err = new Error(`Accounting period (${period.start_date} to ${period.end_date}) in ${fy.year_label} is LOCKED.`);
        err.statusCode = 400;
        throw err;
    }

    return {
        financial_year_id: fy.financial_year_id,
        year_label: fy.year_label,
        period_id: period?.period_id || null,
        financialYear: fy,
        auto_created: autoCreated
    };
};

export const postAccountingVoucher = async (client, {
    companyId,
    branchId,
    voucherDate,
    sourceDocumentId,
    sourceModule = 'MANUFACTURING',
    referenceNumber = null,
    voucherTypeCode = 'VCH-JOURNAL',
    narration,
    lines
}) => {
    const fyContext = await resolveFinancialYearForDate(client, companyId, voucherDate);
    const totalDebit = lines.reduce((sum, line) => sum + Number(line.debit || 0), 0);
    const totalCredit = lines.reduce((sum, line) => sum + Number(line.credit || 0), 0);
    if (!lines.length || Math.abs(totalDebit - totalCredit) > 0.01 || totalDebit <= 0) {
        throw new Error('Automatic accounting entry is not balanced.');
    }

    const voucherType = await client.query(`
        SELECT voucher_type_id FROM voucher_types
        WHERE (company_id = $1 OR company_id IS NULL)
          AND (voucher_type_code = $2 OR voucher_type_code = 'VCH-JOURNAL' OR base_category = 'JOURNAL')
        ORDER BY (company_id = $1) DESC NULLS LAST
        LIMIT 1
    `, [companyId, voucherTypeCode || 'VCH-JOURNAL']);
    if (voucherType.rows.length === 0) throw new Error('Journal voucher type is not configured.');

    const prefix = sourceModule === 'MANUFACTURING' ? 'MFG-JRN-' : 'AUTO-JRN-';
    const sequence = await client.query(
        `SELECT COUNT(*)::INT AS count FROM vouchers WHERE company_id = $1 AND voucher_number LIKE $2`,
        [companyId, `${prefix}%`]
    );
    const voucherNumber = `${prefix}${new Date(voucherDate).getFullYear()}-${String(sequence.rows[0].count + 1).padStart(6, '0')}`;
    const voucher = await client.query(`
        INSERT INTO vouchers (
            company_id, branch_id, financial_year_id, voucher_type_id, voucher_number, voucher_date,
            narration, reference_number, reference_date, source_module, source_document_id, is_posted, posted_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $6, $9, $10, TRUE, CURRENT_TIMESTAMP)
        RETURNING voucher_id, voucher_number
    `, [companyId, branchId || null, fyContext.financial_year_id, voucherType.rows[0].voucher_type_id, voucherNumber, voucherDate, narration, referenceNumber, sourceModule, sourceDocumentId || null]);

    for (let index = 0; index < lines.length; index += 1) {
        const line = lines[index];
        const lCheck = await client.query(
            `SELECT ledger_name, is_reserved_system_account FROM ledgers WHERE ledger_id = $1 AND company_id = $2`,
            [line.ledgerId, companyId]
        );
        if (lCheck.rows.length === 0) throw new Error(`Ledger ${line.ledgerId} does not belong to this company.`);
        if (lCheck.rows[0].is_reserved_system_account && sourceModule !== 'YEAR_END_CLOSING') {
            throw new Error(`Routine voucher posting is prohibited on reserved system ledger "${lCheck.rows[0].ledger_name}".`);
        }
        await client.query(`
            INSERT INTO voucher_lines (voucher_id, line_number, ledger_id, debit_amount, credit_amount, narration)
            VALUES ($1, $2, $3, $4, $5, $6)
        `, [voucher.rows[0].voucher_id, index + 1, line.ledgerId, line.debit || 0, line.credit || 0, line.narration || narration]);
        await applyLedgerBalance(client, companyId, line.ledgerId, Number(line.debit || 0), Number(line.credit || 0));
    }

    return voucher.rows[0];
};

export { resolveLedger };