import pool from '../config/database.js';
import { applyLedgerBalance, resolveFinancialYearForDate } from '../services/AccountingPosting.js';
import { resolveTaxRates } from '../services/TaxMaster.js';
import { computePurchaseAllocation } from '../services/AccountGroupService.js';
import { resolveFilterGroupIds } from '../services/LedgerService.js';
import { recalculateLedgerBalance } from './Accounting.Controller.js';

export const getPendingGrns = async (req, res) => {
    try {
        const companyId = req.query.company_id || req.user?.company_id;
        const result = await pool.query(`
            SELECT g.id, g.grn_number, g.vendor_id,
                   COALESCE(vp.vendor_profile_id, g.vendor_id) AS vendor_profile_id,
                   g.invoice_number, g.invoice_date,
                   g.received_date, COALESCE(vp.vendor_trade_name, v.vendor_name) AS vendor_name,
                   COUNT(gi.id)::INT AS total_items,
                   COALESCE(SUM((gi.received_quantity + gi.free_quantity) * gi.unit_cost), 0)::NUMERIC(16,2) AS total_value,
                   COALESCE(
                       json_agg(gi ORDER BY gi.id) FILTER (WHERE gi.id IS NOT NULL),
                       '[]'::json
                   ) AS items
            FROM grns g
            LEFT JOIN vendors v ON v.vendor_id = g.vendor_id
            LEFT JOIN vendor_profiles vp
                ON vp.existing_vendor_id = g.vendor_id AND vp.company_id = g.company_id
            LEFT JOIN grn_items gi ON gi.grn_id = g.id
            LEFT JOIN purchase_invoices pi ON pi.grn_id = g.id
            WHERE g.company_id = $1 AND pi.purchase_invoice_id IS NULL
            GROUP BY g.id, v.vendor_name, vp.vendor_profile_id, vp.vendor_trade_name
            ORDER BY g.received_date DESC, g.id DESC
        `, [companyId]);
        return res.json({ success: true, count: result.rows.length, data: result.rows });
    } catch (error) {
        console.error('Error fetching pending GRNs:', error);
        return res.status(500).json({ success: false, message: 'Failed to load pending GRNs' });
    }
};

// Helper: Ensure employee ID exists to avoid foreign key violations with stale tokens or super admins
const getValidEmployeeId = async (client, employeeId) => {
    if (!employeeId) return null;
    const cleanId = String(employeeId).trim();
    if (!cleanId || cleanId === 'null' || cleanId === 'undefined') return null;
    const res = await client.query('SELECT employee_id FROM employees WHERE employee_id = $1 LIMIT 1', [cleanId]);
    return res.rows.length > 0 ? res.rows[0].employee_id : null;
};

// Helper: Document Number Generation
const generateDocNumber = async (client, companyId, prefix) => {
    const year = new Date().getFullYear();
    const countRes = await client.query(
        `SELECT COUNT(*)::INT AS cnt FROM purchase_invoices WHERE company_id = $1`,
        [companyId]
    );
    const seq = (countRes.rows[0].cnt + 1).toString().padStart(4, '0');
    return `${prefix}-${year}-${seq}`;
};

// Helper: Tax Ledger Resolver
const getTaxLedger = async (client, companyId, code, name, taxType = 'NONE') => {
    let resL = await client.query(`SELECT ledger_id FROM ledgers WHERE company_id = $1 AND ledger_code = $2`, [companyId, code]);
    if (resL.rows.length === 0) {
        const grp = await client.query(
            `SELECT group_id FROM account_groups
             WHERE (company_id = $1 OR company_id IS NULL)
               AND (system_group_code = 'DUTIES_TAXES' OR group_code IN ('GRP-TAXES', 'DUTIES_TAXES', 'DUTIES_AND_TAXES'))
             ORDER BY (company_id = $1) DESC NULLS LAST
             LIMIT 1`,
            [companyId]
        );
        const gid = grp.rows[0]?.group_id;
        resL = await client.query(`
            INSERT INTO ledgers (company_id, group_id, ledger_name, ledger_code, opening_balance_type, current_balance_type, tax_type)
            VALUES ($1, $2, $3, $4, 'DR', 'DR', $5) RETURNING ledger_id
        `, [companyId, gid, name, code, taxType]);
    }
    return resL.rows[0].ledger_id;
};

const getStockLedger = async (client, companyId, code, name) => {
    const existing = await client.query(
        `SELECT ledger_id FROM ledgers WHERE company_id = $1 AND ledger_code = $2`,
        [companyId, code]
    );
    if (existing.rows.length > 0) return existing.rows[0].ledger_id;

    const group = await client.query(
        `SELECT group_id FROM account_groups
         WHERE company_id = $1 AND (system_group_code = 'STOCK_IN_HAND' OR group_code = 'GRP-STOCK')
         LIMIT 1`,
        [companyId]
    );
    if (group.rows.length === 0) {
        throw new Error('Stock-in-Hand account group is not configured.');
    }

    const created = await client.query(`
        INSERT INTO ledgers (
            company_id, group_id, ledger_name, ledger_code,
            opening_balance_type, current_balance_type, is_active
        ) VALUES ($1, $2, $3, $4, 'DR', 'DR', TRUE)
        ON CONFLICT (company_id, (COALESCE(branch_id, 0::BIGINT)), ledger_code) DO UPDATE SET ledger_name = EXCLUDED.ledger_name
        RETURNING ledger_id
    `, [companyId, group.rows[0].group_id, name, code]);
    return created.rows[0].ledger_id;
};

