import { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { useFinancialYear } from '../../context/FinancialYearContext';
import { accounting as accountingApi } from '../../services/api';
import TectumFooter from '../../components/layout/TectumFooter';
import { formatINR, formatAmount, formatDisplayDate, downloadCsv } from '../../utils/formatters';
import toast from 'react-hot-toast';
import {
  ArrowLeft,
  Calendar,
  CalendarRange,
  Check,
  Download,
  Edit2,
  Plus,
  Printer,
  Save,
  Trash2,
  X
} from 'lucide-react';

const SEGMENT_COLORS = ['#1d6ce0', '#5eb5f7', '#9dd3fb', '#cbe6fc', '#e2effd'];
const CURSOR_STORAGE_KEY = 'tectum_tb_cursors_v2';

const MAIN_FOUR_GROUPS = [
  { key: 'ASSET', label: 'Assets' },
  { key: 'LIABILITY', label: 'Liabilities' },
  { key: 'INCOME', label: 'Income' },
  { key: 'EXPENSE', label: 'Expenses' }
];

const TALLY_PRIMARY_ORDER = [
  'capital account',
  'loans (liability)',
  'loans & advances (liability)',
  'current liabilities',
  'fixed assets',
  'investments',
  'current assets',
  'branch / divisions',
  'misc. expenses (asset)',
  'suspense a/c',
  'sales accounts',
  'purchase accounts',
  'direct incomes',
  'direct expenses',
  'indirect incomes',
  'indirect expenses'
];

const getPrimarySortRank = (name = '') => {
  const idx = TALLY_PRIMARY_ORDER.indexOf(String(name || '').trim().toLowerCase());
  return idx === -1 ? 999 : idx;
};

const readStoredCursors = () => {
  try {
    const raw = sessionStorage.getItem(CURSOR_STORAGE_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
};

const writeStoredCursor = (levelKey, index) => {
  try {
    const map = readStoredCursors();
    map[levelKey] = index;
    sessionStorage.setItem(CURSOR_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // ignore storage quota errors
  }
};

const parsePathIds = (rawPath) =>
  String(rawPath || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

const isEditableElement = (el) => {
  if (!el) return false;
  const tag = el.tagName?.toUpperCase();
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || Boolean(el.isContentEditable);
};

const normalizeBucketKey = (nature) => {
  const n = String(nature || '').toUpperCase();
  if (n === 'EQUITY' || n === 'LIABILITIES') return 'LIABILITY';
  if (n === 'ASSETS') return 'ASSET';
  if (n === 'REVENUE') return 'INCOME';
  if (n === 'EXPENSES') return 'EXPENSE';
  return ['ASSET', 'LIABILITY', 'INCOME', 'EXPENSE'].includes(n) ? n : 'LIABILITY';
};

const natureDisplayLabel = (key) =>
  MAIN_FOUR_GROUPS.find((m) => m.key === key)?.label || key;

const TrialBalance = () => {
  const { user, isBranchAdmin } = useAuth();
  const { financialYears, activeFY, switchFinancialYear, getDefaultRangeForFY } = useFinancialYear();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();

  const homePath = isBranchAdmin ? '/branch-dashboard' : '/company-dashboard';
  const routePrefix = isBranchAdmin ? '/branch' : '';
  const companyId = user?.company_id;
  const branchIdParam = user?.branch_id || undefined;

  const todayISO = useMemo(() => new Date().toISOString().split('T')[0], []);
  const fyStartDate = useMemo(
    () => (activeFY?.start_date ? String(activeFY.start_date).slice(0, 10) : ''),
    [activeFY]
  );
  const fyEndDate = useMemo(
    () => (activeFY?.end_date ? String(activeFY.end_date).slice(0, 10) : ''),
    [activeFY]
  );
  const defaultAsOnDate = useMemo(
    () => (activeFY ? getDefaultRangeForFY(activeFY).asOnDate : todayISO),
    [activeFY, getDefaultRangeForFY, todayISO]
  );
  const defaultFromDate = useMemo(
    () => fyStartDate,
    [fyStartDate]
  );

  // URL-driven Tally drill-down state:
  // Level 1: trial-balance (4 main groups: Assets, Liabilities, Income, Expenses)
  // Level 2: nature (Primary groups inside selected main group)
  // Level 3..N: group (Immediate child subgroups + direct ledgers inside selected group)
  // Level N+1: ledger (Ledger transactions / vouchers)
  // Level N+2: voucher (Voucher detail & authorized alteration)
  const viewMode = searchParams.get('view') || 'trial-balance';
  const currentNature = searchParams.get('nature') || '';
  const currentGroupId = searchParams.get('groupId') || '';
  const currentLedgerId = searchParams.get('ledgerId') || '';
  const currentVoucherId = searchParams.get('voucherId') || '';
  const pathGroupIds = useMemo(() => parsePathIds(searchParams.get('path')), [searchParams]);

  // Synchronously validate & clamp report dates against the active Financial Year
  // so stale URL parameters or cross-FY navigation never pair an out-of-range date with activeFY.
  const rawAsOnDate = searchParams.get('asOnDate') || '';
  const rawFromDate = searchParams.get('fromDate') || '';
  const asOnDate = useMemo(() => {
    if (!fyStartDate || !fyEndDate) return rawAsOnDate || defaultAsOnDate;
    if (!rawAsOnDate || rawAsOnDate < fyStartDate || rawAsOnDate > fyEndDate) {
      return defaultAsOnDate;
    }
    return rawAsOnDate;
  }, [rawAsOnDate, fyStartDate, fyEndDate, defaultAsOnDate]);
  const fromDate = useMemo(() => {
    if (!fyStartDate || !fyEndDate) return rawFromDate || defaultFromDate;
    if (!rawFromDate || rawFromDate < fyStartDate || rawFromDate > fyEndDate || rawFromDate > asOnDate) {
      return defaultFromDate;
    }
    return rawFromDate;
  }, [rawFromDate, fyStartDate, fyEndDate, defaultFromDate, asOnDate]);

  const [showZeroRows, setShowZeroRows] = useState(false);

  // Data states
  const [tbData, setTbData] = useState(null);
  const [tbLoading, setTbLoading] = useState(false);

  const [groupData, setGroupData] = useState(null);
  const [groupLoading, setGroupLoading] = useState(false);
  const [groupMetaMap, setGroupMetaMap] = useState({});

  // Cache preview details for hovered/selected Level 3+ group in right panel
  const [previewGroupCache, setPreviewGroupCache] = useState({});

  const [statementData, setStatementData] = useState(null);
  const [statementLoading, setStatementLoading] = useState(false);

  const [voucherDetail, setVoucherDetail] = useState(null);
  const [voucherLoading, setVoucherLoading] = useState(false);
  const [editingVoucher, setEditingVoucher] = useState(false);
  const [savingVoucher, setSavingVoucher] = useState(false);
  const [voucherLedgers, setVoucherLedgers] = useState([]);
  const [voucherForm, setVoucherForm] = useState({
    voucher_date: '',
    reference_number: '',
    narration: '',
    lines: []
  });

  const [refreshTick, setRefreshTick] = useState(0);
  const [cursorByLevel, setCursorByLevel] = useState(readStoredCursors);
  const dateInputRef = useRef(null);
  const rowRefs = useRef([]);
  const prevActiveFyIdRef = useRef(activeFY?.financial_year_id ? String(activeFY.financial_year_id) : '');

  const levelKey = useMemo(() => {
    if (viewMode === 'nature' && currentNature) return `N:${currentNature}`;
    if (viewMode === 'group' && currentGroupId) return `G:${currentGroupId}`;
    if (viewMode === 'ledger' && currentLedgerId) return `L:${currentLedgerId}`;
    if (viewMode === 'voucher' && currentVoucherId) return `V:${currentVoucherId}`;
    return 'L1';
  }, [viewMode, currentNature, currentGroupId, currentLedgerId, currentVoucherId]);

  const buildParams = useCallback(
    (overrides = {}) => {
      const next = new URLSearchParams();
      const targetAsOn = overrides.asOnDate ?? asOnDate;
      const targetFrom = overrides.fromDate ?? fromDate;
      if (targetAsOn) next.set('asOnDate', targetAsOn);
      if (targetFrom) next.set('fromDate', targetFrom);

      const targetView = overrides.view ?? viewMode;
      if (targetView && targetView !== 'trial-balance') {
        next.set('view', targetView);
      }

      const targetNature = overrides.nature !== undefined ? overrides.nature : currentNature;
      if (targetNature && targetView !== 'trial-balance') {
        next.set('nature', targetNature);
      }

      const targetPath = overrides.path !== undefined ? overrides.path : pathGroupIds;
      if (Array.isArray(targetPath) && targetPath.length > 0 && ['group', 'ledger', 'voucher'].includes(targetView)) {
        next.set('path', targetPath.join(','));
      }

      const targetGroupId = overrides.groupId !== undefined ? overrides.groupId : currentGroupId;
      if (targetGroupId && targetView === 'group') {
        next.set('groupId', String(targetGroupId));
      }

      const targetLedgerId = overrides.ledgerId !== undefined ? overrides.ledgerId : currentLedgerId;
      if (targetLedgerId && (targetView === 'ledger' || targetView === 'voucher')) {
        next.set('ledgerId', String(targetLedgerId));
      }

      const targetVoucherId = overrides.voucherId !== undefined ? overrides.voucherId : currentVoucherId;
      if (targetVoucherId && targetView === 'voucher') {
        next.set('voucherId', String(targetVoucherId));
      }

      return next;
    },
    [asOnDate, fromDate, viewMode, currentNature, pathGroupIds, currentGroupId, currentLedgerId, currentVoucherId]
  );

  // When top-bar Financial Year changes or URL carries an out-of-range date for activeFY,
  // align Trial Balance URL dates and clear stale cached report data cleanly.
  useEffect(() => {
    const nextFyId = activeFY?.financial_year_id ? String(activeFY.financial_year_id) : '';
    if (!nextFyId || !fyStartDate || !fyEndDate) return;

    const fyChanged = Boolean(prevActiveFyIdRef.current && prevActiveFyIdRef.current !== nextFyId);
    prevActiveFyIdRef.current = nextFyId;

    const range = getDefaultRangeForFY(activeFY);
    const outOfRange = !rawAsOnDate || rawAsOnDate < fyStartDate || rawAsOnDate > fyEndDate ||
      (rawFromDate && (rawFromDate < fyStartDate || rawFromDate > fyEndDate));

    if (fyChanged || outOfRange) {
      const targetAsOn = fyChanged ? range.asOnDate : asOnDate;
      const targetFrom = fyChanged ? range.fromDate : fromDate;
      Promise.resolve().then(() => {
        if (fyChanged) {
          setTbData(null);
          setGroupData(null);
          setStatementData(null);
          setPreviewGroupCache({});
        }
        if (rawAsOnDate !== targetAsOn || rawFromDate !== targetFrom) {
          setSearchParams(
            buildParams({
              fromDate: targetFrom,
              asOnDate: targetAsOn
            }),
            { replace: true }
          );
        }
      });
    }
  }, [activeFY, fyStartDate, fyEndDate, rawAsOnDate, rawFromDate, asOnDate, fromDate, getDefaultRangeForFY, setSearchParams, buildParams]);

  // Fetch authoritative Trial Balance bundle (used for Level 1 & Level 2 instant navigation)
  useEffect(() => {
    if (!companyId) return;
    let cancelled = false;
    Promise.resolve()
      .then(() => {
        if (cancelled) return null;
        setTbLoading(true);
        return accountingApi.getTrialBalance({
          company_id: companyId,
          as_on_date: asOnDate,
          financial_year_id: activeFY?.financial_year_id || undefined,
          branch_id: branchIdParam
        });
      })
      .then((res) => {
        if (cancelled || !res) return;
        const payload = res.data?.data || res.data || null;
        setTbData(payload);
        if (payload?.group_summary?.length) {
          setGroupMetaMap((prev) => {
            const next = { ...prev };
            for (const g of payload.group_summary) {
              next[String(g.group_id)] = {
                group_id: g.group_id,
                group_name: g.group_name,
                nature: g.nature,
                parent_group_id: g.parent_group_id
              };
            }
            return next;
          });
        }
      })
      .catch((err) => {
        if (!cancelled) {
          toast.error(err.response?.data?.message || 'Failed to load Trial Balance');
        }
      })
      .finally(() => {
        if (!cancelled) setTbLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [companyId, asOnDate, activeFY?.financial_year_id, branchIdParam, refreshTick]);

  const tbGroupTreeIndex = useMemo(() => {
    if (!tbData?.group_summary?.length) return null;
    const groupMap = new Map();
    const childrenByParent = new Map();
    const ledgersByGroup = new Map();
    for (const g of tbData.group_summary) {
      const gid = String(g.group_id);
      groupMap.set(gid, g);
      const pid = g.parent_group_id ? String(g.parent_group_id) : 'ROOT';
      if (!childrenByParent.has(pid)) childrenByParent.set(pid, []);
      childrenByParent.get(pid).push(g);
    }
    for (const l of tbData.rows || []) {
      if (l.is_balancing_account || !l.group_id) continue;
      const gid = String(l.group_id);
      if (!ledgersByGroup.has(gid)) ledgersByGroup.set(gid, []);
      ledgersByGroup.get(gid).push(l);
    }
    return { groupMap, childrenByParent, ledgersByGroup };
  }, [tbData]);

  // Level 3..N: Derive immediate child subgroups + direct ledgers from tbData instantly when loaded, falling back to API
  useEffect(() => {
    if (!companyId || viewMode !== 'group' || !currentGroupId) {
      return;
    }
    if (tbGroupTreeIndex && tbGroupTreeIndex.groupMap.has(String(currentGroupId))) {
      const gid = String(currentGroupId);
      const grp = tbGroupTreeIndex.groupMap.get(gid);
      setGroupData({
        group: grp,
        child_groups: tbGroupTreeIndex.childrenByParent.get(gid) || [],
        direct_ledgers: tbGroupTreeIndex.ledgersByGroup.get(gid) || []
      });
      setGroupLoading(false);
      return;
    }
    if (tbLoading) return;
    let cancelled = false;
    Promise.resolve()
      .then(() => {
        if (cancelled) return null;
        setGroupLoading(true);
        return accountingApi.getGroupById(currentGroupId, {
          company_id: companyId,
          as_on_date: asOnDate,
          financial_year_id: activeFY?.financial_year_id || undefined,
          branch_id: branchIdParam,
          include_descendants: 'false'
        });
      })
      .then((res) => {
        if (cancelled || !res) return;
        const payload = res.data?.data || res.data || null;
        setGroupData(payload);
        if (payload?.group) {
          setGroupMetaMap((prev) => ({
            ...prev,
            [String(payload.group.group_id)]: {
              group_id: payload.group.group_id,
              group_name: payload.group.group_name,
              nature: payload.group.effective_nature || payload.group.nature,
              parent_group_id: payload.group.parent_group_id
            }
          }));
        }
      })
      .catch((err) => {
        if (!cancelled) {
          toast.error(err.response?.data?.message || 'Failed to load Group Summary');
        }
      })
      .finally(() => {
        if (!cancelled) setGroupLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [companyId, viewMode, currentGroupId, asOnDate, activeFY?.financial_year_id, branchIdParam, refreshTick, tbGroupTreeIndex, tbLoading]);

  // Level N+1: Fetch Ledger Transactions
  useEffect(() => {
    if (!companyId || viewMode !== 'ledger' || !currentLedgerId) {
      return;
    }
    let cancelled = false;
    Promise.resolve()
      .then(() => {
        if (cancelled) return null;
        setStatementLoading(true);
        return accountingApi.getLedgerStatement(currentLedgerId, {
          company_id: companyId,
          financial_year_id: activeFY?.financial_year_id || undefined,
          from_date: fromDate || undefined,
          to_date: asOnDate || undefined,
          branch_id: branchIdParam
        });
      })
      .then((res) => {
        if (cancelled || !res) return;
        setStatementData(res.data?.data || res.data || null);
      })
      .catch((err) => {
        if (!cancelled) {
          toast.error(err.response?.data?.message || 'Failed to load Ledger Transactions');
        }
      })
      .finally(() => {
        if (!cancelled) setStatementLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [companyId, viewMode, currentLedgerId, fromDate, asOnDate, activeFY?.financial_year_id, branchIdParam, refreshTick]);

  // Level N+2: Fetch Voucher Detail
  useEffect(() => {
    if (!companyId || viewMode !== 'voucher' || !currentVoucherId) {
      return;
    }
    let cancelled = false;
    Promise.resolve()
      .then(() => {
        if (cancelled) return null;
        setVoucherLoading(true);
        setEditingVoucher(false);
        return accountingApi.getVoucherById(currentVoucherId);
      })
      .then((res) => {
        if (cancelled || !res) return;
        const v = res.data?.data || res.data || null;
        setVoucherDetail(v);
        if (v) {
          setVoucherForm({
            voucher_date: v.voucher_date ? String(v.voucher_date).slice(0, 10) : '',
            reference_number: v.reference_number || '',
            narration: v.narration || '',
            lines: (v.lines || []).map((ln) => ({
              ledger_id: ln.ledger_id,
              ledger_name: ln.ledger_name,
              debit_amount: Number(ln.debit_amount || 0) > 0 ? String(Number(ln.debit_amount)) : '',
              credit_amount: Number(ln.credit_amount || 0) > 0 ? String(Number(ln.credit_amount)) : '',
              narration: ln.narration || ''
            }))
          });
        }
      })
      .catch((err) => {
        if (!cancelled) {
          toast.error(err.response?.data?.message || 'Failed to load Voucher Details');
        }
      })
      .finally(() => {
        if (!cancelled) setVoucherLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [companyId, viewMode, currentVoucherId, refreshTick]);

  // Level 1 Rows: Tally-Style Primary Groups (Capital Account, Loans, Current Liabilities, Fixed Assets, Current Assets, etc.)
  // + any non-zero balancing/reserved account (Diff. in Opening Balances, Profit & Loss A/c) so Totals match cleanly
  const primaryGroupRows = useMemo(() => {
    if (!tbData) return [];
    const primaryGroups = (tbData.group_summary || [])
      .filter((g) => g.parent_group_id === null || g.parent_group_id === undefined)
      .slice()
      .sort((a, b) => {
        const ra = getPrimarySortRank(a.group_name);
        const rb = getPrimarySortRank(b.group_name);
        if (ra !== rb) return ra - rb;
        return String(a.group_name || '').localeCompare(String(b.group_name || ''));
      })
      .map((g) => ({
        kind: 'group',
        key: `group-${g.group_id}`,
        id: g.group_id,
        name: g.group_name,
        nature: normalizeBucketKey(g.nature),
        closing_debit: Number(g.closing_debit || 0),
        closing_credit: Number(g.closing_credit || 0)
      }));

    const specialRows = (tbData.rows || [])
      .filter((r) => r.is_reserved_system_account || r.is_balancing_account)
      .filter((r) => Number(r.closing_debit || 0) > 0.001 || Number(r.closing_credit || 0) > 0.001)
      .map((r) => ({
        kind: r.is_balancing_account ? 'balancing' : 'reserved-pl',
        key: `special-${r.ledger_id}`,
        id: r.ledger_id,
        name: r.ledger_name,
        closing_debit: Number(r.closing_debit || 0),
        closing_credit: Number(r.closing_credit || 0)
      }));

    const visibleGroups = showZeroRows
      ? primaryGroups
      : primaryGroups.filter((g) => Math.abs(g.closing_debit) > 0.001 || Math.abs(g.closing_credit) > 0.001);

    const groupSlice = visibleGroups.length > 0 ? visibleGroups : primaryGroups;
    return [...groupSlice, ...specialRows];
  }, [tbData, showZeroRows]);

  // Level 2 Rows: Primary Subgroups inside the chosen Main Group (Assets / Liabilities / Income / Expenses)
  const natureSubgroupRows = useMemo(() => {
    if (!tbData || !currentNature) return [];
    const items = (tbData.group_summary || [])
      .filter((g) => (g.parent_group_id === null || g.parent_group_id === undefined) && normalizeBucketKey(g.nature) === currentNature)
      .map((g) => ({
        kind: 'group',
        key: `group-${g.group_id}`,
        id: g.group_id,
        name: g.group_name,
        closing_debit: Number(g.closing_debit || 0),
        closing_credit: Number(g.closing_credit || 0)
      }));

    if (showZeroRows) return items;
    const nonZero = items.filter((r) => Math.abs(r.closing_debit) > 0.001 || Math.abs(r.closing_credit) > 0.001);
    return nonZero.length > 0 ? nonZero : items;
  }, [tbData, currentNature, showZeroRows]);

  // Level 3..N Rows: Immediate child subgroups + Direct ledgers inside chosen Group
  const groupSummaryRows = useMemo(() => {
    if (!groupData) return [];
    const childGroups = (groupData.child_groups || []).map((cg) => ({
      kind: 'group',
      key: `group-${cg.group_id}`,
      id: cg.group_id,
      name: cg.group_name,
      closing_debit: Number(cg.closing_debit || 0),
      closing_credit: Number(cg.closing_credit || 0)
    }));

    const directLedgers = (groupData.direct_ledgers || groupData.ledgers || []).map((l) => ({
      kind: 'ledger',
      key: `ledger-${l.ledger_id}`,
      id: l.ledger_id,
      name: l.ledger_name,
      closing_debit: Number(l.closing_debit || 0),
      closing_credit: Number(l.closing_credit || 0)
    }));

    const combined = [...childGroups, ...directLedgers];
    if (showZeroRows) return combined;
    const nonZero = combined.filter((r) => Math.abs(r.closing_debit) > 0.001 || Math.abs(r.closing_credit) > 0.001);
    return nonZero.length > 0 ? nonZero : combined;
  }, [groupData, showZeroRows]);

  // Active navigable list
  const activeRows = useMemo(() => {
    if (viewMode === 'nature') return natureSubgroupRows;
    if (viewMode === 'group') return groupSummaryRows;
    if (viewMode === 'ledger') return statementData?.transactions || [];
    if (viewMode === 'voucher') return [];
    return primaryGroupRows;
  }, [viewMode, natureSubgroupRows, groupSummaryRows, statementData, primaryGroupRows]);

  // Derived cursor index for current level
  const selectedIndex = useMemo(() => {
    if (activeRows.length === 0) return 0;
    const saved = cursorByLevel[levelKey];
    return typeof saved === 'number' && saved >= 0 && saved < activeRows.length ? saved : 0;
  }, [activeRows.length, cursorByLevel, levelKey]);

  const selectedRow = activeRows[selectedIndex] || null;

  const setCursorAtCurrentLevel = useCallback(
    (idx) => {
      setCursorByLevel((prev) => ({ ...prev, [levelKey]: idx }));
      writeStoredCursor(levelKey, idx);
    },
    [levelKey]
  );

  // Lazy-fetch right-panel breakdown ONLY if tbData isn't already available in memory
  useEffect(() => {
    if (!companyId || (viewMode !== 'trial-balance' && viewMode !== 'nature' && viewMode !== 'group')) return;
    if (!selectedRow || selectedRow.kind !== 'group') return;
    if (tbGroupTreeIndex && tbGroupTreeIndex.groupMap.has(String(selectedRow.id))) return;
    const cacheKey = `${selectedRow.id}:${asOnDate}:${activeFY?.financial_year_id || ''}`;
    if (previewGroupCache[cacheKey]) return;

    let cancelled = false;
    accountingApi
      .getGroupById(selectedRow.id, {
        company_id: companyId,
        as_on_date: asOnDate,
        financial_year_id: activeFY?.financial_year_id || undefined,
        branch_id: branchIdParam,
        include_descendants: 'false'
      })
      .then((res) => {
        if (cancelled) return;
        const payload = res.data?.data || res.data;
        if (!payload) return;
        const items = [
          ...(payload.child_groups || []).map((c) => ({
            kind: 'group',
            id: c.group_id,
            name: c.group_name,
            closing_debit: Number(c.closing_debit || 0),
            closing_credit: Number(c.closing_credit || 0)
          })),
          ...(payload.direct_ledgers || payload.ledgers || []).map((l) => ({
            kind: 'ledger',
            id: l.ledger_id,
            name: l.ledger_name,
            closing_debit: Number(l.closing_debit || 0),
            closing_credit: Number(l.closing_credit || 0)
          }))
        ]
          .filter((x) => Math.abs(x.closing_debit) > 0.001 || Math.abs(x.closing_credit) > 0.001)
          .sort((a, b) => (b.closing_debit + b.closing_credit) - (a.closing_debit + a.closing_credit));

        setPreviewGroupCache((prev) => ({ ...prev, [cacheKey]: items }));
      })
      .catch(() => {
        // Non-blocking right panel preview
      });

    return () => {
      cancelled = true;
    };
  }, [companyId, viewMode, selectedRow, asOnDate, activeFY?.financial_year_id, branchIdParam, previewGroupCache]);

  // Right Panel Breakdown computation (Level 1, 2, 3)
  const rightPanelSummary = useMemo(() => {
    if (!selectedRow || viewMode === 'ledger' || viewMode === 'voucher') return null;
    const dr = Number(selectedRow.closing_debit || 0);
    const cr = Number(selectedRow.closing_credit || 0);
    const signed = dr - cr;
    const netAmount = Math.abs(signed);
    const netSide = signed >= 0 ? 'Dr' : 'Cr';

    let items = [];
    if (selectedRow.kind === 'nature') {
      items = selectedRow.previewChildren || [];
    } else if (selectedRow.kind === 'group') {
      const gid = String(selectedRow.id);
      if (tbGroupTreeIndex && tbGroupTreeIndex.groupMap.has(gid)) {
        items = [
          ...(tbGroupTreeIndex.childrenByParent.get(gid) || []).map((c) => ({
            kind: 'group',
            id: c.group_id,
            name: c.group_name,
            closing_debit: Number(c.closing_debit || 0),
            closing_credit: Number(c.closing_credit || 0)
          })),
          ...(tbGroupTreeIndex.ledgersByGroup.get(gid) || []).map((l) => ({
            kind: 'ledger',
            id: l.ledger_id,
            name: l.ledger_name,
            closing_debit: Number(l.closing_debit || 0),
            closing_credit: Number(l.closing_credit || 0)
          }))
        ]
          .filter((x) => Math.abs(x.closing_debit) > 0.001 || Math.abs(x.closing_credit) > 0.001)
          .sort((a, b) => (b.closing_debit + b.closing_credit) - (a.closing_debit + a.closing_credit));
      } else {
        const cacheKey = `${selectedRow.id}:${asOnDate}:${activeFY?.financial_year_id || ''}`;
        items = previewGroupCache[cacheKey] || [];
      }
    }

    const barItems = items.slice(0, 5).map((item) => ({
      ...item,
      amount: Math.max(Number(item.closing_debit || 0), Number(item.closing_credit || 0)),
      side: Number(item.closing_debit || 0) >= Number(item.closing_credit || 0) ? 'Dr' : 'Cr'
    }));
    const barTotal = barItems.reduce((s, it) => s + it.amount, 0);

    return {
      title: selectedRow.name,
      kind: selectedRow.kind,
      id: selectedRow.id,
      netAmount,
      netSide,
      items: barItems,
      barTotal
    };
  }, [selectedRow, viewMode, asOnDate, activeFY?.financial_year_id, previewGroupCache, tbGroupTreeIndex]);

  // Drill down into next level
  const handleDrillRow = useCallback(
    (row, idx) => {
      if (!row) return;
      if (typeof idx === 'number') {
        setCursorAtCurrentLevel(idx);
      }

      if (viewMode === 'trial-balance') {
        if (row.kind === 'group') {
          setSearchParams(
            buildParams({
              view: 'group',
              nature: '',
              groupId: String(row.id),
              ledgerId: '',
              voucherId: '',
              path: [String(row.id)]
            })
          );
          return;
        }
        if (row.kind === 'nature') {
          setSearchParams(
            buildParams({
              view: 'nature',
              nature: row.id,
              groupId: '',
              ledgerId: '',
              voucherId: '',
              path: []
            })
          );
          return;
        }
        if (row.kind === 'reserved-pl') {
          navigate(`${routePrefix}/profit-and-loss`);
          return;
        }
        if (row.kind === 'balancing') {
          navigate(`${routePrefix}/ledger-management`);
          return;
        }
      }

      if (viewMode === 'nature' && row.kind === 'group') {
        setSearchParams(
          buildParams({
            view: 'group',
            nature: currentNature,
            groupId: String(row.id),
            ledgerId: '',
            voucherId: '',
            path: [String(row.id)]
          })
        );
        return;
      }

      if (viewMode === 'group') {
        if (row.kind === 'group') {
          const nextPath =
            pathGroupIds[pathGroupIds.length - 1] === String(row.id)
              ? pathGroupIds
              : [...pathGroupIds, String(row.id)];
          setSearchParams(
            buildParams({
              view: 'group',
              nature: currentNature,
              groupId: String(row.id),
              ledgerId: '',
              voucherId: '',
              path: nextPath
            })
          );
          return;
        }
        if (row.kind === 'ledger') {
          setSearchParams(
            buildParams({
              view: 'ledger',
              nature: currentNature,
              ledgerId: String(row.id),
              groupId: '',
              voucherId: '',
              path: pathGroupIds
            })
          );
          return;
        }
      }

      if (viewMode === 'ledger' && row.voucher_id) {
        setSearchParams(
          buildParams({
            view: 'voucher',
            nature: currentNature,
            voucherId: String(row.voucher_id),
            ledgerId: currentLedgerId,
            groupId: '',
            path: pathGroupIds
          })
        );
      }
    },
    [
      viewMode,
      setCursorAtCurrentLevel,
      setSearchParams,
      buildParams,
      navigate,
      routePrefix,
      currentNature,
      pathGroupIds,
      currentLedgerId
    ]
  );

  // Step back one level (Esc / Backspace / Back button)
  const handleStepBack = useCallback(() => {
    if (viewMode === 'voucher') {
      if (editingVoucher) {
        setEditingVoucher(false);
        return;
      }
      if (currentLedgerId) {
        setSearchParams(
          buildParams({
            view: 'ledger',
            nature: currentNature,
            ledgerId: currentLedgerId,
            voucherId: '',
            groupId: '',
            path: pathGroupIds
          })
        );
        return;
      }
    }

    if (viewMode === 'ledger') {
      if (pathGroupIds.length > 0) {
        setSearchParams(
          buildParams({
            view: 'group',
            nature: currentNature,
            groupId: pathGroupIds[pathGroupIds.length - 1],
            ledgerId: '',
            voucherId: '',
            path: pathGroupIds
          })
        );
        return;
      }
      setSearchParams(
        buildParams({
          view: 'trial-balance',
          nature: '',
          groupId: '',
          ledgerId: '',
          voucherId: '',
          path: []
        })
      );
      return;
    }

    if (viewMode === 'group') {
      if (pathGroupIds.length > 1) {
        const parentPath = pathGroupIds.slice(0, -1);
        setSearchParams(
          buildParams({
            view: 'group',
            nature: currentNature,
            groupId: parentPath[parentPath.length - 1],
            ledgerId: '',
            voucherId: '',
            path: parentPath
          })
        );
        return;
      }
      if (currentNature) {
        setSearchParams(
          buildParams({
            view: 'nature',
            nature: currentNature,
            groupId: '',
            ledgerId: '',
            voucherId: '',
            path: []
          })
        );
        return;
      }
      setSearchParams(
        buildParams({
          view: 'trial-balance',
          nature: '',
          groupId: '',
          ledgerId: '',
          voucherId: '',
          path: []
        })
      );
      return;
    }

    if (viewMode === 'nature') {
      setSearchParams(
        buildParams({
          view: 'trial-balance',
          nature: '',
          groupId: '',
          ledgerId: '',
          voucherId: '',
          path: []
        })
      );
      return;
    }

    navigate(homePath);
  }, [
    viewMode,
    editingVoucher,
    currentLedgerId,
    currentNature,
    pathGroupIds,
    buildParams,
    setSearchParams,
    navigate,
    homePath
  ]);

  // CSV Export
  const handleExport = useCallback(() => {
    if (viewMode === 'trial-balance') {
      if (!primaryGroupRows.length) return;
      downloadCsv(
        primaryGroupRows.map((r) => ({
          'Account Group': r.name,
          'Debit (INR)': r.closing_debit.toFixed(2),
          'Credit (INR)': r.closing_credit.toFixed(2)
        })),
        `TrialBalance_${asOnDate}.csv`
      );
      return;
    }
    if (viewMode === 'nature') {
      downloadCsv(
        natureSubgroupRows.map((r) => ({
          Subgroup: r.name,
          'Debit (INR)': r.closing_debit.toFixed(2),
          'Credit (INR)': r.closing_credit.toFixed(2)
        })),
        `TrialBalance_${currentNature}_${asOnDate}.csv`
      );
      return;
    }
    if (viewMode === 'group' && groupData?.group) {
      downloadCsv(
        groupSummaryRows.map((r) => ({
          Particulars: r.name,
          Type: r.kind === 'group' ? 'Subgroup' : 'Ledger',
          'Debit (INR)': r.closing_debit.toFixed(2),
          'Credit (INR)': r.closing_credit.toFixed(2)
        })),
        `${groupData.group.group_name.replace(/\s+/g, '_')}_${asOnDate}.csv`
      );
      return;
    }
    if (viewMode === 'ledger' && statementData?.ledger) {
      downloadCsv(
        (statementData.transactions || []).map((t) => ({
          Date: t.voucher_date ? String(t.voucher_date).slice(0, 10) : '',
          Particulars: t.particulars || '',
          'Voucher Type': t.voucher_type_name || '',
          'Voucher No': t.voucher_number || '',
          'Debit (INR)': Number(t.debit_amount || 0).toFixed(2),
          'Credit (INR)': Number(t.credit_amount || 0).toFixed(2)
        })),
        `${statementData.ledger.ledger_name.replace(/\s+/g, '_')}_Vouchers_${asOnDate}.csv`
      );
    }
  }, [viewMode, primaryGroupRows, asOnDate, natureSubgroupRows, currentNature, groupData, groupSummaryRows, statementData]);

  // Tally Keyboard Shortcuts
  useEffect(() => {
    const onKeyDown = (e) => {
      const activeEl = document.activeElement;
      const inInput = isEditableElement(activeEl);

      if (e.key === 'Escape') {
        if (inInput) {
          activeEl.blur();
          return;
        }
        e.preventDefault();
        handleStepBack();
        return;
      }

      if (inInput || editingVoucher) return;

      if (e.key === 'Backspace') {
        e.preventDefault();
        handleStepBack();
        return;
      }

      if (e.key === 'ArrowDown' && activeRows.length > 0) {
        e.preventDefault();
        const nextIdx = Math.min(selectedIndex + 1, activeRows.length - 1);
        setCursorAtCurrentLevel(nextIdx);
        rowRefs.current[nextIdx]?.scrollIntoView({ block: 'nearest' });
        return;
      }

      if (e.key === 'ArrowUp' && activeRows.length > 0) {
        e.preventDefault();
        const prevIdx = Math.max(selectedIndex - 1, 0);
        setCursorAtCurrentLevel(prevIdx);
        rowRefs.current[prevIdx]?.scrollIntoView({ block: 'nearest' });
        return;
      }

      if (e.key === 'Enter' && activeRows.length > 0 && viewMode !== 'voucher') {
        e.preventDefault();
        handleDrillRow(activeRows[selectedIndex], selectedIndex);
        return;
      }

      if (!e.ctrlKey && !e.altKey && !e.metaKey) {
        const lower = e.key.toLowerCase();
        if (lower === 'e') {
          e.preventDefault();
          handleExport();
        } else if (lower === 'd') {
          e.preventDefault();
          dateInputRef.current?.focus();
        } else if (lower === 'z' && (viewMode === 'trial-balance' || viewMode === 'nature' || viewMode === 'group')) {
          e.preventDefault();
          setShowZeroRows((p) => !p);
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    activeRows,
    selectedIndex,
    viewMode,
    editingVoucher,
    handleStepBack,
    handleDrillRow,
    handleExport,
    setCursorAtCurrentLevel
  ]);

  // Voucher Alteration (Level 5)
  const voucherIsEditable = useMemo(() => {
    if (!voucherDetail) return false;
    const blockedSources = ['SALES_INVOICE', 'PURCHASE_INVOICE', 'PURCHASE_BILL'];
    return !voucherDetail.is_cancelled && !voucherDetail.is_reversed && !blockedSources.includes(voucherDetail.source_module);
  }, [voucherDetail]);

  const startEditVoucher = useCallback(async () => {
    if (!voucherDetail || !voucherIsEditable) return;
    if (voucherLedgers.length === 0 && companyId) {
      try {
        const res = await accountingApi.getLedgers({ company_id: companyId, limit: 2000 });
        setVoucherLedgers(res.data?.data || res.data || []);
      } catch {
        // keep current ledger options
      }
    }
    setEditingVoucher(true);
  }, [voucherDetail, voucherIsEditable, voucherLedgers.length, companyId]);

  const handleSaveVoucherAlter = async (e) => {
    e.preventDefault();
    if (!voucherDetail) return;
    const normalizedLines = voucherForm.lines
      .filter((ln) => ln.ledger_id)
      .map((ln) => ({
        ledger_id: Number(ln.ledger_id),
        debit_amount: Number(ln.debit_amount || 0),
        credit_amount: Number(ln.credit_amount || 0),
        narration: ln.narration || ''
      }));

    if (normalizedLines.length < 2) {
      toast.error('At least two valid ledger lines are required.');
      return;
    }

    const sumDr = normalizedLines.reduce((acc, l) => acc + l.debit_amount, 0);
    const sumCr = normalizedLines.reduce((acc, l) => acc + l.credit_amount, 0);
    if (Math.abs(sumDr - sumCr) > 0.01) {
      toast.error(`Debit (${formatAmount(sumDr)}) and Credit (${formatAmount(sumCr)}) must be equal.`);
      return;
    }

    setSavingVoucher(true);
    try {
      await accountingApi.updateVoucher(voucherDetail.voucher_id, {
        voucher_date: voucherForm.voucher_date,
        reference_number: voucherForm.reference_number || null,
        narration: voucherForm.narration || null,
        lines: normalizedLines
      });
      toast.success('Voucher updated');
      setEditingVoucher(false);
      setRefreshTick((t) => t + 1);
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to update voucher');
    } finally {
      setSavingVoucher(false);
    }
  };

  // Breadcrumb Trail
  const breadcrumbTrail = useMemo(() => {
    const crumbs = [
      { label: 'Workspace', to: homePath },
      {
        label: 'Reports',
        onClick: () => setSearchParams(buildParams({ view: 'trial-balance', nature: '', groupId: '', ledgerId: '', voucherId: '', path: [] }))
      },
      {
        label: 'Trial Balance',
        active: viewMode === 'trial-balance',
        onClick: () => setSearchParams(buildParams({ view: 'trial-balance', nature: '', groupId: '', ledgerId: '', voucherId: '', path: [] }))
      }
    ];

    if (currentNature) {
      crumbs.push({
        label: natureDisplayLabel(currentNature),
        active: viewMode === 'nature',
        onClick: () =>
          setSearchParams(
            buildParams({ view: 'nature', nature: currentNature, groupId: '', ledgerId: '', voucherId: '', path: [] })
          )
      });
    }

    pathGroupIds.forEach((gid, idx) => {
      const meta = groupMetaMap[String(gid)];
      const isCurrent = viewMode === 'group' && String(currentGroupId) === String(gid);
      crumbs.push({
        label: meta?.group_name || `Group #${gid}`,
        active: isCurrent,
        onClick: () =>
          setSearchParams(
            buildParams({
              view: 'group',
              nature: currentNature,
              groupId: String(gid),
              ledgerId: '',
              voucherId: '',
              path: pathGroupIds.slice(0, idx + 1)
            })
          )
      });
    });

    if (viewMode === 'ledger' || viewMode === 'voucher') {
      crumbs.push({
        label: statementData?.ledger?.ledger_name || `Ledger #${currentLedgerId}`,
        active: viewMode === 'ledger',
        onClick: () =>
          setSearchParams(
            buildParams({
              view: 'ledger',
              nature: currentNature,
              ledgerId: String(currentLedgerId),
              groupId: '',
              voucherId: '',
              path: pathGroupIds
            })
          )
      });
    }

    if (viewMode === 'voucher') {
      crumbs.push({
        label: voucherDetail?.voucher_number || `Voucher #${currentVoucherId}`,
        active: true
      });
    }

    return crumbs;
  }, [
    homePath,
    viewMode,
    currentNature,
    pathGroupIds,
    groupMetaMap,
    currentGroupId,
    statementData?.ledger?.ledger_name,
    currentLedgerId,
    voucherDetail?.voucher_number,
    currentVoucherId,
    buildParams,
    setSearchParams
  ]);

  const handleFySelect = async (fyId) => {
    const picked = financialYears.find((f) => String(f.financial_year_id) === String(fyId));
    setTbData(null);
    setGroupData(null);
    setStatementData(null);
    setPreviewGroupCache({});
    if (picked) {
      const range = getDefaultRangeForFY(picked);
      setSearchParams(
        buildParams({
          fromDate: range.fromDate || (picked.start_date ? String(picked.start_date).slice(0, 10) : ''),
          asOnDate: range.asOnDate || (picked.end_date ? String(picked.end_date).slice(0, 10) : todayISO)
        }),
        { replace: true }
      );
    }
    if (switchFinancialYear) {
      await switchFinancialYear(fyId, true);
    }
  };

  // Current Table Title & Total Row
  const pageTitle = useMemo(() => {
    if (viewMode === 'nature') return natureDisplayLabel(currentNature);
    if (viewMode === 'group') return groupData?.group?.group_name || groupMetaMap[currentGroupId]?.group_name || 'Group Summary';
    if (viewMode === 'ledger') return statementData?.ledger?.ledger_name || 'Ledger Vouchers';
    if (viewMode === 'voucher') return voucherDetail?.voucher_number ? `Voucher ${voucherDetail.voucher_number}` : 'Voucher Details';
    return 'Trial Balance';
  }, [viewMode, currentNature, groupData, groupMetaMap, currentGroupId, statementData, voucherDetail]);

  const currentTotals = useMemo(() => {
    if (viewMode === 'trial-balance') {
      return {
        dr: Number(tbData?.totals?.total_debit || 0),
        cr: Number(tbData?.totals?.total_credit || 0)
      };
    }
    if (viewMode === 'nature') {
      const natureSum = natureSubgroupRows.reduce(
        (acc, r) => ({
          dr: acc.dr + Number(r.closing_debit || 0),
          cr: acc.cr + Number(r.closing_credit || 0)
        }),
        { dr: 0, cr: 0 }
      );
      return natureSum;
    }
    if (viewMode === 'group') {
      return {
        dr: Number(groupData?.group?.closing_debit || 0),
        cr: Number(groupData?.group?.closing_credit || 0)
      };
    }
    return { dr: 0, cr: 0 };
  }, [viewMode, tbData, natureSubgroupRows, groupData]);

  const voucherDraftTotals = useMemo(
    () =>
      voucherForm.lines.reduce(
        (acc, l) => {
          acc.dr += Number(l.debit_amount || 0);
          acc.cr += Number(l.credit_amount || 0);
          return acc;
        },
        { dr: 0, cr: 0 }
      ),
    [voucherForm.lines]
  );

  const isLoading = tbLoading || groupLoading || statementLoading || voucherLoading;

  return (
    <div className="max-w-[1440px] mx-auto px-4 sm:px-6 py-4 space-y-4">
      {/* Clean Breadcrumb */}
      <nav aria-label="Breadcrumb" className="flex flex-wrap items-center gap-1.5 text-[12px] font-medium text-slate-500">
        {breadcrumbTrail.map((crumb, idx) => (
          <span key={`${crumb.label}-${idx}`} className="inline-flex items-center gap-1.5">
            {idx > 0 && <span className="text-slate-300">/</span>}
            {crumb.to ? (
              <Link to={crumb.to} className="hover:text-[#0b5ed7] transition">
                {crumb.label}
              </Link>
            ) : crumb.onClick && !crumb.active ? (
              <button type="button" onClick={crumb.onClick} className="hover:text-[#0b5ed7] transition text-slate-600">
                {crumb.label}
              </button>
            ) : (
              <span className="text-[#0b5ed7] font-semibold">{crumb.label}</span>
            )}
          </span>
        ))}
      </nav>

      {/* Clean Header & Compact Date/Export Controls */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div className="flex items-center gap-3">
          {viewMode !== 'trial-balance' && (
            <button
              type="button"
              onClick={handleStepBack}
              className="inline-flex items-center justify-center w-9 h-9 bg-white border border-[#cfddef] hover:bg-[#f0f7ff] text-[#0f2544] rounded-lg transition"
              title="Back (Esc / Backspace)"
            >
              <ArrowLeft className="w-4 h-4" />
            </button>
          )}
          <h1 className="text-[28px] font-bold text-[#0f2544] tracking-tight leading-tight">
            {pageTitle}
          </h1>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {financialYears.length > 0 && activeFY && (
            <div className="inline-flex items-center gap-1.5 h-9 px-3 bg-white border border-[#cfddef] rounded-lg text-[13px]">
              <CalendarRange className="w-4 h-4 text-[#1d6ce0] shrink-0" />
              <select
                value={String(activeFY.financial_year_id)}
                onChange={(e) => handleFySelect(e.target.value)}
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
                const pickedDate = e.target.value;
                if (!pickedDate) return;
                if (fyStartDate && fyEndDate && (pickedDate < fyStartDate || pickedDate > fyEndDate)) {
                  toast.error(`Please select a date within ${activeFY?.year_label || 'the active financial year'} (${fyStartDate} to ${fyEndDate}).`);
                  setSearchParams(buildParams({ asOnDate: defaultAsOnDate }), { replace: true });
                  return;
                }
                setSearchParams(buildParams({ asOnDate: pickedDate }));
              }}
              aria-label="As on date"
              className="bg-transparent font-medium text-[#0f2544] focus:outline-none tabular-nums"
            />
          </div>

          {viewMode !== 'voucher' && (
            <button
              type="button"
              onClick={handleExport}
              className="inline-flex items-center gap-1.5 h-9 px-3.5 bg-white border border-[#8db7ed] hover:bg-[#f0f7ff] text-[#0b5ed7] rounded-lg text-[13px] font-semibold transition"
            >
              <Download className="w-4 h-4" />
              <span>Export</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => window.print()}
            className="inline-flex items-center justify-center w-9 h-9 bg-white border border-[#cfddef] hover:bg-[#f4f9ff] text-[#334e6f] rounded-lg transition print:hidden"
            title="Print"
          >
            <Printer className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* LEVEL 1 (4 Main Groups), LEVEL 2 (Primary Subgroups), LEVEL 3..N (Subgroups & Direct Ledgers) */}
      {(viewMode === 'trial-balance' || viewMode === 'nature' || viewMode === 'group') && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
          {/* Clean 3-Column Tally Account Group / Subgroup Table */}
          <div className="lg:col-span-8 bg-white border border-[#d6e2f0] rounded-xl shadow-[0_2px_10px_rgba(15,37,68,0.03)] overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="bg-[#eaf2fc] border-b border-[#d6e4f5] text-[12.5px] font-semibold text-[#0f2544]">
                    <th className="py-3 px-4">
                      {viewMode === 'trial-balance' ? 'Account group' : 'Particulars'}
                    </th>
                    <th className="py-3 px-4 text-right w-40">Debit ₹</th>
                    <th className="py-3 px-4 text-right w-40">Credit ₹</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#edf3fa] text-[13.5px]">
                  {isLoading && activeRows.length === 0 ? (
                    <tr>
                      <td colSpan={3} className="py-12 text-center text-sm text-slate-400">
                        Loading…
                      </td>
                    </tr>
                  ) : activeRows.length === 0 ? (
                    <tr>
                      <td colSpan={3} className="py-12 text-center text-sm text-slate-400">
                        No subgroups or ledgers in this group.
                      </td>
                    </tr>
                  ) : (
                    activeRows.map((row, idx) => {
                      const isSelected = idx === selectedIndex;
                      const isGroupItem = row.kind === 'nature' || row.kind === 'group';
                      return (
                        <tr
                          key={row.key}
                          ref={(el) => {
                            rowRefs.current[idx] = el;
                          }}
                          onMouseEnter={() => setCursorAtCurrentLevel(idx)}
                          onClick={() => handleDrillRow(row, idx)}
                          className={`cursor-pointer transition-colors ${
                            isSelected ? 'bg-[#dcebfd]' : 'hover:bg-[#f4f9ff]'
                          }`}
                          style={{
                            borderLeft: isSelected ? '3px solid #1d6ef2' : '3px solid transparent'
                          }}
                        >
                          <td
                            className={`py-3 px-4 ${
                              isGroupItem
                                ? 'font-semibold text-[#0f2544]'
                                : 'font-normal italic text-[#334e6f] pl-6'
                            }`}
                          >
                            {row.name}
                          </td>
                          <td className="py-3 px-4 text-right tabular-nums text-[#0f2544]">
                            {formatAmount(row.closing_debit, { dashIfZero: true })}
                          </td>
                          <td className="py-3 px-4 text-right tabular-nums text-[#0f2544]">
                            {formatAmount(row.closing_credit, { dashIfZero: true })}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
                <tfoot>
                  <tr className="bg-[#e6f0fc] border-t border-[#cde0f5] font-bold text-[14px] text-[#0f2544]">
                    <td className="py-3 px-4">Total</td>
                    <td className="py-3 px-4 text-right tabular-nums">
                      {formatAmount(currentTotals.dr)}
                    </td>
                    <td className="py-3 px-4 text-right tabular-nums">
                      {formatAmount(currentTotals.cr)}
                    </td>
                  </tr>
                </tfoot>
              </table>
            </div>
          </div>

          {/* Right Closing Balance Summary Card (matches approved TectumSME aesthetic) */}
          <div className="lg:col-span-4 bg-white border border-[#d6e2f0] rounded-xl shadow-[0_2px_10px_rgba(15,37,68,0.03)] p-5 space-y-4">
            {!rightPanelSummary ? (
              <div className="py-10 text-center text-xs text-slate-400">
                Select an account group to preview its breakdown.
              </div>
            ) : (
              <>
                <div>
                  <div className="flex items-start justify-between gap-2">
                    <h2 className="text-[18px] font-bold text-[#0f2544] leading-snug">
                      {rightPanelSummary.title}
                    </h2>
                    {rightPanelSummary.kind !== 'balancing' && (
                      <button
                        type="button"
                        onClick={() => handleDrillRow(selectedRow, selectedIndex)}
                        className="text-xs font-semibold text-[#0b5ed7] hover:underline shrink-0"
                      >
                        Open →
                      </button>
                    )}
                  </div>
                  <p className="text-[12.5px] text-[#5e7491] mt-1">Closing balance</p>
                  <p className="text-[26px] font-bold text-[#0f2544] tabular-nums tracking-tight mt-0.5">
                    {formatINR(rightPanelSummary.netAmount)}{' '}
                    <span className="text-xs font-semibold text-[#5e7491]">
                      {rightPanelSummary.netSide}
                    </span>
                  </p>
                </div>

                {rightPanelSummary.barTotal > 0 && (
                  <div className="h-3.5 w-full rounded-md overflow-hidden bg-[#eef5fd] flex">
                    {rightPanelSummary.items.map((item, idx) => {
                      const pct = Math.max(4, (item.amount / rightPanelSummary.barTotal) * 100);
                      return (
                        <div
                          key={`${item.kind}-${item.id}`}
                          style={{
                            width: `${pct}%`,
                            backgroundColor: SEGMENT_COLORS[idx % SEGMENT_COLORS.length]
                          }}
                          title={`${item.name}: ${formatINR(item.amount)}`}
                        />
                      );
                    })}
                  </div>
                )}

                <div className="divide-y divide-[#edf3fa] max-h-[320px] overflow-y-auto">
                  {rightPanelSummary.items.length === 0 ? (
                    <div className="py-6 text-center text-xs text-slate-400">
                      Click the row or press Enter to view accounts.
                    </div>
                  ) : (
                    rightPanelSummary.items.map((item, idx) => (
                      <button
                        type="button"
                        key={`${item.kind}-${item.id}`}
                        onClick={() => {
                          const resolvedNature =
                            viewMode === 'trial-balance' && rightPanelSummary.kind === 'nature'
                              ? rightPanelSummary.id
                              : currentNature;
                          if (item.kind === 'group') {
                            const nextPath =
                              viewMode === 'trial-balance' && selectedRow?.kind === 'group'
                                ? [String(selectedRow.id), String(item.id)]
                                : viewMode === 'trial-balance'
                                ? [String(item.id)]
                                : viewMode === 'nature' && selectedRow
                                ? [String(selectedRow.id), String(item.id)]
                                : selectedRow
                                ? [...pathGroupIds, String(selectedRow.id), String(item.id)]
                                : [...pathGroupIds, String(item.id)];
                            setSearchParams(
                              buildParams({
                                view: 'group',
                                nature: resolvedNature,
                                groupId: String(item.id),
                                ledgerId: '',
                                path: nextPath
                              })
                            );
                          } else if (item.kind === 'ledger') {
                            const ledgerPath =
                              (viewMode === 'trial-balance' || viewMode === 'nature') && selectedRow?.kind === 'group'
                                ? [String(selectedRow.id)]
                                : selectedRow?.kind === 'group'
                                ? [...pathGroupIds, String(selectedRow.id)]
                                : pathGroupIds;
                            setSearchParams(
                              buildParams({
                                view: 'ledger',
                                nature: resolvedNature,
                                ledgerId: String(item.id),
                                groupId: '',
                                path: ledgerPath
                              })
                            );
                          }
                        }}
                        className="w-full py-2.5 flex items-center justify-between text-left hover:bg-[#f4f9ff] px-1.5 rounded transition"
                      >
                        <span className="flex items-center gap-2.5 min-w-0">
                          <span
                            className="w-2.5 h-2.5 rounded-sm shrink-0"
                            style={{ backgroundColor: SEGMENT_COLORS[idx % SEGMENT_COLORS.length] }}
                          />
                          <span className="text-[13px] font-medium text-[#0f2544] truncate">
                            {item.name}
                          </span>
                        </span>
                        <span className="text-[13px] font-semibold text-[#0f2544] tabular-nums shrink-0 ml-3">
                          {formatINR(item.amount)}
                        </span>
                      </button>
                    ))
                  )}
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {/* LEVEL N+1: Clean Tally Ledger Vouchers Table */}
      {viewMode === 'ledger' && (
        <div className="bg-white border border-[#d6e2f0] rounded-xl shadow-[0_2px_10px_rgba(15,37,68,0.03)] overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-[#eaf2fc] border-b border-[#d6e4f5] text-[12.5px] font-semibold text-[#0f2544]">
                  <th className="py-3 px-4 w-32">Date</th>
                  <th className="py-3 px-4">Particulars</th>
                  <th className="py-3 px-4 w-36">Vch Type</th>
                  <th className="py-3 px-4 w-32">Vch No.</th>
                  <th className="py-3 px-4 text-right w-40">Debit ₹</th>
                  <th className="py-3 px-4 text-right w-40">Credit ₹</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#edf3fa] text-[13.5px]">
                {statementLoading ? (
                  <tr>
                    <td colSpan={6} className="py-12 text-center text-sm text-slate-400">
                      Loading Ledger Transactions…
                    </td>
                  </tr>
                ) : !statementData?.transactions?.length ? (
                  <tr>
                    <td colSpan={6} className="py-12 text-center text-sm text-slate-400">
                      No transactions recorded for this ledger in the selected period.
                    </td>
                  </tr>
                ) : (
                  statementData.transactions.map((txn, idx) => {
                    const isSelected = idx === selectedIndex;
                    return (
                      <tr
                        key={`${txn.voucher_id}-${txn.line_id || idx}`}
                        ref={(el) => {
                          rowRefs.current[idx] = el;
                        }}
                        onMouseEnter={() => setCursorAtCurrentLevel(idx)}
                        onClick={() => handleDrillRow(txn, idx)}
                        className={`cursor-pointer transition-colors ${
                          isSelected ? 'bg-[#dcebfd]' : 'hover:bg-[#f4f9ff]'
                        }`}
                        style={{
                          borderLeft: isSelected ? '3px solid #1d6ef2' : '3px solid transparent'
                        }}
                      >
                        <td className="py-2.5 px-4 text-slate-600 tabular-nums">
                          {txn.voucher_date ? formatDisplayDate(txn.voucher_date) : '—'}
                        </td>
                        <td className="py-2.5 px-4 font-medium text-[#0f2544]">
                          {txn.particulars || txn.narration || 'Voucher Entry'}
                        </td>
                        <td className="py-2.5 px-4 text-slate-600">
                          {txn.voucher_type_name || '—'}
                        </td>
                        <td className="py-2.5 px-4 font-mono text-xs text-[#0b5ed7] font-semibold">
                          {txn.voucher_number || '—'}
                        </td>
                        <td className="py-2.5 px-4 text-right tabular-nums text-[#0f2544]">
                          {Number(txn.debit_amount || 0) > 0 ? formatAmount(txn.debit_amount) : '—'}
                        </td>
                        <td className="py-2.5 px-4 text-right tabular-nums text-[#0f2544]">
                          {Number(txn.credit_amount || 0) > 0 ? formatAmount(txn.credit_amount) : '—'}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
              {statementData && (
                <tfoot>
                  <tr className="bg-[#f8fbff] border-t border-[#d6e4f5] text-[13px] text-[#334e6f]">
                    <td colSpan={4} className="py-2.5 px-4 font-semibold">
                      Opening Balance
                    </td>
                    <td className="py-2.5 px-4 text-right tabular-nums font-medium">
                      {(statementData.period_opening_balance_type || statementData.base_opening_balance_type) === 'DR' &&
                      Number(statementData.period_opening_balance ?? statementData.base_opening_balance ?? 0) > 0
                        ? formatAmount(statementData.period_opening_balance ?? statementData.base_opening_balance)
                        : '—'}
                    </td>
                    <td className="py-2.5 px-4 text-right tabular-nums font-medium">
                      {(statementData.period_opening_balance_type || statementData.base_opening_balance_type) === 'CR' &&
                      Number(statementData.period_opening_balance ?? statementData.base_opening_balance ?? 0) > 0
                        ? formatAmount(statementData.period_opening_balance ?? statementData.base_opening_balance)
                        : '—'}
                    </td>
                  </tr>
                  <tr className="bg-[#f8fbff] border-t border-[#edf3fa] text-[13px] text-[#334e6f]">
                    <td colSpan={4} className="py-2.5 px-4 font-semibold">
                      Current Total
                    </td>
                    <td className="py-2.5 px-4 text-right tabular-nums font-medium">
                      {formatAmount(statementData.totals?.period_debit || 0)}
                    </td>
                    <td className="py-2.5 px-4 text-right tabular-nums font-medium">
                      {formatAmount(statementData.totals?.period_credit || 0)}
                    </td>
                  </tr>
                  <tr className="bg-[#e6f0fc] border-t border-[#cde0f5] font-bold text-[14px] text-[#0f2544]">
                    <td colSpan={4} className="py-3 px-4">
                      Closing Balance ({statementData.totals?.closing_balance_type || 'DR'})
                    </td>
                    <td className="py-3 px-4 text-right tabular-nums">
                      {statementData.totals?.closing_balance_type === 'DR'
                        ? formatAmount(statementData.totals?.closing_balance || 0)
                        : '—'}
                    </td>
                    <td className="py-3 px-4 text-right tabular-nums">
                      {statementData.totals?.closing_balance_type === 'CR'
                        ? formatAmount(statementData.totals?.closing_balance || 0)
                        : '—'}
                    </td>
                  </tr>
                </tfoot>
              )}
            </table>
          </div>
        </div>
      )}

      {/* LEVEL N+2: Voucher Details & Authorized Alteration */}
      {viewMode === 'voucher' && (
        <div className="bg-white border border-[#d6e2f0] rounded-xl shadow-[0_2px_10px_rgba(15,37,68,0.03)] overflow-hidden p-5 space-y-5">
          {voucherLoading ? (
            <div className="py-12 text-center text-sm text-slate-400">Loading Voucher Details…</div>
          ) : !voucherDetail ? (
            <div className="py-12 text-center text-sm text-slate-400">Voucher record not found.</div>
          ) : (
            <>
              <div className="flex flex-wrap items-center justify-between gap-4 pb-4 border-b border-[#edf3fa]">
                <div className="flex flex-wrap items-center gap-6 text-xs">
                  <div>
                    <span className="text-slate-500 block">Voucher Type</span>
                    <span className="font-bold text-[#0f2544] text-sm">{voucherDetail.voucher_type_name}</span>
                  </div>
                  <div>
                    <span className="text-slate-500 block">No.</span>
                    <span className="font-mono font-bold text-[#0b5ed7] text-sm">{voucherDetail.voucher_number}</span>
                  </div>
                  <div>
                    <span className="text-slate-500 block">Date</span>
                    <span className="font-semibold text-[#0f2544] text-sm">
                      {voucherDetail.voucher_date ? formatDisplayDate(voucherDetail.voucher_date) : '—'}
                    </span>
                  </div>
                </div>
                {voucherIsEditable && !editingVoucher && (
                  <button
                    type="button"
                    onClick={startEditVoucher}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#0b5ed7] text-white text-xs font-semibold hover:bg-[#094db3] transition"
                  >
                    <Edit2 className="w-3.5 h-3.5" />
                    Alter Voucher
                  </button>
                )}
              </div>

              {!editingVoucher ? (
                <>
                  <div className="overflow-x-auto border border-[#edf3fa] rounded-lg">
                    <table className="w-full text-sm border-collapse">
                      <thead>
                        <tr className="bg-[#eaf2fc] border-b border-[#d6e4f5] text-[12.5px] font-semibold text-[#0f2544]">
                          <th className="py-2.5 px-4 text-left">Particulars</th>
                          <th className="py-2.5 px-4 text-right w-40">Debit ₹</th>
                          <th className="py-2.5 px-4 text-right w-40">Credit ₹</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#edf3fa]">
                        {(voucherDetail.lines || []).map((ln, idx) => (
                          <tr key={ln.line_id || idx} className="hover:bg-[#f4f9ff]">
                            <td className="py-2.5 px-4 font-medium text-[#0f2544]">{ln.ledger_name}</td>
                            <td className="py-2.5 px-4 text-right tabular-nums">
                              {Number(ln.debit_amount || 0) > 0 ? formatAmount(ln.debit_amount) : '—'}
                            </td>
                            <td className="py-2.5 px-4 text-right tabular-nums">
                              {Number(ln.credit_amount || 0) > 0 ? formatAmount(ln.credit_amount) : '—'}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                      <tfoot>
                        <tr className="bg-[#e6f0fc] border-t border-[#cde0f5] font-bold text-[#0f2544]">
                          <td className="py-2.5 px-4">Total</td>
                          <td className="py-2.5 px-4 text-right tabular-nums">
                            {formatAmount((voucherDetail.lines || []).reduce((s, l) => s + Number(l.debit_amount || 0), 0))}
                          </td>
                          <td className="py-2.5 px-4 text-right tabular-nums">
                            {formatAmount((voucherDetail.lines || []).reduce((s, l) => s + Number(l.credit_amount || 0), 0))}
                          </td>
                        </tr>
                      </tfoot>
                    </table>
                  </div>
                  {voucherDetail.narration && (
                    <div className="text-xs text-slate-600 bg-[#f8fbff] border border-[#edf3fa] rounded-lg px-4 py-3">
                      <span className="font-semibold text-[#0f2544] mr-2">Narration:</span>
                      {voucherDetail.narration}
                    </div>
                  )}
                </>
              ) : (
                <form onSubmit={handleSaveVoucherAlter} className="space-y-4">
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <label className="text-xs font-semibold text-slate-600 block">
                      Voucher Date
                      <input
                        type="date"
                        required
                        value={voucherForm.voucher_date}
                        onChange={(e) => setVoucherForm((p) => ({ ...p, voucher_date: e.target.value }))}
                        className="mt-1 w-full rounded-lg border border-[#d6e2f0] px-3 py-2 text-sm text-[#0f2544]"
                      />
                    </label>
                    <label className="text-xs font-semibold text-slate-600 block">
                      Reference Number
                      <input
                        type="text"
                        value={voucherForm.reference_number}
                        onChange={(e) => setVoucherForm((p) => ({ ...p, reference_number: e.target.value }))}
                        className="mt-1 w-full rounded-lg border border-[#d6e2f0] px-3 py-2 text-sm text-[#0f2544]"
                      />
                    </label>
                    <label className="text-xs font-semibold text-slate-600 block">
                      Narration
                      <input
                        type="text"
                        value={voucherForm.narration}
                        onChange={(e) => setVoucherForm((p) => ({ ...p, narration: e.target.value }))}
                        className="mt-1 w-full rounded-lg border border-[#d6e2f0] px-3 py-2 text-sm text-[#0f2544]"
                      />
                    </label>
                  </div>

                  <div className="overflow-x-auto border border-[#d6e2f0] rounded-lg">
                    <table className="w-full text-sm border-collapse">
                      <thead>
                        <tr className="bg-[#eaf2fc] border-b border-[#d6e4f5] text-xs font-semibold text-[#0f2544]">
                          <th className="text-left px-3 py-2">Ledger</th>
                          <th className="text-right px-3 py-2 w-36">Debit ₹</th>
                          <th className="text-right px-3 py-2 w-36">Credit ₹</th>
                          <th className="w-10 px-2 py-2" />
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#edf3fa]">
                        {voucherForm.lines.map((ln, idx) => (
                          <tr key={idx}>
                            <td className="px-3 py-2">
                              <select
                                value={ln.ledger_id}
                                onChange={(e) =>
                                  setVoucherForm((p) => ({
                                    ...p,
                                    lines: p.lines.map((item, i) =>
                                      i === idx ? { ...item, ledger_id: e.target.value } : item
                                    )
                                  }))
                                }
                                className="w-full rounded border border-[#d6e2f0] px-2 py-1.5 text-xs text-[#0f2544]"
                              >
                                <option value="">Select ledger...</option>
                                {voucherLedgers.length > 0 ? (
                                  voucherLedgers.map((l) => (
                                    <option key={l.ledger_id} value={l.ledger_id}>
                                      {l.ledger_name}
                                    </option>
                                  ))
                                ) : (
                                  <option value={ln.ledger_id}>{ln.ledger_name}</option>
                                )}
                              </select>
                            </td>
                            <td className="px-3 py-2">
                              <input
                                type="number"
                                step="0.01"
                                min="0"
                                value={ln.debit_amount}
                                onChange={(e) =>
                                  setVoucherForm((p) => ({
                                    ...p,
                                    lines: p.lines.map((item, i) =>
                                      i === idx
                                        ? { ...item, debit_amount: e.target.value, credit_amount: '' }
                                        : item
                                    )
                                  }))
                                }
                                className="w-full text-right tabular-nums rounded border border-[#d6e2f0] px-2 py-1.5 text-xs"
                              />
                            </td>
                            <td className="px-3 py-2">
                              <input
                                type="number"
                                step="0.01"
                                min="0"
                                value={ln.credit_amount}
                                onChange={(e) =>
                                  setVoucherForm((p) => ({
                                    ...p,
                                    lines: p.lines.map((item, i) =>
                                      i === idx
                                        ? { ...item, credit_amount: e.target.value, debit_amount: '' }
                                        : item
                                    )
                                  }))
                                }
                                className="w-full text-right tabular-nums rounded border border-[#d6e2f0] px-2 py-1.5 text-xs"
                              />
                            </td>
                            <td className="px-2 py-2 text-center">
                              {voucherForm.lines.length > 2 && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setVoucherForm((p) => ({
                                      ...p,
                                      lines: p.lines.filter((_, i) => i !== idx)
                                    }))
                                  }
                                  className="text-slate-400 hover:text-red-600"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <button
                      type="button"
                      onClick={() =>
                        setVoucherForm((p) => ({
                          ...p,
                          lines: [...p.lines, { ledger_id: '', ledger_name: '', debit_amount: '', credit_amount: '', narration: '' }]
                        }))
                      }
                      className="inline-flex items-center gap-1 text-xs font-semibold text-[#0b5ed7] hover:underline"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      Add Line
                    </button>

                    <div className="flex items-center gap-4 text-xs">
                      <span className="tabular-nums">Debit: <strong>{formatINR(voucherDraftTotals.dr)}</strong></span>
                      <span className="tabular-nums">Credit: <strong>{formatINR(voucherDraftTotals.cr)}</strong></span>
                      {Math.abs(voucherDraftTotals.dr - voucherDraftTotals.cr) <= 0.01 && (
                        <Check className="w-4 h-4 text-[#0e7c47]" />
                      )}
                    </div>

                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setEditingVoucher(false)}
                        className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-[#d6e2f0] bg-white text-xs font-semibold text-slate-700"
                      >
                        <X className="w-3.5 h-3.5" />
                        Cancel
                      </button>
                      <button
                        type="submit"
                        disabled={savingVoucher}
                        className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-[#0b5ed7] text-white text-xs font-semibold hover:bg-[#094db3] disabled:opacity-60"
                      >
                        <Save className="w-3.5 h-3.5" />
                        {savingVoucher ? 'Saving...' : 'Save Changes'}
                      </button>
                    </div>
                  </div>
                </form>
              )}
            </>
          )}
        </div>
      )}

      {/* Slim Tally Keyboard Shortcut Footer */}
      <TectumFooter
        hints={
          viewMode === 'voucher'
            ? [{ keys: ['Esc', 'Backspace'], label: 'Back to Ledger Vouchers' }]
            : [
                { keys: ['↑', '↓'], label: 'Select row' },
                { keys: ['Enter'], label: 'View details' },
                { keys: ['E'], label: 'Export' },
                { keys: ['D'], label: 'Change date' },
                ...(viewMode === 'trial-balance' || viewMode === 'nature' || viewMode === 'group'
                  ? [{ keys: ['Z'], label: showZeroRows ? 'Hide zero' : 'Show zero' }]
                  : []),
                {
                  keys: ['Esc'],
                  label: viewMode === 'trial-balance' ? 'Back to Reports' : 'Previous level'
                }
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
    </div>
  );
};

export default TrialBalance;
