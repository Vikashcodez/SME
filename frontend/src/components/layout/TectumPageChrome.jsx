import { useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import TectumBreadcrumb from './TectumBreadcrumb';
import TectumFooter from './TectumFooter';

const CUSTOM_FRAMED_PATHS = new Set([
  '/voucher-entry',
  '/branch/voucher-entry',
  '/trial-balance',
  '/branch/trial-balance',
  '/profit-and-loss',
  '/branch/profit-and-loss',
  '/balance-sheet',
  '/branch/balance-sheet',
  '/day-book',
  '/branch/day-book'
]);

const ROUTE_META = {
  '/companies': { section: 'Masters', current: 'Companies' },
  '/super-admin/data-import-export': { section: 'Reports', current: 'Data Import / Export' },
  '/employee/compliance': { section: 'Reports', current: 'Payroll & Form-16' },
  '/groups': { section: 'Accounting', current: 'Groups' },
  '/ledger-management': { section: 'Accounting', current: 'Ledgers' },
  '/chart-of-accounts': { section: 'Accounting', current: 'Chart of Accounts' },
  '/party-master': { section: 'Masters', current: 'Party Master' },
  '/tax-master': { section: 'Masters', current: 'GST & Tax Master' },
  '/financial-year': { section: 'Masters', current: 'Financial Year' },
  '/branch': { section: 'Masters', current: 'Branches' },
  '/roles': { section: 'Masters', current: 'Roles Master' },
  '/departments': { section: 'Masters', current: 'Departments' },
  '/employees': { section: 'Masters', current: 'Employees' },
  '/raw-materials': { section: 'Masters', current: 'Raw Material Master' },
  '/products': { section: 'Masters', current: 'Product Master' },
  '/services': { section: 'Masters', current: 'Service Master' },
  '/production-masters': { section: 'Masters', current: 'BOM & Production Masters' },
  '/sales-invoices': { section: 'Transactions', current: 'Sales Invoices' },
  '/quotations-orders': { section: 'Transactions', current: 'Quotations & Orders' },
  '/purchase-invoices': { section: 'Transactions', current: 'Purchase Bills' },
  '/receipts-settlement': { section: 'Transactions', current: 'Receipts & Settlements' },
  '/grn': { section: 'Transactions', current: 'Goods Receipt (GRN)' },
  '/manufacturing-journal': { section: 'Transactions', current: 'Stock & Mfg Journal' },
  '/production-orders': { section: 'Transactions', current: 'Production Orders' },
  '/production': { section: 'Transactions', current: 'Production Inventory' },
  '/quality-checks': { section: 'Transactions', current: 'Quality Check (QC)' },
  '/rework-management': { section: 'Transactions', current: 'Rework & Scrap' },
  '/raw-material-inventory': { section: 'Reports', current: 'Raw Materials Stock' },
  '/product-inventory': { section: 'Reports', current: 'Finished Goods Stock' },
  '/assets-inventory': { section: 'Reports', current: 'Fixed Assets' },
  '/compliance': { section: 'Reports', current: 'Statutory & GST/TDS' },
  '/data-import-export': { section: 'Reports', current: 'Excel Import / Export' },
  '/tally-imports': { section: 'Organization', current: 'Tally Imports (XML Interchange)' }
};

const getRouteMeta = (pathname) => {
  const normalized = pathname.startsWith('/branch/') ? pathname.slice('/branch'.length) : pathname;
  if (ROUTE_META[pathname]) return ROUTE_META[pathname];
  if (ROUTE_META[normalized]) return ROUTE_META[normalized];
  const seg = normalized.replace(/^\//, '').replace(/-/g, ' ');
  const label = seg ? seg.replace(/\b\w/g, (c) => c.toUpperCase()) : 'Module';
  return { section: 'Workspace', current: label };
};

const TectumPageChrome = ({ children }) => {
  const location = useLocation();
  const navigate = useNavigate();
  const { isSuperAdmin, isBranchAdmin, isEmployee } = useAuth();

  const searchParams = new URLSearchParams(location.search);
  const isOverview = searchParams.get('view') === 'overview';
  const isDashboardRoot = [
    '/company-dashboard',
    '/branch-dashboard',
    '/dashboard',
    '/employee-dashboard'
  ].includes(location.pathname);

  // Dashboards & the 5 redesigned Accounting/Voucher screens manage their own full layout
  if (isDashboardRoot || CUSTOM_FRAMED_PATHS.has(location.pathname)) {
    return children;
  }

  const homePath = isSuperAdmin
    ? '/dashboard'
    : isEmployee
    ? '/employee-dashboard'
    : isBranchAdmin
    ? '/branch-dashboard'
    : '/company-dashboard';

  const meta = isOverview
    ? { section: 'Reports', current: 'Overview' }
    : getRouteMeta(location.pathname);

  return (
    <div className="max-w-[1440px] mx-auto px-4 sm:px-6 py-4 space-y-4">
      <TectumBreadcrumb section={meta.section} current={meta.current} />

      <div className="tectum-universal-page">{children}</div>

      <TectumFooter
        hints={[
          { keys: ['Alt+G'], label: 'Gateway switcher' },
          { keys: ['Enter'], label: 'Next / Pick' },
          { keys: ['Ctrl+A'], label: 'Save form' },
          { keys: ['Esc'], label: 'Back' }
        ]}
        rightContent={
          <button
            type="button"
            onClick={() => navigate(homePath)}
            className="text-xs font-semibold text-[#0b5ed7] hover:underline"
          >
            Gateway
          </button>
        }
      />
    </div>
  );
};

export default TectumPageChrome;
