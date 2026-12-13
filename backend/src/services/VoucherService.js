import {
    enrichLedgersWithAncestry,
    validateVoucherLedgersForPosting
} from './LedgerService.js';

const createServiceError = (message, statusCode = 400, details = null) => {
    const err = new Error(message);
    err.statusCode = statusCode;
    if (details) err.details = details;
    return err;
};

/**
 * Exact 4-decimal fixed integer arithmetic (prevents IEEE 754 float rounding errors).
 */
export const scaleTo4 = (val) => {
    const num = Number(val);
    if (!Number.isFinite(num)) return NaN;
    return Math.round(num * 10000);
};

export const normalizeVoucherBaseCategory = (voucherTypeCode = '') => {
    const clean = String(voucherTypeCode || '').trim().toUpperCase().replace(/^VCH-/, '');
    const map = {
        CONTRA: 'CONTRA',
        PAYMENT: 'PAYMENT',
        RECEIPT: 'RECEIPT',
        JOURNAL: 'JOURNAL',
        SALES: 'SALES',
        SALES_OUTWARD: 'SALES',
        SALES_INVOICE: 'SALES',
        PURCHASE: 'PURCHASE',
        PURCHASE_GRN: 'PURCHASE',
        PURCHASE_INVOICE: 'PURCHASE',
        PURCHASE_BILL: 'PURCHASE',
        CRNOTE: 'CREDIT_NOTE',
        CREDIT_NOTE: 'CREDIT_NOTE',
        DRNOTE: 'DEBIT_NOTE',
        DEBIT_NOTE: 'DEBIT_NOTE'
    };
    return map[clean] || clean;
};

/**
 * Determine whether an ancestry-enriched ledger is eligible for a given voucher type and role.
 * Never matches ledger names — relies solely on group ancestry capabilities & system flags.
 */
export const isLedgerEligibleForVoucherCategory = (ledger, voucherCategory, role = 'ANY') => {
    if (!ledger || ledger.is_active === false) return false;
    if (ledger.is_reserved_system_account || ledger.system_role === 'PROFIT_AND_LOSS') return false;
    if (!ledger.group_id) return false;

    const category = normalizeVoucherBaseCategory(voucherCategory);
    const normRole = String(role || 'ANY').trim().toUpperCase();
    const caps = ledger.capabilities || {};
    const isCashOrBank = Boolean(caps.is_cash || caps.is_bank || caps.eligible_for_contra);

    switch (category) {
        case 'CONTRA':
            // Contra transfers strictly involve Cash-in-hand, Bank Accounts, or Bank OD A/c (and descendants)
            return isCashOrBank;

        case 'PAYMENT':
            if (normRole === 'PAYMENT_ACCOUNT' || normRole === 'CASH_BANK') {
                return isCashOrBank;
            }
            if (normRole === 'PARTICULARS' || normRole === 'SETTLEMENT') {
                return !isCashOrBank && !caps.is_sales;
            }
            return !caps.is_sales;

        case 'RECEIPT':
            if (normRole === 'RECEIPT_ACCOUNT' || normRole === 'CASH_BANK') {
                return isCashOrBank;
            }
            if (normRole === 'PARTICULARS' || normRole === 'PARTY') {
                return !isCashOrBank && !caps.is_purchase;
            }
            return !caps.is_purchase;

        case 'SALES':
            if (normRole === 'PARTY') return Boolean(caps.is_sundry_debtor || isCashOrBank);
            if (normRole === 'SALES_LEDGER') return Boolean(caps.is_sales);
            if (normRole === 'TAX') return Boolean(caps.is_duties_taxes);
            if (normRole === 'ADDITIONAL') {
                return Boolean(caps.is_direct_income || caps.is_indirect_income || caps.is_direct_expense || caps.is_indirect_expense);
            }
            return Boolean(
                caps.is_sundry_debtor ||
                isCashOrBank ||
                caps.is_sales ||
                caps.is_duties_taxes ||
                caps.is_direct_income ||
                caps.is_indirect_income ||
                caps.is_direct_expense ||
                caps.is_indirect_expense
            );

        case 'PURCHASE':
            if (normRole === 'PARTY') return Boolean(caps.is_sundry_creditor || isCashOrBank);
            if (normRole === 'PURCHASE_LEDGER') return Boolean(caps.is_purchase || caps.is_direct_expense);
            if (normRole === 'TAX') return Boolean(caps.is_duties_taxes);
            if (normRole === 'ADDITIONAL') {
                return Boolean(caps.is_direct_expense || caps.is_indirect_expense || caps.is_direct_income || caps.is_indirect_income);
            }
            return Boolean(
                caps.is_sundry_creditor ||
                isCashOrBank ||
                caps.is_purchase ||
                caps.is_duties_taxes ||
                caps.is_direct_expense ||
                caps.is_indirect_expense ||
                caps.is_fixed_asset ||
                caps.is_direct_income ||
                caps.is_indirect_income
            );

        case 'CREDIT_NOTE':
            if (normRole === 'PARTY') return Boolean(caps.is_sundry_debtor || isCashOrBank);
            if (normRole === 'TAX') return Boolean(caps.is_duties_taxes);
            return Boolean(
                caps.is_sundry_debtor ||
                isCashOrBank ||
                caps.is_sales ||
                caps.is_duties_taxes ||
                caps.is_direct_income ||
                caps.is_indirect_income ||
                caps.is_indirect_expense ||
                caps.is_direct_expense
            );

        case 'DEBIT_NOTE':
            if (normRole === 'PARTY') return Boolean(caps.is_sundry_creditor || isCashOrBank);
            if (normRole === 'TAX') return Boolean(caps.is_duties_taxes);
            return Boolean(
                caps.is_sundry_creditor ||
                isCashOrBank ||
                caps.is_purchase ||
                caps.is_duties_taxes ||
                caps.is_direct_expense ||
                caps.is_indirect_expense ||
                caps.is_indirect_income ||
                caps.is_direct_income
            );

        case 'JOURNAL':
        default:
            // Journal supports legitimate double-entry adjustments across all non-reserved active ledgers
            return true;
    }
};