// 1. CREATE PURCHASE INVOICE (Raw Material / Vendor Commercial & Accounting Integration)
export const createPurchaseInvoice = async (req, res) => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        const {
            vendor_id: requestVendorId, // vendor_profiles.vendor_profile_id or vendors.vendor_id
            supplier_invoice_number: requestSupplierInvoiceNumber,
            supplier_invoice_date: requestSupplierInvoiceDate = new Date().toISOString().split('T')[0],
            due_date: requestDueDate,
            place_of_supply_state_code,
            items = [],
            freight_charges = 0,
            other_charges = 0,
            purchase_order_id = null,
            grn_id = null,
            purchase_ledger_id: requestPurchaseLedgerId = null,
            narration: requestNarration = null,
            remarks = null
        } = req.body;
        let grnNarration = null;

        const companyId = (req.body.company_id || req.user?.company_id) ? String(req.body.company_id || req.user?.company_id).trim() : null;
        const cleanBranchId = (req.body.branch_id || req.user?.branch_id) && String(req.body.branch_id || req.user?.branch_id).trim() !== '' ? String(req.body.branch_id || req.user?.branch_id).trim() : null;
        const createdBy = await getValidEmployeeId(client, req.user?.employee_id);
        const cleanGrnId = grn_id && String(grn_id).trim() !== '' ? grn_id : null;
        const cleanPurchaseOrderId = purchase_order_id && String(purchase_order_id).trim() !== '' ? purchase_order_id : null;
        let vendor_id = requestVendorId;
        let supplier_invoice_number = requestSupplierInvoiceNumber;
        let supplier_invoice_date = requestSupplierInvoiceDate;
        let due_date = requestDueDate;
        let invoiceItems = items;

        if (cleanGrnId) {
            const grnRes = await client.query(`
                SELECT g.*, v.vendor_name
                FROM grns g
                LEFT JOIN vendors v ON v.vendor_id = g.vendor_id
                WHERE g.id = $1 AND g.company_id = $2
            `, [cleanGrnId, companyId]);
            if (grnRes.rows.length === 0) {
                await client.query('ROLLBACK');
                return res.status(404).json({ success: false, message: 'GRN not found.' });
            }
            const grn = grnRes.rows[0];
            grnNarration = grn.remarks || null;
            const grnItems = await client.query(
                `SELECT gi.*, rm.gst_rate, rm.hsn_code
                 FROM grn_items gi
                 JOIN raw_materials rm ON rm.material_id = gi.raw_material_id
                 WHERE gi.grn_id = $1
                 ORDER BY gi.id`,
                [cleanGrnId]
            );
            vendor_id = grn.vendor_id;
            supplier_invoice_number = supplier_invoice_number || grn.invoice_number || grn.grn_number;
            supplier_invoice_date = supplier_invoice_date || grn.invoice_date || grn.received_date;
            due_date = due_date || supplier_invoice_date;
            invoiceItems = grnItems.rows.map((item, index) => ({
                grn_id,
                line_number: index + 1,
                raw_material_id: item.raw_material_id,
                billed_quantity: parseFloat(item.received_quantity) + parseFloat(item.free_quantity || 0),
                unit_rate: parseFloat(item.unit_cost || 0),
                tax_rate: parseFloat(item.gst_rate || 0),
                hsn_code: item.hsn_code || '8471',
                unit_of_measure: 'PCS'
            }));
        }

        if (!companyId || !vendor_id || !supplier_invoice_number || invoiceItems.length === 0) {
            await client.query('ROLLBACK');
            return res.status(400).json({
                success: false,
                message: 'Company ID, Vendor, Supplier Invoice Number, and at least one item are required.'
            });
        }

        if (cleanGrnId) {
            const existingGrnInvoice = await client.query(
                `SELECT purchase_invoice_id FROM purchase_invoices WHERE grn_id = $1 LIMIT 1`,
                [cleanGrnId]
            );
            if (existingGrnInvoice.rows.length > 0) {
                await client.query('ROLLBACK');
                return res.status(409).json({
                    success: false,
                    message: 'A purchase invoice already exists for this GRN.'
                });
            }
        }

        // 1. Fetch Vendor & Accounting Ledger
        let vendorRes = await client.query(`
            SELECT vp.*, l.ledger_id, l.group_id, l.ledger_name, ag.group_code, ag.nature
            FROM vendor_profiles vp
            JOIN ledgers l ON vp.ledger_id = l.ledger_id
            JOIN account_groups ag ON ag.group_id = l.group_id
            WHERE (vp.vendor_profile_id = $1 OR vp.existing_vendor_id = $1) AND vp.company_id = $2
        `, [vendor_id, companyId]);

        let vendorProfile = vendorRes.rows[0];
        if (!vendorProfile) {
            // Check direct vendor table
            const directV = await client.query(`SELECT * FROM vendors WHERE vendor_id = $1`, [vendor_id]);
            if (directV.rows.length === 0) {
                await client.query('ROLLBACK');
                return res.status(404).json({ success: false, message: 'Vendor not found.' });
            }
            const v = directV.rows[0];
            // Ensure ledger under Sundry Creditors
            const credGrp = await client.query(`SELECT group_id FROM account_groups WHERE (company_id = $1 OR company_id IS NULL) AND (system_group_code = 'SUNDRY_CREDITORS' OR group_code = 'GRP-CREDITORS') LIMIT 1`, [companyId]);
            const gid = credGrp.rows[0]?.group_id;
            let led = await client.query(`SELECT ledger_id FROM ledgers WHERE company_id = $1 AND ledger_code = $2`, [companyId, v.vendor_code]);
            let ledId;
            if (led.rows.length === 0) {
                const supplierLedgerName = `${v.vendor_name.trim()} (Supplier)`;
                const supplierLedgerCode = `${v.vendor_code}-SUP`;
                const newL = await client.query(`
                    INSERT INTO ledgers (company_id, group_id, ledger_name, ledger_code, opening_balance_type, current_balance_type, maintain_bill_by_bill)
                    VALUES ($1, $2, $3, $4, 'CR', 'CR', TRUE) RETURNING ledger_id
                `, [companyId, gid, supplierLedgerName, supplierLedgerCode]);
                ledId = newL.rows[0].ledger_id;
            } else {
                ledId = led.rows[0].ledger_id;
            }
            const newVp = await client.query(`
                INSERT INTO vendor_profiles (company_id, ledger_id, existing_vendor_id, vendor_code, vendor_trade_name, vendor_legal_name, gstin, pan, address_line1, city, state_code, postal_code)
                VALUES ($1, $2, $3, $4, $5, $5, $6, $7, $8, $9, $10, $11) RETURNING *
            `, [companyId, ledId, v.vendor_id, v.vendor_code, v.vendor_name, v.gstin, v.pan, v.address || 'Address', v.city || 'City', v.state || '27', v.pincode || '400001']);
            vendorProfile = newVp.rows[0];
            vendorProfile.ledger_id = ledId;
        }

        // Repair legacy Party Master records that linked a supplier to Sundry Debtors
        // instead of Sundry Creditors or any custom subgroup under Sundry Creditors.
        const creditorSubtreeIds = await resolveFilterGroupIds(client, companyId, { groupCode: 'SUNDRY_CREDITORS' });
        if (vendorProfile.ledger_id && !creditorSubtreeIds?.includes(Number(vendorProfile.group_id))) {
            const vendorId = vendorProfile.existing_vendor_id;
            const vendorRow = await client.query(
                `SELECT vendor_code, vendor_name FROM vendors WHERE vendor_id = $1 AND company_id = $2`,
                [vendorId, companyId]
            );
            const legacyVendorCode = vendorRow.rows[0]?.vendor_code || `VND-${companyId}-${Date.now()}`;
            const supplierLedgerCode = `${legacyVendorCode}-SUP`;
            const supplierLedgerName = `${vendorRow.rows[0]?.vendor_name || legacyVendorCode} (Supplier)`;
            const creditorGroup = await client.query(
                `SELECT group_id FROM account_groups WHERE company_id = $1 AND (system_group_code = 'SUNDRY_CREDITORS' OR group_code = 'GRP-CREDITORS') LIMIT 1`,
                [companyId]
            );
            let creditorGroupId = creditorGroup.rows[0]?.group_id;
            if (!creditorGroupId) {
                const createdGroup = await client.query(`
                    INSERT INTO account_groups (company_id, group_name, group_code, nature, affects_gross_profit, is_system_group)
                    VALUES ($1, 'Sundry Creditors', 'GRP-CREDITORS', 'LIABILITY', FALSE, TRUE)
                    ON CONFLICT (company_id, (COALESCE(branch_id, 0::BIGINT)), group_code) DO UPDATE SET group_name = EXCLUDED.group_name
                    RETURNING group_id
                `, [companyId]);
                creditorGroupId = createdGroup.rows[0].group_id;
            }
            const supplierLedger = await client.query(`
                INSERT INTO ledgers (
                    company_id, group_id, ledger_name, ledger_code,
                    opening_balance_type, current_balance_type, maintain_bill_by_bill, is_active
                ) VALUES ($1,$2,$3,$4,'CR','CR',TRUE,TRUE)
                ON CONFLICT (company_id, (COALESCE(branch_id, 0::BIGINT)), ledger_code) DO UPDATE SET
                    ledger_name = EXCLUDED.ledger_name,
                    group_id = EXCLUDED.group_id
                RETURNING ledger_id
            `, [companyId, creditorGroupId, supplierLedgerName, supplierLedgerCode]);
            vendorProfile.ledger_id = supplierLedger.rows[0].ledger_id;
            await client.query(
                `UPDATE vendor_profiles SET ledger_id = $1 WHERE vendor_profile_id = $2 AND company_id = $3`,
                [supplierLedger.rows[0].ledger_id, vendorProfile.vendor_profile_id, companyId]
            );
            await client.query(
                `UPDATE party_master SET supplier_ledger_id = $1 WHERE vendor_profile_id = $2 AND company_id = $3`,
                [supplierLedger.rows[0].ledger_id, vendorProfile.vendor_profile_id, companyId]
            );
        }

        // 2. Fetch Company GST State
        const compRes = await client.query(`SELECT gst_no FROM companies WHERE company_id = $1`, [companyId]);
        const compGst = compRes.rows[0]?.gst_no || '';
        const companyStateCode = compGst.substring(0, 2) || '27';
        const vendorStateCode = (vendorProfile.state_code || vendorProfile.gstin?.substring(0, 2) || '27').toString().substring(0, 2);
        const isIntraState = companyStateCode === vendorStateCode;

        // 3. Find or Create Default Purchase Ledger (Direct Expense)
        let purchaseLedgerId = requestPurchaseLedgerId;
        if (!purchaseLedgerId) {
            let purchLedRes = await client.query(`SELECT ledger_id FROM ledgers WHERE company_id = $1 AND ledger_code = 'LED-PURCH-GEN'`, [companyId]);
            if (purchLedRes.rows.length === 0) {
                const grp = await client.query(`SELECT group_id FROM account_groups WHERE (company_id = $1 OR company_id IS NULL) AND (system_group_code = 'PURCHASE_ACCOUNTS' OR group_code = 'GRP-PURCHASE') LIMIT 1`, [companyId]);
                const gid = grp.rows[0]?.group_id;
                const newL = await client.query(`
                    INSERT INTO ledgers (company_id, group_id, ledger_name, ledger_code, opening_balance_type, current_balance_type)
                    VALUES ($1, $2, 'General Purchase Account', 'LED-PURCH-GEN', 'DR', 'DR') RETURNING ledger_id
                `, [companyId, gid]);
                purchaseLedgerId = newL.rows[0].ledger_id;
            } else {
                purchaseLedgerId = purchLedRes.rows[0].ledger_id;
            }
        }

        // 4. Calculate Items & Taxes
        let totalTaxable = 0;
        let totalCgst = 0;
        let totalSgst = 0;
        let totalIgst = 0;

        const calculatedItems = [];
        for (let i = 0; i < invoiceItems.length; i++) {
            const it = invoiceItems[i];
            const qty = parseFloat(it.quantity || it.billed_quantity) || 1;
            const rate = parseFloat(it.unit_rate || it.cost_price || it.price) || 0;
            const taxable = +(qty * rate).toFixed(2);
            const taxRateValue = it.tax_rate !== undefined && it.tax_rate !== null && it.tax_rate !== ''
                ? it.tax_rate
                : it.gst_rate;
            const taxRate = taxRateValue === undefined || taxRateValue === null || taxRateValue === ''
                ? 18
                : parseFloat(taxRateValue);
            const masterRates = await resolveTaxRates(client, companyId, taxRate);

            let cgst = 0, sgst = 0, igst = 0;
            if (isIntraState) {
                cgst = +((taxable * masterRates.cgst) / 100).toFixed(2);
                sgst = +((taxable * masterRates.sgst) / 100).toFixed(2);
            } else {
                igst = +((taxable * (masterRates.igst || masterRates.total)) / 100).toFixed(2);
            }

            const lineTotal = +(taxable + cgst + sgst + igst).toFixed(2);

            totalTaxable += taxable;
            totalCgst += cgst;
            totalSgst += sgst;
            totalIgst += igst;

            calculatedItems.push({
                ...it,
                line_number: i + 1,
                billed_quantity: qty,
                unit_rate: rate,
                taxable_amount: taxable,
                tax_rate: taxRate,
                cgst_amount: cgst,
                sgst_amount: sgst,
                igst_amount: igst,
                total_amount: lineTotal
            });
        }

        totalTaxable = +totalTaxable.toFixed(2);
        totalCgst = +totalCgst.toFixed(2);
        totalSgst = +totalSgst.toFixed(2);
        totalIgst = +totalIgst.toFixed(2);

        const subTotal = totalTaxable + totalCgst + totalSgst + totalIgst + parseFloat(other_charges || 0);
        const roundedTotal = Math.round(subTotal);
        const roundOff = +(roundedTotal - subTotal).toFixed(2);

        const purchaseFyContext = await resolveFinancialYearForDate(client, companyId, supplier_invoice_date);

        // Internal Entry Number
        const internalEntryNo = await generateDocNumber(client, companyId, 'PINV');
        const calculatedDueDate = due_date || supplier_invoice_date;

        const rawNarration = requestNarration ?? remarks ?? grnNarration;
        const cleanNarration = rawNarration && String(rawNarration).trim() !== '' ? String(rawNarration).trim() : null;

        // 5. Insert Purchase Invoice Header
        const invRes = await client.query(`
            INSERT INTO purchase_invoices (
                company_id, branch_id, financial_year_id, vendor_id, purchase_ledger_id, purchase_order_id, grn_id,
                internal_entry_number, supplier_invoice_number, supplier_invoice_date,
                posting_date, due_date, place_of_supply_state_code, is_reverse_charge,
                total_taxable_amount, total_cgst_amount, total_sgst_amount, total_igst_amount,
                other_charges, round_off_amount, net_total_amount, paid_amount,
                outstanding_amount, payment_status, status, narration, created_by
            ) VALUES (
                $1, $2, $3, $4, $5, $6, $7,
                $8, $9, $10,
                CURRENT_DATE, $11, $12, FALSE,
                $13, $14, $15, $16,
                $17, $18, $19, 0.00,
                $19, 'UNPAID', 'POSTED', $20, $21
            ) RETURNING *
        `, [
            companyId, cleanBranchId, purchaseFyContext.financial_year_id, vendorProfile.vendor_profile_id, purchaseLedgerId, cleanPurchaseOrderId, cleanGrnId,
            internalEntryNo, supplier_invoice_number.trim(), supplier_invoice_date,
            calculatedDueDate, vendorStateCode,
            totalTaxable, totalCgst, totalSgst, totalIgst,
            parseFloat(other_charges || 0), roundOff, roundedTotal, cleanNarration, createdBy
        ]);
        const invoice = invRes.rows[0];

        const totalOtherExp = +(parseFloat(other_charges || 0) + parseFloat(freight_charges || 0)).toFixed(2);
        let allocatedOtherCharges = calculatedItems.map(() => 0);
        let expLedId = req.body.other_charges_ledger_id || null;
        if (totalOtherExp > 0) {
            if (!expLedId) {
                expLedId = await getTaxLedger(client, companyId, 'LED-EXP-GEN', 'General Expense Account', 'EXPENSE');
            }
            const allocMetaRes = await client.query(`
                SELECT ag.purchase_allocation_method
                FROM ledgers l
                JOIN account_groups ag ON ag.group_id = l.group_id
                WHERE l.ledger_id = $1 AND l.company_id = $2
                LIMIT 1
            `, [expLedId, companyId]);
            const allocMethod = allocMetaRes.rows[0]?.purchase_allocation_method || 'NONE';
            allocatedOtherCharges = computePurchaseAllocation(calculatedItems, totalOtherExp, allocMethod);
        }

        // 6. Insert Purchase Invoice Items & Update Raw Material Stock
        for (let idx = 0; idx < calculatedItems.length; idx++) {
            const item = calculatedItems[idx];
            const extraCostShare = allocatedOtherCharges[idx] || 0;
            const effectiveLandedUnitCost = item.billed_quantity > 0 && extraCostShare > 0
                ? +(item.unit_rate + extraCostShare / item.billed_quantity).toFixed(2)
                : item.unit_rate;

            await client.query(`
                INSERT INTO purchase_invoice_items (
                    purchase_invoice_id, line_number, grn_id, raw_material_id, product_id,
                    hsn_sac_code, billed_quantity, unit_of_measure, unit_rate,
                    taxable_amount, tax_rate, cgst_amount, sgst_amount, igst_amount, total_amount
                ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
            `, [
                invoice.purchase_invoice_id, item.line_number, item.grn_id || null,
                item.raw_material_id || null, item.product_id || null,
                item.hsn_code || item.hsn_sac_code || '8471',
                item.billed_quantity, item.unit_of_measure || item.unit || 'PCS', item.unit_rate,
                item.taxable_amount, item.tax_rate, item.cgst_amount, item.sgst_amount, item.igst_amount, item.total_amount
            ]);

            // If raw material supplied and not from a GRN, update Raw Material Inventory (including allocated landing cost if configured on expense group)
            if (item.raw_material_id && !item.grn_id) {
                const batchNo = item.batch_number || `BATCH-${supplier_invoice_number.trim()}`;
                await client.query(`
                    INSERT INTO raw_material_inventory (
                        company_id, branch_id, material_id, raw_material_id, batch_number,
                        received_quantity, available_quantity, reserved_quantity,
                        unit_cost, status, created_at, updated_at
                    ) VALUES ($1, $2, $3, $3, $4, $5, $5, 0, $6, 'AVAILABLE', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
                `, [companyId, cleanBranchId, item.raw_material_id, batchNo, item.billed_quantity, effectiveLandedUnitCost]);

                // Movement log
                await client.query(`
                    INSERT INTO raw_material_stock_movements (
                        company_id, branch_id, material_id, movement_type, item_type,
                        quantity, unit_cost, total_cost, reference_no, batch_no, notes
                    ) VALUES ($1, $2, $3, 'Purchase Inward', 'Raw Material', $4, $5, $6, $7, $8, $9)
                `, [
                    companyId, cleanBranchId, item.raw_material_id, item.billed_quantity,
                    effectiveLandedUnitCost, +(item.taxable_amount + extraCostShare).toFixed(2), supplier_invoice_number, batchNo,
                    cleanNarration || `Inward from Vendor Bill ${supplier_invoice_number}`
                ]);
            }
        }

        // 7. Post Double-Entry Accounting Voucher (VCH-PURCHASE)
        const vtRes = await client.query(
            `SELECT voucher_type_id FROM voucher_types
             WHERE (company_id = $1 OR company_id IS NULL)
               AND voucher_type_code IN ('VCH-PURCHASE', 'PURCHASE')
             ORDER BY (company_id = $1) DESC NULLS LAST
             LIMIT 1`,
            [companyId]
        );
        const voucherTypeId = vtRes.rows[0]?.voucher_type_id;

        const countV = await client.query(`SELECT COUNT(*)::INT AS cnt FROM vouchers WHERE company_id = $1`, [companyId]);
        const vNum = `PUR-${new Date().getFullYear()}-${(countV.rows[0].cnt + 1).toString().padStart(4, '0')}`;

        const voucherNarration = cleanNarration || `Purchase from ${vendorProfile.vendor_trade_name} (Inv: ${supplier_invoice_number})`;
        const voucherRes = await client.query(`
            INSERT INTO vouchers (
                company_id, branch_id, financial_year_id, voucher_type_id, voucher_number, voucher_date,
                narration, reference_number, reference_date, source_module, source_document_id,
                is_posted, created_by, posted_by, posted_at
            ) VALUES (
                $1, $2, $3, $4, $5, $6,
                $7, $8, $9, 'PURCHASE_INVOICE', $10,
                TRUE, $11, $11, CURRENT_TIMESTAMP
            ) RETURNING voucher_id, voucher_number
        `, [
            companyId, cleanBranchId, purchaseFyContext.financial_year_id, voucherTypeId, vNum, supplier_invoice_date,
            voucherNarration,
            supplier_invoice_number, supplier_invoice_date, invoice.purchase_invoice_id, createdBy
        ]);
        const voucher = voucherRes.rows[0];

        let lineNo = 1;

        // Line 1: CREDIT Vendor Ledger (Sundry Creditor)
        const vendVl = await client.query(`
            INSERT INTO voucher_lines (
                voucher_id, line_number, ledger_id, debit_amount, credit_amount, narration
            ) VALUES ($1, $2, $3, 0.00, $4, $5) RETURNING line_id
        `, [voucher.voucher_id, lineNo++, vendorProfile.ledger_id, roundedTotal, `Bill: ${supplier_invoice_number}`]);

        // Bill Allocation: NEW_REF for Vendor
        await client.query(`
            INSERT INTO bill_allocations (
                voucher_line_id, ledger_id, reference_type, bill_reference_no,
                amount, dr_cr, due_date
            ) VALUES ($1, $2, 'NEW_REF', $3, $4, 'CR', $5)
        `, [vendVl.rows[0].line_id, vendorProfile.ledger_id, supplier_invoice_number, roundedTotal, calculatedDueDate]);

        // Increment Vendor Current Balance (Credit increases liability)
        await applyLedgerBalance(client, companyId, vendorProfile.ledger_id, 0, roundedTotal);

        // Line 2: DEBIT Purchase Ledger (Direct Expense / Purchase Accounts)
        await client.query(`
            INSERT INTO voucher_lines (
                voucher_id, line_number, ledger_id, debit_amount, credit_amount, narration
            ) VALUES ($1, $2, $3, $4, 0.00, $5)
        `, [voucher.voucher_id, lineNo++, purchaseLedgerId, totalTaxable, `Purchases from ${vendorProfile.vendor_trade_name} (Inv: ${supplier_invoice_number})`]);
        await applyLedgerBalance(client, companyId, purchaseLedgerId, totalTaxable, 0);

        // Line 2b: DEBIT Other Charges / Freight (if any)
        if (totalOtherExp > 0) {
            await client.query(`
                INSERT INTO voucher_lines (
                    voucher_id, line_number, ledger_id, debit_amount, credit_amount, narration
                ) VALUES ($1, $2, $3, $4, 0.00, 'Other Charges / Freight Expense')
            `, [voucher.voucher_id, lineNo++, expLedId, totalOtherExp]);
            await applyLedgerBalance(client, companyId, expLedId, totalOtherExp, 0);
        }

        // Line 3: DEBIT CGST Input
        if (totalCgst > 0) {
            const cgstLedId = await getTaxLedger(client, companyId, 'LED-TAX-IN-CGST', 'Input CGST', 'CGST');
            await client.query(`
                INSERT INTO voucher_lines (
                    voucher_id, line_number, ledger_id, debit_amount, credit_amount, narration
                ) VALUES ($1, $2, $3, $4, 0.00, 'CGST Input Tax Credit')
            `, [voucher.voucher_id, lineNo++, cgstLedId, totalCgst]);
            await applyLedgerBalance(client, companyId, cgstLedId, totalCgst, 0);
        }

        // Line 4: DEBIT SGST Input
        if (totalSgst > 0) {
            const sgstLedId = await getTaxLedger(client, companyId, 'LED-TAX-IN-SGST', 'Input SGST', 'SGST');
            await client.query(`
                INSERT INTO voucher_lines (
                    voucher_id, line_number, ledger_id, debit_amount, credit_amount, narration
                ) VALUES ($1, $2, $3, $4, 0.00, 'SGST Input Tax Credit')
            `, [voucher.voucher_id, lineNo++, sgstLedId, totalSgst]);
            await applyLedgerBalance(client, companyId, sgstLedId, totalSgst, 0);
        }

        // Line 5: DEBIT IGST Input
        if (totalIgst > 0) {
            const igstLedId = await getTaxLedger(client, companyId, 'LED-TAX-IN-IGST', 'Input IGST', 'IGST');
            await client.query(`
                INSERT INTO voucher_lines (
                    voucher_id, line_number, ledger_id, debit_amount, credit_amount, narration
                ) VALUES ($1, $2, $3, $4, 0.00, 'IGST Input Tax Credit')
            `, [voucher.voucher_id, lineNo++, igstLedId, totalIgst]);
            await applyLedgerBalance(client, companyId, igstLedId, totalIgst, 0);
        }

        // Line 6: Round Off
        if (roundOff !== 0) {
            const roLedId = await getTaxLedger(client, companyId, 'LED-ROUND-OFF', 'Round Off Account', 'NONE');
            const roDr = roundOff > 0 ? roundOff : 0;
            const roCr = roundOff < 0 ? Math.abs(roundOff) : 0;
            await client.query(`
                INSERT INTO voucher_lines (
                    voucher_id, line_number, ledger_id, debit_amount, credit_amount, narration
                ) VALUES ($1, $2, $3, $4, $5, 'Round Off Adjustment')
            `, [voucher.voucher_id, lineNo++, roLedId, roDr, roCr]);
            await applyLedgerBalance(client, companyId, roLedId, roDr, roCr);
        }

        // Recalculate balances for all affected ledgers
        await recalculateLedgerBalance(client, purchaseLedgerId, companyId);
        await recalculateLedgerBalance(client, vendorProfile.ledger_id, companyId);
        if (expLedId) await recalculateLedgerBalance(client, expLedId, companyId);
        if (totalCgst > 0) {
            const cgstLedId = await getTaxLedger(client, companyId, 'LED-TAX-IN-CGST', 'Input CGST', 'CGST');
            await recalculateLedgerBalance(client, cgstLedId, companyId);
        }
        if (totalSgst > 0) {
            const sgstLedId = await getTaxLedger(client, companyId, 'LED-TAX-IN-SGST', 'Input SGST', 'SGST');
            await recalculateLedgerBalance(client, sgstLedId, companyId);
        }
        if (totalIgst > 0) {
            const igstLedId = await getTaxLedger(client, companyId, 'LED-TAX-IN-IGST', 'Input IGST', 'IGST');
            await recalculateLedgerBalance(client, igstLedId, companyId);
        }
        if (roundOff !== 0) {
            const roLedId = await getTaxLedger(client, companyId, 'LED-ROUND-OFF', 'Round Off Account', 'NONE');
            await recalculateLedgerBalance(client, roLedId, companyId);
        }

        // Update purchase invoice with voucher reference
        await client.query(`
            UPDATE purchase_invoices SET accounting_voucher_id = $1 WHERE purchase_invoice_id = $2
        `, [voucher.voucher_id, invoice.purchase_invoice_id]);

        await client.query('COMMIT');

        return res.status(201).json({
            success: true,
            message: 'Purchase Invoice recorded & posted into Double-Entry Accounting Ledger successfully',
            data: {
                ...invoice,
                accounting_voucher_id: voucher.voucher_id,
                voucher_number: voucher.voucher_number,
                items: calculatedItems
            }
        });

    } catch (error) {
        await client.query('ROLLBACK');
        console.error('Error in createPurchaseInvoice:', error);
        return res.status(error.statusCode || 500).json({ success: false, message: error.message || 'Internal Server Error' });
    } finally {
        client.release();
    }
};

