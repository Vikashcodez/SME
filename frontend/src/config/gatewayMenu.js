/**
 * Unified authorized navigation commands, Gateway menu groups, and keyboard bindings.
 * Shared across Gateway landing page, Header Gateway dropdown, and TallyKeyboardContext.
 */

export const GATEWAY_GROUPS = ['Masters', 'Transactions', 'Reports'];

export const getAuthorizedCommands = (roleKey) => {
  if (roleKey === 'super_admin') {
    return [
      { id: 'sa-gw', key: 'Alt+H', label: 'Company Overview', path: '/dashboard', group: 'Platform Control', gatewayGroup: null, primary: false, icon: 'LayoutDashboard' },
      { id: 'sa-dash', key: 'H', label: 'Company Overview', path: '/dashboard', group: 'Platform Control', gatewayGroup: 'Reports', primary: true, icon: 'LayoutDashboard', keywords: 'companies dashboard analytics overview' },
      { id: 'sa-comp', key: 'C', label: 'Add Company', path: '/companies', group: 'Platform Control', gatewayGroup: 'Masters', primary: true, icon: 'Building2', keywords: 'add create company directory tenants' }
    ];
  }

  if (roleKey === 'company_admin') {
    return [
      { id: 'ca-gw', key: 'Alt+H', label: 'Company Dashboard', path: '/company-dashboard', group: 'Company Control', gatewayGroup: null, primary: false, icon: 'LayoutDashboard' },
      { id: 'ca-dash', key: 'H', label: 'Company Dashboard', path: '/company-dashboard', group: 'Company Control', gatewayGroup: 'Reports', primary: true, icon: 'LayoutDashboard', keywords: 'company dashboard branches summary admins' },
      { id: 'ca-branch', key: 'B', label: 'Add Branch', path: '/branch', group: 'Company Control', gatewayGroup: 'Masters', primary: true, icon: 'Building2', keywords: 'add create branch admin management' }
    ];
  }

  if (roleKey === 'employee') {
    return [
      { id: 'emp-gw', key: 'Alt+H', label: 'Gateway Workspace', path: '/employee-dashboard', group: 'Gateway', gatewayGroup: null, primary: false, icon: 'LayoutDashboard' },
      { id: 'emp-dash', key: 'H', label: 'My Workspace', path: '/employee-dashboard?view=overview', group: 'Transactions', gatewayGroup: 'Transactions', primary: true, icon: 'LayoutDashboard', keywords: 'attendance tasks clock in leave desk' },
      { id: 'emp-comp', key: 'P', label: 'Payroll & Form-16', path: '/employee/compliance', group: 'Reports', gatewayGroup: 'Reports', primary: true, icon: 'ShieldCheck', keywords: 'salary tds compliance form 16' }
    ];
  }

  const isBranch = roleKey === 'branch_admin';
  const prefix = '/branch';
  const gatewayHomePath = '/branch-dashboard';

  const items = [
    // Gateway & Overview
    {
      id: 'gateway-home',
      key: 'Alt+H',
      label: 'Gateway Workspace',
      path: gatewayHomePath,
      group: 'Gateway',
      gatewayGroup: null,
      primary: false,
      icon: 'LayoutDashboard',
      keywords: 'home workspace gateway'
    },

    // MASTERS
    {
      id: 'chart-of-accounts',
      key: 'C',
      label: 'Chart of Accounts',
      path: `${prefix}/chart-of-accounts`,
      group: 'Masters',
      gatewayGroup: 'Masters',
      primary: true,
      icon: 'Network',
      keywords: 'create alter display account groups group master group summary multi group ledgers coa'
    },
    {
      id: 'create-group',
      key: 'Alt+G',
      label: 'Create Group',
      path: `${prefix}/groups?action=create`,
      group: 'Masters',
      gatewayGroup: 'Masters',
      primary: true,
      icon: 'FolderTree',
      keywords: 'create group primary subgroup ledger group tally'
    },
    {
      id: 'account-groups',
      key: 'G',
      label: 'Groups',
      path: `${prefix}/groups`,
      group: 'Accounting',
      gatewayGroup: 'Accounting',
      primary: true,
      icon: 'FolderTree',
      keywords: 'groups create alter view list display group summary predefined subgroups hierarchy'
    },
    {
      id: 'multi-group',
      key: 'Alt+M',
      label: 'Multi-Group Creation',
      path: `${prefix}/chart-of-accounts?action=multi-group`,
      group: 'Masters',
      gatewayGroup: 'Masters',
      primary: false,
      icon: 'Layers',
      keywords: 'bulk multi group create alter subgroups'
    },
    {
      id: 'create-ledger',
      key: 'Alt+L',
      label: 'Create Ledger',
      path: `${prefix}/ledger-management?action=create`,
      group: 'Masters',
      gatewayGroup: 'Masters',
      primary: true,
      icon: 'PlusCircle',
      keywords: 'create new ledger account bank cash party expense income'
    },
    {
      id: 'ledger-management',
      key: 'L',
      label: 'Ledgers & Banking',
      path: `${prefix}/ledger-management`,
      group: 'Masters',
      gatewayGroup: 'Masters',
      primary: true,
      icon: 'Wallet',
      keywords: 'alter list display ledger bank cash opening balance'
    },
    {
      id: 'party-master',
      key: 'M',
      label: 'Party Master',
      path: `${prefix}/party-master`,
      group: 'Masters',
      gatewayGroup: 'Masters',
      primary: true,
      icon: 'Users',
      keywords: 'customer vendor supplier party'
    },
    {
      id: 'financial-year',
      key: 'Y',
      label: 'Financial Year Configuration',
      path: `${prefix}/financial-year`,
      group: 'Masters',
      gatewayGroup: 'Masters',
      primary: false,
      icon: 'CalendarRange',
      keywords: 'fy period lock config settings F2 financial year'
    },
    {
      id: 'tax-master',
      key: 'X',
      label: 'GST & Tax Master',
      path: `${prefix}/tax-master`,
      group: 'Masters',
      gatewayGroup: 'Masters',
      primary: false,
      icon: 'FileText',
      keywords: 'gst cgst sgst igst tax'
    },
    {
      id: 'product-master',
      key: 'O',
      label: 'Product Master',
      path: `${prefix}/products`,
      group: 'Masters',
      gatewayGroup: 'Masters',
      primary: false,
      icon: 'Boxes',
      keywords: 'items products finished goods sku'
    },
    {
      id: 'raw-material-master',
      key: 'K',
      label: 'Raw Material Master',
      path: `${prefix}/raw-materials`,
      group: 'Masters',
      gatewayGroup: 'Masters',
      primary: false,
      icon: 'Package',
      keywords: 'raw materials items inventory'
    },
    {
      id: 'service-master',
      key: 'Alt+S',
      label: 'Service Master',
      path: `${prefix}/services`,
      group: 'Masters',
      gatewayGroup: 'Masters',
      primary: false,
      icon: 'Briefcase',
      keywords: 'services sac'
    },
    {
      id: 'production-masters',
      key: 'Alt+B',
      label: 'BOM & Production Masters',
      path: `${prefix}/production-masters`,
      group: 'Masters',
      gatewayGroup: 'Masters',
      primary: false,
      icon: 'Factory',
      keywords: 'bom bill of materials routing'
    },
    {
      id: 'employees',
      key: 'E',
      label: 'Staff / Employees',
      path: `${prefix}/employees`,
      group: 'Masters',
      gatewayGroup: 'Masters',
      primary: false,
      icon: 'UserCheck',
      keywords: 'hr staff directory'
    },
    {
      id: 'departments',
      key: 'Alt+D',
      label: 'Departments',
      path: `${prefix}/departments`,
      group: 'Masters',
      gatewayGroup: 'Masters',
      primary: false,
      icon: 'Network',
      keywords: 'org departments'
    },
    {
      id: 'roles',
      key: 'Alt+R',
      label: 'Roles Master',
      path: `${prefix}/roles`,
      group: 'Masters',
      gatewayGroup: 'Masters',
      primary: false,
      icon: 'ShieldCheck',
      keywords: 'permissions roles'
    },

    // TRANSACTIONS
    {
      id: 'sales-voucher',
      key: 'F8',
      label: 'Sales voucher',
      path: `${prefix}/voucher-entry?mode=SALES_OUTWARD`,
      group: 'Transactions',
      gatewayGroup: 'Transactions',
      primary: true,
      voucherMode: 'SALES_OUTWARD',
      icon: 'FileText',
      keywords: 'sales outward invoice billing'
    },
    {
      id: 'purchase-voucher',
      key: 'F9',
      label: 'Purchase voucher',
      path: `${prefix}/voucher-entry?mode=PURCHASE_INWARD`,
      group: 'Transactions',
      gatewayGroup: 'Transactions',
      primary: true,
      voucherMode: 'PURCHASE_INWARD',
      icon: 'ShoppingCart',
      keywords: 'purchase grn inward supplier bill'
    },
    {
      id: 'receipt-voucher',
      key: 'F6',
      label: 'Receipt',
      path: `${prefix}/voucher-entry?mode=RECEIPT`,
      group: 'Transactions',
      gatewayGroup: 'Transactions',
      primary: true,
      voucherMode: 'RECEIPT',
      icon: 'Receipt',
      keywords: 'receipt collection customer payment'
    },
    {
      id: 'payment-voucher',
      key: 'F5',
      label: 'Payment',
      path: `${prefix}/voucher-entry?mode=PAYMENT`,
      group: 'Transactions',
      gatewayGroup: 'Transactions',
      primary: true,
      voucherMode: 'PAYMENT',
      icon: 'CreditCard',
      keywords: 'payment vendor supplier bank cash'
    },
    {
      id: 'journal-voucher',
      key: 'F7',
      label: 'Journal voucher',
      path: `${prefix}/voucher-entry?mode=ACCOUNTING_VOUCHER&acct=JOURNAL`,
      group: 'Transactions',
      gatewayGroup: 'Transactions',
      primary: false,
      voucherMode: 'ACCOUNTING_VOUCHER',
      acct: 'JOURNAL',
      icon: 'ArrowRightLeft',
      keywords: 'journal double entry adjustment'
    },
    {
      id: 'contra-voucher',
      key: 'F4',
      label: 'Contra voucher',
      path: `${prefix}/voucher-entry?mode=ACCOUNTING_VOUCHER&acct=CONTRA`,
      group: 'Transactions',
      gatewayGroup: 'Transactions',
      primary: false,
      voucherMode: 'ACCOUNTING_VOUCHER',
      acct: 'CONTRA',
      icon: 'ArrowRightLeft',
      keywords: 'contra cash bank transfer'
    },
    {
      id: 'stock-movement-voucher',
      key: 'Alt+F7',
      label: 'Stock In / Out & Mfg Journal',
      path: `${prefix}/voucher-entry?mode=STOCK_MOVEMENT`,
      group: 'Transactions',
      gatewayGroup: 'Transactions',
      primary: false,
      voucherMode: 'STOCK_MOVEMENT',
      icon: 'Boxes',
      keywords: 'stock inward outward manufacturing conversion'
    },
    {
      id: 'all-voucher-entry',
      key: 'V',
      label: 'Voucher Entry (All)',
      path: `${prefix}/voucher-entry`,
      group: 'Transactions',
      gatewayGroup: 'Transactions',
      primary: false,
      icon: 'BookOpen',
      keywords: 'tally voucher entry combined ledger sales purchase receipt payment journal contra stock'
    },
    {
      id: 'sales-invoices',
      key: 'S',
      label: 'Sales Invoices',
      path: `${prefix}/sales-invoices`,
      group: 'Transactions',
      gatewayGroup: 'Transactions',
      primary: false,
      icon: 'Receipt',
      keywords: 'invoices register billing'
    },
    {
      id: 'quotations-orders',
      key: 'Q',
      label: 'Quotations & Orders',
      path: `${prefix}/quotations-orders`,
      group: 'Transactions',
      gatewayGroup: 'Transactions',
      primary: false,
      icon: 'FileText',
      keywords: 'sales orders quotations'
    },
    {
      id: 'purchase-invoices',
      key: 'U',
      label: 'Purchase Bills',
      path: `${prefix}/purchase-invoices`,
      group: 'Transactions',
      gatewayGroup: 'Transactions',
      primary: false,
      icon: 'FileText',
      keywords: 'purchase bills payable'
    },
    {
      id: 'receipts-settlement',
      key: 'R',
      label: 'Receipts & Settlements',
      path: `${prefix}/receipts-settlement`,
      group: 'Transactions',
      gatewayGroup: 'Transactions',
      primary: false,
      icon: 'Landmark',
      keywords: 'settlement receipts collection'
    },
    {
      id: 'grn',
      key: 'N',
      label: 'Goods Receipt (GRN)',
      path: `${prefix}/grn`,
      group: 'Transactions',
      gatewayGroup: 'Transactions',
      primary: false,
      icon: 'Truck',
      keywords: 'grn warehouse receipt'
    },
    {
      id: 'manufacturing-journal',
      key: 'J',
      label: 'Stock & Mfg Journal',
      path: `${prefix}/manufacturing-journal`,
      group: 'Transactions',
      gatewayGroup: 'Transactions',
      primary: false,
      icon: 'Factory',
      keywords: 'manufacturing production journal'
    },
    {
      id: 'production-orders',
      key: 'Alt+O',
      label: 'Production Orders',
      path: `${prefix}/production-orders`,
      group: 'Transactions',
      gatewayGroup: 'Transactions',
      primary: false,
      icon: 'Factory',
      keywords: 'work orders production'
    },
    ...(isBranch
      ? [
          {
            id: 'production-runs',
            key: 'Alt+P',
            label: 'Production Runs',
            path: '/branch/production',
            group: 'Transactions',
            gatewayGroup: 'Transactions',
            primary: false,
            icon: 'Factory',
            keywords: 'production inventory runs'
          }
        ]
      : [
          {
            id: 'production-inventory',
            key: 'Alt+P',
            label: 'Production Inventory',
            path: '/production',
            group: 'Transactions',
            gatewayGroup: 'Transactions',
            primary: false,
            icon: 'Factory',
            keywords: 'production inventory'
          }
        ]),
    {
      id: 'quality-checks',
      key: 'Alt+Q',
      label: 'Quality Check (QC)',
      path: `${prefix}/quality-checks`,
      group: 'Transactions',
      gatewayGroup: 'Transactions',
      primary: false,
      icon: 'ShieldCheck',
      keywords: 'qc inspection'
    },
    {
      id: 'rework-management',
      key: 'W',
      label: 'Rework & Scrap',
      path: `${prefix}/rework-management`,
      group: 'Transactions',
      gatewayGroup: 'Transactions',
      primary: false,
      icon: 'RefreshCw',
      keywords: 'rework scrap'
    },

    // REPORTS
    {
      id: 'trial-balance',
      key: 'T',
      label: 'Trial balance',
      path: `${prefix}/trial-balance`,
      group: 'Reports',
      gatewayGroup: 'Reports',
      primary: true,
      icon: 'BarChart3',
      keywords: 'trial balance groups audit'
    },
    {
      id: 'profit-and-loss',
      key: 'P',
      label: 'Profit & Loss Account',
      path: `${prefix}/profit-and-loss`,
      group: 'Reports',
      gatewayGroup: 'Reports',
      primary: true,
      icon: 'TrendingUp',
      keywords: 'p&l income expense trading net profit'
    },
    {
      id: 'balance-sheet',
      key: 'B',
      label: 'Balance Sheet',
      path: `${prefix}/balance-sheet`,
      group: 'Reports',
      gatewayGroup: 'Reports',
      primary: true,
      icon: 'Scale',
      keywords: 'assets liabilities equity capital'
    },
    {
      id: 'day-book',
      key: 'D',
      label: 'Day Book',
      path: `${prefix}/day-book`,
      group: 'Reports',
      gatewayGroup: 'Reports',
      primary: true,
      icon: 'BookOpen',
      keywords: 'day book daily vouchers register monthly summary'
    },
    {
      id: 'finance-overview',
      key: 'H',
      label: 'Finance Overview Dashboard',
      path: `${gatewayHomePath}?view=overview`,
      group: 'Reports',
      gatewayGroup: 'Reports',
      primary: false,
      icon: 'LayoutDashboard',
      keywords: 'command center kpi charts dashboard'
    },
    {
      id: 'raw-material-inventory',
      key: 'Alt+K',
      label: 'Raw Materials Stock',
      path: `${prefix}/raw-material-inventory`,
      group: 'Reports',
      gatewayGroup: 'Reports',
      primary: false,
      icon: 'Layers',
      keywords: 'stock summary raw materials inventory'
    },
    {
      id: 'product-inventory',
      key: 'Alt+I',
      label: 'Finished Goods Stock',
      path: `${prefix}/product-inventory`,
      group: 'Reports',
      gatewayGroup: 'Reports',
      primary: false,
      icon: 'Boxes',
      keywords: 'stock summary finished goods inventory'
    },
    {
      id: 'assets-inventory',
      key: 'F',
      label: 'Fixed Assets',
      path: `${prefix}/assets-inventory`,
      group: 'Reports',
      gatewayGroup: 'Reports',
      primary: false,
      icon: 'Briefcase',
      keywords: 'fixed assets register'
    },
    {
      id: 'compliance',
      key: 'Z',
      label: 'Payroll & Statutory (GST/TDS)',
      path: `${prefix}/compliance`,
      group: 'Reports',
      gatewayGroup: 'Reports',
      primary: false,
      icon: 'ShieldCheck',
      keywords: 'gst tds payroll compliance statutory'
    },
    {
      id: 'data-import-export',
      key: 'I',
      label: 'Excel Import / Export Hub',
      path: `${prefix}/data-import-export`,
      group: 'Reports',
      gatewayGroup: 'Reports',
      primary: false,
      icon: 'FileSpreadsheet',
      keywords: 'excel import export hub'
    },
    {
      id: 'tally-imports',
      key: 'Alt+X',
      label: 'Tally Imports (XML Interchange)',
      path: `${prefix}/tally-imports`,
      group: 'Reports',
      gatewayGroup: 'Reports',
      primary: false,
      icon: 'FileCode2',
      keywords: 'tally xml import export interchange schema table groups ledgers vouchers march trial balance balance sheet'
    }
  ];

  if (!isBranch) {
    items.push({
      id: 'branches-master',
      key: 'A',
      label: 'Branches (Branch IDs)',
      path: '/branch',
      group: 'Company Admin',
      gatewayGroup: 'Company Admin',
      primary: true,
      icon: 'Building2',
      keywords: 'branches branch id organization company admin'
    });
  }

  return items;
};

