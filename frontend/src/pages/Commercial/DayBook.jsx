import { useState, useEffect, useMemo } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { useFinancialYear } from '../../context/FinancialYearContext';
import { accounting as accountingApi } from '../../services/api';
import toast from 'react-hot-toast';
import {
  BookOpen,
  Calendar,
  CalendarRange,
  Filter,
  Eye,
  Plus,
  RefreshCw,
  Printer,
  ArrowDownLeft,
  ArrowUpRight,
  ArrowLeft,
  CheckCircle2,
  X,
  BarChart3,
  MousePointer2,
  Edit2,
  TrendingUp,
  Lock,
  ChevronRight,
  Settings
} from 'lucide-react';

const VOUCHER_TYPE_COLORS = {
  SALES: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  PURCHASE: 'bg-blue-50 text-blue-700 border-blue-200',
  RECEIPT: 'bg-teal-50 text-teal-700 border-teal-200',
  PAYMENT: 'bg-amber-50 text-amber-700 border-amber-200',
  CONTRA: 'bg-indigo-50 text-indigo-700 border-indigo-200',
  JOURNAL: 'bg-purple-50 text-purple-700 border-purple-200',
  CREDIT_NOTE: 'bg-pink-50 text-pink-700 border-pink-200',
  DEBIT_NOTE: 'bg-orange-50 text-orange-700 border-orange-200',
};
const INCOME_CATEGORIES = ['SALES', 'RECEIPT'];
const EXPENSE_CATEGORIES = ['PURCHASE', 'PAYMENT', 'DEBIT_NOTE'];

const getIncomeAmount = (voucher) => {
  if (Array.isArray(voucher.lines) && voucher.lines.length > 0) {
    const incomeLines = voucher.lines.filter((line) => line.nature === 'INCOME');
    if (incomeLines.length > 0) {
      return incomeLines.reduce(
        (sum, line) => sum + ((parseFloat(line.credit_amount) || 0) - (parseFloat(line.debit_amount) || 0)),
        0
      );
    }
  }
  if (voucher.base_category === 'RECEIPT') {
    return parseFloat(voucher.total_debit) || 0;
  }
  return parseFloat(voucher.total_credit) || 0;
};

