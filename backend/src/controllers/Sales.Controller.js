import pool from '../config/database.js';
import { applyLedgerBalance, resolveFinancialYearForDate } from '../services/AccountingPosting.js';
import { resolveTaxRates } from '../services/TaxMaster.js';
import { resolveFilterGroupIds } from '../services/LedgerService.js';
import { recalculateLedgerBalance } from './Accounting.Controller.js';

// Helper: Sanitize foreign keys / BigInt IDs (convert empty string, 'null', etc. to null)
const sanitizeId = (id) => {
    if (id === undefined || id === null) return null;
    const str = String(id).trim();
    if (str === '' || str === 'null' || str === 'undefined') return null;
    return str;
};

// Helper: Ensure employee ID exists to avoid foreign key violations with stale tokens or super admins
const getValidEmployeeId = async (client, employeeId) => {
    const cleanId = sanitizeId(employeeId);
    if (!cleanId) return null;
    const res = await client.query('SELECT employee_id FROM employees WHERE employee_id = $1 LIMIT 1', [cleanId]);
    return res.rows.length > 0 ? res.rows[0].employee_id : null;
};

// Helper: Round currency to 2 decimal places safely
const round2 = (value) => Math.round((Number(value || 0) + Number.EPSILON) * 100) / 100;

// Helper: Resolve standard tax / round-off ledger (prefer canonical seeded code, fallback to legacy code)
export const resolveSalesAuxLedger = async (client, companyId, {
    primaryCode,
    fallbackCode = null,
    name,
    taxType = 'NONE',
    groupCodes = ['GRP-TAXES', 'DUTIES_TAXES', 'DUTIES_AND_TAXES'],
    normalSide = 'CR'
}) => {
    const codes = fallbackCode ? [primaryCode, fallbackCode] : [primaryCode];
    const existing = await client.query(
        `SELECT ledger_id FROM ledgers
         WHERE company_id = $1 AND ledger_code = ANY($2)
         ORDER BY (ledger_code = $3) DESC, ledger_id ASC
         LIMIT 1`,
        [companyId, codes, primaryCode]
    );
    if (existing.rows.length > 0) return existing.rows[0].ledger_id;

    const normalizedGroupCodes = Array.from(new Set([
        ...groupCodes.map((c) => String(c || '').toUpperCase()),
        ...(groupCodes.some((c) => String(c || '').toUpperCase().includes('TAX')) ? ['DUTIES_TAXES'] : []),
        ...(groupCodes.some((c) => String(c || '').toUpperCase().includes('INDIR')) ? ['INDIRECT_EXPENSES'] : []),
        ...(groupCodes.some((c) => String(c || '').toUpperCase().includes('SALES')) ? ['SALES_ACCOUNTS'] : [])
    ]));
    const grp = await client.query(
        `SELECT group_id FROM account_groups
         WHERE (company_id = $1 OR company_id IS NULL)
           AND (UPPER(COALESCE(system_group_code, '')) = ANY($2) OR UPPER(group_code) = ANY($2))
         ORDER BY (company_id = $1) DESC NULLS LAST, (system_group_code IS NOT NULL) DESC
         LIMIT 1`,
        [companyId, normalizedGroupCodes]
    );
    const gid = grp.rows[0]?.group_id;
    const created = await client.query(
        `INSERT INTO ledgers (company_id, group_id, ledger_name, ledger_code, opening_balance_type, current_balance_type, tax_type)
         VALUES ($1, $2, $3, $4, $5, $5, $6)
         RETURNING ledger_id`,
        [companyId, gid, name, primaryCode, normalSide, taxType]
    );
    return created.rows[0].ledger_id;
};

// Pure helper: Split a collected payment amount into ex-tax Sales Revenue, Output GST taxes, and Round-Off
export const splitReceiptAllocationByTax = (invoice, allocatedAmount) => {
    const allocAmt = round2(allocatedAmount);
    if (allocAmt <= 0 || !invoice) {
        return { salesRevenue: 0, cgst: 0, sgst: 0, igst: 0, roundOff: 0, totalTax: 0 };
    }

    const netTotal = round2(invoice.net_total_amount);
    const cgstTotal = round2(invoice.total_cgst_amount);
    const sgstTotal = round2(invoice.total_sgst_amount);
    const igstTotal = round2(invoice.total_igst_amount);
    const roundOffTotal = round2(invoice.round_off_amount);

    if (netTotal <= 0) {
        return { salesRevenue: allocAmt, cgst: 0, sgst: 0, igst: 0, roundOff: 0, totalTax: 0 };
    }

    const prevPaid = Math.max(0, round2(invoice.paid_amount));
    const newPaid = round2(prevPaid + allocAmt);
    const prevRatio = Math.min(1, Math.max(0, prevPaid / netTotal));
    const newRatio = newPaid >= netTotal - 0.01 ? 1 : Math.min(1, Math.max(0, newPaid / netTotal));

    const cgst = round2(round2(cgstTotal * newRatio) - round2(cgstTotal * prevRatio));
    const sgst = round2(round2(sgstTotal * newRatio) - round2(sgstTotal * prevRatio));
    const igst = round2(round2(igstTotal * newRatio) - round2(igstTotal * prevRatio));
    const roundOff = round2(round2(roundOffTotal * newRatio) - round2(roundOffTotal * prevRatio));
    const totalTax = round2(cgst + sgst + igst);
    const salesRevenue = round2(allocAmt - totalTax - roundOff);

    return { salesRevenue, cgst, sgst, igst, roundOff, totalTax };
};

// Helper: Generate sequential invoice / quotation / order numbers
const generateDocNumber = async (client, companyId, prefix) => {
    const year = new Date().getFullYear();
    const countRes = await client.query(
        `SELECT COUNT(*)::INT AS cnt FROM sales_invoices WHERE company_id = $1 AND invoice_number LIKE $2`,
        [companyId, `${prefix}-${year}-%`]
    );
    const seq = (countRes.rows[0].cnt + 1).toString().padStart(4, '0');
    return `${prefix}-${year}-${seq}`;
};

