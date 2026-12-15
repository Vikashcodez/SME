import express from 'express';
import multer from 'multer';
import {
    getTallySchemaInfo,
    getTallyImportHistory,
    getTallyImportById,
    previewTallyImport,
    executeTallyImport,
    previewTallyXmlExportEndpoint,
    exportTallyXmlBundle,
    getTallyExportHistory,
    exportTallyXmlFile,
    getXmlMappingProfiles,
    saveXmlMappingProfile,
    deleteXmlMappingProfile
} from '../controllers/TallyImport.Controller.js';
import {
    getChartOfAccounts,
    getAccountGroups,
    getAccountGroupHierarchy,
    getAccountGroupSummary,
    getAccountGroupById,
    getAccountGroupClassification,
    getAccountGroupLedgers,
    createAccountGroup,
    previewAccountGroupAlterImpact,
    updateAccountGroup,
    deleteAccountGroup,
    bulkCreateAccountGroups,
    bulkUpdateAccountGroups,
    getLedgers,
    getLedgerById,
    createLedger,
    previewLedgerAlterImpact,
    getLedgerMigrationAssessment,
    getCentralizedLedgerBalances,
    getCentralizedGroupBalances,
    reconcileLedgerBalances,
    bulkImportLedgers,
    updateLedger,
    deleteLedger,
    getBankAccounts,
    createBankAccount,
    getLedgerStatement,
    getEligibleVoucherLedgers,
    createVoucher,
    getVouchers,
    getVoucherById,
    updateVoucher,
    postVoucherDraft,
    cancelVoucher,
    deleteVoucher,
    getTrialBalance,
    getDayBook,
    getProfitAndLoss,
    getBalanceSheet,
    getExpenseStatement,
    getFinancialYears,
    createFinancialYear,
    updateFinancialYear,
    setCurrentFinancialYear,
    toggleFinancialYearClose,
    setPeriodLock,
    getDayBookMonthlySummary,
    reverseVoucher
} from '../controllers/Accounting.Controller.js';
import { authenticate, enforceTenantScope, requireRoles, CANONICAL_ROLES } from '../middleware/auth.js';

const router = express.Router();
const tallyUpload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 1024 * 1024 * 1024 } // 1 GB max XML upload
});

router.use(authenticate);
router.use(enforceTenantScope);
router.use(requireRoles(CANONICAL_ROLES.BRANCH_ADMIN));

// Chart of Accounts & Groups
router.get('/chart-of-accounts', getChartOfAccounts);
router.get('/groups', getAccountGroups);
router.get('/groups/hierarchy', getAccountGroupHierarchy);
router.get('/groups/summary', getAccountGroupSummary);
router.post('/groups/bulk', bulkCreateAccountGroups);
router.put('/groups/bulk', bulkUpdateAccountGroups);
router.post('/groups', createAccountGroup);
router.get('/groups/:group_id', getAccountGroupById);
router.get('/groups/:group_id/summary', getAccountGroupSummary);
router.get('/groups/:group_id/classification', getAccountGroupClassification);
router.get('/groups/:group_id/ledgers', getAccountGroupLedgers);
router.post('/groups/:group_id/alter-preview', previewAccountGroupAlterImpact);
router.put('/groups/:group_id', updateAccountGroup);
router.delete('/groups/:group_id', deleteAccountGroup);

// Ledgers
router.get('/ledgers', getLedgers);
router.get('/ledgers/migration-assessment', getLedgerMigrationAssessment);
router.post('/ledgers/bulk-import', bulkImportLedgers);
router.post('/ledgers', createLedger);
router.get('/ledgers/:ledger_id', getLedgerById);
router.post('/ledgers/:ledger_id/alter-preview', previewLedgerAlterImpact);
router.put('/ledgers/:ledger_id', updateLedger);
router.delete('/ledgers/:ledger_id', deleteLedger);
router.get('/ledgers/:ledger_id/statement', getLedgerStatement);
router.get('/bank-accounts', getBankAccounts);
router.post('/bank-accounts', createBankAccount);

// Double-Entry Vouchers
router.get('/vouchers/eligible-ledgers', getEligibleVoucherLedgers);
router.get('/vouchers', getVouchers);
router.post('/vouchers', createVoucher);
router.get('/vouchers/:id', getVoucherById);
router.put('/vouchers/:id', updateVoucher);
router.post('/vouchers/:id/post', postVoucherDraft);
router.post('/vouchers/:id/cancel', cancelVoucher);
router.delete('/vouchers/:id', deleteVoucher);
router.post('/vouchers/:id/reverse', reverseVoucher);

// Financial years and period controls
router.get('/financial-years', getFinancialYears);
router.post('/financial-years', createFinancialYear);
router.put('/financial-years/:financial_year_id', updateFinancialYear);
router.patch('/financial-years/:financial_year_id/set-current', setCurrentFinancialYear);
router.post('/financial-years/:financial_year_id/set-current', setCurrentFinancialYear);
router.post('/financial-years/:financial_year_id/close', toggleFinancialYearClose);
router.post('/periods/:period_id/lock', setPeriodLock);

// Centralized Accounting Balance Engine Endpoints
router.get('/balances/ledgers', getCentralizedLedgerBalances);
router.get('/balances/groups', getCentralizedGroupBalances);
router.post('/balances/reconcile', reconcileLedgerBalances);

// Reports
router.get('/reports/trial-balance', getTrialBalance);
router.get('/reports/day-book', getDayBook);
router.get('/reports/daybook-monthly-summary', getDayBookMonthlySummary);
router.get('/reports/profit-loss', getProfitAndLoss);
router.get('/reports/balance-sheet', getBalanceSheet);
router.get('/reports/expenses', getExpenseStatement);

// Tally XML Interchange (Schema Inspection, Preview, Execute Import, History, Mapping Profiles & Export)
router.get('/tally-imports/schema', getTallySchemaInfo);
router.get('/tally-imports/history', getTallyImportHistory);
router.get('/tally-imports/history/:import_id', getTallyImportById);
router.get('/tally-imports/mapping-profiles', getXmlMappingProfiles);
router.post('/tally-imports/mapping-profiles', saveXmlMappingProfile);
router.delete('/tally-imports/mapping-profiles/:profile_id', deleteXmlMappingProfile);
router.post('/tally-imports/preview', tallyUpload.single('file'), previewTallyImport);
router.post('/tally-imports/execute', tallyUpload.single('file'), executeTallyImport);
router.post('/tally-imports/export-preview', previewTallyXmlExportEndpoint);
router.post('/tally-imports/export-bundle', exportTallyXmlBundle);
router.get('/tally-imports/export-history', getTallyExportHistory);
router.get('/tally-imports/export', exportTallyXmlFile);

export default router;
