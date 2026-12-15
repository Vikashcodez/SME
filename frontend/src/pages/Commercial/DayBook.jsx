import { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { useFinancialYear } from '../../context/FinancialYearContext';
import { accounting as accountingApi } from '../../services/api';
import TectumBreadcrumb from '../../components/layout/TectumBreadcrumb';
import TectumFooter from '../../components/layout/TectumFooter';
import { formatINR, formatAmount, formatDisplayDate, downloadCsv } from '../../utils/formatters';
import toast from 'react-hot-toast';
import {
  ArrowLeft,
  Calendar,
  CalendarRange,
  ChevronLeft,
  ChevronRight,
  Search,
  Download,
  RefreshCw,
  Plus,
  Edit2,
  Eye,
  X,
  Lock
} from 'lucide-react';

const shiftIsoDate = (isoDate, deltaDays) => {
  const base = isoDate ? new Date(`${isoDate}T00:00:00`) : new Date();
  if (Number.isNaN(base.getTime())) return new Date().toISOString().split('T')[0];
  base.setDate(base.getDate() + deltaDays);
  const y = base.getFullYear();
  const m = String(base.getMonth() + 1).padStart(2, '0');
  const d = String(base.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
};

const toIsoDateOnly = (raw) => {
  if (!raw) return '';
  if (raw instanceof Date) {
    const y = raw.getFullYear();
    const m = String(raw.getMonth() + 1).padStart(2, '0');
    const d = String(raw.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
  return String(raw).split('T')[0];
};

const buildCalendarDates = (startStr, endStr) => {
  if (!startStr || !endStr) return [];
  const [sy, sm, sd] = startStr.split('-').map(Number);
  const [ey, em, ed] = endStr.split('-').map(Number);
  if (!sy || !sm || !sd || !ey || !em || !ed) return [];
  const cur = new Date(sy, sm - 1, sd);
  const end = new Date(ey, em - 1, ed);
  const dates = [];
  let guard = 0;
  while (cur <= end && guard < 40) {
    const y = cur.getFullYear();
    const m = String(cur.getMonth() + 1).padStart(2, '0');
    const d = String(cur.getDate()).padStart(2, '0');
    dates.push(`${y}-${m}-${d}`);
    cur.setDate(cur.getDate() + 1);
    guard += 1;
  }
  return dates;
};

const computeVoucherIncomeExpense = (voucher) => {
  let income = 0;
  let expense = 0;
  for (const line of voucher?.lines || []) {
    const dr = parseFloat(line.debit_amount) || 0;
    const cr = parseFloat(line.credit_amount) || 0;
    if (line.nature === 'INCOME') income += cr - dr;
    else if (line.nature === 'EXPENSE') expense += dr - cr;
  }
  return { income, expense };
};

const getSecondaryAccountLabel = (voucher) => {
  if (!voucher) return '—';
  const lines = Array.isArray(voucher.lines) ? voucher.lines : [];
  if (lines.length === 0) return voucher.particulars || '—';
  const otherLines = lines.filter((l) => l.ledger_name && l.ledger_name !== voucher.particulars);
  if (otherLines.length > 0) {
    const names = Array.from(new Set(otherLines.map((l) => l.ledger_name)));
    return names.join(', ');
  }
  return lines[0]?.ledger_name || voucher.particulars || '—';
};

const DayBook = () => {
  const { user, isBranchAdmin } = useAuth();
  const { financialYears, activeFY, switchFinancialYear, getDefaultRangeForFY } = useFinancialYear();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const companyId = user?.company_id;
  const branchIdParam = user?.branch_id || undefined;
  const homePath = isBranchAdmin ? '/branch-dashboard' : '/company-dashboard';

  const urlStage = searchParams.get('stage');
  const urlFy = searchParams.get('fy');
  const urlMonth = searchParams.get('month');
  const urlDate = searchParams.get('date');
  const urlType = searchParams.get('type');
  const urlQuery = searchParams.get('q');
  const urlVoucherId = searchParams.get('voucher');

  const defaultDay = getDefaultRangeForFY().asOnDate;

  // Tally Menu-Style 3-Stage State (NO inline expansion): 'MONTHS' -> 'DAYS' -> 'TRANSACTIONS'
  const [stage, setStage] = useState(() => {
    if (urlVoucherId || urlDate || urlStage === 'transactions') return 'TRANSACTIONS';
    if (urlMonth || urlStage === 'days') return 'DAYS';
    return 'MONTHS';
  });
  const [selectedFyId, setSelectedFyId] = useState(urlFy || '');
  const [activeMonthKey, setActiveMonthKey] = useState(urlMonth || '');
  const [selectedDate, setSelectedDate] = useState(urlDate || defaultDay);
  const [selectedType, setSelectedType] = useState(urlType || '');
  const [searchQuery, setSearchQuery] = useState(urlQuery || '');
  const [showZeroDays, setShowZeroDays] = useState(true);

  const [selectedMonthRowKey, setSelectedMonthRowKey] = useState(urlMonth || '');
  const [selectedDayRowDate, setSelectedDayRowDate] = useState(urlDate || '');
  const [selectedRowVoucherId, setSelectedRowVoucherId] = useState(urlVoucherId || '');

  const [monthlyLoading, setMonthlyLoading] = useState(false);
  const [monthlySummary, setMonthlySummary] = useState({
    financial_year: null,
    months: [],
    pnl_overview: null
  });
  const [monthVouchersCache, setMonthVouchersCache] = useState({});
  const [monthLoading, setMonthLoading] = useState(false);

  const [dayLoading, setDayLoading] = useState(false);
  const [dayVouchers, setDayVouchers] = useState([]);

  // Voucher Detail Modal
  const [detailVoucher, setDetailVoucher] = useState(null);
  const [isModalOpen, setIsModalOpen] = useState(false);

  // Edit Voucher Modal
  const [editingVoucher, setEditingVoucher] = useState(null);
  const [editVoucherForm, setEditVoucherForm] = useState(null);
  const [savingEditVoucher, setSavingEditVoucher] = useState(false);

  // New Manual Voucher Modal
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

  const dateInputRef = useRef(null);
  const prevTopFyRef = useRef(activeFY?.financial_year_id ? String(activeFY.financial_year_id) : '');

  const effectiveFyId = selectedFyId || activeFY?.financial_year_id || '';

  // Sync DayBook whenever top-bar Financial Year changes
  useEffect(() => {
    const nextFyId = activeFY?.financial_year_id ? String(activeFY.financial_year_id) : '';
    if (!nextFyId) return;
    if (!prevTopFyRef.current) {
      prevTopFyRef.current = nextFyId;
      return;
    }
    if (prevTopFyRef.current !== nextFyId) {
      prevTopFyRef.current = nextFyId;
      Promise.resolve().then(() => {
        setSelectedFyId(nextFyId);
        setActiveMonthKey('');
        setSelectedMonthRowKey('');
        setMonthVouchersCache({});
        setStage('MONTHS');
        const range = getDefaultRangeForFY(activeFY);
        if (range?.asOnDate) setSelectedDate(range.asOnDate);
      });
    }
  }, [activeFY, getDefaultRangeForFY]);
  const currentFyObj = useMemo(
    () =>
      financialYears.find((f) => String(f.financial_year_id) === String(effectiveFyId)) ||
      monthlySummary.financial_year ||
      activeFY,
    [financialYears, effectiveFyId, monthlySummary.financial_year, activeFY]
  );

  // Sync URL query params cleanly so state survives voucher view/return
  useEffect(() => {
    const next = new URLSearchParams();
    next.set('stage', stage.toLowerCase());
    if (effectiveFyId) next.set('fy', String(effectiveFyId));
    if (activeMonthKey) next.set('month', activeMonthKey);
    if (stage === 'TRANSACTIONS' && selectedDate) next.set('date', selectedDate);
    if (selectedType) next.set('type', selectedType);
    if (searchQuery) next.set('q', searchQuery);
    if (stage === 'TRANSACTIONS' && selectedRowVoucherId) {
      next.set('voucher', String(selectedRowVoucherId));
    }
    setSearchParams(next, { replace: true });
  }, [
    stage,
    effectiveFyId,
    activeMonthKey,
    selectedDate,
    selectedType,
    searchQuery,
    selectedRowVoucherId,
    setSearchParams
  ]);

  const fetchMonthlyOverview = useCallback(async () => {
    if (!companyId) return;
    try {
      setMonthlyLoading(true);
      const res = await accountingApi.getDayBookMonthlySummary({
        company_id: companyId,
        branch_id: branchIdParam,
        financial_year_id: effectiveFyId || undefined,
        voucher_type: selectedType || undefined
      });
      if (res.data?.data) {
        setMonthlySummary(res.data.data);
      }
    } catch (err) {
      console.error(err);
      toast.error('Failed to load Financial Year months');
    } finally {
      setMonthlyLoading(false);
    }
  }, [companyId, branchIdParam, effectiveFyId, selectedType]);

  const monthsList = useMemo(() => monthlySummary.months || [], [monthlySummary.months]);

  const activeMonthObj = useMemo(() => {
    if (!activeMonthKey) return null;
    return monthsList.find((m) => m.start_date.slice(0, 7) === activeMonthKey) || null;
  }, [monthsList, activeMonthKey]);

  const fetchMonthVouchers = useCallback(
    async (monthObj, force = false) => {
      if (!companyId || !monthObj?.start_date || !monthObj?.end_date) return;
      const mKey = monthObj.start_date.slice(0, 7);
      const cacheKey = `${mKey}::${selectedType || 'ALL'}`;
      if (!force && monthVouchersCache[cacheKey]) return;

      try {
        setMonthLoading(true);
        const res = await accountingApi.getDayBook({
          company_id: companyId,
          branch_id: branchIdParam,
          financial_year_id: effectiveFyId || undefined,
          from_date: monthObj.start_date,
          to_date: monthObj.end_date,
          voucher_type: selectedType || undefined
        });
        const vouchers = res.data?.data?.vouchers || [];
        setMonthVouchersCache((prev) => ({ ...prev, [cacheKey]: vouchers }));
      } catch (err) {
        console.error(err);
        toast.error(`Failed to load entries for ${monthObj.month_label}`);
      } finally {
        setMonthLoading(false);
      }
    },
    [companyId, branchIdParam, effectiveFyId, selectedType, monthVouchersCache]
  );

  const fetchDayTransactions = useCallback(async () => {
    if (!companyId || !selectedDate) return;
    try {
      setDayLoading(true);
      const res = await accountingApi.getDayBook({
        company_id: companyId,
        branch_id: branchIdParam,
        financial_year_id: effectiveFyId || undefined,
        from_date: selectedDate,
        to_date: selectedDate,
        voucher_type: selectedType || undefined
      });
      setDayVouchers(res.data?.data?.vouchers || []);
    } catch (err) {
      console.error(err);
      toast.error('Failed to load day transactions');
    } finally {
      setDayLoading(false);
    }
  }, [companyId, branchIdParam, effectiveFyId, selectedDate, selectedType]);

  const fetchLedgers = useCallback(async () => {
    if (!companyId) return;
    try {
      const res = await accountingApi.getLedgers({ company_id: companyId, branch_id: branchIdParam, minimal: 'true' });
      setLedgersList(res.data?.data || []);
    } catch (err) {
      console.error(err);
    }
  }, [companyId, branchIdParam]);

  useEffect(() => {
    fetchMonthlyOverview();
  }, [fetchMonthlyOverview]);

  useEffect(() => {
    if (stage === 'DAYS' && activeMonthObj) {
      fetchMonthVouchers(activeMonthObj);
    }
  }, [stage, activeMonthObj, fetchMonthVouchers]);

  useEffect(() => {
    if (stage === 'TRANSACTIONS') {
      fetchDayTransactions();
    }
  }, [stage, fetchDayTransactions]);

  // Lazy-load ledgers only when New/Edit Voucher modal is opened
  useEffect(() => {
    if ((isNewVoucherOpen || editingVoucher) && ledgersList.length === 0) {
      fetchLedgers();
    }
  }, [isNewVoucherOpen, editingVoucher, ledgersList.length, fetchLedgers]);

  const matchesSearchFilter = useCallback(
    (v) => {
      const q = searchQuery.trim().toLowerCase();
      if (!q) return true;
      const acctStr = getSecondaryAccountLabel(v).toLowerCase();
      const lineMatch = (v.lines || []).some((l) =>
        String(l.ledger_name || '').toLowerCase().includes(q)
      );
      return (
        String(v.voucher_number || '').toLowerCase().includes(q) ||
        String(v.voucher_type_name || v.voucher_type_code || '').toLowerCase().includes(q) ||
        String(v.particulars || '').toLowerCase().includes(q) ||
        String(v.narration || '').toLowerCase().includes(q) ||
        acctStr.includes(q) ||
        lineMatch
      );
    },
    [searchQuery]
  );

  // Stage 1: Selected Month Row
  const activeMonthRow = useMemo(() => {
    if (monthsList.length === 0) return null;
    return (
      monthsList.find((m) => m.start_date.slice(0, 7) === selectedMonthRowKey) || monthsList[0]
    );
  }, [monthsList, selectedMonthRowKey]);

  const maxMonthFlow = useMemo(() => {
    const vals = monthsList.flatMap((m) => [
      Math.max(0, parseFloat(m.income || 0)),
      Math.max(0, parseFloat(m.expense || 0))
    ]);
    return Math.max(1, ...vals);
  }, [monthsList]);

  // Stage 2: Build 28/30/31-day breakdown for activeMonthObj
  const monthDaysList = useMemo(() => {
    if (!activeMonthObj) return [];
    const mKey = activeMonthObj.start_date.slice(0, 7);
    const cacheKey = `${mKey}::${selectedType || 'ALL'}`;
    const rawVouchers = monthVouchersCache[cacheKey] || [];
    const vouchers = rawVouchers.filter(matchesSearchFilter);

    const byDate = new Map();
    for (const v of vouchers) {
      const dStr = toIsoDateOnly(v.voucher_date);
      if (!dStr) continue;
      if (!byDate.has(dStr)) byDate.set(dStr, []);
      byDate.get(dStr).push(v);
    }

    return buildCalendarDates(activeMonthObj.start_date, activeMonthObj.end_date).map((dStr) => {
      const list = byDate.get(dStr) || [];
      let income = 0;
      let expense = 0;
      let volume = 0;
      for (const v of list) {
        const ie = computeVoucherIncomeExpense(v);
        income += ie.income;
        expense += ie.expense;
        volume += parseFloat(v.total_debit || v.total_credit || 0);
      }
      return {
        date: dStr,
        vouchers: list,
        voucherCount: list.length,
        income,
        expense,
        net: income - expense,
        volume
      };
    });
  }, [activeMonthObj, monthVouchersCache, selectedType, matchesSearchFilter]);

  const visibleMonthDays = useMemo(
    () => (showZeroDays ? monthDaysList : monthDaysList.filter((d) => d.voucherCount > 0)),
    [showZeroDays, monthDaysList]
  );

  const selectedDayObj = useMemo(() => {
    if (visibleMonthDays.length === 0) return null;
    return visibleMonthDays.find((d) => d.date === selectedDayRowDate) || visibleMonthDays[0];
  }, [visibleMonthDays, selectedDayRowDate]);

  // Stage 3: Day Transactions filtered list
  const filteredDayVouchers = useMemo(
    () => dayVouchers.filter(matchesSearchFilter),
    [dayVouchers, matchesSearchFilter]
  );

  const selectedDayTotals = useMemo(() => {
    let income = 0;
    let expense = 0;
    let volume = 0;
    for (const v of filteredDayVouchers) {
      const ie = computeVoucherIncomeExpense(v);
      income += ie.income;
      expense += ie.expense;
      volume += parseFloat(v.total_debit || v.total_credit || 0);
    }
    return { income, expense, volume, net: income - expense };
  }, [filteredDayVouchers]);

  const selectedRowVoucher = useMemo(
    () =>
      filteredDayVouchers.find((v) => String(v.voucher_id) === String(selectedRowVoucherId)) ||
      filteredDayVouchers[0] ||
      null,
    [filteredDayVouchers, selectedRowVoucherId]
  );

  // Navigation Actions between the 3 Stages
  const openMonthDaysStage = useCallback(
    (monthObj) => {
      if (!monthObj) return;
      const mKey = monthObj.start_date.slice(0, 7);
      setActiveMonthKey(mKey);
      setSelectedMonthRowKey(mKey);
      setSelectedDayRowDate(monthObj.start_date);
      setStage('DAYS');
      fetchMonthVouchers(monthObj);
    },
    [fetchMonthVouchers]
  );

  const openDayTransactionsStage = useCallback((dateStr, monthKeyOverride) => {
    if (!dateStr) return;
    setSelectedDate(dateStr);
    setSelectedDayRowDate(dateStr);
    if (monthKeyOverride) {
      setActiveMonthKey(monthKeyOverride);
    } else if (!activeMonthKey && dateStr.length >= 7) {
      setActiveMonthKey(dateStr.slice(0, 7));
    }
    setSelectedRowVoucherId('');
    setStage('TRANSACTIONS');
  }, [activeMonthKey]);

  const stepBackStage = useCallback(() => {
    if (stage === 'TRANSACTIONS') {
      if (activeMonthObj || activeMonthKey) {
        setStage('DAYS');
        setSelectedDayRowDate(selectedDate);
        return true;
      }
      setStage('MONTHS');
      return true;
    }
    if (stage === 'DAYS') {
      setStage('MONTHS');
      return true;
    }
    return false;
  }, [stage, activeMonthObj, activeMonthKey, selectedDate]);

  const handleOpenVoucherModal = useCallback(async (v) => {
    if (!v) return;
    setSelectedRowVoucherId(String(v.voucher_id));
    try {
      const res = await accountingApi.getVoucherById(v.voucher_id);
      setDetailVoucher(res.data?.data || v);
      setIsModalOpen(true);
    } catch (err) {
      console.error(err);
      toast.error('Failed to load voucher details');
    }
  }, []);

  const handleOpenEditVoucherModal = async (v) => {
    try {
      setDayLoading(true);
      const res = await accountingApi.getVoucherById(v.voucher_id);
      const voucherData = res.data.data;
      if (
        voucherData.source_module === 'SALES_INVOICE' ||
        voucherData.source_module === 'PURCHASE_INVOICE' ||
        voucherData.source_module === 'PURCHASE_BILL'
      ) {
        toast.error(
          `This voucher was automatically posted by ${voucherData.source_module}. Please edit it via that module.`
        );
        return;
      }
      setEditingVoucher(voucherData);
      setEditVoucherForm({
        voucher_date: voucherData.voucher_date ? voucherData.voucher_date.split('T')[0] : '',
        narration: voucherData.narration || '',
        reference_number: voucherData.reference_number || '',
        lines: (voucherData.lines || []).map((l) => ({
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
      setDayLoading(false);
    }
  };

  const refreshActiveData = useCallback(() => {
    fetchMonthlyOverview();
    setMonthVouchersCache({});
    if (stage === 'DAYS' && activeMonthObj) {
      fetchMonthVouchers(activeMonthObj, true);
    }
    if (stage === 'TRANSACTIONS') {
      fetchDayTransactions();
    }
  }, [stage, activeMonthObj, fetchMonthlyOverview, fetchMonthVouchers, fetchDayTransactions]);

  const handleUpdateVoucher = async (e) => {
    e.preventDefault();
    if (!editVoucherForm || !editingVoucher) return;
    try {
      const parsedLines = editVoucherForm.lines
        .filter((l) => l.ledger_id && (parseFloat(l.debit_amount) > 0 || parseFloat(l.credit_amount) > 0))
        .map((l) => ({
          ledger_id: parseInt(l.ledger_id, 10),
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
        toast.error(
          `Voucher is not balanced! Total Debit (${formatINR(totalDr)}) must equal Total Credit (${formatINR(totalCr)})`
        );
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

      toast.success('Voucher updated successfully!');
      setEditingVoucher(null);
      setEditVoucherForm(null);
      refreshActiveData();
    } catch (err) {
      console.error(err);
      toast.error(err.response?.data?.message || 'Failed to update voucher');
    } finally {
      setSavingEditVoucher(false);
    }
  };

  const handleCreateVoucher = async (e) => {
    e.preventDefault();
    try {
      const parsedLines = newVoucherForm.lines
        .filter((l) => l.ledger_id && (parseFloat(l.debit_amount) > 0 || parseFloat(l.credit_amount) > 0))
        .map((l) => ({
          ledger_id: parseInt(l.ledger_id, 10),
          debit_amount: parseFloat(l.debit_amount) || 0,
          credit_amount: parseFloat(l.credit_amount) || 0,
          narration: l.narration
        }));

      const totalDr = parsedLines.reduce((s, l) => s + l.debit_amount, 0);
      const totalCr = parsedLines.reduce((s, l) => s + l.credit_amount, 0);

      if (Math.abs(totalDr - totalCr) > 0.01) {
        toast.error(
          `Voucher is not balanced! Total Debit (${formatINR(totalDr)}) must equal Total Credit (${formatINR(totalCr)})`
        );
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
        voucher_date: selectedDate || new Date().toISOString().split('T')[0],
        narration: '',
        reference_number: '',
        lines: [
          { ledger_id: '', debit_amount: '', credit_amount: '', narration: '' },
          { ledger_id: '', debit_amount: '', credit_amount: '', narration: '' }
        ]
      });
      refreshActiveData();
    } catch (err) {
      console.error(err);
      toast.error(err.response?.data?.message || 'Failed to create voucher');
    }
  };

  const editVoucherLines = editVoucherForm?.lines;
  const editVoucherTotals = useMemo(() => {
    if (!editVoucherLines) return { dr: 0, cr: 0, diff: 0, balanced: true };
    const dr = editVoucherLines.reduce((s, l) => s + (parseFloat(l.debit_amount) || 0), 0);
    const cr = editVoucherLines.reduce((s, l) => s + (parseFloat(l.credit_amount) || 0), 0);
    const diff = Math.abs(dr - cr);
    return { dr, cr, diff, balanced: diff <= 0.01 && dr > 0 };
  }, [editVoucherLines]);

  const handleExport = useCallback(() => {
    if (stage === 'MONTHS') {
      const headers = ['Month', 'Start Date', 'End Date', 'Vouchers', 'Income (INR)', 'Expense (INR)', 'Net Profit/Loss (INR)'];
      const rows = monthsList.map((m) => [
        m.month_label,
        m.start_date,
        m.end_date,
        m.voucher_count,
        parseFloat(m.income || 0).toFixed(2),
        parseFloat(m.expense || 0).toFixed(2),
        parseFloat(m.net_profit_loss || 0).toFixed(2)
      ]);
      downloadCsv(`daybook-fy-${currentFyObj?.year_label || 'months'}.csv`, headers, rows);
      toast.success('Monthly Day Book summary exported');
      return;
    }

    if (stage === 'DAYS') {
      const headers = ['Date', 'Vouchers', 'Income (INR)', 'Expense (INR)', 'Net (INR)', 'Volume (INR)'];
      const rows = visibleMonthDays.map((d) => [
        d.date,
        d.voucherCount,
        d.income.toFixed(2),
        d.expense.toFixed(2),
        d.net.toFixed(2),
        d.volume.toFixed(2)
      ]);
      downloadCsv(`daybook-${activeMonthKey || 'month'}-daily.csv`, headers, rows);
      toast.success(`Exported daily summary for ${activeMonthObj?.month_label || activeMonthKey}`);
      return;
    }

    const headers = ['Date', 'Voucher No.', 'Type', 'Particulars', 'Account', 'Amount (INR)', 'Narration'];
    const rows = filteredDayVouchers.map((v) => [
      selectedDate,
      v.voucher_number,
      v.voucher_type_name || v.voucher_type_code,
      v.particulars || '',
      getSecondaryAccountLabel(v),
      parseFloat(v.total_debit || v.total_credit || 0).toFixed(2),
      v.narration || ''
    ]);
    downloadCsv(`daybook-${selectedDate}.csv`, headers, rows);
    toast.success(`Exported Day Book for ${formatDisplayDate(selectedDate)}`);
  }, [
    stage,
    monthsList,
    currentFyObj?.year_label,
    visibleMonthDays,
    activeMonthKey,
    activeMonthObj?.month_label,
    filteredDayVouchers,
    selectedDate
  ]);

  // Instant scroll-into-view when moving active selection across rows (no jitter)
  useEffect(() => {
    const selectedEl = document.querySelector('.tectum-row-selected');
    if (selectedEl) {
      selectedEl.scrollIntoView({ block: 'nearest', behavior: 'auto' });
    }
  }, [stage, selectedMonthRowKey, selectedDayRowDate, selectedRowVoucherId]);

  // Close open modals on Escape
  useEffect(() => {
    if (!isModalOpen && !isNewVoucherOpen && !editingVoucher) return;
    const onEsc = (e) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      if (editingVoucher) {
        setEditingVoucher(null);
        setEditVoucherForm(null);
      } else if (isNewVoucherOpen) {
        setIsNewVoucherOpen(false);
      } else if (isModalOpen) {
        setIsModalOpen(false);
      }
    };
    document.addEventListener('keydown', onEsc);
    return () => document.removeEventListener('keydown', onEsc);
  }, [isModalOpen, isNewVoucherOpen, editingVoucher]);

  // Stage-aware Tally keyboard navigation on document (runs before window fallback scroll)
  useEffect(() => {
    const onKeyDown = (e) => {
      if (isModalOpen || isNewVoucherOpen || editingVoucher) return;
      if (document.querySelector('[data-tectum-open-overlay="true"]')) return;
      const activeEl = document.activeElement;
      const inInput = activeEl && ['INPUT', 'SELECT', 'TEXTAREA'].includes(activeEl.tagName);
      if (inInput) return;

      if (e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey && e.key.toUpperCase() === 'E') {
        e.preventDefault();
        handleExport();
        return;
      }

      if (
        e.shiftKey &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        e.key.toUpperCase() === 'D' &&
        stage === 'TRANSACTIONS'
      ) {
        e.preventDefault();
        dateInputRef.current?.focus();
        return;
      }

      // Backspace / ArrowLeft steps back one stage when deeper than MONTHS
      if ((e.key === 'Backspace' || e.key === 'ArrowLeft') && stage !== 'MONTHS') {
        e.preventDefault();
        stepBackStage();
        return;
      }

      if (stage === 'MONTHS' && monthsList.length > 0) {
        if (e.key === 'ArrowDown' && !e.shiftKey) {
          e.preventDefault();
          const idx = monthsList.findIndex((m) => m.start_date.slice(0, 7) === activeMonthRow?.start_date.slice(0, 7));
          const nextIdx = idx < 0 ? 0 : (idx + 1) % monthsList.length;
          setSelectedMonthRowKey(monthsList[nextIdx].start_date.slice(0, 7));
        } else if (e.key === 'ArrowUp' && !e.shiftKey) {
          e.preventDefault();
          const idx = monthsList.findIndex((m) => m.start_date.slice(0, 7) === activeMonthRow?.start_date.slice(0, 7));
          const prevIdx = idx <= 0 ? monthsList.length - 1 : idx - 1;
          setSelectedMonthRowKey(monthsList[prevIdx].start_date.slice(0, 7));
        } else if ((e.key === 'Enter' || e.key === 'ArrowRight') && activeMonthRow) {
          e.preventDefault();
          openMonthDaysStage(activeMonthRow);
        }
        return;
      }

      if (stage === 'DAYS' && visibleMonthDays.length > 0) {
        if (e.key === 'ArrowDown' && !e.shiftKey) {
          e.preventDefault();
          const idx = visibleMonthDays.findIndex((d) => d.date === selectedDayObj?.date);
          const nextIdx = idx < 0 ? 0 : (idx + 1) % visibleMonthDays.length;
          setSelectedDayRowDate(visibleMonthDays[nextIdx].date);
        } else if (e.key === 'ArrowUp' && !e.shiftKey) {
          e.preventDefault();
          const idx = visibleMonthDays.findIndex((d) => d.date === selectedDayObj?.date);
          const prevIdx = idx <= 0 ? visibleMonthDays.length - 1 : idx - 1;
          setSelectedDayRowDate(visibleMonthDays[prevIdx].date);
        } else if ((e.key === 'Enter' || e.key === 'ArrowRight') && selectedDayObj) {
          e.preventDefault();
          openDayTransactionsStage(selectedDayObj.date);
        }
        return;
      }

      if (stage === 'TRANSACTIONS' && filteredDayVouchers.length > 0) {
        if (e.key === 'ArrowDown' && !e.shiftKey) {
          e.preventDefault();
          const idx = filteredDayVouchers.findIndex(
            (v) => String(v.voucher_id) === String(selectedRowVoucher?.voucher_id)
          );
          const nextIdx = idx < 0 ? 0 : (idx + 1) % filteredDayVouchers.length;
          setSelectedRowVoucherId(String(filteredDayVouchers[nextIdx].voucher_id));
        } else if (e.key === 'ArrowUp' && !e.shiftKey) {
          e.preventDefault();
          const idx = filteredDayVouchers.findIndex(
            (v) => String(v.voucher_id) === String(selectedRowVoucher?.voucher_id)
          );
          const prevIdx = idx <= 0 ? filteredDayVouchers.length - 1 : idx - 1;
          setSelectedRowVoucherId(String(filteredDayVouchers[prevIdx].voucher_id));
        } else if (e.key === 'Enter' && selectedRowVoucher) {
          e.preventDefault();
          handleOpenVoucherModal(selectedRowVoucher);
        }
      }
    };

    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [
    isModalOpen,
    isNewVoucherOpen,
    editingVoucher,
    stage,
    monthsList,
    activeMonthRow,
    visibleMonthDays,
    selectedDayObj,
    filteredDayVouchers,
    selectedRowVoucher,
    openMonthDaysStage,
    openDayTransactionsStage,
    stepBackStage,
    handleOpenVoucherModal,
    handleExport
  ]);

  // Override Escape cleanly when deeper than MONTHS so Escape pops one stage up inside DayBook before navigating route back
  useEffect(() => {
    if (stage === 'MONTHS' || isModalOpen || isNewVoucherOpen || editingVoucher) return;
    const onCaptureEsc = (e) => {
      if (e.key !== 'Escape') return;
      if (document.querySelector('[data-tectum-open-overlay="true"]')) return;
      e.preventDefault();
      e.stopPropagation();
      stepBackStage();
    };
    window.addEventListener('keydown', onCaptureEsc, true);
    return () => window.removeEventListener('keydown', onCaptureEsc, true);
  }, [stage, isModalOpen, isNewVoucherOpen, editingVoucher, stepBackStage]);

  const handleSelectFinancialYear = async (fyId) => {
    setSelectedFyId(String(fyId));
    setActiveMonthKey('');
    setSelectedMonthRowKey('');
    setMonthVouchersCache({});
    setStage('MONTHS');
    await switchFinancialYear(fyId, true);
  };

  const openNewVoucherForDate = (dateStr) => {
    setNewVoucherForm((prev) => ({ ...prev, voucher_date: dateStr || selectedDate }));
    setIsNewVoucherOpen(true);
  };

  const pnlOverview = monthlySummary.pnl_overview;
  const fyIncomeTotal = parseFloat(pnlOverview?.total_income || 0);
  const fyExpenseTotal = parseFloat(pnlOverview?.total_expense || 0);
  const fyNetTotal = parseFloat(pnlOverview?.operating_net_profit || 0);
  const fyVoucherTotal = pnlOverview?.total_vouchers || 0;

  return (
    <div className="max-w-[1440px] mx-auto px-4 sm:px-6 py-4 space-y-4">
      {/* Breadcrumb + Header */}
      <div className="space-y-2">
        <TectumBreadcrumb section="Reports" />

        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 flex-wrap">
            {stage !== 'MONTHS' && (
              <button
                type="button"
                onClick={stepBackStage}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white border border-[#cfe0f4] hover:bg-[#eff6ff] text-xs font-semibold text-[#0b5ed7] transition"
                title="Back (Esc / Backspace)"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>{stage === 'TRANSACTIONS' && activeMonthObj ? activeMonthObj.month_label : 'Months'}</span>
              </button>
            )}

            <h1 className="text-[24px] sm:text-[26px] font-bold tracking-tight text-[#0f2544] leading-tight">
              Day Book
            </h1>

            <span className="px-2.5 py-0.5 rounded-md bg-[#dfeeff] text-[#0b5ed7] text-xs font-semibold">
              {stage === 'MONTHS'
                ? `FY ${currentFyObj?.year_label || 'Active'}`
                : stage === 'DAYS'
                ? `${activeMonthObj?.month_label || activeMonthKey} · Daily Summary`
                : formatDisplayDate(selectedDate)}
            </span>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            {stage !== 'TRANSACTIONS' && (
              <button
                type="button"
                onClick={() => openDayTransactionsStage(selectedDate || defaultDay)}
                className="h-8 px-3 bg-white border border-[#d6e2f0] hover:border-[#1d6ce0] text-[#334e6f] rounded-lg text-xs font-semibold transition"
              >
                Open Day Entries
              </button>
            )}

            <button
              type="button"
              onClick={() => openNewVoucherForDate(stage === 'TRANSACTIONS' ? selectedDate : defaultDay)}
              className="h-8 px-3 bg-[#1d6ce0] hover:bg-[#1458c2] text-white rounded-lg text-xs font-semibold inline-flex items-center gap-1 transition"
            >
              <Plus className="w-3.5 h-3.5" />
              {stage === 'TRANSACTIONS' ? 'Add Day Entry' : 'New voucher'}
            </button>

            <button
              type="button"
              onClick={refreshActiveData}
              className="w-8 h-8 bg-white border border-[#d6e2f0] hover:bg-[#f4f9ff] rounded-lg text-[#334e6f] flex items-center justify-center transition"
              title="Refresh Day Book"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 ${
                  monthlyLoading || monthLoading || dayLoading ? 'animate-spin text-[#1d6ce0]' : ''
                }`}
              />
            </button>
          </div>
        </div>

        {/* Filter Toolbar */}
        <div className="flex flex-wrap items-end gap-3 pt-1">
          {stage === 'TRANSACTIONS' ? (
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setSelectedDate(shiftIsoDate(selectedDate, -1))}
                className="w-9 h-9 bg-white border border-[#cfddef] hover:bg-[#f4f9ff] rounded-lg text-[#0f2544] flex items-center justify-center transition"
                title="Previous day"
                aria-label="Previous day"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>

              <div className="inline-flex items-center gap-2 h-9 px-3 bg-white border border-[#cfddef] rounded-lg text-[13px]">
                <Calendar className="w-4 h-4 text-slate-400 shrink-0" />
                <input
                  ref={dateInputRef}
                  type="date"
                  value={selectedDate}
                  min={currentFyObj?.start_date ? String(currentFyObj.start_date).slice(0, 10) : undefined}
                  max={currentFyObj?.end_date ? String(currentFyObj.end_date).slice(0, 10) : undefined}
                  onChange={(e) => {
                    const val = e.target.value;
                    if (!val) return;
                    const fyS = currentFyObj?.start_date ? String(currentFyObj.start_date).slice(0, 10) : '';
                    const fyE = currentFyObj?.end_date ? String(currentFyObj.end_date).slice(0, 10) : '';
                    if (fyS && fyE && (val < fyS || val > fyE)) {
                      toast.error(`Please select a date within ${currentFyObj?.year_label || 'the active financial year'} (${fyS} to ${fyE}).`);
                      return;
                    }
                    setSelectedDate(val);
                  }}
                  aria-label="Working date"
                  className="bg-transparent font-medium text-[#0f2544] focus:outline-none tabular-nums"
                />
              </div>

              <button
                type="button"
                onClick={() => setSelectedDate(shiftIsoDate(selectedDate, 1))}
                className="w-9 h-9 bg-white border border-[#cfddef] hover:bg-[#f4f9ff] rounded-lg text-[#0f2544] flex items-center justify-center transition"
                title="Next day"
                aria-label="Next day"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>
          ) : (
            financialYears.length > 0 && (
              <div>
                <label className="block text-[11.5px] font-medium text-[#5e7491] mb-1">
                  Financial Year
                </label>
                <div className="inline-flex items-center gap-1.5 h-9 px-3 bg-white border border-[#cfddef] rounded-lg text-[13px]">
                  <CalendarRange className="w-4 h-4 text-[#1d6ce0] shrink-0" />
                  <select
                    value={effectiveFyId}
                    onChange={(e) => handleSelectFinancialYear(e.target.value)}
                    aria-label="Financial Year"
                    className="bg-transparent font-medium text-[#0f2544] focus:outline-none cursor-pointer"
                  >
                    {financialYears.map((fy) => (
                      <option key={fy.financial_year_id} value={fy.financial_year_id}>
                        {fy.year_label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            )
          )}

          {/* Voucher Type Filter */}
          <div className="min-w-[170px]">
            <label className="block text-[11.5px] font-medium text-[#5e7491] mb-1">Voucher type</label>
            <select
              value={selectedType}
              onChange={(e) => {
                setSelectedType(e.target.value);
                setMonthVouchersCache({});
              }}
              aria-label="Voucher type"
              className="w-full h-9 px-3 bg-white border border-[#cfddef] rounded-lg text-[13px] font-medium text-[#0f2544] focus:border-[#1d6ce0] focus:outline-none"
            >
              <option value="">All vouchers</option>
              <option value="VCH-SALES">Sales</option>
              <option value="VCH-PURCHASE">Purchase</option>
              <option value="VCH-RECEIPT">Receipt</option>
              <option value="VCH-PAYMENT">Payment</option>
              <option value="VCH-CONTRA">Contra</option>
              <option value="VCH-JOURNAL">Journal</option>
              <option value="VCH-CRNOTE">Credit Note</option>
              <option value="VCH-DRNOTE">Debit Note</option>
            </select>
          </div>

          {/* Search */}
          <div className="flex-1 min-w-[200px] max-w-[340px]">
            <label className="block text-[11.5px] font-medium text-[#5e7491] mb-1">
              Search vouchers
            </label>
            <div className="flex items-center gap-2 h-9 px-3 bg-white border border-[#cfddef] focus-within:border-[#1d6ce0] rounded-lg transition">
              <Search className="w-4 h-4 text-slate-400 shrink-0" />
              <input
                type="text"
                data-no-tally-enter="true"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search voucher, ledger, narration..."
                aria-label="Search vouchers"
                className="w-full bg-transparent text-[13px] text-[#0f2544] placeholder:text-slate-400 focus:outline-none"
              />
            </div>
          </div>

          {/* Export */}
          <button
            type="button"
            onClick={handleExport}
            className="inline-flex items-center gap-1.5 h-9 px-3.5 bg-white border border-[#8db7ed] hover:bg-[#f0f7ff] text-[#0b5ed7] rounded-lg text-[13px] font-semibold transition ml-auto"
          >
            <Download className="w-4 h-4" />
            <span>Export</span>
          </button>
        </div>
      </div>

      {/* ================================================================= */}
      {/* STAGE 1: CURRENT FINANCIAL YEAR MONTHS + GRAPH (Menu View)        */}
      {/* ================================================================= */}
      {stage === 'MONTHS' && (
        <div className="space-y-4">
          {/* Monthly Income vs Expense Graph */}
          {monthsList.length > 0 && (
            <div className="bg-white border border-[#d6e2f0] rounded-xl shadow-[0_2px_10px_rgba(15,37,68,0.03)] p-4 sm:p-5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="text-[15px] font-bold text-[#0f2544]">
                    {currentFyObj?.year_label || 'Current Financial Year'} · Monthly Income &amp; Expense
                  </h2>
                  <p className="text-xs text-[#5e7491]">
                    Click any month bar or month row below to view day-wise totals.
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-4 text-xs font-semibold">
                  <span className="inline-flex items-center gap-1.5 text-[#0f2544]">
                    <span className="w-3 h-3 rounded-xs bg-[#1d6ce0]" />
                    Income: {formatINR(fyIncomeTotal)}
                  </span>
                  <span className="inline-flex items-center gap-1.5 text-[#0f2544]">
                    <span className="w-3 h-3 rounded-xs bg-[#fb7185]" />
                    Expense: {formatINR(fyExpenseTotal)}
                  </span>
                  <span className={fyNetTotal >= 0 ? 'text-emerald-700' : 'text-rose-700'}>
                    Net: {formatINR(fyNetTotal)}
                  </span>
                </div>
              </div>

              <div className="grid grid-cols-6 sm:grid-cols-12 gap-2 pt-2 items-end h-40 border-b border-[#edf3fa] pb-2">
                {monthsList.map((m) => {
                  const mKey = m.start_date.slice(0, 7);
                  const inc = Math.max(0, parseFloat(m.income || 0));
                  const exp = Math.max(0, parseFloat(m.expense || 0));
                  const incH = inc > 0 ? Math.max(6, Math.round((inc / maxMonthFlow) * 100)) : 2;
                  const expH = exp > 0 ? Math.max(6, Math.round((exp / maxMonthFlow) * 100)) : 2;
                  const isHighlighted = activeMonthRow?.start_date.slice(0, 7) === mKey;
                  const shortMonth = m.month_label.split(' ')[0];

                  return (
                    <button
                      key={`bar-${mKey}`}
                      type="button"
                      onClick={() => openMonthDaysStage(m)}
                      onMouseEnter={() => setSelectedMonthRowKey(mKey)}
                      title={`${m.month_label} — Income: ${formatINR(inc)}, Expense: ${formatINR(exp)}`}
                      className={`group flex flex-col items-center justify-end h-full rounded-lg px-1 py-1 transition cursor-pointer ${
                        isHighlighted ? 'bg-[#e8f2ff] ring-1 ring-[#1d6ce0]' : 'hover:bg-[#f4f9ff]'
                      }`}
                    >
                      <div className="flex items-end justify-center gap-1 w-full flex-1">
                        <div
                          className="w-2.5 sm:w-3 rounded-t bg-[#1d6ce0] group-hover:bg-[#1458c2] transition-all"
                          style={{ height: `${incH}%` }}
                        />
                        <div
                          className="w-2.5 sm:w-3 rounded-t bg-[#fb7185] group-hover:bg-rose-500 transition-all"
                          style={{ height: `${expH}%` }}
                        />
                      </div>
                      <span
                        className={`mt-1.5 text-[11px] font-semibold ${
                          isHighlighted ? 'text-[#0b5ed7]' : 'text-[#475d79]'
                        }`}
                      >
                        {shortMonth}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Monthly Table */}
          <div className="bg-white border border-[#d6e2f0] rounded-xl shadow-[0_2px_10px_rgba(15,37,68,0.03)] overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="bg-[#eaf2fc] border-b border-[#d6e4f5] text-[12.5px] font-semibold text-[#0f2544]">
                    <th className="py-3 px-4">Month</th>
                    <th className="py-3 px-4 hidden sm:table-cell">Period</th>
                    <th className="py-3 px-4 text-center w-28">Vouchers</th>
                    <th className="py-3 px-4 text-right w-40">Income ₹</th>
                    <th className="py-3 px-4 text-right w-40">Expense ₹</th>
                    <th className="py-3 px-4 text-right w-40">Net ₹</th>
                    <th className="py-3 px-3 w-10" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#edf3fa] text-[13.5px]">
                  {monthlyLoading && monthsList.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="py-12 text-center text-sm text-slate-400">
                        Loading {currentFyObj?.year_label || 'Financial Year'} months…
                      </td>
                    </tr>
                  ) : monthsList.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="py-12 text-center text-sm text-slate-400">
                        No monthly periods found for this Financial Year.
                      </td>
                    </tr>
                  ) : (
                    monthsList.map((m) => {
                      const mKey = m.start_date.slice(0, 7);
                      const isSelected = activeMonthRow?.start_date.slice(0, 7) === mKey;
                      const netVal = parseFloat(m.net_profit_loss || 0);
                      return (
                        <tr
                          key={m.period_id || mKey}
                          onMouseEnter={() => setSelectedMonthRowKey(mKey)}
                          onClick={() => openMonthDaysStage(m)}
                          className={`cursor-pointer transition ${
                            isSelected
                              ? 'tectum-row-selected font-semibold text-[#0f2544]'
                              : 'bg-white text-[#0f2544] hover:bg-[#f6faff]'
                          }`}
                        >
                          <td className="py-3 px-4">
                            <div className="flex items-center gap-2">
                              <span>{m.month_label}</span>
                              {m.is_locked && (
                                <Lock className="w-3.5 h-3.5 text-rose-500" title="Locked Period" />
                              )}
                            </div>
                          </td>
                          <td className="py-3 px-4 hidden sm:table-cell text-xs font-mono text-[#5e7491]">
                            {m.start_date} → {m.end_date}
                          </td>
                          <td className="py-3 px-4 text-center tabular-nums font-medium">
                            {m.voucher_count}
                          </td>
                          <td className="py-3 px-4 text-right tabular-nums font-medium text-[#0b5ed7]">
                            {formatAmount(m.income || 0)}
                          </td>
                          <td className="py-3 px-4 text-right tabular-nums font-medium text-rose-700">
                            {formatAmount(m.expense || 0)}
                          </td>
                          <td
                            className={`py-3 px-4 text-right tabular-nums font-bold ${
                              netVal >= 0 ? 'text-emerald-700' : 'text-rose-700'
                            }`}
                          >
                            {formatAmount(netVal)}
                          </td>
                          <td className="py-3 px-3 text-right text-slate-400">
                            <ChevronRight className="w-4 h-4 inline" />
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
                <tfoot>
                  <tr className="bg-[#e6f0fc] border-t border-[#cde0f5] font-bold text-[14px] text-[#0f2544]">
                    <td className="py-3 px-4">Total ({currentFyObj?.year_label})</td>
                    <td className="hidden sm:table-cell" />
                    <td className="py-3 px-4 text-center tabular-nums">{fyVoucherTotal}</td>
                    <td className="py-3 px-4 text-right tabular-nums text-[#0b5ed7]">
                      {formatAmount(fyIncomeTotal)}
                    </td>
                    <td className="py-3 px-4 text-right tabular-nums text-rose-700">
                      {formatAmount(fyExpenseTotal)}
                    </td>
                    <td
                      className={`py-3 px-4 text-right tabular-nums ${
                        fyNetTotal >= 0 ? 'text-emerald-700' : 'text-rose-700'
                      }`}
                    >
                      {formatAmount(fyNetTotal)}
                    </td>
                    <td />
                  </tr>
                </tfoot>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* ================================================================= */}
      {/* STAGE 2: DAILY-WISE (30/31 DAYS) IN THE SELECTED MONTH            */}
      {/* ================================================================= */}
      {stage === 'DAYS' && (
        <div className="bg-white border border-[#d6e2f0] rounded-xl shadow-[0_2px_10px_rgba(15,37,68,0.03)] overflow-hidden">
          <div className="px-4 sm:px-5 py-3 border-b border-[#e3edf8] bg-[#f8fbff] flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-[15px] font-bold text-[#0f2544]">
                {activeMonthObj?.month_label || activeMonthKey} · Daily Breakdown
              </h2>
              <p className="text-xs text-[#5e7491]">
                Select any date to view and scroll its complete transactions.
              </p>
            </div>

            <div className="inline-flex p-0.5 bg-white border border-[#d6e2f0] rounded-lg text-xs">
              <button
                type="button"
                onClick={() => setShowZeroDays(true)}
                className={`px-2.5 py-1 rounded-md font-semibold transition ${
                  showZeroDays ? 'bg-[#1d6ce0] text-white' : 'text-[#334e6f] hover:bg-[#f4f9ff]'
                }`}
              >
                All Days ({monthDaysList.length})
              </button>
              <button
                type="button"
                onClick={() => setShowZeroDays(false)}
                className={`px-2.5 py-1 rounded-md font-semibold transition ${
                  !showZeroDays ? 'bg-[#1d6ce0] text-white' : 'text-[#334e6f] hover:bg-[#f4f9ff]'
                }`}
              >
                Active Only ({monthDaysList.filter((d) => d.voucherCount > 0).length})
              </button>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-[#eaf2fc] border-b border-[#d6e4f5] text-[12.5px] font-semibold text-[#0f2544]">
                  <th className="py-3 px-4">Date</th>
                  <th className="py-3 px-4 text-center w-28">Vouchers</th>
                  <th className="py-3 px-4 text-right w-40">Income ₹</th>
                  <th className="py-3 px-4 text-right w-40">Expense ₹</th>
                  <th className="py-3 px-4 text-right w-40">Turnover ₹</th>
                  <th className="py-3 px-3 w-10" />
                </tr>
              </thead>
              <tbody className="divide-y divide-[#edf3fa] text-[13.5px]">
                {monthLoading ? (
                  <tr>
                    <td colSpan={6} className="py-12 text-center text-sm text-slate-400">
                      Loading daily breakdown for {activeMonthObj?.month_label || activeMonthKey}…
                    </td>
                  </tr>
                ) : visibleMonthDays.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="py-12 text-center text-sm text-slate-400">
                      No dates with matching entries in this month.
                    </td>
                  </tr>
                ) : (
                  visibleMonthDays.map((day) => {
                    const isSelected = selectedDayObj?.date === day.date;
                    const hasActivity = day.voucherCount > 0;
                    return (
                      <tr
                        key={day.date}
                        onMouseEnter={() => setSelectedDayRowDate(day.date)}
                        onClick={() => openDayTransactionsStage(day.date, activeMonthKey)}
                        className={`cursor-pointer transition ${
                          isSelected
                            ? 'tectum-row-selected font-semibold text-[#0f2544]'
                            : hasActivity
                            ? 'bg-white text-[#0f2544] hover:bg-[#f6faff]'
                            : 'bg-white text-slate-400 hover:bg-[#fafcff]'
                        }`}
                      >
                        <td className="py-2.5 px-4">{formatDisplayDate(day.date)}</td>
                        <td className="py-2.5 px-4 text-center">
                          {hasActivity ? (
                            <span className="inline-flex items-center px-2 py-0.5 rounded-full bg-[#e8f2ff] text-[#0b5ed7] text-[11px] font-semibold tabular-nums">
                              {day.voucherCount}
                            </span>
                          ) : (
                            <span className="text-xs text-slate-300">0</span>
                          )}
                        </td>
                        <td
                          className={`py-2.5 px-4 text-right tabular-nums ${
                            day.income > 0 ? 'text-[#0b5ed7] font-medium' : ''
                          }`}
                        >
                          {day.income > 0 ? formatAmount(day.income) : '—'}
                        </td>
                        <td
                          className={`py-2.5 px-4 text-right tabular-nums ${
                            day.expense > 0 ? 'text-rose-700 font-medium' : ''
                          }`}
                        >
                          {day.expense > 0 ? formatAmount(day.expense) : '—'}
                        </td>
                        <td className="py-2.5 px-4 text-right tabular-nums">
                          {day.volume > 0 ? formatAmount(day.volume) : '—'}
                        </td>
                        <td className="py-2.5 px-3 text-right text-slate-400">
                          <ChevronRight className="w-4 h-4 inline" />
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ================================================================= */}
      {/* STAGE 3: SELECTED DAY'S COMPLETE SCROLLABLE TRANSACTIONS          */}
      {/* ================================================================= */}
      {stage === 'TRANSACTIONS' && (
        <div className="bg-white border border-[#d6e2f0] rounded-xl shadow-[0_2px_10px_rgba(15,37,68,0.03)] p-4 sm:p-5 space-y-4">
          {/* Selected Day Totals Summary */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 bg-[#f8fbff] border border-[#dce7f4] rounded-xl p-3.5 text-xs">
            <div>
              <span className="text-[#5e7491] font-medium">Selected Day</span>
              <div className="text-sm font-bold text-[#0f2544] mt-0.5">
                {formatDisplayDate(selectedDate)}
              </div>
            </div>
            <div>
              <span className="text-[#5e7491] font-medium">Day Income</span>
              <div className="text-sm font-bold text-[#0b5ed7] tabular-nums mt-0.5">
                {formatINR(selectedDayTotals.income)}
              </div>
            </div>
            <div>
              <span className="text-[#5e7491] font-medium">Day Expense</span>
              <div className="text-sm font-bold text-rose-700 tabular-nums mt-0.5">
                {formatINR(selectedDayTotals.expense)}
              </div>
            </div>
            <div>
              <span className="text-[#5e7491] font-medium">Vouchers ({filteredDayVouchers.length})</span>
              <div className="text-sm font-bold text-[#0f2544] tabular-nums mt-0.5">
                {formatINR(selectedDayTotals.volume)}
              </div>
            </div>
          </div>

          {dayLoading ? (
            <div className="py-12 text-center text-sm text-slate-400">
              Loading entries for {formatDisplayDate(selectedDate)}…
            </div>
          ) : filteredDayVouchers.length === 0 ? (
            <div className="py-12 text-center space-y-3 border border-dashed border-[#dce7f4] rounded-xl bg-[#fbfdff]">
              <p className="text-sm text-slate-500">
                No vouchers recorded on {formatDisplayDate(selectedDate)}.
              </p>
              <button
                type="button"
                onClick={() => openNewVoucherForDate(selectedDate)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-[#1d6ce0] hover:bg-[#1458c2] text-white rounded-lg text-xs font-semibold transition"
              >
                <Plus className="w-3.5 h-3.5" /> Add Day Entry
              </button>
            </div>
          ) : (
            <div className="space-y-3">
              {filteredDayVouchers.map((v) => {
                const isSelected = String(v.voucher_id) === String(selectedRowVoucher?.voucher_id);
                const vAmt = parseFloat(v.total_debit || v.total_credit || 0);
                return (
                  <div
                    key={v.voucher_id}
                    onClick={() => setSelectedRowVoucherId(String(v.voucher_id))}
                    onDoubleClick={() => handleOpenVoucherModal(v)}
                    className={`rounded-xl border transition overflow-hidden cursor-pointer ${
                      isSelected
                        ? 'tectum-row-selected border-[#1d6ce0]'
                        : 'bg-white border-[#dce7f4] hover:border-[#b9d2ee]'
                    }`}
                  >
                    <div className="px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 bg-[#f4f9ff] border-b border-[#e5eef9]">
                      <div className="flex items-center gap-2.5 flex-wrap min-w-0">
                        <span className="font-mono text-xs font-bold text-[#0b5ed7]">
                          {v.voucher_number}
                        </span>
                        <span className="px-2 py-0.5 rounded bg-white border border-[#d6e2f0] text-[11px] font-semibold text-[#334e6f]">
                          {v.voucher_type_name || v.base_category}
                        </span>
                        <span className="text-[13.5px] font-semibold text-[#0f2544] truncate">
                          {v.particulars || 'Voucher Entry'}
                        </span>
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        <span className="text-[13.5px] font-bold tabular-nums text-[#0f2544]">
                          {formatINR(vAmt)}
                        </span>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleOpenVoucherModal(v);
                          }}
                          className="px-2.5 py-1 rounded-md bg-white border border-[#cdddf0] hover:border-[#1d6ce0] text-[#0b5ed7] text-xs font-semibold inline-flex items-center gap-1"
                        >
                          <Eye className="w-3.5 h-3.5" /> Detail
                        </button>
                        {v.source_module !== 'SALES_INVOICE' &&
                          v.source_module !== 'PURCHASE_INVOICE' &&
                          v.source_module !== 'PURCHASE_BILL' && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                handleOpenEditVoucherModal(v);
                              }}
                              className="px-2.5 py-1 rounded-md bg-white border border-[#cdddf0] hover:border-[#1d6ce0] text-[#334e6f] text-xs font-semibold inline-flex items-center gap-1"
                            >
                              <Edit2 className="w-3.5 h-3.5" /> Edit
                            </button>
                          )}
                      </div>
                    </div>

                    {Array.isArray(v.lines) && v.lines.length > 0 && (
                      <table className="w-full text-left text-xs border-collapse bg-white">
                        <thead>
                          <tr className="text-[#5e7491] border-b border-[#edf3fa] bg-[#fafcff]">
                            <th className="py-1.5 px-4 font-medium">Ledger</th>
                            <th className="py-1.5 px-4 font-medium">Account Group</th>
                            <th className="py-1.5 px-4 text-right font-medium w-32">Debit ₹</th>
                            <th className="py-1.5 px-4 text-right font-medium w-32">Credit ₹</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[#f2f6fc]">
                          {v.lines.map((ln, lIdx) => (
                            <tr key={ln.line_id || lIdx}>
                              <td className="py-1.5 px-4 font-medium text-[#0f2544]">
                                {ln.ledger_name}
                              </td>
                              <td className="py-1.5 px-4 text-[#5e7491]">{ln.group_name || '—'}</td>
                              <td className="py-1.5 px-4 text-right tabular-nums text-[#0f2544]">
                                {parseFloat(ln.debit_amount) > 0 ? formatAmount(ln.debit_amount) : '—'}
                              </td>
                              <td className="py-1.5 px-4 text-right tabular-nums text-[#0f2544]">
                                {parseFloat(ln.credit_amount) > 0 ? formatAmount(ln.credit_amount) : '—'}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    )}

                    {v.narration && (
                      <div className="px-4 py-2 bg-[#fcfdff] border-t border-[#edf3fa] text-xs text-[#5e7491]">
                        Narration: <span className="text-[#0f2544] font-medium">{v.narration}</span>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      <TectumFooter
        leftText={
          stage === 'MONTHS'
            ? `${monthsList.length} months · ${fyVoucherTotal} vouchers`
            : stage === 'DAYS'
            ? `${visibleMonthDays.length} days · ${activeMonthObj?.month_label || activeMonthKey}`
            : `${filteredDayVouchers.length} ${filteredDayVouchers.length === 1 ? 'entry' : 'entries'} on ${formatDisplayDate(selectedDate)}`
        }
        hints={
          stage === 'TRANSACTIONS'
            ? [
                { keys: ['↑', '↓'], label: 'Select entry' },
                { keys: ['Enter'], label: 'Open voucher' },
                { keys: ['Backspace', 'Esc'], label: 'Back to days' },
                { keys: ['PgUp/PgDn'], label: 'Scroll' },
                { keys: ['Shift+E'], label: 'Export' }
              ]
            : [
                { keys: ['↑', '↓'], label: 'Select row' },
                { keys: ['Enter', '→'], label: stage === 'MONTHS' ? 'Open month' : 'Open day' },
                { keys: ['Backspace', 'Esc'], label: 'Back' },
                { keys: ['PgUp/PgDn'], label: 'Scroll' },
                { keys: ['Shift+E'], label: 'Export' }
              ]
        }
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

      {/* Voucher Detail Modal */}
      {isModalOpen && detailVoucher && (
        <div
          data-tectum-open-overlay="true"
          className="fixed inset-0 z-50 bg-slate-900/35 backdrop-blur-xs flex items-center justify-center p-3 sm:p-5"
          onMouseDown={() => setIsModalOpen(false)}
        >
          <div
            className="bg-white w-full max-w-4xl max-h-[90vh] rounded-xl shadow-xl border border-[#d6e2f0] overflow-hidden flex flex-col"
            onMouseDown={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between px-5 py-3.5 border-b border-[#dbe7f5] bg-[#f4f9ff]">
              <div>
                <span className="text-[10.5px] font-bold text-[#0b5ed7] uppercase tracking-wider">
                  Day Book · Voucher Detail
                </span>
                <h2 className="text-lg font-bold text-[#0f2544]">{detailVoucher.voucher_number}</h2>
              </div>
              <button
                type="button"
                onClick={() => setIsModalOpen(false)}
                className="p-1.5 text-slate-400 hover:text-slate-700 rounded-lg"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-4 overflow-y-auto">
              <div className="grid grid-cols-2 md:grid-cols-5 gap-3 bg-[#f8fbff] p-3.5 rounded-xl border border-[#dce7f4] text-xs">
                <div>
                  <span className="text-slate-400">Date</span>
                  <p className="font-semibold text-[#0f2544] mt-0.5">
                    {formatDisplayDate(detailVoucher.voucher_date)}
                  </p>
                </div>
                <div>
                  <span className="text-slate-400">Voucher Type</span>
                  <p className="font-semibold text-[#0f2544] mt-0.5">
                    {detailVoucher.voucher_type_name}
                  </p>
                </div>
                <div>
                  <span className="text-slate-400">Reference</span>
                  <p className="font-semibold text-[#0f2544] mt-0.5">
                    {detailVoucher.reference_number || 'N/A'}
                  </p>
                </div>
                <div>
                  <span className="text-slate-400">Posted By</span>
                  <p className="font-semibold text-[#0f2544] mt-0.5">
                    {detailVoucher.created_by_name || 'System'}
                  </p>
                </div>
                <div>
                  <span className="text-slate-400">Status</span>
                  <p className="font-semibold text-emerald-600 mt-0.5">
                    {detailVoucher.is_posted ? 'Posted' : 'Draft'}
                  </p>
                </div>
                <div className="col-span-2 md:col-span-5 pt-2 border-t border-[#e3ecf7]">
                  <span className="text-slate-400">Narration</span>
                  <p className="font-medium text-[#0f2544] mt-0.5">
                    {detailVoucher.narration || 'No narration recorded'}
                  </p>
                </div>
              </div>

              <div className="border border-[#dce7f4] rounded-xl overflow-hidden">
                <table className="w-full text-left text-xs border-collapse">
                  <thead className="bg-[#eaf2fc] text-[#0f2544] font-semibold border-b border-[#d6e4f5]">
                    <tr>
                      <th className="py-2.5 px-3">#</th>
                      <th className="py-2.5 px-3">Account / Ledger</th>
                      <th className="py-2.5 px-3">Group / Nature</th>
                      <th className="py-2.5 px-3 text-right">Debit (₹)</th>
                      <th className="py-2.5 px-3 text-right">Credit (₹)</th>
                      <th className="py-2.5 px-3">Narration</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#edf3fa]">
                    {(detailVoucher.lines || []).map((line, idx) => (
                      <tr key={idx}>
                        <td className="py-2.5 px-3 text-slate-400">{line.line_number}</td>
                        <td className="py-2.5 px-3 font-semibold text-[#0f2544]">
                          {line.ledger_name}
                          <span className="block text-[10.5px] font-mono text-slate-400">
                            {line.ledger_code}
                          </span>
                        </td>
                        <td className="py-2.5 px-3 text-slate-500">
                          {line.group_name || '—'}
                          <span className="block uppercase text-[10px] text-slate-400">
                            {line.nature || ''}
                          </span>
                        </td>
                        <td className="py-2.5 px-3 text-right tabular-nums font-medium">
                          {parseFloat(line.debit_amount) > 0 ? formatINR(line.debit_amount) : '—'}
                        </td>
                        <td className="py-2.5 px-3 text-right tabular-nums font-medium">
                          {parseFloat(line.credit_amount) > 0 ? formatINR(line.credit_amount) : '—'}
                        </td>
                        <td className="py-2.5 px-3 text-slate-500">{line.narration || '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="px-5 py-3 border-t border-[#e3ecf7] bg-[#f8fbff] flex justify-between items-center">
              <span className="text-xs text-slate-500">
                Double-entry lines must balance for posted vouchers.
              </span>
              <div className="flex items-center gap-2">
                {detailVoucher.source_module !== 'SALES_INVOICE' &&
                  detailVoucher.source_module !== 'PURCHASE_INVOICE' &&
                  detailVoucher.source_module !== 'PURCHASE_BILL' && (
                    <button
                      type="button"
                      onClick={() => {
                        const v = detailVoucher;
                        setIsModalOpen(false);
                        handleOpenEditVoucherModal(v);
                      }}
                      className="px-3.5 py-2 bg-[#1d6ce0] hover:bg-[#1458c2] text-white rounded-lg text-xs font-semibold inline-flex items-center gap-1.5"
                    >
                      <Edit2 className="w-3.5 h-3.5" />
                      Edit Voucher
                    </button>
                  )}
                <button
                  type="button"
                  onClick={() => setIsModalOpen(false)}
                  className="px-3.5 py-2 bg-white border border-[#cfddef] hover:bg-slate-50 text-[#0f2544] rounded-lg text-xs font-semibold"
                >
                  Close
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Manual Voucher Creation Modal */}
      {isNewVoucherOpen && (
        <div
          data-tectum-open-overlay="true"
          className="fixed inset-0 z-50 bg-slate-900/40 backdrop-blur-xs flex items-center justify-center p-4"
          onMouseDown={() => setIsNewVoucherOpen(false)}
        >
          <div
            className="bg-white w-full max-w-3xl rounded-xl shadow-xl border border-[#d6e2f0] overflow-hidden"
            onMouseDown={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between px-5 py-3.5 border-b border-[#dbe7f5] bg-[#f4f9ff]">
              <div>
                <span className="text-[10.5px] font-bold text-[#0b5ed7] uppercase tracking-wider">
                  Double-Entry Accounting
                </span>
                <h2 className="text-base font-bold text-[#0f2544]">Record Manual Voucher</h2>
              </div>
              <button
                type="button"
                onClick={() => setIsNewVoucherOpen(false)}
                className="p-1.5 text-slate-400 hover:text-slate-700"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleCreateVoucher} className="p-5 space-y-4">
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-[#0f2544] mb-1">
                    Voucher Type
                  </label>
                  <select
                    value={newVoucherForm.voucher_type_code}
                    onChange={(e) =>
                      setNewVoucherForm({ ...newVoucherForm, voucher_type_code: e.target.value })
                    }
                    className="w-full h-9 px-3 border border-[#cfddef] rounded-lg text-xs bg-white"
                  >
                    <option value="JOURNAL">Journal Voucher</option>
                    <option value="CONTRA">Contra (Bank / Cash)</option>
                    <option value="PAYMENT">Payment Voucher</option>
                    <option value="RECEIPT">Receipt Voucher</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-[#0f2544] mb-1">Date</label>
                  <input
                    type="date"
                    required
                    value={newVoucherForm.voucher_date}
                    onChange={(e) =>
                      setNewVoucherForm({ ...newVoucherForm, voucher_date: e.target.value })
                    }
                    className="w-full h-9 px-3 border border-[#cfddef] rounded-lg text-xs bg-white"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-[#0f2544] mb-1">
                    Reference No
                  </label>
                  <input
                    type="text"
                    placeholder="Ref / Chq / Voucher No"
                    value={newVoucherForm.reference_number}
                    onChange={(e) =>
                      setNewVoucherForm({ ...newVoucherForm, reference_number: e.target.value })
                    }
                    className="w-full h-9 px-3 border border-[#cfddef] rounded-lg text-xs bg-white font-mono"
                  />
                </div>
              </div>

              <div className="space-y-2">
                {newVoucherForm.lines.map((l, idx) => (
                  <div
                    key={idx}
                    className="grid grid-cols-12 gap-2 items-center bg-[#f8fbff] p-2 rounded-lg border border-[#dce7f4]"
                  >
                    <div className="col-span-5">
                      <select
                        required
                        value={l.ledger_id}
                        onChange={(e) => {
                          const updated = [...newVoucherForm.lines];
                          updated[idx].ledger_id = e.target.value;
                          setNewVoucherForm({ ...newVoucherForm, lines: updated });
                        }}
                        className="w-full h-8 px-2 border border-[#cfddef] rounded-md text-xs bg-white"
                      >
                        <option value="">Select Ledger Account...</option>
                        {ledgersList.map((led) => (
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
                        className="w-full h-8 px-2 border border-[#cfddef] rounded-md text-xs text-right tabular-nums bg-white"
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
                        className="w-full h-8 px-2 border border-[#cfddef] rounded-md text-xs text-right tabular-nums bg-white"
                      />
                    </div>
                    <div className="col-span-1 text-center">
                      {newVoucherForm.lines.length > 2 && (
                        <button
                          type="button"
                          onClick={() =>
                            setNewVoucherForm({
                              ...newVoucherForm,
                              lines: newVoucherForm.lines.filter((_, i) => i !== idx)
                            })
                          }
                          className="text-rose-500 hover:text-rose-700 text-xs font-bold"
                        >
                          ✕
                        </button>
                      )}
                    </div>
                  </div>
                ))}
                <button
                  type="button"
                  onClick={() =>
                    setNewVoucherForm({
                      ...newVoucherForm,
                      lines: [
                        ...newVoucherForm.lines,
                        { ledger_id: '', debit_amount: '', credit_amount: '', narration: '' }
                      ]
                    })
                  }
                  className="text-xs font-semibold text-[#0b5ed7] hover:underline inline-flex items-center gap-1"
                >
                  <Plus className="w-3.5 h-3.5" /> Add Another Line
                </button>
              </div>

              <div>
                <label className="block text-xs font-semibold text-[#0f2544] mb-1">Narration</label>
                <textarea
                  rows={2}
                  placeholder="Enter narration..."
                  value={newVoucherForm.narration}
                  onChange={(e) =>
                    setNewVoucherForm({ ...newVoucherForm, narration: e.target.value })
                  }
                  className="w-full px-3 py-2 border border-[#cfddef] rounded-lg text-xs bg-white"
                />
              </div>

              <div className="flex justify-end gap-2.5 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setIsNewVoucherOpen(false)}
                  className="px-4 py-2 border border-[#cfddef] rounded-lg text-xs font-semibold text-[#334e6f]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 bg-[#1d6ce0] hover:bg-[#1458c2] text-white rounded-lg text-xs font-semibold"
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
        <div
          data-tectum-open-overlay="true"
          className="fixed inset-0 z-50 bg-slate-900/40 backdrop-blur-xs flex items-center justify-center p-4"
          onMouseDown={() => {
            setEditingVoucher(null);
            setEditVoucherForm(null);
          }}
        >
          <div
            className="bg-white w-full max-w-3xl rounded-xl shadow-xl border border-[#d6e2f0] overflow-hidden"
            onMouseDown={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between px-5 py-3.5 border-b border-[#dbe7f5] bg-[#f4f9ff]">
              <div>
                <span className="text-[10.5px] font-bold text-[#0b5ed7] uppercase tracking-wider">
                  Edit Voucher · {editingVoucher.voucher_type_name || editingVoucher.voucher_type_code}
                </span>
                <h2 className="text-base font-bold text-[#0f2544]">
                  Voucher #{editingVoucher.voucher_number}
                </h2>
              </div>
              <button
                type="button"
                onClick={() => {
                  setEditingVoucher(null);
                  setEditVoucherForm(null);
                }}
                className="p-1.5 text-slate-400 hover:text-slate-700"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form
              onSubmit={handleUpdateVoucher}
              className="p-5 space-y-4 max-h-[80vh] overflow-y-auto"
            >
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-[#0f2544] mb-1">
                    Voucher Date *
                  </label>
                  <input
                    type="date"
                    required
                    value={editVoucherForm.voucher_date}
                    onChange={(e) =>
                      setEditVoucherForm({ ...editVoucherForm, voucher_date: e.target.value })
                    }
                    className="w-full h-9 px-3 border border-[#cfddef] rounded-lg text-xs"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-[#0f2544] mb-1">
                    Reference No
                  </label>
                  <input
                    type="text"
                    value={editVoucherForm.reference_number}
                    onChange={(e) =>
                      setEditVoucherForm({ ...editVoucherForm, reference_number: e.target.value })
                    }
                    className="w-full h-9 px-3 border border-[#cfddef] rounded-lg text-xs font-mono"
                  />
                </div>
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-semibold text-[#0f2544]">Double-Entry Ledger Lines</span>
                  <div className="flex items-center gap-3 tabular-nums">
                    <span>
                      Dr: <strong>{formatINR(editVoucherTotals.dr)}</strong>
                    </span>
                    <span>
                      Cr: <strong>{formatINR(editVoucherTotals.cr)}</strong>
                    </span>
                    <span
                      className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                        editVoucherTotals.balanced
                          ? 'bg-emerald-50 text-emerald-700'
                          : 'bg-rose-50 text-rose-700'
                      }`}
                    >
                      {editVoucherTotals.balanced
                        ? 'Balanced'
                        : `Diff: ${formatINR(editVoucherTotals.diff)}`}
                    </span>
                  </div>
                </div>

                {editVoucherForm.lines.map((l, idx) => (
                  <div
                    key={idx}
                    className="grid grid-cols-12 gap-2 items-center bg-[#f8fbff] p-2 rounded-lg border border-[#dce7f4]"
                  >
                    <div className="col-span-5">
                      <select
                        required
                        value={l.ledger_id}
                        onChange={(e) => {
                          const updated = [...editVoucherForm.lines];
                          updated[idx].ledger_id = e.target.value;
                          setEditVoucherForm({ ...editVoucherForm, lines: updated });
                        }}
                        className="w-full h-8 px-2 border border-[#cfddef] rounded-md text-xs bg-white"
                      >
                        <option value="">Select Ledger Account...</option>
                        {ledgersList.map((led) => (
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
                        className="w-full h-8 px-2 border border-[#cfddef] rounded-md text-xs text-right tabular-nums bg-white"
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
                        className="w-full h-8 px-2 border border-[#cfddef] rounded-md text-xs text-right tabular-nums bg-white"
                      />
                    </div>
                    <div className="col-span-1 text-center">
                      {editVoucherForm.lines.length > 2 && (
                        <button
                          type="button"
                          onClick={() =>
                            setEditVoucherForm({
                              ...editVoucherForm,
                              lines: editVoucherForm.lines.filter((_, i) => i !== idx)
                            })
                          }
                          className="text-rose-500 hover:text-rose-700 text-xs font-bold"
                        >
                          ✕
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>

              <div>
                <label className="block text-xs font-semibold text-[#0f2544] mb-1">Narration</label>
                <textarea
                  rows={2}
                  value={editVoucherForm.narration}
                  onChange={(e) =>
                    setEditVoucherForm({ ...editVoucherForm, narration: e.target.value })
                  }
                  className="w-full px-3 py-2 border border-[#cfddef] rounded-lg text-xs"
                />
              </div>

              <div className="flex justify-end gap-2.5 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => {
                    setEditingVoucher(null);
                    setEditVoucherForm(null);
                  }}
                  className="px-4 py-2 border border-[#cfddef] rounded-lg text-xs font-semibold text-[#334e6f]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingEditVoucher || !editVoucherTotals.balanced}
                  className="px-4 py-2 bg-[#1d6ce0] hover:bg-[#1458c2] text-white rounded-lg text-xs font-semibold disabled:opacity-50"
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