// =========================================================================
// 1. SALES INVOICE (Tax Invoice + Double-Entry Accounting Voucher + GST)
// =========================================================================
export const createSalesInvoice = async (req, res) => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        const {
            customer_id: requestCustomerId,
            invoice_date = new Date().toISOString().split('T')[0],
            due_date,
            items: requestItems = [], // [{ product_id, quantity, unit_rate, discount_percentage }]
            freight_charges = 0,
            other_charges = 0,
            sales_order_id = null,
            quotation_id = null,
            quotation_edit_mode = false,
            terms_and_conditions,
            invoice_type = 'TAX_INVOICE',
            narration = null
        } = req.body;
        const cleanNarration = narration && String(narration).trim() !== '' ? String(narration).trim() : null;

        const companyId = sanitizeId(req.body.company_id || req.user?.company_id);
        const branchId = sanitizeId(req.body.branch_id || req.user?.branch_id);
        const createdBy = await getValidEmployeeId(client, req.user?.employee_id);
        let customer_id = sanitizeId(requestCustomerId);
        const cleanSalesOrderId = sanitizeId(sales_order_id);
        const cleanQuotationId = sanitizeId(quotation_id);
        let items = requestItems;
        let quotation = null;

        if (cleanQuotationId) {
            const quotationRes = await client.query(`
                SELECT * FROM quotations
                WHERE quotation_id = $1 AND company_id = $2
                FOR UPDATE
            `, [cleanQuotationId, companyId]);
            if (quotationRes.rows.length === 0) {
                throw new Error('Quotation not found.');
            }
            quotation = quotationRes.rows[0];
            if (quotation.status !== 'DRAFT') {
                throw new Error(`Quotation cannot be invoiced from status ${quotation.status}.`);
            }

            const existingInvoice = await client.query(
                `SELECT sales_invoice_id FROM sales_invoices WHERE quotation_id = $1 LIMIT 1`,
                [cleanQuotationId]
            );
            if (existingInvoice.rows.length > 0) {
                throw new Error('This quotation is already converted to a sales invoice.');
            }

            customer_id = quotation.customer_id;
            if (!quotation_edit_mode) {
                const quotationItems = await client.query(
                    `SELECT product_id, quantity, quoted_rate AS unit_rate, discount_percentage, tax_rate,
                            taxable_amount, cgst_amount, sgst_amount, igst_amount, total_amount
                     FROM quotation_items WHERE quotation_id = $1 ORDER BY line_number`,
                    [quotation_id]
                );
                items = quotationItems.rows;
            }
        }

        if (!companyId || !customer_id || items.length === 0) {
            await client.query('ROLLBACK');
            return res.status(400).json({
                success: false,
                message: 'Company ID, Customer, and at least one item are required.'
            });
        }

        // Fetch Customer Profile + Ledger
        const custRes = await client.query(`
            SELECT cp.*, l.ledger_id, l.ledger_name
            FROM customer_profiles cp
            JOIN ledgers l ON cp.ledger_id = l.ledger_id
            WHERE cp.customer_id = $1
        `, [customer_id]);

        if (custRes.rows.length === 0) {
            await client.query('ROLLBACK');
            return res.status(404).json({ success: false, message: 'Customer not found' });
        }
        const customer = custRes.rows[0];

        // Fetch Company / Supplier State Code (derived from first 2 digits of Company GSTIN)
        let companyStateCode = '27'; // Default Maharashtra if not specified
        const compRes = await client.query(`SELECT gst_no FROM companies WHERE company_id = $1`, [companyId]);
        if (compRes.rows.length > 0 && compRes.rows[0].gst_no && compRes.rows[0].gst_no.length >= 2) {
            companyStateCode = compRes.rows[0].gst_no.substring(0, 2);
        }
        const customerStateCode = customer.billing_state_code || '27';
        const isIntraState = companyStateCode === customerStateCode;

        // Calculate line items with GST
        let totalTaxable = 0;
        let totalDiscount = 0;
        let totalCgst = 0;
        let totalSgst = 0;
        let totalIgst = 0;

        const calculatedItems = [];

        for (let i = 0; i < items.length; i++) {
            const item = items[i];
            const isService = item.item_type === 'SERVICE' || Boolean(item.service_id) || (!item.product_id && item.service_id);

            let itemName = '';
            let itemCode = '';
            let hsnSacCode = '';
            let defaultRate = 0;
            let defaultGst = 18;
            let defaultUom = isService ? 'HRS' : 'PCS';
            let productId = null;
            let serviceId = null;

            if (isService) {
                const sId = item.service_id || item.product_id; // In case passed in item_id
                const sRes = await client.query(`SELECT * FROM services WHERE service_id = $1`, [sId]);
                if (sRes.rows.length === 0) {
                    await client.query('ROLLBACK');
                    return res.status(400).json({ success: false, message: `Service ID ${sId} not found` });
                }
                const service = sRes.rows[0];
                serviceId = service.service_id;
                itemName = service.service_name;
                itemCode = service.service_code;
                hsnSacCode = service.sac_code || service.hsn_code || '9983';
                defaultRate = parseFloat(service.service_charge) || parseFloat(service.selling_price) || 0;
                defaultGst = parseFloat(service.gst_rate ?? 18);
                defaultUom = service.unit_of_measure || 'HRS';
            } else {
                const pRes = await client.query(`SELECT * FROM products WHERE product_id = $1`, [item.product_id]);
                if (pRes.rows.length === 0) {
                    await client.query('ROLLBACK');
                    return res.status(400).json({ success: false, message: `Product ID ${item.product_id} not found` });
                }
                const product = pRes.rows[0];
                productId = product.product_id;
                itemName = product.product_name;
                itemCode = product.product_code || product.code;
                hsnSacCode = product.hsn_code || '9988';
                defaultRate = parseFloat(product.selling_price) || parseFloat(product.price) || 0;
                defaultGst = parseFloat(product.gst_rate ?? 18);
                defaultUom = product.unit_of_measure || 'PCS';
            }

            const qty = parseFloat(item.quantity) || 1;
            const rate = item.unit_rate !== undefined && item.unit_rate !== '' ? parseFloat(item.unit_rate) : defaultRate;
            const discPct = parseFloat(item.discount_percentage) || 0;

            const gross = qty * rate;
            const discAmt = +(gross * (discPct / 100)).toFixed(2);
            const taxable = quotation && !quotation_edit_mode
                ? parseFloat(item.taxable_amount || 0)
                : +(gross - discAmt).toFixed(2);

            // Default GST tax rate
            const gstRate = parseFloat(item.tax_rate !== undefined ? item.tax_rate : defaultGst);
            const masterRates = await resolveTaxRates(client, companyId, gstRate);
            let cgstRate = 0, sgstRate = 0, igstRate = 0;
            let cgstAmt = 0, sgstAmt = 0, igstAmt = 0;

            if (quotation && !quotation_edit_mode) {
                cgstRate = taxable ? +((parseFloat(item.cgst_amount || 0) / taxable) * 100).toFixed(2) : 0;
                sgstRate = taxable ? +((parseFloat(item.sgst_amount || 0) / taxable) * 100).toFixed(2) : 0;
                igstRate = taxable ? +((parseFloat(item.igst_amount || 0) / taxable) * 100).toFixed(2) : 0;
                cgstAmt = parseFloat(item.cgst_amount || 0);
                sgstAmt = parseFloat(item.sgst_amount || 0);
                igstAmt = parseFloat(item.igst_amount || 0);
            } else if (isIntraState) {
                cgstRate = masterRates.cgst;
                sgstRate = masterRates.sgst;
                cgstAmt = +(taxable * (cgstRate / 100)).toFixed(2);
                sgstAmt = +(taxable * (sgstRate / 100)).toFixed(2);
            } else {
                igstRate = masterRates.igst || masterRates.total;
                igstAmt = +(taxable * (igstRate / 100)).toFixed(2);
            }

            const itemTotal = quotation && !quotation_edit_mode && item.total_amount !== undefined
                ? parseFloat(item.total_amount)
                : +(taxable + cgstAmt + sgstAmt + igstAmt).toFixed(2);

            totalTaxable += taxable;
            totalDiscount += discAmt;
            totalCgst += cgstAmt;
            totalSgst += sgstAmt;
            totalIgst += igstAmt;

            calculatedItems.push({
                item_type: isService ? 'SERVICE' : 'PRODUCT',
                product_id: productId,
                service_id: serviceId,
                item_name: itemName,
                item_code: itemCode,
                hsn_sac_code: item.hsn_sac_code || hsnSacCode,
                quantity: qty,
                unit_of_measure: item.unit_of_measure || defaultUom,
                unit_rate: rate,
                discount_percentage: discPct,
                discount_amount: discAmt,
                taxable_amount: taxable,
                tax_rate: gstRate,
                cgst_rate: cgstRate,
                cgst_amount: cgstAmt,
                sgst_rate: sgstRate,
                sgst_amount: sgstAmt,
                igst_rate: igstRate,
                igst_amount: igstAmt,
                total_amount: itemTotal
            });
        }

        totalTaxable = round2(totalTaxable);
        totalDiscount = round2(totalDiscount);
        totalCgst = round2(totalCgst);
        totalSgst = round2(totalSgst);
        totalIgst = round2(totalIgst);

        const freight = round2(freight_charges);
        const other = round2(other_charges);
        const subtotal = round2(totalTaxable + totalCgst + totalSgst + totalIgst + freight + other);
        const roundedTotal = quotation && !quotation_edit_mode
            ? parseFloat(quotation.net_amount)
            : Math.round(subtotal);
        const roundOff = +(roundedTotal - subtotal).toFixed(2);
        const salesCreditAmount = round2(totalTaxable + freight + other);

        // Fetch / Ensure General Sales Ledger
        const salesLedRes = await client.query(
            `SELECT ledger_id FROM ledgers WHERE company_id = $1 AND (ledger_code = 'LED-SALES-GEN' OR ledger_code = 'SALES_GEN') ORDER BY (ledger_code = 'LED-SALES-GEN') DESC LIMIT 1`,
            [companyId]
        );
        let salesLedgerId;
        if (salesLedRes.rows.length === 0) {
            // Find Sales Accounts group
            const grpRes = await client.query(`SELECT group_id FROM account_groups WHERE (company_id = $1 OR company_id IS NULL) AND (system_group_code = 'SALES_ACCOUNTS' OR group_code IN ('GRP-SALES', 'SALES_ACCOUNTS')) ORDER BY (company_id = $1) DESC NULLS LAST LIMIT 1`, [companyId]);
            const gid = grpRes.rows[0]?.group_id;
            const newLed = await client.query(`
                INSERT INTO ledgers (company_id, group_id, ledger_name, ledger_code, opening_balance_type, current_balance_type)
                VALUES ($1, $2, 'General Sales Account', 'LED-SALES-GEN', 'CR', 'CR') RETURNING ledger_id
            `, [companyId, gid]);
            salesLedgerId = newLed.rows[0].ledger_id;
        } else {
            salesLedgerId = salesLedRes.rows[0].ledger_id;
        }

        // Generate Invoice Number & Resolve Active Tally Financial Year
        const fyContext = await resolveFinancialYearForDate(client, companyId, invoice_date);
        const invoiceNumber = await generateDocNumber(client, companyId, 'INV');
        const calculatedDueDate = due_date || invoice_date;

        // 1. Insert Sales Invoice Header (Default: UNPAID with full amount in outstanding customer due)
        const isPaidImmediately = Boolean(req.body.is_paid || req.body.payment_received);
        const initialPaid = isPaidImmediately ? roundedTotal : 0.00;
        const initialOutstanding = isPaidImmediately ? 0.00 : roundedTotal;
        const initialPaymentStatus = isPaidImmediately ? 'PAID' : 'UNPAID';

        const invRes = await client.query(`
            INSERT INTO sales_invoices (
                company_id, branch_id, financial_year_id, customer_id, sales_ledger_id,
                invoice_number, invoice_date, due_date, sales_order_id, quotation_id,
                invoice_type, place_of_supply_state_code, currency_code,
                total_taxable_amount, total_discount_amount,
                total_cgst_amount, total_sgst_amount, total_igst_amount,
                freight_charges, other_charges, round_off_amount, net_total_amount,
                paid_amount, outstanding_amount, payment_status, status, narration, created_by
            ) VALUES (
                $1, $2, $3, $4, $5,
                $6, $7, $8, $9, $10,
                $11, $12, 'INR',
                $13, $14,
                $15, $16, $17,
                $18, $19, $20, $21,
                $22, $23, $24, 'POSTED', $25, $26
            ) RETURNING *
        `, [
            companyId, branchId, fyContext.financial_year_id, customer_id, salesLedgerId,
            invoiceNumber, invoice_date, calculatedDueDate, cleanSalesOrderId, cleanQuotationId,
            invoice_type, customerStateCode,
            totalTaxable, totalDiscount,
            totalCgst, totalSgst, totalIgst,
            freight, other, roundOff, roundedTotal,
            initialPaid, initialOutstanding, initialPaymentStatus,
            cleanNarration, createdBy
        ]);
        const invoice = invRes.rows[0];

        // 2. Insert Sales Invoice Items
        for (let i = 0; i < calculatedItems.length; i++) {
            const it = calculatedItems[i];
            await client.query(`
                INSERT INTO sales_invoice_items (
                    sales_invoice_id, line_number, item_type, product_id, service_id,
                    item_name, item_code, hsn_sac_code,
                    quantity, unit_of_measure, unit_rate, discount_percentage, discount_amount,
                    taxable_amount, tax_rate, cgst_rate, cgst_amount, sgst_rate, sgst_amount,
                    igst_rate, igst_amount, total_amount
                ) VALUES (
                    $1, $2, $3, $4, $5,
                    $6, $7, $8,
                    $9, $10, $11, $12, $13,
                    $14, $15, $16, $17, $18, $19,
                    $20, $21, $22
                )
            `, [
                invoice.sales_invoice_id, i + 1, it.item_type || 'PRODUCT', sanitizeId(it.product_id), sanitizeId(it.service_id),
                it.item_name, it.item_code, it.hsn_sac_code,
                it.quantity, it.unit_of_measure, it.unit_rate, it.discount_percentage, it.discount_amount,
                it.taxable_amount, it.tax_rate, it.cgst_rate, it.cgst_amount, it.sgst_rate, it.sgst_amount,
                it.igst_rate, it.igst_amount, it.total_amount
            ]);
        }

        // =====================================================================
        // 3. POST BALANCED DOUBLE-ENTRY ACCOUNTING VOUCHER (SALES)
        // DEBIT: Customer Ledger (Total Amount)
        // CREDIT: General Sales Ledger (Taxable Amount)
        // CREDIT: CGST Output (if any)
        // CREDIT: SGST Output (if any)
        // CREDIT: IGST Output (if any)
        // CREDIT/DEBIT: Round Off (if any)
        // =====================================================================
        const vtRes = await client.query(
            `SELECT voucher_type_id FROM voucher_types
             WHERE (company_id = $1 OR company_id IS NULL)
               AND voucher_type_code IN ('VCH-SALES', 'SALES')
             ORDER BY (company_id = $1) DESC NULLS LAST
             LIMIT 1`,
            [companyId]
        );
        const voucherTypeId = vtRes.rows[0]?.voucher_type_id;

        const countV = await client.query(`SELECT COUNT(*)::INT AS cnt FROM vouchers WHERE company_id = $1`, [companyId]);
        const vNum = `V-SAL-${new Date().getFullYear()}-${(countV.rows[0].cnt + 1).toString().padStart(4, '0')}`;

        const voucherNarration = cleanNarration || `Sales Invoice ${invoiceNumber} issued to ${customer.trade_name}`;
        // Always post finalized Sales Invoices immediately on issuance (Tally accrual accounting)
        const voucherRes = await client.query(`
            INSERT INTO vouchers (
                company_id, branch_id, financial_year_id, voucher_type_id, voucher_number, voucher_date,
                reference_number, reference_date, narration, source_module, source_document_id,
                is_posted, created_by, posted_by, posted_at
            ) VALUES (
                $1, $2, $3, $4, $5, $6,
                $7, $6, $8, 'SALES_INVOICE', $9,
                TRUE, $10, $10, CURRENT_TIMESTAMP
            ) RETURNING *
        `, [
            companyId, branchId, fyContext.financial_year_id, voucherTypeId, vNum, invoice_date,
            invoiceNumber, voucherNarration,
            invoice.sales_invoice_id, createdBy
        ]);
        const voucher = voucherRes.rows[0];

        // Voucher Lines
        let lineNo = 1;

        // Line 1: Customer Bill Reference
        const custVl = await client.query(`
            INSERT INTO voucher_lines (
                voucher_id, line_number, ledger_id, debit_amount, credit_amount, narration
            ) VALUES ($1, $2, $3, $4, 0.00, $5) RETURNING line_id
        `, [voucher.voucher_id, lineNo++, customer.ledger_id, roundedTotal, `Bill: ${invoiceNumber}`]);

        // Bill Allocation: NEW_REF for Customer Outstanding Due
        await client.query(`
            INSERT INTO bill_allocations (
                voucher_line_id, ledger_id, reference_type, bill_reference_no,
                amount, dr_cr, due_date
            ) VALUES ($1, $2, 'NEW_REF', $3, $4, 'DR', $5)
        `, [custVl.rows[0].line_id, customer.ledger_id, invoiceNumber, roundedTotal, calculatedDueDate]);

        // Line 2: Sales Revenue Ledger (strictly ex-tax: taxable value + non-tax freight/other charges)
        if (salesCreditAmount > 0) {
            await client.query(`
                INSERT INTO voucher_lines (
                    voucher_id, line_number, ledger_id, debit_amount, credit_amount, narration
                ) VALUES ($1, $2, $3, 0.00, $4, 'Sales Revenue (Ex-Tax)')
            `, [voucher.voucher_id, lineNo++, salesLedgerId, salesCreditAmount]);
        }

        const touchedLedgers = new Set([customer.ledger_id, salesLedgerId]);

        // Line 3: CGST Output (if intra-state)
        if (totalCgst > 0) {
            const cgstLedgerId = await resolveSalesAuxLedger(client, companyId, {
                primaryCode: 'LED-TAX-OUT-CGST',
                fallbackCode: 'CGST_OUT',
                name: 'Output CGST',
                taxType: 'CGST',
                groupCodes: ['GRP-TAXES', 'DUTIES_TAXES', 'DUTIES_AND_TAXES'],
                normalSide: 'CR'
            });
            await client.query(`
                INSERT INTO voucher_lines (
                    voucher_id, line_number, ledger_id, debit_amount, credit_amount, narration
                ) VALUES ($1, $2, $3, 0.00, $4, 'CGST Output')
            `, [voucher.voucher_id, lineNo++, cgstLedgerId, totalCgst]);
            touchedLedgers.add(cgstLedgerId);
        }

        // Line 4: SGST Output (if intra-state)
        if (totalSgst > 0) {
            const sgstLedgerId = await resolveSalesAuxLedger(client, companyId, {
                primaryCode: 'LED-TAX-OUT-SGST',
                fallbackCode: 'SGST_OUT',
                name: 'Output SGST',
                taxType: 'SGST',
                groupCodes: ['GRP-TAXES', 'DUTIES_TAXES', 'DUTIES_AND_TAXES'],
                normalSide: 'CR'
            });
            await client.query(`
                INSERT INTO voucher_lines (
                    voucher_id, line_number, ledger_id, debit_amount, credit_amount, narration
                ) VALUES ($1, $2, $3, 0.00, $4, 'SGST Output')
            `, [voucher.voucher_id, lineNo++, sgstLedgerId, totalSgst]);
            touchedLedgers.add(sgstLedgerId);
        }

        // Line 5: IGST Output (if inter-state)
        if (totalIgst > 0) {
            const igstLedgerId = await resolveSalesAuxLedger(client, companyId, {
                primaryCode: 'LED-TAX-OUT-IGST',
                fallbackCode: 'IGST_OUT',
                name: 'Output IGST',
                taxType: 'IGST',
                groupCodes: ['GRP-TAXES', 'DUTIES_TAXES', 'DUTIES_AND_TAXES'],
                normalSide: 'CR'
            });
            await client.query(`
                INSERT INTO voucher_lines (
                    voucher_id, line_number, ledger_id, debit_amount, credit_amount, narration
                ) VALUES ($1, $2, $3, 0.00, $4, 'IGST Output')
            `, [voucher.voucher_id, lineNo++, igstLedgerId, totalIgst]);
            touchedLedgers.add(igstLedgerId);
        }

        // Line 6: Round Off (if any)
        if (roundOff !== 0) {
            const roLedgerId = await resolveSalesAuxLedger(client, companyId, {
                primaryCode: 'LED-ROUND-OFF',
                fallbackCode: 'ROUND_OFF',
                name: 'Round Off Account',
                taxType: 'NONE',
                groupCodes: ['GRP-INDIR-EXP', 'INDIRECT_EXPENSES', 'GRP-TAXES'],
                normalSide: 'DR'
            });
            const roDebit = roundOff < 0 ? Math.abs(roundOff) : 0;
            const roCredit = roundOff > 0 ? roundOff : 0;
            await client.query(`
                INSERT INTO voucher_lines (
                    voucher_id, line_number, ledger_id, debit_amount, credit_amount, narration
                ) VALUES ($1, $2, $3, $4, $5, 'Round Off')
            `, [voucher.voucher_id, lineNo++, roLedgerId, roDebit, roCredit]);
            touchedLedgers.add(roLedgerId);
        }

        // Update Invoice with Accounting Voucher Reference
        await client.query(`
            UPDATE sales_invoices 
            SET accounting_voucher_id = $1 
            WHERE sales_invoice_id = $2
        `, [voucher.voucher_id, invoice.sales_invoice_id]);

        // Update live ledger balances immediately when finalized Sales Invoice is posted
        for (const lid of touchedLedgers) {
            await recalculateLedgerBalance(client, lid, companyId);
        }

        if (cleanQuotationId) {
            await client.query(
                `UPDATE quotations SET status = 'CONVERTED', updated_at = CURRENT_TIMESTAMP WHERE quotation_id = $1`,
                [cleanQuotationId]
            );
        }

        await client.query('COMMIT');

        return res.status(201).json({
            success: true,
            message: 'Sales Invoice created & posted into Double-Entry Ledger successfully',
            data: {
                ...invoice,
                accounting_voucher_id: voucher.voucher_id,
                voucher_number: voucher.voucher_number,
                items: calculatedItems
            }
        });

    } catch (error) {
        await client.query('ROLLBACK');
        console.error('Error in createSalesInvoice:', error);
        return res.status(error.statusCode || 500).json({ success: false, message: error.message || 'Internal Server Error' });
    } finally {
        client.release();
    }
};