/**
 * Retrieve group-aware eligible ledgers for any voucher type & line role.
 */
export const getEligibleLedgersForVoucher = async (
    db,
    companyId,
    { voucherType = 'JOURNAL', role = 'ANY', search = '', branchId = null } = {}
) => {
    if (!companyId) throw createServiceError('Company ID is required.', 400);
    const resolvedBranchId = branchId ? Number(branchId) : null;

    const { rows } = await db.query(`
        SELECT l.*, ag.group_name, ag.group_code, ag.system_group_code, ag.nature
        FROM ledgers l
        LEFT JOIN account_groups ag ON l.group_id = ag.group_id
        WHERE l.company_id = $1
          AND ($2::BIGINT IS NULL OR l.branch_id = $2::BIGINT)
          AND l.is_active = TRUE
          AND COALESCE(l.is_reserved_system_account, FALSE) = FALSE
        ORDER BY l.ledger_name ASC
    `, [companyId, resolvedBranchId]);

    const enriched = await enrichLedgersWithAncestry(db, companyId, rows, resolvedBranchId);
    const category = normalizeVoucherBaseCategory(voucherType);
    const q = String(search || '').trim().toLowerCase();

    return enriched.filter((ledger) => {
        if (!isLedgerEligibleForVoucherCategory(ledger, category, role)) return false;
        if (!q) return true;
        return (
            (ledger.ledger_name || '').toLowerCase().includes(q) ||
            (ledger.alias || '').toLowerCase().includes(q) ||
            (ledger.ledger_code || '').toLowerCase().includes(q) ||
            (ledger.group_name || '').toLowerCase().includes(q) ||
            (ledger.hierarchy_path || '').toLowerCase().includes(q)
        );
    });
};

/**
 * Validate complete double-entry voucher payload against mathematical balance,
 * exact decimal precision, active company ownership, reserved-account protection,
 * group-aware voucher category rules, duplicate reversal protection, and bill allocations.
 */
