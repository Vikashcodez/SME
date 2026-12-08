import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { useFinancialYear } from '../../context/FinancialYearContext';
import {
  accounting as accountingApi,
  sales as salesApi,
  purchases as purchaseApi,
  parties as partiesApi,
  employees as employeesApi
} from '../../services/api';
import CrmModal from '../CrmModal';
import toast from 'react-hot-toast';
import {
  TrendingUp,
  TrendingDown,
  Wallet,
  Receipt,
  BookOpen,
  CalendarRange,
  RefreshCw,
  Plus,
  Lock,
  Settings,
  Scale,
  ArrowRight,
  Users,
  FileText,
  Landmark,
  Eye,
  Search,
  CheckCircle2,
  Building2,
  FileSpreadsheet
} from 'lucide-react';

const formatINR = (val) => {
  const num = Number(val || 0);
  return `₹${num.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
};

const formatCompactINR = (val) => {
  const num = Number(val || 0);
  const abs = Math.abs(num);
  if (abs >= 10000000) return `₹${(num / 10000000).toFixed(2)} Cr`;
  if (abs >= 100000) return `₹${(num / 100000).toFixed(2)} L`;
  return `₹${num.toLocaleString('en-IN', { maximumFractionDigits: 0 })}`;
};

const FinanceWorkspaceDashboard = ({ mode = 'branch', fySectionTitle = 'Financial Year Configuration' }) => {
  const { user } = useAuth();
  const navigate = useNavigate();
  const { financialYears, activeFY, switchFinancialYear, refreshFinancialYears } = useFinancialYear();

  const companyId = user?.company_id;
  const branchId = mode === 'branch' ? user?.branch_id : undefined;
  const prefix = mode === 'branch' ? '/branch' : '';

  const [loading, setLoading] = useState(true);
  const [pnlData, setPnlData] = useState(null);
  const [monthlySummary, setMonthlySummary] = useState({ months: [], pnl_overview: null });
  const [vouchers, setVouchers] = useState([]);
  const [ledgers, setLedgers] = useState([]);
  const [salesInvoices, setSalesInvoices] = useState([]);
  const [purchaseInvoices, setPurchaseInvoices] = useState([]);
  const [partiesList, setPartiesList] = useState([]);
  const [staffList, setStaffList] = useState([]);

  // Smart-View Table state
  const [activeTab, setActiveTab] = useState('vouchers'); // 'vouchers' | 'receivables' | 'payables' | 'staff'
  const [tableSearch, setTableSearch] = useState('');

  // Modals
  const [quickVoucher, setQuickVoucher] = useState(null);
  const [loadingVoucher, setLoadingVoucher] = useState(false);
  const [showQuickFyModal, setShowQuickFyModal] = useState(false);

  const curYr = new Date().getFullYear();
  const nextFyStartYr = (new Date().getMonth() >= 3 ? curYr : curYr - 1) + 1;
  const [quickFyForm, setQuickFyForm] = useState({
    year_label: `FY ${nextFyStartYr}-${nextFyStartYr + 1}`,
    start_date: `${nextFyStartYr}-04-01`,
    end_date: `${nextFyStartYr + 1}-03-31`,
    books_beginning_from: `${nextFyStartYr}-04-01`,
    set_as_current: true
  });
  const [savingQuickFy, setSavingQuickFy] = useState(false);

  const fyRange = useMemo(() => {
    if (activeFY?.start_date && activeFY?.end_date) {
      return { fromDate: activeFY.start_date, toDate: activeFY.end_date };
    }
    const y = new Date().getMonth() >= 3 ? curYr : curYr - 1;
    return { fromDate: `${y}-04-01`, toDate: `${y + 1}-03-31` };
  }, [activeFY, curYr]);

  const loadWorkspaceData = useCallback(async (showSpinner = true) => {
    if (!companyId) return;
    if (showSpinner) setLoading(true);
    try {
      const [pnlRes, monthlyRes, daybookRes, ledgerRes, salesRes, purchaseRes, partyRes, staffRes] =
        await Promise.allSettled([
          accountingApi.getProfitAndLoss({
            company_id: companyId,
            from_date: fyRange.fromDate,
            to_date: fyRange.toDate
          }),
          accountingApi.getDayBookMonthlySummary({
            company_id: companyId,
            financial_year_id: activeFY?.financial_year_id || undefined
          }),
          accountingApi.getDayBook({
            company_id: companyId,
            financial_year_id: activeFY?.financial_year_id || undefined,
            from_date: fyRange.fromDate,
            to_date: fyRange.toDate
          }),
          accountingApi.getLedgers({ company_id: companyId }),
          salesApi.getInvoices({ company_id: companyId }),
          purchaseApi.getInvoices({ company_id: companyId }),
          partiesApi.getAll({ company_id: companyId }),
          employeesApi.getAll({ company_id: companyId, ...(branchId ? { branch_id: branchId } : {}) })
        ]);

      if (pnlRes.status === 'fulfilled') setPnlData(pnlRes.value.data?.data || null);
      if (monthlyRes.status === 'fulfilled') {
        setMonthlySummary(monthlyRes.value.data?.data || { months: [], pnl_overview: null });
      }
      if (daybookRes.status === 'fulfilled') setVouchers(daybookRes.value.data?.data?.vouchers || []);
      if (ledgerRes.status === 'fulfilled') setLedgers(ledgerRes.value.data?.data || []);
      if (salesRes.status === 'fulfilled') setSalesInvoices(salesRes.value.data?.data || []);
      if (purchaseRes.status === 'fulfilled') setPurchaseInvoices(purchaseRes.value.data?.data || []);
      if (partyRes.status === 'fulfilled') setPartiesList(partyRes.value.data?.data || []);
      if (staffRes.status === 'fulfilled') setStaffList(staffRes.value.data?.data || []);
    } catch (err) {
      console.error('Dashboard load error:', err);
    } finally {
      setLoading(false);
    }
  }, [companyId, branchId, activeFY?.financial_year_id, fyRange.fromDate, fyRange.toDate]);

  useEffect(() => {
    loadWorkspaceData();
  }, [loadWorkspaceData]);

  // Derived Real Finance Metrics
  const financeMetrics = useMemo(() => {
    const netSales = parseFloat(pnlData?.trading_account?.credit?.sales?.total || 0);
    const purchasesTotal = parseFloat(pnlData?.trading_account?.debit?.purchases?.total || 0);
    const netProfit = parseFloat(pnlData?.profit_and_loss?.net_profit || 0);
    const outputGst = parseFloat(pnlData?.tax_summary?.output_gst_collected || 0);
    const marginPct = netSales > 0 ? ((netProfit / netSales) * 100).toFixed(1) : '0.0';

    const cashAndBankLedgers = ledgers.filter((l) => {
      const g = `${l.group_code || ''} ${l.group_name || ''}`.toLowerCase();
      return g.includes('cash') || g.includes('bank');
    });
    const cashBankBalance = cashAndBankLedgers.reduce((sum, l) => {
      const bal = parseFloat(l.current_balance || l.closing_balance || l.opening_balance || 0);
      return sum + (l.current_balance_type === 'CR' || l.closing_balance_type === 'CR' ? -bal : bal);
    }, 0);

    const unpaidSales = salesInvoices.filter((inv) => inv.payment_status !== 'PAID');
    const receivablesDue = unpaidSales.reduce(
      (sum, inv) => sum + parseFloat(inv.outstanding_amount ?? inv.balance_due ?? inv.total_amount ?? 0),
      0
    );

    const unpaidPurchases = purchaseInvoices.filter((inv) => inv.payment_status !== 'PAID');
    const payablesDue = unpaidPurchases.reduce(
      (sum, inv) => sum + parseFloat(inv.outstanding_amount ?? inv.balance_due ?? inv.total_amount ?? 0),
      0
    );

    return {
      netSales,
      purchasesTotal,
      netProfit,
      outputGst,
      marginPct,
      cashBankBalance,
      receivablesDue,
      unpaidSalesCount: unpaidSales.length,
      payablesDue,
      unpaidPurchasesCount: unpaidPurchases.length
    };
  }, [pnlData, ledgers, salesInvoices, purchaseInvoices]);

  const monthsChartData = useMemo(() => {
    const raw = monthlySummary?.months || [];
    const maxVal = Math.max(
      1,
      ...raw.map((m) => Math.max(parseFloat(m.income || 0), parseFloat(m.expense || 0)))
    );
    return raw.map((m) => ({
      ...m,
      incomeNum: parseFloat(m.income || 0),
      expenseNum: parseFloat(m.expense || 0),
      netNum: parseFloat(m.net_profit || 0),
      incomePct: Math.min(100, (parseFloat(m.income || 0) / maxVal) * 100),
      expensePct: Math.min(100, (parseFloat(m.expense || 0) / maxVal) * 100)
    }));
  }, [monthlySummary]);

  const openVoucherQuickView = async (v) => {
    try {
      setLoadingVoucher(true);
      setQuickVoucher({ ...v, lines: v.lines || [] });
      const res = await accountingApi.getVoucherById(v.voucher_id);
      if (res.data?.data) setQuickVoucher(res.data.data);
    } catch {
      toast.error('Unable to load voucher lines');
    } finally {
      setLoadingVoucher(false);
    }
  };

  const filteredVouchers = useMemo(() => {
    const q = tableSearch.trim().toLowerCase();
    return vouchers
      .filter(
        (v) =>
          !q ||
          String(v.voucher_number || '').toLowerCase().includes(q) ||
          String(v.voucher_type_name || v.voucher_type_code || '').toLowerCase().includes(q) ||
          String(v.narration || '').toLowerCase().includes(q)
      )
      .slice(0, 12);
  }, [vouchers, tableSearch]);

  const filteredReceivables = useMemo(() => {
    const q = tableSearch.trim().toLowerCase();
    return salesInvoices
      .filter(
        (inv) =>
          !q ||
          String(inv.invoice_number || '').toLowerCase().includes(q) ||
          String(inv.customer_name || inv.party_name || '').toLowerCase().includes(q)
      )
      .slice(0, 12);
  }, [salesInvoices, tableSearch]);

  const filteredPayables = useMemo(() => {
    const q = tableSearch.trim().toLowerCase();
    return purchaseInvoices
      .filter(
        (inv) =>
          !q ||
          String(inv.supplier_invoice_number || '').toLowerCase().includes(q) ||
          String(inv.vendor_trade_name || '').toLowerCase().includes(q)
      )
      .slice(0, 12);
  }, [purchaseInvoices, tableSearch]);

  const filteredStaff = useMemo(() => {
    const q = tableSearch.trim().toLowerCase();
    return staffList
      .filter(
        (emp) =>
          !q ||
          `${emp.first_name || ''} ${emp.last_name || ''}`.toLowerCase().includes(q) ||
          String(emp.employee_code || '').toLowerCase().includes(q) ||
          String(emp.role || '').toLowerCase().includes(q) ||
          String(emp.department || '').toLowerCase().includes(q)
      )
      .slice(0, 12);
  }, [staffList, tableSearch]);

  const tallyShortcuts = [
    { key: 'F9', title: 'Purchase / GRN Inward', sub: 'Stock receipt & bill posting', path: `${prefix}/voucher-entry?mode=PURCHASE_INWARD` },
    { key: 'F8', title: 'Sales Invoice Outward', sub: 'GST billing & auto collection', path: `${prefix}/voucher-entry?mode=SALES_OUTWARD` },
    { key: 'F6', title: 'Receipt & Settlement', sub: 'Customer dues against bill', path: `${prefix}/voucher-entry?mode=RECEIPT` },
    { key: 'F5', title: 'Vendor Bill Payment', sub: 'Payables & bank disbursement', path: `${prefix}/voucher-entry?mode=PAYMENT` },
    { key: 'P', title: 'Profit & Loss Statement', sub: 'Trading & Net Margin account', path: `${prefix}/profit-and-loss` },
    { key: 'T', title: 'Trial Balance & B/S', sub: 'Audit closing & ledger proof', path: `${prefix}/trial-balance` }
  ];

  return (
    <div className="p-3 sm:p-4 max-w-[1600px] mx-auto space-y-3">
      {/* 1. Compact LeadSquared + Tally Control Bar */}
      <div className="crm-card px-4 py-2.5 flex flex-col xl:flex-row xl:items-center justify-between gap-2.5">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-8 h-8 rounded-lg bg-[#f0f7ff] border border-[#bae6fd] text-[#0284c7] flex items-center justify-center shrink-0">
            <Landmark className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <h1 className="text-sm sm:text-base font-bold text-slate-900 tracking-tight truncate">
                {user?.company_name || 'SME Finance'} · Financial Command Center
              </h1>
              <span className="hidden sm:inline-flex items-center px-2 py-0.5 rounded bg-[#f0f7ff] border border-[#bae6fd] text-[#0369a1] text-[10.5px] font-semibold">
                {fySectionTitle}
              </span>
              {activeFY && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#f0f7ff] border border-[#bae6fd] text-[#0369a1] text-[10.5px] font-bold">
                  <CalendarRange className="w-3 h-3" />
                  {activeFY.year_label}
                </span>
              )}
              {activeFY?.is_closed && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-rose-50 border border-rose-200 text-rose-700 text-[10.5px] font-bold">
                  <Lock className="w-3 h-3" /> Closed
                </span>
              )}
            </div>
            <p className="text-[11px] text-slate-500 truncate">
              Books Period: {fyRange.fromDate} to {fyRange.toDate} · {vouchers.length} vouchers · {ledgers.length} ledgers · {partiesList.length} parties
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 shrink-0">
          {financialYears.length > 0 && activeFY && (
            <div className="flex items-center gap-1.5 bg-[#f0f7ff] border border-[#bae6fd] rounded-md px-2 h-8 text-xs">
              <span className="text-[10.5px] font-bold text-[#0369a1]">Period:</span>
              <select
                value={String(activeFY.financial_year_id)}
                onChange={(e) => switchFinancialYear(e.target.value, true)}
                className="bg-transparent font-bold text-slate-900 text-xs focus:outline-none cursor-pointer"
              >
                {financialYears.map((fy) => (
                  <option key={fy.financial_year_id} value={fy.financial_year_id}>
                    {fy.year_label}
                  </option>
                ))}
              </select>
            </div>
          )}

          <button
            type="button"
            onClick={() => setShowQuickFyModal(true)}
            className="btn-secondary h-8 px-2.5 text-xs"
          >
            <Plus className="w-3.5 h-3.5 text-[#0284c7]" />
            <span>Define FY</span>
          </button>

          <button
            type="button"
            onClick={() => navigate(`${prefix}/financial-year`)}
            className="btn-secondary h-8 px-2.5 text-xs"
          >
            <Settings className="w-3.5 h-3.5 text-slate-500" />
            <span>FY Locks</span>
          </button>

          <button
            type="button"
            onClick={() => navigate(`${prefix}/day-book`)}
            className="btn-secondary h-8 px-2.5 text-xs bg-[#f0f7ff] border-[#bae6fd] text-[#0369a1]"
          >
            <BookOpen className="w-3.5 h-3.5" />
            <span>Day Book</span>
          </button>

          <button
            type="button"
            onClick={() => navigate(`${prefix}/voucher-entry`)}
            className="btn-primary h-8 px-3 text-xs"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Tally Voucher</span>
          </button>

          <button
            type="button"
            onClick={() => loadWorkspaceData(true)}
            className="w-8 h-8 rounded-md border border-slate-200 bg-white hover:bg-[#f0f7ff] text-slate-600 hover:text-[#0284c7] flex items-center justify-center transition"
            title="Refresh live data"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin text-[#0284c7]' : ''}`} />
          </button>
        </div>
      </div>

      {/* 2. 4-Column Live Finance KPI Strip (No Dummy Data) */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div
          onClick={() => navigate(`${prefix}/sales-invoices`)}
          className="crm-card px-3.5 py-3 hover:border-[#bae6fd] cursor-pointer transition"
        >
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="text-[10.5px] font-bold uppercase tracking-wider text-slate-400">
                Sales Revenue (Ex-Tax)
              </div>
              <div className="text-lg font-bold text-slate-900 mt-1 leading-none tabular-nums">
                {formatINR(financeMetrics.netSales)}
              </div>
              <div className="text-[11px] text-slate-500 mt-1.5 flex items-center justify-between gap-2">
                <span>Output GST: {formatCompactINR(financeMetrics.outputGst)}</span>
              </div>
            </div>
            <div className="w-8 h-8 rounded-md bg-[#f0f7ff] border border-[#bae6fd] text-[#0284c7] flex items-center justify-center shrink-0">
              <Receipt className="w-4 h-4" />
            </div>
          </div>
        </div>

        <div
          onClick={() => navigate(`${prefix}/purchase-invoices`)}
          className="crm-card px-3.5 py-3 hover:border-[#bae6fd] cursor-pointer transition"
        >
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="text-[10.5px] font-bold uppercase tracking-wider text-slate-400">
                Purchases & Direct Cost
              </div>
              <div className="text-lg font-bold text-slate-900 mt-1 leading-none tabular-nums">
                {formatINR(financeMetrics.purchasesTotal)}
              </div>
              <div className="text-[11px] text-slate-500 mt-1.5">
                Payables Due: <span className="font-semibold text-amber-700">{formatCompactINR(financeMetrics.payablesDue)}</span> ({financeMetrics.unpaidPurchasesCount} bills)
              </div>
            </div>
            <div className="w-8 h-8 rounded-md bg-[#f0f7ff] border border-[#bae6fd] text-[#0284c7] flex items-center justify-center shrink-0">
              <FileText className="w-4 h-4" />
            </div>
          </div>
        </div>

        <div
          onClick={() => navigate(`${prefix}/profit-and-loss`)}
          className="crm-card px-3.5 py-3 hover:border-[#bae6fd] cursor-pointer transition"
        >
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="text-[10.5px] font-bold uppercase tracking-wider text-slate-400">
                Net Profit / (Loss)
              </div>
              <div
                className={`text-lg font-bold mt-1 leading-none tabular-nums ${
                  financeMetrics.netProfit >= 0 ? 'text-emerald-700' : 'text-rose-700'
                }`}
              >
                {formatINR(financeMetrics.netProfit)}
              </div>
              <div className="text-[11px] text-slate-500 mt-1.5">
                Net Margin: <span className="font-semibold text-slate-700">{financeMetrics.marginPct}%</span> on Ex-Tax Sales
              </div>
            </div>
            <div
              className={`w-8 h-8 rounded-md border flex items-center justify-center shrink-0 ${
                financeMetrics.netProfit >= 0
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-600'
                  : 'bg-rose-50 border-rose-200 text-rose-600'
              }`}
            >
              {financeMetrics.netProfit >= 0 ? (
                <TrendingUp className="w-4 h-4" />
              ) : (
                <TrendingDown className="w-4 h-4" />
              )}
            </div>
          </div>
        </div>

        <div
          onClick={() => navigate(`${prefix}/ledger-management`)}
          className="crm-card px-3.5 py-3 hover:border-[#bae6fd] cursor-pointer transition"
        >
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="text-[10.5px] font-bold uppercase tracking-wider text-slate-400">
                Cash & Bank / AR Due
              </div>
              <div className="text-lg font-bold text-slate-900 mt-1 leading-none tabular-nums">
                {formatINR(financeMetrics.cashBankBalance)}
              </div>
              <div className="text-[11px] text-slate-500 mt-1.5">
                Receivables: <span className="font-semibold text-[#0284c7]">{formatCompactINR(financeMetrics.receivablesDue)}</span> ({financeMetrics.unpaidSalesCount} open)
              </div>
            </div>
            <div className="w-8 h-8 rounded-md bg-[#f0f7ff] border border-[#bae6fd] text-[#0284c7] flex items-center justify-center shrink-0">
              <Wallet className="w-4 h-4" />
            </div>
          </div>
        </div>
      </div>

      {/* 3. Main Analytical Grid: Live 12-Month FY Income vs Expense + Tally Gateway */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-3">
        {/* Left 8 Cols: Monthly P&L Chart from Real Day Book Monthly Summary */}
        <div className="lg:col-span-8 crm-card p-3.5 flex flex-col justify-between">
          <div className="flex items-center justify-between gap-2 mb-2.5">
            <div>
              <h2 className="text-xs sm:text-sm font-bold text-slate-900">
                Monthly Financial Overview ({activeFY?.year_label || 'Active FY'})
              </h2>
              <p className="text-[11px] text-slate-500">
                Live Income vs Expense distribution across FY months · Click any month to inspect vouchers
              </p>
            </div>
            <div className="flex items-center gap-3 text-[11px] font-medium text-slate-600 shrink-0">
              <span className="inline-flex items-center gap-1">
                <span className="w-2.5 h-2.5 rounded-xs bg-[#0284c7]" /> Income
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="w-2.5 h-2.5 rounded-xs bg-[#bae6fd] border border-[#7dd3fc]" /> Expense
              </span>
            </div>
          </div>

          {monthsChartData.length === 0 ? (
            <div className="h-36 flex flex-col items-center justify-center bg-[#f8fafd] rounded-md border border-dashed border-slate-200 text-xs text-slate-500">
              <p>No monthly accounting summary available for this Financial Year yet.</p>
              <button
                type="button"
                onClick={() => navigate(`${prefix}/voucher-entry`)}
                className="mt-2 text-[#0284c7] font-semibold hover:underline"
              >
                Post first Tally voucher →
              </button>
            </div>
          ) : (
            <div className="h-36 flex items-end justify-between gap-1.5 pt-4 pb-1 px-2 border-b border-slate-100">
              {monthsChartData.map((m) => (
                <button
                  key={m.month_key || m.month_label}
                  type="button"
                  onClick={() =>
                    navigate(
                      `${prefix}/day-book?fy=${activeFY?.financial_year_id || ''}&from=${m.start_date}&to=${m.end_date}&month=${encodeURIComponent(
                        m.month_label
                      )}`
                    )
                  }
                  className="flex-1 flex flex-col items-center gap-1 h-full justify-end group relative cursor-pointer"
                  title={`${m.month_label}: Income ${formatINR(m.incomeNum)} | Expense ${formatINR(m.expenseNum)}`}
                >
                  <div className="w-full max-w-[32px] h-full flex items-end justify-center gap-0.5">
                    <div
                      style={{ height: `${Math.max(m.incomePct, m.incomeNum > 0 ? 6 : 2)}%` }}
                      className="w-1/2 bg-[#0284c7] group-hover:bg-[#0369a1] rounded-t-xs transition-all"
                    />
                    <div
                      style={{ height: `${Math.max(m.expensePct, m.expenseNum > 0 ? 6 : 2)}%` }}
                      className="w-1/2 bg-[#bae6fd] group-hover:bg-[#7dd3fc] rounded-t-xs transition-all"
                    />
                  </div>
                  <span className="text-[10px] font-medium text-slate-500 group-hover:text-[#0284c7] truncate max-w-full">
                    {String(m.short_label || m.month_label || '').split(' ')[0]}
                  </span>
                </button>
              ))}
            </div>
          )}

          {/* Compact Tally Overview Strip */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-2.5 text-xs">
            <div className="px-2.5 py-1.5 rounded bg-[#f8fafd] border border-slate-100">
              <span className="text-[10px] text-slate-400 uppercase font-bold block">FY Vouchers</span>
              <span className="font-bold text-slate-900 tabular-nums">{vouchers.length} Posted</span>
            </div>
            <div className="px-2.5 py-1.5 rounded bg-[#f8fafd] border border-slate-100">
              <span className="text-[10px] text-slate-400 uppercase font-bold block">Active Parties</span>
              <span className="font-bold text-slate-900 tabular-nums">{partiesList.length} Accounts</span>
            </div>
            <div className="px-2.5 py-1.5 rounded bg-[#f8fafd] border border-slate-100">
              <span className="text-[10px] text-slate-400 uppercase font-bold block">Chart of Ledgers</span>
              <span className="font-bold text-slate-900 tabular-nums">{ledgers.length} Ledgers</span>
            </div>
            <div className="px-2.5 py-1.5 rounded bg-[#f8fafd] border border-slate-100">
              <span className="text-[10px] text-slate-400 uppercase font-bold block">Registered Staff</span>
              <span className="font-bold text-slate-900 tabular-nums">{staffList.length} Members</span>
            </div>
          </div>
        </div>

        {/* Right 4 Cols: Tally Gateway Quick Navigation */}
        <div className="lg:col-span-4 crm-card overflow-hidden flex flex-col">
          <div className="px-3.5 py-2.5 bg-[#f0f7ff] border-b border-[#dbeafe] flex items-center justify-between">
            <span className="text-xs font-bold text-[#0369a1] uppercase tracking-wider">
              Gateway of Tally · Quick Actions
            </span>
            <button
              type="button"
              onClick={() => navigate(`${prefix}/data-import-export`)}
              className="text-[11px] font-semibold text-[#0284c7] hover:underline flex items-center gap-1"
            >
              <FileSpreadsheet className="w-3 h-3" />
              Excel Hub
            </button>
          </div>
          <div className="divide-y divide-slate-100 flex-1">
            {tallyShortcuts.map((item) => (
              <button
                key={item.title}
                type="button"
                onClick={() => navigate(item.path)}
                className="w-full px-3.5 py-2 text-left hover:bg-[#f8fbff] flex items-center justify-between gap-2.5 transition group"
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <span className="min-w-[34px] px-1.5 py-0.5 rounded bg-[#f0f7ff] border border-[#bae6fd] text-[#0369a1] font-mono text-[10px] font-bold text-center shrink-0">
                    {item.key}
                  </span>
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-slate-800 group-hover:text-[#0284c7] truncate">
                      {item.title}
                    </div>
                    <div className="text-[10.5px] text-slate-400 truncate">{item.sub}</div>
                  </div>
                </div>
                <ArrowRight className="w-3.5 h-3.5 text-slate-300 group-hover:text-[#0284c7] shrink-0" />
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* 4. Smart-View Financial & Operations Register Tabs (100% Real Data) */}
      <div className="crm-card overflow-hidden">
        <div className="px-3.5 py-2.5 border-b border-slate-200 flex flex-col md:flex-row md:items-center justify-between gap-2.5 bg-white">
          <div className="flex items-center gap-1 flex-wrap">
            {[
              { id: 'vouchers', label: `Recent Vouchers (${vouchers.length})` },
              { id: 'receivables', label: `Sales Invoices (${salesInvoices.length})` },
              { id: 'payables', label: `Purchase Bills (${purchaseInvoices.length})` },
              { id: 'staff', label: `Staff Roster (${staffList.length})` }
            ].map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={`px-3 py-1.5 rounded-md text-xs font-semibold transition ${
                  activeTab === tab.id
                    ? 'bg-[#e0f2fe] text-[#0369a1] border border-[#bae6fd]'
                    : 'text-slate-600 hover:bg-slate-50 border border-transparent'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-2">
            <div className="relative w-full sm:w-56">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={tableSearch}
                onChange={(e) => setTableSearch(e.target.value)}
                placeholder="Filter current table..."
                className="w-full h-8 pl-8 pr-2.5 bg-[#f8fafd] border border-slate-200 rounded-md text-xs text-slate-800 focus:bg-white focus:border-[#0284c7] focus:outline-none"
              />
            </div>
            {mode === 'company' && (
              <button
                type="button"
                onClick={() => navigate('/branch')}
                className="btn-secondary h-8 px-2.5 text-xs shrink-0"
              >
                <Building2 className="w-3.5 h-3.5 text-[#0284c7]" />
                <span>Branches</span>
              </button>
            )}
          </div>
        </div>

        {/* Tab 1: Vouchers */}
        {activeTab === 'vouchers' && (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead className="crm-table-head">
                <tr>
                  <th className="py-2 px-3.5">Date</th>
                  <th className="py-2 px-3.5">Voucher No</th>
                  <th className="py-2 px-3.5">Type</th>
                  <th className="py-2 px-3.5">Narration / Particulars</th>
                  <th className="py-2 px-3.5 text-right">Debit (₹)</th>
                  <th className="py-2 px-3.5 text-right">Credit (₹)</th>
                  <th className="py-2 px-3.5 text-right">Quick View</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredVouchers.length === 0 ? (
                  <tr>
                    <td colSpan="7" className="py-8 text-center text-slate-400">
                      No vouchers posted in {activeFY?.year_label || 'this period'} yet.
                    </td>
                  </tr>
                ) : (
                  filteredVouchers.map((v) => (
                    <tr
                      key={v.voucher_id}
                      onClick={() => openVoucherQuickView(v)}
                      className="hover:bg-[#f8fbff] cursor-pointer transition"
                    >
                      <td className="py-2 px-3.5 text-slate-600 whitespace-nowrap">
                        {v.voucher_date ? new Date(v.voucher_date).toLocaleDateString('en-IN') : '—'}
                      </td>
                      <td className="py-2 px-3.5 font-mono font-semibold text-[#0369a1]">
                        {v.voucher_number}
                      </td>
                      <td className="py-2 px-3.5">
                        <span className="px-2 py-0.5 rounded bg-[#f0f7ff] border border-[#bae6fd] text-[#0369a1] text-[10.5px] font-semibold">
                          {v.voucher_type_name || v.voucher_type_code}
                        </span>
                      </td>
                      <td className="py-2 px-3.5 text-slate-700 max-w-md truncate">
                        {v.narration || '—'}
                      </td>
                      <td className="py-2 px-3.5 text-right font-mono text-slate-800">
                        {formatINR(v.total_debit)}
                      </td>
                      <td className="py-2 px-3.5 text-right font-mono text-slate-800">
                        {formatINR(v.total_credit)}
                      </td>
                      <td className="py-2 px-3.5 text-right">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            openVoucherQuickView(v);
                          }}
                          className="inline-flex items-center gap-1 px-2 py-1 rounded text-[11px] font-semibold text-[#0284c7] hover:bg-[#e0f2fe]"
                        >
                          <Eye className="w-3 h-3" /> Inspect
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        )}

        {/* Tab 2: Sales Receivables */}
        {activeTab === 'receivables' && (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead className="crm-table-head">
                <tr>
                  <th className="py-2 px-3.5">Invoice #</th>
                  <th className="py-2 px-3.5">Date</th>
                  <th className="py-2 px-3.5">Customer / Party</th>
                  <th className="py-2 px-3.5">Status</th>
                  <th className="py-2 px-3.5 text-right">Bill Total (₹)</th>
                  <th className="py-2 px-3.5 text-right">Balance Due (₹)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredReceivables.length === 0 ? (
                  <tr>
                    <td colSpan="6" className="py-8 text-center text-slate-400">
                      No sales invoices found.
                    </td>
                  </tr>
                ) : (
                  filteredReceivables.map((inv) => (
                    <tr
                      key={inv.sales_invoice_id}
                      onClick={() => navigate(`${prefix}/sales-invoices`)}
                      className="hover:bg-[#f8fbff] cursor-pointer transition"
                    >
                      <td className="py-2 px-3.5 font-mono font-semibold text-[#0369a1]">
                        {inv.invoice_number}
                      </td>
                      <td className="py-2 px-3.5 text-slate-600">
                        {inv.invoice_date ? new Date(inv.invoice_date).toLocaleDateString('en-IN') : '—'}
                      </td>
                      <td className="py-2 px-3.5 font-medium text-slate-800">
                        {inv.customer_name || inv.trade_name || 'Customer'}
                      </td>
                      <td className="py-2 px-3.5">
                        <span
                          className={`px-2 py-0.5 rounded text-[10.5px] font-semibold border ${
                            inv.payment_status === 'PAID'
                              ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                              : 'bg-amber-50 text-amber-700 border-amber-200'
                          }`}
                        >
                          {inv.payment_status || 'UNPAID'}
                        </span>
                      </td>
                      <td className="py-2 px-3.5 text-right font-mono">{formatINR(inv.total_amount)}</td>
                      <td className="py-2 px-3.5 text-right font-mono font-semibold text-slate-900">
                        {formatINR(inv.outstanding_amount ?? inv.balance_due ?? 0)}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        )}

        {/* Tab 3: Purchase Payables */}
        {activeTab === 'payables' && (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead className="crm-table-head">
                <tr>
                  <th className="py-2 px-3.5">Supplier Bill #</th>
                  <th className="py-2 px-3.5">Bill Date</th>
                  <th className="py-2 px-3.5">Vendor / Supplier</th>
                  <th className="py-2 px-3.5">Status</th>
                  <th className="py-2 px-3.5 text-right">Bill Total (₹)</th>
                  <th className="py-2 px-3.5 text-right">Due Amount (₹)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredPayables.length === 0 ? (
                  <tr>
                    <td colSpan="6" className="py-8 text-center text-slate-400">
                      No purchase bills found.
                    </td>
                  </tr>
                ) : (
                  filteredPayables.map((bill) => (
                    <tr
                      key={bill.purchase_invoice_id}
                      onClick={() => navigate(`${prefix}/purchase-invoices`)}
                      className="hover:bg-[#f8fbff] cursor-pointer transition"
                    >
                      <td className="py-2 px-3.5 font-mono font-semibold text-[#0369a1]">
                        {bill.supplier_invoice_number}
                      </td>
                      <td className="py-2 px-3.5 text-slate-600">
                        {bill.supplier_invoice_date
                          ? new Date(bill.supplier_invoice_date).toLocaleDateString('en-IN')
                          : '—'}
                      </td>
                      <td className="py-2 px-3.5 font-medium text-slate-800">
                        {bill.vendor_trade_name || 'Vendor'}
                      </td>
                      <td className="py-2 px-3.5">
                        <span
                          className={`px-2 py-0.5 rounded text-[10.5px] font-semibold border ${
                            bill.payment_status === 'PAID'
                              ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                              : 'bg-amber-50 text-amber-700 border-amber-200'
                          }`}
                        >
                          {bill.payment_status || 'UNPAID'}
                        </span>
                      </td>
                      <td className="py-2 px-3.5 text-right font-mono">{formatINR(bill.total_amount)}</td>
                      <td className="py-2 px-3.5 text-right font-mono font-semibold text-slate-900">
                        {formatINR(bill.outstanding_amount ?? bill.balance_due ?? 0)}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        )}

        {/* Tab 4: Live Staff Roster from Database */}
        {activeTab === 'staff' && (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead className="crm-table-head">
                <tr>
                  <th className="py-2 px-3.5">Employee</th>
                  <th className="py-2 px-3.5">Code</th>
                  <th className="py-2 px-3.5">Role / Designation</th>
                  <th className="py-2 px-3.5">Department</th>
                  <th className="py-2 px-3.5">Email</th>
                  <th className="py-2 px-3.5 text-right">Manage</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredStaff.length === 0 ? (
                  <tr>
                    <td colSpan="6" className="py-8 text-center text-slate-400">
                      No staff records found in database.{' '}
                      <button
                        type="button"
                        onClick={() => navigate(`${prefix}/employees`)}
                        className="text-[#0284c7] font-semibold hover:underline ml-1"
                      >
                        Open Staff Directory →
                      </button>
                    </td>
                  </tr>
                ) : (
                  filteredStaff.map((emp) => (
                    <tr key={emp.employee_id} className="hover:bg-[#f8fbff] transition">
                      <td className="py-2 px-3.5 font-semibold text-slate-900">
                        {emp.first_name} {emp.last_name || ''}
                      </td>
                      <td className="py-2 px-3.5 font-mono text-[#0369a1]">{emp.employee_code || '—'}</td>
                      <td className="py-2 px-3.5 text-slate-700">{emp.role || '—'}</td>
                      <td className="py-2 px-3.5 text-slate-600">{emp.department || '—'}</td>
                      <td className="py-2 px-3.5 text-slate-500">{emp.email || '—'}</td>
                      <td className="py-2 px-3.5 text-right">
                        <button
                          type="button"
                          onClick={() => navigate(`${prefix}/employees`)}
                          className="text-[11px] font-semibold text-[#0284c7] hover:underline"
                        >
                          Open Directory
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* LeadSquared Slide-Over Modal: Voucher Quick View */}
      <CrmModal
        isOpen={Boolean(quickVoucher)}
        onClose={() => setQuickVoucher(null)}
        slideOver
        size="lg"
        icon={BookOpen}
        title={quickVoucher ? `Voucher ${quickVoucher.voucher_number}` : 'Voucher Details'}
        subtitle={
          quickVoucher
            ? `${quickVoucher.voucher_type_name || quickVoucher.voucher_type_code} · ${
                quickVoucher.voucher_date ? new Date(quickVoucher.voucher_date).toLocaleDateString('en-IN') : ''
              }`
            : ''
        }
        badge={quickVoucher?.is_posted ? 'Posted' : 'Draft'}
        footer={
          <>
            <button
              type="button"
              onClick={() => {
                setQuickVoucher(null);
                navigate(`${prefix}/day-book`);
              }}
              className="btn-secondary"
            >
              Open Full Day Book
            </button>
            <button type="button" onClick={() => setQuickVoucher(null)} className="btn-primary">
              Done
            </button>
          </>
        }
      >
        {quickVoucher && (
          <div className="space-y-4 text-xs">
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
              <div className="p-2.5 rounded-md bg-[#f8fafd] border border-slate-200">
                <span className="text-[10px] font-bold uppercase text-slate-400 block">Reference</span>
                <span className="font-semibold text-slate-900 mt-0.5 block">
                  {quickVoucher.reference_number || '—'}
                </span>
              </div>
              <div className="p-2.5 rounded-md bg-[#f8fafd] border border-slate-200">
                <span className="text-[10px] font-bold uppercase text-slate-400 block">Total Debit</span>
                <span className="font-mono font-bold text-slate-900 mt-0.5 block">
                  {formatINR(quickVoucher.total_debit)}
                </span>
              </div>
              <div className="p-2.5 rounded-md bg-[#f8fafd] border border-slate-200">
                <span className="text-[10px] font-bold uppercase text-slate-400 block">Total Credit</span>
                <span className="font-mono font-bold text-slate-900 mt-0.5 block">
                  {formatINR(quickVoucher.total_credit)}
                </span>
              </div>
              <div className="p-2.5 rounded-md bg-[#f0f7ff] border border-[#bae6fd]">
                <span className="text-[10px] font-bold uppercase text-[#0369a1] block">Posted By</span>
                <span className="font-semibold text-slate-900 mt-0.5 block truncate">
                  {quickVoucher.created_by_name || 'System'}
                </span>
              </div>
            </div>

            <div className="p-3 rounded-md bg-[#f8fafd] border border-slate-200">
              <span className="text-[10px] font-bold uppercase text-slate-400 block">Tally Narration</span>
              <p className="text-slate-800 mt-1">{quickVoucher.narration || 'No narration recorded.'}</p>
            </div>

            <div className="border border-slate-200 rounded-md overflow-hidden">
              <table className="w-full text-left text-xs">
                <thead className="crm-table-head">
                  <tr>
                    <th className="py-2 px-3">Ledger / Particulars</th>
                    <th className="py-2 px-3 text-right">Debit (₹)</th>
                    <th className="py-2 px-3 text-right">Credit (₹)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {loadingVoucher && (!quickVoucher.lines || quickVoucher.lines.length === 0) ? (
                    <tr>
                      <td colSpan="3" className="py-6 text-center text-slate-400">
                        Loading ledger lines...
                      </td>
                    </tr>
                  ) : (
                    (quickVoucher.lines || []).map((line, i) => (
                      <tr key={i}>
                        <td className="py-2 px-3">
                          <div className="font-semibold text-slate-900">{line.ledger_name}</div>
                          {line.narration && (
                            <div className="text-[11px] text-slate-500">{line.narration}</div>
                          )}
                        </td>
                        <td className="py-2 px-3 text-right font-mono text-rose-700">
                          {parseFloat(line.debit_amount) > 0 ? formatINR(line.debit_amount) : '—'}
                        </td>
                        <td className="py-2 px-3 text-right font-mono text-emerald-700">
                          {parseFloat(line.credit_amount) > 0 ? formatINR(line.credit_amount) : '—'}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </CrmModal>

      {/* LeadSquared Popup Modal: Define Financial Year */}
      <CrmModal
        isOpen={showQuickFyModal}
        onClose={() => setShowQuickFyModal(false)}
        size="sm"
        icon={CalendarRange}
        title="Define Financial Year (Tally Books)"
        subtitle="Configure opening period & books beginning date"
        footer={
          <>
            <button type="button" onClick={() => setShowQuickFyModal(false)} className="btn-secondary">
              Cancel
            </button>
            <button type="submit" form="quick-fy-form" disabled={savingQuickFy} className="btn-primary">
              <CheckCircle2 className="w-3.5 h-3.5" />
              {savingQuickFy ? 'Creating...' : 'Save Financial Year'}
            </button>
          </>
        }
      >
        <form
          id="quick-fy-form"
          onSubmit={async (e) => {
            e.preventDefault();
            try {
              setSavingQuickFy(true);
              const res = await accountingApi.createFinancialYear({
                ...quickFyForm,
                company_id: user?.company_id
              });
              toast.success(res.data?.message || `Financial Year ${quickFyForm.year_label} created!`);
              setShowQuickFyModal(false);
              await refreshFinancialYears();
            } catch (err) {
              toast.error(err.response?.data?.message || 'Failed to define financial year');
            } finally {
              setSavingQuickFy(false);
            }
          }}
          className="space-y-3"
        >
          <div>
            <label className="input-label">Year Label *</label>
            <input
              required
              value={quickFyForm.year_label}
              onChange={(e) => setQuickFyForm({ ...quickFyForm, year_label: e.target.value })}
              placeholder="e.g. FY 2027-2028"
              className="input-field font-semibold"
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="input-label">Start Date *</label>
              <input
                type="date"
                required
                value={quickFyForm.start_date}
                onChange={(e) =>
                  setQuickFyForm({
                    ...quickFyForm,
                    start_date: e.target.value,
                    books_beginning_from: e.target.value
                  })
                }
                className="input-field font-mono"
              />
            </div>
            <div>
              <label className="input-label">End Date *</label>
              <input
                type="date"
                required
                min={quickFyForm.start_date}
                value={quickFyForm.end_date}
                onChange={(e) => setQuickFyForm({ ...quickFyForm, end_date: e.target.value })}
                className="input-field font-mono"
              />
            </div>
          </div>
          <div>
            <label className="input-label">Books Beginning From</label>
            <input
              type="date"
              min={quickFyForm.start_date}
              max={quickFyForm.end_date}
              value={quickFyForm.books_beginning_from}
              onChange={(e) => setQuickFyForm({ ...quickFyForm, books_beginning_from: e.target.value })}
              className="input-field font-mono"
            />
          </div>
          <label className="flex items-center gap-2 text-xs font-semibold text-slate-700 cursor-pointer pt-1">
            <input
              type="checkbox"
              checked={quickFyForm.set_as_current}
              onChange={(e) => setQuickFyForm({ ...quickFyForm, set_as_current: e.target.checked })}
              className="rounded accent-[#0284c7]"
            />
            Set as Current Active Financial Year
          </label>
        </form>
      </CrmModal>
    </div>
  );
};

export default FinanceWorkspaceDashboard;
