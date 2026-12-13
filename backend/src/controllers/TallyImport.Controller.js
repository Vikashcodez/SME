import pool from '../config/database.js';
import {
    getTallyImportSchemaInfo,
    previewTallyXmlImport,
    executeTallyXmlImport,
    exportTallyXml,
    exportTallyXmlWithMeta
} from '../services/TallyXmlService.js';
import {
    previewTallyXmlExport,
    recordTallyXmlExport,
    listTallyXmlExports,
    normalizeExportModuleType
} from '../services/TallyExportPreviewService.js';

const resolveCompanyId = (req) =>
    req.scopeCompanyId || req.body?.company_id || req.query?.company_id || req.user?.company_id;

const resolveBranchId = (req) => {
    if (req.scopeBranchId) return Number(req.scopeBranchId);
    if (req.user?.branch_id) return Number(req.user.branch_id);
    const raw = req.body?.branch_id ?? req.query?.branch_id ?? null;
    return raw ? Number(raw) : null;
};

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

const parseJsonOpt = (val) => {
    if (!val) return null;
    if (typeof val === 'object') return val;
    try { return JSON.parse(val); } catch { return null; }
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

        const branchId = resolveBranchId(req);
        const data = await getTallyImportSchemaInfo(pool, Number(companyId), branchId);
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
        const branchId = resolveBranchId(req);
        const limit = Math.min(100, Math.max(1, parseInt(req.query?.limit, 10) || 25));

        const params = [Number(companyId)];
        let branchClause = '';
        if (branchId) {
            params.push(branchId);
            branchClause = `AND branch_id = $${params.length}`;
        }
        params.push(limit);

        const { rows } = await pool.query(`
            SELECT
                import_id, company_id, branch_id, module_type, file_name,
                period_month,
                TO_CHAR(from_date, 'YYYY-MM-DD') AS from_date,
                TO_CHAR(to_date, 'YYYY-MM-DD') AS to_date,
                target_tables, summary_counts, status, imported_by, created_at
            FROM tally_xml_imports
            WHERE company_id = $1
              ${branchClause}
            ORDER BY created_at DESC
            LIMIT $${params.length}
        `, params);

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

        const branchId = resolveBranchId(req);
        const params = [Number(companyId), Number(import_id)];
        const branchClause = branchId ? `AND branch_id = $3` : '';
        if (branchId) params.push(branchId);

        const { rows } = await pool.query(`
            SELECT
                import_id, company_id, branch_id, module_type, file_name,
                period_month,
                TO_CHAR(from_date, 'YYYY-MM-DD') AS from_date,
                TO_CHAR(to_date, 'YYYY-MM-DD') AS to_date,
                target_tables, summary_counts, snapshot_payload, status, imported_by, created_at
            FROM tally_xml_imports
            WHERE company_id = $1 AND import_id = $2 ${branchClause}
            LIMIT 1
        `, params);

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
            branchId: resolveBranchId(req),
            stockTargetTable: req.body?.stock_target_table || 'products',
            importGroups: parseBool(req.body?.import_groups, true),
            importLedgers: parseBool(req.body?.import_ledgers, true),
            importClosingValuations: parseBool(req.body?.import_closing_valuations, true),
            importVouchers: parseBool(req.body?.import_vouchers, true),
            updateExistingLedgerOpening: parseBool(req.body?.update_existing_ledger_opening, false),
            autoCreateMissingLedgers: parseBool(req.body?.auto_create_missing_ledgers, false),
            allowClosedFy: parseBool(req.body?.allow_closed_fy, false),
            customMapping: parseJsonOpt(req.body?.custom_mapping),
            mappingProfileId: req.body?.mapping_profile_id ? Number(req.body.mapping_profile_id) : null
        });

        return res.json({
            success: true,
            message: preview.requires_mapping
                ? 'Unrecognized XML structure detected. Please map XML elements to accounting fields.'
                : 'Dry-run preview generated. No records have been written to the database yet.',
            data: preview
        });
    } catch (error) {
        console.error('Error in previewTallyImport:', error);
        return res.status(error.statusCode || 500).json({
            success: false,
            message: error.message,
            details: error.details || undefined
        });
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
            return res.status(400).json({ success: false, message: 'Please upload an .xml file or provide XML content.' });
        }

        const result = await executeTallyXmlImport(pool, Number(companyId), req.user?.employee_id || null, {
            xmlContent,
            fileName: req.file?.originalname || req.body?.file_name || 'tally-export.xml',
            moduleType: req.body?.module_type || 'AUTO_DETECT',
            monthFilter: req.body?.month_filter || null,
            fromDate: req.body?.from_date || null,
            toDate: req.body?.to_date || null,
            branchId: resolveBranchId(req),
            stockTargetTable: req.body?.stock_target_table || 'products',
            importGroups: parseBool(req.body?.import_groups, true),
            importLedgers: parseBool(req.body?.import_ledgers, true),
            importClosingValuations: parseBool(req.body?.import_closing_valuations, true),
            importStockItems: parseBool(req.body?.import_stock_items, true),
            importVouchers: parseBool(req.body?.import_vouchers, true),
            updateExistingLedgerOpening: parseBool(req.body?.update_existing_ledger_opening, false),
            autoCreateMissingLedgers: parseBool(req.body?.auto_create_missing_ledgers, false),
            syncReportOpeningBalances: parseBool(req.body?.sync_report_opening_balances, false),
            allowClosedFy: parseBool(req.body?.allow_closed_fy, false),
            customMapping: parseJsonOpt(req.body?.custom_mapping),
            mappingProfileId: req.body?.mapping_profile_id ? Number(req.body.mapping_profile_id) : null,
            saveMappingProfileName: req.body?.save_mapping_profile_name || null
        });

        return res.status(201).json({
            success: true,
            message: `XML imported cleanly into ${result.target_tables.join(', ')}.`,
            data: result
        });
    } catch (error) {
        console.error('Error in executeTallyImport:', error);
        return res.status(error.statusCode || 500).json({
            success: false,
            message: error.message,
            details: error.details || undefined
        });
    }
};

