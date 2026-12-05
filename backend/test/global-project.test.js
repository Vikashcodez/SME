import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const backendRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const projectRoot = path.resolve(backendRoot, '..');
const backendSourceRoot = path.join(backendRoot, 'src');
const frontendSourceRoot = path.join(projectRoot, 'frontend', 'src');

const walk = (directory, extension) => readdirSync(directory, { withFileTypes: true })
    .flatMap((entry) => {
        const entryPath = path.join(directory, entry.name);
        if (entry.isDirectory()) return walk(entryPath, extension);
        return entry.name.endsWith(extension) ? [entryPath] : [];
    });

const backendFiles = walk(backendSourceRoot, '.js');
const routeFiles = walk(path.join(backendSourceRoot, 'routes'), '.js');
const frontendPages = walk(path.join(frontendSourceRoot, 'pages'), '.jsx');

const read = (filePath) => readFileSync(filePath, 'utf8');

test('global project inventory is complete', () => {
    assert.ok(backendFiles.length >= 50, `Expected at least 50 backend source files, found ${backendFiles.length}`);
    assert.ok(routeFiles.length >= 20, `Expected at least 20 route modules, found ${routeFiles.length}`);
    assert.ok(frontendPages.length >= 30, `Expected at least 30 frontend pages, found ${frontendPages.length}`);
});

test('backend package exposes the global test command', () => {
    const packageJson = JSON.parse(read(path.join(backendRoot, 'package.json')));
    assert.equal(packageJson.scripts.test, 'node --test test/global-project.test.js test/foreign-key-import.test.js test/sales-tax-profit.test.js');
});

test('frontend package exposes build and lint commands', () => {
    const packageJson = JSON.parse(read(path.join(projectRoot, 'frontend', 'package.json')));
    assert.equal(packageJson.scripts.build, 'vite build');
    assert.equal(packageJson.scripts.lint, 'eslint .');
});

test('application mounts every route module', () => {
    const appSource = read(path.join(backendSourceRoot, 'app.js'));
    for (const routeFile of routeFiles) {
        const routeName = path.basename(routeFile, '.js');
        assert.match(appSource, new RegExp(routeName.replace('.', '\\.'), 'i'), `${routeName} is not mounted in app.js`);
    }
});

for (const filePath of backendFiles) {
    test(`backend syntax: ${path.relative(projectRoot, filePath)}`, () => {
        execFileSync(process.execPath, ['--check', filePath], { stdio: 'pipe' });
    });
}

for (const filePath of routeFiles) {
    test(`route contract: ${path.relative(projectRoot, filePath)}`, () => {
        const source = read(filePath);
        assert.match(source, /express\.Router\(\)/, 'route module must create an Express router');
        assert.match(source, /export default\s+\w+/, 'route module must export its router');
    });
}

for (const filePath of frontendPages) {
    test(`frontend page contract: ${path.relative(projectRoot, filePath)}`, () => {
        const source = read(filePath);
        assert.match(source, /export default\s+\w+|export\s*\{\s*default\s*\}/, 'page must expose a default export');
        assert.ok(source.includes('React') || source.includes('useState') || source.includes('useEffect'), 'page must contain a React component');
    });
}

test('accounting Day Book preserves date-range filtering', () => {
    const controller = read(path.join(backendSourceRoot, 'controllers', 'Accounting.Controller.js'));
    const page = read(path.join(frontendSourceRoot, 'pages', 'Commercial', 'DayBook.jsx'));
    assert.match(controller, /from_date/);
    assert.match(controller, /to_date/);
    assert.match(controller, /voucher_date >= \$2/);
    assert.match(controller, /voucher_date <= \$3/);
    assert.match(page, /fromDate/);
    assert.match(page, /toDate/);
});