// 2. Get All Sales Invoices
export const getSalesInvoices = async (req, res) => {
    try {
        const companyId = req.scopeCompanyId || req.query.company_id || req.user?.company_id;
        const branchId = req.scopeBranchId || req.query.branch_id || req.user?.branch_id || null;
        const customerId = req.query.customer_id;
        const paymentStatus = req.query.payment_status;
        const search = req.query.search;

        let query = `
            SELECT
                si.*,
                cp.trade_name AS customer_name,
                cp.customer_code,
                cp.phone AS customer_phone,
                COALESCE(si.narration, v.narration) AS narration,
                v.voucher_number
            FROM sales_invoices si
            JOIN customer_profiles cp ON si.customer_id = cp.customer_id
            LEFT JOIN vouchers v ON si.accounting_voucher_id = v.voucher_id
            WHERE si.company_id = $1
        `;
        const params = [companyId];
        if (branchId) {
            params.push(Number(branchId));
            query += ` AND si.branch_id = $${params.length}`;
        }

        if (customerId) {
            params.push(customerId);
            query += ` AND si.customer_id = $${params.length}`;
        }
        if (paymentStatus) {
            params.push(paymentStatus.toUpperCase());
            query += ` AND si.payment_status = $${params.length}`;
        }
        if (search) {
            params.push(`%${search}%`);
            query += ` AND (si.invoice_number ILIKE $${params.length} OR cp.trade_name ILIKE $${params.length})`;
        }

        query += ` ORDER BY si.invoice_date DESC, si.sales_invoice_id DESC`;

        const result = await pool.query(query, params);
        return res.json({ success: true, count: result.rows.length, data: result.rows });
    } catch (error) {
        console.error('Error in getSalesInvoices:', error);
        return res.status(500).json({ success: false, message: error.message });
    }
};

