import pool from '../config/database.js';
import {
    getTallyImportSchemaInfo,
    previewTallyXmlImport,
    executeTallyXmlImport,
    exportTallyXml
} from '../services/TallyXmlService.js';

const resolveCompanyId = (req) =>
    req.scopeCompanyId || req.body?.company_id || req.query?.company_id || req.user?.company_id;

const extractXmlPayload = (req) => {
    if (req.file?.buffer) return req.file.buffer;
    if (typeof req.body?.xml_content === 'string') return req.body.xml_content;
    return null;
};

const parseBool = (val, defaultVal = false) => {
    if (val === undefined || val === null || val === '') return defaultVal;
    if (typeof val === 'boolean') return val;
    return ['true', '1', 'yes', 'on'].includes(String(val).toLowerCase());
};

/**
 * GET /api/accounting/tally-imports/schema
 * Inspect live PostgreSQL table structures, columns, constraints, and company row counts per Tally module.
 */
export const getTallySchemaInfo = async (req, res) => {
    try {
        const companyId = resolveCompanyId(req);
        if (!companyId) {
            return res.status(400).json({ success: false, message: 'Company ID is required.' });
        }
        if (req.user?.role === 'employee') {
            return res.status(403).json({ success: false, message: 'Permission denied.' });
        }

        const data = await getTallyImportSchemaInfo(pool, Number(companyId));
        return res.json({ success: true, data });
    } catch (error) {
        console.error('Error in getTallySchemaInfo:', error);
        return res.status(error.statusCode || 500).json({ success: false, message: error.message });
    }
};

/**
 * GET /api/accounting/tally-imports/history
 * List previous Tally XML imports and stored statement snapshots.
 */
export const getTallyImportHistory = async (req, res) => {
    try {
        const companyId = resolveCompanyId(req);
        if (!companyId) {
            return res.status(400).json({ success: false, message: 'Company ID is required.' });
        }
        const limit = Math.min(100, Math.max(1, parseInt(req.query?.limit, 10) || 25));

        const { rows } = await pool.query(`
            SELECT
                import_id, company_id, branch_id, module_type, file_name,
                period_month,
                TO_CHAR(from_date, 'YYYY-MM-DD') AS from_date,
                TO_CHAR(to_date, 'YYYY-MM-DD') AS to_date,
                target_tables, summary_counts, status, imported_by, created_at
            FROM tally_xml_imports
            WHERE company_id = $1
            ORDER BY created_at DESC
            LIMIT $2
        `, [Number(companyId), limit]);

        return res.json({ success: true, data: rows });
    } catch (error) {
        console.error('Error in getTallyImportHistory:', error);
        return res.status(500).json({ success: false, message: error.message });
    }
};

/**
 * GET /api/accounting/tally-imports/history/:import_id
 * Fetch full detail including stored XML snapshot payload for Trial Balance / Balance Sheet / P&L.
 */
export const getTallyImportById = async (req, res) => {
    try {
        const companyId = resolveCompanyId(req);
        const { import_id } = req.params;
        if (!companyId || !import_id) {
            return res.status(400).json({ success: false, message: 'Company ID and Import ID are required.' });
        }

        const { rows } = await pool.query(`
            SELECT
                import_id, company_id, branch_id, module_type, file_name,
                period_month,
                TO_CHAR(from_date, 'YYYY-MM-DD') AS from_date,
                TO_CHAR(to_date, 'YYYY-MM-DD') AS to_date,
                target_tables, summary_counts, snapshot_payload, status, imported_by, created_at
            FROM tally_xml_imports
            WHERE company_id = $1 AND import_id = $2
            LIMIT 1
        `, [Number(companyId), Number(import_id)]);

        if (rows.length === 0) {
            return res.status(404).json({ success: false, message: 'Tally XML import record not found.' });
        }

        return res.json({ success: true, data: rows[0] });
    } catch (error) {
        console.error('Error in getTallyImportById:', error);
        return res.status(500).json({ success: false, message: error.message });
    }
};

/**
 * POST /api/accounting/tally-imports/preview
 * Dry-run parse Tally XML file/content, filter by month/period, map to target SME tables, return preview without writing DB.
 */