/**
 * Builds Tally-style Parent Menus with shortcuts (`Alt+1`..`Alt+6`) and Child Submenus.
 * Selecting a parent replaces the root menu panel in-place with that parent's child items.
 */
export const buildGatewaySections = (commands = []) => {
  const byId = new Map(commands.map((c) => [c.id, c]));
  const pick = (ids) => ids.map((id) => byId.get(id)).filter(Boolean);
  const override = (id, label) => {
    const cmd = byId.get(id);
    return cmd ? { ...cmd, label } : null;
  };

  // Super Admin: Strictly 2 items
  if (byId.has('sa-comp')) {
    return [
      {
        groupName: 'Platform Control',
        entries: pick(['sa-dash', 'sa-comp']).map((item) => ({ type: 'item', item }))
      }
    ];
  }

  // Company Admin: Strictly 2 items
  if (byId.has('ca-dash')) {
    return [
      {
        groupName: 'Company Control',
        entries: pick(['ca-dash', 'ca-branch']).map((item) => ({ type: 'item', item }))
      }
    ];
  }

  // Employee
  if (byId.has('emp-dash')) {
    return [
      {
        groupName: 'Workspace Menus',
        entries: [
          {
            type: 'parent',
            id: 'parent-emp-desk',
            label: 'Workspace',
            digit: '1',
            key: 'Alt+1',
            icon: 'LayoutDashboard',
            keywords: 'attendance tasks clock leave desk',
            children: pick(['emp-dash'])
          },
          {
            type: 'parent',
            id: 'parent-emp-reports',
            label: 'Reports & Payroll',
            digit: '2',
            key: 'Alt+2',
            icon: 'ShieldCheck',
            keywords: 'payroll salary compliance form 16 tds',
            children: pick(['emp-comp'])
          }
        ].filter((p) => p.children.length > 0)
      }
    ];
  }

  // Company Admin & Branch Admin: Tally-style top-level Parent Menus with unique shortcuts
  const masterDataChildren = [
    override('create-group', 'Create Accounting Group (Ledger Group)'),
    override('create-ledger', 'Create Ledger Account'),
    override('multi-group', 'Multi-Group Creation (Bulk)'),
    override('account-groups', 'Accounting Groups (List / Alter)'),
    override('ledger-management', 'Ledgers & Banking (List / Alter)'),
    override('product-master', 'Item Master (Products)'),
    override('raw-material-master', 'Raw Material Master'),
    override('party-master', 'Party Master'),
    override('service-master', 'Service Master'),
    override('tax-master', 'GST & Tax Master'),
    override('production-masters', 'BOM & Production Masters')
  ].filter(Boolean);

  const accountingChildren = [
    override('account-groups', 'Groups'),
    override('ledger-management', 'Ledgers'),
    override('chart-of-accounts', 'Chart of Accounts'),
    override('trial-balance', 'Trial Balance'),
    ...pick([
      'sales-voucher',
      'purchase-voucher',
      'receipt-voucher',
      'payment-voucher',
      'journal-voucher',
      'contra-voucher',
      'stock-movement-voucher',
      'all-voucher-entry'
    ])
  ].filter(Boolean);

  const salesPurchaseChildren = pick([
    // Standalone individual entry pages hidden from menu bar (handled in unified Voucher Entry):
    // 'sales-invoices',
    'quotations-orders'
    // 'purchase-invoices',
    // 'receipts-settlement'
  ]);

  const inventoryMfgChildren = pick([
    // Standalone individual GRN & Stock/Mfg Journal hidden from menu bar (handled in Voucher Entry F9 / Alt+F7):
    // 'grn',
    // 'manufacturing-journal',
    'raw-material-inventory',
    'product-inventory',
    'production-orders',
    'production-inventory',
    'production-runs',
    'quality-checks',
    'rework-management',
    'assets-inventory'
  ]);

  const reportChildren = pick([
    'trial-balance',
    'profit-and-loss',
    'balance-sheet',
    'day-book',
    'finance-overview'
  ]);

  const orgComplianceChildren = pick([
    'financial-year',
    'branches-master',
    'employees',
    'departments',
    'roles',
    'compliance',
    'data-import-export',
    'tally-imports'
  ]);

  const isCompanyAdminMenu = byId.has('branches-master');
  const companyAdminEntries = isCompanyAdminMenu
    ? [
        override('finance-overview', 'Company Dashboard'),
        override('branches-master', 'Branches (Branch IDs)')
      ]
        .filter(Boolean)
        .map((item) => ({ type: 'item', item }))
    : [];

  return [
    ...(companyAdminEntries.length > 0
      ? [
          {
            groupName: 'Company Admin',
            entries: companyAdminEntries
          }
        ]
      : []),
    {
      groupName: 'Masters & Accounting',
      entries: [
        {
          type: 'parent',
          id: 'parent-master-data',
          label: 'Master Data',
          digit: '1',
          key: 'Alt+1',
          icon: 'Database',
          keywords: 'create master groups accounting groups ledger item product raw material party tax bom',
          children: masterDataChildren
        },
        {
          type: 'parent',
          id: 'parent-accounting',
          label: 'Accounting',
          digit: '2',
          key: 'Alt+2',
          icon: 'BookOpen',
          keywords: 'chart of accounts coa vouchers sales purchase receipt payment journal contra',
          children: accountingChildren
        }
      ].filter((p) => p.children.length > 0)
    },
    {
      groupName: 'Operations',
      entries: [
        {
          type: 'parent',
          id: 'parent-sales-purchase',
          label: 'Sales & Purchase',
          digit: '3',
          key: 'Alt+3',
          icon: 'ShoppingCart',
          keywords: 'invoices quotations orders purchase bills settlements',
          children: salesPurchaseChildren
        },
        {
          type: 'parent',
          id: 'parent-inventory-mfg',
          label: 'Inventory & Mfg',
          digit: '4',
          key: 'Alt+4',
          icon: 'Boxes',
          keywords: 'grn stock production manufacturing qc rework fixed assets',
          children: inventoryMfgChildren
        }
      ].filter((p) => p.children.length > 0)
    },
    {
      groupName: 'Reports & Organization',
      entries: [
        {
          type: 'parent',
          id: 'parent-reports',
          label: 'Reports',
          digit: '5',
          key: 'Alt+5',
          icon: 'BarChart3',
          keywords: 'trial balance profit loss balance sheet day book overview',
          children: reportChildren
        },
        {
          type: 'parent',
          id: 'parent-org-compliance',
          label: 'Organization & Compliance',
          digit: '6',
          key: 'Alt+6',
          icon: 'Building2',
          keywords: 'financial year fy config branches employees departments roles compliance gst tds excel tally xml imports',
          children: orgComplianceChildren
        }
      ].filter((p) => p.children.length > 0)
    }
  ].filter((s) => s.entries.length > 0);
};