// 3. Get Single Sales Invoice with Items (strictly company + branch scoped)
export const getSalesInvoiceById = async (req, res) => {
    try {
        const { id } = req.params;
        const companyId = req.scopeCompanyId || req.user?.company_id;
        const branchId = req.scopeBranchId || req.user?.branch_id || null;
        const invRes = await pool.query(`
            SELECT
                si.*,
                cp.trade_name AS customer_name,
                cp.legal_name AS customer_legal_name,
                cp.customer_code,
                cp.gstin AS customer_gstin,
                cp.billing_address_line1,
                cp.billing_city,
                cp.billing_state_code,
                cp.billing_postal_code,
                cp.phone,
                cp.email,
                COALESCE(si.narration, v.narration) AS narration,
                v.voucher_number
            FROM sales_invoices si
            JOIN customer_profiles cp ON si.customer_id = cp.customer_id
            LEFT JOIN vouchers v ON si.accounting_voucher_id = v.voucher_id
            WHERE si.sales_invoice_id = $1 AND si.company_id = $2
              AND ($3::BIGINT IS NULL OR si.branch_id = $3::BIGINT)
        `, [id, companyId, branchId ? Number(branchId) : null]);

        if (invRes.rows.length === 0) {
            return res.status(404).json({ success: false, message: 'Sales invoice not found' });
        }

        const itemsRes = await pool.query(`
            SELECT 
                sii.*,
                COALESCE(sii.item_type, CASE WHEN sii.service_id IS NOT NULL THEN 'SERVICE' ELSE 'PRODUCT' END) AS item_type,
                COALESCE(s.service_name, p.product_name, sii.item_name, 'Item') AS product_name,
                COALESCE(s.service_name, p.product_name, sii.item_name, 'Item') AS item_name,
                COALESCE(s.service_code, p.product_code, p.code, sii.item_code) AS sku,
                COALESCE(s.service_code, p.product_code, p.code, sii.item_code) AS product_code,
                COALESCE(s.category, p.category) AS category
            FROM sales_invoice_items sii
            LEFT JOIN products p ON sii.product_id = p.product_id
            LEFT JOIN services s ON sii.service_id = s.service_id
            WHERE sii.sales_invoice_id = $1
            ORDER BY sii.line_number ASC
        `, [id]);

        return res.json({
            success: true,
            data: {
                ...invRes.rows[0],
                items: itemsRes.rows
            }
        });
    } catch (error) {
        console.error('Error in getSalesInvoiceById:', error);
        return res.status(500).json({ success: false, message: error.message });
    }
};

