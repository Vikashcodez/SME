import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { useFinancialYear } from '../../context/FinancialYearContext';
import { accounting as accountingApi } from '../../services/api';
import toast from 'react-hot-toast';
import {
  CalendarRange,
  CheckCircle2,
  Plus,
  Lock,
  Unlock,
  RefreshCw,
  ArrowRight,
  BookOpen,
  AlertTriangle,
  ShieldCheck,
  Calendar,
  Save
} from 'lucide-react';

const formatShortDate = (iso) => {
  if (!iso) return '—';
  return new Date(`${iso}T00:00:00`).toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric'
  });
};

const FinancialYearSettings = () => {
  const { user, isBranchAdmin } = useAuth();
  const companyId = user?.company_id;
  const navigate = useNavigate();
  const {
    financialYears,
    activeFY,
    loadingFY,
    refreshFinancialYears,
    switchFinancialYear
  } = useFinancialYear();

  const currentCalYear = new Date().getFullYear();
  const baseStartYr = new Date().getMonth() >= 3 ? currentCalYear : currentCalYear - 1;

  const [form, setForm] = useState({
    year_label: `FY ${baseStartYr + 1}-${baseStartYr + 2}`,
    start_date: `${baseStartYr + 1}-04-01`,
    end_date: `${baseStartYr + 2}-03-31`,
    books_beginning_from: `${baseStartYr + 1}-04-01`,
    set_as_current: true
  });
  const [creating, setCreating] = useState(false);
  const [busyId, setBusyId] = useState(null);
  const [editingBooksDate, setEditingBooksDate] = useState({});

  const dayBookRoute = isBranchAdmin ? '/branch/day-book' : '/day-book';
  const plRoute = isBranchAdmin ? '/branch/profit-and-loss' : '/profit-and-loss';

  const applyPreset = (type) => {
    if (type === 'PREV') {
      const sy = baseStartYr - 1;
      setForm({
        year_label: `FY ${sy}-${sy + 1}`,
        start_date: `${sy}-04-01`,
        end_date: `${sy + 1}-03-31`,
        books_beginning_from: `${sy}-04-01`,
        set_as_current: false
      });
    } else if (type === 'CURR') {
      setForm({
        year_label: `FY ${baseStartYr}-${baseStartYr + 1}`,
        start_date: `${baseStartYr}-04-01`,
        end_date: `${baseStartYr + 1}-03-31`,
        books_beginning_from: `${baseStartYr}-04-01`,
        set_as_current: true
      });
    } else if (type === 'NEXT') {
      const sy = baseStartYr + 1;
      setForm({
        year_label: `FY ${sy}-${sy + 1}`,
        start_date: `${sy}-04-01`,
        end_date: `${sy + 1}-03-31`,
        books_beginning_from: `${sy}-04-01`,
        set_as_current: false
      });
    } else if (type === 'CAL') {
      setForm({
        year_label: `CY ${currentCalYear}`,
        start_date: `${currentCalYear}-01-01`,
        end_date: `${currentCalYear}-12-31`,
        books_beginning_from: `${currentCalYear}-01-01`,
        set_as_current: false
      });
    }
  };

  const handleStartDateChange = (newStart) => {
    setForm((prev) => {
      const dt = newStart ? new Date(`${newStart}T00:00:00`) : null;
      let nextEnd = prev.end_date;
      let nextLabel = prev.year_label;
      if (dt && !Number.isNaN(dt.getTime())) {
        const endDt = new Date(dt);
        endDt.setFullYear(endDt.getFullYear() + 1);
        endDt.setDate(endDt.getDate() - 1);
        nextEnd = endDt.toISOString().split('T')[0];
        nextLabel = `FY ${dt.getFullYear()}-${endDt.getFullYear()}`;
      }
      return {
        ...prev,
        start_date: newStart,
        end_date: nextEnd,
        books_beginning_from: newStart,
        year_label: nextLabel
      };
    });
  };

  const handleCreateFY = async (e) => {
    e.preventDefault();
    if (!companyId) return;
    if (!form.year_label.trim() || !form.start_date || !form.end_date) {
      toast.error('Please enter Year Label, Start Date, and End Date.');
      return;
    }
    try {
      setCreating(true);
      const res = await accountingApi.createFinancialYear({
        ...form,
        company_id: companyId
      });
      toast.success(res.data?.message || `Created ${form.year_label}`);
      await refreshFinancialYears();
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to create Financial Year');
    } finally {
      setCreating(false);
    }
  };

  const handleToggleClose = async (fy) => {
    try {
      setBusyId(fy.financial_year_id);
      const res = await accountingApi.toggleFinancialYearClose(fy.financial_year_id, {
        company_id: companyId,
        closed: !fy.is_closed
      });
      toast.success(res.data?.message || 'Financial Year status updated');
      await refreshFinancialYears();
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to update Financial Year');
    } finally {
      setBusyId(null);
    }
  };

  const handleSaveBooksDate = async (fy) => {
    const newDate = editingBooksDate[fy.financial_year_id];
    if (!newDate) return;
    try {
      setBusyId(fy.financial_year_id);
      await accountingApi.updateFinancialYear(fy.financial_year_id, {
        company_id: companyId,
        books_beginning_from: newDate
      });
      toast.success(`Updated Books Beginning From for ${fy.year_label}`);
      await refreshFinancialYears();
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to update date');
    } finally {
      setBusyId(null);
    }
  };

  const handleTogglePeriodLock = async (period) => {
    try {
      setBusyId(`p-${period.period_id}`);
      await accountingApi.setPeriodLock(period.period_id, { locked: !period.is_locked });
      toast.success(`${period.month_label} ${!period.is_locked ? 'locked' : 'unlocked'}`);
      await refreshFinancialYears();
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to update period lock');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="p-4 sm:p-6 max-w-7xl mx-auto space-y-6">
      {/* Header Banner */}
      <div className="bg-white rounded-2xl border border-slate-200/80 shadow-sm p-6 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="flex items-start gap-3.5">
          <div className="p-3 bg-indigo-50 text-indigo-600 rounded-xl border border-indigo-100">
            <CalendarRange className="w-6 h-6" />
          </div>
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <h1 className="text-xl sm:text-2xl font-bold text-slate-900">
                Financial Year &amp; Tally Period Configuration
              </h1>
              {activeFY && (
                <span className="px-2.5 py-0.5 rounded-full text-xs font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">
                  Active: {activeFY.year_label}
                </span>
              )}
            </div>
            <p className="text-xs sm:text-sm text-slate-500 mt-1">
              Define Tally-compliant accounting Financial Years, set Books Beginning From dates, control monthly period locks, and switch active reporting year.
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2.5 flex-wrap">
          <button
            type="button"
            onClick={() => navigate(dayBookRoute)}
            className="inline-flex items-center gap-2 px-4 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-xs font-semibold shadow-sm transition"
          >
            <BookOpen className="w-4 h-4" />
            Open Day Book (Monthly P&amp;L)
          </button>
          <button
            type="button"
            onClick={() => navigate(plRoute)}
            className="inline-flex items-center gap-2 px-4 py-2 bg-slate-900 hover:bg-slate-800 text-white rounded-xl text-xs font-semibold shadow-sm transition"
          >
            Profit &amp; Loss Account
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={refreshFinancialYears}
            className="p-2 border border-slate-200 hover:bg-slate-50 rounded-xl text-slate-600"
            title="Refresh"
          >
            <RefreshCw className={`w-4 h-4 ${loadingFY ? 'animate-spin text-indigo-600' : ''}`} />
          </button>
        </div>
      </div>

      {/* Active Financial Year Snapshot */}
      {activeFY && (
        <div className="bg-gradient-to-r from-slate-900 via-indigo-950 to-slate-900 text-white rounded-2xl p-5 shadow-sm grid grid-cols-2 sm:grid-cols-5 gap-4 items-center">
          <div>
            <span className="text-[10px] uppercase tracking-widest text-indigo-300 font-bold">Current Financial Year</span>
            <div className="text-xl font-bold mt-0.5">{activeFY.year_label}</div>
          </div>
          <div>
            <span className="text-[10px] uppercase tracking-widest text-slate-400 font-semibold">Period Range</span>
            <div className="text-xs sm:text-sm font-semibold mt-0.5 font-mono">
              {formatShortDate(activeFY.start_date)} → {formatShortDate(activeFY.end_date)}
            </div>
          </div>
          <div>
            <span className="text-[10px] uppercase tracking-widest text-slate-400 font-semibold">Books Beginning From</span>
            <div className="text-xs sm:text-sm font-semibold mt-0.5 font-mono text-emerald-300">
              {formatShortDate(activeFY.books_beginning_from || activeFY.start_date)}
            </div>
          </div>
          <div>
            <span className="text-[10px] uppercase tracking-widest text-slate-400 font-semibold">Posted Vouchers</span>
            <div className="text-sm font-bold mt-0.5">
              {activeFY.voucher_count || 0} Entries ({12 - (activeFY.locked_period_count || 0)}/12 Months Open)
            </div>
          </div>
          <div className="flex justify-start sm:justify-end">
            <span className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold ${
              activeFY.is_closed
                ? 'bg-rose-500/20 text-rose-200 border border-rose-400/40'
                : 'bg-emerald-500/20 text-emerald-200 border border-emerald-400/40'
            }`}>
              {activeFY.is_closed ? <Lock className="w-3.5 h-3.5" /> : <ShieldCheck className="w-3.5 h-3.5" />}
              {activeFY.is_closed ? 'Year Closed' : 'Active & Open'}
            </span>
          </div>
        </div>
      )}

      {/* Define New Financial Year Form */}
      <form onSubmit={handleCreateFY} className="bg-white rounded-2xl border border-slate-200/80 shadow-sm p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-100 pb-4">
          <div>
            <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
              <Plus className="w-4 h-4 text-indigo-600" />
              Define / Add New Financial Year (Tally Period)
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Each Financial Year automatically creates 12 monthly accounting periods and links vouchers matching the date range.
            </p>
          </div>
          <div className="flex items-center gap-1.5 flex-wrap text-xs">
            <span className="text-slate-400 font-medium mr-1">Quick Presets:</span>
            <button type="button" onClick={() => applyPreset('PREV')} className="px-2.5 py-1 bg-slate-100 hover:bg-slate-200 rounded-lg font-semibold text-slate-700">
              FY {baseStartYr - 1}-{baseStartYr}
            </button>
            <button type="button" onClick={() => applyPreset('CURR')} className="px-2.5 py-1 bg-indigo-50 hover:bg-indigo-100 rounded-lg font-semibold text-indigo-700">
              FY {baseStartYr}-{baseStartYr + 1}
            </button>
            <button type="button" onClick={() => applyPreset('NEXT')} className="px-2.5 py-1 bg-emerald-50 hover:bg-emerald-100 rounded-lg font-semibold text-emerald-700">
              FY {baseStartYr + 1}-{baseStartYr + 2}
            </button>
            <button type="button" onClick={() => applyPreset('CAL')} className="px-2.5 py-1 bg-slate-100 hover:bg-slate-200 rounded-lg font-semibold text-slate-700">
              Jan–Dec ({currentCalYear})
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">Financial Year Label *</label>
            <input
              type="text"
              required
              value={form.year_label}
              onChange={(e) => setForm({ ...form, year_label: e.target.value })}
              placeholder="e.g. FY 2027-2028"
              className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-semibold"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">Financial Year Begins From *</label>
            <input
              type="date"
              required
              value={form.start_date}
              onChange={(e) => handleStartDateChange(e.target.value)}
              className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-mono"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">Financial Year Ends On *</label>
            <input
              type="date"
              required
              min={form.start_date}
              value={form.end_date}
              onChange={(e) => setForm({ ...form, end_date: e.target.value })}
              className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-mono"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">Books Beginning From (Tally)</label>
            <input
              type="date"
              min={form.start_date}
              max={form.end_date}
              value={form.books_beginning_from}
              onChange={(e) => setForm({ ...form, books_beginning_from: e.target.value })}
              className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-mono"
            />
          </div>
        </div>

        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-2">
          <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-700 cursor-pointer">
            <input
              type="checkbox"
              checked={form.set_as_current}
              onChange={(e) => setForm({ ...form, set_as_current: e.target.checked })}
              className="rounded accent-indigo-600"
            />
            Make this the Active / Current Financial Year immediately
          </label>
          <button
            type="submit"
            disabled={creating}
            className="px-5 py-2.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-xs font-bold shadow-sm disabled:opacity-50"
          >
            {creating ? 'Creating Financial Year...' : 'Create Financial Year & 12 Periods'}
          </button>
        </div>
      </form>

      {/* Configured Financial Years & 12 Monthly Accounting Periods */}
      <div className="space-y-4">
        <h2 className="text-base font-bold text-slate-900">
          Configured Financial Years ({financialYears.length})
        </h2>

        {financialYears.length === 0 ? (
          <div className="bg-white rounded-2xl border border-slate-200 p-10 text-center text-sm text-slate-400">
            No financial years configured yet. Define one above to begin.
          </div>
        ) : (
          financialYears.map((fy) => {
            const isSelected = activeFY && String(activeFY.financial_year_id) === String(fy.financial_year_id);
            const draftBooksDate = editingBooksDate[fy.financial_year_id] ?? fy.books_beginning_from ?? fy.start_date;
            return (
              <div
                key={fy.financial_year_id}
                className={`bg-white rounded-2xl border shadow-sm overflow-hidden transition ${
                  isSelected ? 'border-indigo-300 ring-2 ring-indigo-500/15' : 'border-slate-200/80'
                }`}
              >
                {/* FY Header Row */}
                <div className="p-5 border-b border-slate-100 bg-slate-50/70 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                  <div className="space-y-1">
                    <div className="flex items-center gap-2.5 flex-wrap">
                      <Calendar className="w-4 h-4 text-indigo-600" />
                      <span className="text-base font-bold text-slate-900">{fy.year_label}</span>
                      {fy.is_current && (
                        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-emerald-100 text-emerald-800">
                          <CheckCircle2 className="w-3 h-3" /> Current Active FY
                        </span>
                      )}
                      {fy.is_closed ? (
                        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-rose-100 text-rose-700">
                          <Lock className="w-3 h-3" /> Closed
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-blue-50 text-blue-700">
                          Open
                        </span>
                      )}
                    </div>
                    <div className="text-xs text-slate-500 flex flex-wrap items-center gap-3">
                      <span className="font-mono">{formatShortDate(fy.start_date)} — {formatShortDate(fy.end_date)}</span>
                      <span>•</span>
                      <span>{fy.voucher_count || 0} posted vouchers</span>
                      <span>•</span>
                      <span>{fy.locked_period_count || 0} / {fy.periods?.length || 0} months locked</span>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {/* Books Beginning Inline Editor */}
                    <div className="flex items-center gap-1.5 bg-white border border-slate-200 rounded-xl px-2.5 py-1 text-xs">
                      <span className="text-slate-400">Books From:</span>
                      <input
                        type="date"
                        min={fy.start_date}
                        max={fy.end_date}
                        value={draftBooksDate}
                        onChange={(e) => setEditingBooksDate({ ...editingBooksDate, [fy.financial_year_id]: e.target.value })}
                        className="bg-transparent font-mono text-slate-700 focus:outline-none"
                      />
                      {draftBooksDate !== (fy.books_beginning_from || fy.start_date) && (
                        <button
                          type="button"
                          onClick={() => handleSaveBooksDate(fy)}
                          disabled={busyId === fy.financial_year_id}
                          className="p-1 text-indigo-600 hover:bg-indigo-50 rounded"
                          title="Save Books Beginning Date"
                        >
                          <Save className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>

                    {!fy.is_current && (
                      <button
                        type="button"
                        onClick={() => switchFinancialYear(fy.financial_year_id, true)}
                        className="px-3 py-1.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-xs font-semibold transition"
                      >
                        Set as Active FY
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => navigate(`${dayBookRoute}?fy=${fy.financial_year_id}`)}
                      className="px-3 py-1.5 bg-white border border-slate-200 hover:bg-slate-100 text-slate-700 rounded-xl text-xs font-semibold transition inline-flex items-center gap-1"
                    >
                      <BookOpen className="w-3.5 h-3.5 text-indigo-600" />
                      Day Book Overview
                    </button>

                    <button
                      type="button"
                      onClick={() => handleToggleClose(fy)}
                      disabled={busyId === fy.financial_year_id}
                      className={`px-3 py-1.5 rounded-xl text-xs font-semibold border transition inline-flex items-center gap-1 ${
                        fy.is_closed
                          ? 'bg-emerald-50 border-emerald-200 text-emerald-700 hover:bg-emerald-100'
                          : 'bg-rose-50 border-rose-200 text-rose-700 hover:bg-rose-100'
                      }`}
                    >
                      {fy.is_closed ? <Unlock className="w-3.5 h-3.5" /> : <Lock className="w-3.5 h-3.5" />}
                      {fy.is_closed ? 'Reopen FY' : 'Close FY'}
                    </button>
                  </div>
                </div>

                {/* 12 Monthly Accounting Periods Grid */}
                <div className="p-4">
                  <div className="text-[11px] font-bold uppercase tracking-wider text-slate-400 mb-3 flex items-center justify-between">
                    <span>Monthly Accounting Periods (Click month to view in Day Book or toggle Period Lock)</span>
                    {fy.is_closed && (
                      <span className="text-rose-600 inline-flex items-center gap-1 normal-case font-semibold">
                        <AlertTriangle className="w-3.5 h-3.5" /> Entire FY is closed — voucher posting blocked
                      </span>
                    )}
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-2.5">
                    {(fy.periods || []).map((period) => (
                      <div
                        key={period.period_id}
                        className={`p-3 rounded-xl border text-xs transition ${
                          period.is_locked
                            ? 'bg-rose-50/50 border-rose-200'
                            : 'bg-slate-50/70 border-slate-200 hover:border-indigo-300 hover:bg-white'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-1 mb-1">
                          <span className="font-bold text-slate-800">{period.month_label}</span>
                          <button
                            type="button"
                            disabled={busyId === `p-${period.period_id}`}
                            onClick={() => handleTogglePeriodLock(period)}
                            title={period.is_locked ? 'Unlock Month' : 'Lock Month'}
                            className={`p-1 rounded-md transition ${
                              period.is_locked
                                ? 'bg-rose-100 text-rose-700 hover:bg-rose-200'
                                : 'bg-white text-slate-400 hover:text-indigo-600 border border-slate-200'
                            }`}
                          >
                            {period.is_locked ? <Lock className="w-3 h-3" /> : <Unlock className="w-3 h-3" />}
                          </button>
                        </div>
                        <div className="text-[10px] font-mono text-slate-400 mb-2">
                          {period.start_date.slice(5)} → {period.end_date.slice(5)}
                        </div>
                        <button
                          type="button"
                          onClick={() => navigate(`${dayBookRoute}?fy=${fy.financial_year_id}&from=${period.start_date}&to=${period.end_date}&month=${encodeURIComponent(period.month_label)}`)}
                          className="w-full py-1 px-2 bg-white hover:bg-indigo-50 text-indigo-700 border border-slate-200 hover:border-indigo-200 rounded-lg text-[10.5px] font-semibold transition"
                        >
                          Open Day Book →
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
};

export default FinancialYearSettings;