/**
 * GET /api/accounting/tally-imports/mapping-profiles
 */
export const getXmlMappingProfiles = async (req, res) => {
    try {
        const companyId = resolveCompanyId(req);
        if (!companyId) return res.status(400).json({ success: false, message: 'Company ID is required.' });
        const { rows } = await pool.query(
            `SELECT profile_id, company_id, profile_name, source_format, root_signature, field_mappings, is_active, created_at, updated_at
             FROM xml_mapping_profiles
             WHERE company_id = $1 AND is_active = TRUE
             ORDER BY updated_at DESC`,
            [Number(companyId)]
        );
        return res.json({ success: true, data: rows });
    } catch (error) {
        return res.status(500).json({ success: false, message: error.message });
    }
};

/**
 * POST /api/accounting/tally-imports/mapping-profiles
 */
export const saveXmlMappingProfile = async (req, res) => {
    try {
        const companyId = resolveCompanyId(req);
        if (!companyId) return res.status(400).json({ success: false, message: 'Company ID is required.' });
        if (req.user?.role === 'employee') return res.status(403).json({ success: false, message: 'Permission denied.' });
        const { profile_name, source_format = 'CUSTOM_XML', root_signature = null, field_mappings } = req.body || {};
        if (!profile_name || !field_mappings || typeof field_mappings !== 'object') {
            return res.status(400).json({ success: false, message: 'Profile name and field mappings are required.' });
        }
        const { rows } = await pool.query(`
            INSERT INTO xml_mapping_profiles (company_id, profile_name, source_format, root_signature, field_mappings, created_by)
            VALUES ($1, $2, $3, $4, $5::jsonb, $6)
            ON CONFLICT (company_id, (LOWER(TRIM(profile_name))))
            DO UPDATE SET
                source_format = EXCLUDED.source_format,
                root_signature = COALESCE(EXCLUDED.root_signature, xml_mapping_profiles.root_signature),
                field_mappings = EXCLUDED.field_mappings,
                is_active = TRUE,
                updated_at = CURRENT_TIMESTAMP
            RETURNING *
        `, [Number(companyId), String(profile_name).trim(), source_format, root_signature, JSON.stringify(field_mappings), req.user?.employee_id || null]);
        return res.status(201).json({ success: true, data: rows[0] });
    } catch (error) {
        return res.status(500).json({ success: false, message: error.message });
    }
};

/**
 * DELETE /api/accounting/tally-imports/mapping-profiles/:profile_id
 */
export const deleteXmlMappingProfile = async (req, res) => {
    try {
        const companyId = resolveCompanyId(req);
        const { profile_id } = req.params;
        if (!companyId || !profile_id) return res.status(400).json({ success: false, message: 'Company ID and Profile ID are required.' });
        await pool.query(
            `UPDATE xml_mapping_profiles SET is_active = FALSE, updated_at = CURRENT_TIMESTAMP WHERE company_id = $1 AND profile_id = $2`,
            [Number(companyId), Number(profile_id)]
        );
        return res.json({ success: true, message: 'Mapping profile deleted.' });
    } catch (error) {
        return res.status(500).json({ success: false, message: error.message });
    }
};

const parseExportOptions = (req) => {
    const src = { ...(req.query || {}), ...(req.body || {}) };
    return {
        moduleType: src.module_type || 'MASTER_DATA',
        previewModuleType: src.preview_module_type || src.module_type || 'MASTER_DATA',
        financialYearId: src.financial_year_id ? Number(src.financial_year_id) : null,
        fromDate: src.from_date || null,
        toDate: src.to_date || null,
        includeOpeningBalances: parseBool(src.include_opening_balances, true),
        includeClosingValuations: parseBool(src.include_closing_valuations, true),
        expectedSnapshotHash: src.expected_snapshot_hash || src.snapshot_hash || null
    };
};