// =========================================================================
// 4. BILL-WISE RECEIPT SETTLEMENT (Customer Payment & Invoice Matching)
// =========================================================================
export const recordReceiptSettlement = async (req, res) => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        const {
            customer_id,
            payment_mode = 'BANK', // 'BANK' or 'CASH'
            bank_account_id = null,
            payment_ledger_id = null,
            payment_instrument_type = 'NEFT', // CASH, CHEQUE, NEFT, RTGS, IMPS, UPI, CARD
            settlement_date = new Date().toISOString().split('T')[0],
            amount,
            instrument_reference_number,
            narration,
            allocations = [], // [{ invoice_id, allocated_amount }]
            invoices_to_settle = []
        } = req.body;

        const companyId = sanitizeId(req.body.company_id || req.user?.company_id);
        const branchId = sanitizeId(req.body.branch_id || req.user?.branch_id);
        const createdBy = await getValidEmployeeId(client, req.user?.employee_id);
        const cleanCustomerId = sanitizeId(customer_id);

        const receiptAmount = parseFloat(amount);
        if (!companyId || !cleanCustomerId || !receiptAmount || receiptAmount <= 0) {
            await client.query('ROLLBACK');
            return res.status(400).json({
                success: false,
                message: 'Company ID, Customer ID, and a valid Receipt Amount are required.'
            });
        }

        // Fetch customer ledger & profile
        const custRes = await client.query(`
            SELECT cp.*, l.ledger_id, l.ledger_name
            FROM customer_profiles cp 
            JOIN ledgers l ON cp.ledger_id = l.ledger_id 
            WHERE cp.customer_id = $1
        `, [cleanCustomerId]);
        if (custRes.rows.length === 0) {
            await client.query('ROLLBACK');
            return res.status(404).json({ success: false, message: 'Customer not found' });
        }
        const customer = custRes.rows[0];
        const customerLedgerId = customer.ledger_id;

        const rawAllocs = (allocations && allocations.length > 0)
            ? allocations
            : (invoices_to_settle && invoices_to_settle.length > 0)
            ? invoices_to_settle
            : (req.body.invoice_id ? [{ invoice_id: req.body.invoice_id, allocated_amount: receiptAmount }] : []);

        const normalizedAllocations = rawAllocs
            .map((allocation) => ({
                invoice_id: Number(allocation.invoice_id || allocation.sales_invoice_id),
                allocated_amount: round2(allocation.allocated_amount || allocation.amount)
            }))
            .filter((allocation) => Number.isInteger(allocation.invoice_id) && allocation.allocated_amount > 0);

        const invoiceAllocationDetails = [];
        let totalAllocatedRequested = 0;

        for (const allocation of normalizedAllocations) {
            const invoiceRes = await client.query(`
                SELECT si.sales_invoice_id, si.invoice_number, si.outstanding_amount, si.paid_amount,
                       si.net_total_amount, si.total_taxable_amount, si.total_cgst_amount,
                       si.total_sgst_amount, si.total_igst_amount, si.freight_charges,
                       si.other_charges, si.round_off_amount, si.payment_status,
                       si.sales_ledger_id, si.accounting_voucher_id,
                       COALESCE(v.is_posted, FALSE) AS invoice_voucher_posted
                FROM sales_invoices si
                LEFT JOIN vouchers v ON v.voucher_id = si.accounting_voucher_id
                WHERE si.sales_invoice_id = $1
                  AND si.customer_id = $2
                  AND si.company_id = $3
                FOR UPDATE OF si
            `, [allocation.invoice_id, cleanCustomerId, companyId]);

            if (invoiceRes.rows.length === 0) {
                await client.query('ROLLBACK');
                return res.status(400).json({
                    success: false,
                    message: 'The selected invoice does not belong to this customer.'
                });
            }

            const inv = invoiceRes.rows[0];
            const outstandingAmount = Number(inv.outstanding_amount) || 0;
            if (inv.payment_status === 'PAID' || outstandingAmount <= 0) {
                await client.query('ROLLBACK');
                return res.status(400).json({
                    success: false,
                    message: 'The selected invoice is already fully settled.'
                });
            }

            if (allocation.allocated_amount > outstandingAmount + 0.01) {
                await client.query('ROLLBACK');
                return res.status(400).json({
                    success: false,
                    message: `Payment exceeds the selected invoice outstanding amount of ₹${outstandingAmount.toFixed(2)}.`
                });
            }

            totalAllocatedRequested = round2(totalAllocatedRequested + allocation.allocated_amount);
            invoiceAllocationDetails.push({
                invoice: inv,
                allocated_amount: allocation.allocated_amount
            });
        }

        if (normalizedAllocations.length === 1 && Math.abs(totalAllocatedRequested - receiptAmount) > 0.01) {
            await client.query('ROLLBACK');
            return res.status(400).json({
                success: false,
                message: 'The invoice allocation must equal the receipt amount.'
            });
        }

        if (totalAllocatedRequested > receiptAmount + 0.01) {
            await client.query('ROLLBACK');
            return res.status(400).json({
                success: false,
                message: 'Total invoice allocations cannot exceed the receipt amount.'
            });
        }

        const settledInvoice = invoiceAllocationDetails[0]?.invoice || null;

        // Resolve Bank or Cash Payment Ledger
        let targetPaymentLedgerId = null;
        let selectedBankDetails = null;

        if (payment_mode === 'BANK') {
            if (bank_account_id) {
                const baRes = await client.query(`
                    SELECT ba.bank_account_id, ba.ledger_id, ba.bank_name, ba.account_number
                    FROM bank_accounts ba
                    WHERE (ba.bank_account_id::TEXT = $1 OR ba.ledger_id::TEXT = $1)
                      AND ba.company_id = $2 AND ba.is_active = TRUE
                `, [String(bank_account_id), companyId]);
                if (baRes.rows.length > 0) {
                    targetPaymentLedgerId = baRes.rows[0].ledger_id;
                    selectedBankDetails = baRes.rows[0];
                } else {
                    const bankGroupIds = await resolveFilterGroupIds(client, companyId, { groupCode: 'BANK_ACCOUNTS,BANK_OD' });
                    const ledCheck = bankGroupIds?.length
                        ? await client.query(`
                            SELECT l.ledger_id, l.ledger_name, l.ledger_code
                            FROM ledgers l
                            WHERE l.ledger_id::TEXT = $1 AND l.company_id = $2
                              AND l.group_id = ANY($3::BIGINT[]) AND l.is_active = TRUE
                        `, [String(bank_account_id), companyId, bankGroupIds])
                        : { rows: [] };
                    if (ledCheck.rows.length > 0) {
                        targetPaymentLedgerId = ledCheck.rows[0].ledger_id;
                        selectedBankDetails = {
                            bank_account_id: ledCheck.rows[0].ledger_id,
                            bank_name: ledCheck.rows[0].ledger_name,
                            account_number: ledCheck.rows[0].ledger_code,
                            ledger_id: ledCheck.rows[0].ledger_id
                        };
                    }
                }
            }

            if (!targetPaymentLedgerId) {
                const defaultBankRes = await client.query(`
                    SELECT ba.bank_account_id, ba.ledger_id, ba.bank_name, ba.account_number
                    FROM bank_accounts ba
                    WHERE ba.company_id = $1 AND ba.is_active = TRUE
                    ORDER BY ba.bank_account_id ASC LIMIT 1
                `, [companyId]);
                if (defaultBankRes.rows.length > 0) {
                    targetPaymentLedgerId = defaultBankRes.rows[0].ledger_id;
                    selectedBankDetails = defaultBankRes.rows[0];
                } else {
                    const bankGroupIds = await resolveFilterGroupIds(client, companyId, { groupCode: 'BANK_ACCOUNTS,BANK_OD' });
                    const fallbackRes = bankGroupIds?.length
                        ? await client.query(`
                            SELECT l.ledger_id, l.ledger_name, l.ledger_code
                            FROM ledgers l
                            WHERE l.company_id = $1 AND l.group_id = ANY($2::BIGINT[]) AND l.is_active = TRUE
                            ORDER BY (l.ledger_code = 'LED-BANK-MAIN') DESC, l.ledger_id ASC
                            LIMIT 1
                        `, [companyId, bankGroupIds])
                        : { rows: [] };
                    if (fallbackRes.rows.length > 0) {
                        targetPaymentLedgerId = fallbackRes.rows[0].ledger_id;
                        selectedBankDetails = {
                            bank_account_id: fallbackRes.rows[0].ledger_id,
                            bank_name: fallbackRes.rows[0].ledger_name,
                            account_number: fallbackRes.rows[0].ledger_code,
                            ledger_id: fallbackRes.rows[0].ledger_id
                        };
                    }
                }
            }

            if (!targetPaymentLedgerId) {
                await client.query('ROLLBACK');
                return res.status(400).json({
                    success: false,
                    message: 'No registered bank accounts found. Please add a bank account in Ledger & Banking.'
                });
            }
        } else {
            // CASH mode (resolves Cash-in-hand and all nested custom Cash subgroups)
            const cashGroupIds = await resolveFilterGroupIds(client, companyId, { groupCode: 'CASH_IN_HAND' });
            if (payment_ledger_id && cashGroupIds?.length) {
                const ledCheck = await client.query(`
                    SELECT l.ledger_id, l.ledger_name, l.current_balance, l.current_balance_type
                    FROM ledgers l
                    WHERE l.ledger_id::TEXT = $1 AND l.company_id = $2
                      AND l.group_id = ANY($3::BIGINT[]) AND l.is_active = TRUE
                `, [String(payment_ledger_id), companyId, cashGroupIds]);
                if (ledCheck.rows.length > 0) {
                    targetPaymentLedgerId = ledCheck.rows[0].ledger_id;
                }
            }

            if (!targetPaymentLedgerId) {
                const fundedCashRes = cashGroupIds?.length
                    ? await client.query(`
                        SELECT l.ledger_id FROM ledgers l
                        WHERE l.company_id = $1 AND l.group_id = ANY($2::BIGINT[]) AND l.current_balance > 0 AND l.is_active = TRUE
                        ORDER BY l.current_balance DESC
                        LIMIT 1
                    `, [companyId, cashGroupIds])
                    : { rows: [] };
                if (fundedCashRes.rows.length > 0) {
                    targetPaymentLedgerId = fundedCashRes.rows[0].ledger_id;
                } else {
                    const payLedRes = await client.query(
                        `SELECT ledger_id FROM ledgers WHERE company_id = $1 AND (system_role = 'CASH' OR ledger_code = 'LED-CASH-MAIN') AND is_active = TRUE ORDER BY (system_role = 'CASH') DESC LIMIT 1`,
                        [companyId]
                    );
                    if (payLedRes.rows.length > 0) {
                        targetPaymentLedgerId = payLedRes.rows[0].ledger_id;
                    } else if (cashGroupIds?.length) {
                        const fallbackRes = await client.query(`
                            SELECT l.ledger_id FROM ledgers l
                            WHERE l.company_id = $1 AND l.group_id = ANY($2::BIGINT[]) AND l.is_active = TRUE
                            LIMIT 1
                        `, [companyId, cashGroupIds]);
                        targetPaymentLedgerId = fallbackRes.rows[0]?.ledger_id;
                    }
                }
            }

            if (!targetPaymentLedgerId) {
                await client.query('ROLLBACK');
                return res.status(400).json({
                    success: false,
                    message: 'No cash in hand ledger found. Please check Chart of Accounts.'
                });
            }
        }

        // Resolve General Sales Ledger for Income Recognition
        let targetSalesLedgerId = settledInvoice?.sales_ledger_id;
        if (!targetSalesLedgerId) {
            const salesLedRes = await client.query(
                `SELECT ledger_id FROM ledgers WHERE company_id = $1 AND (ledger_code = 'LED-SALES-GEN' OR ledger_code = 'SALES_GEN')`,
                [companyId]
            );
            if (salesLedRes.rows.length > 0) {
                targetSalesLedgerId = salesLedRes.rows[0].ledger_id;
            } else {
                const grpRes = await client.query(`SELECT group_id FROM account_groups WHERE (company_id = $1 OR company_id IS NULL) AND (system_group_code = 'SALES_ACCOUNTS' OR group_code IN ('GRP-SALES', 'SALES_ACCOUNTS')) ORDER BY (company_id = $1) DESC NULLS LAST LIMIT 1`, [companyId]);
                const gid = grpRes.rows[0]?.group_id;
                const newLed = await client.query(`
                    INSERT INTO ledgers (company_id, group_id, ledger_name, ledger_code, opening_balance_type, current_balance_type)
                    VALUES ($1, $2, 'General Sales Account', 'LED-SALES-GEN', 'CR', 'CR') RETURNING ledger_id
                `, [companyId, gid]);
                targetSalesLedgerId = newLed.rows[0].ledger_id;
            }
        }

        // Post Double-Entry Receipt Voucher (VCH-RECEIPT)
        const vtRes = await client.query(
            `SELECT voucher_type_id FROM voucher_types
             WHERE (company_id = $1 OR company_id IS NULL)
               AND voucher_type_code IN ('VCH-RECEIPT', 'RECEIPT')
             ORDER BY (company_id = $1) DESC NULLS LAST
             LIMIT 1`,
            [companyId]
        );
        const voucherTypeId = vtRes.rows[0]?.voucher_type_id;

        const countV = await client.query(`SELECT COUNT(*)::INT AS cnt FROM vouchers WHERE company_id = $1`, [companyId]);
        const vNum = `RCT-${new Date().getFullYear()}-${(countV.rows[0].cnt + 1).toString().padStart(4, '0')}`;

        const receiptNarration = narration || (
            payment_mode === 'BANK' && selectedBankDetails
                ? `Receipt of ₹${receiptAmount.toFixed(2)} from ${customer.trade_name} to ${selectedBankDetails.bank_name} (${selectedBankDetails.account_number})`
                : `Receipt of ₹${receiptAmount.toFixed(2)} from ${customer.trade_name} via ${payment_mode === 'CASH' ? 'Cash in Hand' : 'Bank'}`
        );

        const receiptFyContext = await resolveFinancialYearForDate(client, companyId, settlement_date);

        // 1. Voucher Header (is_posted = TRUE, source_module = 'RECEIPT')
        const voucherRes = await client.query(`
            INSERT INTO vouchers (
                company_id, branch_id, financial_year_id, voucher_type_id, voucher_number, voucher_date,
                reference_number, reference_date, narration, source_module, source_document_id,
                is_posted, created_by, posted_by, posted_at
            ) VALUES (
                $1, $2, $3, $4, $5, $6,
                $7, $6, $8, 'RECEIPT', $9,
                TRUE, $10, $10, CURRENT_TIMESTAMP
            ) RETURNING *
        `, [
            companyId, branchId, receiptFyContext.financial_year_id, voucherTypeId, vNum, settlement_date,
            instrument_reference_number || vNum,
            receiptNarration,
            settledInvoice ? settledInvoice.sales_invoice_id : null,
            createdBy
        ]);
        const voucher = voucherRes.rows[0];

        // 2. Compute Credit Split (Sales Income Ex-Tax vs Output GST Liabilities vs Customer Settlement)
        let lineNo = 1;
        const touchedLedgers = new Set([targetPaymentLedgerId]);
        const salesRevenueByLedger = new Map(); // salesLedgerId -> ex-tax amount
        let customerSettlementCredit = 0;
        let receiptCgstTotal = 0;
        let receiptSgstTotal = 0;
        let receiptIgstTotal = 0;
        let receiptRoundOffTotal = 0;
        let infoSalesRecognized = 0;
        let infoCgstTotal = 0;
        let infoSgstTotal = 0;
        let infoIgstTotal = 0;
        let infoRoundOffTotal = 0;
        let allocatedTotal = 0;

        for (const item of invoiceAllocationDetails) {
            const inv = item.invoice;
            const allocAmt = item.allocated_amount;
            allocatedTotal = round2(allocatedTotal + allocAmt);
            const split = splitReceiptAllocationByTax(inv, allocAmt);

            if (inv.invoice_voucher_posted) {
                // Sales Invoice voucher was already posted at billing time -> settle Customer Receivable only (no duplicate P&L)
                customerSettlementCredit = round2(customerSettlementCredit + allocAmt);
                infoSalesRecognized = round2(infoSalesRecognized + split.salesRevenue);
                infoCgstTotal = round2(infoCgstTotal + split.cgst);
                infoSgstTotal = round2(infoSgstTotal + split.sgst);
                infoIgstTotal = round2(infoIgstTotal + split.igst);
                infoRoundOffTotal = round2(infoRoundOffTotal + split.roundOff);
            } else {
                // Legacy unposted invoice fallback -> recognize ex-tax sales & output GST upon collection
                const invSalesLedgerId = inv.sales_ledger_id || targetSalesLedgerId;
                salesRevenueByLedger.set(
                    invSalesLedgerId,
                    round2((salesRevenueByLedger.get(invSalesLedgerId) || 0) + split.salesRevenue)
                );
                receiptCgstTotal = round2(receiptCgstTotal + split.cgst);
                receiptSgstTotal = round2(receiptSgstTotal + split.sgst);
                receiptIgstTotal = round2(receiptIgstTotal + split.igst);
                receiptRoundOffTotal = round2(receiptRoundOffTotal + split.roundOff);
            }
        }

        const unallocatedAmount = Math.max(0, round2(receiptAmount - allocatedTotal));
        if (unallocatedAmount > 0.005) {
            const explicitTaxRate = parseFloat(req.body.tax_rate || 0);
            const explicitCgst = round2(req.body.cgst_amount || 0);
            const explicitSgst = round2(req.body.sgst_amount || 0);
            const explicitIgst = round2(req.body.igst_amount || 0);
            const explicitTaxTotal = round2(req.body.tax_amount || (explicitCgst + explicitSgst + explicitIgst));

            if (explicitCgst > 0 || explicitSgst > 0 || explicitIgst > 0) {
                const taxablePart = round2(unallocatedAmount - explicitCgst - explicitSgst - explicitIgst);
                salesRevenueByLedger.set(
                    targetSalesLedgerId,
                    round2((salesRevenueByLedger.get(targetSalesLedgerId) || 0) + taxablePart)
                );
                receiptCgstTotal = round2(receiptCgstTotal + explicitCgst);
                receiptSgstTotal = round2(receiptSgstTotal + explicitSgst);
                receiptIgstTotal = round2(receiptIgstTotal + explicitIgst);
            } else if (explicitTaxTotal > 0 && explicitTaxTotal < unallocatedAmount) {
                const halfTax = round2(explicitTaxTotal / 2);
                const otherHalfTax = round2(explicitTaxTotal - halfTax);
                const taxablePart = round2(unallocatedAmount - explicitTaxTotal);
                salesRevenueByLedger.set(
                    targetSalesLedgerId,
                    round2((salesRevenueByLedger.get(targetSalesLedgerId) || 0) + taxablePart)
                );
                receiptCgstTotal = round2(receiptCgstTotal + halfTax);
                receiptSgstTotal = round2(receiptSgstTotal + otherHalfTax);
            } else if (explicitTaxRate > 0) {
                const taxablePart = round2(unallocatedAmount / (1 + explicitTaxRate / 100));
                const taxPart = round2(unallocatedAmount - taxablePart);
                const halfTax = round2(taxPart / 2);
                const otherHalfTax = round2(taxPart - halfTax);
                salesRevenueByLedger.set(
                    targetSalesLedgerId,
                    round2((salesRevenueByLedger.get(targetSalesLedgerId) || 0) + taxablePart)
                );
                receiptCgstTotal = round2(receiptCgstTotal + halfTax);
                receiptSgstTotal = round2(receiptSgstTotal + otherHalfTax);
            } else {
                salesRevenueByLedger.set(
                    targetSalesLedgerId,
                    round2((salesRevenueByLedger.get(targetSalesLedgerId) || 0) + unallocatedAmount)
                );
            }
        }

        // Line 1: DEBIT Bank / Cash Ledger (Total amount collected)
        const line1Narration = payment_mode === 'BANK' && selectedBankDetails
            ? `Deposited to ${selectedBankDetails.bank_name} (${selectedBankDetails.account_number}) ref: ${instrument_reference_number || vNum}`
            : `Received via ${payment_mode} ref: ${instrument_reference_number || vNum}`;

        await client.query(`
            INSERT INTO voucher_lines (
                voucher_id, line_number, ledger_id, debit_amount, credit_amount, narration
            ) VALUES ($1, $2, $3, $4, 0.00, $5)
        `, [voucher.voucher_id, lineNo++, targetPaymentLedgerId, receiptAmount, line1Narration]);

        // Track primary credit line ID for bill allocation linkage
        let primaryCreditLineId = null;

        // Ex-Tax Sales Revenue Credit Line(s)
        for (const [sLedgerId, amountVal] of salesRevenueByLedger.entries()) {
            const amt = round2(amountVal);
            if (Math.abs(amt) < 0.005) continue;
            const salesNarration = settledInvoice
                ? `Sales income (Ex-Tax) from ${customer.trade_name} (Inv: ${settledInvoice.invoice_number})`
                : `Sales income (Ex-Tax) from ${customer.trade_name}`;
            const lineRes = await client.query(`
                INSERT INTO voucher_lines (
                    voucher_id, line_number, ledger_id, debit_amount, credit_amount, narration
                ) VALUES ($1, $2, $3, $4, $5, $6) RETURNING line_id
            `, [
                voucher.voucher_id,
                lineNo++,
                sLedgerId,
                amt < 0 ? Math.abs(amt) : 0.00,
                amt > 0 ? amt : 0.00,
                salesNarration
            ]);
            if (!primaryCreditLineId) primaryCreditLineId = lineRes.rows[0].line_id;
            touchedLedgers.add(sLedgerId);
        }

        // Customer Settlement Credit Line (if invoice was already posted on issuance)
        if (customerSettlementCredit > 0.005) {
            const custLineRes = await client.query(`
                INSERT INTO voucher_lines (
                    voucher_id, line_number, ledger_id, debit_amount, credit_amount, narration
                ) VALUES ($1, $2, $3, 0.00, $4, $5) RETURNING line_id
            `, [voucher.voucher_id, lineNo++, customerLedgerId, customerSettlementCredit, `Receipt from ${customer.trade_name}`]);
            if (!primaryCreditLineId) primaryCreditLineId = custLineRes.rows[0].line_id;
            touchedLedgers.add(customerLedgerId);
        }

        // Output CGST Liability Line (Excluded from Profit)
        if (receiptCgstTotal > 0.005) {
            const cgstLedgerId = await resolveSalesAuxLedger(client, companyId, {
                primaryCode: 'LED-TAX-OUT-CGST',
                fallbackCode: 'CGST_OUT',
                name: 'Output CGST',
                taxType: 'CGST',
                groupCodes: ['GRP-TAXES', 'DUTIES_TAXES', 'DUTIES_AND_TAXES'],
                normalSide: 'CR'
            });
            const taxLineRes = await client.query(`
                INSERT INTO voucher_lines (
                    voucher_id, line_number, ledger_id, debit_amount, credit_amount, narration
                ) VALUES ($1, $2, $3, 0.00, $4, $5) RETURNING line_id
            `, [voucher.voucher_id, lineNo++, cgstLedgerId, receiptCgstTotal, `Output CGST collected${settledInvoice ? ` (Inv: ${settledInvoice.invoice_number})` : ''}`]);
            if (!primaryCreditLineId) primaryCreditLineId = taxLineRes.rows[0].line_id;
            touchedLedgers.add(cgstLedgerId);
        }

        // Output SGST Liability Line (Excluded from Profit)
        if (receiptSgstTotal > 0.005) {
            const sgstLedgerId = await resolveSalesAuxLedger(client, companyId, {
                primaryCode: 'LED-TAX-OUT-SGST',
                fallbackCode: 'SGST_OUT',
                name: 'Output SGST',
                taxType: 'SGST',
                groupCodes: ['GRP-TAXES', 'DUTIES_TAXES', 'DUTIES_AND_TAXES'],
                normalSide: 'CR'
            });
            const taxLineRes = await client.query(`
                INSERT INTO voucher_lines (
                    voucher_id, line_number, ledger_id, debit_amount, credit_amount, narration
                ) VALUES ($1, $2, $3, 0.00, $4, $5) RETURNING line_id
            `, [voucher.voucher_id, lineNo++, sgstLedgerId, receiptSgstTotal, `Output SGST collected${settledInvoice ? ` (Inv: ${settledInvoice.invoice_number})` : ''}`]);
            if (!primaryCreditLineId) primaryCreditLineId = taxLineRes.rows[0].line_id;
            touchedLedgers.add(sgstLedgerId);
        }

        // Output IGST Liability Line (Excluded from Profit)
        if (receiptIgstTotal > 0.005) {
            const igstLedgerId = await resolveSalesAuxLedger(client, companyId, {
                primaryCode: 'LED-TAX-OUT-IGST',
                fallbackCode: 'IGST_OUT',
                name: 'Output IGST',
                taxType: 'IGST',
                groupCodes: ['GRP-TAXES', 'DUTIES_TAXES', 'DUTIES_AND_TAXES'],
                normalSide: 'CR'
            });
            const taxLineRes = await client.query(`
                INSERT INTO voucher_lines (
                    voucher_id, line_number, ledger_id, debit_amount, credit_amount, narration
                ) VALUES ($1, $2, $3, 0.00, $4, $5) RETURNING line_id
            `, [voucher.voucher_id, lineNo++, igstLedgerId, receiptIgstTotal, `Output IGST collected${settledInvoice ? ` (Inv: ${settledInvoice.invoice_number})` : ''}`]);
            if (!primaryCreditLineId) primaryCreditLineId = taxLineRes.rows[0].line_id;
            touchedLedgers.add(igstLedgerId);
        }

        // Round Off Line (if any)
        if (Math.abs(receiptRoundOffTotal) >= 0.005) {
            const roLedgerId = await resolveSalesAuxLedger(client, companyId, {
                primaryCode: 'LED-ROUND-OFF',
                fallbackCode: 'ROUND_OFF',
                name: 'Round Off Account',
                taxType: 'NONE',
                groupCodes: ['GRP-INDIR-EXP', 'INDIRECT_EXPENSES', 'GRP-TAXES'],
                normalSide: 'DR'
            });
            const roDr = receiptRoundOffTotal < 0 ? Math.abs(receiptRoundOffTotal) : 0.00;
            const roCr = receiptRoundOffTotal > 0 ? receiptRoundOffTotal : 0.00;
            await client.query(`
                INSERT INTO voucher_lines (
                    voucher_id, line_number, ledger_id, debit_amount, credit_amount, narration
                ) VALUES ($1, $2, $3, $4, $5, 'Round Off')
            `, [voucher.voucher_id, lineNo++, roLedgerId, roDr, roCr]);
            touchedLedgers.add(roLedgerId);
        }

        // 4. Update Invoices & Bill Allocations
        for (const item of invoiceAllocationDetails) {
            const inv = item.invoice;
            const allocAmt = item.allocated_amount;
            const newPaid = +(parseFloat(inv.paid_amount || 0) + allocAmt).toFixed(2);
            const newOutstanding = Math.max(0, +(parseFloat(inv.net_total_amount) - newPaid).toFixed(2));
            const newStatus = newOutstanding <= 0.01 ? 'PAID' : 'PARTIALLY_PAID';

            await client.query(`
                UPDATE sales_invoices 
                SET paid_amount = $1, outstanding_amount = $2, payment_status = $3, updated_at = CURRENT_TIMESTAMP
                WHERE sales_invoice_id = $4
            `, [newPaid, newOutstanding, newStatus, inv.sales_invoice_id]);

            if (primaryCreditLineId && customerLedgerId) {
                await client.query(`
                    INSERT INTO bill_allocations (
                        voucher_line_id, ledger_id, reference_type, bill_reference_no,
                        amount, dr_cr
                    ) VALUES ($1, $2, 'AGST_REF', $3, $4, 'CR')
                `, [primaryCreditLineId, customerLedgerId, inv.invoice_number, allocAmt]);
            }
        }

        // 5. Insert Settlement Voucher Record
        const settlementRes = await client.query(`
            INSERT INTO settlement_vouchers (
                company_id, branch_id, settlement_type, voucher_number, settlement_date,
                party_ledger_id, payment_mode_ledger_id, amount, unallocated_amount,
                payment_instrument_type, instrument_reference_number,
                accounting_voucher_id, status, created_by
            ) VALUES (
                $1, $2, 'RECEIPT', $3, $4,
                $5, $6, $7, $8,
                $9, $10,
                $11, 'POSTED', $12
            ) RETURNING *
        `, [
            companyId, branchId, vNum, settlement_date,
            customerLedgerId, targetPaymentLedgerId, receiptAmount, unallocatedAmount,
            payment_instrument_type, instrument_reference_number || null,
            voucher.voucher_id, createdBy
        ]);

        // Recalculate balances from posted audit lines for all touched ledgers
        if (customerLedgerId) touchedLedgers.add(customerLedgerId);
        touchedLedgers.add(targetSalesLedgerId);
        for (const lid of touchedLedgers) {
            await recalculateLedgerBalance(client, lid, companyId);
        }

        await client.query('COMMIT');

        const totalSalesRecognized = round2(
            Array.from(salesRevenueByLedger.values()).reduce((s, v) => round2(s + v), 0) + infoSalesRecognized
        );
        const totalCgstBreakdown = round2(receiptCgstTotal + infoCgstTotal);
        const totalSgstBreakdown = round2(receiptSgstTotal + infoSgstTotal);
        const totalIgstBreakdown = round2(receiptIgstTotal + infoIgstTotal);
        const totalTaxRecognized = round2(totalCgstBreakdown + totalSgstBreakdown + totalIgstBreakdown);

        return res.status(201).json({
            success: true,
            message: 'Receipt recorded, deposited into account, and posted to accounts (ex-tax profit, separate GST liability)',
            data: {
                settlement: settlementRes.rows[0],
                voucher_id: voucher.voucher_id,
                voucher_number: voucher.voucher_number,
                breakdown: {
                    total_collected: receiptAmount,
                    sales_revenue: totalSalesRecognized,
                    cgst: totalCgstBreakdown,
                    sgst: totalSgstBreakdown,
                    igst: totalIgstBreakdown,
                    total_tax: totalTaxRecognized,
                    round_off: round2(receiptRoundOffTotal + infoRoundOffTotal)
                }
            }
        });
    } catch (error) {
        await client.query('ROLLBACK');
        console.error('Error in recordReceiptSettlement:', error);
        return res.status(500).json({ success: false, message: error.message || 'Internal Server Error' });
    } finally {
        client.release();
    }
};
// =========================================================================
// 5. SALES QUOTATIONS
// =========================================================================
export const getQuotations = async (req, res) => {
    try {
        const companyId = req.scopeCompanyId || req.query.company_id || req.user?.company_id;
        const branchId = req.scopeBranchId || req.query.branch_id || req.user?.branch_id || null;
        const result = await pool.query(`
            SELECT q.*, cp.trade_name AS customer_name, cp.phone,
                   COALESCE(
                       json_agg(qi ORDER BY qi.line_number) FILTER (WHERE qi.quotation_item_id IS NOT NULL),
                       '[]'::json
                   ) AS items
            FROM quotations q
            JOIN customer_profiles cp ON q.customer_id = cp.customer_id
            LEFT JOIN quotation_items qi ON qi.quotation_id = q.quotation_id
            WHERE q.company_id = $1
              AND ($2::BIGINT IS NULL OR q.branch_id = $2::BIGINT)
            GROUP BY q.quotation_id, cp.trade_name, cp.phone
            ORDER BY q.quotation_date DESC, q.quotation_id DESC
        `, [companyId, branchId ? Number(branchId) : null]);
        return res.json({ success: true, data: result.rows });
    } catch (error) {
        return res.status(500).json({ success: false, message: error.message });
    }
};