/**
 * Returns the main Quick Access shortcut items shown below the Gateway menu
 * so users can view keys at a glance and press or click them directly.
 */
export const getQuickAccessItems = (commands = []) => {
  const byId = new Map(commands.map((c) => [c.id, c]));

  if (byId.has('sa-comp')) {
    return ['sa-dash', 'sa-comp'].map((id) => byId.get(id)).filter(Boolean);
  }
  if (byId.has('ca-dash')) {
    return ['ca-dash', 'ca-branch'].map((id) => byId.get(id)).filter(Boolean);
  }
  if (byId.has('emp-dash')) {
    return ['emp-dash', 'emp-comp'].map((id) => byId.get(id)).filter(Boolean);
  }

  const quickSpecs = [
    ...(byId.has('branches-master')
      ? [
          { id: 'finance-overview', label: 'Company Dashboard' },
          { id: 'branches-master', label: 'Branches (Branch IDs)' }
        ]
      : []),
    { id: 'create-group', label: 'Create Group' },
    { id: 'create-ledger', label: 'Create Ledger' },
    { id: 'account-groups', label: 'Groups List' },
    { id: 'ledger-management', label: 'Ledgers' },
    { id: 'all-voucher-entry', label: 'Voucher Entry' },
    { id: 'sales-voucher', label: 'Sales Voucher' },
    { id: 'payment-voucher', label: 'Payment' },
    { id: 'balance-sheet', label: 'Balance Sheet' },
    { id: 'profit-and-loss', label: 'Profit & Loss A/c' },
    { id: 'trial-balance', label: 'Trial Balance' },
    { id: 'day-book', label: 'Day Book' },
    { id: 'financial-year', label: 'Financial Year Config (F2)' }
  ];

  return quickSpecs
    .map(({ id, label }) => {
      const cmd = byId.get(id);
      return cmd ? { ...cmd, quickLabel: label } : null;
    })
    .filter(Boolean);
};
