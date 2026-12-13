import { Fragment, useState, useEffect, useCallback, useMemo } from 'react';
import { accounting as accountingApi } from '../../services/api';
import { useFinancialYear } from '../../context/FinancialYearContext';
import { formatINR } from '../../utils/formatters';
import toast from 'react-hot-toast';
import {
  Eye,
  Download,
  CheckCircle2,
  AlertTriangle,
  XCircle,
  FolderTree,
  BookOpen,
  FileCode2,
  Scale,
  TrendingUp,
  Landmark,
  ShieldCheck,
  ChevronRight,
  ChevronDown,
  RefreshCw,
  History,
  Info
} from 'lucide-react';

const EXPORT_SCOPES = [
  {
    id: 'MASTER_DATA',
    label: '1. Master XML',
    short: 'Master XML',
    desc: 'Account Groups, Subgroups, Ledgers, FY Opening Balances & Dated Stock Valuations'
  },
  {
    id: 'DAY_BOOK',
    label: '2. Transaction XML',
    short: 'Transaction XML',
    desc: 'Posted Vouchers, Ledger Entries, Bill & Bank Allocations within Date Range'
  },
  {
    id: 'COMBINED',
    label: '3. Masters and Transactions',
    short: 'Masters & Transactions',
    desc: 'Complete Reconciled Master + Voucher Snapshot with Full TB, P&L & Balance Sheet'
  }
];

const PREVIEW_TABS = [
  { id: 'summary', label: '1. Export Summary', icon: FileCode2 },
  { id: 'masters', label: '2. Master Data', icon: FolderTree },
  { id: 'transactions', label: '3. Transaction Data', icon: BookOpen },
  { id: 'trial_balance', label: '4. Trial Balance', icon: Scale },
  { id: 'profit_loss', label: '5. Profit & Loss Account', icon: TrendingUp },
  { id: 'balance_sheet', label: '6. Balance Sheet', icon: Landmark },
  { id: 'day_book', label: '7. Day Book', icon: BookOpen },
  { id: 'validation', label: '8. Validation Results', icon: ShieldCheck }
];

const parseBlobError = async (err) => {
  try {
    if (err.response?.data instanceof Blob) {
      const txt = await err.response.data.text();
      return JSON.parse(txt);
    }
    if (typeof err.response?.data === 'string') {
      return JSON.parse(err.response.data);
    }
    return err.response?.data || null;
  } catch {
    return null;
  }
};