// 2. GET PURCHASE INVOICES
export const getPurchaseInvoices = async (req, res) => {
    try {
        const companyId = req.scopeCompanyId || req.query.company_id || req.user?.company_id;
        const branchId = req.scopeBranchId || req.query.branch_id || req.user?.branch_id || null;
        const vendorId = req.query.vendor_id;
        const paymentStatus = req.query.payment_status;
        const search = req.query.search;

        let query = `
            SELECT
                pi.*,
                vp.vendor_trade_name,
                vp.vendor_code,
                vp.gstin AS vendor_gstin,
                vp.existing_vendor_id,
                pm.party_id,
                COALESCE(pi.narration, v.narration, g.remarks) AS narration,
                v.voucher_number,
                g.grn_number
            FROM purchase_invoices pi
            JOIN vendor_profiles vp ON pi.vendor_id = vp.vendor_profile_id
            LEFT JOIN party_master pm
              ON pm.vendor_profile_id = vp.vendor_profile_id
             AND pm.company_id = pi.company_id
            LEFT JOIN vouchers v ON pi.accounting_voucher_id = v.voucher_id
            LEFT JOIN grns g ON pi.grn_id = g.id
            WHERE pi.company_id = $1
        `;
        const params = [companyId];
        if (branchId) {
            params.push(Number(branchId));
            query += ` AND pi.branch_id = $${params.length}`;
        }

        if (vendorId) {
            params.push(vendorId);
            query += ` AND pi.vendor_id = $${params.length}`;
        }
        if (paymentStatus) {
            params.push(paymentStatus.toUpperCase());
            query += ` AND pi.payment_status = $${params.length}`;
        }
        if (search) {
            params.push(`%${search}%`);
            query += ` AND (pi.supplier_invoice_number ILIKE $${params.length} OR vp.vendor_trade_name ILIKE $${params.length})`;
        }

        query += ` ORDER BY pi.supplier_invoice_date DESC, pi.purchase_invoice_id DESC`;

        const result = await pool.query(query, params);
        return res.json({ success: true, count: result.rows.length, data: result.rows });
    } catch (error) {
        console.error('Error in getPurchaseInvoices:', error);
        return res.status(500).json({ success: false, message: error.message });
    }
};

