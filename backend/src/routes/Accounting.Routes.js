import express from 'express';
import {
    getChartOfAccounts,
    getAccountGroups,
    createAccountGroup,
    getLedgers,
    getLedgerById,
    createLedger,
    bulkImportLedgers,
    updateLedger,
    deleteLedger,
    getBankAccounts,
    createBankAccount,
    getLedgerStatement,
    createVoucher,
    getVouchers,
    getVoucherById,
    updateVoucher,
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
import { authenticate } from '../middleware/auth.js';

const router = express.Router();

router.use(authenticate);

// Chart of Accounts & Groups
router.get('/chart-of-accounts', getChartOfAccounts);
router.get('/groups', getAccountGroups);
router.post('/groups', createAccountGroup);

// Ledgers
router.get('/ledgers', getLedgers);
router.post('/ledgers/bulk-import', bulkImportLedgers);
router.post('/ledgers', createLedger);
router.get('/ledgers/:ledger_id', getLedgerById);
router.put('/ledgers/:ledger_id', updateLedger);
router.delete('/ledgers/:ledger_id', deleteLedger);
router.get('/ledgers/:ledger_id/statement', getLedgerStatement);
router.get('/bank-accounts', getBankAccounts);
router.post('/bank-accounts', createBankAccount);

// Double-Entry Vouchers
router.get('/vouchers', getVouchers);
router.post('/vouchers', createVoucher);
router.get('/vouchers/:id', getVoucherById);
router.put('/vouchers/:id', updateVoucher);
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

// Reports
router.get('/reports/trial-balance', getTrialBalance);
router.get('/reports/day-book', getDayBook);
router.get('/reports/daybook-monthly-summary', getDayBookMonthlySummary);
router.get('/reports/profit-loss', getProfitAndLoss);
router.get('/reports/balance-sheet', getBalanceSheet);
router.get('/reports/expenses', getExpenseStatement);

export default router;