/**
 * POST /api/accounting/tally-imports/export-preview
 * Generate full financial preview, contextual reports, reconciliation, validation, and snapshot hash BEFORE export.
 */
export const previewTallyXmlExportEndpoint = async (req, res) => {
    try {
        const companyId = resolveCompanyId(req);
        if (!companyId) {
            return res.status(400).json({ success: false, message: 'Company ID is required.' });
        }
        const branchId = resolveBranchId(req);
        const opts = parseExportOptions(req);

        const preview = await previewTallyXmlExport(pool, Number(companyId), {
            ...opts,
            branchId
        });

        return res.status(200).json({ success: true, data: preview });
    } catch (error) {
        console.error('Error in previewTallyXmlExportEndpoint:', error);
        return res.status(error.statusCode || 500).json({
            success: false,
            message: error.message,
            details: error.details || null
        });
    }
};

/**
 * GET /api/accounting/tally-imports/export-history
 * List company- and branch-scoped Tally XML export audit logs.
 */
export const getTallyExportHistory = async (req, res) => {
    try {
        const companyId = resolveCompanyId(req);
        if (!companyId) {
            return res.status(400).json({ success: false, message: 'Company ID is required.' });
        }
        const branchId = resolveBranchId(req);
        const limit = req.query?.limit || 30;
        const rows = await listTallyXmlExports(pool, Number(companyId), { branchId, limit });
        return res.status(200).json({ success: true, data: rows });
    } catch (error) {
        console.error('Error in getTallyExportHistory:', error);
        return res.status(error.statusCode || 500).json({ success: false, message: error.message });
    }
};

const verifyPreviewAndBuildAudit = async (companyId, branchId, opts) => {
    const previewScope = normalizeExportModuleType(opts.previewModuleType || opts.moduleType);
    const preview = await previewTallyXmlExport(pool, Number(companyId), {
        moduleType: previewScope,
        financialYearId: opts.financialYearId,
        fromDate: opts.fromDate,
        toDate: opts.toDate,
        branchId,
        includeOpeningBalances: opts.includeOpeningBalances,
        includeClosingValuations: opts.includeClosingValuations
    });

    if (opts.expectedSnapshotHash && String(opts.expectedSnapshotHash) !== String(preview.snapshot_hash)) {
        const err = new Error('Export preview is stale because accounting data changed after preview generation. Please regenerate Export Preview before downloading.');
        err.statusCode = 409;
        err.details = { expected_snapshot_hash: opts.expectedSnapshotHash, current_snapshot_hash: preview.snapshot_hash };
        throw err;
    }

    if (!preview.validation.can_export) {
        const firstErr = preview.validation.errors?.[0];
        const err = new Error(firstErr ? `Export blocked: ${firstErr.title} — ${firstErr.message}` : 'Export blocked due to validation failures.');
        err.statusCode = 422;
        err.details = { validation: preview.validation };
        throw err;
    }
    return preview;
};

/**
 * POST /api/accounting/tally-imports/export-bundle
 * Atomically export BOTH validated Master XML and Transaction XML from the verified preview snapshot.
 */
export const exportTallyXmlBundle = async (req, res) => {
    try {
        const companyId = resolveCompanyId(req);
        if (!companyId) {
            return res.status(400).json({ success: false, message: 'Company ID is required.' });
        }
        const branchId = resolveBranchId(req);
        const opts = parseExportOptions(req);
        const preview = await verifyPreviewAndBuildAudit(companyId, branchId, {
            ...opts,
            previewModuleType: 'COMBINED'
        });

        const masterRes = await exportTallyXmlWithMeta(pool, Number(companyId), {
            ...opts,
            moduleType: 'MASTER_DATA',
            branchId,
            expectedSnapshotHash: null,
            enforceValidation: false
        });
        const txRes = await exportTallyXmlWithMeta(pool, Number(companyId), {
            ...opts,
            moduleType: 'DAY_BOOK',
            branchId,
            expectedSnapshotHash: null,
            enforceValidation: false
        });

        const exportRecord = await recordTallyXmlExport(pool, {
            companyId,
            branchId,
            financialYearId: preview.selection.financial_year_id,
            financialYearLabel: preview.selection.financial_year_label,
            exportType: 'COMBINED',
            downloadTarget: 'BOTH_BUNDLE',
            fromDate: preview.selection.from_date,
            toDate: preview.selection.to_date,
            includeOpeningBalances: preview.selection.include_opening_balances,
            includeClosingValuations: preview.selection.include_closing_valuations,
            masterCount: preview.master_preview.total_groups + preview.master_preview.total_ledgers + preview.master_preview.stock_items_count,
            masterBreakdown: {
                groups: preview.master_preview.total_groups,
                ledgers: preview.master_preview.total_ledgers,
                stock_items: preview.master_preview.stock_items_count,
                closing_valuations: preview.master_preview.closing_valuations_count
            },
            voucherCount: preview.transaction_preview.total_vouchers,
            financialTotals: preview.summary,
            validationStatus: preview.validation.status,
            validationSummary: {
                passed_count: preview.validation.passed_count,
                warning_count: preview.validation.warning_count,
                error_count: preview.validation.error_count
            },
            snapshotHash: preview.snapshot_hash,
            exportedBy: req.user?.employee_id || null,
            exportedByName: req.user?.full_name || req.user?.email || null
        });

        return res.status(200).json({
            success: true,
            data: {
                master_filename: 'tectumsme_masters.xml',
                transaction_filename: 'tectumsme_transactions.xml',
                master_xml: masterRes.xml,
                transaction_xml: txRes.xml,
                snapshot_hash: preview.snapshot_hash,
                export_record: exportRecord
            }
        });
    } catch (error) {
        console.error('Error in exportTallyXmlBundle:', error);
        return res.status(error.statusCode || 500).json({
            success: false,
            message: error.message,
            details: error.details || null
        });
    }
};