// 3. GET SINGLE PURCHASE INVOICE BY ID (strictly company + branch scoped)
export const getPurchaseInvoiceById = async (req, res) => {
    try {
        const { id } = req.params;
        const companyId = req.scopeCompanyId || req.user?.company_id;
        const branchId = req.scopeBranchId || req.user?.branch_id || null;
        const invRes = await pool.query(`
            SELECT
                pi.*,
                vp.vendor_trade_name,
                vp.vendor_legal_name,
                vp.vendor_code,
                vp.gstin AS vendor_gstin,
                vp.address_line1,
                vp.city,
                vp.state_code,
                vp.postal_code,
                COALESCE(pi.narration, v.narration, g.remarks) AS narration,
                v.voucher_number,
                g.grn_number
            FROM purchase_invoices pi
            JOIN vendor_profiles vp ON pi.vendor_id = vp.vendor_profile_id
            LEFT JOIN vouchers v ON pi.accounting_voucher_id = v.voucher_id
            LEFT JOIN grns g ON pi.grn_id = g.id
            WHERE pi.purchase_invoice_id = $1 AND pi.company_id = $2
              AND ($3::BIGINT IS NULL OR pi.branch_id = $3::BIGINT)
        `, [id, companyId, branchId ? Number(branchId) : null]);

        if (invRes.rows.length === 0) {
            return res.status(404).json({ success: false, message: 'Purchase invoice not found' });
        }

        const itemsRes = await pool.query(`
            SELECT 
                pii.*,
                rm.material_name,
                rm.material_code,
                p.product_name,
                COALESCE(p.product_code, p.code) AS product_code
            FROM purchase_invoice_items pii
            LEFT JOIN raw_materials rm ON pii.raw_material_id = rm.material_id
            LEFT JOIN products p ON pii.product_id = p.product_id
            WHERE pii.purchase_invoice_id = $1
            ORDER BY pii.line_number ASC
        `, [id]);

        return res.json({
            success: true,
            data: {
                ...invRes.rows[0],
                items: itemsRes.rows
            }
        });
    } catch (error) {
        console.error('Error in getPurchaseInvoiceById:', error);
        return res.status(500).json({ success: false, message: error.message });
    }
};