test('accounting Day Book excludes unpaid purchase invoices', () => {
    const controller = read(path.join(backendSourceRoot, 'controllers', 'Accounting.Controller.js'));
    const getDayBookBody = controller.substring(
        controller.indexOf('export const getDayBook'),
        controller.indexOf('export const getProfitAndLoss')
    );
    assert.match(getDayBookBody, /source_module IS DISTINCT FROM 'PURCHASE_INVOICE'/);
    assert.match(controller, /source_module IS DISTINCT FROM 'PURCHASE_INVOICE'/);
});

test('accounting Day Book returns separate debit and credit totals', () => {
    const controller = read(path.join(backendSourceRoot, 'controllers', 'Accounting.Controller.js'));
    const page = read(path.join(frontendSourceRoot, 'pages', 'Commercial', 'DayBook.jsx'));
    assert.match(controller, /AS total_debit/);
    assert.match(controller, /AS total_credit/);
    assert.match(page, /v\.total_debit/);
    assert.match(page, /v\.total_credit/);
});

test('purchase payment locks invoices during settlement', () => {
    const source = read(path.join(backendSourceRoot, 'controllers', 'Purchase.Controller.js'));
    assert.match(source, /purchase_invoice_id = \$1 AND company_id = \$2\s+FOR UPDATE/);
});

test('ledger balance updates use the centralized posting helper', () => {
    const posting = read(path.join(backendSourceRoot, 'services', 'AccountingPosting.js'));
    const purchase = read(path.join(backendSourceRoot, 'controllers', 'Purchase.Controller.js'));
    const sales = read(path.join(backendSourceRoot, 'controllers', 'Sales.Controller.js'));
    assert.match(posting, /export const applyLedgerBalance/);
    assert.ok(purchase.includes('applyLedgerBalance'));
    assert.ok(sales.includes('applyLedgerBalance'));
    assert.doesNotMatch(purchase, /UPDATE ledgers SET current_balance = current_balance [+-]/);
    assert.doesNotMatch(sales, /UPDATE ledgers\s+SET current_balance = current_balance [+-]/);
});

test('accounting schema enforces one-sided voucher lines', () => {
    const schema = read(path.join(backendSourceRoot, 'config', 'accounting_schema.js'));
    assert.match(schema, /ck_debit_or_credit/);
    assert.match(schema, /debit_amount > 0 AND credit_amount = 0/);
    assert.match(schema, /credit_amount > 0 AND debit_amount = 0/);
});

test('balance sheet classifies cash and bank by control-group code', () => {
    const controller = read(path.join(backendSourceRoot, 'controllers', 'Accounting.Controller.js'));
    assert.match(controller, /const balanceAssetGroupCode/);
    assert.match(controller, /GRP-CASH/);
    assert.match(controller, /GRP-BANK/);
    assert.match(controller, /BANK_OVERDRAFT/);
    assert.match(controller, /normalizeLegacyPositiveAsset/);
    assert.match(controller, /isOverdraftAccount/);
});

test('compliance payroll is integrated with accounting and statutory records', () => {
    const controller = read(path.join(backendSourceRoot, 'controllers', 'Compliance.Controller.js'));
    const routes = read(path.join(backendSourceRoot, 'routes', 'Compliance.Routes.js'));
    const schema = read(path.join(backendSourceRoot, 'config', 'accounting_schema.js'));
    assert.match(schema, /CREATE TABLE IF NOT EXISTS payroll_runs/);
    assert.match(schema, /CREATE TABLE IF NOT EXISTS compliance_challans/);
    assert.match(schema, /CREATE TABLE IF NOT EXISTS form16_records/);
    assert.match(controller, /postJournal/);
    assert.match(controller, /applyLedgerBalance/);
    assert.match(controller, /generateForm16/);
    assert.match(routes, /\/payroll-runs/);
    assert.match(routes, /\/challans/);
    assert.match(routes, /\/form16/);
});