export const createQuotation = async (req, res) => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const { customer_id, quotation_date = new Date().toISOString().split('T')[0], valid_until, items = [], terms_and_conditions } = req.body;
        const companyId = sanitizeId(req.body.company_id || req.user?.company_id);
        const branchId = sanitizeId(req.body.branch_id || req.user?.branch_id);
        const createdBy = await getValidEmployeeId(client, req.user?.employee_id);
        const cleanCustomerId = sanitizeId(customer_id);

        if (!companyId || !cleanCustomerId || items.length === 0) {
            await client.query('ROLLBACK');
            return res.status(400).json({ success: false, message: 'Company ID, Customer, and Items are required' });
        }

        const validDate = valid_until || quotation_date;
        const countQ = await client.query(`SELECT COUNT(*)::INT AS cnt FROM quotations WHERE company_id = $1`, [companyId]);
        const qNum = `QTN-${new Date().getFullYear()}-${(countQ.rows[0].cnt + 1).toString().padStart(4, '0')}`;

        let totalTaxable = 0, totalTax = 0;
        const parsedItems = items.map((it, idx) => {
            const qty = parseFloat(it.quantity) || 1;
            const rate = parseFloat(it.quoted_rate) || 0;
            const taxable = +(qty * rate).toFixed(2);
            const taxRate = parseFloat(it.tax_rate) || 18;
            const taxAmt = +(taxable * (taxRate / 100)).toFixed(2);
            totalTaxable += taxable;
            totalTax += taxAmt;
            return {
                ...it,
                line_number: idx + 1,
                quantity: qty,
                quoted_rate: rate,
                taxable_amount: taxable,
                tax_rate: taxRate,
                tax_amount: taxAmt,
                total_amount: +(taxable + taxAmt).toFixed(2)
            };
        });

        const net = +(totalTaxable + totalTax).toFixed(2);

        const qRes = await client.query(`
            INSERT INTO quotations (
                company_id, branch_id, customer_id, quotation_number, quotation_date,
                valid_until, total_taxable_amount, total_tax_amount, net_amount,
                status, terms_and_conditions, created_by
            ) VALUES (
                $1, $2, $3, $4, $5,
                $6, $7, $8, $9,
                'DRAFT', $10, $11
            ) RETURNING *
        `, [companyId, branchId, cleanCustomerId, qNum, quotation_date, validDate, totalTaxable, totalTax, net, terms_and_conditions, createdBy]);
        const quote = qRes.rows[0];

        for (const item of parsedItems) {
            const isService = item.item_type === 'SERVICE' || Boolean(item.service_id);
            await client.query(`
                INSERT INTO quotation_items (
                    quotation_id, line_number, item_type, product_id, service_id, hsn_sac_code,
                    quantity, unit_of_measure, quoted_rate, taxable_amount, tax_rate,
                    cgst_amount, sgst_amount, igst_amount, total_amount
                ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
            `, [
                quote.quotation_id, item.line_number, isService ? 'SERVICE' : 'PRODUCT',
                isService ? null : sanitizeId(item.product_id), isService ? sanitizeId(item.service_id || item.product_id) : null,
                item.hsn_sac_code || (isService ? '9983' : '9988'),
                item.quantity, item.unit_of_measure || (isService ? 'HRS' : 'PCS'), item.quoted_rate, item.taxable_amount, item.tax_rate,
                +(item.tax_amount / 2).toFixed(2), +(item.tax_amount / 2).toFixed(2), 0, item.total_amount
            ]);
        }

        await client.query('COMMIT');
        return res.status(201).json({ success: true, data: { ...quote, items: parsedItems } });
    } catch (error) {
        await client.query('ROLLBACK');
        console.error('Error in createQuotation:', error);
        return res.status(500).json({ success: false, message: error.message });
    } finally {
        client.release();
    }
};

