import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { accounting as accountingApi } from '../../services/api';
import toast from 'react-hot-toast';
import {
  FolderTree,
  Plus,
  Search,
  Shield,
  CheckCircle2,
  Trash2,
  RefreshCw,
  AlertTriangle,
  ArrowUpRight,
  ChevronRight,
  Layers,
  Wallet
} from 'lucide-react';

const NATURES = ['ASSET', 'LIABILITY', 'INCOME', 'EXPENSE'];

const NATURE_COLORS = {
  ASSET: 'text-blue-700 bg-blue-50 border-blue-200',
  LIABILITY: 'text-amber-700 bg-amber-50 border-amber-200',
  EQUITY: 'text-purple-700 bg-purple-50 border-purple-200',
  INCOME: 'text-emerald-700 bg-emerald-50 border-emerald-200',
  EXPENSE: 'text-rose-700 bg-rose-50 border-rose-200'
};

const emptyGroupForm = {
  group_name: '',
  alias: '',
  parent_group_id: 'PRIMARY',
  nature: 'ASSET',
  affects_gross_profit: false,
  is_sub_ledger: false,
  net_balance_reporting: false,
  used_for_calculation: false,
  purchase_allocation_method: 'NONE',
  reason: ''
};

const formatINR = (val) =>
  `₹${parseFloat(val || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export default function GroupManagement() {
  const { user } = useAuth();
  const companyId = user?.company_id;
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams, setSearchParams] = useSearchParams();
  const isBranchRoute = location.pathname.startsWith('/branch');
  const routePrefix = isBranchRoute ? '/branch' : '';

  const searchInputRef = useRef(null);
  const nameInputRef = useRef(null);

  const [groups, setGroups] = useState([]);
  const [summaries, setSummaries] = useState([]);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [search, setSearch] = useState('');
  const [natureFilter, setNatureFilter] = useState('ALL');
  const [parentSearch, setParentSearch] = useState('');

  // Selected existing group (null = Create New Group mode, object = Modify Existing Group mode)
  const [selectedGroup, setSelectedGroup] = useState(null);
  const [selectedGroupDetail, setSelectedGroupDetail] = useState(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [form, setForm] = useState(emptyGroupForm);
  const [alterImpact, setAlterImpact] = useState(null);

  const loadGroups = useCallback(async ({ keepSelectionId = null } = {}) => {
    if (!companyId) return;
    try {
      setLoading(true);
      const [grpRes, sumRes] = await Promise.all([
        accountingApi.getGroups({ company_id: companyId, include_inactive: 'false' }),
        accountingApi.getGroupSummary({ company_id: companyId })
      ]);
      const loadedGroups = grpRes.data?.data || [];
      const loadedSummaries = Array.isArray(sumRes.data?.data) ? sumRes.data.data : [];
      setGroups(loadedGroups);
      setSummaries(loadedSummaries);

      if (keepSelectionId) {
        const refreshed = loadedGroups.find((g) => String(g.group_id) === String(keepSelectionId));
        if (refreshed) {
          setSelectedGroup(refreshed);
        }
      }
    } catch (err) {
      console.error(err);
      toast.error(err.response?.data?.message || 'Failed to load accounting groups');
    } finally {
      setLoading(false);
    }
  }, [companyId]);

  const loadGroupDetails = useCallback(async (groupId) => {
    if (!companyId || !groupId) {
      setSelectedGroupDetail(null);
      return;
    }
    try {
      setDetailLoading(true);
      const res = await accountingApi.getGroupById(groupId, {
        company_id: companyId,
        include_descendants: 'false'
      });
      setSelectedGroupDetail(res.data?.data || null);
    } catch (err) {
      console.error(err);
      setSelectedGroupDetail(null);
    } finally {
      setDetailLoading(false);
    }
  }, [companyId]);

  useEffect(() => {
    if (!companyId) return undefined;
    let active = true;
    Promise.all([
      accountingApi.getGroups({ company_id: companyId, include_inactive: 'false' }),
      accountingApi.getGroupSummary({ company_id: companyId })
    ])
      .then(([grpRes, sumRes]) => {
        if (!active) return;
        const loadedGroups = grpRes.data?.data || [];
        setGroups(loadedGroups);
        setSummaries(Array.isArray(sumRes.data?.data) ? sumRes.data.data : []);

        const paramGroupId = searchParams.get('groupId');
        const paramAction = searchParams.get('action');
        if (paramAction === 'create') {
          setSelectedGroup(null);
          setForm(emptyGroupForm);
        } else if (paramGroupId) {
          const match = loadedGroups.find((g) => String(g.group_id) === String(paramGroupId));
          if (match) {
            setSelectedGroup(match);
            setForm({
              group_name: match.group_name || '',
              alias: match.alias || '',
              parent_group_id: match.parent_group_id ? String(match.parent_group_id) : 'PRIMARY',
              nature: match.effective_nature || match.nature || 'ASSET',
              affects_gross_profit: Boolean(match.effective_affects_gross_profit ?? match.affects_gross_profit),
              is_sub_ledger: Boolean(match.is_sub_ledger),
              net_balance_reporting: Boolean(match.net_balance_reporting),
              used_for_calculation: Boolean(match.used_for_calculation),
              purchase_allocation_method: match.purchase_allocation_method || 'NONE',
              reason: ''
            });
          }
        }
      })
      .catch((err) => {
        if (!active) return;
        toast.error(err.response?.data?.message || 'Failed to load accounting groups');
      });
    return () => {
      active = false;
    };
  }, [companyId, searchParams]);

  useEffect(() => {
    if (!companyId || !selectedGroup?.group_id) {
      return undefined;
    }
    let active = true;
    Promise.resolve()
      .then(() => {
        if (!active) return null;
        setDetailLoading(true);
        return accountingApi.getGroupById(selectedGroup.group_id, {
          company_id: companyId,
          include_descendants: 'false'
        });
      })
      .then((res) => {
        if (!active || !res) return;
        setSelectedGroupDetail(res.data?.data || null);
      })
      .catch(() => {
        if (active) setSelectedGroupDetail(null);
      })
      .finally(() => {
        if (active) setDetailLoading(false);
      });
    return () => {
      active = false;
    };
  }, [companyId, selectedGroup?.group_id]);

  const summaryById = useMemo(() => {
    const map = new Map();
    for (const s of summaries) map.set(String(s.group_id), s);
    return map;
  }, [summaries]);

  const selectGroupForEdit = useCallback(
    (g) => {
      if (!g) return;
      setSelectedGroup(g);
      setAlterImpact(null);
      setParentSearch('');
      setForm({
        group_name: g.group_name || '',
        alias: g.alias || '',
        parent_group_id: g.parent_group_id ? String(g.parent_group_id) : 'PRIMARY',
        nature: g.effective_nature || g.nature || 'ASSET',
        affects_gross_profit: Boolean(g.effective_affects_gross_profit ?? g.affects_gross_profit),
        is_sub_ledger: Boolean(g.is_sub_ledger),
        net_balance_reporting: Boolean(g.net_balance_reporting),
        used_for_calculation: Boolean(g.used_for_calculation),
        purchase_allocation_method: g.purchase_allocation_method || 'NONE',
        reason: ''
      });
      const next = new URLSearchParams(searchParams);
      next.set('groupId', String(g.group_id));
      next.delete('action');
      setSearchParams(next, { replace: true });
    },
    [searchParams, setSearchParams]
  );

  const startNewGroup = useCallback(
    (defaultParentId = 'PRIMARY') => {
      setSelectedGroup(null);
      setSelectedGroupDetail(null);
      setAlterImpact(null);
      setParentSearch('');
      setForm({
        ...emptyGroupForm,
        parent_group_id: defaultParentId ? String(defaultParentId) : 'PRIMARY'
      });
      const next = new URLSearchParams(searchParams);
      next.delete('groupId');
      next.set('action', 'create');
      setSearchParams(next, { replace: true });
      setTimeout(() => nameInputRef.current?.focus(), 0);
    },
    [searchParams, setSearchParams]
  );

  // Hierarchical tree order for clean indentation in the list
  const orderedGroups = useMemo(() => {
    const byParent = new Map();
    const idSet = new Set(groups.map((g) => String(g.group_id)));
    for (const g of groups) {
      const pid = g.parent_group_id && idSet.has(String(g.parent_group_id)) ? String(g.parent_group_id) : 'ROOT';
      if (!byParent.has(pid)) byParent.set(pid, []);
      byParent.get(pid).push(g);
    }
    const out = [];
    const walk = (pid, depth) => {
      const list = (byParent.get(pid) || []).slice().sort((a, b) => a.group_name.localeCompare(b.group_name));
      for (const item of list) {
        out.push({ ...item, treeDepth: depth });
        walk(String(item.group_id), depth + 1);
      }
    };
    walk('ROOT', 0);
    return out;
  }, [groups]);

  const filteredGroups = useMemo(() => {
    const q = search.trim().toLowerCase();
    return orderedGroups.filter((g) => {
      const nat = g.effective_nature || g.nature;
      if (natureFilter !== 'ALL' && nat !== natureFilter) return false;
      if (!q) return true;
      return (
        (g.group_name || '').toLowerCase().includes(q) ||
        (g.alias || '').toLowerCase().includes(q) ||
        (g.hierarchy_path || '').toLowerCase().includes(q) ||
        (g.parent_group_name || '').toLowerCase().includes(q)
      );
    });
  }, [orderedGroups, search, natureFilter]);

  // Eligible parents for the form (excludes self & all descendants to prevent circular hierarchy)
  const eligibleParentGroups = useMemo(() => {
    const q = parentSearch.trim().toLowerCase();
    const selectedIdStr = selectedGroup ? String(selectedGroup.group_id) : null;
    return orderedGroups.filter((g) => {
      if (selectedIdStr) {
        if (String(g.group_id) === selectedIdStr) return false;
        const pathIds = (g.path_ids || g.ancestor_ids || []).map((id) => String(id));
        if (pathIds.includes(selectedIdStr)) return false;
      }
      if (!q) return true;
      return (
        (g.group_name || '').toLowerCase().includes(q) ||
        (g.hierarchy_path || '').toLowerCase().includes(q)
      );
    });
  }, [orderedGroups, parentSearch, selectedGroup]);

  const selectedParentObj = useMemo(() => {
    if (!form.parent_group_id || form.parent_group_id === 'PRIMARY') return null;
    return groups.find((g) => String(g.group_id) === String(form.parent_group_id)) || null;
  }, [groups, form.parent_group_id]);

  const effectiveNature = useMemo(() => {
    if (selectedParentObj) return selectedParentObj.effective_nature || selectedParentObj.nature;
    return form.nature || 'ASSET';
  }, [selectedParentObj, form.nature]);

  const effectiveAffectsGrossProfit = useMemo(() => {
    if (selectedParentObj) {
      return Boolean(selectedParentObj.effective_affects_gross_profit ?? selectedParentObj.affects_gross_profit);
    }
    return ['INCOME', 'EXPENSE'].includes(form.nature) ? Boolean(form.affects_gross_profit) : false;
  }, [selectedParentObj, form.nature, form.affects_gross_profit]);

  const isDutiesOrNominal = useMemo(() => {
    if (['INCOME', 'EXPENSE'].includes(effectiveNature)) return true;
    return (selectedParentObj?.predefined_ancestor_codes || []).includes('DUTIES_TAXES');
  }, [effectiveNature, selectedParentObj]);

  const isPurchaseAllocEligible = useMemo(() => {
    if (effectiveNature === 'EXPENSE') return true;
    return (selectedParentObj?.predefined_ancestor_codes || []).includes('DUTIES_TAXES');
  }, [effectiveNature, selectedParentObj]);

  const isPredefinedProtected = Boolean(selectedGroup && (selectedGroup.is_system_group || selectedGroup.is_system_protected));

  const saveGroup = async (e, confirmImpact = false) => {
    if (e) e.preventDefault();
    if (!form.group_name.trim()) {
      toast.error('Group Name is required');
      return;
    }

    const isPrimary = !form.parent_group_id || form.parent_group_id === 'PRIMARY';
    const payload = {
      company_id: companyId,
      group_name: form.group_name.trim(),
      alias: form.alias.trim() || null,
      parent_group_id: isPrimary ? null : form.parent_group_id,
      ...(isPrimary
        ? {
            nature: form.nature,
            affects_gross_profit: ['INCOME', 'EXPENSE'].includes(form.nature) ? Boolean(form.affects_gross_profit) : false
          }
        : {}),
      is_sub_ledger: Boolean(form.is_sub_ledger),
      net_balance_reporting: Boolean(form.net_balance_reporting),
      used_for_calculation: isDutiesOrNominal ? Boolean(form.used_for_calculation) : false,
      purchase_allocation_method: isPurchaseAllocEligible ? form.purchase_allocation_method : 'NONE',
      reason: form.reason?.trim() || undefined,
      ...(confirmImpact ? { confirm_impact: true } : {})
    };

    try {
      setSaving(true);
      if (!selectedGroup) {
        const res = await accountingApi.createGroup(payload);
        const created = res.data?.data;
        toast.success(`Accounting group "${payload.group_name}" created`);
        setAlterImpact(null);
        await loadGroups({ keepSelectionId: created?.group_id });
        if (created?.group_id) {
          selectGroupForEdit(created);
        }
      } else {
        const res = await accountingApi.updateGroup(selectedGroup.group_id, payload);
        const updated = res.data?.data;
        toast.success(`Accounting group "${payload.group_name}" updated`);
        setAlterImpact(null);
        await loadGroups({ keepSelectionId: selectedGroup.group_id });
        if (updated) {
          selectGroupForEdit(updated);
        }
        await loadGroupDetails(selectedGroup.group_id);
      }
    } catch (err) {
      if (err.response?.status === 409 && err.response?.data?.requires_confirmation && err.response?.data?.impact) {
        setAlterImpact(err.response.data.impact);
        toast('Review hierarchy reclassification impact below and click Confirm to apply.', { icon: '⚠️' });
      } else {
        toast.error(err.response?.data?.message || 'Unable to save accounting group');
      }
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteSelected = async () => {
    if (!selectedGroup) return;
    if (isPredefinedProtected) {
      toast.error('Predefined system groups cannot be deleted.');
      return;
    }
    try {
      setSaving(true);
      await accountingApi.deleteGroup(selectedGroup.group_id, { company_id: companyId });
      toast.success(`Deleted custom group "${selectedGroup.group_name}"`);
      startNewGroup('PRIMARY');
      await loadGroups();
    } catch (err) {
      toast.error(err.response?.data?.message || 'Cannot delete group');
    } finally {
      setSaving(false);
    }
  };

  // Keyboard navigation (`/` search, `Alt+C` new group, `Ctrl+S` save, `Esc` reset/blur, `↑/↓` list selection)
  useEffect(() => {
    const onKeyDown = (e) => {
      if (document.querySelector('[data-tectum-open-overlay="true"]')) return;
      const activeEl = document.activeElement;
      const inInput = activeEl && ['INPUT', 'SELECT', 'TEXTAREA'].includes(activeEl.tagName);

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        saveGroup(null, Boolean(alterImpact));
        return;
      }

      if (e.altKey && e.key.toLowerCase() === 'c') {
        e.preventDefault();
        startNewGroup('PRIMARY');
        return;
      }

      if (e.key === '/' && !inInput) {
        e.preventDefault();
        searchInputRef.current?.focus();
        return;
      }

      if (e.key === 'Escape') {
        if (inInput) {
          activeEl.blur();
          return;
        }
        if (selectedGroup) {
          e.preventDefault();
          startNewGroup('PRIMARY');
        }
        return;
      }

      if (!inInput && filteredGroups.length > 0 && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
        e.preventDefault();
        const curIdx = filteredGroups.findIndex((g) => String(g.group_id) === String(selectedGroup?.group_id));
        const nextIdx =
          e.key === 'ArrowDown'
            ? curIdx < 0 ? 0 : Math.min(filteredGroups.length - 1, curIdx + 1)
            : curIdx <= 0 ? filteredGroups.length - 1 : curIdx - 1;
        selectGroupForEdit(filteredGroups[nextIdx]);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  const childGroupCount = selectedGroupDetail?.child_groups?.length || 0;
  const directLedgerCount = selectedGroupDetail?.direct_ledgers?.length ?? selectedGroupDetail?.ledgers?.length ?? 0;

  return (
    <div className="space-y-4">
      {/* Header Bar */}
      <div className="bg-white border border-[#d6e2f0] rounded-xl p-5 shadow-2xs flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-[#eaf2fc] border border-[#bfd7f2] text-[#1d6ce0] flex items-center justify-center shrink-0">
            <FolderTree className="w-5 h-5" />
          </div>
          <div>
            <h1 className="text-xl font-bold text-[#0f2544] tracking-tight">Group Management</h1>
            <p className="text-xs text-[#5e7491] mt-0.5">
              Create primary groups and arbitrarily nested subgroups, modify existing groups in-place, and inspect parent, subgroup, and ledger links.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => loadGroups({ keepSelectionId: selectedGroup?.group_id })}
            className="px-3 py-2 bg-white border border-[#cfddef] hover:bg-[#f4f9ff] text-[#0f2544] rounded-lg text-xs font-semibold inline-flex items-center gap-1.5"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin text-[#1d6ce0]' : ''}`} />
            Refresh
          </button>
          <button
            type="button"
            onClick={() => navigate(`${routePrefix}/chart-of-accounts`)}
            className="px-3 py-2 bg-white border border-[#cfddef] hover:bg-[#f4f9ff] text-[#0f2544] rounded-lg text-xs font-semibold inline-flex items-center gap-1.5"
          >
            <Layers className="w-3.5 h-3.5 text-[#1d6ce0]" />
            Chart of Accounts
          </button>
          <button
            type="button"
            onClick={() => startNewGroup(selectedGroup?.group_id || 'PRIMARY')}
            className="px-3.5 py-2 bg-[#1d6ce0] hover:bg-[#1458c2] text-white rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 shadow-xs"
          >
            <Plus className="w-3.5 h-3.5" />
            New Group (Alt+C)
          </button>
        </div>
      </div>

      {/* Main Split Workspace: List (Left) + Unified Create/Alter & Relations (Right) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
        {/* Left: Existing Groups Tree List */}
        <div className="lg:col-span-5 bg-white border border-[#d6e2f0] rounded-xl shadow-2xs overflow-hidden flex flex-col">
          <div className="p-3.5 border-b border-[#e5eef9] bg-[#f8fbff] space-y-2.5">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                ref={searchInputRef}
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search groups, alias, or hierarchy (/)..."
                className="w-full pl-8 pr-3 py-2 bg-white border border-[#cfddef] rounded-lg text-xs text-[#0f2544] focus:outline-none focus:border-[#1d6ce0]"
              />
            </div>
            <div className="flex flex-wrap gap-1">
              {['ALL', ...NATURES].map((nat) => (
                <button
                  key={nat}
                  type="button"
                  onClick={() => setNatureFilter(nat)}
                  className={`px-2.5 py-1 rounded-md text-[11px] font-semibold border transition ${
                    natureFilter === nat
                      ? 'bg-[#e8f1fd] text-[#1d6ce0] border-[#bfd7f2]'
                      : 'bg-white text-slate-600 border-[#dce6f2] hover:bg-[#f0f7ff]'
                  }`}
                >
                  {nat}
                </button>
              ))}
            </div>
          </div>

          <div className="max-h-[680px] overflow-y-auto divide-y divide-[#edf3fa]">
            {loading && groups.length === 0 ? (
              <div className="p-10 text-center text-xs text-slate-400">Loading accounting groups...</div>
            ) : filteredGroups.length === 0 ? (
              <div className="p-10 text-center text-xs text-slate-400">No groups match this filter.</div>
            ) : (
              filteredGroups.map((g) => {
                const isSelected = String(g.group_id) === String(selectedGroup?.group_id);
                const s = summaryById.get(String(g.group_id));
                const nat = g.effective_nature || g.nature;
                return (
                  <button
                    key={g.group_id}
                    type="button"
                    onClick={() => selectGroupForEdit(g)}
                    className={`w-full text-left px-4 py-2.5 transition flex items-center justify-between gap-2 border-l-3 ${
                      isSelected
                        ? 'bg-[#e8f2ff] border-l-[#1d6ce0]'
                        : 'bg-white border-l-transparent hover:bg-[#f4f9ff]'
                    }`}
                  >
                    <div
                      className="min-w-0 flex-1"
                      style={{ paddingLeft: `${Math.min(g.treeDepth || 0, 5) * 14}px` }}
                    >
                      <div className="flex items-center gap-1.5">
                        <span className="text-xs font-semibold text-[#0f2544] truncate">{g.group_name}</span>
                        {g.is_system_group && (
                          <Shield className="w-3 h-3 text-slate-400 shrink-0" title="Predefined System Group" />
                        )}
                      </div>
                      <div className="text-[10.5px] text-slate-500 truncate">
                        {g.parent_group_name ? `Under: ${g.parent_group_name}` : 'Primary Group'}
                        {g.alias ? ` · ${g.alias}` : ''}
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <span className="text-[11px] tabular-nums text-slate-500">
                        {s?.recursive_ledger_count ?? g.total_ledgers ?? 0} led
                      </span>
                      <span className={`px-1.5 py-0.5 rounded border text-[9.5px] font-bold ${NATURE_COLORS[nat] || ''}`}>
                        {nat}
                      </span>
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </div>

        {/* Right: Single-Page Create / Modify Form + Hierarchy Relations */}
        <div className="lg:col-span-7 space-y-4">
          <form
            onSubmit={(e) => saveGroup(e, false)}
            className="bg-white border border-[#d6e2f0] rounded-xl shadow-2xs p-5 space-y-4"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-[#e5eef9]">
              <div>
                <p className="text-[10.5px] font-bold uppercase tracking-wider text-[#1d6ce0]">
                  {selectedGroup ? 'Modify Existing Group' : 'Create New Accounting Group'}
                </p>
                <h2 className="text-base font-bold text-[#0f2544]">
                  {selectedGroup ? selectedGroup.group_name : 'New Primary Group or Nested Subgroup'}
                </h2>
              </div>

              {selectedGroup && (
                <div className="flex items-center gap-2">
                  {!isPredefinedProtected && childGroupCount === 0 && directLedgerCount === 0 && (
                    <button
                      type="button"
                      onClick={handleDeleteSelected}
                      disabled={saving}
                      className="px-3 py-1.5 bg-white border border-rose-200 hover:bg-rose-50 text-rose-700 rounded-lg text-xs font-semibold inline-flex items-center gap-1"
                    >
                      <Trash2 className="w-3.5 h-3.5" /> Delete
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => startNewGroup(selectedGroup.group_id)}
                    className="px-3 py-1.5 bg-[#f0f7ff] border border-[#bfd7f2] hover:bg-[#e2effe] text-[#0b5ed7] rounded-lg text-xs font-semibold inline-flex items-center gap-1"
                  >
                    <Plus className="w-3.5 h-3.5" /> Add Subgroup Under This
                  </button>
                </div>
              )}
            </div>

            {isPredefinedProtected && (
              <div className="p-3 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-900 flex items-start gap-2">
                <Shield className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                <div>
                  <strong>Predefined Protected Group:</strong> Core system classification, nature, and parent link are protected. You may update reporting flags or add custom subgroups beneath it.
                </div>
              </div>
            )}

            {alterImpact && (
              <div className="p-3.5 rounded-lg bg-amber-50 border border-amber-300 text-xs text-amber-950 space-y-2">
                <div className="flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                  <div>
                    <p className="font-bold">Reclassification Impact Confirmation Required</p>
                    <ul className="list-disc pl-4 mt-1 space-y-0.5">
                      {(alterImpact.warnings || []).map((w, i) => (
                        <li key={i}>{w}</li>
                      ))}
                    </ul>
                    <p className="mt-1 text-[11px]">
                      Affected Descendants: <strong>{alterImpact.descendant_count || 0}</strong> · Ledgers: <strong>{alterImpact.ledger_count || 0}</strong> · Vouchers: <strong>{alterImpact.voucher_count || 0}</strong>
                    </p>
                  </div>
                </div>
                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setAlterImpact(null)}
                    className="px-3 py-1.5 bg-white border border-amber-300 rounded-lg font-semibold"
                  >
                    Cancel Move
                  </button>
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => saveGroup(null, true)}
                    className="px-3.5 py-1.5 bg-amber-700 hover:bg-amber-800 text-white rounded-lg font-semibold"
                  >
                    Confirm &amp; Apply Change
                  </button>
                </div>
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5 text-xs">
              <div>
                <label className="block font-semibold text-[#0f2544] mb-1">Group Name *</label>
                <input
                  ref={nameInputRef}
                  required
                  disabled={isPredefinedProtected}
                  type="text"
                  value={form.group_name}
                  onChange={(e) => setForm((p) => ({ ...p, group_name: e.target.value }))}
                  placeholder="e.g. Employee Advances, Regional Debtors"
                  className="w-full px-3 py-2 border border-[#cfddef] rounded-lg text-sm bg-white disabled:bg-slate-100 focus:outline-none focus:border-[#1d6ce0]"
                />
              </div>

              <div>
                <label className="block font-semibold text-[#0f2544] mb-1">Alias (Optional)</label>
                <input
                  type="text"
                  value={form.alias}
                  onChange={(e) => setForm((p) => ({ ...p, alias: e.target.value }))}
                  placeholder="Short name or alternate label"
                  className="w-full px-3 py-2 border border-[#cfddef] rounded-lg text-sm bg-white focus:outline-none focus:border-[#1d6ce0]"
                />
              </div>

              {/* Under (Parent Group) — searchable hierarchical picker */}
              <div className="sm:col-span-2 space-y-1.5">
                <label className="block font-semibold text-[#0f2544]">Under (Parent Group) *</label>
                {!isPredefinedProtected && (
                  <div className="relative">
                    <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={parentSearch}
                      onChange={(e) => setParentSearch(e.target.value)}
                      placeholder="Filter parent groups..."
                      className="w-full pl-8 pr-3 py-1.5 border border-[#dce6f2] rounded-lg text-xs bg-[#f8fbff] focus:bg-white focus:outline-none focus:border-[#1d6ce0]"
                    />
                  </div>
                )}
                <select
                  disabled={isPredefinedProtected}
                  value={form.parent_group_id}
                  onChange={(e) => setForm((p) => ({ ...p, parent_group_id: e.target.value }))}
                  className="w-full px-3 py-2 border border-[#cfddef] rounded-lg text-sm bg-white disabled:bg-slate-100 focus:outline-none focus:border-[#1d6ce0]"
                >
                  <option value="PRIMARY">♦ Primary (Root Level Group)</option>
                  {eligibleParentGroups.map((g) => (
                    <option key={g.group_id} value={g.group_id}>
                      {g.hierarchy_path || g.group_name} ({g.effective_nature || g.nature})
                    </option>
                  ))}
                </select>

                {/* Hierarchy & Inherited Classification Preview */}
                <div className="px-3 py-2 rounded-lg bg-[#f0f7ff] border border-[#bfd7f2] text-[11px] text-[#0f2544] flex flex-wrap items-center gap-x-4 gap-y-1">
                  <span>
                    Path:{' '}
                    <strong>
                      {selectedParentObj
                        ? `${selectedParentObj.hierarchy_path || selectedParentObj.group_name} → ${form.group_name || 'New Group'}`
                        : `Primary → ${form.group_name || 'New Group'}`}
                    </strong>
                  </span>
                  <span>Nature: <strong>{effectiveNature}</strong></span>
                  <span>
                    Report:{' '}
                    <strong>{['INCOME', 'EXPENSE'].includes(effectiveNature) ? 'Profit & Loss A/c' : 'Balance Sheet'}</strong>
                  </span>
                  {['INCOME', 'EXPENSE'].includes(effectiveNature) && (
                    <span>Affects Gross Profit: <strong>{effectiveAffectsGrossProfit ? 'Yes' : 'No'}</strong></span>
                  )}
                </div>
              </div>

              {/* Primary Nature Selection vs Inherited Notice */}
              {(!form.parent_group_id || form.parent_group_id === 'PRIMARY') && (
                <>
                  <div>
                    <label className="block font-semibold text-[#0f2544] mb-1">Nature of Group *</label>
                    <select
                      disabled={isPredefinedProtected}
                      value={form.nature}
                      onChange={(e) => setForm((p) => ({ ...p, nature: e.target.value }))}
                      className="w-full px-3 py-2 border border-[#cfddef] rounded-lg text-sm bg-white disabled:bg-slate-100"
                    >
                      {NATURES.map((n) => (
                        <option key={n} value={n}>{n}</option>
                      ))}
                    </select>
                  </div>
                  {['INCOME', 'EXPENSE'].includes(form.nature) && (
                    <div className="flex items-end pb-2">
                      <label className="inline-flex items-center gap-2 cursor-pointer font-medium text-[#0f2544]">
                        <input
                          type="checkbox"
                          disabled={isPredefinedProtected}
                          checked={form.affects_gross_profit}
                          onChange={(e) => setForm((p) => ({ ...p, affects_gross_profit: e.target.checked }))}
                          className="rounded border-slate-300 text-[#1d6ce0]"
                        />
                        Does it affect Gross Profits?
                      </label>
                    </div>
                  )}
                </>
              )}

              {/* Tally Group Behaviour Controls */}
              <div className="sm:col-span-2 grid grid-cols-1 sm:grid-cols-2 gap-2.5 p-3 rounded-lg bg-[#f8fbff] border border-[#dce6f2]">
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={form.is_sub_ledger}
                    onChange={(e) => setForm((p) => ({ ...p, is_sub_ledger: e.target.checked }))}
                    className="rounded border-slate-300 text-[#1d6ce0]"
                  />
                  <span>Group behaves like a sub-ledger</span>
                </label>
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={form.net_balance_reporting}
                    onChange={(e) => setForm((p) => ({ ...p, net_balance_reporting: e.target.checked }))}
                    className="rounded border-slate-300 text-[#1d6ce0]"
                  />
                  <span>Nett Debit/Credit Balances for Reporting</span>
                </label>
                {isDutiesOrNominal && (
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={form.used_for_calculation}
                      onChange={(e) => setForm((p) => ({ ...p, used_for_calculation: e.target.checked }))}
                      className="rounded border-slate-300 text-[#1d6ce0]"
                    />
                    <span>Used for Calculation (Taxes &amp; Charges)</span>
                  </label>
                )}
                {isPurchaseAllocEligible && (
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                      Method to Allocate Purchase Invoice
                    </label>
                    <select
                      value={form.purchase_allocation_method}
                      onChange={(e) => setForm((p) => ({ ...p, purchase_allocation_method: e.target.value }))}
                      className="w-full px-2.5 py-1.5 border border-[#cfddef] rounded-lg bg-white text-xs"
                    >
                      <option value="NONE">Not Applicable</option>
                      <option value="BY_QUANTITY">Appropriate by Qty</option>
                      <option value="BY_VALUE">Appropriate by Value</option>
                    </select>
                  </div>
                )}
              </div>

              {selectedGroup && (
                <div className="sm:col-span-2">
                  <label className="block font-semibold text-[#0f2544] mb-1">Audit Reason (Optional)</label>
                  <input
                    type="text"
                    value={form.reason}
                    onChange={(e) => setForm((p) => ({ ...p, reason: e.target.value }))}
                    placeholder="Reason for modifying group..."
                    className="w-full px-3 py-1.5 border border-[#cfddef] rounded-lg text-xs bg-white"
                  />
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center justify-end gap-2.5 pt-3 border-t border-[#e5eef9]">
              {selectedGroup && (
                <button
                  type="button"
                  onClick={() => startNewGroup('PRIMARY')}
                  className="px-4 py-2 bg-white border border-[#cfddef] hover:bg-slate-50 text-[#334e6f] rounded-lg text-xs font-semibold"
                >
                  Clear / Create New
                </button>
              )}
              <button
                type="submit"
                disabled={saving}
                className="px-5 py-2 bg-[#1d6ce0] hover:bg-[#1458c2] text-white rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-50"
              >
                <CheckCircle2 className="w-4 h-4" />
                {saving ? 'Saving...' : selectedGroup ? 'Accept & Update Group (Ctrl+S)' : 'Accept & Create Group (Ctrl+S)'}
              </button>
            </div>
          </form>

          {/* Hierarchy Relations Card: Parent Group, Subgroups, Associated Ledgers */}
          {selectedGroup && (
            <div className="bg-white border border-[#d6e2f0] rounded-xl shadow-2xs p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-[#e5eef9]">
                <div>
                  <h3 className="text-sm font-bold text-[#0f2544]">
                    Parent, Subgroups &amp; Associated Ledgers
                  </h3>
                  <p className="text-[11px] text-slate-500">
                    {selectedGroup.hierarchy_path || selectedGroup.group_name}
                  </p>
                </div>
                {selectedGroupDetail?.group && (
                  <div className="text-right tabular-nums text-xs">
                    <span className="text-slate-500 mr-2">Closing Balance:</span>
                    <strong className="text-[#0f2544]">
                      {formatINR(selectedGroupDetail.group.net_closing_balance)} {selectedGroupDetail.group.net_closing_type}
                    </strong>
                  </div>
                )}
              </div>

              {detailLoading ? (
                <div className="py-6 text-center text-xs text-slate-400">Loading group hierarchy &amp; ledgers...</div>
              ) : (
                <div className="space-y-4">
                  {/* Immediate Parent Link */}
                  <div className="flex items-center justify-between px-3 py-2 rounded-lg bg-[#f8fbff] border border-[#dce6f2] text-xs">
                    <span className="text-slate-600 font-medium">Parent Group:</span>
                    {selectedGroup.parent_group_id ? (
                      <button
                        type="button"
                        onClick={() => {
                          const p = groups.find((x) => String(x.group_id) === String(selectedGroup.parent_group_id));
                          if (p) selectGroupForEdit(p);
                        }}
                        className="font-semibold text-[#1d6ce0] hover:underline inline-flex items-center gap-1"
                      >
                        {selectedGroup.parent_group_name || 'Parent Group'}
                        <ChevronRight className="w-3.5 h-3.5" />
                      </button>
                    ) : (
                      <span className="font-semibold text-[#0f2544]">♦ Primary (Root Group)</span>
                    )}
                  </div>

                  {/* Child Subgroups */}
                  <div>
                    <h4 className="text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1.5">
                      Immediate Subgroups ({childGroupCount})
                    </h4>
                    {childGroupCount === 0 ? (
                      <div className="text-xs text-slate-400 px-3 py-2 border border-dashed border-[#dce6f2] rounded-lg">
                        No direct child subgroups under {selectedGroup.group_name}.
                      </div>
                    ) : (
                      <div className="border border-[#dce6f2] rounded-lg divide-y divide-[#edf3fa]">
                        {selectedGroupDetail.child_groups.map((cg) => (
                          <button
                            key={cg.group_id}
                            type="button"
                            onClick={() => selectGroupForEdit(groups.find((x) => x.group_id === cg.group_id) || cg)}
                            className="w-full px-3 py-2 flex items-center justify-between text-xs hover:bg-[#f4f9ff] transition"
                          >
                            <span className="font-semibold text-[#1d6ce0] flex items-center gap-1.5">
                              <FolderTree className="w-3.5 h-3.5" />
                              {cg.group_name}
                            </span>
                            <span className="tabular-nums text-[#0f2544] font-medium">
                              {formatINR(cg.net_closing_balance)} {cg.net_closing_type}
                            </span>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Direct Associated Ledgers */}
                  <div>
                    <div className="flex items-center justify-between mb-1.5">
                      <h4 className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                        Direct Ledgers Assigned Here ({directLedgerCount})
                      </h4>
                      <button
                        type="button"
                        onClick={() => navigate(`${routePrefix}/ledger-management?action=create&groupId=${selectedGroup.group_id}`)}
                        className="text-[11px] font-semibold text-[#1d6ce0] hover:underline inline-flex items-center gap-1"
                      >
                        <Wallet className="w-3 h-3" /> Create Ledger in This Group
                      </button>
                    </div>
                    {directLedgerCount === 0 ? (
                      <div className="text-xs text-slate-400 px-3 py-2 border border-dashed border-[#dce6f2] rounded-lg">
                        No ledgers directly assigned to {selectedGroup.group_name}.
                      </div>
                    ) : (
                      <div className="border border-[#dce6f2] rounded-lg overflow-x-auto max-h-60">
                        <table className="w-full text-xs text-left">
                          <thead className="bg-[#f0f6fe] border-b border-[#dce6f2] text-[#0f2544] font-semibold">
                            <tr>
                              <th className="py-2 px-3">Ledger Name</th>
                              <th className="py-2 px-3 text-right">Opening</th>
                              <th className="py-2 px-3 text-right">Closing</th>
                              <th className="py-2 px-3 text-right">Action</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-[#edf3fa]">
                            {(selectedGroupDetail.direct_ledgers || selectedGroupDetail.ledgers || []).map((l) => (
                              <tr key={l.ledger_id} className="hover:bg-[#f8fbff]">
                                <td className="py-2 px-3 font-medium text-[#0f2544]">{l.ledger_name}</td>
                                <td className="py-2 px-3 text-right tabular-nums text-slate-500">
                                  {formatINR(l.opening_balance)} {l.opening_balance_type}
                                </td>
                                <td className="py-2 px-3 text-right tabular-nums font-semibold text-[#0f2544]">
                                  {formatINR(l.closing_balance)} {l.closing_balance_type}
                                </td>
                                <td className="py-2 px-3 text-right">
                                  <button
                                    type="button"
                                    onClick={() => navigate(`${routePrefix}/ledger-management?ledgerId=${l.ledger_id}`)}
                                    className="text-[#1d6ce0] hover:underline font-semibold inline-flex items-center gap-0.5"
                                  >
                                    Edit <ArrowUpRight className="w-3 h-3" />
                                  </button>
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