// 4. RECORD VENDOR PAYMENT (Payment Voucher & Bill Settlement)
export const recordVendorPayment = async (req, res) => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        const {
            vendor_id,
            amount,
            payment_date = new Date().toISOString().split('T')[0],
            payment_mode = 'BANK', // BANK or CASH
            bank_account_id,
            payment_ledger_id,
            instrument_type = 'NEFT', // NEFT, RTGS, IMPS, CHEQUE, UPI, CASH
            instrument_reference_number,
            invoices_to_settle = [], // [{ purchase_invoice_id, amount }]
            narration
        } = req.body;

        const companyId = req.body.company_id || req.user?.company_id;
        const branchId = req.body.branch_id || req.user?.branch_id || null;
        const createdBy = await getValidEmployeeId(client, req.user?.employee_id);

        const paymentAmount = parseFloat(amount);
        if (!companyId || !vendor_id || !paymentAmount || paymentAmount <= 0) {
            await client.query('ROLLBACK');
            return res.status(400).json({
                success: false,
                message: 'Company ID, Vendor ID, and a valid Payment Amount are required.'
            });
        }

        // Fetch vendor & ledger
        const vendRes = await client.query(`
            SELECT vp.*, l.ledger_id 
            FROM vendor_profiles vp 
            JOIN ledgers l ON vp.ledger_id = l.ledger_id 
            LEFT JOIN party_master pm
              ON pm.vendor_profile_id = vp.vendor_profile_id AND pm.company_id = vp.company_id
            WHERE (
                vp.vendor_profile_id = $1
                OR vp.existing_vendor_id = $1
                OR pm.party_id = $1
            ) AND vp.company_id = $2
        `, [vendor_id, companyId]);

        if (vendRes.rows.length === 0) {
            await client.query('ROLLBACK');
            return res.status(404).json({ success: false, message: 'Vendor profile not found.' });
        }
        const vendor = vendRes.rows[0];
        const vendorLedgerId = vendor.ledger_id;

        // Fetch Payment Mode Ledger (Cash or Bank Account)
        let paymentLedgerId = null;
        let selectedBankDetails = null;

        if (payment_mode === 'BANK') {
            const bankGroupIds = await resolveFilterGroupIds(client, companyId, { groupCode: 'BANK_ACCOUNTS,BANK_OD' });
            if (bank_account_id) {
                const bankRes = await client.query(`
                    SELECT ba.bank_account_id, ba.ledger_id, ba.bank_name, ba.account_number,
                           l.ledger_name, l.current_balance, l.current_balance_type
                    FROM bank_accounts ba
                    JOIN ledgers l ON l.ledger_id = ba.ledger_id
                    WHERE ba.bank_account_id = $1 AND ba.company_id = $2 AND ba.is_active = TRUE
                `, [bank_account_id, companyId]);

                if (bankRes.rows.length > 0) {
                    paymentLedgerId = bankRes.rows[0].ledger_id;
                    selectedBankDetails = bankRes.rows[0];
                } else if (bankGroupIds?.length) {
                    const ledCheck = await client.query(`
                        SELECT l.ledger_id, l.ledger_name, l.ledger_code, l.current_balance, l.current_balance_type
                        FROM ledgers l
                        WHERE l.ledger_id = $1 AND l.company_id = $2 AND l.group_id = ANY($3::BIGINT[]) AND l.is_active = TRUE
                    `, [bank_account_id, companyId, bankGroupIds]);
                    if (ledCheck.rows.length > 0) {
                        paymentLedgerId = ledCheck.rows[0].ledger_id;
                        selectedBankDetails = {
                            bank_account_id: ledCheck.rows[0].ledger_id,
                            bank_name: ledCheck.rows[0].ledger_name,
                            account_number: ledCheck.rows[0].ledger_code,
                            ledger_id: ledCheck.rows[0].ledger_id
                        };
                    }
                }
            } else if (payment_ledger_id && bankGroupIds?.length) {
                const ledCheck = await client.query(`
                    SELECT l.ledger_id, l.ledger_name, l.ledger_code, l.current_balance, l.current_balance_type
                    FROM ledgers l
                    WHERE l.ledger_id = $1 AND l.company_id = $2 AND l.group_id = ANY($3::BIGINT[]) AND l.is_active = TRUE
                `, [payment_ledger_id, companyId, bankGroupIds]);
                if (ledCheck.rows.length > 0) {
                    paymentLedgerId = ledCheck.rows[0].ledger_id;
                    selectedBankDetails = {
                        bank_account_id: ledCheck.rows[0].ledger_id,
                        bank_name: ledCheck.rows[0].ledger_name,
                        account_number: ledCheck.rows[0].ledger_code,
                        ledger_id: ledCheck.rows[0].ledger_id
                    };
                }
            }

            if (!paymentLedgerId) {
                const defaultBankRes = await client.query(`
                    SELECT ba.bank_account_id, ba.ledger_id, ba.bank_name, ba.account_number
                    FROM bank_accounts ba
                    WHERE ba.company_id = $1 AND ba.is_active = TRUE
                    ORDER BY ba.bank_account_id ASC LIMIT 1
                `, [companyId]);
                if (defaultBankRes.rows.length > 0) {
                    paymentLedgerId = defaultBankRes.rows[0].ledger_id;
                    selectedBankDetails = defaultBankRes.rows[0];
                } else if (bankGroupIds?.length) {
                    const fallbackRes = await client.query(`
                        SELECT l.ledger_id, l.ledger_name, l.ledger_code
                        FROM ledgers l
                        WHERE l.company_id = $1 AND l.group_id = ANY($2::BIGINT[]) AND l.is_active = TRUE
                        ORDER BY (l.ledger_code = 'LED-BANK-MAIN') DESC, l.ledger_id ASC
                        LIMIT 1
                    `, [companyId, bankGroupIds]);
                    if (fallbackRes.rows.length > 0) {
                        paymentLedgerId = fallbackRes.rows[0].ledger_id;
                        selectedBankDetails = {
                            bank_account_id: fallbackRes.rows[0].ledger_id,
                            bank_name: fallbackRes.rows[0].ledger_name,
                            account_number: fallbackRes.rows[0].ledger_code,
                            ledger_id: fallbackRes.rows[0].ledger_id
                        };
                    }
                }
            }

            if (!paymentLedgerId) {
                await client.query('ROLLBACK');
                return res.status(400).json({
                    success: false,
                    message: 'No bank account ledger found for this company. Please register a bank account first.'
                });
            }
        } else {
            // CASH mode (resolves Cash-in-hand and all nested custom Cash subgroups)
            const cashGroupIds = await resolveFilterGroupIds(client, companyId, { groupCode: 'CASH_IN_HAND' });
            if (payment_ledger_id && cashGroupIds?.length) {
                const ledCheck = await client.query(`
                    SELECT l.ledger_id, l.ledger_name, l.current_balance, l.current_balance_type
                    FROM ledgers l
                    WHERE l.ledger_id = $1 AND l.company_id = $2 AND l.group_id = ANY($3::BIGINT[]) AND l.is_active = TRUE
                `, [payment_ledger_id, companyId, cashGroupIds]);
                if (ledCheck.rows.length > 0) {
                    paymentLedgerId = ledCheck.rows[0].ledger_id;
                }
            }

            if (!paymentLedgerId) {
                const fundedCashRes = cashGroupIds?.length
                    ? await client.query(`
                        SELECT l.ledger_id FROM ledgers l
                        WHERE l.company_id = $1 AND l.group_id = ANY($2::BIGINT[]) AND l.current_balance > 0 AND l.is_active = TRUE
                        ORDER BY l.current_balance DESC
                        LIMIT 1
                    `, [companyId, cashGroupIds])
                    : { rows: [] };
                if (fundedCashRes.rows.length > 0) {
                    paymentLedgerId = fundedCashRes.rows[0].ledger_id;
                } else {
                    const payLedRes = await client.query(
                        `SELECT ledger_id FROM ledgers WHERE company_id = $1 AND (system_role = 'CASH' OR ledger_code = 'LED-CASH-MAIN') AND is_active = TRUE ORDER BY (system_role = 'CASH') DESC LIMIT 1`,
                        [companyId]
                    );
                    if (payLedRes.rows.length > 0) {
                        paymentLedgerId = payLedRes.rows[0].ledger_id;
                    } else if (cashGroupIds?.length) {
                        const fallbackRes = await client.query(`
                            SELECT l.ledger_id FROM ledgers l
                            WHERE l.company_id = $1 AND l.group_id = ANY($2::BIGINT[]) AND l.is_active = TRUE
                            LIMIT 1
                        `, [companyId, cashGroupIds]);
                        paymentLedgerId = fallbackRes.rows[0]?.ledger_id;
                    }
                }
            }

            if (!paymentLedgerId) {
                await client.query('ROLLBACK');
                return res.status(400).json({
                    success: false,
                    message: 'No cash ledger found for this company.'
                });
            }
        }

        // Post Double-Entry Payment Voucher (VCH-PAYMENT)
        const vtRes = await client.query(
            `SELECT voucher_type_id FROM voucher_types
             WHERE (company_id = $1 OR company_id IS NULL)
               AND voucher_type_code IN ('VCH-PAYMENT', 'PAYMENT')
             ORDER BY (company_id = $1) DESC NULLS LAST
             LIMIT 1`,
            [companyId]
        );
        const voucherTypeId = vtRes.rows[0]?.voucher_type_id;

        const countV = await client.query(`SELECT COUNT(*)::INT AS cnt FROM vouchers WHERE company_id = $1`, [companyId]);
        const vNum = `PAY-${new Date().getFullYear()}-${(countV.rows[0].cnt + 1).toString().padStart(4, '0')}`;

        const paymentNarration = narration || (
            payment_mode === 'BANK' && selectedBankDetails
                ? `Payment of ₹${paymentAmount.toFixed(2)} to ${vendor.vendor_trade_name} via ${selectedBankDetails.bank_name} (${selectedBankDetails.account_number})`
                : `Payment of ₹${paymentAmount.toFixed(2)} to ${vendor.vendor_trade_name} via ${payment_mode === 'CASH' ? 'Cash in Hand' : 'Bank'}`
        );

        const payFyContext = await resolveFinancialYearForDate(client, companyId, payment_date);

        const voucherRes = await client.query(`
            INSERT INTO vouchers (
                company_id, branch_id, financial_year_id, voucher_type_id, voucher_number, voucher_date,
                narration, reference_number, reference_date, source_module,
                is_posted, created_by, posted_by, posted_at
            ) VALUES (
                $1, $2, $3, $4, $5, $6,
                $7, $8, $6, 'PAYMENT',
                TRUE, $9, $9, CURRENT_TIMESTAMP
            ) RETURNING voucher_id, voucher_number
        `, [
            companyId, branchId, payFyContext.financial_year_id, voucherTypeId, vNum, payment_date,
            paymentNarration,
            instrument_reference_number || vNum, createdBy
        ]);
        const voucher = voucherRes.rows[0];

        // Line 1: DEBIT Vendor Ledger (Reduces liability)
        const vendVl = await client.query(`
            INSERT INTO voucher_lines (
                voucher_id, line_number, ledger_id, debit_amount, credit_amount, narration
            ) VALUES ($1, 1, $2, $3, 0.00, $4) RETURNING line_id
        `, [voucher.voucher_id, vendorLedgerId, paymentAmount, `Payment to ${vendor.vendor_trade_name}`]);

        await applyLedgerBalance(client, companyId, vendorLedgerId, paymentAmount, 0);

        // Line 2: CREDIT Cash / Bank Ledger (Reduces asset balance)
        const line2Narration = payment_mode === 'BANK' && selectedBankDetails
            ? `Paid from ${selectedBankDetails.bank_name} (${selectedBankDetails.account_number}) ref: ${instrument_reference_number || vNum}`
            : `Paid via ${payment_mode} ref: ${instrument_reference_number || vNum}`;

        await client.query(`
            INSERT INTO voucher_lines (
                voucher_id, line_number, ledger_id, debit_amount, credit_amount, narration
            ) VALUES ($1, 2, $2, 0.00, $3, $4)
        `, [voucher.voucher_id, paymentLedgerId, paymentAmount, line2Narration]);

        await applyLedgerBalance(client, companyId, paymentLedgerId, 0, paymentAmount);

        // Recalculate balances from audit lines to guarantee consistency
        await recalculateLedgerBalance(client, paymentLedgerId, companyId);
        await recalculateLedgerBalance(client, vendorLedgerId, companyId);

        // Bill Allocations: Settle Invoices (FIFO or Explicit)
        let remainingToAllocate = paymentAmount;
        let billsToProcess = [];

        if (invoices_to_settle && invoices_to_settle.length > 0) {
            billsToProcess = invoices_to_settle;
        } else {
            // Auto FIFO: fetch unpaid/partially paid invoices for this vendor
            const unpaidRes = await client.query(`
                SELECT purchase_invoice_id, supplier_invoice_number, outstanding_amount, due_date
                FROM purchase_invoices
                WHERE vendor_id = $1 AND outstanding_amount > 0 AND status = 'POSTED'
                ORDER BY supplier_invoice_date ASC, purchase_invoice_id ASC
            `, [vendor.vendor_profile_id]);
            billsToProcess = unpaidRes.rows.map(b => ({
                purchase_invoice_id: b.purchase_invoice_id,
                supplier_invoice_number: b.supplier_invoice_number,
                amount: Math.min(parseFloat(b.outstanding_amount), remainingToAllocate),
                due_date: b.due_date
            }));
        }

        let allocatedTotal = 0;
        for (const bill of billsToProcess) {
            if (remainingToAllocate <= 0) break;
            const allocAmt = Math.min(parseFloat(bill.amount), remainingToAllocate);
            if (allocAmt <= 0) continue;

            const invRow = await client.query(
                `SELECT outstanding_amount, paid_amount, supplier_invoice_number, due_date, vendor_id
                 FROM purchase_invoices
                 WHERE purchase_invoice_id = $1 AND company_id = $2
                 FOR UPDATE`,
                [bill.purchase_invoice_id, companyId]
            );
            if (invRow.rows.length === 0) {
                await client.query('ROLLBACK');
                return res.status(404).json({ success: false, message: 'Purchase invoice not found for this company.' });
            }

            const inv = invRow.rows[0];
            const requestedAmount = parseFloat(bill.amount);
            if (!Number.isFinite(requestedAmount) || requestedAmount <= 0) {
                await client.query('ROLLBACK');
                return res.status(400).json({ success: false, message: 'Each invoice payment amount must be greater than zero.' });
            }
            if (String(inv.vendor_id) !== String(vendor.vendor_profile_id)) {
                await client.query('ROLLBACK');
                return res.status(400).json({ success: false, message: 'The selected invoice does not belong to the selected vendor.' });
            }
            if (requestedAmount > parseFloat(inv.outstanding_amount) + 0.01) {
                await client.query('ROLLBACK');
                return res.status(400).json({ success: false, message: `Payment exceeds the outstanding amount for invoice ${inv.supplier_invoice_number}.` });
            }
            const newPaid = +(parseFloat(inv.paid_amount) + allocAmt).toFixed(2);
            const newOutstanding = Math.max(0, +(parseFloat(inv.outstanding_amount) - allocAmt).toFixed(2));
            const newStatus = newOutstanding <= 0.01 ? 'PAID' : 'PARTIALLY_PAID';

            await client.query(`
                UPDATE purchase_invoices 
                SET paid_amount = $1, outstanding_amount = $2, payment_status = $3
                WHERE purchase_invoice_id = $4
            `, [newPaid, newOutstanding, newStatus, bill.purchase_invoice_id]);

            // Bill Allocation AGST_REF
            await client.query(`
                INSERT INTO bill_allocations (
                    voucher_line_id, ledger_id, reference_type, bill_reference_no,
                    amount, dr_cr, due_date
                ) VALUES ($1, $2, 'AGST_REF', $3, $4, 'DR', $5)
            `, [vendVl.rows[0].line_id, vendorLedgerId, inv.supplier_invoice_number, allocAmt, inv.due_date]);

            remainingToAllocate -= allocAmt;
            allocatedTotal += allocAmt;
        }

        const unallocatedAmount = Math.max(0, +(paymentAmount - allocatedTotal).toFixed(2));

        // Insert Settlement Voucher
        await client.query(`
            INSERT INTO settlement_vouchers (
                company_id, branch_id, settlement_type, voucher_number, settlement_date,
                party_ledger_id, payment_mode_ledger_id, amount, unallocated_amount,
                payment_instrument_type, instrument_reference_number, accounting_voucher_id,
                status, created_by
            ) VALUES (
                $1, $2, 'PAYMENT', $3, $4,
                $5, $6, $7, $8,
                $9, $10, $11, 'POSTED', $12
            )
        `, [
            companyId, branchId, vNum, payment_date,
            vendorLedgerId, paymentLedgerId, paymentAmount, unallocatedAmount,
            instrument_type, instrument_reference_number, voucher.voucher_id, createdBy
        ]);

        await client.query('COMMIT');

        return res.status(201).json({
            success: true,
            message: 'Vendor Payment recorded and allocated against purchase bills successfully',
            data: {
                voucher_number: voucher.voucher_number,
                payment_amount: paymentAmount,
                allocated_amount: allocatedTotal,
                unallocated_amount: unallocatedAmount
            }
        });

    } catch (error) {
        await client.query('ROLLBACK');
        console.error('Error in recordVendorPayment:', error);
        return res.status(500).json({ success: false, message: error.message });
    } finally {
        client.release();
    }
};