const GroupTreeNode = ({ node, depth = 0, expandedGroups, toggleGroup }) => {
  const key = String(node.group_id);
  const isOpen = Boolean(expandedGroups[key]);
  const hasChildren = (node.subgroups?.length || 0) > 0 || (node.ledgers?.length || 0) > 0;

  return (
    <div className="border-b border-[#ebf1f8] last:border-b-0">
      <button
        type="button"
        onClick={() => hasChildren && toggleGroup(key)}
        style={{ paddingLeft: `${12 + depth * 18}px` }}
        className="w-full py-2 pr-3 flex items-center justify-between text-left hover:bg-[#f4f8fe] transition text-xs"
      >
        <div className="flex items-center gap-2 min-w-0">
          {hasChildren ? (
            isOpen ? <ChevronDown size={13} className="text-[#1d6ce0] shrink-0" /> : <ChevronRight size={13} className="text-slate-400 shrink-0" />
          ) : (
            <span className="w-3.5 shrink-0" />
          )}
          <span className={`font-semibold ${node.is_primary ? 'text-[#0f2544]' : 'text-slate-700'}`}>
            {node.group_name}
          </span>
          <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-100 text-slate-600">
            {node.nature}
          </span>
          <span className="text-[10px] text-slate-400">
            ({node.total_ledgers_recursive} ledgers)
          </span>
        </div>
        <div className="flex items-center gap-4 font-mono text-[11px] shrink-0">
          <span className="text-slate-600">Op Dr: {formatINR(node.total_opening_debit)}</span>
          <span className="text-slate-600">Op Cr: {formatINR(node.total_opening_credit)}</span>
          {node.total_closing_valuation !== 0 && (
            <span className="text-indigo-700 font-semibold">Val: {formatINR(node.total_closing_valuation)}</span>
          )}
        </div>
      </button>

      {isOpen && (
        <div>
          {(node.subgroups || []).map((sub) => (
            <GroupTreeNode
              key={sub.group_id}
              node={sub}
              depth={depth + 1}
              expandedGroups={expandedGroups}
              toggleGroup={toggleGroup}
            />
          ))}
          {(node.ledgers || []).map((l) => (
            <div
              key={l.ledger_id}
              style={{ paddingLeft: `${30 + depth * 18}px` }}
              className="py-1.5 pr-3 bg-[#fbfdff] border-t border-[#f1f5fb] flex flex-wrap items-center justify-between gap-2 text-[11px]"
            >
              <div className="flex items-center gap-2">
                <span className="w-1.5 h-1.5 rounded-full bg-[#1d6ce0]" />
                <span className="font-medium text-[#0f2544]">{l.ledger_name}</span>
                {l.effective_date && <span className="text-[10px] text-slate-400">Eff: {l.effective_date}</span>}
              </div>
              <div className="flex items-center gap-4 font-mono">
                <span>
                  Op: {formatINR(l.opening_balance)}{' '}
                  <span className={l.opening_balance_type === 'DR' ? 'text-blue-700' : 'text-emerald-700'}>
                    {l.opening_balance_type}
                  </span>
                </span>
                {l.closing_valuation !== null && (
                  <span className="text-indigo-700 font-semibold">
                    Closing Val ({l.closing_valuation_date}): {formatINR(l.closing_valuation)} {l.closing_valuation_type}
                  </span>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};

const TallyExportPreviewPanel = ({ companyId, companyName, branchId, branchName }) => {
  const { financialYears = [], activeFy } = useFinancialYear();

  const [exportScope, setExportScope] = useState('COMBINED');
  const [fyOverride, setFyOverride] = useState(null);
  const [fromOverride, setFromOverride] = useState(null);
  const [toOverride, setToOverride] = useState(null);
  const [includeOpeningBalances, setIncludeOpeningBalances] = useState(true);
  const [includeClosingValuations, setIncludeClosingValuations] = useState(true);

  const defaultFy = activeFy || financialYears[0] || null;
  const financialYearId = fyOverride !== null ? fyOverride : (defaultFy?.financial_year_id ? String(defaultFy.financial_year_id) : '');
  const fromDate = fromOverride !== null ? fromOverride : (defaultFy?.start_date ? String(defaultFy.start_date).slice(0, 10) : '');
  const toDate = toOverride !== null ? toOverride : (defaultFy?.end_date ? String(defaultFy.end_date).slice(0, 10) : '');

  const [previewLoading, setPreviewLoading] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [previewData, setPreviewData] = useState(null);
  const [isStale, setIsStale] = useState(false);
  const [activeTab, setActiveTab] = useState('summary');

  // Drill-down UI toggles
  const [masterViewMode, setMasterViewMode] = useState('tree'); // 'tree' | 'flat'
  const [expandedGroups, setExpandedGroups] = useState({});
  const [expandedVoucherTypes, setExpandedVoucherTypes] = useState({});
  const [expandedVoucherIds, setExpandedVoucherIds] = useState({});
  const [expandedTbGroups, setExpandedTbGroups] = useState({});

  // Export History
  const [exportHistory, setExportHistory] = useState([]);
  const [loadingHistory, setLoadingHistory] = useState(false);

  const loadExportHistory = useCallback(async () => {
    if (!companyId) return;
    setLoadingHistory(true);
    try {
      const res = await accountingApi.getTallyExportHistory({
        company_id: companyId,
        branch_id: branchId || undefined,
        limit: 20
      });
      setExportHistory(res.data?.data || []);
    } catch {
      // Non-blocking history load
    } finally {
      setLoadingHistory(false);
    }
  }, [companyId, branchId]);

  useEffect(() => {
    if (!companyId) return undefined;
    let cancelled = false;
    accountingApi
      .getTallyExportHistory({ company_id: companyId, branch_id: branchId || undefined, limit: 20 })
      .then((res) => {
        if (!cancelled) setExportHistory(res.data?.data || []);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [companyId, branchId]);

  const markPreviewChanged = () => {
    if (previewData) setIsStale(true);
  };

  const handleSelectFy = (newFyId) => {
    setFyOverride(newFyId);
    const fy = financialYears.find((f) => String(f.financial_year_id) === String(newFyId));
    if (fy) {
      setFromOverride(fy.start_date ? String(fy.start_date).slice(0, 10) : '');
      setToOverride(fy.end_date ? String(fy.end_date).slice(0, 10) : '');
    } else {
      setFromOverride('');
      setToOverride('');
    }
    markPreviewChanged();
  };

  const handleGeneratePreview = async () => {
    if (!companyId) {
      toast.error('Company context is missing.');
      return;
    }
    if (fromDate && toDate && fromDate > toDate) {
      toast.error('From Date cannot be later than To Date.');
      return;
    }
    setPreviewLoading(true);
    try {
      const res = await accountingApi.previewTallyXmlExport({
        company_id: companyId,
        branch_id: branchId || undefined,
        module_type: exportScope,
        financial_year_id: financialYearId ? Number(financialYearId) : undefined,
        from_date: fromDate || undefined,
        to_date: toDate || undefined,
        include_opening_balances: includeOpeningBalances,
        include_closing_valuations: includeClosingValuations
      });
      const data = res.data?.data;
      setPreviewData(data);
      setIsStale(false);
      setActiveTab(data?.validation?.can_export === false ? 'validation' : 'summary');

      if (data?.validation?.can_export) {
        toast.success('Financial export preview generated and reconciled.');
      } else {
        toast.error(`Export blocked: ${data?.validation?.error_count || 1} critical validation error(s) detected.`);
      }
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to build export preview.');
    } finally {
      setPreviewLoading(false);
    }
  };

  const triggerFileSave = (content, filename) => {
    const blob = content instanceof Blob ? content : new Blob([content], { type: 'application/xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleDownloadSingle = async (targetModule, filename) => {
    if (!previewData || isStale) {
      toast.error('Please run Preview Export before downloading XML.');
      return;
    }
    if (!previewData.validation?.can_export) {
      toast.error('Download blocked until critical validation errors are resolved.');
      setActiveTab('validation');
      return;
    }

    setDownloading(true);
    try {
      const res = await accountingApi.exportTallyXml({
        company_id: companyId,
        branch_id: branchId || undefined,
        module_type: targetModule,
        preview_module_type: previewData.selection?.module_type || exportScope,
        financial_year_id: financialYearId ? Number(financialYearId) : undefined,
        from_date: fromDate || undefined,
        to_date: toDate || undefined,
        include_opening_balances: includeOpeningBalances,
        include_closing_valuations: includeClosingValuations,
        expected_snapshot_hash: previewData.snapshot_hash
      });
      triggerFileSave(res.data, filename);
      toast.success(`Downloaded validated ${filename}.`);
      loadExportHistory();
    } catch (err) {
      const errBody = await parseBlobError(err);
      if (err.response?.status === 409) {
        setIsStale(true);
        toast.error(errBody?.message || 'Accounting data changed after preview. Please run Preview Export again.');
      } else {
        toast.error(errBody?.message || 'Failed to download validated XML.');
      }
    } finally {
      setDownloading(false);
    }
  };

  const handleDownloadBoth = async () => {
    if (!previewData || isStale) {
      toast.error('Please run Preview Export first.');
      return;
    }
    if (!previewData.validation?.can_export) {
      toast.error('Download blocked due to validation failures.');
      setActiveTab('validation');
      return;
    }
    setDownloading(true);
    try {
      const res = await accountingApi.exportTallyXmlBundle({
        company_id: companyId,
        branch_id: branchId || undefined,
        module_type: 'COMBINED',
        preview_module_type: previewData.selection?.module_type || 'COMBINED',
        financial_year_id: financialYearId ? Number(financialYearId) : undefined,
        from_date: fromDate || undefined,
        to_date: toDate || undefined,
        include_opening_balances: includeOpeningBalances,
        include_closing_valuations: includeClosingValuations,
        expected_snapshot_hash: previewData.snapshot_hash
      });
      const bundle = res.data?.data;
      triggerFileSave(bundle.master_xml, bundle.master_filename || 'tectumsme_masters.xml');
      setTimeout(() => {
        triggerFileSave(bundle.transaction_xml, bundle.transaction_filename || 'tectumsme_transactions.xml');
      }, 250);
      toast.success('Downloaded both validated Master XML & Transaction XML.');
      loadExportHistory();
    } catch (err) {
      if (err.response?.status === 409) {
        setIsStale(true);
      }
      toast.error(err.response?.data?.message || 'Failed to export Master + Transaction XML bundle.');
    } finally {
      setDownloading(false);
    }
  };

  const canDownload = Boolean(previewData && !isStale && previewData.validation?.can_export && !downloading);

  const tbLedgersByGroup = useMemo(() => {
    const map = new Map();
    for (const r of previewData?.reports?.trial_balance?.rows || []) {
      const gid = String(r.group_id || '0');
      if (!map.has(gid)) map.set(gid, []);
      map.get(gid).push(r);
    }
    return map;
  }, [previewData]);

  return (
    <div className="space-y-4">
      {/* Stage 2: Export Selection & Pre-Export Controls */}
      <div className="bg-white border border-[#dce6f2] rounded-xl p-5 shadow-2xs space-y-4">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 pb-3 border-b border-[#ebf1f8]">
          <div>
            <h2 className="text-sm font-bold text-[#0f2544] flex items-center gap-2">
              <Download size={16} className="text-[#1d6ce0]" /> TallyPrime XML Export — Pre-Export Financial Preview &amp; Reconciliation
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Select export scope, financial year, and valuation inclusions. Direct download is locked until Preview Export passes all accounting &amp; isolation validations.
            </p>
          </div>
          <div className="text-right text-[11px] bg-[#f8fbff] border border-[#dce6f2] rounded-lg px-3 py-1.5">
            <div className="font-semibold text-[#0f2544]">{companyName || `Company #${companyId}`}</div>
            <div className="text-slate-500">Branch Scope: {branchName || (branchId ? `Branch #${branchId}` : 'Authorized Scope')} (Locked)</div>
          </div>
        </div>

        {/* Export Scope Cards */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          {EXPORT_SCOPES.map((sc) => {
            const active = exportScope === sc.id;
            return (
              <button
                key={sc.id}
                type="button"
                onClick={() => {
                  setExportScope(sc.id);
                  markPreviewChanged();
                }}
                className={`text-left p-3.5 rounded-lg border transition ${
                  active
                    ? 'bg-[#e8f1fd] border-[#1d6ce0] ring-1 ring-[#1d6ce0]/30'
                    : 'bg-[#f8fbff] border-[#dce6f2] hover:bg-white'
                }`}
              >
                <div className="text-xs font-bold text-[#0f2544]">{sc.label}</div>
                <div className="text-[11px] text-slate-500 mt-1">{sc.desc}</div>
              </button>
            );
          })}
        </div>

        {/* FY, Date Range & Inclusion Checkboxes */}
        <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end bg-[#f8fbff] border border-[#dce6f2] rounded-lg p-3.5">
          <div className="md:col-span-3">
            <label className="block text-[11px] font-semibold text-[#0f2544] mb-1">Financial Year</label>
            <select
              value={financialYearId}
              onChange={(e) => handleSelectFy(e.target.value)}
              className="w-full rounded-lg border border-[#dce6f2] bg-white px-2.5 py-1.5 text-xs text-[#0f2544]"
            >
              <option value="">All / Custom Dates</option>
              {financialYears.map((fy) => (
                <option key={fy.financial_year_id} value={fy.financial_year_id}>
                  {fy.year_label} ({String(fy.start_date).slice(0, 10)} → {String(fy.end_date).slice(0, 10)})
                </option>
              ))}
            </select>
          </div>

          <div className="md:col-span-2">
            <label className="block text-[11px] font-semibold text-[#0f2544] mb-1">From Date</label>
            <input
              type="date"
              value={fromDate}
              onChange={(e) => {
                setFromOverride(e.target.value);
                markPreviewChanged();
              }}
              className="w-full rounded-lg border border-[#dce6f2] bg-white px-2.5 py-1.5 text-xs text-[#0f2544]"
            />
          </div>

          <div className="md:col-span-2">
            <label className="block text-[11px] font-semibold text-[#0f2544] mb-1">To Date</label>
            <input
              type="date"
              value={toDate}
              onChange={(e) => {
                setToOverride(e.target.value);
                markPreviewChanged();
              }}
              className="w-full rounded-lg border border-[#dce6f2] bg-white px-2.5 py-1.5 text-xs text-[#0f2544]"
            />
          </div>

          <div className="md:col-span-3 space-y-1.5 text-xs text-[#0f2544]">
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={includeOpeningBalances}
                onChange={(e) => {
                  setIncludeOpeningBalances(e.target.checked);
                  markPreviewChanged();
                }}
              />
              <span>Include Opening Balances</span>
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={includeClosingValuations}
                onChange={(e) => {
                  setIncludeClosingValuations(e.target.checked);
                  markPreviewChanged();
                }}
              />
              <span>Include Closing Stock Valuations</span>
            </label>
          </div>

          <div className="md:col-span-2">
            <button
              type="button"
              onClick={handleGeneratePreview}
              disabled={previewLoading}
              className="w-full py-2 px-3 rounded-lg bg-[#1d6ce0] hover:bg-[#1559bd] text-white text-xs font-semibold flex items-center justify-center gap-1.5 transition"
            >
              {previewLoading ? <RefreshCw size={13} className="animate-spin" /> : <Eye size={13} />}
              {previewLoading ? 'Analyzing...' : 'Preview Export'}
            </button>
          </div>
        </div>

        {/* Stale Preview Warning */}
        {isStale && previewData && (
          <div className="p-3 rounded-lg bg-amber-50 border border-amber-200 flex items-center justify-between text-xs text-amber-800">
            <span className="flex items-center gap-2 font-medium">
              <AlertTriangle size={14} /> Export settings or accounting records changed after the last preview. Download buttons are locked until you regenerate Preview Export.
            </span>
            <button
              type="button"
              onClick={handleGeneratePreview}
              className="px-2.5 py-1 rounded bg-amber-600 hover:bg-amber-700 text-white font-semibold text-[11px]"
            >
              Re-Verify Preview
            </button>
          </div>
        )}

        {/* Stage 8: Final Verified Download Bar */}
        {previewData && (
          <div className="pt-2 border-t border-[#ebf1f8] flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2 text-xs">
              {previewData.validation?.can_export ? (
                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-emerald-50 border border-emerald-200 text-emerald-700 font-semibold">
                  <CheckCircle2 size={13} /> Validated ({previewData.validation.status})
                </span>
              ) : (
                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-rose-50 border border-rose-200 text-rose-700 font-semibold">
                  <XCircle size={13} /> Export Blocked ({previewData.validation.error_count} Error{previewData.validation.error_count === 1 ? '' : 's'})
                </span>
              )}
              <span className="font-mono text-[11px] text-slate-500" title={previewData.snapshot_hash}>
                Snapshot: {String(previewData.snapshot_hash).slice(0, 12)}…
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {previewData.summary?.exports_masters && (
                <button
                  type="button"
                  disabled={!canDownload}
                  onClick={() => handleDownloadSingle('MASTER_DATA', 'tectumsme_masters.xml')}
                  className="px-3 py-1.5 rounded-lg border border-[#1d6ce0] bg-white hover:bg-[#f0f7ff] text-[#1d6ce0] disabled:opacity-40 disabled:cursor-not-allowed text-xs font-semibold flex items-center gap-1.5"
                >
                  <Download size={13} /> Download Master XML
                </button>
              )}
              {previewData.summary?.exports_transactions && (
                <button
                  type="button"
                  disabled={!canDownload}
                  onClick={() => handleDownloadSingle('DAY_BOOK', 'tectumsme_transactions.xml')}
                  className="px-3 py-1.5 rounded-lg border border-[#1d6ce0] bg-white hover:bg-[#f0f7ff] text-[#1d6ce0] disabled:opacity-40 disabled:cursor-not-allowed text-xs font-semibold flex items-center gap-1.5"
                >
                  <Download size={13} /> Download Transaction XML
                </button>
              )}
              {previewData.summary?.exports_masters && previewData.summary?.exports_transactions && (
                <button
                  type="button"
                  disabled={!canDownload}
                  onClick={handleDownloadBoth}
                  className="px-3.5 py-1.5 rounded-lg bg-[#0f2544] hover:bg-[#193866] text-white disabled:opacity-40 disabled:cursor-not-allowed text-xs font-semibold flex items-center gap-1.5"
                >
                  <Download size={13} /> Download Both XML Files
                </button>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Stage 5: 8-Tab Financial Preview Workspace */}
      {previewData && (
        <div className="bg-white border border-[#dce6f2] rounded-xl shadow-2xs overflow-hidden">
          <div className="flex flex-wrap gap-1 px-4 pt-3 bg-[#f8fbff] border-b border-[#dce6f2]">
            {PREVIEW_TABS.map((t) => {
              const Icon = t.icon;
              const isAct = activeTab === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setActiveTab(t.id)}
                  className={`px-3 py-2 text-xs font-semibold rounded-t-lg border-t border-l border-r transition flex items-center gap-1.5 -mb-px ${
                    isAct
                      ? 'bg-white text-[#1d6ce0] border-[#dce6f2]'
                      : 'bg-transparent text-slate-600 border-transparent hover:text-[#0f2544]'
                  }`}
                >
                  <Icon size={13} />
                  <span>{t.label}</span>
                  {t.id === 'validation' && previewData.validation?.error_count > 0 && (
                    <span className="ml-1 px-1.5 py-0.2 rounded-full bg-rose-600 text-white text-[10px]">
                      {previewData.validation.error_count}
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          <div className="p-5">
            {/* TAB 1: EXPORT SUMMARY & MASTER-VS-TRANSACTION RECONCILIATION */}
            {activeTab === 'summary' && (
              <div className="space-y-4">
                <div className="p-3 rounded-lg bg-[#f4f8fe] border border-[#bfd7f2] text-xs text-[#0f2544] flex items-start gap-2">
                  <Info size={15} className="text-[#1d6ce0] shrink-0 mt-0.5" />
                  <div>
                    <span className="font-bold">Context Mode: {previewData.selection.context_mode}</span> — {previewData.reports.trial_balance.context_note}
                    {previewData.reports.reconciliation.dependencies.requires_existing_masters && (
                      <div className="mt-1 text-amber-800 font-medium">
                        Dependency Notice: {previewData.reports.reconciliation.dependencies.note}
                      </div>
                    )}
                  </div>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 gap-3 text-xs">
                  <div className="p-3 rounded-lg border border-[#dce6f2] bg-[#fbfdff]">
                    <div className="text-[11px] text-slate-500">Groups / Subgroups</div>
                    <div className="text-base font-bold text-[#0f2544] mt-0.5">{previewData.master_preview.total_groups}</div>
                    <div className="text-[10px] text-slate-400">{previewData.master_preview.primary_groups_count} primary / {previewData.master_preview.subgroups_count} sub</div>
                  </div>
                  <div className="p-3 rounded-lg border border-[#dce6f2] bg-[#fbfdff]">
                    <div className="text-[11px] text-slate-500">Ledgers</div>
                    <div className="text-base font-bold text-[#0f2544] mt-0.5">{previewData.master_preview.total_ledgers}</div>
                    <div className="text-[10px] text-slate-400">{previewData.master_preview.ledgers_with_opening} with opening</div>
                  </div>
                  <div className="p-3 rounded-lg border border-[#dce6f2] bg-[#fbfdff]">
                    <div className="text-[11px] text-slate-500">Opening DR / CR</div>
                    <div className="text-xs font-bold text-[#0f2544] mt-1 font-mono">Dr {formatINR(previewData.summary.total_opening_debit)}</div>
                    <div className="text-xs font-bold text-slate-600 font-mono">Cr {formatINR(previewData.summary.total_opening_credit)}</div>
                  </div>
                  <div className="p-3 rounded-lg border border-[#dce6f2] bg-[#fbfdff]">
                    <div className="text-[11px] text-slate-500">Opening / Closing Stock</div>
                    <div className="text-xs font-bold text-[#0f2544] mt-1 font-mono">Op: {formatINR(previewData.summary.opening_stock_value)}</div>
                    <div className="text-xs font-bold text-indigo-700 font-mono">Cl: {formatINR(previewData.summary.closing_stock_value)}</div>
                  </div>
                  <div className="p-3 rounded-lg border border-[#dce6f2] bg-[#fbfdff]">
                    <div className="text-[11px] text-slate-500">Vouchers / Entries</div>
                    <div className="text-base font-bold text-[#0f2544] mt-0.5">{previewData.transaction_preview.total_vouchers}</div>
                    <div className="text-[10px] text-slate-400">{previewData.transaction_preview.total_entries} ledger lines</div>
                  </div>
                  <div className="p-3 rounded-lg border border-[#dce6f2] bg-[#fbfdff]">
                    <div className="text-[11px] text-slate-500">Transaction DR / CR</div>
                    <div className="text-xs font-bold text-[#0f2544] mt-1 font-mono">Dr {formatINR(previewData.summary.total_transaction_debit)}</div>
                    <div className="text-xs font-bold text-slate-600 font-mono">Cr {formatINR(previewData.summary.total_transaction_credit)}</div>
                  </div>
                </div>

                {/* Stage 6: Ledger-by-Ledger Master vs Transaction Reconciliation */}
                <div className="border border-[#dce6f2] rounded-lg overflow-hidden">
                  <div className="px-4 py-2.5 bg-[#f4f8fe] border-b border-[#dce6f2] flex items-center justify-between">
                    <div className="text-xs font-bold text-[#0f2544]">
                      Master vs Transaction Ledger-by-Ledger Reconciliation (Calculated Per Ledger Before Group Rollup)
                    </div>
                    <span className="text-[11px] text-slate-500">
                      Showing {Math.min(100, previewData.reports.reconciliation.ledger_rows.length)} of {previewData.reports.reconciliation.ledger_rows.length} ledgers
                    </span>
                  </div>
                  <div className="overflow-x-auto max-h-80">
                    <table className="w-full text-xs text-left">
                      <thead className="bg-[#f8fbff] text-[11px] text-slate-600 border-b border-[#dce6f2] sticky top-0">
                        <tr>
                          <th className="py-2 px-3">Ledger / Group</th>
                          <th className="py-2 px-3 text-right">Master Op Dr</th>
                          <th className="py-2 px-3 text-right">Master Op Cr</th>
                          <th className="py-2 px-3 text-right">Tx Debit</th>
                          <th className="py-2 px-3 text-right">Tx Credit</th>
                          <th className="py-2 px-3 text-right">Closing Balance</th>
                          <th className="py-2 px-3 text-right">Closing Stock Val</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#ebf1f8]">
                        {previewData.reports.reconciliation.ledger_rows.slice(0, 100).map((r) => (
                          <tr key={r.ledger_id} className="hover:bg-[#f9fbff]">
                            <td className="py-1.5 px-3">
                              <div className="font-semibold text-[#0f2544]">{r.ledger_name}</div>
                              <div className="text-[10px] text-slate-400">{r.group_name}</div>
                            </td>
                            <td className="py-1.5 px-3 text-right font-mono">{formatINR(r.opening_debit)}</td>
                            <td className="py-1.5 px-3 text-right font-mono">{formatINR(r.opening_credit)}</td>
                            <td className="py-1.5 px-3 text-right font-mono text-blue-700">{formatINR(r.tx_debit)}</td>
                            <td className="py-1.5 px-3 text-right font-mono text-emerald-700">{formatINR(r.tx_credit)}</td>
                            <td className="py-1.5 px-3 text-right font-mono font-semibold text-[#0f2544]">
                              {formatINR(r.closing_balance)} {r.closing_balance_type}
                            </td>
                            <td className="py-1.5 px-3 text-right font-mono text-indigo-700">
                              {r.closing_stock_valuation !== null ? `${formatINR(r.closing_stock_valuation)} (${r.closing_stock_date})` : '—'}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>
            )}

            {/* TAB 2: MASTER DATA (STAGE 3: PRIMARY GROUP -> SUBGROUP -> LEDGER DRILL-DOWN) */}
            {activeTab === 'masters' && (
              <div className="space-y-4">
                {!previewData.master_preview.included_in_export && (
                  <div className="p-3 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-800">
                    Transaction-Only export selected: Masters are NOT included in the exported Transaction XML file. Switch to Master XML or Masters &amp; Transactions to export masters.
                  </div>
                )}

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="text-xs text-slate-600">
                    <span className="font-bold text-[#0f2544]">Groups:</span> {previewData.master_preview.total_groups} ({previewData.master_preview.primary_groups_count} Primary, {previewData.master_preview.subgroups_count} Subgroups) •{' '}
                    <span className="font-bold text-[#0f2544]">Ledgers:</span> {previewData.master_preview.total_ledgers} ({previewData.master_preview.ledgers_with_opening} w/ opening, {previewData.master_preview.ledgers_without_opening} zero opening) •{' '}
                    <span className="font-bold text-[#0f2544]">Diff:</span> {formatINR(previewData.master_preview.opening_balance_difference)} ({previewData.master_preview.opening_difference_side})
                  </div>
                  <div className="flex gap-1.5">
                    <button
                      type="button"
                      onClick={() => setMasterViewMode('tree')}
                      className={`px-2.5 py-1 rounded text-xs font-semibold border ${masterViewMode === 'tree' ? 'bg-[#1d6ce0] text-white border-[#1d6ce0]' : 'bg-white text-slate-600 border-[#dce6f2]'}`}
                    >
                      Group Hierarchy Drill-Down
                    </button>
                    <button
                      type="button"
                      onClick={() => setMasterViewMode('flat')}
                      className={`px-2.5 py-1 rounded text-xs font-semibold border ${masterViewMode === 'flat' ? 'bg-[#1d6ce0] text-white border-[#1d6ce0]' : 'bg-white text-slate-600 border-[#dce6f2]'}`}
                    >
                      Ledger Table ({previewData.master_preview.ledgers.length})
                    </button>
                  </div>
                </div>

                {previewData.master_preview.applicable_valuation_dates.length > 0 && (
                  <div className="p-2.5 rounded-lg bg-indigo-50 border border-indigo-200 text-xs text-indigo-800">
                    Applicable Stock Valuation Dates ({previewData.master_preview.closing_valuations_count} record(s)): {previewData.master_preview.applicable_valuation_dates.join(', ')}
                  </div>
                )}

                {masterViewMode === 'tree' ? (
                  <div className="border border-[#dce6f2] rounded-lg overflow-hidden max-h-[460px] overflow-y-auto">
                    {previewData.master_preview.hierarchy_tree.length === 0 ? (
                      <div className="p-6 text-center text-xs text-slate-500">No Master Groups included in this export scope.</div>
                    ) : (
                      previewData.master_preview.hierarchy_tree.map((node) => (
                        <GroupTreeNode
                          key={node.group_id}
                          node={node}
                          expandedGroups={expandedGroups}
                          toggleGroup={(id) => setExpandedGroups((prev) => ({ ...prev, [id]: !prev[id] }))}
                        />
                      ))
                    )}
                  </div>
                ) : (
                  <div className="border border-[#dce6f2] rounded-lg overflow-x-auto max-h-[460px]">
                    <table className="w-full text-xs text-left">
                      <thead className="bg-[#f8fbff] text-[11px] text-slate-600 border-b border-[#dce6f2] sticky top-0">
                        <tr>
                          <th className="py-2 px-3">Ledger Name</th>
                          <th className="py-2 px-3">Parent Group</th>
                          <th className="py-2 px-3 text-right">Opening Balance</th>
                          <th className="py-2 px-3">Dr/Cr</th>
                          <th className="py-2 px-3 text-right">Closing Valuation</th>
                          <th className="py-2 px-3">Effective Date</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#ebf1f8]">
                        {previewData.master_preview.ledgers.map((l) => (
                          <tr key={l.ledger_id} className="hover:bg-[#f9fbff]">
                            <td className="py-1.5 px-3 font-semibold text-[#0f2544]">{l.ledger_name}</td>
                            <td className="py-1.5 px-3 text-slate-600">{l.parent_group}</td>
                            <td className="py-1.5 px-3 text-right font-mono">{formatINR(l.opening_balance)}</td>
                            <td className="py-1.5 px-3">{l.opening_balance_type}</td>
                            <td className="py-1.5 px-3 text-right font-mono text-indigo-700">
                              {l.closing_valuation !== null ? `${formatINR(l.closing_valuation)} ${l.closing_valuation_type} (${l.closing_valuation_date})` : '—'}
                            </td>
                            <td className="py-1.5 px-3 text-slate-500">{l.effective_date || '—'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            )}

            {/* TAB 3: TRANSACTION DATA (STAGE 4: VOUCHER TYPE -> VOUCHER -> LEDGER ENTRIES) */}
            {activeTab === 'transactions' && (
              <div className="space-y-4">
                {!previewData.transaction_preview.included_in_export && (
                  <div className="p-3 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-800">
                    Master-Only export selected: Vouchers are NOT included in the exported Master XML file.
                  </div>
                )}

                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
                  <div>
                    <span className="font-bold text-[#0f2544]">Vouchers:</span> {previewData.transaction_preview.total_vouchers} •{' '}
                    <span className="font-bold text-[#0f2544]">Entries:</span> {previewData.transaction_preview.total_entries} •{' '}
                    <span className="font-bold text-[#0f2544]">Date Span:</span>{' '}
                    {previewData.transaction_preview.date_range.actual_min_date || '—'} to {previewData.transaction_preview.date_range.actual_max_date || '—'}
                  </div>
                  <div className="font-mono">
                    DR: <span className="font-bold text-[#0f2544]">{formatINR(previewData.transaction_preview.total_debit)}</span> | CR:{' '}
                    <span className="font-bold text-[#0f2544]">{formatINR(previewData.transaction_preview.total_credit)}</span> | Diff:{' '}
                    <span className={parseFloat(previewData.transaction_preview.debit_credit_difference) === 0 ? 'text-emerald-700 font-bold' : 'text-rose-700 font-bold'}>
                      {formatINR(previewData.transaction_preview.debit_credit_difference)}
                    </span>
                  </div>
                </div>

                <div className="border border-[#dce6f2] rounded-lg overflow-hidden max-h-[460px] overflow-y-auto divide-y divide-[#ebf1f8]">
                  {previewData.transaction_preview.voucher_type_breakdown.length === 0 ? (
                    <div className="p-6 text-center text-xs text-slate-500">No posted vouchers included in this export selection.</div>
                  ) : (
                    previewData.transaction_preview.voucher_type_breakdown.map((vt) => {
                      const typeOpen = Boolean(expandedVoucherTypes[vt.voucher_type]);
                      return (
                        <div key={vt.voucher_type}>
                          <button
                            type="button"
                            onClick={() => setExpandedVoucherTypes((p) => ({ ...p, [vt.voucher_type]: !p[vt.voucher_type] }))}
                            className="w-full px-4 py-2.5 bg-[#f8fbff] hover:bg-[#edf4fe] flex items-center justify-between text-xs text-left"
                          >
                            <div className="flex items-center gap-2">
                              {typeOpen ? <ChevronDown size={14} className="text-[#1d6ce0]" /> : <ChevronRight size={14} className="text-slate-400" />}
                              <span className="font-bold text-[#0f2544]">{vt.voucher_type}</span>
                              <span className="px-2 py-0.5 rounded-full bg-white border border-[#dce6f2] text-[11px] font-semibold">
                                {vt.count} voucher{vt.count === 1 ? '' : 's'} ({vt.entries_count} lines)
                              </span>
                            </div>
                            <div className="font-mono text-[11px]">
                              Dr {formatINR(vt.total_debit)} | Cr {formatINR(vt.total_credit)}
                            </div>
                          </button>

                          {typeOpen && (
                            <div className="divide-y divide-[#ebf1f8]">
                              {vt.vouchers.map((v) => {
                                const vOpen = Boolean(expandedVoucherIds[v.voucher_id]);
                                return (
                                  <div key={v.voucher_id}>
                                    <button
                                      type="button"
                                      onClick={() => setExpandedVoucherIds((p) => ({ ...p, [v.voucher_id]: !p[v.voucher_id] }))}
                                      className="w-full pl-8 pr-4 py-2 bg-white hover:bg-[#fbfdff] flex items-center justify-between text-xs text-left"
                                    >
                                      <div className="flex items-center gap-3">
                                        {vOpen ? <ChevronDown size={13} className="text-[#1d6ce0]" /> : <ChevronRight size={13} className="text-slate-400" />}
                                        <span className="font-mono font-bold text-[#0f2544]">{v.voucher_number}</span>
                                        <span className="text-slate-500">{v.voucher_date}</span>
                                        <span className="text-slate-500 truncate max-w-xs">{v.narration || '—'}</span>
                                      </div>
                                      <div className="font-mono text-[11px] flex items-center gap-3">
                                        <span>Dr {formatINR(v.total_debit)}</span>
                                        <span>Cr {formatINR(v.total_credit)}</span>
                                        {!v.is_balanced && <span className="text-rose-600 font-bold">UNBALANCED</span>}
                                      </div>
                                    </button>
                                    {vOpen && (
                                      <div className="pl-14 pr-4 pb-2 bg-[#fcfdff]">
                                        <table className="w-full text-[11px] border border-[#ebf1f8] rounded">
                                          <thead className="bg-[#f4f8fe] text-slate-600">
                                            <tr>
                                              <th className="py-1 px-2 text-left">Ledger Name</th>
                                              <th className="py-1 px-2 text-right">Debit</th>
                                              <th className="py-1 px-2 text-right">Credit</th>
                                            </tr>
                                          </thead>
                                          <tbody className="divide-y divide-[#ebf1f8]">
                                            {v.entries.map((en) => (
                                              <tr key={en.line_id}>
                                                <td className="py-1 px-2 font-medium text-[#0f2544]">{en.ledger_name}</td>
                                                <td className="py-1 px-2 text-right font-mono text-blue-700">{parseFloat(en.debit_amount) > 0 ? formatINR(en.debit_amount) : '—'}</td>
                                                <td className="py-1 px-2 text-right font-mono text-emerald-700">{parseFloat(en.credit_amount) > 0 ? formatINR(en.credit_amount) : '—'}</td>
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
                          )}
                        </div>
                      );
                    })
                  )}
                </div>
              </div>
            )}

            {/* TAB 4: TRIAL BALANCE (STAGE 5 A) */}
            {activeTab === 'trial_balance' && (
              <div className="space-y-3">
                <div className="p-2.5 rounded-lg bg-[#f8fbff] border border-[#dce6f2] text-xs text-slate-600 flex flex-wrap justify-between gap-2">
                  <span>{previewData.reports.trial_balance.context_note}</span>
                  <span className="font-mono font-bold text-[#0f2544]">
                    Total Dr: {formatINR(previewData.reports.trial_balance.totals.total_debit)} | Total Cr: {formatINR(previewData.reports.trial_balance.totals.total_credit)} | Diff: {formatINR(previewData.reports.trial_balance.totals.difference)}
                  </span>
                </div>
                <div className="border border-[#dce6f2] rounded-lg overflow-x-auto max-h-[440px]">
                  <table className="w-full text-xs text-left">
                    <thead className="bg-[#f4f8fe] text-[11px] text-[#0f2544] border-b border-[#dce6f2] sticky top-0">
                      <tr>
                        <th className="py-2 px-3">Account Group / Ledger</th>
                        <th className="py-2 px-3 text-right">Opening Dr</th>
                        <th className="py-2 px-3 text-right">Opening Cr</th>
                        <th className="py-2 px-3 text-right">Tx Debit</th>
                        <th className="py-2 px-3 text-right">Tx Credit</th>
                        <th className="py-2 px-3 text-right">Closing Dr</th>
                        <th className="py-2 px-3 text-right">Closing Cr</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#ebf1f8]">
                      {previewData.reports.trial_balance.group_summary.map((g) => {
                        const isOpen = Boolean(expandedTbGroups[g.group_id]);
                        const childLedgers = tbLedgersByGroup.get(String(g.group_id)) || [];
                        return (
                          <Fragment key={g.group_id}>
                            <tr
                              onClick={() => childLedgers.length > 0 && setExpandedTbGroups((p) => ({ ...p, [g.group_id]: !p[g.group_id] }))}
                              className={`hover:bg-[#f4f8fe] ${childLedgers.length > 0 ? 'cursor-pointer' : ''} ${g.parent_group_id === null ? 'bg-[#f9fbff] font-bold' : ''}`}
                            >
                              <td className="py-1.5 px-3 text-[#0f2544]">
                                <span className="inline-flex items-center gap-1.5">
                                  {childLedgers.length > 0 && (isOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />)}
                                  {g.hierarchy_path || g.group_name}
                                </span>
                              </td>
                              <td className="py-1.5 px-3 text-right font-mono">{formatINR(g.opening_debit)}</td>
                              <td className="py-1.5 px-3 text-right font-mono">{formatINR(g.opening_credit)}</td>
                              <td className="py-1.5 px-3 text-right font-mono text-blue-700">{formatINR(g.period_debit)}</td>
                              <td className="py-1.5 px-3 text-right font-mono text-emerald-700">{formatINR(g.period_credit)}</td>
                              <td className="py-1.5 px-3 text-right font-mono">{formatINR(g.closing_debit)}</td>
                              <td className="py-1.5 px-3 text-right font-mono">{formatINR(g.closing_credit)}</td>
                            </tr>
                            {isOpen && childLedgers.map((l) => (
                              <tr key={l.ledger_id} className="bg-[#fcfdff] text-[11px]">
                                <td className="py-1 pl-8 pr-3 text-slate-700">↳ {l.ledger_name}</td>
                                <td className="py-1 px-3 text-right font-mono">{formatINR(l.opening_debit)}</td>
                                <td className="py-1 px-3 text-right font-mono">{formatINR(l.opening_credit)}</td>
                                <td className="py-1 px-3 text-right font-mono text-blue-700">{formatINR(l.period_debit)}</td>
                                <td className="py-1 px-3 text-right font-mono text-emerald-700">{formatINR(l.period_credit)}</td>
                                <td className="py-1 px-3 text-right font-mono">{formatINR(l.closing_debit)}</td>
                                <td className="py-1 px-3 text-right font-mono">{formatINR(l.closing_credit)}</td>
                              </tr>
                            ))}
                          </Fragment>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {/* TAB 5: PROFIT & LOSS ACCOUNT (STAGE 5 B) */}
            {activeTab === 'profit_loss' && (
              <div className="space-y-4">
                <div className="p-2.5 rounded-lg bg-[#f8fbff] border border-[#dce6f2] text-xs text-slate-600">
                  {previewData.reports.profit_and_loss.context_note}
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
                  <div className="border border-[#dce6f2] rounded-lg p-4 space-y-2">
                    <div className="font-bold text-[#0f2544] border-b border-[#ebf1f8] pb-1.5">Trading &amp; Direct Cost (Dr)</div>
                    <div className="flex justify-between"><span>Opening Stock</span><span className="font-mono font-semibold">{formatINR(previewData.reports.profit_and_loss.opening_stock)}</span></div>
                    <div className="flex justify-between"><span>Purchase Accounts ({previewData.reports.profit_and_loss.purchase_accounts.ledgers.length})</span><span className="font-mono font-semibold">{formatINR(previewData.reports.profit_and_loss.purchase_accounts.total)}</span></div>
                    <div className="flex justify-between"><span>Direct Expenses ({previewData.reports.profit_and_loss.direct_expenses.ledgers.length})</span><span className="font-mono font-semibold">{formatINR(previewData.reports.profit_and_loss.direct_expenses.total)}</span></div>
                    <div className="flex justify-between pt-2 border-t border-[#ebf1f8] text-slate-700"><span>Cost of Goods Sold (COGS)</span><span className="font-mono font-bold">{formatINR(previewData.reports.profit_and_loss.cost_of_goods_sold)}</span></div>
                    <div className="flex justify-between pt-2 border-t border-[#ebf1f8]"><span>Indirect Expenses ({previewData.reports.profit_and_loss.indirect_expenses.ledgers.length})</span><span className="font-mono font-semibold">{formatINR(previewData.reports.profit_and_loss.indirect_expenses.total)}</span></div>
                  </div>
                  <div className="border border-[#dce6f2] rounded-lg p-4 space-y-2">
                    <div className="font-bold text-[#0f2544] border-b border-[#ebf1f8] pb-1.5">Revenue &amp; Closing Valuation (Cr)</div>
                    <div className="flex justify-between"><span>Sales Accounts ({previewData.reports.profit_and_loss.sales_accounts.ledgers.length})</span><span className="font-mono font-semibold">{formatINR(previewData.reports.profit_and_loss.sales_accounts.total)}</span></div>
                    <div className="flex justify-between"><span>Direct Incomes ({previewData.reports.profit_and_loss.direct_incomes.ledgers.length})</span><span className="font-mono font-semibold">{formatINR(previewData.reports.profit_and_loss.direct_incomes.total)}</span></div>
                    <div className="flex justify-between text-indigo-700"><span>Closing Stock (Dated &amp; Inventory)</span><span className="font-mono font-bold">{formatINR(previewData.reports.profit_and_loss.closing_stock.total)}</span></div>
                    <div className="flex justify-between pt-2 border-t border-[#ebf1f8]"><span>Gross {previewData.reports.profit_and_loss.is_gross_profit ? 'Profit' : 'Loss'}</span><span className="font-mono font-bold text-[#0f2544]">{formatINR(previewData.reports.profit_and_loss.gross_profit)}</span></div>
                    <div className="flex justify-between"><span>Indirect Incomes ({previewData.reports.profit_and_loss.indirect_incomes.ledgers.length})</span><span className="font-mono font-semibold">{formatINR(previewData.reports.profit_and_loss.indirect_incomes.total)}</span></div>
                    <div className={`flex justify-between pt-2 border-t border-[#ebf1f8] text-sm font-bold ${previewData.reports.profit_and_loss.is_net_profit ? 'text-emerald-700' : 'text-rose-700'}`}>
                      <span>Net {previewData.reports.profit_and_loss.is_net_profit ? 'Profit' : 'Loss'}</span>
                      <span className="font-mono">{formatINR(previewData.reports.profit_and_loss.net_profit)}</span>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* TAB 6: BALANCE SHEET (STAGE 5 C) */}
            {activeTab === 'balance_sheet' && (
              <div className="space-y-4">
                <div className="p-2.5 rounded-lg bg-[#f8fbff] border border-[#dce6f2] text-xs text-slate-600 flex flex-wrap justify-between">
                  <span>{previewData.reports.balance_sheet.context_note}</span>
                  <span className={`font-mono font-bold ${previewData.reports.balance_sheet.is_balanced ? 'text-emerald-700' : 'text-amber-700'}`}>
                    Difference (Assets - Eq &amp; Liab): {formatINR(previewData.reports.balance_sheet.difference)}
                  </span>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
                  <div className="border border-[#dce6f2] rounded-lg p-4 space-y-2">
                    <div className="font-bold text-[#0f2544] border-b border-[#ebf1f8] pb-1.5">Equity &amp; Liabilities</div>
                    <div className="flex justify-between"><span>Capital &amp; Reserves</span><span className="font-mono">{formatINR(previewData.reports.balance_sheet.equity_and_liabilities.capital_and_reserves.total)}</span></div>
                    <div className="flex justify-between"><span>Current Period Profit / Loss</span><span className="font-mono">{formatINR(previewData.reports.balance_sheet.equity_and_liabilities.current_year_profit_loss.total)}</span></div>
                    <div className="flex justify-between"><span>Loans &amp; Borrowings</span><span className="font-mono">{formatINR(previewData.reports.balance_sheet.equity_and_liabilities.loans_and_borrowings.total)}</span></div>
                    <div className="flex justify-between"><span>Sundry Creditors</span><span className="font-mono">{formatINR(previewData.reports.balance_sheet.equity_and_liabilities.sundry_creditors.total)}</span></div>
                    <div className="flex justify-between"><span>Duties &amp; Taxes</span><span className="font-mono">{formatINR(previewData.reports.balance_sheet.equity_and_liabilities.duties_and_taxes.total)}</span></div>
                    <div className="flex justify-between"><span>Other Liabilities</span><span className="font-mono">{formatINR(previewData.reports.balance_sheet.equity_and_liabilities.other_liabilities.total)}</span></div>
                    <div className="flex justify-between pt-2 border-t border-[#ebf1f8] font-bold text-[#0f2544]">
                      <span>Total Equity &amp; Liabilities</span>
                      <span className="font-mono">{formatINR(previewData.reports.balance_sheet.total_equity_and_liabilities)}</span>
                    </div>
                  </div>
                  <div className="border border-[#dce6f2] rounded-lg p-4 space-y-2">
                    <div className="font-bold text-[#0f2544] border-b border-[#ebf1f8] pb-1.5">Assets</div>
                    <div className="flex justify-between"><span>Fixed Assets</span><span className="font-mono">{formatINR(previewData.reports.balance_sheet.assets.fixed_assets.total)}</span></div>
                    <div className="flex justify-between text-indigo-700 font-semibold"><span>Inventory / Closing Stock</span><span className="font-mono">{formatINR(previewData.reports.balance_sheet.assets.inventory.total)}</span></div>
                    <div className="flex justify-between"><span>Investments</span><span className="font-mono">{formatINR(previewData.reports.balance_sheet.assets.investments.total)}</span></div>
                    <div className="flex justify-between"><span>Sundry Debtors</span><span className="font-mono">{formatINR(previewData.reports.balance_sheet.assets.sundry_debtors.total)}</span></div>
                    <div className="flex justify-between"><span>Bank &amp; Cash</span><span className="font-mono">{formatINR(previewData.reports.balance_sheet.assets.bank_and_cash.total)}</span></div>
                    <div className="flex justify-between"><span>Other Current Assets</span><span className="font-mono">{formatINR(previewData.reports.balance_sheet.assets.other_current_assets.total)}</span></div>
                    <div className="flex justify-between pt-2 border-t border-[#ebf1f8] font-bold text-[#0f2544]">
                      <span>Total Assets</span>
                      <span className="font-mono">{formatINR(previewData.reports.balance_sheet.total_assets)}</span>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* TAB 7: DAY BOOK (STAGE 5 D) */}
            {activeTab === 'day_book' && (
              <div className="border border-[#dce6f2] rounded-lg overflow-x-auto max-h-[440px]">
                {previewData.reports.day_book.vouchers.length === 0 ? (
                  <div className="p-6 text-center text-xs text-slate-500">No vouchers in Day Book for this export configuration.</div>
                ) : (
                  <table className="w-full text-xs text-left">
                    <thead className="bg-[#f4f8fe] text-[11px] text-[#0f2544] border-b border-[#dce6f2] sticky top-0">
                      <tr>
                        <th className="py-2 px-3">Date</th>
                        <th className="py-2 px-3">Voucher No</th>
                        <th className="py-2 px-3">Voucher Type</th>
                        <th className="py-2 px-3">Particulars / Narration</th>
                        <th className="py-2 px-3 text-right">Debit</th>
                        <th className="py-2 px-3 text-right">Credit</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#ebf1f8]">
                      {previewData.reports.day_book.vouchers.map((v) => (
                        <tr key={v.voucher_id} className="hover:bg-[#f9fbff]">
                          <td className="py-1.5 px-3 text-slate-600">{v.voucher_date}</td>
                          <td className="py-1.5 px-3 font-mono font-semibold text-[#0f2544]">{v.voucher_number}</td>
                          <td className="py-1.5 px-3">{v.voucher_type}</td>
                          <td className="py-1.5 px-3 text-slate-600 truncate max-w-md">{v.narration || v.entries.map((e) => e.ledger_name).join(' / ')}</td>
                          <td className="py-1.5 px-3 text-right font-mono">{formatINR(v.total_debit)}</td>
                          <td className="py-1.5 px-3 text-right font-mono">{formatINR(v.total_credit)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            )}

            {/* TAB 8: VALIDATION RESULTS (STAGE 7) */}
            {activeTab === 'validation' && (
              <div className="space-y-3 text-xs">
                {previewData.validation.errors.length > 0 && (
                  <div className="p-3.5 rounded-lg bg-rose-50 border border-rose-200 space-y-2">
                    <div className="font-bold text-rose-800 flex items-center gap-1.5"><XCircle size={14} /> Critical Validation Errors (Export Blocked)</div>
                    {previewData.validation.errors.map((er, i) => (
                      <div key={i} className="text-rose-700">
                        <span className="font-semibold">[{er.code}] {er.title}:</span> {er.message}
                      </div>
                    ))}
                  </div>
                )}

                {previewData.validation.discrepancies.length > 0 && (
                  <div className="p-3.5 rounded-lg bg-amber-50 border border-amber-300 space-y-1.5">
                    <div className="font-bold text-amber-900">Financial Discrepancies Detected</div>
                    {previewData.validation.discrepancies.map((d, i) => (
                      <div key={i} className="text-amber-800">{d.message}</div>
                    ))}
                  </div>
                )}

                {previewData.validation.dependencies.length > 0 && (
                  <div className="p-3.5 rounded-lg bg-blue-50 border border-blue-200 space-y-1.5">
                    <div className="font-bold text-blue-900">Import / Target Master Dependencies</div>
                    {previewData.validation.dependencies.map((dp, i) => (
                      <div key={i} className="text-blue-800">{dp.message}</div>
                    ))}
                  </div>
                )}

                {previewData.validation.warnings.length > 0 && (
                  <div className="p-3.5 rounded-lg bg-amber-50 border border-amber-200 space-y-1.5">
                    <div className="font-bold text-amber-800 flex items-center gap-1.5"><AlertTriangle size={14} /> Warnings ({previewData.validation.warnings.length})</div>
                    {previewData.validation.warnings.map((w, i) => (
                      <div key={i} className="text-amber-700"><span className="font-semibold">{w.title}:</span> {w.message}</div>
                    ))}
                  </div>
                )}

                {previewData.validation.passed.length > 0 && (
                  <div className="p-3.5 rounded-lg bg-emerald-50 border border-emerald-200 space-y-1.5">
                    <div className="font-bold text-emerald-800 flex items-center gap-1.5"><CheckCircle2 size={14} /> Passed Validations ({previewData.validation.passed.length})</div>
                    {previewData.validation.passed.map((p, i) => (
                      <div key={i} className="text-emerald-700"><span className="font-semibold">{p.title}:</span> {p.message}</div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Stage 8: Persistent XML Export Audit History */}
      <div className="bg-white border border-[#dce6f2] rounded-xl p-4 shadow-2xs space-y-3">
        <div className="flex items-center justify-between">
          <div className="text-xs font-bold text-[#0f2544] flex items-center gap-1.5">
            <History size={14} className="text-[#1d6ce0]" /> Recent Validated Tally XML Export History ({exportHistory.length})
          </div>
          <button
            type="button"
            onClick={loadExportHistory}
            disabled={loadingHistory}
            className="text-[11px] font-semibold text-[#1d6ce0] hover:underline flex items-center gap-1"
          >
            <RefreshCw size={11} className={loadingHistory ? 'animate-spin' : ''} /> Refresh
          </button>
        </div>

        {exportHistory.length === 0 ? (
          <div className="text-xs text-slate-400">No XML exports logged yet for this company/branch.</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-[11px] text-left">
              <thead className="bg-[#f8fbff] text-slate-600 border-b border-[#dce6f2]">
                <tr>
                  <th className="py-1.5 px-2.5">Export Date</th>
                  <th className="py-1.5 px-2.5">By</th>
                  <th className="py-1.5 px-2.5">Type / Target</th>
                  <th className="py-1.5 px-2.5">FY / Date Range</th>
                  <th className="py-1.5 px-2.5 text-right">Masters / Vouchers</th>
                  <th className="py-1.5 px-2.5 text-right">Totals</th>
                  <th className="py-1.5 px-2.5">Validation</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#ebf1f8]">
                {exportHistory.map((h) => (
                  <tr key={h.export_id} className="hover:bg-[#fbfdff]">
                    <td className="py-1.5 px-2.5 text-slate-600">{new Date(h.created_at).toLocaleString()}</td>
                    <td className="py-1.5 px-2.5 font-medium text-[#0f2544]">{h.exported_by_name || 'Authorized User'}</td>
                    <td className="py-1.5 px-2.5 font-mono">{h.export_type} ({h.download_target})</td>
                    <td className="py-1.5 px-2.5 text-slate-600">
                      {h.financial_year_label || h.year_label || 'Custom'}{' '}
                      {h.from_date || h.to_date ? `(${String(h.from_date || '').slice(0, 10)} → ${String(h.to_date || '').slice(0, 10)})` : ''}
                    </td>
                    <td className="py-1.5 px-2.5 text-right font-mono">{h.master_count} / {h.voucher_count}</td>
                    <td className="py-1.5 px-2.5 text-right font-mono text-slate-600">
                      {h.financial_totals?.total_transaction_debit ? `Tx ${formatINR(h.financial_totals.total_transaction_debit)}` : `Op ${formatINR(h.financial_totals?.total_opening_debit || 0)}`}
                    </td>
                    <td className="py-1.5 px-2.5">
                      <span className={`px-1.5 py-0.5 rounded border text-[10px] font-semibold ${
                        h.validation_status === 'PASSED'
                          ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                          : h.validation_status === 'PASSED_WITH_WARNINGS'
                            ? 'bg-amber-50 text-amber-700 border-amber-200'
                            : 'bg-rose-50 text-rose-700 border-rose-200'
                      }`}>
                        {h.validation_status}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};

export default TallyExportPreviewPanel;
