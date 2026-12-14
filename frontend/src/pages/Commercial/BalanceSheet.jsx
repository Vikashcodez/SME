import { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { useFinancialYear } from '../../context/FinancialYearContext';
import { accounting as accountingApi } from '../../services/api';
import TectumBreadcrumb from '../../components/layout/TectumBreadcrumb';
import TectumFooter from '../../components/layout/TectumFooter';
import LedgerStatementModal from '../../components/LedgerStatementModal';
import { formatINR, formatAmount, formatDisplayDate, downloadCsv } from '../../utils/formatters';
import toast from 'react-hot-toast';
import {
  Calendar,
  CalendarRange,
  RefreshCw,
  Printer,
  Download,
  AlertTriangle,
  ChevronDown,
  ChevronRight
} from 'lucide-react';

const BalanceSheet = () => {
  const { user, isBranchAdmin } = useAuth();
  const { financialYears, activeFY, switchFinancialYear, getDefaultRangeForFY, clampDateToFY } = useFinancialYear();
  const navigate = useNavigate();
  const companyId = user?.company_id;
  const branchIdParam = user?.branch_id || undefined;
  const homePath = isBranchAdmin ? '/branch-dashboard' : '/company-dashboard';

  const fyStartDate = useMemo(
    () => (activeFY?.start_date ? String(activeFY.start_date).slice(0, 10) : ''),
    [activeFY]
  );
  const fyEndDate = useMemo(
    () => (activeFY?.end_date ? String(activeFY.end_date).slice(0, 10) : ''),
    [activeFY]
  );
  const [rawAsOnDate, setRawAsOnDate] = useState(() => getDefaultRangeForFY().asOnDate);
  const asOnDate = useMemo(
    () => clampDateToFY(rawAsOnDate, activeFY),
    [rawAsOnDate, activeFY, clampDateToFY]
  );
  const [loading, setLoading] = useState(false);
  const [reportData, setReportData] = useState(null);
  const [expandedKeys, setExpandedKeys] = useState({});
  const [selectedRowKey, setSelectedRowKey] = useState('capital_and_reserves');
  const [statementLedger, setStatementLedger] = useState(null);
  const [statementData, setStatementData] = useState(null);
  const [statementLoading, setStatementLoading] = useState(false);

  const dateInputRef = useRef(null);
  const handleSelectFY = useCallback(async (fyId) => {
    const picked = financialYears.find((f) => String(f.financial_year_id) === String(fyId));
    setReportData(null);
    setStatementLedger(null);
    setStatementData(null);
    if (picked) {
      setRawAsOnDate(getDefaultRangeForFY(picked).asOnDate);
    }
    await switchFinancialYear(fyId, true);
  }, [financialYears, getDefaultRangeForFY, switchFinancialYear]);

  const openLedgerStatement = useCallback(
    async (ledger) => {
      if (!ledger || !ledger.ledger_id || ['rm-stock', 'fg-stock'].includes(String(ledger.ledger_id))) {
        return;
      }
      setStatementLedger(ledger);
      setStatementData(null);
      try {
        setStatementLoading(true);
      const res = await accountingApi.getLedgerStatement(ledger.ledger_id, {
          company_id: companyId,
          branch_id: branchIdParam,
          financial_year_id: activeFY?.financial_year_id || undefined,
          from_date: activeFY?.start_date ? String(activeFY.start_date).slice(0, 10) : undefined,
          to_date: asOnDate || undefined
        });
        setStatementData(res.data?.data || null);
      } catch (err) {
        console.error(err);
        toast.error('Failed to load ledger statement');
      } finally {
        setStatementLoading(false);
      }
    },
    [companyId, branchIdParam, activeFY, asOnDate]
  );

  const fetchBalanceSheet = useCallback(async () => {
    if (!companyId) return;
    try {
      setLoading(true);
      const matchesActiveFy = activeFY?.financial_year_id &&
        asOnDate >= String(activeFY.start_date || '').slice(0, 10) &&
        asOnDate <= String(activeFY.end_date || '').slice(0, 10);
      const res = await accountingApi.getBalanceSheet({
        company_id: companyId,
        as_on_date: asOnDate,
        financial_year_id: matchesActiveFy ? activeFY.financial_year_id : undefined,
        branch_id: branchIdParam
      });
      setReportData(res.data?.data || null);
    } catch (err) {
      console.error(err);
      toast.error('Failed to load Balance Sheet');
    } finally {
      setLoading(false);
    }
  }, [companyId, asOnDate, activeFY, branchIdParam]);

  useEffect(() => {
    fetchBalanceSheet();
  }, [fetchBalanceSheet]);

  const liabilities = reportData?.liabilities;
  const assets = reportData?.assets;
  const summary = reportData?.summary;

  const toggleExpand = useCallback((key) => {
    setExpandedKeys((prev) => ({ ...prev, [key]: !prev[key] }));
  }, []);

  const equityLiabilityRows = useMemo(() => {
    if (!liabilities) return [];
    const currentLiabSubLedgers = [
      ...(liabilities.current_liabilities?.sundry_creditors?.ledgers || []),
      ...(liabilities.current_liabilities?.duties_and_taxes?.ledgers || []),
      ...(liabilities.current_liabilities?.other_liabilities?.ledgers || [])
    ];
    const rows = [
      {
        key: 'capital_and_reserves',
        label: 'Capital & reserves',
        amount: parseFloat(liabilities.capital_and_reserves?.total || 0),
        ledgers: liabilities.capital_and_reserves?.ledgers || []
      },
      {
        key: 'profit_and_loss',
        label: parseFloat(liabilities.profit_and_loss?.total || 0) >= 0 ? 'Current year profit' : 'Current year loss',
        amount: parseFloat(liabilities.profit_and_loss?.total || 0),
        ledgers: []
      },
      {
        key: 'loans_and_borrowings',
        label: 'Loans & borrowings',
        amount: parseFloat(liabilities.loans_and_borrowings?.total || 0),
        ledgers: liabilities.loans_and_borrowings?.ledgers || [],
        hideIfZero: true
      },
      {
        key: 'sundry_creditors',
        label: 'Trade payables (Sundry creditors)',
        amount: parseFloat(liabilities.current_liabilities?.sundry_creditors?.total || 0),
        ledgers: liabilities.current_liabilities?.sundry_creditors?.ledgers || []
      },
      {
        key: 'duties_and_taxes',
        label: 'Duties & taxes',
        amount: parseFloat(liabilities.current_liabilities?.duties_and_taxes?.total || 0),
        ledgers: liabilities.current_liabilities?.duties_and_taxes?.ledgers || [],
        hideIfZero: true
      },
      {
        key: 'other_liabilities',
        label: 'Other current liabilities',
        amount: parseFloat(liabilities.current_liabilities?.other_liabilities?.total || 0),
        ledgers: liabilities.current_liabilities?.other_liabilities?.ledgers || [],
        hideIfZero: currentLiabSubLedgers.length === 0
      }
    ];
    return rows.filter((r) => !r.hideIfZero || Math.abs(r.amount) >= 0.005 || r.ledgers.length > 0);
  }, [liabilities]);

  const assetRows = useMemo(() => {
    if (!assets) return [];
    const bankAndCashAmount =
      (parseFloat(assets.current_assets?.bank_accounts?.total || 0) || 0) +
      (parseFloat(assets.current_assets?.cash_in_hand?.total || 0) || 0);
    const bankAndCashLedgers = [
      ...(assets.current_assets?.bank_accounts?.ledgers || []),
      ...(assets.current_assets?.cash_in_hand?.ledgers || [])
    ];

    const stockLedgers = (assets.current_assets?.stock_in_hand?.ledgers?.length
      ? assets.current_assets.stock_in_hand.ledgers
      : [
          {
            ledger_id: 'rm-stock',
            ledger_name: 'Raw material inventory',
            amount: assets.current_assets?.stock_in_hand?.raw_material_valuation || 0
          },
          {
            ledger_id: 'fg-stock',
            ledger_name: 'Finished goods inventory',
            amount: assets.current_assets?.stock_in_hand?.finished_goods_valuation || 0
          }
        ]
    ).filter((s) => parseFloat(s.amount || 0) !== 0);

    const rows = [
      {
        key: 'fixed_assets',
        label: 'Fixed assets & equipment',
        amount: parseFloat(assets.fixed_assets?.total || 0),
        ledgers: assets.fixed_assets?.ledgers || []
      },
      {
        key: 'investments',
        label: 'Investments',
        amount: parseFloat(assets.investments?.total || 0),
        ledgers: assets.investments?.ledgers || [],
        hideIfZero: true
      },
      {
        key: 'stock_in_hand',
        label: 'Inventory (Stock-in-hand)',
        amount: parseFloat(assets.current_assets?.stock_in_hand?.total || 0),
        ledgers: stockLedgers
      },
      {
        key: 'sundry_debtors',
        label: 'Trade receivables (Sundry debtors)',
        amount: parseFloat(assets.current_assets?.sundry_debtors?.total || 0),
        ledgers: assets.current_assets?.sundry_debtors?.ledgers || []
      },
      {
        key: 'bank_and_cash',
        label: 'Bank and cash',
        amount: bankAndCashAmount,
        ledgers: bankAndCashLedgers
      },
      {
        key: 'other_assets',
        label: 'Other current assets',
        amount: parseFloat(assets.current_assets?.other_assets?.total || 0),
        ledgers: assets.current_assets?.other_assets?.ledgers || [],
        hideIfZero: true
      }
    ];
    return rows.filter((r) => !r.hideIfZero || Math.abs(r.amount) >= 0.005 || r.ledgers.length > 0);
  }, [assets]);

  const allRowKeys = useMemo(
    () => [...equityLiabilityRows.map((r) => r.key), ...assetRows.map((r) => r.key)],
    [equityLiabilityRows, assetRows]
  );

  const handleExport = useCallback(() => {
    const headers = ['Side', 'Account Group / Ledger', 'Amount (INR)'];
    const rows = [
      ...equityLiabilityRows.flatMap((r) => [
        ['Equity and Liabilities', r.label, r.amount.toFixed(2)],
        ...r.ledgers.map((l) => ['Equity and Liabilities', `  ${l.ledger_name}`, parseFloat(l.amount || 0).toFixed(2)])
      ]),
      ['Equity and Liabilities', 'Total Equity and Liabilities', parseFloat(liabilities?.total || 0).toFixed(2)],
      ...assetRows.flatMap((r) => [
        ['Assets', r.label, r.amount.toFixed(2)],
        ...r.ledgers.map((l) => ['Assets', `  ${l.ledger_name}`, parseFloat(l.amount || 0).toFixed(2)])
      ]),
      ['Assets', 'Total Assets', parseFloat(assets?.total || 0).toFixed(2)]
    ];
    downloadCsv(`balance-sheet-${asOnDate}.csv`, headers, rows);
    toast.success('Balance Sheet exported');
  }, [equityLiabilityRows, assetRows, liabilities?.total, assets?.total, asOnDate]);

  useEffect(() => {
    const selectedEl = document.querySelector('.tectum-row-selected');
    if (selectedEl) {
      selectedEl.scrollIntoView({ block: 'nearest', behavior: 'auto' });
    }
  }, [selectedRowKey]);

  useEffect(() => {
    const onKeyDown = (e) => {
      if (statementLedger) return;
      if (document.querySelector('[data-tectum-open-overlay="true"]')) return;
      const activeEl = document.activeElement;
      const inInput = activeEl && ['INPUT', 'SELECT', 'TEXTAREA'].includes(activeEl.tagName);

      if (e.key === 'ArrowDown' && !e.shiftKey && !inInput && allRowKeys.length > 0) {
        e.preventDefault();
        const idx = allRowKeys.indexOf(selectedRowKey);
        setSelectedRowKey(allRowKeys[(idx + 1) % allRowKeys.length]);
      } else if (e.key === 'ArrowUp' && !e.shiftKey && !inInput && allRowKeys.length > 0) {
        e.preventDefault();
        const idx = allRowKeys.indexOf(selectedRowKey);
        setSelectedRowKey(allRowKeys[(idx - 1 + allRowKeys.length) % allRowKeys.length]);
      } else if (e.key === 'Enter' && !inInput && selectedRowKey) {
        e.preventDefault();
        toggleExpand(selectedRowKey);
      } else if (e.key === 'ArrowRight' && !inInput && selectedRowKey) {
        e.preventDefault();
        setExpandedKeys((prev) => ({ ...prev, [selectedRowKey]: true }));
      } else if ((e.key === 'ArrowLeft' || (e.key === 'Backspace' && expandedKeys[selectedRowKey])) && !inInput && selectedRowKey) {
        e.preventDefault();
        setExpandedKeys((prev) => ({ ...prev, [selectedRowKey]: false }));
      } else if (e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey && e.key.toUpperCase() === 'E' && !inInput) {
        e.preventDefault();
        handleExport();
      } else if (e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey && e.key.toUpperCase() === 'D' && !inInput) {
        e.preventDefault();
        dateInputRef.current?.focus();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [allRowKeys, selectedRowKey, expandedKeys, toggleExpand, statementLedger, handleExport]);

  const renderPanelRows = (rows) => {
    if (loading && !reportData) {
      return (
        <div className="py-12 text-center text-sm text-slate-400">
          Calculating Balance Sheet…
        </div>
      );
    }
    if (rows.length === 0) {
      return (
        <div className="py-12 text-center text-sm text-slate-400">
          No account balances recorded as at {formatDisplayDate(asOnDate)}.
        </div>
      );
    }
    return (
      <div className="divide-y divide-[#edf3fa]">
        {rows.map((r) => {
          const isSelected = selectedRowKey === r.key;
          const isExpanded = Boolean(expandedKeys[r.key]);
          const hasLedgers = r.ledgers && r.ledgers.length > 0;
          return (
            <div key={r.key}>
              <div
                onClick={() => {
                  setSelectedRowKey(r.key);
                  if (hasLedgers) toggleExpand(r.key);
                }}
                className={`px-4 py-3 flex items-center justify-between gap-3 text-[13.5px] cursor-pointer transition ${
                  isSelected
                    ? 'tectum-row-selected font-semibold text-[#0f2544]'
                    : 'bg-white text-[#0f2544] hover:bg-[#f6faff]'
                }`}
              >
                <span className="flex items-center gap-1.5 min-w-0">
                  {hasLedgers ? (
                    isExpanded ? (
                      <ChevronDown className="w-3.5 h-3.5 text-[#0b5ed7] shrink-0" />
                    ) : (
                      <ChevronRight className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                    )
                  ) : (
                    <span className="w-3.5 shrink-0" />
                  )}
                  <span className="truncate">{r.label}</span>
                </span>
                <span className="tabular-nums font-medium shrink-0">
                  {formatAmount(r.amount)}
                </span>
              </div>

              {hasLedgers && isExpanded && (
                <div className="bg-[#f8fbff] border-t border-[#edf3fa] divide-y divide-[#eef4fb]">
                  {r.ledgers.map((l) => {
                    const isRealLedger = !['rm-stock', 'fg-stock'].includes(String(l.ledger_id));
                    return (
                      <button
                        key={l.ledger_id || l.ledger_name}
                        type="button"
                        disabled={!isRealLedger}
                        onClick={() => isRealLedger && openLedgerStatement(l)}
                        className={`w-full text-left pl-10 pr-4 py-2 flex items-center justify-between gap-2 text-[12.5px] text-[#475d79] transition ${
                          isRealLedger ? 'cursor-pointer hover:bg-[#eef6ff] hover:text-[#0f2544]' : ''
                        }`}
                      >
                        <span className="truncate">{l.ledger_name}</span>
                        <span className="tabular-nums shrink-0">{formatAmount(l.amount)}</span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}
      </div>
    );
  };

  return (
    <div className="max-w-[1440px] mx-auto px-4 sm:px-6 py-4 space-y-4">
      <div className="space-y-2">
        <TectumBreadcrumb section="Reports" />

        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-3 flex-wrap">
            <h1 className="text-[24px] sm:text-[26px] font-bold tracking-tight text-[#0f2544] leading-tight">
              Balance Sheet
            </h1>
            {reportData && summary && !summary.is_balanced && (
              <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-md bg-amber-50 border border-amber-200 text-amber-800 text-xs font-semibold">
                <AlertTriangle className="w-3.5 h-3.5" />
                Difference: {formatINR(summary.difference)}
              </span>
            )}
          </div>

          <button
            type="button"
            onClick={fetchBalanceSheet}
            className="self-start sm:self-auto inline-flex items-center gap-1.5 h-8 px-2.5 bg-white border border-[#d6e2f0] hover:bg-[#f4f9ff] rounded-lg text-xs font-medium text-[#334e6f] transition"
            title="Refresh Balance Sheet"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin text-[#1d6ce0]' : ''}`} />
            <span>Refresh</span>
          </button>
        </div>

        {/* As At Date + FY + Export */}
        <div className="flex flex-wrap items-center gap-2.5 pt-1">
          {financialYears.length > 0 && activeFY && (
            <div className="inline-flex items-center gap-1.5 h-9 px-3 bg-white border border-[#cfddef] rounded-lg text-[13px]">
              <CalendarRange className="w-4 h-4 text-[#1d6ce0] shrink-0" />
              <select
                value={String(activeFY.financial_year_id)}
                onChange={(e) => handleSelectFY(e.target.value)}
                className="bg-transparent font-medium text-[#0f2544] focus:outline-none cursor-pointer"
                aria-label="Financial Year"
              >
                {financialYears.map((fy) => (
                  <option key={fy.financial_year_id} value={fy.financial_year_id}>
                    {fy.year_label}
                  </option>
                ))}
              </select>
            </div>
          )}

          <div className="inline-flex items-center gap-2 h-9 px-3 bg-white border border-[#cfddef] rounded-lg text-[13px]">
            <Calendar className="w-4 h-4 text-slate-400 shrink-0" />
            <span className="text-slate-500 text-xs font-medium">As at</span>
            <input
              ref={dateInputRef}
              type="date"
              value={asOnDate}
              min={fyStartDate || undefined}
              max={fyEndDate || undefined}
              onChange={(e) => {
                const picked = e.target.value;
                if (!picked) return;
                if (fyStartDate && fyEndDate && (picked < fyStartDate || picked > fyEndDate)) {
                  toast.error(`Please select a date within ${activeFY?.year_label || 'the active financial year'} (${fyStartDate} to ${fyEndDate}).`);
                  setRawAsOnDate(getDefaultRangeForFY(activeFY).asOnDate);
                  return;
                }
                setRawAsOnDate(picked);
              }}
              aria-label="As at date"
              className="bg-transparent font-medium text-[#0f2544] focus:outline-none tabular-nums"
            />
          </div>

          <button
            type="button"
            onClick={handleExport}
            className="inline-flex items-center gap-1.5 h-9 px-3.5 bg-white border border-[#8db7ed] hover:bg-[#f0f7ff] text-[#0b5ed7] rounded-lg text-[13px] font-semibold transition"
          >
            <Download className="w-4 h-4" />
            <span>Export</span>
          </button>

          <button
            type="button"
            onClick={() => window.print()}
            className="inline-flex items-center justify-center w-9 h-9 bg-white border border-[#cfddef] hover:bg-[#f4f9ff] text-[#334e6f] rounded-lg transition"
            title="Print Balance Sheet"
          >
            <Printer className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Two Adjacent Statement Panels with Baseline-Aligned Totals */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 items-stretch">
        {/* Left Panel: Equity and Liabilities */}
        <div className="bg-white border border-[#d6e2f0] rounded-xl shadow-[0_2px_10px_rgba(15,37,68,0.03)] p-4 sm:p-5 flex flex-col">
          <div className="border border-[#dce7f4] rounded-xl overflow-hidden flex-1 flex flex-col justify-between">
            <div>
              <div className="bg-[#eaf2fc] border-b border-[#d6e4f5] px-4 py-2.5 flex items-center justify-between text-[13px] font-semibold text-[#0f2544]">
                <span>Equity and liabilities</span>
                <span>Amount ₹</span>
              </div>
              {renderPanelRows(equityLiabilityRows)}
            </div>

            <div className="mt-auto bg-[#dfeeff] border-t border-[#cde0f5] px-4 py-3 flex items-center justify-between text-[14.5px] font-bold text-[#0f2544]">
              <span>Total</span>
              <span className="tabular-nums">{formatAmount(liabilities?.total || 0)}</span>
            </div>
          </div>
        </div>

        {/* Right Panel: Assets */}
        <div className="bg-white border border-[#d6e2f0] rounded-xl shadow-[0_2px_10px_rgba(15,37,68,0.03)] p-4 sm:p-5 flex flex-col">
          <div className="border border-[#dce7f4] rounded-xl overflow-hidden flex-1 flex flex-col justify-between">
            <div>
              <div className="bg-[#eaf2fc] border-b border-[#d6e4f5] px-4 py-2.5 flex items-center justify-between text-[13px] font-semibold text-[#0f2544]">
                <span>Assets</span>
                <span>Amount ₹</span>
              </div>
              {renderPanelRows(assetRows)}
            </div>

            <div className="mt-auto bg-[#dfeeff] border-t border-[#cde0f5] px-4 py-3 flex items-center justify-between text-[14.5px] font-bold text-[#0f2544]">
              <span>Total</span>
              <span className="tabular-nums">{formatAmount(assets?.total || 0)}</span>
            </div>
          </div>
        </div>
      </div>

      <TectumFooter
        hints={[
          { keys: ['↑', '↓'], label: 'Select row' },
          { keys: ['Enter', '→'], label: 'Expand details' },
          { keys: ['PgUp/PgDn'], label: 'Scroll page' },
          { keys: ['Shift+E'], label: 'Export' },
          { keys: ['Shift+D'], label: 'Change date' },
          { keys: ['Esc'], label: 'Back to Reports' }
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

      <LedgerStatementModal
        ledger={statementLedger}
        statementData={statementData}
        loading={statementLoading}
        onClose={() => setStatementLedger(null)}
        onOpenDayBookVoucher={(ent) => {
          setStatementLedger(null);
          const dateOnly = String(ent.voucher_date).split('T')[0];
          navigate(
            `${isBranchAdmin ? '/branch' : ''}/day-book?mode=register&date=${dateOnly}&voucher=${ent.voucher_id || ''}`
          );
        }}
      />
    </div>
  );
};

export default BalanceSheet;