const DayBook = () => {
  const { user, isBranchAdmin } = useAuth();
  const { financialYears, activeFY, switchFinancialYear } = useFinancialYear();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const companyId = user?.company_id;

  const urlFy = searchParams.get('fy');
  const urlFrom = searchParams.get('from');
  const urlTo = searchParams.get('to');
  const urlMonth = searchParams.get('month');

  const [viewMode, setViewMode] = useState(urlFrom && urlTo ? 'VOUCHERS' : 'MONTHLY_OVERVIEW'); // 'MONTHLY_OVERVIEW' | 'VOUCHERS'
  const [selectedFyId, setSelectedFyId] = useState(urlFy || '');
  const [selectedMonthLabel, setSelectedMonthLabel] = useState(urlMonth || '');
  const [fromDate, setFromDate] = useState(urlFrom || activeFY?.start_date || new Date().toISOString().split('T')[0]);
  const [toDate, setToDate] = useState(urlTo || activeFY?.end_date || new Date().toISOString().split('T')[0]);
  const [selectedType, setSelectedType] = useState('');
  const [selectedGraphDate, setSelectedGraphDate] = useState('');
  const [loading, setLoading] = useState(false);
  const [monthlyLoading, setMonthlyLoading] = useState(false);
  const [monthlySummary, setMonthlySummary] = useState({
    financial_year: null,
    months: [],
    pnl_overview: null
  });
  const [dayBookData, setDayBookData] = useState({
    count: 0,
    total_amount: '0.00',
    total_debit: '0.00',
    total_credit: '0.00',
    daily_balances: [],
    vouchers: []
  });
  const [chartVouchers, setChartVouchers] = useState([]);
  const [chartDailyBalances, setChartDailyBalances] = useState([]);
  const [selectedVoucher, setSelectedVoucher] = useState(null);
  const [isModalOpen, setIsModalOpen] = useState(false);

  // Edit voucher modal state
  const [editingVoucher, setEditingVoucher] = useState(null);
  const [editVoucherForm, setEditVoucherForm] = useState(null);
  const [savingEditVoucher, setSavingEditVoucher] = useState(false);

  // New manual voucher modal state
  const [isNewVoucherOpen, setIsNewVoucherOpen] = useState(false);
  const [newVoucherForm, setNewVoucherForm] = useState({
    voucher_type_code: 'JOURNAL',
    voucher_date: new Date().toISOString().split('T')[0],
    narration: '',
    reference_number: '',
    lines: [
      { ledger_id: '', debit_amount: '', credit_amount: '', narration: '' },
      { ledger_id: '', debit_amount: '', credit_amount: '', narration: '' }
    ]
  });
  const [ledgersList, setLedgersList] = useState([]);

  const effectiveFyId = selectedFyId || activeFY?.financial_year_id || '';
  const currentFyObj = useMemo(
    () => financialYears.find(f => String(f.financial_year_id) === String(effectiveFyId)) || monthlySummary.financial_year || activeFY,
    [financialYears, effectiveFyId, monthlySummary.financial_year, activeFY]
  );

  // Sync date range when switching FY without URL lock
  useEffect(() => {
    if (activeFY && !selectedFyId && !urlFy) {
      setSelectedFyId(String(activeFY.financial_year_id));
      if (!urlFrom && !urlTo && !selectedMonthLabel) {
        setFromDate(activeFY.start_date);
        setToDate(activeFY.end_date);
      }
    }
  }, [activeFY]);

  const fetchMonthlyOverview = async () => {
    if (!companyId) return;
    try {
      setMonthlyLoading(true);
      const res = await accountingApi.getDayBookMonthlySummary({
        company_id: companyId,
        financial_year_id: effectiveFyId || undefined,
        voucher_type: selectedType || undefined
      });
      if (res.data?.data) {
        setMonthlySummary(res.data.data);
      }
    } catch (err) {
      console.error(err);
      toast.error('Failed to load Financial Year monthly overview');
    } finally {
      setMonthlyLoading(false);
    }
  };

  const fetchDayBook = async () => {
    if (!companyId) return;
    try {
      setLoading(true);
      const res = await accountingApi.getDayBook({
        company_id: companyId,
        financial_year_id: effectiveFyId || undefined,
        from_date: fromDate,
        to_date: toDate,
        voucher_type: selectedType || undefined
      });
      setDayBookData(res.data.data || {
        count: 0,
        total_amount: '0.00',
        total_debit: '0.00',
        total_credit: '0.00',
        daily_balances: [],
        vouchers: []
      });
    } catch (err) {
      console.error(err);
      toast.error('Failed to load Day Book');
    } finally {
      setLoading(false);
    }
  };

  const fetchChartData = async () => {
    if (!companyId) return;
    const fyStart = currentFyObj?.start_date || `${new Date().getMonth() >= 3 ? new Date().getFullYear() : new Date().getFullYear() - 1}-04-01`;
    const fyEnd = currentFyObj?.end_date || new Date().toISOString().split('T')[0];

    try {
      const res = await accountingApi.getDayBook({
        company_id: companyId,
        financial_year_id: effectiveFyId || undefined,
        from_date: fyStart,
        to_date: fyEnd,
        voucher_type: selectedType || undefined
      });
      setChartVouchers(res.data.data?.vouchers || []);
      setChartDailyBalances(res.data.data?.daily_balances || []);
    } catch (err) {
      console.error(err);
      toast.error('Failed to load day-wise chart');
    }
  };

  const fetchLedgers = async () => {
    if (!companyId) return;
    try {
      const res = await accountingApi.getLedgers({ company_id: companyId });
      setLedgersList(res.data.data || []);
    } catch (err) {
      console.error(err);
    }
  };

  useEffect(() => {
    fetchDayBook();
  }, [companyId, fromDate, toDate, selectedType, effectiveFyId]);

  useEffect(() => {
    fetchChartData();
    fetchMonthlyOverview();
  }, [companyId, selectedType, effectiveFyId]);

  useEffect(() => {
    fetchLedgers();
  }, [companyId]);

  const handleSelectFinancialYear = async (fyId) => {
    const chosen = financialYears.find(f => String(f.financial_year_id) === String(fyId));
    setSelectedFyId(String(fyId));
    setSelectedMonthLabel('');
    setSelectedGraphDate('');
    if (chosen) {
      setFromDate(chosen.start_date);
      setToDate(chosen.end_date);
    }
    await switchFinancialYear(fyId, true);
  };

  const handleDrillDownMonth = (month) => {
    setFromDate(month.start_date);
    setToDate(month.end_date);
    setSelectedMonthLabel(month.month_label);
    setSelectedGraphDate('');
    setViewMode('VOUCHERS');
  };

  const handleOpenFullYearVouchers = () => {
    if (currentFyObj) {
      setFromDate(currentFyObj.start_date);
      setToDate(currentFyObj.end_date);
    }
    setSelectedMonthLabel(currentFyObj ? `${currentFyObj.year_label} (Full Year)` : 'Full Year');
    setSelectedGraphDate('');
    setViewMode('VOUCHERS');
  };

  const handleOpenVoucherModal = async (v) => {
    try {
      const res = await accountingApi.getVoucherById(v.voucher_id);
      setSelectedVoucher(res.data.data);
      setIsModalOpen(true);
    } catch (err) {
      toast.error('Failed to load voucher details');
    }
  };

  const handleCreateVoucher = async (e) => {
    e.preventDefault();
    try {
      const parsedLines = newVoucherForm.lines
        .filter(l => l.ledger_id && (parseFloat(l.debit_amount) > 0 || parseFloat(l.credit_amount) > 0))
        .map(l => ({
          ledger_id: parseInt(l.ledger_id),
          debit_amount: parseFloat(l.debit_amount) || 0,
          credit_amount: parseFloat(l.credit_amount) || 0,
          narration: l.narration
        }));

      const totalDr = parsedLines.reduce((s, l) => s + l.debit_amount, 0);
      const totalCr = parsedLines.reduce((s, l) => s + l.credit_amount, 0);

      if (Math.abs(totalDr - totalCr) > 0.01) {
        toast.error(`Voucher is not balanced! Total Debit (₹${totalDr.toFixed(2)}) must equal Total Credit (₹${totalCr.toFixed(2)})`);
        return;
      }

      await accountingApi.createVoucher({
        ...newVoucherForm,
        company_id: companyId,
        lines: parsedLines
      });

      toast.success('Voucher created and posted successfully!');
      setIsNewVoucherOpen(false);
      setNewVoucherForm({
        voucher_type_code: 'JOURNAL',
        voucher_date: new Date().toISOString().split('T')[0],
        narration: '',
        reference_number: '',
        lines: [
          { ledger_id: '', debit_amount: '', credit_amount: '', narration: '' },
          { ledger_id: '', debit_amount: '', credit_amount: '', narration: '' }
        ]
      });
      fetchDayBook();
      fetchChartData();
      fetchMonthlyOverview();
    } catch (err) {
      console.error(err);
      toast.error(err.response?.data?.message || 'Failed to create voucher');
    }
  };

  const handleOpenEditVoucherModal = async (v) => {
    try {
      setLoading(true);
      const res = await accountingApi.getVoucherById(v.voucher_id);
      const voucherData = res.data.data;
      if (voucherData.source_module === 'SALES_INVOICE' || voucherData.source_module === 'PURCHASE_INVOICE' || voucherData.source_module === 'PURCHASE_BILL') {
        toast.error(`This voucher was automatically posted by ${voucherData.source_module}. Please edit it via that module.`);
        return;
      }
      setEditingVoucher(voucherData);
      setEditVoucherForm({
        voucher_date: voucherData.voucher_date ? voucherData.voucher_date.split('T')[0] : '',
        narration: voucherData.narration || '',
        reference_number: voucherData.reference_number || '',
        lines: (voucherData.lines || []).map(l => ({
          line_id: l.line_id,
          ledger_id: String(l.ledger_id),
          debit_amount: parseFloat(l.debit_amount) > 0 ? String(l.debit_amount) : '',
          credit_amount: parseFloat(l.credit_amount) > 0 ? String(l.credit_amount) : '',
          narration: l.narration || ''
        }))
      });
      if (isModalOpen) setIsModalOpen(false);
    } catch (err) {
      console.error(err);
      toast.error('Failed to load voucher details for editing');
    } finally {
      setLoading(false);
    }
  };

  const handleUpdateVoucher = async (e) => {
    e.preventDefault();
    if (!editVoucherForm || !editingVoucher) return;
    try {
      const parsedLines = editVoucherForm.lines
        .filter(l => l.ledger_id && (parseFloat(l.debit_amount) > 0 || parseFloat(l.credit_amount) > 0))
        .map(l => ({
          ledger_id: parseInt(l.ledger_id),
          debit_amount: parseFloat(l.debit_amount) || 0,
          credit_amount: parseFloat(l.credit_amount) || 0,
          narration: l.narration
        }));

      if (parsedLines.length < 2) {
        toast.error('A valid voucher requires at least 2 double-entry lines.');
        return;
      }

      const totalDr = parsedLines.reduce((s, l) => s + l.debit_amount, 0);
      const totalCr = parsedLines.reduce((s, l) => s + l.credit_amount, 0);

      if (Math.abs(totalDr - totalCr) > 0.01) {
        toast.error(`Voucher is not balanced! Total Debit (₹${totalDr.toFixed(2)}) must equal Total Credit (₹${totalCr.toFixed(2)})`);
        return;
      }

      setSavingEditVoucher(true);
      await accountingApi.updateVoucher(editingVoucher.voucher_id, {
        company_id: companyId,
        voucher_date: editVoucherForm.voucher_date,
        reference_number: editVoucherForm.reference_number,
        narration: editVoucherForm.narration,
        lines: parsedLines
      });

      toast.success('Voucher & ledger entries updated successfully!');
      setEditingVoucher(null);
      setEditVoucherForm(null);
      fetchDayBook();
      fetchChartData();
      fetchMonthlyOverview();
    } catch (err) {
      console.error(err);
      toast.error(err.response?.data?.message || 'Failed to update voucher');
    } finally {
      setSavingEditVoucher(false);
    }
  };

  const editVoucherTotals = useMemo(() => {
    if (!editVoucherForm?.lines) return { dr: 0, cr: 0, diff: 0, balanced: true };
    const dr = editVoucherForm.lines.reduce((s, l) => s + (parseFloat(l.debit_amount) || 0), 0);
    const cr = editVoucherForm.lines.reduce((s, l) => s + (parseFloat(l.credit_amount) || 0), 0);
    const diff = Math.abs(dr - cr);
    return { dr, cr, diff, balanced: diff <= 0.01 && dr > 0 };
  }, [editVoucherForm?.lines]);

  const dailySummaries = useMemo(() => {
    const summaries = new Map();

    chartVouchers.forEach((voucher) => {
      const date = voucher.voucher_date?.split('T')[0] || voucher.voucher_date;
      if (!date) return;

      const summary = summaries.get(date) || {
        date,
        count: 0,
        income: 0,
        expense: 0
      };
      summary.count += 1;
      if (INCOME_CATEGORIES.includes(voucher.base_category)) {
        summary.income += getIncomeAmount(voucher);
      } else if (EXPENSE_CATEGORIES.includes(voucher.base_category)) {
        summary.expense += parseFloat(voucher.total_debit) || parseFloat(voucher.total_credit) || 0;
      }
      summaries.set(date, summary);
    });

    return Array.from(summaries.values()).sort((a, b) => a.date.localeCompare(b.date));
  }, [chartVouchers]);

  const visibleVouchers = useMemo(() => (
    selectedGraphDate
      ? chartVouchers.filter((voucher) => voucher.voucher_date?.startsWith(selectedGraphDate))
      : dayBookData.vouchers
  ), [chartVouchers, dayBookData.vouchers, selectedGraphDate]);

  const transactionTotals = useMemo(() => visibleVouchers.reduce((totals, voucher) => {
    if (INCOME_CATEGORIES.includes(voucher.base_category)) {
      totals.income += getIncomeAmount(voucher);
      totals.incomeCount += 1;
    } else if (EXPENSE_CATEGORIES.includes(voucher.base_category)) {
      totals.expense += parseFloat(voucher.total_debit) || parseFloat(voucher.total_credit) || 0;
      totals.expenseCount += 1;
    }
    return totals;
  }, { income: 0, expense: 0, incomeCount: 0, expenseCount: 0 }), [visibleVouchers]);

  const selectedDaySummary = dailySummaries.find((summary) => summary.date === selectedGraphDate);
  const activeDailyBalances = selectedGraphDate ? chartDailyBalances : (dayBookData.daily_balances || []);
  const selectedDailyBalance = activeDailyBalances.find((balance) => balance.date === selectedGraphDate);
  const chartMax = Math.max(...dailySummaries.flatMap((summary) => [summary.income, summary.expense]), 1);
  const monthlyChartMax = Math.max(
    ...(monthlySummary.months || []).flatMap((m) => [parseFloat(m.income) || 0, parseFloat(m.expense) || 0]),
    1
  );
  const fyConfigRoute = isBranchAdmin ? '/branch/financial-year' : '/financial-year';
  const plRoute = isBranchAdmin ? '/branch/profit-and-loss' : '/profit-and-loss';
  const formatDate = (date) => new Date(`${date}T00:00:00`).toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'short'
  });

  return (
    <div className="p-4 sm:p-5 max-w-7xl mx-auto space-y-4">
      {/* Header & Tally Gateway Financial Year Controls */}
      <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
        <div className="px-4 py-3 flex flex-col xl:flex-row xl:items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="p-2 bg-indigo-50 text-indigo-600 rounded-lg">
              <BookOpen className="w-5 h-5" />
            </div>
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <h1 className="text-lg font-bold text-slate-900">Tally Gateway · Day Book</h1>
                <span className="inline-flex px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 text-[10px] font-bold uppercase tracking-wide">
                  Double-entry verified
                </span>
                {currentFyObj && (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-indigo-50 text-indigo-700 text-[10px] font-bold border border-indigo-200">
                    <CalendarRange className="w-3 h-3" />
                    {currentFyObj.year_label}
                  </span>
                )}
              </div>
              <p className="text-xs text-slate-500">
                {viewMode === 'MONTHLY_OVERVIEW'
                  ? 'Financial Year monthly Income, Expense & Profit overview — click any month to open Day Book entries'
                  : `Showing transactions${selectedMonthLabel ? ` · ${selectedMonthLabel}` : ''}`}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Financial Year Switcher */}
            {financialYears.length > 0 && (
              <div className="flex items-center gap-1.5 px-2.5 py-1.5 bg-indigo-50/70 border border-indigo-200 rounded-lg text-xs">
                <CalendarRange className="w-3.5 h-3.5 text-indigo-600" />
                <span className="text-indigo-500 font-semibold">FY:</span>
                <select
                  value={effectiveFyId}
                  onChange={(e) => handleSelectFinancialYear(e.target.value)}
                  className="bg-transparent font-bold text-indigo-900 focus:outline-none cursor-pointer"
                >
                  {financialYears.map((fy) => (
                    <option key={fy.financial_year_id} value={fy.financial_year_id}>
                      {fy.year_label} ({fy.start_date} → {fy.end_date}){fy.is_current ? ' ★ Active' : ''}
                    </option>
                  ))}
                </select>
              </div>
            )}

            <button
              type="button"
              onClick={() => navigate(fyConfigRoute)}
              className="flex items-center gap-1 px-2.5 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-lg text-xs font-semibold transition"
              title="Configure Financial Years & Period Locks"
            >
              <Settings className="w-3.5 h-3.5" />
              Configure FY
            </button>

            {/* View Switcher: Monthly P&L Overview vs Detailed Vouchers */}
            <div className="flex p-0.5 bg-slate-100 rounded-lg border border-slate-200 text-xs">
              <button
                type="button"
                onClick={() => setViewMode('MONTHLY_OVERVIEW')}
                className={`px-2.5 py-1 rounded-md font-semibold transition ${
                  viewMode === 'MONTHLY_OVERVIEW' ? 'bg-white text-indigo-700 shadow-xs' : 'text-slate-600'
                }`}
              >
                Monthly P&amp;L Overview
              </button>
              <button
                type="button"
                onClick={() => setViewMode('VOUCHERS')}
                className={`px-2.5 py-1 rounded-md font-semibold transition ${
                  viewMode === 'VOUCHERS' ? 'bg-white text-indigo-700 shadow-xs' : 'text-slate-600'
                }`}
              >
                Day Book Details
              </button>
            </div>

            <button
              onClick={() => setIsNewVoucherOpen(true)}
              className="flex items-center gap-1.5 px-3 py-1.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg text-xs font-semibold shadow-sm transition"
            >
              <Plus className="w-3.5 h-3.5" />
              New Voucher
            </button>

            <button
              onClick={() => window.print()}
              className="p-1.5 border border-slate-200 hover:bg-slate-50 rounded-lg text-slate-600"
              title="Print Day Book"
            >
              <Printer className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Filter Sub-bar (Date Range + Voucher Type) */}
        <div className="px-4 py-2.5 bg-slate-50/70 border-t border-slate-200/80 flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            {viewMode === 'VOUCHERS' && (
              <button
                type="button"
                onClick={() => setViewMode('MONTHLY_OVERVIEW')}
                className="inline-flex items-center gap-1 px-2.5 py-1 bg-white border border-slate-200 hover:bg-indigo-50 hover:text-indigo-700 rounded-lg font-semibold text-slate-700 transition"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                Back to FY Months
              </button>
            )}
            <div className="flex items-center gap-2 px-2.5 py-1 bg-white border border-slate-200 rounded-lg">
              <Calendar className="w-3.5 h-3.5 text-slate-400" />
              <label className="text-slate-400">From</label>
              <input
                type="date"
                value={fromDate}
                onChange={(e) => {
                  setFromDate(e.target.value);
                  setSelectedGraphDate('');
                  setSelectedMonthLabel('');
                  setViewMode('VOUCHERS');
                }}
                className="w-[120px] bg-transparent border-none text-slate-700 font-medium focus:outline-none"
              />
              <label className="text-slate-400">To</label>
              <input
                type="date"
                value={toDate}
                min={fromDate}
                onChange={(e) => {
                  setToDate(e.target.value);
                  setSelectedGraphDate('');
                  setSelectedMonthLabel('');
                  setViewMode('VOUCHERS');
                }}
                className="w-[120px] bg-transparent border-none text-slate-700 font-medium focus:outline-none"
              />
            </div>

            <div className="flex items-center gap-2 px-2.5 py-1 bg-white border border-slate-200 rounded-lg">
              <Filter className="w-3.5 h-3.5 text-slate-400" />
              <select
                value={selectedType}
                onChange={(e) => {
                  setSelectedType(e.target.value);
                  setSelectedGraphDate('');
                }}
                className="max-w-[155px] bg-transparent border-none text-slate-700 font-medium focus:outline-none"
              >
                <option value="">All Voucher Types</option>
                <option value="VCH-SALES">Sales Invoice</option>
                <option value="VCH-PURCHASE">Purchase Invoice</option>
                <option value="VCH-RECEIPT">Receipt Voucher</option>
                <option value="VCH-PAYMENT">Payment Voucher</option>
                <option value="VCH-CONTRA">Contra Voucher</option>
                <option value="VCH-JOURNAL">Journal Voucher</option>
                <option value="VCH-CRNOTE">Credit Note</option>
                <option value="VCH-DRNOTE">Debit Note</option>
              </select>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleOpenFullYearVouchers}
              className="px-2.5 py-1 bg-white border border-slate-200 hover:bg-slate-100 rounded-lg font-semibold text-slate-700"
            >
              View All FY Vouchers ({monthlySummary.pnl_overview?.total_vouchers ?? 0})
            </button>
            <button
              type="button"
              onClick={() => navigate(plRoute)}
              className="inline-flex items-center gap-1 px-2.5 py-1 bg-emerald-50 border border-emerald-200 hover:bg-emerald-100 text-emerald-700 rounded-lg font-semibold"
            >
              <TrendingUp className="w-3.5 h-3.5" />
              Full P&amp;L Statement
            </button>
          </div>
        </div>
      </div>

      {/* ================================================================= */}
      {/* VIEW 1: TALLY FINANCIAL YEAR MONTHLY P&L OVERVIEW (DEFAULT)       */}
      {/* ================================================================= */}
      {viewMode === 'MONTHLY_OVERVIEW' && (
        <div className="space-y-4">
          {/* Financial Year Income & Expense Overview KPI Strip */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="bg-white p-4 rounded-xl border border-slate-200/80 shadow-sm">
              <p className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
                FY Total Income (Ex-Tax)
              </p>
              <p className="text-2xl font-bold text-emerald-600 mt-1 font-mono">
                ₹{parseFloat(monthlySummary.pnl_overview?.total_income || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}
              </p>
              <p className="text-[11px] text-slate-400 mt-1">
                {currentFyObj?.year_label || 'Active FY'} · Direct &amp; Indirect Income
              </p>
            </div>

            <div className="bg-white p-4 rounded-xl border border-slate-200/80 shadow-sm">
              <p className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
                FY Total Expense
              </p>
              <p className="text-2xl font-bold text-rose-600 mt-1 font-mono">
                ₹{parseFloat(monthlySummary.pnl_overview?.total_expense || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}
              </p>
              <p className="text-[11px] text-slate-400 mt-1">
                Purchases, Direct &amp; Indirect Expenses
              </p>
            </div>

            <div className="bg-white p-4 rounded-xl border border-slate-200/80 shadow-sm">
              <p className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
                Operating Profit / (Loss)
              </p>
              <p className={`text-2xl font-bold mt-1 font-mono ${monthlySummary.pnl_overview?.is_operating_profit !== false ? 'text-indigo-700' : 'text-rose-700'}`}>
                ₹{parseFloat(monthlySummary.pnl_overview?.operating_net_profit || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}
              </p>
              <p className="text-[11px] text-slate-400 mt-1">
                Income − Expense (Excludes GST Tax)
              </p>
            </div>

            <div className="bg-white p-4 rounded-xl border border-slate-200/80 shadow-sm">
              <p className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
                GST &amp; Closing Stock Info
              </p>
              <p className="text-lg font-bold text-slate-900 mt-1 font-mono">
                Stock: ₹{parseFloat(monthlySummary.pnl_overview?.closing_stock || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}
              </p>
              <p className="text-[11px] text-amber-700 font-medium mt-1">
                Output GST: ₹{parseFloat(monthlySummary.pnl_overview?.output_gst_collected || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}
              </p>
            </div>
          </div>

          {/* 12-Month Interactive Bar Chart (Income vs Expense) */}
          <div className="bg-white rounded-xl border border-slate-200/80 shadow-sm overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 bg-slate-50/70 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div>
                <h2 className="font-bold text-slate-900 text-sm flex items-center gap-2">
                  <BarChart3 className="w-4 h-4 text-indigo-600" />
                  Month-wise Profit &amp; Loss Overview ({currentFyObj?.year_label || 'Financial Year'})
                </h2>
                <p className="text-xs text-slate-500">
                  Click any month bar or table row below to drill straight into that month&apos;s Day Book vouchers
                </p>
              </div>
              <div className="flex items-center gap-3 text-xs font-semibold">
                <span className="flex items-center gap-1.5 text-emerald-700">
                  <span className="w-2.5 h-2.5 rounded-sm bg-emerald-500" /> Income
                </span>
                <span className="flex items-center gap-1.5 text-rose-700">
                  <span className="w-2.5 h-2.5 rounded-sm bg-rose-500" /> Expense
                </span>
              </div>
            </div>

            <div className="p-4">
              {monthlyLoading ? (
                <div className="h-44 flex items-center justify-center text-xs text-slate-400">
                  <RefreshCw className="w-5 h-5 animate-spin mr-2 text-indigo-600" />
                  Loading financial year monthly summary...
                </div>
              ) : (monthlySummary.months || []).length === 0 ? (
                <div className="h-36 flex items-center justify-center text-sm text-slate-400">
                  No accounting months configured for this Financial Year.
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <div className="min-w-[680px]">
                    <div className="h-44 flex items-end gap-2 border-b border-slate-200 px-2">
                      {(monthlySummary.months || []).map((m) => {
                        const inc = parseFloat(m.income) || 0;
                        const exp = parseFloat(m.expense) || 0;
                        const incH = inc > 0 ? Math.max((inc / monthlyChartMax) * 100, 6) : 0;
                        const expH = exp > 0 ? Math.max((exp / monthlyChartMax) * 100, 6) : 0;
                        return (
                          <button
                            type="button"
                            key={m.period_id || m.month_label}
                            onClick={() => handleDrillDownMonth(m)}
                            className="group flex-1 h-full flex flex-col justify-end items-center rounded-lg px-1 pt-2 hover:bg-indigo-50/70 transition focus:outline-none focus:ring-2 focus:ring-indigo-400"
                            title={`${m.month_label} · ${m.voucher_count} vouchers · Income ₹${inc.toLocaleString('en-IN')} · Expense ₹${exp.toLocaleString('en-IN')} · Net ₹${parseFloat(m.net_profit_loss).toLocaleString('en-IN')}`}
                          >
                            <div className="flex items-end justify-center gap-1 h-full w-full">
                              <span
                                className="w-1/2 max-w-5 rounded-t-sm bg-emerald-500 group-hover:bg-emerald-600 transition-all"
                                style={{ height: `${incH}%` }}
                              />
                              <span
                                className="w-1/2 max-w-5 rounded-t-sm bg-rose-500 group-hover:bg-rose-600 transition-all"
                                style={{ height: `${expH}%` }}
                              />
                            </div>
                            <span className="text-[10px] font-semibold text-slate-600 group-hover:text-indigo-700 mt-2 whitespace-nowrap">
                              {m.month_label.split(' ')[0]}
                            </span>
                            <span className="text-[9px] text-slate-400">
                              {m.voucher_count > 0 ? `${m.voucher_count} vch` : '—'}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* 12-Month Tally Monthly Summary & P&L Drill-Down Table */}
          <div className="bg-white rounded-xl border border-slate-200/80 shadow-sm overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 bg-white flex items-center justify-between">
              <div>
                <h2 className="font-bold text-slate-900 text-sm">
                  Tally Monthly Summary · {currentFyObj?.year_label || 'Current Financial Year'}
                </h2>
                <p className="text-xs text-slate-500">
                  Click any month row to open its full Day Book vouchers and double-entry ledger lines
                </p>
              </div>
              <span className="text-xs font-mono text-slate-500">
                {currentFyObj?.start_date} → {currentFyObj?.end_date}
              </span>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs sm:text-sm text-slate-600 border-collapse">
                <thead className="bg-slate-50 border-b border-slate-200 text-[11px] uppercase font-semibold text-slate-500 tracking-wider">
                  <tr>
                    <th className="py-3 px-4">Month</th>
                    <th className="py-3 px-4">Period</th>
                    <th className="py-3 px-4 text-center">Vouchers</th>
                    <th className="py-3 px-4 text-right">Income (Cr)</th>
                    <th className="py-3 px-4 text-right">Expense (Dr)</th>
                    <th className="py-3 px-4 text-right">Net Profit / (Loss)</th>
                    <th className="py-3 px-4 text-right">Closing Cash/Bank</th>
                    <th className="py-3 px-4 text-center">Drill-Down</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {(monthlySummary.months || []).map((m) => {
                    const netVal = parseFloat(m.net_profit_loss) || 0;
                    const hasActivity = m.voucher_count > 0 || parseFloat(m.income) !== 0 || parseFloat(m.expense) !== 0;
                    return (
                      <tr
                        key={m.period_id || m.month_label}
                        onClick={() => handleDrillDownMonth(m)}
                        className={`cursor-pointer transition ${
                          hasActivity ? 'hover:bg-indigo-50/70 bg-white' : 'hover:bg-slate-50 bg-slate-50/30 text-slate-400'
                        }`}
                      >
                        <td className="py-3 px-4 font-bold text-slate-900 flex items-center gap-2">
                          <span>{m.month_label}</span>
                          {m.is_locked && (
                            <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-rose-100 text-rose-700 text-[10px] font-semibold">
                              <Lock className="w-2.5 h-2.5" /> Locked
                            </span>
                          )}
                        </td>
                        <td className="py-3 px-4 font-mono text-xs text-slate-500">
                          {m.start_date} → {m.end_date}
                        </td>
                        <td className="py-3 px-4 text-center font-semibold">
                          <span className={`px-2 py-0.5 rounded-full text-xs ${
                            m.voucher_count > 0 ? 'bg-indigo-50 text-indigo-700' : 'bg-slate-100 text-slate-400'
                          }`}>
                            {m.voucher_count}
                          </span>
                        </td>
                        <td className="py-3 px-4 text-right font-mono font-semibold text-emerald-700">
                          ₹{parseFloat(m.income || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}
                        </td>
                        <td className="py-3 px-4 text-right font-mono font-semibold text-rose-700">
                          ₹{parseFloat(m.expense || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}
                        </td>
                        <td className={`py-3 px-4 text-right font-mono font-bold ${
                          netVal > 0 ? 'text-emerald-700' : netVal < 0 ? 'text-rose-700' : 'text-slate-400'
                        }`}>
                          {netVal < 0 ? '-' : ''}₹{Math.abs(netVal).toLocaleString('en-IN', { minimumFractionDigits: 2 })}
                        </td>
                        <td className="py-3 px-4 text-right font-mono text-xs text-slate-600">
                          ₹{parseFloat(m.closing_cash_bank || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })} {m.closing_cash_bank_type}
                        </td>
                        <td className="py-3 px-4 text-center">
                          <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-indigo-50 text-indigo-700 text-xs font-semibold">
                            Open <ChevronRight className="w-3.5 h-3.5" />
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* ================================================================= */}
      {/* VIEW 2: DETAILED DAY BOOK VOUCHERS (DRILL-DOWN & DAY CHART)      */}
      {/* ================================================================= */}
      {viewMode === 'VOUCHERS' && (
        <>

      {/* KPI Cards */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
        <div className="bg-white p-4 rounded-xl border border-slate-200/80 shadow-sm flex items-center justify-between">
          <div className="p-4 bg-white">
            <p className="text-xs font-semibold text-slate-400 uppercase tracking-wider">Total Transactions</p>
            <p className="text-2xl font-bold text-slate-900 mt-1">{visibleVouchers.length}</p>
          </div>
          <div className="p-3 bg-blue-50 text-blue-600 rounded-xl">
            <BookOpen className="w-6 h-6" />
          </div>
        </div>

        <div className="bg-white p-4 rounded-xl border border-slate-200/80 shadow-sm flex items-center justify-between">
          <div className="p-4 bg-white">
            <p className="text-xs font-semibold text-slate-400 uppercase tracking-wider">Income (Credit)</p>
            <p className="text-2xl font-bold text-emerald-600 mt-1">₹{transactionTotals.income.toLocaleString('en-IN', { minimumFractionDigits: 2 })}</p>
            <p className="text-[11px] text-slate-400 mt-1">{transactionTotals.incomeCount} sales / receipt entries</p>
          </div>
          <div className="p-3 bg-emerald-50 text-emerald-600 rounded-xl">
            <ArrowUpRight className="w-6 h-6" />
          </div>
        </div>

        <div className="bg-white p-4 rounded-xl border border-slate-200/80 shadow-sm flex items-center justify-between">
          <div className="p-4 bg-white">
            <p className="text-xs font-semibold text-slate-400 uppercase tracking-wider">Expense (Debit)</p>
            <p className="text-2xl font-bold text-rose-600 mt-1">₹{transactionTotals.expense.toLocaleString('en-IN', { minimumFractionDigits: 2 })}</p>
            <p className="text-[11px] text-slate-400 mt-1">{transactionTotals.expenseCount} purchase / payment entries</p>
          </div>
          <div className="p-3 bg-rose-50 text-rose-600 rounded-xl">
            <ArrowDownLeft className="w-6 h-6" />
          </div>
        </div>
      </div>

      {/* Day Book Table */}
      <div className="bg-white rounded-xl border border-slate-200/80 shadow-sm overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-200 bg-white flex items-center justify-between gap-3">
          <div className="p-4 bg-white">
            <h2 className="font-bold text-slate-900">
              {selectedDaySummary ? `Transactions for ${formatDate(selectedDaySummary.date)}` : 'Day Book Transactions'}
            </h2>
            <p className="text-xs text-slate-500 mt-1">
              {selectedDaySummary ? `${selectedDaySummary.count} transaction${selectedDaySummary.count === 1 ? '' : 's'} selected from the graph` : 'Select a graph column to focus on one day'}
            </p>
            {selectedDailyBalance && (
              <div className="flex flex-wrap gap-2 mt-2 text-[11px] font-semibold">
                <span className="px-2 py-1 rounded-md bg-slate-100 text-slate-600">
                  Opening cash/bank: ₹{Number(selectedDailyBalance.opening_balance).toLocaleString('en-IN', { minimumFractionDigits: 2 })} {selectedDailyBalance.opening_balance_type}
                </span>
                <span className="px-2 py-1 rounded-md bg-indigo-50 text-indigo-700">
                  Closing cash/bank: ₹{Number(selectedDailyBalance.closing_balance).toLocaleString('en-IN', { minimumFractionDigits: 2 })} {selectedDailyBalance.closing_balance_type}
                </span>
              </div>
            )}
          </div>
          {selectedGraphDate && (
            <span className="px-2.5 py-1 rounded-full bg-indigo-50 text-indigo-700 text-xs font-semibold">
              {formatDate(selectedGraphDate)}
            </span>
          )}
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm text-slate-600 border-collapse">
            <thead className="bg-slate-50 border-b border-slate-200 text-xs uppercase font-semibold text-slate-500 tracking-wider">
              <tr>
                <th className="py-3.5 px-4">Voucher No</th>
                <th className="py-3.5 px-4">Type</th>
                <th className="py-3.5 px-4">Particulars</th>
                <th className="py-3.5 px-4 text-right">Debit (₹)</th>
                <th className="py-3.5 px-4 text-right">Credit (₹)</th>
                <th className="py-3.5 px-4">Narration</th>
                <th className="py-3.5 px-4 text-center">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loading ? (
                <tr>
                  <td colSpan="7" className="py-12 text-center text-slate-400">
                    <RefreshCw className="w-6 h-6 animate-spin mx-auto mb-2 text-indigo-500" />
                    Loading Day Book transactions...
                  </td>
                </tr>
              ) : visibleVouchers.length === 0 ? (
                <tr>
                  <td colSpan="7" className="py-12 text-center text-slate-400">
                    No transactions recorded on this date.
                  </td>
                </tr>
              ) : (
                visibleVouchers.map((v) => (
                  <tr
                    key={v.voucher_id}
                    onClick={() => handleOpenVoucherModal(v)}
                    className={`cursor-pointer transition ${INCOME_CATEGORIES.includes(v.base_category) ? 'bg-emerald-50/30 hover:bg-emerald-50' : EXPENSE_CATEGORIES.includes(v.base_category) ? 'bg-rose-50/30 hover:bg-rose-50' : 'hover:bg-slate-50/70'}`}
                  >
                    <td className="py-3.5 px-4 font-mono font-medium text-slate-900">
                      {v.voucher_number}
                    </td>
                    <td className="py-3.5 px-4">
                      <span className={`inline-block px-2.5 py-0.5 rounded-full text-xs font-semibold border ${VOUCHER_TYPE_COLORS[v.base_category] || 'bg-slate-50 text-slate-700 border-slate-200'}`}>
                        {v.voucher_type_name}
                      </span>
                    </td>
                    <td className="py-3.5 px-4 font-semibold text-slate-800">
                      <div className="flex items-center gap-2">
                        <span className={`w-1.5 h-7 rounded-full ${INCOME_CATEGORIES.includes(v.base_category) ? 'bg-emerald-500' : EXPENSE_CATEGORIES.includes(v.base_category) ? 'bg-rose-500' : 'bg-slate-300'}`} />
                        <span>{v.particulars}</span>
                      </div>
                    </td>
                    <td className={`py-3.5 px-4 text-right font-mono font-semibold ${EXPENSE_CATEGORIES.includes(v.base_category) ? 'text-rose-700' : v.base_category === 'RECEIPT' ? 'text-emerald-700' : 'text-slate-900'}`}>
                      ₹{parseFloat(v.total_debit || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}
                    </td>
                    <td className={`py-3.5 px-4 text-right font-mono font-semibold ${v.base_category === 'SALES' ? 'text-emerald-700' : 'text-slate-900'}`}>
                      ₹{parseFloat(v.total_credit || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}
                    </td>
                    <td className="py-3.5 px-4 text-xs text-slate-500 max-w-xs truncate">
                      {v.narration || '-'}
                    </td>
                    <td className="py-3.5 px-4 text-center">
                      <div className="flex items-center justify-center gap-1">
                        <button
                          onClick={() => handleOpenVoucherModal(v)}
                          className="p-1.5 text-slate-400 hover:text-indigo-600 hover:bg-indigo-50 rounded-lg transition"
                          title="View Full Double-Entry Lines"
                        >
                          <Eye className="w-4 h-4" />
                        </button>
                        <button
                          onClick={() => handleOpenEditVoucherModal(v)}
                          className="p-1.5 text-slate-400 hover:text-indigo-600 hover:bg-indigo-50 rounded-lg transition"
                          title="Edit Voucher & Ledger Lines"
                        >
                          <Edit2 className="w-4 h-4" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
            {visibleVouchers.length > 0 && (
              <tfoot className="bg-slate-50 border-t border-slate-200">
                <tr>
                  <td colSpan="3" className="py-3.5 px-4 uppercase text-xs tracking-wider font-bold text-slate-600">
                    Selection summary ({visibleVouchers.length} transactions)
                  </td>
                  <td className="py-3.5 px-4 text-right font-mono font-bold text-rose-700">
                    <span className="block text-[10px] font-sans uppercase tracking-wide text-slate-400">Expense</span>
                    ₹{transactionTotals.expense.toLocaleString('en-IN', { minimumFractionDigits: 2 })}
                  </td>
                  <td className="py-3.5 px-4 text-right font-mono font-bold text-emerald-700">
                    <span className="block text-[10px] font-sans uppercase tracking-wide text-slate-400">Income</span>
                    ₹{transactionTotals.income.toLocaleString('en-IN', { minimumFractionDigits: 2 })}
                  </td>
                  <td colSpan="2"></td>
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      </div>

      {/* Day-wise chart */}
      <div className="bg-white rounded-xl border border-slate-200/80 shadow-sm overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-200 bg-slate-50/70 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <BarChart3 className="w-4 h-4 text-indigo-600" />
              <h2 className="font-bold text-slate-900">Day-wise income & expense</h2>
            </div>
            <p className="text-xs text-slate-500 mt-1">
              Current financial year · select a day to open its transactions
            </p>
          </div>
          <div className="flex items-center gap-3 text-xs font-semibold">
            <span className="flex items-center gap-1.5 text-emerald-700">
              <span className="w-2.5 h-2.5 rounded-sm bg-emerald-500" /> Income
            </span>
            <span className="flex items-center gap-1.5 text-rose-700">
              <span className="w-2.5 h-2.5 rounded-sm bg-rose-500" /> Expense
            </span>
            {selectedGraphDate && (
              <button
                type="button"
                onClick={() => setSelectedGraphDate('')}
                className="ml-1 px-2 py-1 rounded-md border border-slate-200 text-slate-500 hover:bg-slate-100"
              >
                Clear
              </button>
            )}
          </div>
        </div>
        <div className="p-4">
          {dailySummaries.length === 0 ? (
            <div className="h-32 flex items-center justify-center text-sm text-slate-400">
              No daily activity in the selected period.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <div className="min-w-[560px]">
                <div className="h-44 flex items-end gap-2 sm:gap-3 border-b border-slate-200 px-2">
                  {dailySummaries.map((summary) => {
                    const isSelected = summary.date === selectedGraphDate;
                    const incomeHeight = summary.income > 0 ? Math.max((summary.income / chartMax) * 100, 4) : 0;
                    const expenseHeight = summary.expense > 0 ? Math.max((summary.expense / chartMax) * 100, 4) : 0;
                    return (
                      <button
                        type="button"
                        key={summary.date}
                        onClick={() => setSelectedGraphDate(isSelected ? '' : summary.date)}
                        className={`group flex-1 min-w-14 h-full flex flex-col justify-end items-center rounded-lg px-1 pt-2 focus:outline-none focus:ring-2 focus:ring-indigo-400 ${isSelected ? 'bg-indigo-50 ring-1 ring-indigo-200' : 'hover:bg-slate-50'}`}
                        title={`${formatDate(summary.date)} · Income ₹${summary.income.toLocaleString('en-IN', { minimumFractionDigits: 2 })} · Expense ₹${summary.expense.toLocaleString('en-IN', { minimumFractionDigits: 2 })}${activeDailyBalances.find((balance) => balance.date === summary.date) ? ` · Closing cash/bank ₹${activeDailyBalances.find((balance) => balance.date === summary.date).closing_balance}` : ''}`}
                      >
                        <div className="flex items-end justify-center gap-1 h-full w-full">
                          <span
                            className="w-1/2 max-w-6 rounded-t-sm bg-emerald-500 group-hover:bg-emerald-600 transition-all"
                            style={{ height: `${incomeHeight}%` }}
                          />
                          <span
                            className="w-1/2 max-w-6 rounded-t-sm bg-rose-500 group-hover:bg-rose-600 transition-all"
                            style={{ height: `${expenseHeight}%` }}
                          />
                        </div>
                        <span className={`text-[10px] mt-2 whitespace-nowrap ${isSelected ? 'font-bold text-indigo-700' : 'text-slate-500'}`}>
                          {formatDate(summary.date)}
                        </span>
                      </button>
                    );
                  })}
                </div>
                <div className="flex items-center gap-2 mt-3 text-xs text-slate-400">
                  <MousePointer2 className="w-3.5 h-3.5" />
                  <span>Green = income · red = expense · {dailySummaries.length} active {dailySummaries.length === 1 ? 'day' : 'days'}</span>
                </div>
                {chartDailyBalances.length > 0 && (
                  <div className="mt-4 border border-slate-200 rounded-lg overflow-hidden">
                    <div className="px-3 py-2 bg-slate-50 border-b border-slate-200 flex items-center justify-between">
                      <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500">Daily cash / bank running balance</span>
                      <span className="text-[10px] text-slate-400">Opening → Closing</span>
                    </div>
                    <div className="max-h-44 overflow-y-auto divide-y divide-slate-100">
                      {chartDailyBalances.map((balance) => (
                        <button
                          type="button"
                          key={balance.date}
                          onClick={() => setSelectedGraphDate(balance.date === selectedGraphDate ? '' : balance.date)}
                          className={`w-full px-3 py-2 flex items-center justify-between text-xs text-left hover:bg-indigo-50 ${balance.date === selectedGraphDate ? 'bg-indigo-50' : 'bg-white'}`}
                        >
                          <span className="font-semibold text-slate-700">{formatDate(balance.date)}</span>
                          <span className="font-mono text-slate-600">
                            ₹{Number(balance.opening_balance).toLocaleString('en-IN', { minimumFractionDigits: 2 })} {balance.opening_balance_type}
                            <span className="mx-2 text-slate-300">→</span>
                            <span className="font-bold text-indigo-700">₹{Number(balance.closing_balance).toLocaleString('en-IN', { minimumFractionDigits: 2 })} {balance.closing_balance_type}</span>
                          </span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
      </>
      )}

      {/* Voucher Detail Modal */}
      {isModalOpen && selectedVoucher && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-sm flex items-center justify-center p-3 sm:p-6">
          <div className="bg-white w-full max-w-6xl max-h-[94vh] rounded-2xl shadow-2xl border border-slate-200 overflow-hidden animate-in fade-in zoom-in-95 flex flex-col">
            <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200 bg-slate-900 text-white">
              <div>
                <span className="text-[10px] font-bold text-indigo-300 uppercase tracking-[0.16em]">Day Book · Voucher Detail</span>
                <h2 className="text-2xl font-bold mt-0.5">{selectedVoucher.voucher_number}</h2>
              </div>
              <button
                onClick={() => setIsModalOpen(false)}
                className="p-2 text-slate-300 hover:text-white hover:bg-white/10 rounded-xl"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-6 space-y-5 overflow-y-auto">
              <div className="grid grid-cols-2 md:grid-cols-5 gap-px bg-slate-200 rounded-xl overflow-hidden border border-slate-200">
                <div className="p-4 bg-white">
                  <span className="text-slate-400 text-xs">Date</span>
                  <p className="font-semibold text-slate-800 mt-1">{new Date(selectedVoucher.voucher_date).toLocaleDateString()}</p>
                </div>
                <div className="p-4 bg-white">
                  <span className="text-slate-400 text-xs">Voucher Type</span>
                  <p className="font-semibold text-slate-800 mt-1">{selectedVoucher.voucher_type_name}</p>
                </div>
                <div className="p-4 bg-white">
                  <span className="text-slate-400 text-xs">Reference</span>
                  <p className="font-semibold text-slate-800 mt-1">{selectedVoucher.reference_number || 'N/A'}</p>
                </div>
                <div className="p-4 bg-white">
                  <span className="text-slate-400 text-xs">Posted By</span>
                  <p className="font-semibold text-slate-800 mt-1">{selectedVoucher.created_by_name || 'System'}</p>
                </div>
                <div className="p-4 bg-white">
                  <span className="text-slate-400 text-xs">Status</span>
                  <p className="font-semibold text-emerald-600 mt-1">{selectedVoucher.is_posted ? 'Posted' : 'Draft'}</p>
                </div>
                <div className="col-span-2 md:col-span-5 p-4 bg-white">
                  <span className="text-slate-400 text-xs">Voucher Narration</span>
                  <p className="font-medium text-slate-800 mt-1">{selectedVoucher.narration || 'No narration recorded'}</p>
                </div>
              </div>

              <div>
                <div className="flex items-center justify-between mb-2">
                  <h3 className="text-sm font-bold text-slate-900 uppercase tracking-wider">Particulars / Accounting Lines</h3>
                  <span className="text-xs text-slate-400">Full double-entry view</span>
                </div>
                <table className="w-full text-left text-sm border-collapse border border-slate-200 rounded-xl overflow-hidden">
                  <thead className="bg-slate-50 text-xs uppercase font-semibold text-slate-600 border-b border-slate-200">
                    <tr>
                      <th className="py-3 px-4">#</th>
                      <th className="py-3 px-4">Account / Ledger</th>
                      <th className="py-3 px-4">Group / Nature</th>
                      <th className="py-3 px-4 text-right">Debit (₹)</th>
                      <th className="py-3 px-4 text-right">Credit (₹)</th>
                      <th className="py-3 px-4">Narration</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {selectedVoucher.lines?.map((line, idx) => (
                      <tr key={idx} className="hover:bg-slate-50">
                        <td className="py-3 px-4 text-slate-400 text-xs">{line.line_number}</td>
                        <td className="py-3 px-4 font-semibold text-slate-800">
                          {line.ledger_name}
                          <span className="block text-xs font-mono text-slate-400">{line.ledger_code}</span>
                        </td>
                        <td className="py-3 px-4 text-xs text-slate-500">
                          {line.group_name || '-'}
                          <span className="block uppercase text-[10px] text-slate-400">{line.nature || '-'}</span>
                        </td>
                        <td className="py-3 px-4 text-right font-mono font-medium text-rose-700">
                          {parseFloat(line.debit_amount) > 0 ? `₹${parseFloat(line.debit_amount).toFixed(2)}` : '-'}
                        </td>
                        <td className="py-3 px-4 text-right font-mono font-medium text-emerald-700">
                          {parseFloat(line.credit_amount) > 0 ? `₹${parseFloat(line.credit_amount).toFixed(2)}` : '-'}
                        </td>
                        <td className="py-3 px-4 text-xs text-slate-500">{line.narration || '-'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

            </div>

            <div className="px-6 py-4 border-t border-slate-200 bg-slate-50 flex justify-between items-center">
              <p className="text-xs text-slate-500">Debit and credit totals must balance for a posted voucher.</p>
              <div className="flex items-center gap-2">
                {selectedVoucher.source_module !== 'SALES_INVOICE' && selectedVoucher.source_module !== 'PURCHASE_INVOICE' && selectedVoucher.source_module !== 'PURCHASE_BILL' && (
                  <button
                    onClick={() => {
                      const v = selectedVoucher;
                      setIsModalOpen(false);
                      handleOpenEditVoucherModal(v);
                    }}
                    className="px-4 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-sm font-semibold flex items-center gap-1.5 transition"
                  >
                    <Edit2 className="w-4 h-4" />
                    Edit Voucher
                  </button>
                )}
                <button
                  onClick={() => setIsModalOpen(false)}
                  className="px-4 py-2 bg-slate-900 hover:bg-slate-800 text-white rounded-xl text-sm font-semibold transition"
                >
                  Close View
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Manual Voucher Creation Modal */}
      {isNewVoucherOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white w-full max-w-3xl rounded-2xl shadow-xl border border-slate-200 overflow-hidden animate-in fade-in zoom-in-95">
            <div className="flex items-center justify-between p-6 border-b border-slate-100 bg-slate-50/50">
              <div>
                <span className="text-xs font-bold text-indigo-600 uppercase tracking-wider">Double-Entry Accounting</span>
                <h2 className="text-xl font-bold text-slate-900 mt-0.5">Record Manual Voucher</h2>
              </div>
              <button onClick={() => setIsNewVoucherOpen(false)} className="p-2 text-slate-400 hover:text-slate-600">
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleCreateVoucher} className="p-6 space-y-4">
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-slate-600 mb-1">Voucher Type</label>
                  <select
                    value={newVoucherForm.voucher_type_code}
                    onChange={(e) => setNewVoucherForm({ ...newVoucherForm, voucher_type_code: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-200 rounded-xl text-sm bg-slate-50 focus:bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                  >
                    <option value="JOURNAL">Journal Voucher</option>
                    <option value="CONTRA">Contra (Bank / Cash)</option>
                    <option value="PAYMENT">Payment Voucher</option>
                    <option value="RECEIPT">Receipt Voucher</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-600 mb-1">Date</label>
                  <input
                    type="date"
                    value={newVoucherForm.voucher_date}
                    onChange={(e) => setNewVoucherForm({ ...newVoucherForm, voucher_date: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-200 rounded-xl text-sm bg-slate-50 focus:bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                    required
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-600 mb-1">Reference No</label>
                  <input
                    type="text"
                    placeholder="Ref / Chq / Voucher No"
                    value={newVoucherForm.reference_number}
                    onChange={(e) => setNewVoucherForm({ ...newVoucherForm, reference_number: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-200 rounded-xl text-sm bg-slate-50 focus:bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-2">Voucher Entries (Debits must equal Credits)</label>
                <div className="space-y-2">
                  {newVoucherForm.lines.map((l, idx) => (
                    <div key={idx} className="grid grid-cols-12 gap-2 items-center bg-slate-50 p-2 rounded-xl border border-slate-200/60">
                      <div className="col-span-5">
                        <select
                          value={l.ledger_id}
                          onChange={(e) => {
                            const updated = [...newVoucherForm.lines];
                            updated[idx].ledger_id = e.target.value;
                            setNewVoucherForm({ ...newVoucherForm, lines: updated });
                          }}
                          className="w-full px-2.5 py-1.5 border border-slate-200 rounded-lg text-xs bg-white"
                          required
                        >
                          <option value="">Select Ledger Account...</option>
                          {ledgersList.map(led => (
                            <option key={led.ledger_id} value={led.ledger_id}>
                              {led.ledger_name} ({led.group_name})
                            </option>
                          ))}
                        </select>
                      </div>
                      <div className="col-span-3">
                        <input
                          type="number"
                          step="0.01"
                          placeholder="Debit (₹)"
                          value={l.debit_amount}
                          onChange={(e) => {
                            const updated = [...newVoucherForm.lines];
                            updated[idx].debit_amount = e.target.value;
                            if (parseFloat(e.target.value) > 0) updated[idx].credit_amount = '';
                            setNewVoucherForm({ ...newVoucherForm, lines: updated });
                          }}
                          className="w-full px-2.5 py-1.5 border border-slate-200 rounded-lg text-xs font-mono bg-white"
                        />
                      </div>
                      <div className="col-span-3">
                        <input
                          type="number"
                          step="0.01"
                          placeholder="Credit (₹)"
                          value={l.credit_amount}
                          onChange={(e) => {
                            const updated = [...newVoucherForm.lines];
                            updated[idx].credit_amount = e.target.value;
                            if (parseFloat(e.target.value) > 0) updated[idx].debit_amount = '';
                            setNewVoucherForm({ ...newVoucherForm, lines: updated });
                          }}
                          className="w-full px-2.5 py-1.5 border border-slate-200 rounded-lg text-xs font-mono bg-white"
                        />
                      </div>
                      <div className="col-span-1 text-center">
                        {newVoucherForm.lines.length > 2 && (
                          <button
                            type="button"
                            onClick={() => {
                              const updated = newVoucherForm.lines.filter((_, i) => i !== idx);
                              setNewVoucherForm({ ...newVoucherForm, lines: updated });
                            }}
                            className="text-rose-500 hover:text-rose-700 text-xs font-bold"
                          >
                            ✕
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>

                <button
                  type="button"
                  onClick={() => setNewVoucherForm({
                    ...newVoucherForm,
                    lines: [...newVoucherForm.lines, { ledger_id: '', debit_amount: '', credit_amount: '', narration: '' }]
                  })}
                  className="mt-2 text-xs font-semibold text-indigo-600 hover:text-indigo-800 flex items-center gap-1"
                >
                  <Plus className="w-3.5 h-3.5" /> Add Another Line
                </button>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">Narration</label>
                <textarea
                  rows="2"
                  placeholder="Enter detailed narration / business remarks..."
                  value={newVoucherForm.narration}
                  onChange={(e) => setNewVoucherForm({ ...newVoucherForm, narration: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-200 rounded-xl text-sm bg-slate-50 focus:bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                ></textarea>
              </div>

              <div className="p-4 border-t border-slate-100 flex justify-end gap-3">
                <button
                  type="button"
                  onClick={() => setIsNewVoucherOpen(false)}
                  className="px-4 py-2 border border-slate-200 rounded-xl text-sm font-semibold hover:bg-slate-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-5 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-sm font-semibold shadow-sm transition"
                >
                  Post Voucher
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
      {/* Edit Voucher Modal */}
      {editingVoucher && editVoucherForm && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white w-full max-w-3xl rounded-2xl shadow-xl border border-slate-200 overflow-hidden animate-in fade-in zoom-in-95">
            <div className="flex items-center justify-between p-6 border-b border-slate-100 bg-slate-50/50">
              <div>
                <span className="text-xs font-bold text-indigo-600 uppercase tracking-wider">
                  Edit Voucher · {editingVoucher.voucher_type_name || editingVoucher.voucher_type_code}
                </span>
                <h2 className="text-xl font-bold text-slate-900 mt-0.5">
                  Voucher #{editingVoucher.voucher_number}
                </h2>
              </div>
              <button
                onClick={() => {
                  setEditingVoucher(null);
                  setEditVoucherForm(null);
                }}
                className="p-2 text-slate-400 hover:text-slate-600 rounded-lg hover:bg-slate-100"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleUpdateVoucher} className="p-6 space-y-4 max-h-[80vh] overflow-y-auto">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-slate-600 mb-1">Voucher Date *</label>
                  <input
                    type="date"
                    required
                    value={editVoucherForm.voucher_date}
                    onChange={(e) => setEditVoucherForm({ ...editVoucherForm, voucher_date: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-200 rounded-xl text-sm bg-slate-50 focus:bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-600 mb-1">Reference No</label>
                  <input
                    type="text"
                    placeholder="Ref / Chq / Voucher No"
                    value={editVoucherForm.reference_number}
                    onChange={(e) => setEditVoucherForm({ ...editVoucherForm, reference_number: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-200 rounded-xl text-sm bg-slate-50 focus:bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                  />
                </div>
              </div>

              <div>
                <div className="flex items-center justify-between mb-2">
                  <label className="block text-xs font-semibold text-slate-600">
                    Double-Entry Ledger Lines (Debits must equal Credits)
                  </label>
                  <div className="text-xs">
                    <span className="text-slate-500 mr-2">
                      Dr: <strong className="text-rose-600 font-mono">₹{editVoucherTotals.dr.toFixed(2)}</strong>
                    </span>
                    <span className="text-slate-500 mr-2">
                      Cr: <strong className="text-emerald-600 font-mono">₹{editVoucherTotals.cr.toFixed(2)}</strong>
                    </span>
                    <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                      editVoucherTotals.balanced
                        ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                        : 'bg-rose-50 text-rose-700 border border-rose-200'
                    }`}>
                      {editVoucherTotals.balanced ? 'Balanced' : `Diff: ₹${editVoucherTotals.diff.toFixed(2)}`}
                    </span>
                  </div>
                </div>

                <div className="space-y-2">
                  {editVoucherForm.lines.map((l, idx) => (
                    <div key={idx} className="grid grid-cols-12 gap-2 items-center bg-slate-50 p-2.5 rounded-xl border border-slate-200/60">
                      <div className="col-span-5">
                        <select
                          value={l.ledger_id}
                          onChange={(e) => {
                            const updated = [...editVoucherForm.lines];
                            updated[idx].ledger_id = e.target.value;
                            setEditVoucherForm({ ...editVoucherForm, lines: updated });
                          }}
                          className="w-full px-2.5 py-1.5 border border-slate-200 rounded-lg text-xs bg-white focus:ring-2 focus:ring-indigo-500/20"
                          required
                        >
                          <option value="">Select Ledger Account...</option>
                          {ledgersList.map(led => (
                            <option key={led.ledger_id} value={led.ledger_id}>
                              {led.ledger_name} ({led.group_name})
                            </option>
                          ))}
                        </select>
                      </div>
                      <div className="col-span-3">
                        <input
                          type="number"
                          step="0.01"
                          placeholder="Debit (₹)"
                          value={l.debit_amount}
                          onChange={(e) => {
                            const updated = [...editVoucherForm.lines];
                            updated[idx].debit_amount = e.target.value;
                            if (parseFloat(e.target.value) > 0) updated[idx].credit_amount = '';
                            setEditVoucherForm({ ...editVoucherForm, lines: updated });
                          }}
                          className="w-full px-2.5 py-1.5 border border-slate-200 rounded-lg text-xs font-mono bg-white focus:ring-2 focus:ring-indigo-500/20"
                        />
                      </div>
                      <div className="col-span-3">
                        <input
                          type="number"
                          step="0.01"
                          placeholder="Credit (₹)"
                          value={l.credit_amount}
                          onChange={(e) => {
                            const updated = [...editVoucherForm.lines];
                            updated[idx].credit_amount = e.target.value;
                            if (parseFloat(e.target.value) > 0) updated[idx].debit_amount = '';
                            setEditVoucherForm({ ...editVoucherForm, lines: updated });
                          }}
                          className="w-full px-2.5 py-1.5 border border-slate-200 rounded-lg text-xs font-mono bg-white focus:ring-2 focus:ring-indigo-500/20"
                        />
                      </div>
                      <div className="col-span-1 text-center">
                        {editVoucherForm.lines.length > 2 && (
                          <button
                            type="button"
                            onClick={() => {
                              const updated = editVoucherForm.lines.filter((_, i) => i !== idx);
                              setEditVoucherForm({ ...editVoucherForm, lines: updated });
                            }}
                            className="text-rose-500 hover:text-rose-700 text-xs font-bold"
                            title="Remove Line"
                          >
                            ✕
                          </button>
                        )}
                      </div>
                      <div className="col-span-12">
                        <input
                          type="text"
                          placeholder="Line Narration (optional)"
                          value={l.narration || ''}
                          onChange={(e) => {
                            const updated = [...editVoucherForm.lines];
                            updated[idx].narration = e.target.value;
                            setEditVoucherForm({ ...editVoucherForm, lines: updated });
                          }}
                          className="w-full px-2.5 py-1 text-[11px] border border-slate-200 rounded-lg bg-white/70 focus:bg-white text-slate-600"
                        />
                      </div>
                    </div>
                  ))}
                </div>

                <button
                  type="button"
                  onClick={() => setEditVoucherForm({
                    ...editVoucherForm,
                    lines: [...editVoucherForm.lines, { ledger_id: '', debit_amount: '', credit_amount: '', narration: '' }]
                  })}
                  className="mt-2 text-xs font-semibold text-indigo-600 hover:text-indigo-800 flex items-center gap-1"
                >
                  <Plus className="w-3.5 h-3.5" /> Add Another Line
                </button>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">Narration</label>
                <textarea
                  rows="2"
                  placeholder="Enter detailed narration / business remarks..."
                  value={editVoucherForm.narration}
                  onChange={(e) => setEditVoucherForm({ ...editVoucherForm, narration: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-200 rounded-xl text-sm bg-slate-50 focus:bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                ></textarea>
              </div>

              <div className="p-4 border-t border-slate-100 flex justify-end gap-3">
                <button
                  type="button"
                  onClick={() => {
                    setEditingVoucher(null);
                    setEditVoucherForm(null);
                  }}
                  className="px-4 py-2 border border-slate-200 rounded-xl text-sm font-semibold hover:bg-slate-50 transition"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingEditVoucher || !editVoucherTotals.balanced}
                  className="px-5 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-sm font-semibold shadow-sm transition disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {savingEditVoucher ? 'Updating...' : 'Update Voucher & Ledger'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};

export default DayBook;
