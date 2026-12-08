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
  Calendar,
  ChevronLeft,
  ChevronRight,
  Search,
  Download,
  RefreshCw,
  Plus,
  Edit2,
  X,
  BarChart3,
  Lock,
  ArrowLeft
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
  const homePath = isBranchAdmin ? '/branch-dashboard' : '/company-dashboard';

  const urlFy = searchParams.get('fy');
  const urlFrom = searchParams.get('from');
  const urlTo = searchParams.get('to');
  const urlMonth = searchParams.get('month');
  const urlDate = searchParams.get('date');
  const urlType = searchParams.get('type');
  const urlQuery = searchParams.get('q');
  const urlVoucherId = searchParams.get('voucher');

  const defaultDay = getDefaultRangeForFY().asOnDate;
  const savedDate = sessionStorage.getItem('tectum_db_date');
  const savedType = sessionStorage.getItem('tectum_db_type');
  const savedQuery = sessionStorage.getItem('tectum_db_q');
  const savedVoucherId = sessionStorage.getItem('tectum_db_voucher_id');

  const [viewMode, setViewMode] = useState('REGISTER'); // 'REGISTER' | 'MONTHLY_OVERVIEW'
  const [selectedFyId, setSelectedFyId] = useState(urlFy || '');
  const [selectedMonthLabel, setSelectedMonthLabel] = useState(urlMonth || '');
  const [fromDate, setFromDate] = useState(urlFrom || urlDate || savedDate || defaultDay);
  const [toDate, setToDate] = useState(urlTo || urlDate || savedDate || defaultDay);
  const [selectedType, setSelectedType] = useState(urlType ?? savedType ?? '');
  const [searchQuery, setSearchQuery] = useState(urlQuery ?? savedQuery ?? '');
  const [selectedRowVoucherId, setSelectedRowVoucherId] = useState(
    urlVoucherId || savedVoucherId || ''
  );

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
  const isSingleDay = fromDate === toDate;

  const effectiveFyId = selectedFyId || activeFY?.financial_year_id || '';
  const currentFyObj = useMemo(
    () =>
      financialYears.find((f) => String(f.financial_year_id) === String(effectiveFyId)) ||
      monthlySummary.financial_year ||
      activeFY,
    [financialYears, effectiveFyId, monthlySummary.financial_year, activeFY]
  );

  // Sync URL & sessionStorage so filters, date, and selection survive detail view / return
  useEffect(() => {
    sessionStorage.setItem('tectum_db_date', fromDate);
    sessionStorage.setItem('tectum_db_type', selectedType);
    sessionStorage.setItem('tectum_db_q', searchQuery);
    if (selectedRowVoucherId) {
      sessionStorage.setItem('tectum_db_voucher_id', String(selectedRowVoucherId));
    }

    const next = new URLSearchParams();
    if (fromDate === toDate) {
      next.set('date', fromDate);
    } else {
      next.set('from', fromDate);
      next.set('to', toDate);
    }
    if (selectedType) next.set('type', selectedType);
    if (searchQuery) next.set('q', searchQuery);
    if (selectedRowVoucherId) next.set('voucher', String(selectedRowVoucherId));
    if (selectedMonthLabel) next.set('month', selectedMonthLabel);
    if (effectiveFyId) next.set('fy', String(effectiveFyId));
    setSearchParams(next, { replace: true });
  }, [fromDate, toDate, selectedType, searchQuery, selectedRowVoucherId, selectedMonthLabel, effectiveFyId, setSearchParams]);

  const fetchDayBook = useCallback(async () => {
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
      setDayBookData(
        res.data?.data || {
          count: 0,
          total_amount: '0.00',
          total_debit: '0.00',
          total_credit: '0.00',
          daily_balances: [],
          vouchers: []
        }
      );
    } catch (err) {
      console.error(err);
      toast.error('Failed to load Day Book');
    } finally {
      setLoading(false);
    }
  }, [companyId, effectiveFyId, fromDate, toDate, selectedType]);

  const fetchMonthlyOverview = useCallback(async () => {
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
  }, [companyId, effectiveFyId, selectedType]);

  const fetchLedgers = useCallback(async () => {
    if (!companyId) return;
    try {
      const res = await accountingApi.getLedgers({ company_id: companyId });
      setLedgersList(res.data?.data || []);
    } catch (err) {
      console.error(err);
    }
  }, [companyId]);

  useEffect(() => {
    fetchDayBook();
  }, [fetchDayBook]);

  useEffect(() => {
    if (viewMode === 'MONTHLY_OVERVIEW') {
      fetchMonthlyOverview();
    }
  }, [viewMode, fetchMonthlyOverview]);

  useEffect(() => {
    fetchLedgers();
  }, [fetchLedgers]);

  const filteredVouchers = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = dayBookData.vouchers || [];
    if (!q) return list;
    return list.filter((v) => {
      const acctStr = getSecondaryAccountLabel(v).toLowerCase();
      return (
        String(v.voucher_number || '').toLowerCase().includes(q) ||
        String(v.voucher_type_name || v.voucher_type_code || '').toLowerCase().includes(q) ||
        String(v.particulars || '').toLowerCase().includes(q) ||
        String(v.narration || '').toLowerCase().includes(q) ||
        acctStr.includes(q)
      );
    });
  }, [dayBookData.vouchers, searchQuery]);

  const selectedRowVoucher = useMemo(
    () =>
      filteredVouchers.find((v) => String(v.voucher_id) === String(selectedRowVoucherId)) ||
      filteredVouchers[0] ||
      null,
    [filteredVouchers, selectedRowVoucherId]
  );

  // Check if any voucher provides a meaningful non-midnight transaction time
  const hasTransactionTime = useMemo(
    () =>
      filteredVouchers.some((v) => {
        const t = v.transaction_time || v.voucher_time;
        return typeof t === 'string' && t.trim() !== '' && t.trim() !== '00:00' && t.trim() !== '00:00:00';
      }),
    [filteredVouchers]
  );

  const handleSetWorkingDate = (nextDate) => {
    if (!nextDate) return;
    setSelectedMonthLabel('');
    setFromDate(nextDate);
    setToDate(nextDate);
  };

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
      setLoading(true);
      const res = await accountingApi.getVoucherById(v.voucher_id);
      const voucherData = res.data.data;
      if (
        voucherData.source_module === 'SALES_INVOICE' ||
        voucherData.source_module === 'PURCHASE_INVOICE' ||
        voucherData.source_module === 'PURCHASE_BILL'
      ) {
        toast.error(`This voucher was automatically posted by ${voucherData.source_module}. Please edit it via that module.`);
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
      setLoading(false);
    }
  };

  const handleUpdateVoucher = async (e) => {
    e.preventDefault();
    if (!editVoucherForm || !editingVoucher) return;
    try {
      const parsedLines = editVoucherForm.lines
        .filter((l) => l.ledger_id && (parseFloat(l.debit_amount) > 0 || parseFloat(l.credit_amount) > 0))
        .map((l) => ({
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
        toast.error(`Voucher is not balanced! Total Debit (${formatINR(totalDr)}) must equal Total Credit (${formatINR(totalCr)})`);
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
      fetchDayBook();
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
          ledger_id: parseInt(l.ledger_id),
          debit_amount: parseFloat(l.debit_amount) || 0,
          credit_amount: parseFloat(l.credit_amount) || 0,
          narration: l.narration
        }));

      const totalDr = parsedLines.reduce((s, l) => s + l.debit_amount, 0);
      const totalCr = parsedLines.reduce((s, l) => s + l.credit_amount, 0);

      if (Math.abs(totalDr - totalCr) > 0.01) {
        toast.error(`Voucher is not balanced! Total Debit (${formatINR(totalDr)}) must equal Total Credit (${formatINR(totalCr)})`);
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
        voucher_date: fromDate || new Date().toISOString().split('T')[0],
        narration: '',
        reference_number: '',
        lines: [
          { ledger_id: '', debit_amount: '', credit_amount: '', narration: '' },
          { ledger_id: '', debit_amount: '', credit_amount: '', narration: '' }
        ]
      });
      fetchDayBook();
    } catch (err) {
      console.error(err);
      toast.error(err.response?.data?.message || 'Failed to create voucher');
    }
  };

  const editVoucherTotals = useMemo(() => {
    if (!editVoucherForm?.lines) return { dr: 0, cr: 0, diff: 0, balanced: true };
    const dr = editVoucherForm.lines.reduce((s, l) => s + (parseFloat(l.debit_amount) || 0), 0);
    const cr = editVoucherForm.lines.reduce((s, l) => s + (parseFloat(l.credit_amount) || 0), 0);
    const diff = Math.abs(dr - cr);
    return { dr, cr, diff, balanced: diff <= 0.01 && dr > 0 };
  }, [editVoucherForm?.lines]);

  const handleExport = useCallback(() => {
    const headers = ['Date', 'Voucher No.', 'Type', 'Particulars', 'Account', 'Amount (INR)', 'Narration'];
    const rows = filteredVouchers.map((v) => [
      v.voucher_date ? String(v.voucher_date).split('T')[0] : '',
      v.voucher_number,
      v.voucher_type_name || v.voucher_type_code,
      v.particulars || '',
      getSecondaryAccountLabel(v),
      parseFloat(v.total_debit || v.total_credit || 0).toFixed(2),
      v.narration || ''
    ]);
    downloadCsv(`day-book-${fromDate}${toDate !== fromDate ? `-to-${toDate}` : ''}.csv`, headers, rows);
    toast.success('Day Book exported');
  }, [filteredVouchers, fromDate, toDate]);

  // Close top-most modal on Escape while preserving date, filters, and row selection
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
    window.addEventListener('keydown', onEsc);
    return () => window.removeEventListener('keydown', onEsc);
  }, [isModalOpen, isNewVoucherOpen, editingVoucher]);

  // Keyboard navigation: ↑/↓ select voucher, Enter open voucher, Shift+E export, Shift+D date
  useEffect(() => {
    const onKeyDown = (e) => {
      if (isModalOpen || isNewVoucherOpen || editingVoucher || viewMode !== 'REGISTER') return;
      if (document.querySelector('[data-tectum-open-overlay="true"]')) return;
      const activeEl = document.activeElement;
      const inInput = activeEl && ['INPUT', 'SELECT', 'TEXTAREA'].includes(activeEl.tagName);

      if (e.key === 'ArrowDown' && !inInput && filteredVouchers.length > 0) {
        e.preventDefault();
        const idx = filteredVouchers.findIndex((v) => String(v.voucher_id) === String(selectedRowVoucher?.voucher_id));
        const nextIdx = idx < 0 ? 0 : (idx + 1) % filteredVouchers.length;
        setSelectedRowVoucherId(String(filteredVouchers[nextIdx].voucher_id));
      } else if (e.key === 'ArrowUp' && !inInput && filteredVouchers.length > 0) {
        e.preventDefault();
        const idx = filteredVouchers.findIndex((v) => String(v.voucher_id) === String(selectedRowVoucher?.voucher_id));
        const prevIdx = idx <= 0 ? filteredVouchers.length - 1 : idx - 1;
        setSelectedRowVoucherId(String(filteredVouchers[prevIdx].voucher_id));
      } else if (e.key === 'Enter' && !inInput && selectedRowVoucher) {
        e.preventDefault();
        handleOpenVoucherModal(selectedRowVoucher);
      } else if (e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey && e.key.toUpperCase() === 'E' && !inInput) {
        e.preventDefault();
        handleExport();
      } else if (e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey && e.key.toUpperCase() === 'D' && !inInput) {
        e.preventDefault();
        dateInputRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    filteredVouchers,
    selectedRowVoucher,
    isModalOpen,
    isNewVoucherOpen,
    editingVoucher,
    viewMode,
    handleOpenVoucherModal,
    handleExport
  ]);

  const handleSelectFinancialYear = async (fyId) => {
    const chosen = financialYears.find((f) => String(f.financial_year_id) === String(fyId));
    setSelectedFyId(String(fyId));
    setSelectedMonthLabel('');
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
    setViewMode('REGISTER');
  };

  return (
    <div className="max-w-[1440px] mx-auto px-4 sm:px-6 py-4 space-y-4">
      {/* Breadcrumb + Page Title */}
      <div className="space-y-2">
        <TectumBreadcrumb section="Reports" />

        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-3 flex-wrap">
            <h1 className="text-[24px] sm:text-[26px] font-bold tracking-tight text-[#0f2544] leading-tight">
              Day Book
            </h1>
            {!isSingleDay && (
              <span className="px-2.5 py-0.5 rounded-md bg-[#dfeeff] text-[#0b5ed7] text-xs font-semibold">
                {selectedMonthLabel || `${formatDisplayDate(fromDate)} – ${formatDisplayDate(toDate)}`}
              </span>
            )}
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            <div className="inline-flex p-0.5 bg-white border border-[#d6e2f0] rounded-lg text-xs">
              <button
                type="button"
                onClick={() => setViewMode('REGISTER')}
                className={`px-2.5 py-1 rounded-md font-semibold transition ${
                  viewMode === 'REGISTER' ? 'bg-[#1d6ce0] text-white' : 'text-[#334e6f] hover:bg-[#f4f9ff]'
                }`}
              >
                Register
              </button>
              <button
                type="button"
                onClick={() => setViewMode('MONTHLY_OVERVIEW')}
                className={`px-2.5 py-1 rounded-md font-semibold transition inline-flex items-center gap-1 ${
                  viewMode === 'MONTHLY_OVERVIEW' ? 'bg-[#1d6ce0] text-white' : 'text-[#334e6f] hover:bg-[#f4f9ff]'
                }`}
              >
                <BarChart3 className="w-3.5 h-3.5" />
                FY Monthly
              </button>
            </div>

            <button
              type="button"
              onClick={() => setIsNewVoucherOpen(true)}
              className="h-8 px-3 bg-white border border-[#d6e2f0] hover:border-[#1d6ce0] text-[#0b5ed7] rounded-lg text-xs font-semibold inline-flex items-center gap-1 transition"
            >
              <Plus className="w-3.5 h-3.5" />
              New voucher
            </button>

            <button
              type="button"
              onClick={fetchDayBook}
              className="w-8 h-8 bg-white border border-[#d6e2f0] hover:bg-[#f4f9ff] rounded-lg text-[#334e6f] flex items-center justify-center transition"
              title="Refresh Day Book"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin text-[#1d6ce0]' : ''}`} />
            </button>
          </div>
        </div>

        {/* Filter & Date Toolbar */}
        {viewMode === 'REGISTER' && (
          <div className="flex flex-wrap items-end gap-3 pt-1">
            {/* Previous / Working Date / Next */}
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => handleSetWorkingDate(shiftIsoDate(fromDate, -1))}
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
                  value={fromDate}
                  onChange={(e) => handleSetWorkingDate(e.target.value)}
                  aria-label="Working date"
                  className="bg-transparent font-medium text-[#0f2544] focus:outline-none tabular-nums"
                />
              </div>

              <button
                type="button"
                onClick={() => handleSetWorkingDate(shiftIsoDate(fromDate, 1))}
                className="w-9 h-9 bg-white border border-[#cfddef] hover:bg-[#f4f9ff] rounded-lg text-[#0f2544] flex items-center justify-center transition"
                title="Next day"
                aria-label="Next day"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>

            {/* Voucher Type Filter */}
            <div className="min-w-[175px]">
              <label className="block text-[11.5px] font-medium text-[#5e7491] mb-1">Voucher type</label>
              <select
                value={selectedType}
                onChange={(e) => setSelectedType(e.target.value)}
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

            {/* Search Vouchers */}
            <div className="flex-1 min-w-[210px] max-w-[340px]">
              <label className="block text-[11.5px] font-medium text-[#5e7491] mb-1">Search vouchers</label>
              <div className="flex items-center gap-2 h-9 px-3 bg-white border border-[#cfddef] focus-within:border-[#1d6ce0] rounded-lg transition">
                <Search className="w-4 h-4 text-slate-400 shrink-0" />
                <input
                  type="text"
                  data-no-tally-enter="true"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search vouchers..."
                  aria-label="Search vouchers"
                  className="w-full bg-transparent text-[13px] text-[#0f2544] placeholder:text-slate-400 focus:outline-none"
                />
              </div>
            </div>

            {/* Export Button */}
            <button
              type="button"
              onClick={handleExport}
              className="inline-flex items-center gap-1.5 h-9 px-3.5 bg-white border border-[#8db7ed] hover:bg-[#f0f7ff] text-[#0b5ed7] rounded-lg text-[13px] font-semibold transition ml-auto"
            >
              <Download className="w-4 h-4" />
              <span>Export</span>
            </button>
          </div>
        )}
      </div>

      {/* ================================================================= */}
      {/* VIEW 1: REGISTER (Default TectumSME Day Book)                     */}
      {/* ================================================================= */}
      {viewMode === 'REGISTER' && (
        <div className="bg-white border border-[#d6e2f0] rounded-xl shadow-[0_2px_10px_rgba(15,37,68,0.03)] p-4 sm:p-5 space-y-4">
          <div className="border border-[#dce7f4] rounded-xl overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="bg-[#eaf2fc] border-b border-[#d6e4f5] text-[12.5px] font-semibold text-[#0f2544]">
                    {hasTransactionTime && <th className="py-2.5 px-4 w-24">Time</th>}
                    <th className="py-2.5 px-4 w-40">Voucher no.</th>
                    <th className="py-2.5 px-4 w-36">Type</th>
                    <th className="py-2.5 px-4">Particulars</th>
                    <th className="py-2.5 px-4 w-40 text-right">Amount (₹)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#edf3fa] text-[13.5px]">
                  {loading ? (
                    <tr>
                      <td colSpan={hasTransactionTime ? 5 : 4} className="py-12 text-center text-sm text-slate-400">
                        Loading Day Book vouchers…
                      </td>
                    </tr>
                  ) : filteredVouchers.length === 0 ? (
                    <tr>
                      <td colSpan={hasTransactionTime ? 5 : 4} className="py-12 text-center text-sm text-slate-400">
                        No vouchers recorded for{' '}
                        {isSingleDay
                          ? formatDisplayDate(fromDate)
                          : `${formatDisplayDate(fromDate)} – ${formatDisplayDate(toDate)}`}
                        .
                      </td>
                    </tr>
                  ) : (
                    filteredVouchers.map((v) => {
                      const isSelected = String(v.voucher_id) === String(selectedRowVoucher?.voucher_id);
                      const amountVal = parseFloat(v.total_debit || v.total_credit || 0);
                      return (
                        <tr
                          key={v.voucher_id}
                          onClick={() => setSelectedRowVoucherId(String(v.voucher_id))}
                          onDoubleClick={() => handleOpenVoucherModal(v)}
                          className={`cursor-pointer transition ${
                            isSelected
                              ? 'tectum-row-selected text-[#0f2544]'
                              : 'bg-white text-[#0f2544] hover:bg-[#f6faff]'
                          }`}
                        >
                          {hasTransactionTime && (
                            <td className="py-3 px-4 tabular-nums text-[#475d79]">
                              {v.transaction_time || v.voucher_time || '—'}
                            </td>
                          )}
                          <td className="py-3 px-4 font-mono font-medium text-[#0f2544]">
                            {v.voucher_number}
                          </td>
                          <td className="py-3 px-4 text-[#334e6f]">
                            {v.voucher_type_name || v.base_category}
                          </td>
                          <td className="py-3 px-4 font-medium text-[#0f2544]">
                            {v.particulars || '—'}
                          </td>
                          <td className="py-3 px-4 text-right tabular-nums font-medium text-[#0f2544]">
                            {formatAmount(amountVal)}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* Selected Voucher Narration & Account Strip + Open Voucher */}
          <div className="border border-[#dce7f4] bg-[#fbfdff] rounded-xl px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 flex-1 min-w-0">
              <div className="min-w-0">
                <div className="text-[11.5px] font-medium text-[#5e7491]">Narration</div>
                <div className="text-[13.5px] font-medium text-[#0f2544] truncate mt-0.5">
                  {selectedRowVoucher ? selectedRowVoucher.narration || 'No narration recorded' : '—'}
                </div>
              </div>
              <div className="sm:border-l sm:border-[#e3ecf7] sm:pl-4 min-w-0">
                <div className="text-[11.5px] font-medium text-[#5e7491]">Account</div>
                <div className="text-[13.5px] font-medium text-[#0f2544] truncate mt-0.5">
                  {selectedRowVoucher ? getSecondaryAccountLabel(selectedRowVoucher) : '—'}
                </div>
              </div>
            </div>

            <button
              type="button"
              disabled={!selectedRowVoucher}
              onClick={() => handleOpenVoucherModal(selectedRowVoucher)}
              className="h-9 px-4 bg-[#1d6ce0] hover:bg-[#1458c2] text-white rounded-lg text-[13px] font-semibold shrink-0 transition disabled:opacity-40"
            >
              Open voucher
            </button>
          </div>
        </div>
      )}

      {/* ================================================================= */}
      {/* VIEW 2: MONTHLY P&L OVERVIEW (Preserved FY Drill-Down)            */}
      {/* ================================================================= */}
      {viewMode === 'MONTHLY_OVERVIEW' && (
        <div className="bg-white border border-[#d6e2f0] rounded-xl p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-bold text-[#0f2544]">
                Financial Year Monthly Summary ({currentFyObj?.year_label || 'Active FY'})
              </h2>
              <p className="text-xs text-[#5e7491]">
                Click any month row to drill down into that month&apos;s Day Book register.
              </p>
            </div>
            <div className="flex items-center gap-2">
              {financialYears.length > 0 && (
                <select
                  value={effectiveFyId}
                  onChange={(e) => handleSelectFinancialYear(e.target.value)}
                  className="h-9 px-3 bg-white border border-[#cfddef] rounded-lg text-xs font-semibold text-[#0f2544]"
                >
                  {financialYears.map((fy) => (
                    <option key={fy.financial_year_id} value={fy.financial_year_id}>
                      {fy.year_label}
                    </option>
                  ))}
                </select>
              )}
              <button
                type="button"
                onClick={() => setViewMode('REGISTER')}
                className="h-9 px-3 bg-[#f0f7ff] border border-[#bfd7f2] text-[#0b5ed7] rounded-lg text-xs font-semibold inline-flex items-center gap-1"
              >
                <ArrowLeft className="w-3.5 h-3.5" /> Back to Register
              </button>
            </div>
          </div>

          <div className="border border-[#dce7f4] rounded-xl overflow-x-auto">
            <table className="w-full text-left text-xs border-collapse">
              <thead className="bg-[#eaf2fc] border-b border-[#d6e4f5] text-[#0f2544] font-semibold">
                <tr>
                  <th className="py-2.5 px-4">Month</th>
                  <th className="py-2.5 px-4">Period</th>
                  <th className="py-2.5 px-4 text-center">Vouchers</th>
                  <th className="py-2.5 px-4 text-right">Income (Cr)</th>
                  <th className="py-2.5 px-4 text-right">Expense (Dr)</th>
                  <th className="py-2.5 px-4 text-right">Net Profit / (Loss)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#edf3fa]">
                {monthlyLoading ? (
                  <tr>
                    <td colSpan={6} className="py-10 text-center text-slate-400">
                      Loading monthly summary…
                    </td>
                  </tr>
                ) : (monthlySummary.months || []).length === 0 ? (
                  <tr>
                    <td colSpan={6} className="py-10 text-center text-slate-400">
                      No monthly periods found for this Financial Year.
                    </td>
                  </tr>
                ) : (
                  (monthlySummary.months || []).map((m) => {
                    const netVal = parseFloat(m.net_profit_loss) || 0;
                    return (
                      <tr
                        key={m.period_id || m.month_label}
                        onClick={() => handleDrillDownMonth(m)}
                        className="cursor-pointer hover:bg-[#f4f9ff] transition"
                      >
                        <td className="py-2.5 px-4 font-semibold text-[#0f2544] flex items-center gap-2">
                          <span>{m.month_label}</span>
                          {m.is_locked && (
                            <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-rose-100 text-rose-700 text-[10px] font-semibold">
                              <Lock className="w-2.5 h-2.5" /> Locked
                            </span>
                          )}
                        </td>
                        <td className="py-2.5 px-4 font-mono text-slate-500">
                          {m.start_date} → {m.end_date}
                        </td>
                        <td className="py-2.5 px-4 text-center font-semibold">{m.voucher_count}</td>
                        <td className="py-2.5 px-4 text-right tabular-nums text-emerald-700 font-medium">
                          {formatINR(m.income || 0)}
                        </td>
                        <td className="py-2.5 px-4 text-right tabular-nums text-rose-700 font-medium">
                          {formatINR(m.expense || 0)}
                        </td>
                        <td
                          className={`py-2.5 px-4 text-right tabular-nums font-bold ${
                            netVal >= 0 ? 'text-[#0f2544]' : 'text-rose-700'
                          }`}
                        >
                          {formatINR(netVal)}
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

      <TectumFooter
        leftText={`${filteredVouchers.length} ${filteredVouchers.length === 1 ? 'voucher' : 'vouchers'}`}
        hints={[
          { keys: ['↑', '↓'], label: 'Select row' },
          { keys: ['Enter'], label: 'Open voucher' },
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
                  <p className="font-semibold text-[#0f2544] mt-0.5">{formatDisplayDate(detailVoucher.voucher_date)}</p>
                </div>
                <div>
                  <span className="text-slate-400">Voucher Type</span>
                  <p className="font-semibold text-[#0f2544] mt-0.5">{detailVoucher.voucher_type_name}</p>
                </div>
                <div>
                  <span className="text-slate-400">Reference</span>
                  <p className="font-semibold text-[#0f2544] mt-0.5">{detailVoucher.reference_number || 'N/A'}</p>
                </div>
                <div>
                  <span className="text-slate-400">Posted By</span>
                  <p className="font-semibold text-[#0f2544] mt-0.5">{detailVoucher.created_by_name || 'System'}</p>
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
                          <span className="block text-[10.5px] font-mono text-slate-400">{line.ledger_code}</span>
                        </td>
                        <td className="py-2.5 px-3 text-slate-500">
                          {line.group_name || '—'}
                          <span className="block uppercase text-[10px] text-slate-400">{line.nature || ''}</span>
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
              <span className="text-xs text-slate-500">Double-entry lines must balance for posted vouchers.</span>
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
                  <label className="block text-xs font-semibold text-[#0f2544] mb-1">Voucher Type</label>
                  <select
                    value={newVoucherForm.voucher_type_code}
                    onChange={(e) => setNewVoucherForm({ ...newVoucherForm, voucher_type_code: e.target.value })}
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
                    onChange={(e) => setNewVoucherForm({ ...newVoucherForm, voucher_date: e.target.value })}
                    className="w-full h-9 px-3 border border-[#cfddef] rounded-lg text-xs bg-white"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-[#0f2544] mb-1">Reference No</label>
                  <input
                    type="text"
                    placeholder="Ref / Chq / Voucher No"
                    value={newVoucherForm.reference_number}
                    onChange={(e) => setNewVoucherForm({ ...newVoucherForm, reference_number: e.target.value })}
                    className="w-full h-9 px-3 border border-[#cfddef] rounded-lg text-xs bg-white font-mono"
                  />
                </div>
              </div>

              <div className="space-y-2">
                {newVoucherForm.lines.map((l, idx) => (
                  <div key={idx} className="grid grid-cols-12 gap-2 items-center bg-[#f8fbff] p-2 rounded-lg border border-[#dce7f4]">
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
                      lines: [...newVoucherForm.lines, { ledger_id: '', debit_amount: '', credit_amount: '', narration: '' }]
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
                  onChange={(e) => setNewVoucherForm({ ...newVoucherForm, narration: e.target.value })}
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
                <h2 className="text-base font-bold text-[#0f2544]">Voucher #{editingVoucher.voucher_number}</h2>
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

            <form onSubmit={handleUpdateVoucher} className="p-5 space-y-4 max-h-[80vh] overflow-y-auto">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-[#0f2544] mb-1">Voucher Date *</label>
                  <input
                    type="date"
                    required
                    value={editVoucherForm.voucher_date}
                    onChange={(e) => setEditVoucherForm({ ...editVoucherForm, voucher_date: e.target.value })}
                    className="w-full h-9 px-3 border border-[#cfddef] rounded-lg text-xs"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-[#0f2544] mb-1">Reference No</label>
                  <input
                    type="text"
                    value={editVoucherForm.reference_number}
                    onChange={(e) => setEditVoucherForm({ ...editVoucherForm, reference_number: e.target.value })}
                    className="w-full h-9 px-3 border border-[#cfddef] rounded-lg text-xs font-mono"
                  />
                </div>
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-semibold text-[#0f2544]">Double-Entry Ledger Lines</span>
                  <div className="flex items-center gap-3 tabular-nums">
                    <span>Dr: <strong>{formatINR(editVoucherTotals.dr)}</strong></span>
                    <span>Cr: <strong>{formatINR(editVoucherTotals.cr)}</strong></span>
                    <span
                      className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                        editVoucherTotals.balanced ? 'bg-emerald-50 text-emerald-700' : 'bg-rose-50 text-rose-700'
                      }`}
                    >
                      {editVoucherTotals.balanced ? 'Balanced' : `Diff: ${formatINR(editVoucherTotals.diff)}`}
                    </span>
                  </div>
                </div>

                {editVoucherForm.lines.map((l, idx) => (
                  <div key={idx} className="grid grid-cols-12 gap-2 items-center bg-[#f8fbff] p-2 rounded-lg border border-[#dce7f4]">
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
                  onChange={(e) => setEditVoucherForm({ ...editVoucherForm, narration: e.target.value })}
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