// =========================================================================
// 6. SALES ORDERS
// =========================================================================
export const getSalesOrders = async (req, res) => {
    try {
        const companyId = req.scopeCompanyId || req.query.company_id || req.user?.company_id;
        const branchId = req.scopeBranchId || req.query.branch_id || req.user?.branch_id || null;
        const result = await pool.query(`
            SELECT so.*, cp.trade_name AS customer_name, cp.phone
            FROM sales_orders so
            JOIN customer_profiles cp ON so.customer_id = cp.customer_id
            WHERE so.company_id = $1
              AND ($2::BIGINT IS NULL OR so.branch_id = $2::BIGINT)
            ORDER BY so.order_date DESC, so.sales_order_id DESC
        `, [companyId, branchId ? Number(branchId) : null]);
        return res.json({ success: true, data: result.rows });
    } catch (error) {
        return res.status(500).json({ success: false, message: error.message });
    }
};

export const createSalesOrder = async (req, res) => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const { customer_id, quotation_id = null, order_date = new Date().toISOString().split('T')[0], delivery_due_date, customer_po_reference, items = [], terms_and_conditions } = req.body;
        const companyId = sanitizeId(req.body.company_id || req.user?.company_id);
        const branchId = sanitizeId(req.body.branch_id || req.user?.branch_id);
        const createdBy = await getValidEmployeeId(client, req.user?.employee_id);
        const cleanCustomerId = sanitizeId(customer_id);
        const cleanQuotationId = sanitizeId(quotation_id);

        if (!companyId || !cleanCustomerId || items.length === 0) {
            await client.query('ROLLBACK');
            return res.status(400).json({ success: false, message: 'Company ID, Customer, and Items are required' });
        }

        const countSO = await client.query(`SELECT COUNT(*)::INT AS cnt FROM sales_orders WHERE company_id = $1`, [companyId]);
        const soNum = `SO-${new Date().getFullYear()}-${(countSO.rows[0].cnt + 1).toString().padStart(4, '0')}`;

        let totalTaxable = 0, totalTax = 0;
        const parsedItems = items.map((it, idx) => {
            const qty = parseFloat(it.ordered_quantity || it.quantity) || 1;
            const rate = parseFloat(it.unit_rate) || 0;
            const taxable = +(qty * rate).toFixed(2);
            const taxRate = parseFloat(it.tax_rate) || 18;
            const taxAmt = +(taxable * (taxRate / 100)).toFixed(2);
            totalTaxable += taxable;
            totalTax += taxAmt;
            return {
                ...it,
                line_number: idx + 1,
                ordered_quantity: qty,
                unit_rate: rate,
                taxable_amount: taxable,
                tax_rate: taxRate,
                tax_amount: taxAmt,
                total_amount: +(taxable + taxAmt).toFixed(2)
            };
        });

        const net = +(totalTaxable + totalTax).toFixed(2);

        const soRes = await client.query(`
            INSERT INTO sales_orders (
                company_id, branch_id, customer_id, quotation_id, order_number, order_date,
                delivery_due_date, customer_po_reference, total_taxable_amount, total_tax_amount,
                net_amount, status, billing_status, terms_and_conditions, created_by
            ) VALUES (
                $1, $2, $3, $4, $5, $6,
                $7, $8, $9, $10,
                $11, 'PENDING', 'UNBILLED', $12, $13
            ) RETURNING *
        `, [companyId, branchId, cleanCustomerId, cleanQuotationId, soNum, order_date, delivery_due_date || order_date, customer_po_reference, totalTaxable, totalTax, net, terms_and_conditions, createdBy]);
        const so = soRes.rows[0];

        for (const item of parsedItems) {
            await client.query(`
                INSERT INTO sales_order_items (
                    sales_order_id, line_number, product_id, hsn_sac_code,
                    ordered_quantity, unit_of_measure, unit_rate, taxable_amount, tax_rate,
                    cgst_amount, sgst_amount, igst_amount, total_amount
                ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
            `, [
                so.sales_order_id, item.line_number, sanitizeId(item.product_id), item.hsn_sac_code || '9988',
                item.ordered_quantity, item.unit_of_measure || 'PCS', item.unit_rate, item.taxable_amount, item.tax_rate,
                +(item.tax_amount / 2).toFixed(2), +(item.tax_amount / 2).toFixed(2), 0, item.total_amount
            ]);
        }

        await client.query('COMMIT');
        return res.status(201).json({ success: true, data: { ...so, items: parsedItems } });
    } catch (error) {
        await client.query('ROLLBACK');
        console.error('Error in createSalesOrder:', error);
        return res.status(500).json({ success: false, message: error.message });
    } finally {
        client.release();
    }
};

