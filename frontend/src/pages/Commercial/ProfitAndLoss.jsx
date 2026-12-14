import { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { useFinancialYear } from '../../context/FinancialYearContext';
import { accounting as accountingApi } from '../../services/api';
import TectumBreadcrumb from '../../components/layout/TectumBreadcrumb';
import TectumFooter from '../../components/layout/TectumFooter';
import LedgerStatementModal from '../../components/LedgerStatementModal';
import { formatINR, formatAmount, downloadCsv } from '../../utils/formatters';
import toast from 'react-hot-toast';
import {
  Calendar,
  CalendarRange,
  ChevronDown,
  ChevronRight,
  RefreshCw,
  Printer,
  Download
} from 'lucide-react';

const BAR_COLORS = ['#1d6ce0', '#5eb5f7', '#9dd3fb', '#cbe6fc'];

const ProfitAndLoss = () => {
  const { user, isBranchAdmin } = useAuth();
  const { financialYears, activeFY, switchFinancialYear, getDefaultRangeForFY } = useFinancialYear();
  const navigate = useNavigate();
  const companyId = user?.company_id;
  const branchIdParam = user?.branch_id || undefined;
  const homePath = isBranchAdmin ? '/branch-dashboard' : '/company-dashboard';

  const initialRange = getDefaultRangeForFY();
  const fyStartDate = useMemo(
    () => (activeFY?.start_date ? String(activeFY.start_date).slice(0, 10) : ''),
    [activeFY]
  );
  const fyEndDate = useMemo(
    () => (activeFY?.end_date ? String(activeFY.end_date).slice(0, 10) : ''),
    [activeFY]
  );
  const [rawFromDate, setRawFromDate] = useState(initialRange.fromDate);
  const [rawToDate, setRawToDate] = useState(initialRange.toDate);
  const fromDate = useMemo(() => {
    if (!fyStartDate || !fyEndDate) return rawFromDate;
    if (!rawFromDate || rawFromDate < fyStartDate || rawFromDate > fyEndDate) return fyStartDate;
    return rawFromDate;
  }, [rawFromDate, fyStartDate, fyEndDate]);
  const toDate = useMemo(() => {
    if (!fyStartDate || !fyEndDate) return rawToDate;
    if (!rawToDate || rawToDate < fyStartDate || rawToDate > fyEndDate || rawToDate < fromDate) {
      return getDefaultRangeForFY(activeFY).toDate;
    }
    return rawToDate;
  }, [rawToDate, fyStartDate, fyEndDate, fromDate, activeFY, getDefaultRangeForFY]);
  const [loading, setLoading] = useState(false);
  const [reportData, setReportData] = useState(null);
  const [selectedSectionKey, setSelectedSectionKey] = useState('indirect_expenses');
  const [expandedSections, setExpandedSections] = useState({
    indirect_incomes: true,
    indirect_expenses: true
  });
  const [statementLedger, setStatementLedger] = useState(null);
  const [statementData, setStatementData] = useState(null);
  const [statementLoading, setStatementLoading] = useState(false);

  const fromDateRef = useRef(null);

  const toggleSectionExpand = useCallback((secKey) => {
    setExpandedSections((prev) => ({ ...prev, [secKey]: !prev[secKey] }));
  }, []);

  const openLedgerStatement = useCallback(
    async (ledger) => {
      if (!ledger || !ledger.ledger_id || ['op-stock', 'cl-stock'].includes(String(ledger.ledger_id))) {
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
          from_date: fromDate,
          to_date: toDate
        });
        setStatementData(res.data?.data || null);
      } catch (err) {
        console.error(err);
        toast.error('Failed to load ledger statement');
      } finally {
        setStatementLoading(false);
      }
    },
    [companyId, branchIdParam, activeFY, fromDate, toDate]
  );

  const handleSelectFY = useCallback(async (fyId) => {
    const picked = financialYears.find((f) => String(f.financial_year_id) === String(fyId));
    setReportData(null);
    setStatementLedger(null);
    setStatementData(null);
    if (picked) {
      const r = getDefaultRangeForFY(picked);
      setRawFromDate(r.fromDate);
      setRawToDate(r.toDate);
    }
    await switchFinancialYear(fyId, true);
  }, [financialYears, getDefaultRangeForFY, switchFinancialYear]);

  const fetchPL = useCallback(async () => {
    if (!companyId) return;
    try {
      setLoading(true);
      const matchesActiveFy = activeFY?.financial_year_id &&
        fromDate >= String(activeFY.start_date || '').slice(0, 10) &&
        toDate <= String(activeFY.end_date || '').slice(0, 10);
      const res = await accountingApi.getProfitAndLoss({
        company_id: companyId,
        branch_id: branchIdParam,
        financial_year_id: matchesActiveFy ? activeFY.financial_year_id : undefined,
        from_date: fromDate,
        to_date: toDate
      });
      setReportData(res.data?.data || null);
    } catch (err) {
      console.error(err);
      toast.error('Failed to load Profit & Loss Statement');
    } finally {
      setLoading(false);
    }
  }, [companyId, branchIdParam, activeFY, fromDate, toDate]);

  useEffect(() => {
    fetchPL();
  }, [fetchPL]);

  const trading = reportData?.trading_account;
  const pl = reportData?.profit_and_loss;
  const taxSummary = reportData?.tax_summary;

  const salesTotalNum = parseFloat(trading?.credit?.sales?.total || 0);
  const openingStockNum = parseFloat(trading?.debit?.opening_stock || 0);
  const purchasesTotalNum = parseFloat(trading?.debit?.purchases?.total || 0);
  const directExpNum = parseFloat(trading?.debit?.direct_expenses?.total || 0);
  const closingStockNum = parseFloat(trading?.credit?.closing_stock?.total || 0);
  const cogsNetNum = openingStockNum + purchasesTotalNum + directExpNum - closingStockNum;
  const grossProfitNum = parseFloat(trading?.gross_profit || 0);
  const indirectIncNum = parseFloat(pl?.credit?.indirect_incomes?.total || 0);
  const indirectExpNum = parseFloat(pl?.debit?.indirect_expenses?.total || 0);
  const netProfitNum = parseFloat(pl?.net_profit || 0);
  const outputGstNum = parseFloat(taxSummary?.output_gst_collected || 0);
  const inputGstNum = parseFloat(taxSummary?.input_gst_credit || 0);

  const sectionDetailsMap = useMemo(() => {
    const directCostItems = [];
    if (openingStockNum !== 0) {
      directCostItems.push({ ledger_id: 'op-stock', ledger_name: 'Opening stock', amount: openingStockNum });
    }
    for (const l of trading?.debit?.purchases?.ledgers || []) {
      directCostItems.push({ ...l, amount: parseFloat(l.amount || 0) });
    }
    for (const l of trading?.debit?.direct_expenses?.ledgers || []) {
      directCostItems.push({ ...l, amount: parseFloat(l.amount || 0) });
    }
    if (closingStockNum !== 0) {
      directCostItems.push({ ledger_id: 'cl-stock', ledger_name: 'Less: Closing stock', amount: -closingStockNum });
    }

    return {
      sales: {
        title: 'Sales revenue',
        items: (trading?.credit?.sales?.ledgers || []).map((l) => ({
          ...l,
          amount: parseFloat(l.amount || 0)
        }))
      },
      direct_costs: {
        title: 'Cost of goods sold & direct costs',
        items: directCostItems
      },
      indirect_incomes: {
        title: 'Indirect incomes',
        items: (pl?.credit?.indirect_incomes?.ledgers || []).map((l) => ({
          ...l,
          amount: parseFloat(l.amount || 0)
        }))
      },
      indirect_expenses: {
        title: 'Operating expenses',
        items: (pl?.debit?.indirect_expenses?.ledgers || []).map((l) => ({
          ...l,
          amount: parseFloat(l.amount || 0)
        }))
      }
    };
  }, [trading, pl, openingStockNum, closingStockNum]);

  const selectableKeys = useMemo(() => {
    const keys = ['sales', 'direct_costs'];
    if (indirectIncNum !== 0 || (pl?.credit?.indirect_incomes?.ledgers?.length || 0) > 0) {
      keys.push('indirect_incomes');
    }
    keys.push('indirect_expenses');
    return keys;
  }, [indirectIncNum, pl?.credit?.indirect_incomes?.ledgers?.length]);

  const activeBreakdown = sectionDetailsMap[selectedSectionKey] || sectionDetailsMap.indirect_expenses;
  const maxItemAbs = useMemo(
    () => Math.max(1, ...activeBreakdown.items.map((it) => Math.abs(it.amount || 0))),
    [activeBreakdown.items]
  );

  const handleExport = useCallback(() => {
    const headers = ['Section / Particulars', 'Group', 'Amount (INR)'];
    const rows = [
      ['Sales revenue', 'Income', salesTotalNum.toFixed(2)],
      ...(trading?.credit?.sales?.ledgers || []).map((l) => [`  ${l.ledger_name}`, l.group_name || 'Sales', parseFloat(l.amount || 0).toFixed(2)]),
      ['Cost of goods sold', 'Direct Costs', cogsNetNum.toFixed(2)],
      ['  Opening stock', 'Inventory', openingStockNum.toFixed(2)],
      ...(trading?.debit?.purchases?.ledgers || []).map((l) => [`  ${l.ledger_name}`, l.group_name || 'Purchases', parseFloat(l.amount || 0).toFixed(2)]),
      ...(trading?.debit?.direct_expenses?.ledgers || []).map((l) => [`  ${l.ledger_name}`, l.group_name || 'Direct Expenses', parseFloat(l.amount || 0).toFixed(2)]),
      ['  Closing stock (Credit)', 'Inventory', (-closingStockNum).toFixed(2)],
      [grossProfitNum >= 0 ? 'Gross profit' : 'Gross loss', 'Subtotal', grossProfitNum.toFixed(2)],
      ...(indirectIncNum !== 0
        ? [
            ['Indirect incomes', 'Income', indirectIncNum.toFixed(2)],
            ...(pl?.credit?.indirect_incomes?.ledgers || []).map((l) => [`  ${l.ledger_name}`, l.group_name || 'Indirect Income', parseFloat(l.amount || 0).toFixed(2)])
          ]
        : []),
      ['Operating expenses', 'Indirect Expenses', indirectExpNum.toFixed(2)],
      ...(pl?.debit?.indirect_expenses?.ledgers || []).map((l) => [`  ${l.ledger_name}`, l.group_name || 'Operating Expenses', parseFloat(l.amount || 0).toFixed(2)]),
      [netProfitNum >= 0 ? 'Net profit' : 'Net loss', 'Result', netProfitNum.toFixed(2)]
    ];
    downloadCsv(`profit-and-loss-${fromDate}-to-${toDate}.csv`, headers, rows);
    toast.success('Profit & Loss statement exported');
  }, [salesTotalNum, cogsNetNum, openingStockNum, closingStockNum, grossProfitNum, indirectIncNum, indirectExpNum, netProfitNum, trading, pl, fromDate, toDate]);

  useEffect(() => {
    const selectedEl = document.querySelector('.tectum-row-selected');
    if (selectedEl) {
      selectedEl.scrollIntoView({ block: 'nearest', behavior: 'auto' });
    }
  }, [selectedSectionKey]);

  useEffect(() => {
    const onKeyDown = (e) => {
      if (statementLedger) return;
      if (document.querySelector('[data-tectum-open-overlay="true"]')) return;
      const activeEl = document.activeElement;
      const inInput = activeEl && ['INPUT', 'SELECT', 'TEXTAREA'].includes(activeEl.tagName);

      if (e.key === 'ArrowDown' && !e.shiftKey && !inInput) {
        e.preventDefault();
        const idx = selectableKeys.indexOf(selectedSectionKey);
        setSelectedSectionKey(selectableKeys[(idx + 1) % selectableKeys.length]);
      } else if (e.key === 'ArrowUp' && !e.shiftKey && !inInput) {
        e.preventDefault();
        const idx = selectableKeys.indexOf(selectedSectionKey);
        setSelectedSectionKey(selectableKeys[(idx - 1 + selectableKeys.length) % selectableKeys.length]);
      } else if (e.key === 'Enter' && !inInput && selectedSectionKey) {
        e.preventDefault();
        toggleSectionExpand(selectedSectionKey);
      } else if (e.key === 'ArrowRight' && !inInput && selectedSectionKey) {
        e.preventDefault();
        setExpandedSections((prev) => ({ ...prev, [selectedSectionKey]: true }));
      } else if ((e.key === 'ArrowLeft' || (e.key === 'Backspace' && expandedSections[selectedSectionKey])) && !inInput && selectedSectionKey) {
        e.preventDefault();
        setExpandedSections((prev) => ({ ...prev, [selectedSectionKey]: false }));
      } else if (e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey && e.key.toUpperCase() === 'E' && !inInput) {
        e.preventDefault();
        handleExport();
      } else if (e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey && e.key.toUpperCase() === 'D' && !inInput) {
        e.preventDefault();
        fromDateRef.current?.focus();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [selectableKeys, selectedSectionKey, expandedSections, toggleSectionExpand, statementLedger, handleExport]);

  return (
    <div className="max-w-[1440px] mx-auto px-4 sm:px-6 py-4 space-y-4">
      <div className="space-y-2">
        <TectumBreadcrumb section="Reports" />

        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <h1 className="text-[24px] sm:text-[26px] font-bold tracking-tight text-[#0f2544] leading-tight">
            Profit &amp; Loss Account
          </h1>

          <button
            type="button"
            onClick={fetchPL}
            className="self-start sm:self-auto inline-flex items-center gap-1.5 h-8 px-2.5 bg-white border border-[#d6e2f0] hover:bg-[#f4f9ff] rounded-lg text-xs font-medium text-[#334e6f] transition"
            title="Refresh Profit & Loss"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin text-[#1d6ce0]' : ''}`} />
            <span>Refresh</span>
          </button>
        </div>

        {/* Period Selector + Export */}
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

          <div className="inline-flex flex-wrap items-center gap-2 min-h-[36px] px-3 py-1 bg-white border border-[#cfddef] rounded-lg text-[13px]">
            <Calendar className="w-4 h-4 text-slate-400 shrink-0" />
            <input
              ref={fromDateRef}
              type="date"
              value={fromDate}
              min={fyStartDate || undefined}
              max={fyEndDate || undefined}
              onChange={(e) => {
                const picked = e.target.value;
                if (!picked) return;
                if (fyStartDate && fyEndDate && (picked < fyStartDate || picked > fyEndDate)) {
                  toast.error(`Date must fall within ${activeFY?.year_label || 'the active financial year'} (${fyStartDate} to ${fyEndDate}).`);
                  setRawFromDate(fyStartDate);
                  return;
                }
                setRawFromDate(picked);
              }}
              aria-label="From date"
              className="bg-transparent font-medium text-[#0f2544] focus:outline-none tabular-nums"
            />
            <span className="text-slate-400">–</span>
            <input
              type="date"
              value={toDate}
              min={fromDate || fyStartDate || undefined}
              max={fyEndDate || undefined}
              onChange={(e) => {
                const picked = e.target.value;
                if (!picked) return;
                if (fyStartDate && fyEndDate && (picked < fyStartDate || picked > fyEndDate)) {
                  toast.error(`Date must fall within ${activeFY?.year_label || 'the active financial year'} (${fyStartDate} to ${fyEndDate}).`);
                  setRawToDate(getDefaultRangeForFY(activeFY).toDate);
                  return;
                }
                setRawToDate(picked);
              }}
              aria-label="To date"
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
            title="Print Statement"
          >
            <Printer className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Main 2-Column Layout: Vertical Statement on Left + Selected Group Breakdown on Right */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
        {/* Vertical Profit & Loss Statement */}
        <div className="lg:col-span-7 bg-white border border-[#d6e2f0] rounded-xl shadow-[0_2px_10px_rgba(15,37,68,0.03)] p-4 sm:p-5">
          <div className="border border-[#dce7f4] rounded-xl overflow-hidden">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-[#eaf2fc] border-b border-[#d6e4f5] text-[12.5px] font-semibold text-[#0f2544]">
                  <th className="py-2.5 px-4">Particulars</th>
                  <th className="py-2.5 px-4 text-right w-40">Amount (₹)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#edf3fa] text-[13.5px]">
                {loading && !reportData ? (
                  <tr>
                    <td colSpan={2} className="py-12 text-center text-sm text-slate-400">
                      Calculating Profit &amp; Loss Account…
                    </td>
                  </tr>
                ) : (
                  <>
                    {/* Sales Revenue */}
                    <tr
                      onClick={() => {
                        setSelectedSectionKey('sales');
                        toggleSectionExpand('sales');
                      }}
                      className={`cursor-pointer transition ${
                        selectedSectionKey === 'sales' ? 'tectum-row-selected font-semibold' : 'hover:bg-[#f6faff]'
                      }`}
                    >
                      <td className="py-2.5 px-4 text-[#0f2544]">
                        <span className="inline-flex items-center gap-1.5">
                          {expandedSections.sales ? (
                            <ChevronDown className="w-3.5 h-3.5 text-[#0b5ed7] shrink-0" />
                          ) : (
                            <ChevronRight className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                          )}
                          <span>Sales revenue</span>
                        </span>
                      </td>
                      <td className="py-2.5 px-4 text-right tabular-nums text-[#0f2544]">
                        {formatAmount(salesTotalNum)}
                      </td>
                    </tr>
                    {expandedSections.sales &&
                      sectionDetailsMap.sales.items.map((l) => (
                        <tr
                          key={`sal-${l.ledger_id || l.ledger_name}`}
                          onClick={() => openLedgerStatement(l)}
                          className="cursor-pointer bg-[#f8fbff] hover:bg-[#eef6ff] text-[#334e6f]"
                        >
                          <td className="py-2 pl-9 pr-4 text-[13px]">{l.ledger_name}</td>
                          <td className="py-2 px-4 text-right tabular-nums text-[13px]">
                            {formatAmount(l.amount)}
                          </td>
                        </tr>
                      ))}

                    {/* Cost of Goods Sold / Direct Costs */}
                    <tr
                      onClick={() => {
                        setSelectedSectionKey('direct_costs');
                        toggleSectionExpand('direct_costs');
                      }}
                      className={`cursor-pointer transition ${
                        selectedSectionKey === 'direct_costs' ? 'tectum-row-selected font-semibold' : 'hover:bg-[#f6faff]'
                      }`}
                    >
                      <td className="py-2.5 px-4 text-[#0f2544]">
                        <span className="inline-flex items-center gap-1.5">
                          {expandedSections.direct_costs ? (
                            <ChevronDown className="w-3.5 h-3.5 text-[#0b5ed7] shrink-0" />
                          ) : (
                            <ChevronRight className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                          )}
                          <span>Cost of goods sold</span>
                        </span>
                      </td>
                      <td className="py-2.5 px-4 text-right tabular-nums text-[#0f2544]">
                        {formatAmount(cogsNetNum)}
                      </td>
                    </tr>
                    {expandedSections.direct_costs &&
                      sectionDetailsMap.direct_costs.items.map((l) => {
                        const isRealLedger = !['op-stock', 'cl-stock'].includes(String(l.ledger_id));
                        return (
                          <tr
                            key={`dc-${l.ledger_id || l.ledger_name}`}
                            onClick={() => isRealLedger && openLedgerStatement(l)}
                            className={`bg-[#f8fbff] text-[#334e6f] ${
                              isRealLedger ? 'cursor-pointer hover:bg-[#eef6ff]' : ''
                            }`}
                          >
                            <td className="py-2 pl-9 pr-4 text-[13px]">{l.ledger_name}</td>
                            <td className="py-2 px-4 text-right tabular-nums text-[13px]">
                              {formatAmount(l.amount)}
                            </td>
                          </tr>
                        );
                      })}

                    {/* Gross Profit / Gross Loss Subtotal */}
                    <tr
                      className={
                        grossProfitNum >= 0
                          ? 'bg-[#e6f1fe] font-bold text-[#0f2544]'
                          : 'bg-rose-50 font-bold text-rose-800'
                      }
                    >
                      <td className="py-2.5 px-4">
                        {grossProfitNum >= 0 ? 'Gross profit' : 'Gross loss'}
                      </td>
                      <td className="py-2.5 px-4 text-right tabular-nums">
                        {formatAmount(grossProfitNum)}
                      </td>
                    </tr>

                    {/* Indirect Incomes (when present) */}
                    {(indirectIncNum !== 0 || (pl?.credit?.indirect_incomes?.ledgers?.length || 0) > 0) && (
                      <>
                        <tr
                          onClick={() => {
                            setSelectedSectionKey('indirect_incomes');
                            toggleSectionExpand('indirect_incomes');
                          }}
                          className={`cursor-pointer transition font-semibold ${
                            selectedSectionKey === 'indirect_incomes'
                              ? 'tectum-row-selected'
                              : 'hover:bg-[#f6faff]'
                          }`}
                        >
                          <td className="py-2.5 px-4 text-[#0f2544]">
                            <span className="inline-flex items-center gap-1.5">
                              {expandedSections.indirect_incomes ? (
                                <ChevronDown className="w-3.5 h-3.5 text-[#0b5ed7] shrink-0" />
                              ) : (
                                <ChevronRight className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                              )}
                              <span>Indirect incomes</span>
                            </span>
                          </td>
                          <td className="py-2.5 px-4 text-right tabular-nums text-[#0f2544]">
                            {formatAmount(indirectIncNum)}
                          </td>
                        </tr>
                        {expandedSections.indirect_incomes &&
                          (pl?.credit?.indirect_incomes?.ledgers || []).map((l) => (
                            <tr
                              key={`ii-${l.ledger_id}`}
                              onClick={() => openLedgerStatement(l)}
                              className="cursor-pointer bg-[#f8fbff] hover:bg-[#eef6ff] text-[#334e6f]"
                            >
                              <td className="py-2 pl-9 pr-4 text-[13px]">{l.ledger_name}</td>
                              <td className="py-2 px-4 text-right tabular-nums text-[13px]">
                                {formatAmount(l.amount)}
                              </td>
                            </tr>
                          ))}
                      </>
                    )}

                    {/* Operating Expenses (Indirect Expenses) */}
                    <tr
                      onClick={() => {
                        setSelectedSectionKey('indirect_expenses');
                        toggleSectionExpand('indirect_expenses');
                      }}
                      className={`cursor-pointer transition font-semibold ${
                        selectedSectionKey === 'indirect_expenses'
                          ? 'tectum-row-selected'
                          : 'hover:bg-[#f6faff]'
                      }`}
                    >
                      <td className="py-2.5 px-4 text-[#0f2544]">
                        <span className="inline-flex items-center gap-1.5">
                          {expandedSections.indirect_expenses ? (
                            <ChevronDown className="w-3.5 h-3.5 text-[#0b5ed7] shrink-0" />
                          ) : (
                            <ChevronRight className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                          )}
                          <span>Operating expenses</span>
                        </span>
                      </td>
                      <td className="py-2.5 px-4 text-right tabular-nums text-[#0f2544]">
                        {formatAmount(indirectExpNum)}
                      </td>
                    </tr>

                    {expandedSections.indirect_expenses &&
                      ((pl?.debit?.indirect_expenses?.ledgers || []).length === 0 ? (
                        <tr>
                          <td colSpan={2} className="py-2.5 pl-9 pr-4 text-xs text-slate-400 italic">
                            No operating / indirect expenses recorded in this period.
                          </td>
                        </tr>
                      ) : (
                        (pl?.debit?.indirect_expenses?.ledgers || []).map((l) => (
                          <tr
                            key={`ie-${l.ledger_id}`}
                            onClick={() => openLedgerStatement(l)}
                            className="cursor-pointer bg-[#f8fbff] hover:bg-[#eef6ff] text-[#334e6f]"
                          >
                            <td className="py-2 pl-9 pr-4 text-[13px]">{l.ledger_name}</td>
                            <td className="py-2 px-4 text-right tabular-nums text-[13px]">
                              {formatAmount(l.amount)}
                            </td>
                          </tr>
                        ))
                      ))}

                    {/* Net Profit / Net Loss */}
                    <tr
                      className={
                        netProfitNum >= 0
                          ? 'bg-[#dfeeff] font-bold text-[#0f2544] text-[15px]'
                          : 'bg-rose-100/80 font-bold text-rose-900 text-[15px]'
                      }
                    >
                      <td className="py-3 px-4">
                        {netProfitNum >= 0 ? 'Net profit' : 'Net loss'}
                      </td>
                      <td className="py-3 px-4 text-right tabular-nums">
                        {formatAmount(netProfitNum)}
                      </td>
                    </tr>
                  </>
                )}
              </tbody>
            </table>
          </div>
        </div>

        {/* Right Panel: Selected Group Breakdown */}
        <div className="lg:col-span-5 bg-white border border-[#d6e2f0] rounded-xl shadow-[0_2px_10px_rgba(15,37,68,0.03)] p-5 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-[18px] font-bold text-[#0f2544]">{activeBreakdown.title}</h2>
            <span className="text-[11px] font-medium text-slate-400">
              {activeBreakdown.items.length} {activeBreakdown.items.length === 1 ? 'item' : 'items'}
            </span>
          </div>

          {activeBreakdown.items.length === 0 ? (
            <div className="py-8 text-center text-xs text-slate-400 border border-dashed border-[#dce7f4] rounded-lg">
              No ledger entries in {activeBreakdown.title.toLowerCase()} for this period.
            </div>
          ) : (
            <div className="divide-y divide-[#edf3fa]">
              {activeBreakdown.items.map((item, idx) => {
                const color = BAR_COLORS[idx % BAR_COLORS.length];
                const barWidth = Math.max(6, (Math.abs(item.amount || 0) / maxItemAbs) * 100);
                const isRealLedger = !['op-stock', 'cl-stock'].includes(String(item.ledger_id));
                return (
                  <button
                    key={item.ledger_id || item.ledger_name}
                    type="button"
                    disabled={!isRealLedger}
                    onClick={() => isRealLedger && openLedgerStatement(item)}
                    className={`w-full text-left py-3 space-y-2 transition ${
                      isRealLedger ? 'cursor-pointer hover:bg-[#f8fbff] rounded-lg px-1 -mx-1' : ''
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 text-[13.5px]">
                      <span className="flex items-center gap-2 min-w-0">
                        <span
                          className="w-3 h-3 rounded-xs shrink-0"
                          style={{ backgroundColor: color }}
                        />
                        <span className="font-medium text-[#0f2544] truncate">{item.ledger_name}</span>
                      </span>
                      <span className="font-semibold text-[#0f2544] tabular-nums shrink-0">
                        {formatAmount(item.amount)}
                      </span>
                    </div>
                    <div className="h-2.5 w-full rounded-full bg-[#e6f1fe] overflow-hidden">
                      <div
                        className="h-full rounded-full transition-all"
                        style={{ width: `${barWidth}%`, backgroundColor: color }}
                      />
                    </div>
                  </button>
                );
              })}
            </div>
          )}

          {(outputGstNum > 0 || inputGstNum > 0) && (
            <div className="pt-3 border-t border-[#edf3fa] text-xs text-[#5e7491] flex flex-wrap items-center justify-between gap-2">
              <span>Duties &amp; Taxes (Excluded from P&amp;L)</span>
              <span className="tabular-nums font-medium text-[#0f2544]">
                Output GST: {formatINR(outputGstNum)} · Input GST: {formatINR(inputGstNum)}
              </span>
            </div>
          )}
        </div>
      </div>

      <TectumFooter
        hints={[
          { keys: ['↑', '↓'], label: 'Select row' },
          { keys: ['Enter', '→'], label: 'Expand / Collapse' },
          { keys: ['PgUp/PgDn'], label: 'Scroll page' },
          { keys: ['Shift+E'], label: 'Export' },
          { keys: ['Shift+D'], label: 'Change date range' },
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

export default ProfitAndLoss;