export const validateVoucherPayload = async (
    db,
    companyId,
    {
        voucherTypeCode,
        lines = [],
        billAllocations = [],
        sourceModule = 'MANUAL',
        originalVoucherId = null,
        existingVoucherId = null,
        branchId = null
    } = {}
) => {
    if (!companyId) throw createServiceError('Company ID is required.', 400);
    if (!voucherTypeCode) throw createServiceError('Voucher Type is required.', 400);
    if (!Array.isArray(lines) || lines.length < 2) {
        throw createServiceError('A valid double-entry voucher requires at least 2 ledger lines.', 400);
    }

    const baseCategory = normalizeVoucherBaseCategory(voucherTypeCode);

    let totalDebitScaled = 0;
    let totalCreditScaled = 0;

    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const drScaled = scaleTo4(line.debit_amount || 0);
        const crScaled = scaleTo4(line.credit_amount || 0);

        if (!Number.isFinite(drScaled) || !Number.isFinite(crScaled) || drScaled < 0 || crScaled < 0) {
            throw createServiceError(`Line ${i + 1}: Debit and Credit amounts must be valid non-negative numbers.`, 400);
        }
        if (drScaled > 0 && crScaled > 0) {
            throw createServiceError(`Line ${i + 1}: A single voucher line cannot have both Debit and Credit amounts.`, 400);
        }
        if (drScaled === 0 && crScaled === 0) {
            throw createServiceError(`Line ${i + 1}: Each voucher line must have a non-zero Debit or Credit amount.`, 400);
        }
        if (!line.ledger_id) {
            throw createServiceError(`Line ${i + 1}: Ledger ID is required.`, 400);
        }

        totalDebitScaled += drScaled;
        totalCreditScaled += crScaled;
    }

    if (totalDebitScaled <= 0 || totalDebitScaled !== totalCreditScaled) {
        throw createServiceError(
            `Double entry mismatch! Total Debit (₹${(totalDebitScaled / 10000).toFixed(2)}) must equal Total Credit (₹${(totalCreditScaled / 10000).toFixed(2)}).`,
            400
        );
    }

    // 1. Validate company & branch ownership, active status, and block routine posting to Profit & Loss A/c
    const ledgerIds = lines.map((l) => Number(l.ledger_id));
    const ledgerRows = await validateVoucherLedgersForPosting(db, companyId, ledgerIds, sourceModule, branchId);

    // 2. Enrich ledgers with full recursive group ancestry & capabilities
    const enrichedLedgers = await enrichLedgersWithAncestry(db, companyId, ledgerRows, branchId);
    const enrichedById = new Map(enrichedLedgers.map((l) => [Number(l.ledger_id), l]));

    // 3. Enforce group-aware voucher category rules
    const lineLedgers = lines.map((l) => ({
        line: l,
        ledger: enrichedById.get(Number(l.ledger_id)),
        drScaled: scaleTo4(l.debit_amount || 0),
        crScaled: scaleTo4(l.credit_amount || 0)
    }));

    if (baseCategory === 'CONTRA') {
        const distinctLedgerIds = new Set(ledgerIds);
        if (distinctLedgerIds.size < 2) {
            throw createServiceError('Contra voucher must transfer funds between two distinct Cash or Bank accounts.', 400);
        }
        for (const item of lineLedgers) {
            if (!isLedgerEligibleForVoucherCategory(item.ledger, 'CONTRA', 'ANY')) {
                throw createServiceError(
                    `Ledger "${item.ledger.ledger_name}" (${item.ledger.hierarchy_path || item.ledger.group_name}) is not a Cash-in-hand, Bank Account, or Bank OD account allowed in Contra vouchers.`,
                    400
                );
            }
        }
    } else if (baseCategory === 'PAYMENT') {
        const hasSettlementAccount = lineLedgers.some(
            (item) => item.ledger.capabilities?.is_cash || item.ledger.capabilities?.is_bank
        );
        if (!hasSettlementAccount) {
            throw createServiceError(
                'Payment voucher must include at least one Cash-in-hand, Bank Account, or Bank OD A/c ledger.',
                400
            );
        }
        for (const item of lineLedgers) {
            if (!isLedgerEligibleForVoucherCategory(item.ledger, 'PAYMENT', 'ANY')) {
                throw createServiceError(
                    `Ledger "${item.ledger.ledger_name}" (${item.ledger.group_name}) cannot be posted directly inside a Payment voucher.`,
                    400
                );
            }
        }
    } else if (baseCategory === 'RECEIPT') {
        const hasSettlementAccount = lineLedgers.some(
            (item) => item.ledger.capabilities?.is_cash || item.ledger.capabilities?.is_bank
        );
        if (!hasSettlementAccount) {
            throw createServiceError(
                'Receipt voucher must include at least one Cash-in-hand, Bank Account, or Bank OD A/c ledger.',
                400
            );
        }
        for (const item of lineLedgers) {
            if (!isLedgerEligibleForVoucherCategory(item.ledger, 'RECEIPT', 'ANY')) {
                throw createServiceError(
                    `Ledger "${item.ledger.ledger_name}" (${item.ledger.group_name}) cannot be posted directly inside a Receipt voucher.`,
                    400
                );
            }
        }
    } else if (['SALES', 'PURCHASE', 'CREDIT_NOTE', 'DEBIT_NOTE'].includes(baseCategory)) {
        for (const item of lineLedgers) {
            if (!isLedgerEligibleForVoucherCategory(item.ledger, baseCategory, 'ANY')) {
                throw createServiceError(
                    `Ledger "${item.ledger.ledger_name}" (${item.ledger.hierarchy_path || item.ledger.group_name}) is not eligible for ${baseCategory.replace('_', ' ')} vouchers.`,
                    400
                );
            }
        }
    }

    // 4. Credit Note / Debit Note original voucher reference & duplicate adjustment check
    if (originalVoucherId) {
        const origRes = await db.query(
            `SELECT voucher_id, voucher_number, is_posted, COALESCE(is_cancelled, FALSE) AS is_cancelled, is_reversed
             FROM vouchers WHERE voucher_id = $1 AND company_id = $2`,
            [originalVoucherId, companyId]
        );
        if (origRes.rows.length === 0) {
            throw createServiceError('Referenced original voucher does not belong to this company.', 404);
        }
        const orig = origRes.rows[0];
        if (!orig.is_posted || orig.is_cancelled || orig.is_reversed) {
            throw createServiceError(`Original voucher "${orig.voucher_number}" is not active/posted and cannot be adjusted.`, 400);
        }
        if (['CREDIT_NOTE', 'DEBIT_NOTE'].includes(baseCategory)) {
            const dupAdj = await db.query(`
                SELECT voucher_id, voucher_number
                FROM vouchers
                WHERE company_id = $1
                  AND original_voucher_id = $2
                  AND is_posted = TRUE
                  AND COALESCE(is_cancelled, FALSE) = FALSE
                  AND is_reversed = FALSE
                  AND ($3::BIGINT IS NULL OR voucher_id <> $3)
                LIMIT 1
            `, [companyId, originalVoucherId, existingVoucherId]);
            if (dupAdj.rows.length > 0) {
                throw createServiceError(
                    `Original voucher "${orig.voucher_number}" already has an active adjustment voucher (${dupAdj.rows[0].voucher_number}).`,
                    409
                );
            }
        }
    }

    // 5. Bill-wise allocation sanity validation
    if (Array.isArray(billAllocations) && billAllocations.length > 0) {
        const lineScaledByLedger = new Map();
        for (const item of lineLedgers) {
            const lid = Number(item.ledger.ledger_id);
            lineScaledByLedger.set(lid, (lineScaledByLedger.get(lid) || 0) + item.drScaled + item.crScaled);
        }
        const allocByLedger = new Map();
        for (const ba of billAllocations) {
            const lid = Number(ba.ledger_id);
            const amtScaled = scaleTo4(ba.amount || ba.allocated_amount || 0);
            if (!lineScaledByLedger.has(lid)) {
                throw createServiceError(`Bill allocation references ledger ${lid} which is not part of this voucher.`, 400);
            }
            if (!Number.isFinite(amtScaled) || amtScaled <= 0) {
                throw createServiceError('Bill allocation amount must be positive.', 400);
            }
            allocByLedger.set(lid, (allocByLedger.get(lid) || 0) + amtScaled);
        }
        for (const [lid, allocTotal] of allocByLedger.entries()) {
            const lineTotal = lineScaledByLedger.get(lid) || 0;
            if (allocTotal > lineTotal) {
                const lName = enrichedById.get(lid)?.ledger_name || lid;
                throw createServiceError(`Total bill-wise allocation for "${lName}" exceeds its voucher line amount.`, 400);
            }
        }
    }

    return {
        baseCategory,
        totalDebit: +(totalDebitScaled / 10000).toFixed(4),
        totalCredit: +(totalCreditScaled / 10000).toFixed(4),
        enrichedById
    };
};

export default {
    scaleTo4,
    normalizeVoucherBaseCategory,
    isLedgerEligibleForVoucherCategory,
    getEligibleLedgersForVoucher,
    validateVoucherPayload
};