export const convertQuotationToSalesOrder = async (req, res) => {
    const client = await pool.connect();
    try {
        const companyId = req.scopeCompanyId || req.user?.company_id;
        const quotationId = req.params.id;
        await client.query('BEGIN');

        const quotationRes = await client.query(`
            SELECT * FROM quotations
            WHERE quotation_id = $1 AND company_id = $2
            FOR UPDATE
        `, [quotationId, companyId]);
        if (quotationRes.rows.length === 0) throw new Error('Quotation not found.');
        const quotation = quotationRes.rows[0];
        if (['CONVERTED', 'CANCELLED', 'EXPIRED', 'REJECTED'].includes(quotation.status)) {
            throw new Error(`Quotation cannot be converted from status ${quotation.status}.`);
        }

        const existingOrder = await client.query(
            `SELECT sales_order_id FROM sales_orders WHERE quotation_id = $1 LIMIT 1`,
            [quotationId]
        );
        if (existingOrder.rows.length > 0) throw new Error('This quotation is already converted to a sales order.');

        const itemsRes = await client.query(
            `SELECT * FROM quotation_items WHERE quotation_id = $1 ORDER BY line_number`,
            [quotationId]
        );
        if (itemsRes.rows.length === 0) throw new Error('Quotation has no items.');

        const countRes = await client.query(`SELECT COUNT(*)::INT AS cnt FROM sales_orders WHERE company_id = $1`, [companyId]);
        const orderNumber = `SO-${new Date().getFullYear()}-${String(countRes.rows[0].cnt + 1).padStart(4, '0')}`;
        const orderRes = await client.query(`
            INSERT INTO sales_orders (
                company_id, branch_id, customer_id, quotation_id, order_number, order_date,
                delivery_due_date, total_taxable_amount, total_tax_amount, net_amount,
                status, billing_status, terms_and_conditions, created_by
            ) VALUES ($1, $2, $3, $4, $5, CURRENT_DATE, CURRENT_DATE, $6, $7, $8, 'PENDING', 'UNBILLED', $9, $10)
            RETURNING *
        `, [companyId, quotation.branch_id, quotation.customer_id, quotationId, orderNumber,
            quotation.total_taxable_amount, quotation.total_tax_amount, quotation.net_amount,
            quotation.terms_and_conditions, sanitizeId(req.user?.employee_id)]);

        for (const item of itemsRes.rows) {
            await client.query(`
                INSERT INTO sales_order_items (
                    sales_order_id, line_number, product_id, hsn_sac_code,
                    ordered_quantity, unit_of_measure, unit_rate, discount_percentage,
                    discount_amount, taxable_amount, tax_rate, cgst_rate, cgst_amount,
                    sgst_rate, sgst_amount, igst_rate, igst_amount, total_amount
                ) VALUES ($1, $2, $3, $4, $5, $6, $7, 0, 0, $8, $9, 0, $10, 0, $11, 0, $12, $13)
            `, [orderRes.rows[0].sales_order_id, item.line_number, sanitizeId(item.product_id), item.hsn_sac_code,
                item.quantity, item.unit_of_measure, item.quoted_rate, item.taxable_amount, item.tax_rate,
                item.cgst_amount, item.sgst_amount, item.igst_amount, item.total_amount]);
        }

        await client.query(`UPDATE quotations SET status = 'CONVERTED', updated_at = CURRENT_TIMESTAMP WHERE quotation_id = $1`, [quotationId]);
        await client.query('COMMIT');
        return res.status(201).json({ success: true, message: 'Quotation converted to sales order.', data: { ...orderRes.rows[0], items: itemsRes.rows } });
    } catch (error) {
        await client.query('ROLLBACK');
        return res.status(400).json({ success: false, message: error.message });
    } finally {
        client.release();
    }
};
