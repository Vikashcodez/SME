import { Fragment, useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { useAuth } from '../../context/AuthContext';
import { accounting as accountingApi, branches as branchesApi } from '../../services/api';
import { formatINR } from '../../utils/formatters';
import toast from 'react-hot-toast';
import {
  FileCode2,
  Database,
  UploadCloud,
  Download,
  Eye,
  CheckCircle2,
  RefreshCw,
  FolderTree,
  BookOpen,
  Scale,
  TrendingUp,
  BarChart3,
  Layers,
  Table2,
  History,
  ChevronDown,
  ChevronRight,
  Play,
  FileText,
  X
} from 'lucide-react';

const MODULE_OPTIONS = [
  {
    id: 'AUTO_DETECT',
    label: 'Complete XML (Auto-Detect)',
    shortLabel: 'All / Auto-Detect',
    icon: Layers,
    tables: 'account_groups, ledgers, products, vouchers, voucher_lines',
    description: 'Single Tally export containing Groups, Ledgers, Stock Items & Vouchers. Auto-maps each entity to its target table.'
  },
  {
    id: 'MASTER_DATA',
    label: 'Master Data',
    shortLabel: 'Master Data',
    icon: FolderTree,
    tables: 'account_groups, ledgers, products / raw_materials',
    description: 'Chart of Accounts Groups (<GROUP>), Ledgers & Parties (<LEDGER>), and Stock Items (<STOCKITEM>).'
  },
  {
    id: 'DAY_BOOK',
    label: 'Day Book / Vouchers',
    shortLabel: 'Day Book',
    icon: BookOpen,
    tables: 'vouchers, voucher_lines, bill_allocations',
    description: 'Double-entry Tally Vouchers (Sales, Purchase, Receipt, Payment, Contra, Journal, Notes) filterable by month.'
  },
  {
    id: 'TRIAL_BALANCE',
    label: 'Trial Balance',
    shortLabel: 'Trial Balance',
    icon: BarChart3,
    tables: 'tally_xml_imports, ledgers, account_groups',
    description: 'Tally Trial Balance XML (<DSPACCNAME>/<DSPACCINFO>) or closing balance export for reconciliation.'
  },
  {
    id: 'BALANCE_SHEET',
    label: 'Balance Sheet',
    shortLabel: 'Balance Sheet',
    icon: Scale,
    tables: 'tally_xml_imports, account_groups, ledgers',
    description: 'Equity, Liabilities, Fixed Assets & Current Assets statement snapshot and ledger mapping.'
  },
  {
    id: 'PROFIT_AND_LOSS',
    label: 'Profit & Loss',
    shortLabel: 'Profit & Loss',
    icon: TrendingUp,
    tables: 'tally_xml_imports, account_groups, ledgers',
    description: 'Trading & Profit & Loss statement XML (<PLNAME>/<PLAMT>) mapped to Income & Expense groups.'
  }
];

const MONTH_OPTIONS = [
  { value: '', label: 'All Months in XML' },
  { value: '04', label: 'April (04)' },
  { value: '05', label: 'May (05)' },
  { value: '06', label: 'June (06)' },
  { value: '07', label: 'July (07)' },
  { value: '08', label: 'August (08)' },
  { value: '09', label: 'September (09)' },
  { value: '10', label: 'October (10)' },
  { value: '11', label: 'November (11)' },
  { value: '12', label: 'December (12)' },
  { value: '01', label: 'January (01)' },
  { value: '02', label: 'February (02)' },
  { value: '03', label: 'March (03)' }
];

const ACTION_BADGE = {
  CREATE: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  READY_AUTO_LEDGER: 'bg-blue-50 text-blue-700 border-blue-200',
  CREATE_UNDER_FALLBACK: 'bg-amber-50 text-amber-700 border-amber-200',
  SKIP_PREDEFINED: 'bg-slate-100 text-slate-600 border-slate-200',
  EXISTS: 'bg-slate-100 text-slate-600 border-slate-200',
  SKIP_EXISTING: 'bg-slate-100 text-slate-600 border-slate-200',
  SKIP_CANCELLED: 'bg-slate-100 text-slate-500 border-slate-200',
  SKIP_OPTIONAL: 'bg-slate-100 text-slate-500 border-slate-200',
  EXISTS_OPENING_DIFF: 'bg-amber-50 text-amber-700 border-amber-200',
  ERROR_UNBALANCED: 'bg-rose-50 text-rose-700 border-rose-200',
  ERROR_DATE: 'bg-rose-50 text-rose-700 border-rose-200',
  ERROR_CLOSED_FY: 'bg-rose-50 text-rose-700 border-rose-200'
};

const TallyImports = () => {
  const { user } = useAuth();
  const companyId = user?.company_id;
  const fileInputRef = useRef(null);

  const [selectedModule, setSelectedModule] = useState('AUTO_DETECT');
  const [activeWorkspaceTab, setActiveWorkspaceTab] = useState('interchange'); // 'interchange' | 'schema' | 'history'

  // Live PostgreSQL Schema & Row Counts
  const [schemaData, setSchemaData] = useState(null);
  const [loadingSchema, setLoadingSchema] = useState(false);
  const [expandedTable, setExpandedTable] = useState('account_groups');

  // Upload & Filters
  const [branchesList, setBranchesList] = useState([]);
  const [selectedFile, setSelectedFile] = useState(null);
  const [xmlText, setXmlText] = useState('');
  const [monthFilter, setMonthFilter] = useState('');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [branchId, setBranchId] = useState('');
  const [stockTargetTable, setStockTargetTable] = useState('products');

  // Import Execution Controls
  const [importGroups, setImportGroups] = useState(true);
  const [importLedgers, setImportLedgers] = useState(true);
  const [importStockItems, setImportStockItems] = useState(true);
  const [importVouchers, setImportVouchers] = useState(true);
  const [autoCreateMissingLedgers, setAutoCreateMissingLedgers] = useState(true);
  const [updateExistingLedgerOpening, setUpdateExistingLedgerOpening] = useState(false);
  const [syncReportOpeningBalances, setSyncReportOpeningBalances] = useState(false);
  const [allowClosedFy, setAllowClosedFy] = useState(false);

  // Preview & Execution state
  const [previewLoading, setPreviewLoading] = useState(false);
  const [executing, setExecuting] = useState(false);
  const [previewData, setPreviewData] = useState(null);
  const [previewSectionTab, setPreviewSectionTab] = useState('groups');
  const [expandedVoucherIdx, setExpandedVoucherIdx] = useState(null);
  const [lastExecutionResult, setLastExecutionResult] = useState(null);

  // History & Snapshot viewer
  const [historyList, setHistoryList] = useState([]);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [selectedSnapshot, setSelectedSnapshot] = useState(null);

  const loadSchemaAndBranches = useCallback(async () => {
    if (!companyId) return;
    setLoadingSchema(true);
    try {
      const [schemaRes, branchRes] = await Promise.all([
        accountingApi.getTallyImportSchema({ company_id: companyId }),
        branchesApi.getAll({ company_id: companyId }).catch(() => ({ data: { data: [] } }))
      ]);
      setSchemaData(schemaRes.data?.data || null);
      const br = branchRes.data?.data || [];
      setBranchesList(br);
      setBranchId((prev) => prev || (br.length > 0 ? String(br[0].branch_id) : ''));
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to inspect database tables');
    } finally {
      setLoadingSchema(false);
    }
  }, [companyId]);

  const loadHistory = useCallback(async () => {
    if (!companyId) return;
    setLoadingHistory(true);
    try {
      const res = await accountingApi.getTallyImportHistory({ company_id: companyId, limit: 30 });
      setHistoryList(res.data?.data || []);
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to load Tally import history');
    } finally {
      setLoadingHistory(false);
    }
  }, [companyId]);

  useEffect(() => {
    if (!companyId) return undefined;
    let cancelled = false;
    Promise.all([
      accountingApi.getTallyImportSchema({ company_id: companyId }).catch(() => null),
      branchesApi.getAll({ company_id: companyId }).catch(() => ({ data: { data: [] } })),
      accountingApi.getTallyImportHistory({ company_id: companyId, limit: 30 }).catch(() => null)
    ]).then(([schemaRes, branchRes, histRes]) => {
      if (cancelled) return;
      if (schemaRes?.data?.data) setSchemaData(schemaRes.data.data);
      const br = branchRes?.data?.data || [];
      setBranchesList(br);
      setBranchId((prev) => prev || (br.length > 0 ? String(br[0].branch_id) : ''));
      if (histRes?.data?.data) setHistoryList(histRes.data.data);
    });
    return () => {
      cancelled = true;
    };
  }, [companyId]);

  const activeModuleMeta = useMemo(
    () => MODULE_OPTIONS.find((m) => m.id === selectedModule) || MODULE_OPTIONS[0],
    [selectedModule]
  );

  const buildPayload = () => {
    if (selectedFile) {
      const fd = new FormData();
      fd.append('file', selectedFile);
      fd.append('company_id', String(companyId));
      fd.append('module_type', selectedModule);
      if (monthFilter) fd.append('month_filter', monthFilter);
      if (fromDate) fd.append('from_date', fromDate);
      if (toDate) fd.append('to_date', toDate);
      if (branchId) fd.append('branch_id', branchId);
      fd.append('stock_target_table', stockTargetTable);
      fd.append('import_groups', String(importGroups));
      fd.append('import_ledgers', String(importLedgers));
      fd.append('import_stock_items', String(importStockItems));
      fd.append('import_vouchers', String(importVouchers));
      fd.append('auto_create_missing_ledgers', String(autoCreateMissingLedgers));
      fd.append('update_existing_ledger_opening', String(updateExistingLedgerOpening));
      fd.append('sync_report_opening_balances', String(syncReportOpeningBalances));
      fd.append('allow_closed_fy', String(allowClosedFy));
      return fd;
    }

    return {
      company_id: companyId,
      xml_content: xmlText,
      file_name: `pasted_${selectedModule.toLowerCase()}.xml`,
      module_type: selectedModule,
      month_filter: monthFilter || null,
      from_date: fromDate || null,
      to_date: toDate || null,
      branch_id: branchId || null,
      stock_target_table: stockTargetTable,
      import_groups: importGroups,
      import_ledgers: importLedgers,
      import_stock_items: importStockItems,
      import_vouchers: importVouchers,
      auto_create_missing_ledgers: autoCreateMissingLedgers,
      update_existing_ledger_opening: updateExistingLedgerOpening,
      sync_report_opening_balances: syncReportOpeningBalances,
      allow_closed_fy: allowClosedFy
    };
  };

  const pickBestPreviewTab = (data) => {
    if (!data?.preview) return;
    if (data.resolved_module === 'TRIAL_BALANCE' && data.preview.trial_balance_rows?.length) {
      setPreviewSectionTab('trial_balance');
    } else if (data.resolved_module === 'BALANCE_SHEET' && data.preview.balance_sheet_rows?.length) {
      setPreviewSectionTab('balance_sheet');
    } else if (data.resolved_module === 'PROFIT_AND_LOSS' && data.preview.profit_loss_rows?.length) {
      setPreviewSectionTab('profit_loss');
    } else if (data.resolved_module === 'DAY_BOOK' && data.preview.vouchers?.length) {
      setPreviewSectionTab('vouchers');
    } else if (data.preview.groups?.length) {
      setPreviewSectionTab('groups');
    } else if (data.preview.ledgers?.length) {
      setPreviewSectionTab('ledgers');
    } else if (data.preview.vouchers?.length) {
      setPreviewSectionTab('vouchers');
    } else if (data.preview.stock_items?.length) {
      setPreviewSectionTab('stock_items');
    }
  };

  const handleRunPreview = async (overrideMonth = null) => {
    if (!selectedFile && !xmlText.trim()) {
      toast.error('Upload a Tally .xml file or paste Tally XML content first.');
      return;
    }
    setPreviewLoading(true);
    setLastExecutionResult(null);
    try {
      const payload = buildPayload();
      if (typeof overrideMonth === 'string') {
        if (payload instanceof FormData) payload.set('month_filter', overrideMonth);
        else payload.month_filter = overrideMonth || null;
      }
      const res = await accountingApi.previewTallyXml(payload);
      const data = res.data?.data;
      setPreviewData(data);
      pickBestPreviewTab(data);
      toast.success('Dry-run preview ready! Review module & database table mappings before importing.');
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to parse Tally XML');
    } finally {
      setPreviewLoading(false);
    }
  };

  const handleExecuteImport = async () => {
    if (!previewData) {
      toast.error('Please run Dry-Run Preview first so you can verify target tables.');
      return;
    }
    setExecuting(true);
    try {
      const res = await accountingApi.executeTallyXml(buildPayload());
      const result = res.data?.data;
      setLastExecutionResult(result);
      toast.success(res.data?.message || 'Tally XML imported into database.');
      await Promise.all([loadSchemaAndBranches(), loadHistory()]);
      // Refresh preview so rows immediately reflect CREATED / SKIP_EXISTING status
      await handleRunPreview();
    } catch (err) {
      toast.error(err.response?.data?.message || 'Import execution failed');
    } finally {
      setExecuting(false);
    }
  };

  const handleExportXml = async () => {
    try {
      const res = await accountingApi.exportTallyXml({
        company_id: companyId,
        module_type: selectedModule,
        from_date: fromDate || undefined,
        to_date: toDate || undefined
      });
      const blob = new Blob([res.data], { type: 'application/xml;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `tectumsme_${selectedModule.toLowerCase()}.xml`;
      a.click();
      URL.revokeObjectURL(url);
      toast.success(`Exported ${activeModuleMeta.shortLabel} Tally XML.`);
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to export Tally XML');
    }
  };

  const loadSampleXmlTemplate = () => {
    const sample = `<ENVELOPE>
  <HEADER><TALLYREQUEST>Import Data</TALLYREQUEST></HEADER>
  <BODY>
    <IMPORTDATA>
      <REQUESTDESC><REPORTNAME>All Masters</REPORTNAME></REQUESTDESC>
      <REQUESTDATA>
        <TALLYMESSAGE>
          <GROUP NAME="Regional Debtors">
            <NAME>Regional Debtors</NAME>
            <PARENT>Sundry Debtors</PARENT>
          </GROUP>
        </TALLYMESSAGE>
        <TALLYMESSAGE>
          <LEDGER NAME="Acme Traders Pvt Ltd">
            <NAME>Acme Traders Pvt Ltd</NAME>
            <PARENT>Regional Debtors</PARENT>
            <OPENINGBALANCE>-12500.00</OPENINGBALANCE>
          </LEDGER>
        </TALLYMESSAGE>
        <TALLYMESSAGE>
          <VOUCHER VCHTYPE="Sales" ACTION="Create">
            <DATE>20270315</DATE>
            <VOUCHERTYPENAME>Sales</VOUCHERTYPENAME>
            <VOUCHERNUMBER>MAR-SLS-001</VOUCHERNUMBER>
            <NARRATION>March Supply to Acme Traders</NARRATION>
            <ALLLEDGERENTRIES.LIST>
              <LEDGERNAME>Acme Traders Pvt Ltd</LEDGERNAME>
              <ISDEEMEDPOSITIVE>Yes</ISDEEMEDPOSITIVE>
              <AMOUNT>-11800.00</AMOUNT>
            </ALLLEDGERENTRIES.LIST>
            <ALLLEDGERENTRIES.LIST>
              <LEDGERNAME>General Sales Account</LEDGERNAME>
              <ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE>
              <AMOUNT>10000.00</AMOUNT>
            </ALLLEDGERENTRIES.LIST>
            <ALLLEDGERENTRIES.LIST>
              <LEDGERNAME>Output CGST</LEDGERNAME>
              <ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE>
              <AMOUNT>900.00</AMOUNT>
            </ALLLEDGERENTRIES.LIST>
            <ALLLEDGERENTRIES.LIST>
              <LEDGERNAME>Output SGST</LEDGERNAME>
              <ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE>
              <AMOUNT>900.00</AMOUNT>
            </ALLLEDGERENTRIES.LIST>
          </VOUCHER>
        </TALLYMESSAGE>
      </REQUESTDATA>
    </IMPORTDATA>
  </BODY>
</ENVELOPE>`;
    setSelectedFile(null);
    setXmlText(sample);
    setMonthFilter('03');
    toast.success('Sample Tally XML (Groups + Ledgers + March Voucher) loaded. Click Preview XML Mapping.');
  };

  const openSnapshotDetail = async (importId) => {
    try {
      const res = await accountingApi.getTallyImportById(importId, { company_id: companyId });
      setSelectedSnapshot(res.data?.data || null);
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to load snapshot details');
    }
  };

  return (
    <div className="space-y-4">
      {/* Page Title & Mode Switcher */}
      <div className="bg-white border border-[#dce6f2] rounded-xl p-5 shadow-2xs">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
          <div>
            <div className="flex items-center gap-2.5">
              <div className="w-9 h-9 rounded-lg bg-[#e8f1fd] text-[#1d6ce0] flex items-center justify-center border border-[#bfd7f2]">
                <FileCode2 size={18} />
              </div>
              <div>
                <h1 className="text-xl font-bold text-[#0f2544] tracking-tight">
                  Tally Imports — XML Interchange
                </h1>
                <p className="text-xs text-slate-500 mt-0.5">
                  Inspect live PostgreSQL table schemas, preview Tally XML exports (Groups, Ledgers, March Vouchers, TB, BS, P&amp;L), and store cleanly in the database.
                </p>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setActiveWorkspaceTab('interchange')}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition flex items-center gap-1.5 ${
                activeWorkspaceTab === 'interchange'
                  ? 'bg-[#1d6ce0] text-white border-[#1d6ce0]'
                  : 'bg-white text-[#0f2544] border-[#dce6f2] hover:bg-[#f4f8fe]'
              }`}
            >
              <UploadCloud size={14} /> XML Interchange
            </button>
            <button
              type="button"
              onClick={() => setActiveWorkspaceTab('schema')}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition flex items-center gap-1.5 ${
                activeWorkspaceTab === 'schema'
                  ? 'bg-[#1d6ce0] text-white border-[#1d6ce0]'
                  : 'bg-white text-[#0f2544] border-[#dce6f2] hover:bg-[#f4f8fe]'
              }`}
            >
              <Database size={14} /> DB Table Structure
            </button>
            <button
              type="button"
              onClick={() => {
                setActiveWorkspaceTab('history');
                loadHistory();
              }}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition flex items-center gap-1.5 ${
                activeWorkspaceTab === 'history'
                  ? 'bg-[#1d6ce0] text-white border-[#1d6ce0]'
                  : 'bg-white text-[#0f2544] border-[#dce6f2] hover:bg-[#f4f8fe]'
              }`}
            >
              <History size={14} /> Import History ({historyList.length})
            </button>
          </div>
        </div>

        {/* Module Selector Pills */}
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2 mt-4 pt-4 border-t border-[#ebf1f8]">
          {MODULE_OPTIONS.map((mod) => {
            const Icon = mod.icon;
            const active = selectedModule === mod.id;
            return (
              <button
                key={mod.id}
                type="button"
                onClick={() => {
                  setSelectedModule(mod.id);
                  setPreviewData(null);
                  setLastExecutionResult(null);
                }}
                className={`text-left px-3 py-2.5 rounded-lg border transition ${
                  active
                    ? 'bg-[#e8f1fd] border-[#1d6ce0] ring-1 ring-[#1d6ce0]/30 text-[#0f2544]'
                    : 'bg-[#f8fbff] border-[#dce6f2] text-slate-600 hover:bg-white hover:border-[#bfd7f2]'
                }`}
              >
                <div className="flex items-center gap-1.5 font-semibold text-xs">
                  <Icon size={14} className={active ? 'text-[#1d6ce0]' : 'text-slate-400'} />
                  <span className="truncate">{mod.shortLabel}</span>
                </div>
                <div className="text-[10px] text-slate-500 mt-1 truncate" title={mod.tables}>
                  {mod.tables}
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* TAB 1: DB TABLE STRUCTURE INSPECTOR */}
      {activeWorkspaceTab === 'schema' && (
        <div className="bg-white border border-[#dce6f2] rounded-xl p-5 shadow-2xs space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-bold text-[#0f2544] flex items-center gap-2">
                <Table2 size={16} className="text-[#1d6ce0]" /> Present Database Tables &amp; Tally XML Field Mapping
              </h2>
              <p className="text-xs text-slate-500">
                Live PostgreSQL schema introspection for module <span className="font-semibold text-[#0f2544]">{activeModuleMeta.label}</span>.
              </p>
            </div>
            <button
              type="button"
              onClick={loadSchemaAndBranches}
              disabled={loadingSchema}
              className="px-3 py-1.5 text-xs font-medium rounded-lg border border-[#dce6f2] bg-[#f8fbff] hover:bg-[#ebf3fe] text-[#0f2544] flex items-center gap-1.5 self-start"
            >
              <RefreshCw size={13} className={loadingSchema ? 'animate-spin' : ''} /> Refresh Schema
            </button>
          </div>

          {loadingSchema ? (
            <div className="p-8 text-center text-sm text-slate-500">Reading PostgreSQL `information_schema`...</div>
          ) : (
            <div className="space-y-3">
              {(schemaData?.modules || [])
                .filter((m) => selectedModule === 'AUTO_DETECT' || m.module_type === selectedModule)
                .map((mod) => (
                  <div key={mod.module_type} className="border border-[#dce6f2] rounded-lg overflow-hidden">
                    <div className="bg-[#f4f8fe] px-4 py-2.5 border-b border-[#dce6f2] flex items-center justify-between">
                      <div>
                        <span className="text-xs font-bold text-[#0f2544]">{mod.label}</span>
                        <span className="ml-2 text-[11px] text-slate-500">{mod.description}</span>
                      </div>
                      <span className="text-[11px] font-medium px-2 py-0.5 rounded bg-white border border-[#bfd7f2] text-[#1d6ce0]">
                        {mod.tables.length} tables
                      </span>
                    </div>

                    <div className="divide-y divide-[#ebf1f8]">
                      {mod.tables.map((tbl) => {
                        const isOpen = expandedTable === `${mod.module_type}:${tbl.table_name}` || expandedTable === tbl.table_name;
                        return (
                          <div key={`${mod.module_type}:${tbl.table_name}`}>
                            <button
                              type="button"
                              onClick={() =>
                                setExpandedTable(isOpen ? '' : `${mod.module_type}:${tbl.table_name}`)
                              }
                              className="w-full px-4 py-2.5 flex items-center justify-between text-left hover:bg-[#f8fbff] transition"
                            >
                              <div className="flex items-center gap-2.5">
                                {isOpen ? <ChevronDown size={15} className="text-[#1d6ce0]" /> : <ChevronRight size={15} className="text-slate-400" />}
                                <code className="text-xs font-bold text-[#0f2544] bg-[#edf4fe] px-2 py-0.5 rounded">
                                  {tbl.table_name}
                                </code>
                                <span className="text-xs text-slate-600">{tbl.purpose}</span>
                              </div>
                              <div className="flex items-center gap-3 shrink-0">
                                <span className="text-[11px] text-slate-500 hidden md:inline">
                                  XML: <span className="font-mono text-[#0f2544]">{tbl.xml_tags}</span>
                                </span>
                                <span className="text-xs font-semibold tabular-nums px-2 py-0.5 rounded bg-[#f0f7ff] text-[#1d6ce0] border border-[#dce6f2]">
                                  {tbl.current_row_count} rows
                                </span>
                              </div>
                            </button>

                            {isOpen && (
                              <div className="px-4 pb-3 pt-1 bg-[#fbfdff] overflow-x-auto">
                                <table className="w-full text-xs border border-[#dce6f2] rounded">
                                  <thead>
                                    <tr className="bg-[#f0f6fe] text-[#0f2544] border-b border-[#dce6f2]">
                                      <th className="py-1.5 px-3 text-left font-semibold">Column Name</th>
                                      <th className="py-1.5 px-3 text-left font-semibold">PostgreSQL Type</th>
                                      <th className="py-1.5 px-3 text-left font-semibold">Nullable</th>
                                      <th className="py-1.5 px-3 text-left font-semibold">Default</th>
                                    </tr>
                                  </thead>
                                  <tbody className="divide-y divide-[#ebf1f8]">
                                    {(tbl.columns || []).map((col) => (
                                      <tr key={col.column_name} className="hover:bg-white">
                                        <td className="py-1.5 px-3 font-mono text-[#0f2544]">{col.column_name}</td>
                                        <td className="py-1.5 px-3 text-slate-600">{col.data_type}</td>
                                        <td className="py-1.5 px-3">{col.is_nullable ? 'YES' : 'NOT NULL'}</td>
                                        <td className="py-1.5 px-3 text-slate-500">{col.has_default ? 'Auto' : '—'}</td>
                                      </tr>
                                    ))}
                                  </tbody>
                                </table>
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                ))}
            </div>
          )}
        </div>
      )}

      {/* TAB 2: XML INTERCHANGE (UPLOAD, MONTH FILTER, DRY-RUN PREVIEW, EXECUTE, EXPORT) */}
      {activeWorkspaceTab === 'interchange' && (
        <div className="space-y-4">
          {/* Upload & Controls Card */}
          <div className="bg-white border border-[#dce6f2] rounded-xl p-5 shadow-2xs space-y-4">
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-2 pb-3 border-b border-[#ebf1f8]">
              <div>
                <h2 className="text-sm font-bold text-[#0f2544]">{activeModuleMeta.label}</h2>
                <p className="text-xs text-slate-500">{activeModuleMeta.description}</p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={loadSampleXmlTemplate}
                  className="px-3 py-1.5 rounded-lg border border-[#dce6f2] bg-[#f8fbff] hover:bg-[#e8f1fd] text-xs font-medium text-[#0f2544] flex items-center gap-1.5"
                >
                  <FileText size={13} className="text-[#1d6ce0]" /> Load Sample XML
                </button>
                <button
                  type="button"
                  onClick={handleExportXml}
                  className="px-3 py-1.5 rounded-lg border border-[#bfd7f2] bg-white hover:bg-[#f0f7ff] text-xs font-semibold text-[#1d6ce0] flex items-center gap-1.5"
                >
                  <Download size={13} /> Export {activeModuleMeta.shortLabel} XML
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
              {/* XML Upload / Paste */}
              <div className="lg:col-span-7 space-y-2.5">
                <div className="flex items-center justify-between">
                  <label className="text-xs font-semibold text-[#0f2544]">
                    TallyPrime XML File (.xml UTF-16 or UTF-8) or Raw XML
                  </label>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept=".xml,text/xml,application/xml"
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) {
                        setSelectedFile(f);
                        setPreviewData(null);
                        setLastExecutionResult(null);
                      }
                    }}
                  />
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="px-2.5 py-1 rounded border border-[#1d6ce0] text-[#1d6ce0] hover:bg-[#e8f1fd] text-xs font-semibold flex items-center gap-1"
                  >
                    <UploadCloud size={13} /> Choose .XML File
                  </button>
                </div>

                {selectedFile ? (
                  <div className="p-3.5 rounded-lg border border-[#bfd7f2] bg-[#f4f8fe] flex items-center justify-between">
                    <div className="flex items-center gap-2.5">
                      <FileCode2 size={18} className="text-[#1d6ce0]" />
                      <div>
                        <div className="text-xs font-bold text-[#0f2544]">{selectedFile.name}</div>
                        <div className="text-[11px] text-slate-500">
                          {(selectedFile.size / 1024).toFixed(1)} KB — Ready for dry-run inspection
                        </div>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedFile(null);
                        if (fileInputRef.current) fileInputRef.current.value = '';
                      }}
                      className="text-xs text-slate-500 hover:text-rose-600 px-2 py-1"
                    >
                      Clear
                    </button>
                  </div>
                ) : (
                  <textarea
                    rows={6}
                    value={xmlText}
                    onChange={(e) => {
                      setXmlText(e.target.value);
                      setPreviewData(null);
                    }}
                    placeholder="<ENVELOPE>...</ENVELOPE> — Paste TallyPrime / Tally.ERP 9 XML export here or click 'Choose .XML File'"
                    className="w-full rounded-lg border border-[#dce6f2] px-3 py-2 text-xs font-mono text-[#0f2544] bg-[#fbfdff] focus:outline-none focus:border-[#1d6ce0]"
                  />
                )}
              </div>

              {/* Period Filters & Target Options */}
              <div className="lg:col-span-5 bg-[#f8fbff] border border-[#dce6f2] rounded-lg p-3.5 space-y-3">
                <div className="text-xs font-bold text-[#0f2544]">Period Filter &amp; Target Branch</div>

                <div className="grid grid-cols-2 gap-2.5">
                  <div>
                    <label className="block text-[11px] font-medium text-slate-600 mb-1">
                      Month Filter (e.g. March)
                    </label>
                    <select
                      value={monthFilter}
                      onChange={(e) => setMonthFilter(e.target.value)}
                      className="w-full rounded-lg border border-[#dce6f2] bg-white px-2.5 py-1.5 text-xs text-[#0f2544]"
                    >
                      {MONTH_OPTIONS.map((m) => (
                        <option key={m.value} value={m.value}>{m.label}</option>
                      ))}
                      {(previewData?.detected_months || []).map((ym) => (
                        <option key={ym} value={ym}>Exact: {ym}</option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="block text-[11px] font-medium text-slate-600 mb-1">
                      Target Branch
                    </label>
                    <select
                      value={branchId}
                      onChange={(e) => setBranchId(e.target.value)}
                      className="w-full rounded-lg border border-[#dce6f2] bg-white px-2.5 py-1.5 text-xs text-[#0f2544]"
                    >
                      {branchesList.map((b) => (
                        <option key={b.branch_id} value={b.branch_id}>{b.branch_name}</option>
                      ))}
                      {branchesList.length === 0 && <option value="">Default Branch</option>}
                    </select>
                  </div>

                  <div>
                    <label className="block text-[11px] font-medium text-slate-600 mb-1">From Date (Optional)</label>
                    <input
                      type="date"
                      value={fromDate}
                      onChange={(e) => setFromDate(e.target.value)}
                      className="w-full rounded-lg border border-[#dce6f2] bg-white px-2.5 py-1.5 text-xs text-[#0f2544]"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium text-slate-600 mb-1">To Date (Optional)</label>
                    <input
                      type="date"
                      value={toDate}
                      onChange={(e) => setToDate(e.target.value)}
                      className="w-full rounded-lg border border-[#dce6f2] bg-white px-2.5 py-1.5 text-xs text-[#0f2544]"
                    />
                  </div>
                </div>

                {['AUTO_DETECT', 'MASTER_DATA'].includes(selectedModule) && (
                  <div>
                    <label className="block text-[11px] font-medium text-slate-600 mb-1">Stock Items Table</label>
                    <select
                      value={stockTargetTable}
                      onChange={(e) => setStockTargetTable(e.target.value)}
                      className="w-full rounded-lg border border-[#dce6f2] bg-white px-2.5 py-1.5 text-xs text-[#0f2544]"
                    >
                      <option value="products">products (Finished Goods / Trading Items)</option>
                      <option value="raw_materials">raw_materials (Raw Materials)</option>
                    </select>
                  </div>
                )}

                <div className="pt-1 flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => handleRunPreview()}
                    disabled={previewLoading}
                    className="flex-1 py-2 px-3 rounded-lg bg-[#1d6ce0] hover:bg-[#1559bd] text-white text-xs font-semibold flex items-center justify-center gap-1.5 transition"
                  >
                    {previewLoading ? <RefreshCw size={14} className="animate-spin" /> : <Eye size={14} />}
                    Preview XML Mapping
                  </button>
                </div>
              </div>
            </div>
          </div>

          {/* Last Import Success Banner */}
          {lastExecutionResult && (
            <div className="bg-emerald-50 border border-emerald-200 rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-start gap-2.5">
                <CheckCircle2 size={18} className="text-emerald-600 mt-0.5 shrink-0" />
                <div className="text-xs text-emerald-950">
                  <div className="font-bold">
                    Tally XML Stored Successfully (Import #{lastExecutionResult.import_record?.import_id})
                  </div>
                  <div className="mt-1 flex flex-wrap gap-3 text-emerald-800">
                    <span>Groups Created: <strong>{lastExecutionResult.summary.groups_created}</strong></span>
                    <span>Ledgers Created: <strong>{lastExecutionResult.summary.ledgers_created}</strong></span>
                    <span>Ledgers Updated: <strong>{lastExecutionResult.summary.ledgers_updated}</strong></span>
                    <span>Stock Items: <strong>{lastExecutionResult.summary.stock_items_created}</strong></span>
                    <span>Vouchers Posted: <strong>{lastExecutionResult.summary.vouchers_created}</strong></span>
                    <span>Report Rows: <strong>{lastExecutionResult.summary.report_rows_stored}</strong></span>
                  </div>
                  <div className="mt-1 text-[11px] text-emerald-700">
                    Tables updated: <code>{(lastExecutionResult.target_tables || []).join(', ')}</code>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* DRY-RUN PREVIEW SECTION (Before Writing to DB) */}
          {previewData && (
            <div className="bg-white border border-[#dce6f2] rounded-xl p-5 shadow-2xs space-y-4">
              {/* Preview Header & Detected Info */}
              <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 pb-3 border-b border-[#ebf1f8]">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="text-base font-bold text-[#0f2544]">
                      Pre-Import Dry-Run Preview
                    </h3>
                    <span className="px-2 py-0.5 rounded bg-[#e8f1fd] text-[#1d6ce0] border border-[#bfd7f2] text-[11px] font-semibold">
                      Detected Module: {previewData.resolved_module}
                    </span>
                    <span className="px-2 py-0.5 rounded bg-[#f4f8fe] text-slate-600 border border-[#dce6f2] text-[11px]">
                      Encoding: {previewData.header?.encoding || 'UTF-8'}
                    </span>
                    {previewData.filtered_out_vouchers_count > 0 && (
                      <span className="px-2 py-0.5 rounded bg-amber-50 text-amber-700 border border-amber-200 text-[11px]">
                        {previewData.filtered_out_vouchers_count} voucher(s) filtered out by period
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-slate-500 mt-1">
                    Review target modules &amp; PostgreSQL tables below. Nothing is inserted until you click <strong>Confirm &amp; Store in Database</strong>.
                  </p>
                </div>

                <button
                  type="button"
                  onClick={handleExecuteImport}
                  disabled={executing}
                  className="px-4 py-2 rounded-lg bg-[#0f2544] hover:bg-[#193866] text-white text-xs font-semibold flex items-center gap-1.5 shrink-0 transition"
                >
                  {executing ? <RefreshCw size={14} className="animate-spin" /> : <Play size={14} />}
                  Confirm &amp; Store in Database
                </button>
              </div>

              {/* Module -> Target Table Routing Matrix */}
              <div>
                <div className="text-xs font-bold text-[#0f2544] mb-2">
                  Target Module &amp; Database Table Mapping
                </div>
                <div className="overflow-x-auto border border-[#dce6f2] rounded-lg">
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="bg-[#f0f6fe] text-[#0f2544] border-b border-[#dce6f2]">
                        <th className="py-2 px-3 text-left font-semibold">Module</th>
                        <th className="py-2 px-3 text-left font-semibold">Destination Database Table(s)</th>
                        <th className="py-2 px-3 text-right font-semibold">Parsed Rows</th>
                        <th className="py-2 px-3 text-right font-semibold">Ready to Insert</th>
                        <th className="py-2 px-3 text-right font-semibold">Existing / Skipped</th>
                        <th className="py-2 px-3 text-right font-semibold">Warnings / Errors</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#ebf1f8]">
                      {(previewData.table_mappings || []).map((mapRow, idx) => (
                        <tr key={idx} className="hover:bg-[#f8fbff]">
                          <td className="py-2 px-3 font-semibold text-[#0f2544]">{mapRow.module}</td>
                          <td className="py-2 px-3">
                            <code className="px-2 py-0.5 rounded bg-[#edf4fe] text-[#1d6ce0] font-mono text-[11px]">
                              {mapRow.target_table}
                            </code>
                          </td>
                          <td className="py-2 px-3 text-right tabular-nums font-medium">{mapRow.total_parsed}</td>
                          <td className="py-2 px-3 text-right tabular-nums text-emerald-700 font-semibold">{mapRow.ready_to_insert}</td>
                          <td className="py-2 px-3 text-right tabular-nums text-slate-600">{mapRow.existing_or_skipped}</td>
                          <td className="py-2 px-3 text-right tabular-nums">
                            {mapRow.warnings > 0 ? (
                              <span className="text-rose-600 font-semibold">{mapRow.warnings}</span>
                            ) : (
                              <span className="text-slate-400">0</span>
                            )}
                          </td>
                        </tr>
                      ))}
                      {(previewData.table_mappings || []).length === 0 && (
                        <tr>
                          <td colSpan={6} className="py-4 text-center text-slate-500">
                            No importable rows matched for the selected module/filter. Try switching Module to &ldquo;Complete XML (Auto-Detect)&rdquo; or clearing Month filter.
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Execution Safety Checkboxes */}
              <div className="bg-[#f8fbff] border border-[#dce6f2] rounded-lg p-3 flex flex-wrap gap-x-5 gap-y-2 text-xs text-[#0f2544]">
                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input type="checkbox" checked={importGroups} onChange={(e) => setImportGroups(e.target.checked)} />
                  Import Groups (<code>account_groups</code>)
                </label>
                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input type="checkbox" checked={importLedgers} onChange={(e) => setImportLedgers(e.target.checked)} />
                  Import Ledgers (<code>ledgers</code>)
                </label>
                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input type="checkbox" checked={importVouchers} onChange={(e) => setImportVouchers(e.target.checked)} />
                  Post Vouchers (<code>vouchers</code>)
                </label>
                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input type="checkbox" checked={importStockItems} onChange={(e) => setImportStockItems(e.target.checked)} />
                  Import Stock Items (<code>{stockTargetTable}</code>)
                </label>
                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input type="checkbox" checked={autoCreateMissingLedgers} onChange={(e) => setAutoCreateMissingLedgers(e.target.checked)} />
                  Auto-create missing voucher ledgers
                </label>
                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input type="checkbox" checked={updateExistingLedgerOpening} onChange={(e) => setUpdateExistingLedgerOpening(e.target.checked)} />
                  Overwrite existing ledger opening balances
                </label>
                {['TRIAL_BALANCE', 'BALANCE_SHEET', 'PROFIT_AND_LOSS'].includes(previewData.resolved_module) && (
                  <label className="inline-flex items-center gap-1.5 cursor-pointer">
                    <input type="checkbox" checked={syncReportOpeningBalances} onChange={(e) => setSyncReportOpeningBalances(e.target.checked)} />
                    Sync report closing figures to ledger opening balances
                  </label>
                )}
                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input type="checkbox" checked={allowClosedFy} onChange={(e) => setAllowClosedFy(e.target.checked)} />
                  Allow closed Financial Year dates
                </label>
              </div>

              {/* Row-Level Preview Sub-Tabs */}
              <div className="flex flex-wrap items-center gap-1.5 border-b border-[#ebf1f8] pb-2">
                {[
                  { id: 'groups', label: `Groups (${previewData.preview.groups.length})` },
                  { id: 'ledgers', label: `Ledgers (${previewData.preview.ledgers.length})` },
                  { id: 'vouchers', label: `Vouchers (${previewData.preview.vouchers.length})` },
                  { id: 'stock_items', label: `Stock Items (${previewData.preview.stock_items.length})` },
                  { id: 'trial_balance', label: `Trial Balance (${previewData.preview.trial_balance_rows.length})` },
                  { id: 'balance_sheet', label: `Balance Sheet (${previewData.preview.balance_sheet_rows.length})` },
                  { id: 'profit_loss', label: `Profit & Loss (${previewData.preview.profit_loss_rows.length})` }
                ].map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => setPreviewSectionTab(t.id)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition ${
                      previewSectionTab === t.id
                        ? 'bg-[#e8f1fd] text-[#1d6ce0] border border-[#bfd7f2]'
                        : 'text-slate-600 hover:bg-[#f8fbff]'
                    }`}
                  >
                    {t.label}
                  </button>
                ))}
              </div>

              {/* GROUPS PREVIEW TABLE */}
              {previewSectionTab === 'groups' && (
                <div className="overflow-x-auto border border-[#dce6f2] rounded-lg max-h-[380px]">
                  <table className="w-full text-xs">
                    <thead className="sticky top-0 bg-[#f0f6fe] text-[#0f2544] border-b border-[#dce6f2]">
                      <tr>
                        <th className="py-2 px-3 text-left">Tally Group</th>
                        <th className="py-2 px-3 text-left">Parent Group</th>
                        <th className="py-2 px-3 text-left">Inferred Nature</th>
                        <th className="py-2 px-3 text-left">Target Table</th>
                        <th className="py-2 px-3 text-left">Status</th>
                        <th className="py-2 px-3 text-left">Mapping Note</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#ebf1f8]">
                      {previewData.preview.groups.map((g, idx) => (
                        <tr key={idx} className="hover:bg-[#f8fbff]">
                          <td className="py-2 px-3 font-semibold text-[#0f2544]">{g.group_name}</td>
                          <td className="py-2 px-3 text-slate-600">{g.resolved_parent_name}</td>
                          <td className="py-2 px-3 text-slate-600">{g.inferred_nature}</td>
                          <td className="py-2 px-3 font-mono text-[11px] text-[#1d6ce0]">{g.target_table}</td>
                          <td className="py-2 px-3">
                            <span className={`px-2 py-0.5 rounded border text-[10px] font-semibold ${ACTION_BADGE[g.action] || 'bg-slate-50'}`}>
                              {g.action}
                            </span>
                          </td>
                          <td className="py-2 px-3 text-slate-500">{g.reason}</td>
                        </tr>
                      ))}
                      {previewData.preview.groups.length === 0 && (
                        <tr><td colSpan={6} className="py-6 text-center text-slate-400">No &lt;GROUP&gt; records in this XML.</td></tr>
                      )}
                    </tbody>
                  </table>
                </div>
              )}

              {/* LEDGERS PREVIEW TABLE */}
              {previewSectionTab === 'ledgers' && (
                <div className="overflow-x-auto border border-[#dce6f2] rounded-lg max-h-[380px]">
                  <table className="w-full text-xs">
                    <thead className="sticky top-0 bg-[#f0f6fe] text-[#0f2544] border-b border-[#dce6f2]">
                      <tr>
                        <th className="py-2 px-3 text-left">Ledger Name</th>
                        <th className="py-2 px-3 text-left">Under Group</th>
                        <th className="py-2 px-3 text-right">Opening Balance</th>
                        <th className="py-2 px-3 text-left">Target Table</th>
                        <th className="py-2 px-3 text-left">Status</th>
                        <th className="py-2 px-3 text-left">Note</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#ebf1f8]">
                      {previewData.preview.ledgers.map((l, idx) => (
                        <tr key={idx} className="hover:bg-[#f8fbff]">
                          <td className="py-2 px-3 font-semibold text-[#0f2544]">{l.ledger_name}</td>
                          <td className="py-2 px-3 text-slate-600">{l.resolved_group_name}</td>
                          <td className="py-2 px-3 text-right tabular-nums">
                            {formatINR(l.opening_balance)} {l.opening_balance > 0 ? l.opening_balance_type : ''}
                          </td>
                          <td className="py-2 px-3 font-mono text-[11px] text-[#1d6ce0]">{l.target_table}</td>
                          <td className="py-2 px-3">
                            <span className={`px-2 py-0.5 rounded border text-[10px] font-semibold ${ACTION_BADGE[l.action] || 'bg-slate-50'}`}>
                              {l.action}
                            </span>
                          </td>
                          <td className="py-2 px-3 text-slate-500">{l.reason}</td>
                        </tr>
                      ))}
                      {previewData.preview.ledgers.length === 0 && (
                        <tr><td colSpan={6} className="py-6 text-center text-slate-400">No &lt;LEDGER&gt; records in this XML.</td></tr>
                      )}
                    </tbody>
                  </table>
                </div>
              )}

              {/* VOUCHERS PREVIEW TABLE */}
              {previewSectionTab === 'vouchers' && (
                <div className="overflow-x-auto border border-[#dce6f2] rounded-lg max-h-[420px]">
                  <table className="w-full text-xs">
                    <thead className="sticky top-0 bg-[#f0f6fe] text-[#0f2544] border-b border-[#dce6f2]">
                      <tr>
                        <th className="py-2 px-3 text-left">Date</th>
                        <th className="py-2 px-3 text-left">Voucher No.</th>
                        <th className="py-2 px-3 text-left">Tally Type</th>
                        <th className="py-2 px-3 text-right">Debit (₹)</th>
                        <th className="py-2 px-3 text-right">Credit (₹)</th>
                        <th className="py-2 px-3 text-left">Target Tables</th>
                        <th className="py-2 px-3 text-left">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#ebf1f8]">
                      {previewData.preview.vouchers.map((v, idx) => {
                        const isOpen = expandedVoucherIdx === idx;
                        return (
                          <Fragment key={idx}>
                            <tr
                              onClick={() => setExpandedVoucherIdx(isOpen ? null : idx)}
                              className="cursor-pointer hover:bg-[#f4f8fe]"
                            >
                              <td className="py-2 px-3 font-medium text-[#0f2544]">{v.voucher_date || 'Invalid'}</td>
                              <td className="py-2 px-3 font-mono font-semibold text-[#0f2544]">{v.voucher_number}</td>
                              <td className="py-2 px-3">{v.voucher_type_raw} <span className="text-[10px] text-slate-400">({v.voucher_type_code})</span></td>
                              <td className="py-2 px-3 text-right tabular-nums">{formatINR(v.total_debit)}</td>
                              <td className="py-2 px-3 text-right tabular-nums">{formatINR(v.total_credit)}</td>
                              <td className="py-2 px-3 font-mono text-[11px] text-[#1d6ce0]">{v.target_table}</td>
                              <td className="py-2 px-3">
                                <span className={`px-2 py-0.5 rounded border text-[10px] font-semibold ${ACTION_BADGE[v.action] || 'bg-slate-50'}`}>
                                  {v.action}
                                </span>
                              </td>
                            </tr>
                            {isOpen && (
                              <tr key={`${idx}-lines`} className="bg-[#f9fbff]">
                                <td colSpan={7} className="px-6 py-2.5">
                                  <div className="text-[11px] text-slate-600 mb-1.5">
                                    <strong>Narration:</strong> {v.narration || '—'} · <strong>Note:</strong> {v.reason}
                                  </div>
                                  <div className="grid grid-cols-1 md:grid-cols-2 gap-1.5">
                                    {v.lines.map((line, lIdx) => (
                                      <div key={lIdx} className="flex items-center justify-between px-2.5 py-1 rounded bg-white border border-[#dce6f2] text-[11px]">
                                        <span>
                                          <strong>{line.ledger_name}</strong>
                                          {line.will_create_ledger && (
                                            <span className="ml-1.5 text-[10px] text-[#1d6ce0]">(auto -&gt; {line.inferred_group_code})</span>
                                          )}
                                        </span>
                                        <span className="tabular-nums font-semibold">
                                          {line.debit_amount > 0 ? `Dr ${formatINR(line.debit_amount)}` : `Cr ${formatINR(line.credit_amount)}`}
                                        </span>
                                      </div>
                                    ))}
                                  </div>
                                </td>
                              </tr>
                            )}
                          </Fragment>
                        );
                      })}
                      {previewData.preview.vouchers.length === 0 && (
                        <tr><td colSpan={7} className="py-6 text-center text-slate-400">No &lt;VOUCHER&gt; records match the active period filter.</td></tr>
                      )}
                    </tbody>
                  </table>
                </div>
              )}

              {/* STOCK ITEMS PREVIEW TABLE */}
              {previewSectionTab === 'stock_items' && (
                <div className="overflow-x-auto border border-[#dce6f2] rounded-lg max-h-[380px]">
                  <table className="w-full text-xs">
                    <thead className="sticky top-0 bg-[#f0f6fe] text-[#0f2544] border-b border-[#dce6f2]">
                      <tr>
                        <th className="py-2 px-3 text-left">Item Name</th>
                        <th className="py-2 px-3 text-left">Category</th>
                        <th className="py-2 px-3 text-left">UOM</th>
                        <th className="py-2 px-3 text-left">HSN / GST%</th>
                        <th className="py-2 px-3 text-right">Rate</th>
                        <th className="py-2 px-3 text-left">Target Table</th>
                        <th className="py-2 px-3 text-left">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#ebf1f8]">
                      {previewData.preview.stock_items.map((s, idx) => (
                        <tr key={idx} className="hover:bg-[#f8fbff]">
                          <td className="py-2 px-3 font-semibold text-[#0f2544]">{s.item_name}</td>
                          <td className="py-2 px-3 text-slate-600">{s.category}</td>
                          <td className="py-2 px-3">{s.unit_of_measure}</td>
                          <td className="py-2 px-3">{s.hsn_code || '—'} ({s.gst_rate}%)</td>
                          <td className="py-2 px-3 text-right tabular-nums">{formatINR(s.unit_rate)}</td>
                          <td className="py-2 px-3 font-mono text-[11px] text-[#1d6ce0]">{s.target_table}</td>
                          <td className="py-2 px-3">
                            <span className={`px-2 py-0.5 rounded border text-[10px] font-semibold ${ACTION_BADGE[s.action] || 'bg-slate-50'}`}>{s.action}</span>
                          </td>
                        </tr>
                      ))}
                      {previewData.preview.stock_items.length === 0 && (
                        <tr><td colSpan={7} className="py-6 text-center text-slate-400">No &lt;STOCKITEM&gt; records in this XML.</td></tr>
                      )}
                    </tbody>
                  </table>
                </div>
              )}

              {/* TRIAL BALANCE REPORT PREVIEW TABLE */}
              {previewSectionTab === 'trial_balance' && (
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center justify-between text-xs bg-[#f4f8fe] px-3 py-2 rounded-lg border border-[#dce6f2]">
                    <span>Total Closing Debit: <strong className="tabular-nums">{formatINR(previewData.totals.trial_balance_debit_total)}</strong></span>
                    <span>Total Closing Credit: <strong className="tabular-nums">{formatINR(previewData.totals.trial_balance_credit_total)}</strong></span>
                    <span>Difference: <strong className="tabular-nums">{formatINR(previewData.totals.trial_balance_difference)}</strong></span>
                  </div>
                  <div className="overflow-x-auto border border-[#dce6f2] rounded-lg max-h-[360px]">
                    <table className="w-full text-xs">
                      <thead className="sticky top-0 bg-[#f0f6fe] text-[#0f2544] border-b border-[#dce6f2]">
                        <tr>
                          <th className="py-2 px-3 text-left">Account / Group</th>
                          <th className="py-2 px-3 text-left">Match</th>
                          <th className="py-2 px-3 text-right">Debit (₹)</th>
                          <th className="py-2 px-3 text-right">Credit (₹)</th>
                          <th className="py-2 px-3 text-left">Target Tables</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#ebf1f8]">
                        {previewData.preview.trial_balance_rows.map((r, idx) => (
                          <tr key={idx} className="hover:bg-[#f8fbff]">
                            <td className="py-2 px-3 font-semibold text-[#0f2544]">{r.account_name}</td>
                            <td className="py-2 px-3 text-slate-600">{r.match_type}</td>
                            <td className="py-2 px-3 text-right tabular-nums">{r.closing_debit > 0 ? formatINR(r.closing_debit) : '—'}</td>
                            <td className="py-2 px-3 text-right tabular-nums">{r.closing_credit > 0 ? formatINR(r.closing_credit) : '—'}</td>
                            <td className="py-2 px-3 font-mono text-[11px] text-[#1d6ce0]">{r.target_table}</td>
                          </tr>
                        ))}
                        {previewData.preview.trial_balance_rows.length === 0 && (
                          <tr><td colSpan={5} className="py-6 text-center text-slate-400">No Trial Balance XML rows detected.</td></tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {/* BALANCE SHEET & P&L REPORT PREVIEW TABLES */}
              {(previewSectionTab === 'balance_sheet' || previewSectionTab === 'profit_loss') && (
                <div className="overflow-x-auto border border-[#dce6f2] rounded-lg max-h-[380px]">
                  <table className="w-full text-xs">
                    <thead className="sticky top-0 bg-[#f0f6fe] text-[#0f2544] border-b border-[#dce6f2]">
                      <tr>
                        <th className="py-2 px-3 text-left">Particulars</th>
                        <th className="py-2 px-3 text-left">Nature / Section</th>
                        <th className="py-2 px-3 text-right">Amount (₹)</th>
                        <th className="py-2 px-3 text-left">Target Tables</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#ebf1f8]">
                      {(previewSectionTab === 'balance_sheet'
                        ? previewData.preview.balance_sheet_rows
                        : previewData.preview.profit_loss_rows
                      ).map((r, idx) => (
                        <tr key={idx} className="hover:bg-[#f8fbff]">
                          <td className="py-2 px-3 font-semibold text-[#0f2544]">{r.particulars}</td>
                          <td className="py-2 px-3 text-slate-600">{r.section_nature}</td>
                          <td className="py-2 px-3 text-right tabular-nums">{formatINR(r.amount)} {r.side}</td>
                          <td className="py-2 px-3 font-mono text-[11px] text-[#1d6ce0]">{r.target_table}</td>
                        </tr>
                      ))}
                      {(previewSectionTab === 'balance_sheet'
                        ? previewData.preview.balance_sheet_rows
                        : previewData.preview.profit_loss_rows
                      ).length === 0 && (
                        <tr><td colSpan={4} className="py-6 text-center text-slate-400">No statement rows detected in XML.</td></tr>
                      )}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* TAB 3: IMPORT HISTORY & SAVED SNAPSHOTS */}
      {activeWorkspaceTab === 'history' && (
        <div className="bg-white border border-[#dce6f2] rounded-xl p-5 shadow-2xs space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-bold text-[#0f2544]">
              Tally XML Import Log &amp; Stored Statement Snapshots
            </h2>
            <button
              type="button"
              onClick={loadHistory}
              disabled={loadingHistory}
              className="px-3 py-1.5 rounded-lg border border-[#dce6f2] text-xs font-medium text-[#0f2544] hover:bg-[#f4f8fe] flex items-center gap-1.5"
            >
              <RefreshCw size={13} className={loadingHistory ? 'animate-spin' : ''} /> Refresh
            </button>
          </div>

          <div className="overflow-x-auto border border-[#dce6f2] rounded-lg">
            <table className="w-full text-xs">
              <thead>
                <tr className="bg-[#f0f6fe] text-[#0f2544] border-b border-[#dce6f2]">
                  <th className="py-2 px-3 text-left">Import #</th>
                  <th className="py-2 px-3 text-left">Module</th>
                  <th className="py-2 px-3 text-left">File Name</th>
                  <th className="py-2 px-3 text-left">Target Tables</th>
                  <th className="py-2 px-3 text-left">Summary Counts</th>
                  <th className="py-2 px-3 text-left">Status</th>
                  <th className="py-2 px-3 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#ebf1f8]">
                {historyList.map((row) => (
                  <tr key={row.import_id} className="hover:bg-[#f8fbff]">
                    <td className="py-2 px-3 font-mono font-semibold text-[#0f2544]">#{row.import_id}</td>
                    <td className="py-2 px-3 font-semibold text-[#1d6ce0]">{row.module_type}</td>
                    <td className="py-2 px-3">{row.file_name}</td>
                    <td className="py-2 px-3 font-mono text-[11px] text-slate-600">
                      {(row.target_tables || []).join(', ')}
                    </td>
                    <td className="py-2 px-3 text-[11px] text-slate-600">
                      G:{row.summary_counts?.groups_created || 0} · L:{row.summary_counts?.ledgers_created || 0} · V:{row.summary_counts?.vouchers_created || 0} · R:{row.summary_counts?.report_rows_stored || 0}
                    </td>
                    <td className="py-2 px-3">
                      <span className="px-2 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200 text-[10px] font-semibold">
                        {row.status}
                      </span>
                    </td>
                    <td className="py-2 px-3 text-right">
                      <button
                        type="button"
                        onClick={() => openSnapshotDetail(row.import_id)}
                        className="px-2.5 py-1 rounded border border-[#bfd7f2] text-[#1d6ce0] hover:bg-[#e8f1fd] text-[11px] font-semibold"
                      >
                        Inspect
                      </button>
                    </td>
                  </tr>
                ))}
                {historyList.length === 0 && (
                  <tr>
                    <td colSpan={7} className="py-8 text-center text-slate-400">
                      No Tally XML imports recorded yet for this company.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          {selectedSnapshot && (
            <div className="border border-[#bfd7f2] bg-[#f8fbff] rounded-xl p-4 space-y-2">
              <div className="flex items-center justify-between">
                <div className="text-xs font-bold text-[#0f2544]">
                  Import #{selectedSnapshot.import_id} — {selectedSnapshot.module_type} ({selectedSnapshot.file_name})
                </div>
                <button
                  type="button"
                  onClick={() => setSelectedSnapshot(null)}
                  className="text-slate-500 hover:text-[#0f2544]"
                >
                  <X size={15} />
                </button>
              </div>
              <pre className="text-[11px] font-mono bg-white border border-[#dce6f2] rounded p-3 max-h-64 overflow-auto text-[#0f2544]">
                {JSON.stringify(selectedSnapshot.snapshot_payload || selectedSnapshot.summary_counts, null, 2)}
              </pre>
            </div>
          )}
        </div>
      )}
    </div>
  );
};

export default TallyImports;