// 5. GET VENDOR BILL-WISE OUTSTANDING
export const getVendorBillOutstanding = async (req, res) => {
    try {
        const { vendor_id } = req.params;
        const companyId = req.query.company_id || req.user?.company_id;

        const result = await pool.query(`
            SELECT 
                pi.purchase_invoice_id,
                vp.vendor_profile_id,
                vp.existing_vendor_id,
                pm.party_id,
                pi.supplier_invoice_number,
                pi.supplier_invoice_date,
                pi.due_date,
                pi.net_total_amount,
                pi.paid_amount,
                pi.outstanding_amount,
                pi.payment_status,
                (CURRENT_DATE - pi.due_date) AS overdue_days
            FROM purchase_invoices pi
            JOIN vendor_profiles vp ON pi.vendor_id = vp.vendor_profile_id
            LEFT JOIN party_master pm
              ON pm.vendor_profile_id = vp.vendor_profile_id
             AND pm.company_id = pi.company_id
            WHERE (vp.vendor_profile_id = $1 OR vp.existing_vendor_id = $1)
              AND pi.company_id = $2
              AND pi.outstanding_amount > 0
            ORDER BY pi.due_date ASC
        `, [vendor_id, companyId]);

        return res.json({ success: true, count: result.rows.length, data: result.rows });
    } catch (error) {
        console.error('Error in getVendorBillOutstanding:', error);
        return res.status(500).json({ success: false, message: error.message });
    }
};
