import { Fragment, useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { useFinancialYear } from '../../context/FinancialYearContext';
import { accounting as accountingApi } from '../../services/api';
import TectumBreadcrumb from '../../components/layout/TectumBreadcrumb';
import TectumFooter from '../../components/layout/TectumFooter';
import LedgerStatementModal from '../../components/LedgerStatementModal';
import { formatINR, formatAmount, formatDisplayDate, downloadCsv } from '../../utils/formatters';
import toast from 'react-hot-toast';
import {
  AlertTriangle,
  Calendar,
  CalendarRange,
  ChevronDown,
  ChevronRight,
  Printer,
  Download,
  Edit2,
  Eye,
  X,
  Info,
  RefreshCw
} from 'lucide-react';

const SEGMENT_COLORS = ['#1d6ce0', '#5eb5f7', '#9dd3fb', '#cbe6fc', '#e2effd'];

const TrialBalance = () => {
  const { user, isBranchAdmin } = useAuth();
  const { financialYears, activeFY, switchFinancialYear, getDefaultRangeForFY } = useFinancialYear();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const companyId = user?.company_id;
  const homePath = isBranchAdmin ? '/branch-dashboard' : '/company-dashboard';

  const [asOnDate, setAsOnDate] = useState(() => searchParams.get('date') || getDefaultRangeForFY().asOnDate);
  useEffect(() => {
    if (activeFY && !searchParams.get('date')) {
      setAsOnDate(getDefaultRangeForFY(activeFY).asOnDate);
    }
  }, [activeFY?.financial_year_id]);

  const [reportData, setReportData] = useState({
    rows: [],
    totals: { total_debit: '0.00', total_credit: '0.00', difference: '0.00', is_balanced: true }
  });
  const [loading, setLoading] = useState(false);
  const [selectedGroupName, setSelectedGroupName] = useState(
    () => searchParams.get('group') || sessionStorage.getItem('tectum_tb_group') || ''
  );
  const [expandedGroups, setExpandedGroups] = useState({});

  // Drill-down Group / Ledger Detail modal state
  const [detailModalOpen, setDetailModalOpen] = useState(false);
  const [statementLedger, setStatementLedger] = useState(null);
  const [statementData, setStatementData] = useState(null);
  const [statementLoading, setStatementLoading] = useState(false);

  // Edit Ledger modal state
  const [editingLedger, setEditingLedger] = useState(null);
  const [groups, setGroups] = useState([]);
  const [editForm, setEditForm] = useState({
    group_id: '',
    ledger_name: '',
    ledger_code: '',
    opening_balance: 0,
    opening_balance_type: 'DR',
    notes: ''
  });
  const [savingEdit, setSavingEdit] = useState(false);

  const dateInputRef = useRef(null);

  const fetchGroups = async () => {
    if (groups.length > 0 || !companyId) return;
    try {
      const res = await accountingApi.getGroups({ company_id: companyId });
      setGroups(res.data?.data || []);
    } catch (err) {
      console.error('Failed to load groups:', err);
    }
  };

  const openEditModal = async (ledger) => {
    if (!ledger || ledger.is_balancing_account) return;
    setEditingLedger(ledger);
    setEditForm({
      group_id: ledger.group_id || '',
      ledger_name: ledger.ledger_name || '',
      ledger_code: ledger.ledger_code || '',
      opening_balance: parseFloat(ledger.opening_balance) || 0,
      opening_balance_type: ledger.opening_balance_type || 'DR',
      notes: ledger.notes || ''
    });
    await fetchGroups();
  };

  const openLedgerStatement = async (ledger) => {
    if (!ledger || ledger.is_balancing_account) return;
    setStatementLedger(ledger);
    setStatementData(null);
    try {
      setStatementLoading(true);
      const res = await accountingApi.getLedgerStatement(ledger.ledger_id, { company_id: companyId });
      setStatementData(res.data?.data || null);
    } catch (err) {
      console.error(err);
      toast.error('Failed to load ledger statement');
    } finally {
      setStatementLoading(false);
    }
  };

  const fetchTrialBalance = useCallback(async () => {
    if (!companyId) return;
    try {
      setLoading(true);
      const res = await accountingApi.getTrialBalance({
        company_id: companyId,
        as_on_date: asOnDate
      });
      setReportData(res.data?.data || { rows: [], totals: {} });
    } catch (err) {
      console.error(err);
      toast.error('Failed to load Trial Balance');
    } finally {
      setLoading(false);
    }
  }, [companyId, asOnDate]);

  useEffect(() => {
    fetchTrialBalance();
  }, [fetchTrialBalance]);

  const handleUpdateLedger = async (e) => {
    e.preventDefault();
    if (!editingLedger) return;
    try {
      setSavingEdit(true);
      await accountingApi.updateLedger(editingLedger.ledger_id, {
        company_id: companyId,
        group_id: editForm.group_id || editingLedger.group_id,
        ledger_name: editForm.ledger_name.trim(),
        ledger_code: editForm.ledger_code ? editForm.ledger_code.trim().toUpperCase() : '',
        opening_balance: parseFloat(editForm.opening_balance) || 0,
        opening_balance_type: editForm.opening_balance_type,
        notes: editForm.notes
      });
      toast.success(`Ledger "${editForm.ledger_name}" updated successfully!`);
      setEditingLedger(null);
      fetchTrialBalance();
    } catch (err) {
      console.error(err);
      toast.error(err.response?.data?.message || 'Error updating ledger');
    } finally {
      setSavingEdit(false);
    }
  };

  // Aggregate ledgers into Account Group rows preserving exact Debit & Credit totals
  const groupedRows = useMemo(() => {
    const map = new Map();
    for (const r of reportData.rows || []) {
      const gName = r.group_name || 'Ungrouped';
      if (!map.has(gName)) {
        map.set(gName, {
          group_name: gName,
          nature: r.nature,
          debit: 0,
          credit: 0,
          ledgers: []
        });
      }
      const entry = map.get(gName);
      entry.debit += parseFloat(r.closing_debit) || 0;
      entry.credit += parseFloat(r.closing_credit) || 0;
      entry.ledgers.push(r);
    }
    return Array.from(map.values()).map((g) => ({
      ...g,
      debit: Math.round((g.debit + Number.EPSILON) * 100) / 100,
      credit: Math.round((g.credit + Number.EPSILON) * 100) / 100,
      net: Math.round((Math.abs(g.debit - g.credit) + Number.EPSILON) * 100) / 100,
      netSide: g.debit >= g.credit ? 'DR' : 'CR'
    }));
  }, [reportData.rows]);

  const selectGroup = useCallback(
    (groupName) => {
      setSelectedGroupName(groupName);
      sessionStorage.setItem('tectum_tb_group', groupName);
      const next = new URLSearchParams(searchParams);
      next.set('group', groupName);
      next.set('date', asOnDate);
      setSearchParams(next, { replace: true });
    },
    [searchParams, setSearchParams, asOnDate]
  );

  const selectedGroup = useMemo(
    () => groupedRows.find((g) => g.group_name === selectedGroupName) || groupedRows[0] || null,
    [groupedRows, selectedGroupName]
  );

  // Ledgers inside the selected group sorted by magnitude for breakdown bar + list
  const selectedGroupBreakdown = useMemo(() => {
    if (!selectedGroup) return { items: [], totalAbs: 0 };
    const items = selectedGroup.ledgers
      .map((l) => {
        const dr = parseFloat(l.closing_debit) || 0;
        const cr = parseFloat(l.closing_credit) || 0;
        const amount = Math.max(dr, cr);
        return {
          ...l,
          amount,
          side: dr >= cr ? 'DR' : 'CR'
        };
      })
      .filter((l) => l.amount > 0)
      .sort((a, b) => b.amount - a.amount);

    const totalAbs = items.reduce((sum, l) => sum + l.amount, 0);
    return { items, totalAbs };
  }, [selectedGroup]);

  const handleExport = useCallback(() => {
    const headers = ['Account Group', 'Ledger Code', 'Ledger Name', 'Nature', 'Opening Balance', 'Closing Debit (INR)', 'Closing Credit (INR)'];
    const rows = (reportData.rows || []).map((r) => [
      r.group_name,
      r.ledger_code,
      r.ledger_name,
      r.nature,
      `${parseFloat(r.opening_balance || 0).toFixed(2)} ${r.opening_balance_type || 'DR'}`,
      parseFloat(r.closing_debit || 0).toFixed(2),
      parseFloat(r.closing_credit || 0).toFixed(2)
    ]);
    downloadCsv(`trial-balance-${asOnDate}.csv`, headers, rows);
    toast.success('Trial Balance exported');
  }, [reportData.rows, asOnDate]);

  // Close top-most modal on Escape
  useEffect(() => {
    if (!editingLedger && !statementLedger && !detailModalOpen) return;
    const onEsc = (e) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      if (editingLedger) setEditingLedger(null);
      else if (statementLedger) setStatementLedger(null);
      else if (detailModalOpen) setDetailModalOpen(false);
    };
    window.addEventListener('keydown', onEsc);
    return () => window.removeEventListener('keydown', onEsc);
  }, [editingLedger, statementLedger, detailModalOpen]);

  // Auto-scroll highlighted group row into view instantly (no smooth-scroll lag)
  useEffect(() => {
    const selectedEl = document.querySelector('.tectum-row-selected');
    if (selectedEl) {
      selectedEl.scrollIntoView({ block: 'nearest', behavior: 'auto' });
    }
  }, [selectedGroupName]);

  // Keyboard navigation: ↑/↓ select group, →/← or Backspace inline expand/collapse, Enter view all ledgers, Shift+E export, Shift+D date
  useEffect(() => {
    const onKeyDown = (e) => {
      if (editingLedger || statementLedger || detailModalOpen) return;
      if (document.querySelector('[data-tectum-open-overlay="true"]')) return;
      const activeEl = document.activeElement;
      const inInput =
        activeEl &&
        ['INPUT', 'SELECT', 'TEXTAREA'].includes(activeEl.tagName);

      if (e.key === 'ArrowDown' && !e.shiftKey && !inInput && groupedRows.length > 0) {
        e.preventDefault();
        const curIdx = groupedRows.findIndex((g) => g.group_name === selectedGroup?.group_name);
        const nextIdx = curIdx < 0 ? 0 : (curIdx + 1) % groupedRows.length;
        selectGroup(groupedRows[nextIdx].group_name);
      } else if (e.key === 'ArrowUp' && !e.shiftKey && !inInput && groupedRows.length > 0) {
        e.preventDefault();
        const curIdx = groupedRows.findIndex((g) => g.group_name === selectedGroup?.group_name);
        const prevIdx = curIdx <= 0 ? groupedRows.length - 1 : curIdx - 1;
        selectGroup(groupedRows[prevIdx].group_name);
      } else if (e.key === 'ArrowRight' && !inInput && selectedGroup) {
        e.preventDefault();
        setExpandedGroups((prev) => ({ ...prev, [selectedGroup.group_name]: true }));
      } else if ((e.key === 'ArrowLeft' || e.key === 'Backspace') && !inInput && selectedGroup && expandedGroups[selectedGroup.group_name]) {
        e.preventDefault();
        setExpandedGroups((prev) => ({ ...prev, [selectedGroup.group_name]: false }));
      } else if (e.key === 'ArrowLeft' && !inInput && selectedGroup) {
        e.preventDefault();
        setExpandedGroups((prev) => ({ ...prev, [selectedGroup.group_name]: false }));
      } else if (e.key === 'Enter' && !inInput && selectedGroup) {
        e.preventDefault();
        setDetailModalOpen(true);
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
  }, [groupedRows, selectedGroup, selectGroup, expandedGroups, editingLedger, statementLedger, detailModalOpen, handleExport]);

  const totalDebit = parseFloat(reportData.totals?.total_debit || 0);
  const totalCredit = parseFloat(reportData.totals?.total_credit || 0);

  return (
    <div className="max-w-[1440px] mx-auto px-4 sm:px-6 py-4 space-y-4">
      <div className="space-y-2">
        <TectumBreadcrumb section="Reports" />

        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-3 flex-wrap">
            <h1 className="text-[24px] sm:text-[26px] font-bold tracking-tight text-[#0f2544] leading-tight">
              Trial balance
            </h1>
            {!loading && reportData.totals && !reportData.totals.is_balanced && (
              <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-md bg-rose-50 border border-rose-200 text-rose-700 text-xs font-semibold">
                <AlertTriangle className="w-3.5 h-3.5" />
                Out of balance by {formatINR(reportData.totals.difference)}
              </span>
            )}
          </div>

          <button
            type="button"
            onClick={fetchTrialBalance}
            className="self-start sm:self-auto inline-flex items-center gap-1.5 h-8 px-2.5 bg-white border border-[#d6e2f0] hover:bg-[#f4f9ff] rounded-lg text-xs font-medium text-[#334e6f] transition"
            title="Refresh Trial Balance"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin text-[#1d6ce0]' : ''}`} />
            <span>Refresh</span>
          </button>
        </div>

        {/* Period controls + Export */}
        <div className="flex flex-wrap items-center gap-2.5 pt-1">
          {financialYears.length > 0 && activeFY && (
            <div className="inline-flex items-center gap-1.5 h-9 px-3 bg-white border border-[#cfddef] rounded-lg text-[13px]">
              <CalendarRange className="w-4 h-4 text-[#1d6ce0] shrink-0" />
              <select
                value={String(activeFY.financial_year_id)}
                onChange={(e) => switchFinancialYear(e.target.value, true)}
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
              onChange={(e) => setAsOnDate(e.target.value)}
              aria-label="As on date"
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
            title="Print Trial Balance"
          >
            <Printer className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Opening Difference Notice (if backend generated Diff. in Opening Balances) */}
      {reportData.totals?.has_opening_difference && (
        <div className="bg-amber-50/90 border border-amber-200 rounded-xl px-4 py-2.5 text-xs text-amber-900 flex items-start gap-2.5">
          <Info className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
          <span>
            <strong>Diff. in Opening Balances ({reportData.totals.opening_difference_side}):</strong>{' '}
            {formatINR(reportData.totals.opening_difference)} included so grand totals balance while period vouchers are tallied.
          </span>
        </div>
      )}

      {/* Main 2-Column Statement + Group Detail Panel */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
        {/* Wide Account-Group Table */}
        <div className="lg:col-span-8 bg-white border border-[#d6e2f0] rounded-xl shadow-[0_2px_10px_rgba(15,37,68,0.03)] overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-[#eaf2fc] border-b border-[#d6e4f5] text-[12.5px] font-semibold text-[#0f2544]">
                  <th className="py-3 px-4">Account group</th>
                  <th className="py-3 px-4 text-right w-40">Debit ₹</th>
                  <th className="py-3 px-4 text-right w-40">Credit ₹</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#edf3fa] text-[13.5px]">
                {loading ? (
                  <tr>
                    <td colSpan={3} className="py-12 text-center text-sm text-slate-400">
                      Calculating Trial Balance…
                    </td>
                  </tr>
                ) : groupedRows.length === 0 ? (
                  <tr>
                    <td colSpan={3} className="py-12 text-center text-sm text-slate-400">
                      No account groups found as at {formatDisplayDate(asOnDate)}.
                    </td>
                  </tr>
                ) : (
                  groupedRows.map((g) => {
                    const isSelected = selectedGroup?.group_name === g.group_name;
                    const isExpanded = Boolean(expandedGroups[g.group_name]);
                    return (
                      <Fragment key={g.group_name}>
                        <tr
                          onClick={() => {
                            selectGroup(g.group_name);
                            setExpandedGroups((prev) => ({
                              ...prev,
                              [g.group_name]: !prev[g.group_name]
                            }));
                          }}
                          onDoubleClick={() => {
                            selectGroup(g.group_name);
                            setDetailModalOpen(true);
                          }}
                          className={`cursor-pointer transition ${
                            isSelected ? 'tectum-row-selected font-semibold text-[#0f2544]' : 'bg-white text-[#0f2544] hover:bg-[#f6faff]'
                          }`}
                        >
                          <td className="py-3 px-4">
                            <div className="flex items-center justify-between gap-2">
                              <span className="inline-flex items-center gap-1.5 min-w-0">
                                {isExpanded ? (
                                  <ChevronDown className="w-3.5 h-3.5 text-[#0b5ed7] shrink-0" />
                                ) : (
                                  <ChevronRight className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                                )}
                                <span className="truncate">{g.group_name}</span>
                              </span>
                              <span className="text-[11px] font-normal text-slate-400 shrink-0">
                                {g.ledgers.length} {g.ledgers.length === 1 ? 'ledger' : 'ledgers'}
                              </span>
                            </div>
                          </td>
                          <td className="py-3 px-4 text-right tabular-nums">
                            {formatAmount(g.debit, { dashIfZero: true })}
                          </td>
                          <td className="py-3 px-4 text-right tabular-nums">
                            {formatAmount(g.credit, { dashIfZero: true })}
                          </td>
                        </tr>
                        {isExpanded &&
                          g.ledgers.map((l) => (
                            <tr
                              key={`sub-${l.ledger_id || l.ledger_name}`}
                              onClick={() => !l.is_balancing_account && openLedgerStatement(l)}
                              className={`bg-[#f8fbff] text-[12.5px] text-[#334e6f] ${
                                !l.is_balancing_account ? 'cursor-pointer hover:bg-[#eef6ff]' : ''
                              }`}
                            >
                              <td className="py-2 pl-10 pr-4">
                                <span className="font-medium text-[#0f2544]">{l.ledger_name}</span>
                              </td>
                              <td className="py-2 px-4 text-right tabular-nums">
                                {formatAmount(l.closing_debit, { dashIfZero: true })}
                              </td>
                              <td className="py-2 px-4 text-right tabular-nums">
                                {formatAmount(l.closing_credit, { dashIfZero: true })}
                              </td>
                            </tr>
                          ))}
                      </Fragment>
                    );
                  })
                )}
              </tbody>
              <tfoot>
                <tr className="bg-[#e6f0fc] border-t border-[#cde0f5] font-bold text-[14px] text-[#0f2544]">
                  <td className="py-3 px-4">Total</td>
                  <td className="py-3 px-4 text-right tabular-nums">{formatAmount(totalDebit)}</td>
                  <td className="py-3 px-4 text-right tabular-nums">{formatAmount(totalCredit)}</td>
                </tr>
              </tfoot>
            </table>
          </div>
        </div>

        {/* Narrower Group Detail Panel */}
        <div className="lg:col-span-4 bg-white border border-[#d6e2f0] rounded-xl shadow-[0_2px_10px_rgba(15,37,68,0.03)] p-5 space-y-4">
          {!selectedGroup ? (
            <div className="py-10 text-center text-xs text-slate-400">
              Select an account group to view its ledger breakdown.
            </div>
          ) : (
            <>
              <div>
                <div className="flex items-start justify-between gap-2">
                  <h2 className="text-[18px] font-bold text-[#0f2544] leading-snug">
                    {selectedGroup.group_name}
                  </h2>
                  <button
                    type="button"
                    onClick={() => setDetailModalOpen(true)}
                    className="text-xs font-semibold text-[#0b5ed7] hover:underline shrink-0"
                  >
                    All ledgers
                  </button>
                </div>
                <p className="text-[12.5px] text-[#5e7491] mt-1">Closing balance</p>
                <p className="text-[26px] font-bold text-[#0f2544] tabular-nums tracking-tight mt-0.5">
                  {formatINR(selectedGroup.net)}{' '}
                  <span className="text-xs font-semibold text-[#5e7491]">{selectedGroup.netSide}</span>
                </p>
              </div>

              {/* Stacked Proportional Horizontal Bar */}
              {selectedGroupBreakdown.totalAbs > 0 && (
                <div className="h-3.5 w-full rounded-md overflow-hidden bg-[#eef5fd] flex">
                  {selectedGroupBreakdown.items.slice(0, 5).map((item, idx) => {
                    const pct = Math.max(4, (item.amount / selectedGroupBreakdown.totalAbs) * 100);
                    return (
                      <div
                        key={item.ledger_id}
                        style={{
                          width: `${pct}%`,
                          backgroundColor: SEGMENT_COLORS[idx % SEGMENT_COLORS.length]
                        }}
                        title={`${item.ledger_name}: ${formatINR(item.amount)}`}
                      />
                    );
                  })}
                </div>
              )}

              {/* Ledger Breakdown List */}
              <div className="divide-y divide-[#edf3fa] max-h-[340px] overflow-y-auto">
                {selectedGroup.ledgers.length === 0 ? (
                  <div className="py-6 text-center text-xs text-slate-400">
                    No ledgers in this group.
                  </div>
                ) : (
                  selectedGroup.ledgers.map((l, idx) => {
                    const dr = parseFloat(l.closing_debit) || 0;
                    const cr = parseFloat(l.closing_credit) || 0;
                    const amt = Math.max(dr, cr);
                    const side = dr >= cr ? 'Dr' : 'Cr';
                    return (
                      <div
                        key={l.ledger_id}
                        className="py-2.5 flex items-center justify-between gap-2 text-[13px] group"
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <span
                            className="w-2.5 h-2.5 rounded-xs shrink-0"
                            style={{ backgroundColor: SEGMENT_COLORS[idx % SEGMENT_COLORS.length] }}
                          />
                          <button
                            type="button"
                            onClick={() => openLedgerStatement(l)}
                            disabled={Boolean(l.is_balancing_account)}
                            className="truncate text-left font-medium text-[#0f2544] hover:text-[#0b5ed7] disabled:hover:text-[#0f2544]"
                            title="View Ledger Statement"
                          >
                            {l.ledger_name}
                          </button>
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          <span className="tabular-nums font-medium text-[#0f2544]">
                            {amt > 0 ? `${formatINR(amt)} ${side}` : '—'}
                          </span>
                          {!l.is_balancing_account && (
                            <button
                              type="button"
                              onClick={() => openEditModal(l)}
                              className="p-1 text-slate-400 hover:text-[#0b5ed7] hover:bg-[#eef6ff] rounded opacity-70 group-hover:opacity-100 transition"
                              title="Edit Ledger"
                            >
                              <Edit2 className="w-3 h-3" />
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </>
          )}
        </div>
      </div>

      <TectumFooter
        hints={[
          { keys: ['↑', '↓'], label: 'Select row' },
          { keys: ['→', '←'], label: 'Expand / Collapse' },
          { keys: ['Enter'], label: 'All ledgers' },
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

      {/* Group Ledgers Drill-Down Modal */}
      {detailModalOpen && selectedGroup && (
        <div
          data-tectum-open-overlay="true"
          className="fixed inset-0 z-50 bg-slate-900/35 backdrop-blur-xs flex items-center justify-center p-4"
          onMouseDown={() => setDetailModalOpen(false)}
        >
          <div
            className="bg-white w-full max-w-3xl max-h-[85vh] rounded-xl border border-[#d6e2f0] shadow-xl overflow-hidden flex flex-col"
            onMouseDown={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-3.5 border-b border-[#dbe7f5] bg-[#f4f9ff] flex items-center justify-between">
              <div>
                <p className="text-[11px] font-bold uppercase tracking-wider text-[#0b5ed7]">
                  Account Group Drill-Down
                </p>
                <h3 className="text-base font-bold text-[#0f2544]">
                  {selectedGroup.group_name} ({selectedGroup.ledgers.length} ledgers)
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setDetailModalOpen(false)}
                className="p-1.5 text-slate-400 hover:text-slate-700 rounded-lg"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="overflow-y-auto flex-1">
              <table className="w-full text-left text-xs border-collapse">
                <thead className="bg-[#eaf2fc] border-b border-[#d6e4f5] text-[#0f2544] font-semibold">
                  <tr>
                    <th className="py-2.5 px-4">Ledger</th>
                    <th className="py-2.5 px-3 text-right">Opening</th>
                    <th className="py-2.5 px-3 text-right">Debit ₹</th>
                    <th className="py-2.5 px-3 text-right">Credit ₹</th>
                    <th className="py-2.5 px-4 text-center">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#edf3fa]">
                  {selectedGroup.ledgers.map((l) => (
                    <tr key={l.ledger_id} className="hover:bg-[#f6faff]">
                      <td className="py-2.5 px-4">
                        <div className="font-semibold text-[#0f2544]">{l.ledger_name}</div>
                        <div className="text-[11px] font-mono text-slate-400">{l.ledger_code}</div>
                      </td>
                      <td className="py-2.5 px-3 text-right tabular-nums text-slate-500">
                        {parseFloat(l.opening_balance || 0) > 0
                          ? `${formatAmount(l.opening_balance)} ${l.opening_balance_type}`
                          : '—'}
                      </td>
                      <td className="py-2.5 px-3 text-right tabular-nums font-medium text-[#0f2544]">
                        {formatAmount(l.closing_debit, { dashIfZero: true })}
                      </td>
                      <td className="py-2.5 px-3 text-right tabular-nums font-medium text-[#0f2544]">
                        {formatAmount(l.closing_credit, { dashIfZero: true })}
                      </td>
                      <td className="py-2.5 px-4 text-center">
                        {!l.is_balancing_account && (
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => openLedgerStatement(l)}
                              className="px-2 py-1 rounded bg-[#eef6ff] hover:bg-[#dfeeff] text-[#0b5ed7] font-semibold inline-flex items-center gap-1"
                            >
                              <Eye className="w-3 h-3" /> Statement
                            </button>
                            <button
                              type="button"
                              onClick={() => openEditModal(l)}
                              className="px-2 py-1 rounded border border-[#d6e2f0] hover:bg-slate-50 text-[#334e6f] font-semibold inline-flex items-center gap-1"
                            >
                              <Edit2 className="w-3 h-3" /> Edit
                            </button>
                          </div>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* Tally Ledger Vouchers Drill-Down Modal */}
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

      {/* Edit Ledger Modal */}
      {editingLedger && (
        <div
          data-tectum-open-overlay="true"
          className="fixed inset-0 z-50 bg-slate-900/40 backdrop-blur-xs flex items-center justify-center p-4"
          onMouseDown={() => setEditingLedger(null)}
        >
          <div
            className="bg-white w-full max-w-lg rounded-xl shadow-xl border border-[#d6e2f0] overflow-hidden"
            onMouseDown={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-3.5 border-b border-[#dbe7f5] flex items-center justify-between bg-[#f4f9ff]">
              <div>
                <p className="text-[10.5px] uppercase tracking-wider text-[#0b5ed7] font-bold">Edit Account &amp; Balances</p>
                <h3 className="text-base font-bold text-[#0f2544]">Edit Ledger: {editingLedger.ledger_name}</h3>
              </div>
              <button
                type="button"
                onClick={() => setEditingLedger(null)}
                className="p-1 text-slate-400 hover:text-slate-600 rounded-lg"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleUpdateLedger} className="p-5 space-y-4">
              <div>
                <label className="block text-xs font-semibold text-[#0f2544] mb-1">Parent Account Group *</label>
                <select
                  required
                  value={editForm.group_id}
                  onChange={(e) => setEditForm({ ...editForm, group_id: e.target.value })}
                  className="w-full px-3 py-2 border border-[#cfddef] rounded-lg text-sm focus:outline-none focus:border-[#1d6ce0]"
                >
                  <option value="">Select Parent Group</option>
                  {groups.map((g) => (
                    <option key={g.group_id} value={g.group_id}>
                      {g.group_name} ({g.nature})
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-semibold text-[#0f2544] mb-1">Ledger Name *</label>
                <input
                  required
                  type="text"
                  value={editForm.ledger_name}
                  onChange={(e) => setEditForm({ ...editForm, ledger_name: e.target.value })}
                  className="w-full px-3 py-2 border border-[#cfddef] rounded-lg text-sm focus:outline-none focus:border-[#1d6ce0]"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-[#0f2544] mb-1">Ledger Code</label>
                <input
                  type="text"
                  value={editForm.ledger_code}
                  onChange={(e) => setEditForm({ ...editForm, ledger_code: e.target.value.toUpperCase() })}
                  className="w-full px-3 py-2 border border-[#cfddef] rounded-lg text-sm font-mono focus:outline-none focus:border-[#1d6ce0]"
                />
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-[#0f2544] mb-1">Opening Balance</label>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    placeholder="0.00"
                    value={editForm.opening_balance}
                    onChange={(e) => setEditForm({ ...editForm, opening_balance: e.target.value })}
                    className="w-full px-3 py-2 border border-[#cfddef] rounded-lg text-sm font-mono focus:outline-none focus:border-[#1d6ce0]"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-[#0f2544] mb-1">Balance Type</label>
                  <select
                    value={editForm.opening_balance_type}
                    onChange={(e) => setEditForm({ ...editForm, opening_balance_type: e.target.value })}
                    className="w-full px-3 py-2 border border-[#cfddef] rounded-lg text-sm focus:outline-none focus:border-[#1d6ce0]"
                  >
                    <option value="DR">DR (Debit)</option>
                    <option value="CR">CR (Credit)</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-[#0f2544] mb-1">Notes / Description</label>
                <textarea
                  rows={2}
                  placeholder="Optional notes or details..."
                  value={editForm.notes}
                  onChange={(e) => setEditForm({ ...editForm, notes: e.target.value })}
                  className="w-full px-3 py-2 border border-[#cfddef] rounded-lg text-sm focus:outline-none focus:border-[#1d6ce0]"
                />
              </div>

              <div className="flex justify-end gap-2.5 pt-3 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setEditingLedger(null)}
                  className="px-4 py-2 border border-[#cfddef] text-[#334e6f] rounded-lg text-xs font-semibold hover:bg-slate-50 transition"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingEdit}
                  className="px-4 py-2 bg-[#1d6ce0] hover:bg-[#1458c2] text-white rounded-lg text-xs font-semibold transition disabled:opacity-50"
                >
                  {savingEdit ? 'Saving...' : 'Update Ledger & Rebalance'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};

export default TrialBalance;