test('GRN and Spreadsheet Excel import contracts: foreign key resolution and bulk import endpoints', () => {
    const grnController = read(path.join(backendSourceRoot, 'controllers', 'Grn.Controller.js'));
    const grnRoutes = read(path.join(backendSourceRoot, 'routes', 'Grn.Routes.js'));
    const fkResolver = read(path.join(backendSourceRoot, 'services', 'ForeignKeyResolver.js'));
    const apiService = read(path.join(frontendSourceRoot, 'services', 'api.js'));
    const grnPage = read(path.join(frontendSourceRoot, 'pages', 'Inventory', 'GrnManagement.jsx'));

    // Check backend foreign key resolver
    assert.match(fkResolver, /export const resolveVendorId/);
    assert.match(fkResolver, /export const resolveCustomerId/);
    assert.match(fkResolver, /export const resolveBranchId/);
    assert.match(fkResolver, /export const resolveRawMaterialId/);
    assert.match(fkResolver, /export const resolveProductId/);
    assert.match(fkResolver, /export const resolveAccountGroupId/);

    // Check GRN bulk import controller and routes
    assert.match(grnController, /export const bulkImportGrns/);
    assert.match(grnController, /resolveVendorId/);
    assert.match(grnController, /resolveRawMaterialId/);
    assert.match(grnController, /resolveBranchId/);
    assert.match(grnRoutes, /router\.post\('\/bulk-import',\s*bulkImportGrns\)/);

    // Check frontend API and GRN Management UI
    assert.match(apiService, /bulkImport:\s*\(data\)\s*=>\s*api\.post\('\/grn\/bulk-import'/);
    assert.match(grnPage, /ExcelImportModal/);
    assert.match(grnPage, /GRN_IMPORT_COLUMNS/);
    assert.match(grnPage, /handleBulkImportGrn/);
    assert.match(grnPage, /Import Data/);
});

test('unified Tally Voucher Entry page supports GRN/Purchase, Sales, Receipt, Payment, Stock In/Out, and Journal/Contra', () => {
    const voucherPage = read(path.join(frontendSourceRoot, 'pages', 'Commercial', 'VoucherEntry.jsx'));
    const appSource = read(path.join(frontendSourceRoot, 'App.jsx'));
    assert.match(voucherPage, /PURCHASE_INWARD/);
    assert.match(voucherPage, /SALES_OUTWARD/);
    assert.match(voucherPage, /STOCK_MOVEMENT/);
    assert.match(voucherPage, /ACCOUNTING_VOUCHER/);
    assert.match(voucherPage, /RECEIPT/);
    assert.match(voucherPage, /PAYMENT/);
    assert.match(appSource, /\/voucher-entry/);
    assert.match(appSource, /\/branch\/voucher-entry/);
});

test('all Tally voucher and bill forms include Narration support backed by schema & controllers', () => {
    const voucherPage = read(path.join(frontendSourceRoot, 'pages', 'Commercial', 'VoucherEntry.jsx'));
    const salesPage = read(path.join(frontendSourceRoot, 'pages', 'Commercial', 'SalesInvoiceManagement.jsx'));
    const purchasePage = read(path.join(frontendSourceRoot, 'pages', 'Commercial', 'PurchaseInvoiceManagement.jsx'));
    const salesCtrl = read(path.join(backendSourceRoot, 'controllers', 'Sales.Controller.js'));
    const purchaseCtrl = read(path.join(backendSourceRoot, 'controllers', 'Purchase.Controller.js'));
    const grnCtrl = read(path.join(backendSourceRoot, 'controllers', 'Grn.Controller.js'));
    const schema = read(path.join(backendSourceRoot, 'config', 'accounting_schema.js'));

    // Unified Tally Voucher Entry page exposes Narration across all modes
    assert.match(voucherPage, /const NarrationField =/);
    assert.match(voucherPage, /grnForm\.remarks/);
    assert.match(voucherPage, /purchaseBillForm\.narration/);
    assert.match(voucherPage, /salesForm\.narration/);
    assert.match(voucherPage, /receiptForm\.narration/);
    assert.match(voucherPage, /paymentForm\.narration/);
    assert.match(voucherPage, /stockMovementForm\.notes/);
    assert.match(voucherPage, /mfgJournalForm\.narration/);

    // Standalone Sales & Purchase Invoice creation forms include Narration
    assert.match(salesPage, /form\.narration/);
    assert.match(salesPage, /viewInvoice\.narration/);
    assert.match(purchasePage, /newInvoice\.narration/);
    assert.match(purchasePage, /selectedInvoice\.narration/);

    // Backend schema and controllers accept & persist narration
    assert.match(schema, /ALTER TABLE sales_invoices ADD COLUMN IF NOT EXISTS narration TEXT/);
    assert.match(schema, /ALTER TABLE purchase_invoices ADD COLUMN IF NOT EXISTS narration TEXT/);
    assert.match(salesCtrl, /COALESCE\(si\.narration, v\.narration\) AS narration/);
    assert.match(purchaseCtrl, /COALESCE\(pi\.narration, v\.narration, g\.remarks\) AS narration/);
    assert.match(grnCtrl, /narration:\s*effectiveRemarks/);
});

test('Financial Year configuration, Tally period locks, Day Book monthly P&L overview, and Branch Dashboard integration', () => {
    const schema = read(path.join(backendSourceRoot, 'config', 'accounting_schema.js'));
    const posting = read(path.join(backendSourceRoot, 'services', 'AccountingPosting.js'));
    const acctCtrl = read(path.join(backendSourceRoot, 'controllers', 'Accounting.Controller.js'));
    const acctRoutes = read(path.join(backendSourceRoot, 'routes', 'Accounting.Routes.js'));
    const fyContext = read(path.join(frontendSourceRoot, 'context', 'FinancialYearContext.jsx'));
    const fyPage = read(path.join(frontendSourceRoot, 'pages', 'Commercial', 'FinancialYearSettings.jsx'));
    const dayBookPage = read(path.join(frontendSourceRoot, 'pages', 'Commercial', 'DayBook.jsx'));
    const branchDash = read(path.join(frontendSourceRoot, 'pages', 'BranchAdminDashboard.jsx'));
    const branchSidebar = read(path.join(frontendSourceRoot, 'components', 'layout', 'BranchAdmin', 'Sidebar.jsx'));
    const companySidebar = read(path.join(frontendSourceRoot, 'components', 'layout', 'CompanyAdmin', 'Sidebar.jsx'));
    const appSource = read(path.join(frontendSourceRoot, 'App.jsx'));

    assert.match(schema, /books_beginning_from DATE/);
    assert.match(schema, /is_current BOOLEAN NOT NULL DEFAULT FALSE/);
    assert.match(posting, /export const resolveFinancialYearForDate/);
    assert.match(posting, /export const ensureAccountingPeriodsForYear/);
    assert.match(acctCtrl, /export const getDayBookMonthlySummary/);
    assert.match(acctCtrl, /export const setCurrentFinancialYear/);
    assert.match(acctCtrl, /export const toggleFinancialYearClose/);
    assert.match(acctRoutes, /\/reports\/daybook-monthly-summary/);
    assert.match(acctRoutes, /\/financial-years\/:financial_year_id\/set-current/);
    assert.match(fyContext, /export const FinancialYearProvider/);
    assert.match(fyPage, /Define \/ Add New Financial Year/);
    assert.match(dayBookPage, /MONTHLY_OVERVIEW/);
    assert.match(dayBookPage, /getDayBookMonthlySummary/);
    assert.match(dayBookPage, /handleDrillDownMonth/);
    assert.match(branchDash, /Financial Year Configuration/);
    assert.match(branchSidebar, /\/branch\/financial-year/);
    assert.match(companySidebar, /\/financial-year/);
    assert.match(appSource, /FinancialYearProvider/);
    assert.match(appSource, /\/branch\/financial-year/);
});