export const previewTallyImport = async (req, res) => {
    try {
        const companyId = resolveCompanyId(req);
        if (!companyId) {
            return res.status(400).json({ success: false, message: 'Company ID is required.' });
        }
        if (req.user?.role === 'employee') {
            return res.status(403).json({ success: false, message: 'Permission denied.' });
        }

        const xmlContent = extractXmlPayload(req);
        if (!xmlContent) {
            return res.status(400).json({ success: false, message: 'Please upload a Tally .xml file or paste Tally XML content.' });
        }

        const preview = await previewTallyXmlImport(pool, Number(companyId), {
            xmlContent,
            moduleType: req.body?.module_type || 'AUTO_DETECT',
            monthFilter: req.body?.month_filter || null,
            fromDate: req.body?.from_date || null,
            toDate: req.body?.to_date || null,
            branchId: req.body?.branch_id || null,
            stockTargetTable: req.body?.stock_target_table || 'products'
        });

        return res.json({
            success: true,
            message: 'Dry-run preview generated. No records have been written to the database yet.',
            data: preview
        });
    } catch (error) {
        console.error('Error in previewTallyImport:', error);
        return res.status(error.statusCode || 500).json({ success: false, message: error.message });
    }
};

/**
 * POST /api/accounting/tally-imports/execute
 * Execute confirmed Tally XML import transactionally into mapped SME PostgreSQL tables.
 */
export const executeTallyImport = async (req, res) => {
    try {
        const companyId = resolveCompanyId(req);
        if (!companyId) {
            return res.status(400).json({ success: false, message: 'Company ID is required.' });
        }
        if (req.user?.role === 'employee') {
            return res.status(403).json({ success: false, message: 'Permission denied.' });
        }

        const xmlContent = extractXmlPayload(req);
        if (!xmlContent) {
            return res.status(400).json({ success: false, message: 'Please upload a Tally .xml file or provide XML content.' });
        }

        const result = await executeTallyXmlImport(pool, Number(companyId), req.user?.employee_id || null, {
            xmlContent,
            fileName: req.file?.originalname || req.body?.file_name || 'tally-export.xml',
            moduleType: req.body?.module_type || 'AUTO_DETECT',
            monthFilter: req.body?.month_filter || null,
            fromDate: req.body?.from_date || null,
            toDate: req.body?.to_date || null,
            branchId: req.body?.branch_id || req.user?.branch_id || null,
            stockTargetTable: req.body?.stock_target_table || 'products',
            importGroups: parseBool(req.body?.import_groups, true),
            importLedgers: parseBool(req.body?.import_ledgers, true),
            importStockItems: parseBool(req.body?.import_stock_items, true),
            importVouchers: parseBool(req.body?.import_vouchers, true),
            updateExistingLedgerOpening: parseBool(req.body?.update_existing_ledger_opening, false),
            autoCreateMissingLedgers: parseBool(req.body?.auto_create_missing_ledgers, true),
            syncReportOpeningBalances: parseBool(req.body?.sync_report_opening_balances, false),
            allowClosedFy: parseBool(req.body?.allow_closed_fy, false)
        });

        return res.status(201).json({
            success: true,
            message: `Tally XML imported cleanly into ${result.target_tables.join(', ')}.`,
            data: result
        });
    } catch (error) {
        console.error('Error in executeTallyImport:', error);
        return res.status(error.statusCode || 500).json({ success: false, message: error.message });
    }
};

/**
 * GET /api/accounting/tally-imports/export
 * Export current SME database Masters, Vouchers, Trial Balance, Balance Sheet, or P&L as genuine TallyPrime XML.
 */
export const exportTallyXmlFile = async (req, res) => {
    try {
        const companyId = resolveCompanyId(req);
        if (!companyId) {
            return res.status(400).json({ success: false, message: 'Company ID is required.' });
        }

        const moduleType = req.query?.module_type || 'MASTER_DATA';
        const fromDate = req.query?.from_date || null;
        const toDate = req.query?.to_date || null;

        const xml = await exportTallyXml(pool, Number(companyId), { moduleType, fromDate, toDate });
        const safeMod = String(moduleType).toLowerCase().replace(/[^a-z0-9_-]/g, '_');

        res.setHeader('Content-Type', 'application/xml; charset=utf-8');
        res.setHeader('Content-Disposition', `attachment; filename="tectumsme_${safeMod}.xml"`);
        return res.status(200).send(xml);
    } catch (error) {
        console.error('Error in exportTallyXmlFile:', error);
        return res.status(error.statusCode || 500).json({ success: false, message: error.message });
    }
};