/**
 * GET /api/accounting/tally-imports/export
 * Export validated SME database Masters, Vouchers, Combined, Trial Balance, Balance Sheet, or P&L as genuine TallyPrime XML.
 */
export const exportTallyXmlFile = async (req, res) => {
    try {
        const companyId = resolveCompanyId(req);
        if (!companyId) {
            return res.status(400).json({ success: false, message: 'Company ID is required.' });
        }

        const branchId = resolveBranchId(req);
        const opts = parseExportOptions(req);
        const targetMod = normalizeExportModuleType(opts.moduleType);
        const isInterchange = ['MASTER_DATA', 'DAY_BOOK', 'COMBINED'].includes(targetMod);

        let preview = null;
        if (isInterchange) {
            preview = await verifyPreviewAndBuildAudit(companyId, branchId, opts);
        }

        const { xml, dataset } = await exportTallyXmlWithMeta(pool, Number(companyId), {
            ...opts,
            moduleType: targetMod,
            branchId,
            expectedSnapshotHash: isInterchange ? null : opts.expectedSnapshotHash,
            enforceValidation: false
        });

        const downloadTarget = targetMod === 'MASTER_DATA'
            ? 'MASTER_XML'
            : (targetMod === 'DAY_BOOK' ? 'TRANSACTION_XML' : (targetMod === 'COMBINED' ? 'COMBINED_XML' : 'SINGLE'));

        await recordTallyXmlExport(pool, {
            companyId,
            branchId,
            financialYearId: dataset.financialYear ? Number(dataset.financialYear.financial_year_id) : null,
            financialYearLabel: dataset.financialYear?.year_label || null,
            exportType: targetMod,
            downloadTarget,
            fromDate: dataset.fromDate,
            toDate: dataset.toDate,
            includeOpeningBalances: dataset.includeOpeningBalances,
            includeClosingValuations: dataset.includeClosingValuations,
            masterCount: dataset.exportGroups.length + dataset.exportLedgers.length + dataset.exportProducts.length,
            masterBreakdown: {
                groups: dataset.exportGroups.length,
                ledgers: dataset.exportLedgers.length,
                stock_items: dataset.exportProducts.length,
                closing_valuations: dataset.exportValuations.length
            },
            voucherCount: dataset.exportVouchers.length,
            financialTotals: preview ? preview.summary : {},
            validationStatus: preview ? preview.validation.status : 'PASSED',
            validationSummary: preview
                ? {
                    passed_count: preview.validation.passed_count,
                    warning_count: preview.validation.warning_count,
                    error_count: preview.validation.error_count
                }
                : {},
            snapshotHash: dataset.snapshot_hash,
            exportedBy: req.user?.employee_id || null,
            exportedByName: req.user?.full_name || req.user?.email || null
        });

        const safeMod = String(opts.moduleType).toLowerCase().replace(/[^a-z0-9_-]/g, '_');
        res.setHeader('Content-Type', 'application/xml; charset=utf-8');
        res.setHeader('Content-Disposition', `attachment; filename="tectumsme_${safeMod}.xml"`);
        res.setHeader('X-Export-Snapshot-Hash', dataset.snapshot_hash);
        return res.status(200).send(xml);
    } catch (error) {
        console.error('Error in exportTallyXmlFile:', error);
        return res.status(error.statusCode || 500).json({
            success: false,
            message: error.message,
            details: error.details || null
        });
    }
};
