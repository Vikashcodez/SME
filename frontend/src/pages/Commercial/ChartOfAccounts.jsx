import { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { accounting as accountingApi } from '../../services/api';
import toast from 'react-hot-toast';
import {
  BookOpen,
  FolderTree,
  Plus,
  Search,
  Eye,
  ChevronRight,
  ChevronDown,
  X,
  FileText,
  Edit2,
  Trash2,
  Layers,
  Shield,
  AlertTriangle,
  Calendar,
  ArrowUpRight,
  ArrowDownLeft
} from 'lucide-react';
import LedgerFormFields from '../../components/accounting/LedgerFormFields';
import {
  createEmptyLedgerForm,
  mapLedgerToForm,
  buildLedgerPayload
} from '../../components/accounting/ledgerFormHelpers';

const NATURE_COLORS = {
  ASSET: 'text-blue-600 bg-blue-50 border-blue-200',
  LIABILITY: 'text-amber-600 bg-amber-50 border-amber-200',
  EQUITY: 'text-purple-600 bg-purple-50 border-purple-200',
  INCOME: 'text-emerald-600 bg-emerald-50 border-emerald-200',
  EXPENSE: 'text-rose-600 bg-rose-50 border-rose-200'
};

const NATURE_LABELS = {
  ASSET: 'Assets',
  LIABILITY: 'Liabilities',
  INCOME: 'Income',
  EXPENSE: 'Expenses'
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

const VOUCHER_TYPE_COLORS = {
  PAYMENT: 'bg-rose-50 text-rose-700 border-rose-200',
  RECEIPT: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  CONTRA: 'bg-indigo-50 text-indigo-700 border-indigo-200',
  JOURNAL: 'bg-amber-50 text-amber-700 border-amber-200',
  SALES: 'bg-cyan-50 text-cyan-700 border-cyan-200',
  PURCHASE: 'bg-orange-50 text-orange-700 border-orange-200'
};

const formatINR = (val) =>
  `₹${parseFloat(val || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const ChartOfAccounts = () => {
  const { user } = useAuth();
  const companyId = user?.company_id;
  const [searchParams, setSearchParams] = useSearchParams();
  const searchInputRef = useRef(null);
  const coaListRef = useRef(null);

  const [data, setData] = useState({ groups: [], ledgers: [] });
  const [groupSummaryRows, setGroupSummaryRows] = useState([]);
  const [loading, setLoading] = useState(false);
  const [search, setSearch] = useState('');
  const [selectedNature, setSelectedNature] = useState('ALL');
  const [selectedGroupFilter, setSelectedGroupFilter] = useState('ALL');
  const [viewMode, setViewMode] = useState(() => {
    const tabParam = searchParams.get('tab');
    return tabParam === 'summary' || tabParam === 'groups' ? 'summary' : 'hierarchy';
  });
  const [expandedGroups, setExpandedGroups] = useState({});
  const [selectedRowIdx, setSelectedRowIdx] = useState(0);

  // Ledger Statement & Original Voucher Modal
  const [statementModal, setStatementModal] = useState(null);
  const [statementData, setStatementData] = useState(null);
  const [statementLoading, setStatementLoading] = useState(false);
  const [selectedVoucher, setSelectedVoucher] = useState(null);
  const [voucherLoading, setVoucherLoading] = useState(false);

  // New Ledger Modal
  const [isNewLedgerOpen, setIsNewLedgerOpen] = useState(false);
  const [ledgerForm, setLedgerForm] = useState(createEmptyLedgerForm());
  const [savingLedger, setSavingLedger] = useState(false);

  // Edit Ledger Modal
  const [editingLedger, setEditingLedger] = useState(null);
  const [editLedgerForm, setEditLedgerForm] = useState(createEmptyLedgerForm());
  const [ledgerAlterWarning, setLedgerAlterWarning] = useState(null);
  const [confirmLedgerImpact, setConfirmLedgerImpact] = useState(false);
  const [savingEditLedger, setSavingEditLedger] = useState(false);

  // Group Master: Create / Alter Modal
  const [groupModalMode, setGroupModalMode] = useState(null); // null | 'create' | 'alter'
  const [editingGroup, setEditingGroup] = useState(null);
  const [groupForm, setGroupForm] = useState(emptyGroupForm);
  const [savingGroup, setSavingGroup] = useState(false);
  const [alterImpact, setAlterImpact] = useState(null);

  // Group Master: Display & Summary Drill-down Modal
  const [displayGroupModal, setDisplayGroupModal] = useState(null);
  const [displayGroupLoading, setDisplayGroupLoading] = useState(false);

  // Multi-Group Create / Alter Modal
  const [multiGroupOpen, setMultiGroupOpen] = useState(false);
  const [multiGroupTab, setMultiGroupTab] = useState('create'); // 'create' | 'alter'
  const [multiUnderId, setMultiUnderId] = useState('PRIMARY');
  const [multiCreateRows, setMultiCreateRows] = useState([
    { group_name: '', alias: '', parent_group_id: 'PRIMARY', nature: 'ASSET', affects_gross_profit: false, is_sub_ledger: false, net_balance_reporting: false }
  ]);
  const [multiAlterRows, setMultiAlterRows] = useState([]);
  const [savingMultiGroup, setSavingMultiGroup] = useState(false);

  const fetchCoA = useCallback(async ({ showLoader = true } = {}) => {
    if (!companyId) return;
    try {
      if (showLoader) setLoading(true);
      const [coaRes, grpRes, summaryRes] = await Promise.all([
        accountingApi.getChartOfAccounts({ company_id: companyId }),
        accountingApi.getGroups({ company_id: companyId }),
        accountingApi.getGroupSummary({ company_id: companyId })
      ]);
      const hierarchicalGroups = grpRes.data?.data || coaRes.data?.data?.groups || [];
      const ledgers = coaRes.data?.data?.ledgers || [];
      const summaries = summaryRes.data?.data || [];

      setData({ groups: hierarchicalGroups, ledgers });
      setGroupSummaryRows(Array.isArray(summaries) ? summaries : []);

      setExpandedGroups((prev) => {
        const exp = { ...prev };
        hierarchicalGroups.forEach((g) => {
          if (exp[g.group_id] === undefined) {
            exp[g.group_id] = true;
          }
        });
        return exp;
      });
    } catch (err) {
      console.error(err);
      toast.error('Failed to load Chart of Accounts');
    } finally {
      setLoading(false);
    }
  }, [companyId]);

  useEffect(() => {
    let active = true;
    if (!companyId) return undefined;
    Promise.all([
      accountingApi.getChartOfAccounts({ company_id: companyId }),
      accountingApi.getGroups({ company_id: companyId }),
      accountingApi.getGroupSummary({ company_id: companyId })
    ])
      .then(([coaRes, grpRes, summaryRes]) => {
        if (!active) return;
        const hierarchicalGroups = grpRes.data?.data || coaRes.data?.data?.groups || [];
        const ledgers = coaRes.data?.data?.ledgers || [];
        const summaries = summaryRes.data?.data || [];
        setData({ groups: hierarchicalGroups, ledgers });
        setGroupSummaryRows(Array.isArray(summaries) ? summaries : []);
        setExpandedGroups((prev) => {
          const exp = { ...prev };
          hierarchicalGroups.forEach((g) => {
            if (exp[g.group_id] === undefined) exp[g.group_id] = true;
          });
          return exp;
        });
      })
      .catch((err) => {
        if (!active) return;
        console.error(err);
        toast.error('Failed to load Chart of Accounts');
      });
    return () => {
      active = false;
    };
  }, [companyId]);

  const toggleGroup = (groupId) => {
    setExpandedGroups((prev) => ({ ...prev, [groupId]: !prev[groupId] }));
  };

  const openStatement = async (ledger) => {
    setStatementModal(ledger);
    try {
      setStatementLoading(true);
      const res = await accountingApi.getLedgerStatement(ledger.ledger_id);
      setStatementData(res.data.data);
    } catch (err) {
      console.error(err);
      toast.error('Failed to load ledger transactions');
    } finally {
      setStatementLoading(false);
    }
  };

  const openVoucherDetail = async (voucherId) => {
    if (!voucherId) return;
    try {
      setVoucherLoading(true);
      const res = await accountingApi.getVoucherById(voucherId);
      setSelectedVoucher(res.data?.data || null);
    } catch (err) {
      console.error(err);
      toast.error(err.response?.data?.message || 'Unable to load original voucher details');
    } finally {
      setVoucherLoading(false);
    }
  };

  const openDisplayGroup = async (groupId) => {
    if (!groupId) return;
    try {
      setDisplayGroupLoading(true);
      setDisplayGroupModal({ loading: true });
      const res = await accountingApi.getGroupById(groupId, { company_id: companyId });
      setDisplayGroupModal(res.data?.data || null);
    } catch (err) {
      console.error(err);
      setDisplayGroupModal(null);
      toast.error(err.response?.data?.message || 'Failed to load group summary');
    } finally {
      setDisplayGroupLoading(false);
    }
  };

  const openCreateGroupModal = (defaultParentId = 'PRIMARY') => {
    setGroupModalMode('create');
    setEditingGroup(null);
    setAlterImpact(null);
    setGroupForm({
      ...emptyGroupForm,
      parent_group_id: defaultParentId ? String(defaultParentId) : 'PRIMARY'
    });
  };

  const openAlterGroupModal = (group) => {
    setGroupModalMode('alter');
    setEditingGroup(group);
    setAlterImpact(null);
    setGroupForm({
      group_name: group.group_name || '',
      alias: group.alias || '',
      parent_group_id: group.parent_group_id ? String(group.parent_group_id) : 'PRIMARY',
      nature: group.effective_nature || group.nature || 'ASSET',
      affects_gross_profit: Boolean(group.effective_affects_gross_profit ?? group.affects_gross_profit),
      is_sub_ledger: Boolean(group.is_sub_ledger),
      net_balance_reporting: Boolean(group.net_balance_reporting),
      used_for_calculation: Boolean(group.used_for_calculation),
      purchase_allocation_method: group.purchase_allocation_method || 'NONE',
      reason: ''
    });
  };

  const selectedParentObj = useMemo(() => {
    if (!groupForm.parent_group_id || groupForm.parent_group_id === 'PRIMARY') return null;
    return data.groups.find((g) => String(g.group_id) === String(groupForm.parent_group_id)) || null;
  }, [data.groups, groupForm.parent_group_id]);

  const effectiveModalNature = useMemo(() => {
    if (selectedParentObj) return selectedParentObj.effective_nature || selectedParentObj.nature;
    return groupForm.nature || 'ASSET';
  }, [selectedParentObj, groupForm.nature]);

  const isDutiesOrExpenseOrIncome = useMemo(() => {
    if (['INCOME', 'EXPENSE'].includes(effectiveModalNature)) return true;
    const roles = selectedParentObj?.predefined_ancestor_codes || [];
    return roles.includes('DUTIES_TAXES');
  }, [effectiveModalNature, selectedParentObj]);

  const isPurchaseAllocEligible = useMemo(() => {
    if (effectiveModalNature === 'EXPENSE') return true;
    const roles = selectedParentObj?.predefined_ancestor_codes || [];
    return roles.includes('DUTIES_TAXES');
  }, [effectiveModalNature, selectedParentObj]);

  const isPredefinedEditing = Boolean(editingGroup && (editingGroup.is_system_group || editingGroup.is_system_protected));

  const handleSubmitGroup = async (e, confirmImpact = false) => {
    if (e) e.preventDefault();
    if (!groupForm.group_name.trim()) {
      toast.error('Group Name is required');
      return;
    }

    const isPrimary = !groupForm.parent_group_id || groupForm.parent_group_id === 'PRIMARY';
    const payload = {
      company_id: companyId,
      group_name: groupForm.group_name.trim(),
      alias: groupForm.alias.trim() || null,
      parent_group_id: isPrimary ? null : groupForm.parent_group_id,
      ...(isPrimary ? { nature: groupForm.nature, affects_gross_profit: Boolean(groupForm.affects_gross_profit) } : {}),
      is_sub_ledger: Boolean(groupForm.is_sub_ledger),
      net_balance_reporting: Boolean(groupForm.net_balance_reporting),
      used_for_calculation: isDutiesOrExpenseOrIncome ? Boolean(groupForm.used_for_calculation) : false,
      purchase_allocation_method: isPurchaseAllocEligible ? groupForm.purchase_allocation_method : 'NONE',
      reason: groupForm.reason?.trim() || undefined,
      ...(confirmImpact ? { confirm_impact: true } : {})
    };

    try {
      setSavingGroup(true);
      if (groupModalMode === 'create') {
        await accountingApi.createGroup(payload);
        toast.success(`Accounting group "${payload.group_name}" created successfully`);
      } else if (groupModalMode === 'alter' && editingGroup) {
        await accountingApi.updateGroup(editingGroup.group_id, payload);
        toast.success(`Accounting group "${payload.group_name}" updated successfully`);
      }
      setGroupModalMode(null);
      setEditingGroup(null);
      setAlterImpact(null);
      await fetchCoA();
      if (displayGroupModal?.group?.group_id && editingGroup?.group_id === displayGroupModal.group.group_id) {
        openDisplayGroup(editingGroup.group_id);
      }
    } catch (err) {
      if (err.response?.status === 409 && err.response?.data?.requires_confirmation && err.response?.data?.impact) {
        setAlterImpact(err.response.data.impact);
        toast('Review reclassification impact below and click Confirm to apply.', { icon: '⚠️' });
      } else {
        toast.error(err.response?.data?.message || 'Unable to save accounting group');
      }
    } finally {
      setSavingGroup(false);
    }
  };

  const handleDeleteGroup = async (group) => {
    if (!group) return;
    if (group.is_system_group || group.is_system_protected) {
      toast.error('Predefined system groups cannot be deleted.');
      return;
    }
    if (!window.confirm(`Delete custom accounting group "${group.group_name}"?`)) return;
    try {
      await accountingApi.deleteGroup(group.group_id, { company_id: companyId });
      toast.success(`Group "${group.group_name}" deleted`);
      if (displayGroupModal?.group?.group_id === group.group_id) {
        setDisplayGroupModal(null);
      }
      await fetchCoA();
    } catch (err) {
      toast.error(err.response?.data?.message || 'Cannot delete accounting group');
    }
  };

  const openMultiGroupModal = (tab = 'create') => {
    setMultiGroupTab(tab);
    setMultiUnderId('PRIMARY');
    setMultiCreateRows([
      { group_name: '', alias: '', parent_group_id: 'PRIMARY', nature: 'ASSET', affects_gross_profit: false, is_sub_ledger: false, net_balance_reporting: false }
    ]);
    const editableCustomGroups = data.groups
      .filter((g) => !g.is_system_group && !g.is_system_protected)
      .map((g) => ({
        group_id: g.group_id,
        group_name: g.group_name,
        alias: g.alias || '',
        parent_group_id: g.parent_group_id ? String(g.parent_group_id) : 'PRIMARY',
        nature: g.effective_nature || g.nature || 'ASSET',
        affects_gross_profit: Boolean(g.effective_affects_gross_profit ?? g.affects_gross_profit),
        is_sub_ledger: Boolean(g.is_sub_ledger),
        net_balance_reporting: Boolean(g.net_balance_reporting)
      }));
    setMultiAlterRows(editableCustomGroups);
    setMultiGroupOpen(true);
  };

  const handleMultiGroupSave = async (e) => {
    e.preventDefault();
    try {
      setSavingMultiGroup(true);
      if (multiGroupTab === 'create') {
        const cleanItems = multiCreateRows
          .filter((r) => r.group_name.trim() !== '')
          .map((r) => {
            const effectiveParent = multiUnderId !== 'MIXED' ? multiUnderId : r.parent_group_id;
            const isPrimary = !effectiveParent || effectiveParent === 'PRIMARY';
            return {
              group_name: r.group_name.trim(),
              alias: r.alias?.trim() || null,
              parent_group_id: isPrimary ? null : effectiveParent,
              ...(isPrimary ? { nature: r.nature, affects_gross_profit: Boolean(r.affects_gross_profit) } : {}),
              is_sub_ledger: Boolean(r.is_sub_ledger),
              net_balance_reporting: Boolean(r.net_balance_reporting)
            };
          });
        if (cleanItems.length === 0) {
          toast.error('Enter at least one Group Name');
          return;
        }
        await accountingApi.bulkCreateGroups({ company_id: companyId, items: cleanItems });
        toast.success(`${cleanItems.length} group(s) created`);
      } else {
        if (multiAlterRows.length === 0) {
          toast.error('No custom groups available to alter');
          return;
        }
        const items = multiAlterRows.map((r) => {
          const isPrimary = !r.parent_group_id || r.parent_group_id === 'PRIMARY';
          return {
            group_id: r.group_id,
            group_name: r.group_name.trim(),
            alias: r.alias?.trim() || null,
            parent_group_id: isPrimary ? null : r.parent_group_id,
            ...(isPrimary ? { nature: r.nature, affects_gross_profit: Boolean(r.affects_gross_profit) } : {}),
            is_sub_ledger: Boolean(r.is_sub_ledger),
            net_balance_reporting: Boolean(r.net_balance_reporting)
          };
        });
        await accountingApi.bulkUpdateGroups({ company_id: companyId, items, confirm_impact: true });
        toast.success(`${items.length} group(s) updated`);
      }
      setMultiGroupOpen(false);
      await fetchCoA();
    } catch (err) {
      toast.error(err.response?.data?.message || 'Multi-group operation failed');
    } finally {
      setSavingMultiGroup(false);
    }
  };

  const handleCreateLedger = async (e) => {
    e.preventDefault();
    if (!ledgerForm.group_id || !ledgerForm.ledger_name) {
      toast.error('Group and Ledger Name are required');
      return;
    }
    try {
      setSavingLedger(true);
      await accountingApi.createLedger(buildLedgerPayload(ledgerForm, companyId, false));
      toast.success('Ledger created successfully!');
      setIsNewLedgerOpen(false);
      setLedgerForm(createEmptyLedgerForm());
      fetchCoA();
    } catch (err) {
      console.error(err);
      toast.error(err.response?.data?.message || 'Error creating ledger');
    } finally {
      setSavingLedger(false);
    }
  };

  const openEditModal = (ledger) => {
    setEditingLedger(ledger);
    setLedgerAlterWarning(null);
    setConfirmLedgerImpact(false);
    setEditLedgerForm(mapLedgerToForm(ledger));
  };

  const handleUpdateLedger = async (e) => {
    e.preventDefault();
    const isReserved = Boolean(editingLedger?.is_reserved_system_account) || editingLedger?.system_role === 'PROFIT_AND_LOSS';
    if ((!isReserved && !editLedgerForm.group_id) || !editLedgerForm.ledger_name?.trim()) {
      toast.error('Group and Ledger Name are required');
      return;
    }
    try {
      setSavingEditLedger(true);
      await accountingApi.updateLedger(
        editingLedger.ledger_id,
        buildLedgerPayload(editLedgerForm, companyId, confirmLedgerImpact)
      );
      toast.success(`Ledger "${editLedgerForm.ledger_name}" updated successfully!`);
      const updatedLedgerId = editingLedger.ledger_id;
      setEditingLedger(null);
      setLedgerAlterWarning(null);
      setConfirmLedgerImpact(false);
      await fetchCoA();
      if (statementModal && statementModal.ledger_id === updatedLedgerId) {
        setStatementModal((prev) => ({
          ...prev,
          ...editLedgerForm,
          ledger_name: editLedgerForm.ledger_name.trim(),
          ledger_code: editLedgerForm.ledger_code ? editLedgerForm.ledger_code.trim().toUpperCase() : ''
        }));
      }
      if (displayGroupModal?.group?.group_id) {
        openDisplayGroup(displayGroupModal.group.group_id);
      }
    } catch (err) {
      console.error(err);
      if (err.response?.status === 409 && err.response?.data?.requires_confirmation) {
        setLedgerAlterWarning(err.response.data.data);
        toast.error('Review accounting reclassification impact and confirm to proceed.');
      } else {
        toast.error(err.response?.data?.message || 'Error updating ledger');
      }
    } finally {
      setSavingEditLedger(false);
    }
  };

  const summaryByGroupId = useMemo(() => {
    const map = {};
    groupSummaryRows.forEach((s) => {
      map[s.group_id] = s;
    });
    return map;
  }, [groupSummaryRows]);

  const ledgersByGroup = useMemo(() => {
    const map = {};
    data.ledgers.forEach((l) => {
      const key = l.group_id || 'PRIMARY';
      if (!map[key]) map[key] = [];
      map[key].push(l);
    });
    return map;
  }, [data.ledgers]);

  const filteredGroups = useMemo(() => {
    const q = search.trim().toLowerCase();
    return data.groups.filter((g) => {
      const effNature = g.effective_nature || g.nature;
      const matchNature = selectedNature === 'ALL' || effNature === selectedNature || g.nature === selectedNature;
      const matchGroupFilter =
        selectedGroupFilter === 'ALL' ||
        String(g.group_id) === String(selectedGroupFilter) ||
        (g.ancestor_ids || []).map(String).includes(String(selectedGroupFilter));
      const matchSearch = !q
        ? true
        : g.group_name?.toLowerCase().includes(q) ||
          g.alias?.toLowerCase().includes(q) ||
          g.group_code?.toLowerCase().includes(q) ||
          g.system_group_code?.toLowerCase().includes(q) ||
          (ledgersByGroup[g.group_id] || []).some((l) => l.ledger_name?.toLowerCase().includes(q));
      return matchNature && matchGroupFilter && matchSearch;
    });
  }, [data.groups, selectedNature, selectedGroupFilter, search, ledgersByGroup]);

  const filteredSummaries = useMemo(() => {
    const q = search.trim().toLowerCase();
    return groupSummaryRows.filter((g) => {
      const effNature = g.effective_nature || g.nature;
      const matchNature = selectedNature === 'ALL' || effNature === selectedNature || g.nature === selectedNature;
      const matchGroupFilter =
        selectedGroupFilter === 'ALL' ||
        String(g.group_id) === String(selectedGroupFilter) ||
        (g.ancestor_ids || []).map(String).includes(String(selectedGroupFilter));
      const matchSearch = !q
        ? true
        : g.group_name?.toLowerCase().includes(q) ||
          g.alias?.toLowerCase().includes(q) ||
          g.hierarchy_path?.toLowerCase().includes(q) ||
          g.system_group_code?.toLowerCase().includes(q);
      return matchNature && matchGroupFilter && matchSearch;
    });
  }, [groupSummaryRows, selectedNature, selectedGroupFilter, search]);

  const reservedPrimaryLedgers = useMemo(() => {
    if (selectedGroupFilter !== 'ALL') return [];
    const q = search.trim().toLowerCase();
    return (ledgersByGroup.PRIMARY || []).filter((l) => {
      const effNature = l.effective_nature || l.nature;
      const matchNature = selectedNature === 'ALL' || effNature === selectedNature;
      const matchSearch = !q || l.ledger_name?.toLowerCase().includes(q) || l.ledger_code?.toLowerCase().includes(q);
      return matchNature && matchSearch;
    });
  }, [ledgersByGroup, selectedGroupFilter, selectedNature, search]);

  const selectableRows = useMemo(() => {
    if (viewMode === 'summary') {
      return filteredSummaries.map((g) => ({
        rowKey: `sum-${g.group_id}`,
        kind: 'summary-group',
        group: g
      }));
    }
    const items = [];
    filteredGroups.forEach((group) => {
      items.push({ rowKey: `grp-${group.group_id}`, kind: 'group', group });
      if (expandedGroups[group.group_id]) {
        const direct = ledgersByGroup[group.group_id] || [];
        direct.forEach((ledger) => {
          items.push({ rowKey: `led-${ledger.ledger_id}`, kind: 'ledger', ledger, group });
        });
      }
    });
    reservedPrimaryLedgers.forEach((ledger) => {
      items.push({ rowKey: `led-${ledger.ledger_id}`, kind: 'ledger', ledger, group: null });
    });
    return items;
  }, [viewMode, filteredSummaries, filteredGroups, expandedGroups, ledgersByGroup, reservedPrimaryLedgers]);

  const activeRowIndex = useMemo(() => {
    if (selectableRows.length === 0) return 0;
    return Math.min(Math.max(selectedRowIdx, 0), selectableRows.length - 1);
  }, [selectedRowIdx, selectableRows.length]);

  const rowIndexMap = useMemo(() => {
    const map = new Map();
    selectableRows.forEach((r, idx) => map.set(r.rowKey, idx));
    return map;
  }, [selectableRows]);

  // URL parameter integration (?action=create-group|multi-group|create-ledger, ?tab=summary|groups|hierarchy)
  useEffect(() => {
    const actionParam = searchParams.get('action');
    const tabParam = searchParams.get('tab');
    if (!actionParam && !tabParam) return undefined;

    const timer = setTimeout(() => {
      if (tabParam === 'summary' || tabParam === 'groups') {
        setViewMode('summary');
      } else if (tabParam === 'hierarchy') {
        setViewMode('hierarchy');
      }
      if (actionParam === 'create-group') {
        setGroupModalMode('create');
        setEditingGroup(null);
        setAlterImpact(null);
        setGroupForm({ ...emptyGroupForm, parent_group_id: 'PRIMARY' });
      } else if (actionParam === 'multi-group') {
        setMultiGroupTab('create');
        setMultiUnderId('PRIMARY');
        setMultiCreateRows([
          { group_name: '', alias: '', parent_group_id: 'PRIMARY', nature: 'ASSET', affects_gross_profit: false, is_sub_ledger: false, net_balance_reporting: false }
        ]);
        setMultiGroupOpen(true);
      } else if (actionParam === 'create-ledger') {
        setIsNewLedgerOpen(true);
      }
      if (actionParam) {
        const next = new URLSearchParams(searchParams);
        next.delete('action');
        setSearchParams(next, { replace: true });
      }
    }, 0);
    return () => clearTimeout(timer);
  }, [searchParams, setSearchParams]);

  // Keep active row scrolled smoothly into view
  useEffect(() => {
    const activeEl = coaListRef.current?.querySelector('[data-coa-active="true"]');
    if (activeEl) {
      activeEl.scrollIntoView({ block: 'nearest' });
    }
  }, [activeRowIndex]);

  // Tally-style keyboard navigation & shortcuts
  useEffect(() => {
    const handleKeyDown = (e) => {
      const target = e.target;
      const inInput = Boolean(
        target?.closest?.('input, textarea, select') || target?.isContentEditable
      );

      if (e.key === 'Escape') {
        if (selectedVoucher) {
          e.preventDefault();
          setSelectedVoucher(null);
          return;
        }
        if (statementModal) {
          e.preventDefault();
          setStatementModal(null);
          return;
        }
        if (displayGroupModal) {
          e.preventDefault();
          setDisplayGroupModal(null);
          return;
        }
        if (groupModalMode) {
          e.preventDefault();
          setGroupModalMode(null);
          setAlterImpact(null);
          return;
        }
        if (multiGroupOpen) {
          e.preventDefault();
          setMultiGroupOpen(false);
          return;
        }
        if (isNewLedgerOpen) {
          e.preventDefault();
          setIsNewLedgerOpen(false);
          return;
        }
        if (editingLedger) {
          e.preventDefault();
          setEditingLedger(null);
          return;
        }
        if (inInput && target === searchInputRef.current) {
          setSearch('');
          target.blur();
          return;
        }
      }

      const anyModalOpen = Boolean(
        selectedVoucher ||
          statementModal ||
          displayGroupModal ||
          groupModalMode ||
          multiGroupOpen ||
          isNewLedgerOpen ||
          editingLedger ||
          document.querySelector('[data-tectum-open-overlay="true"]')
      );
      if (anyModalOpen) return;

      if (e.altKey && (e.key.toLowerCase() === 'c' || e.key.toLowerCase() === 'g')) {
        e.preventDefault();
        const currentRow = selectableRows[activeRowIndex];
        openCreateGroupModal(currentRow?.group?.group_id || 'PRIMARY');
        return;
      }

      if (e.altKey && e.key.toLowerCase() === 'l') {
        e.preventDefault();
        const currentRow = selectableRows[activeRowIndex];
        if (currentRow?.group?.group_id) {
          setLedgerForm((prev) => ({ ...prev, group_id: String(currentRow.group.group_id) }));
        }
        setIsNewLedgerOpen(true);
        return;
      }

      if (inInput) return;

      if (e.key === '/') {
        e.preventDefault();
        searchInputRef.current?.focus();
        return;
      }

      if (e.key === 'ArrowDown' && selectableRows.length > 0) {
        e.preventDefault();
        setSelectedRowIdx((prev) => Math.min(selectableRows.length - 1, prev + 1));
        return;
      }

      if (e.key === 'ArrowUp' && selectableRows.length > 0) {
        e.preventDefault();
        setSelectedRowIdx((prev) => Math.max(0, prev - 1));
        return;
      }

      const currentRow = selectableRows[activeRowIndex];
      if (!currentRow) return;

      if (e.key === 'ArrowRight' && currentRow.kind === 'group') {
        e.preventDefault();
        setExpandedGroups((prev) => ({ ...prev, [currentRow.group.group_id]: true }));
        return;
      }

      if (e.key === 'ArrowLeft' && currentRow.kind === 'group') {
        e.preventDefault();
        setExpandedGroups((prev) => ({ ...prev, [currentRow.group.group_id]: false }));
        return;
      }

      if (e.key === 'Enter') {
        e.preventDefault();
        if (currentRow.kind === 'summary-group') {
          openDisplayGroup(currentRow.group.group_id);
        } else if (currentRow.kind === 'group') {
          openDisplayGroup(currentRow.group.group_id);
        } else if (currentRow.kind === 'ledger') {
          openStatement(currentRow.ledger);
        }
        return;
      }

      if (e.key.toLowerCase() === 'a' && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        if (currentRow.kind === 'ledger') {
          openEditModal(currentRow.ledger);
        } else if (currentRow.group) {
          openAlterGroupModal(currentRow.group);
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  });

  const totals = useMemo(() => {
    const totalLedgers = data.ledgers.length;
    const totalGroups = data.groups.length;
    const predefinedCount = data.groups.filter((g) => g.is_system_group).length;
    const customCount = totalGroups - predefinedCount;
    const assetBal = data.ledgers.reduce((acc, l) => {
      const balance = parseFloat(l.current_balance || 0);
      const isInputTax = String(l.ledger_code || '').startsWith('LED-TAX-IN-');
      if (l.nature === 'ASSET' || isInputTax) return acc + balance;
      return acc;
    }, 0);
    const liabBal = data.ledgers.reduce((acc, l) => {
      const balance = parseFloat(l.current_balance || 0);
      const isInputTax = String(l.ledger_code || '').startsWith('LED-TAX-IN-');
      if (l.nature === 'LIABILITY' && !isInputTax) return acc + (l.current_balance_type === 'CR' ? balance : 0);
      return acc;
    }, 0);
    const expBal = data.ledgers.reduce((acc, l) => {
      const balance = parseFloat(l.current_balance || 0);
      if (l.nature === 'EXPENSE') return acc + balance;
      return acc;
    }, 0);
    return { totalLedgers, totalGroups, predefinedCount, customCount, assetBal, liabBal, expBal };
  }, [data]);

  const summaryGrandTotals = useMemo(() => {
    // Sum primary groups only so child subgroup totals are never double-counted
    const rootSummary = filteredSummaries.filter((g) => g.parent_group_id === null);
    return rootSummary.reduce(
      (acc, r) => ({
        debit: acc.debit + (parseFloat(r.closing_debit) || 0),
        credit: acc.credit + (parseFloat(r.closing_credit) || 0)
      }),
      { debit: 0, credit: 0 }
    );
  }, [filteredSummaries]);

  return (
    <div className="p-6 max-w-7xl mx-auto space-y-6">
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 bg-white p-6 rounded-2xl border border-slate-200/80 shadow-sm">
        <div>
          <div className="flex items-center gap-2">
            <span className="p-2 bg-indigo-50 text-indigo-600 rounded-xl">
              <BookOpen className="w-6 h-6" />
            </span>
            <h1 className="text-2xl font-bold text-slate-900">Chart of Accounts, Groups & Ledgers</h1>
          </div>
          <p className="text-sm text-slate-500 mt-1">
            Tally-style recursive accounting hierarchy with 28 predefined groups, custom subgroups, Group Summary, and ledger statements.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => openCreateGroupModal('PRIMARY')}
            className="inline-flex items-center justify-center gap-2 px-4 py-2.5 bg-white hover:bg-slate-50 text-slate-800 border border-slate-300 font-medium text-sm rounded-xl transition shadow-xs"
          >
            <FolderTree className="w-4 h-4 text-[#1d6ce0]" />
            Create Group
          </button>
          <button
            type="button"
            onClick={() => openMultiGroupModal('create')}
            className="inline-flex items-center justify-center gap-2 px-4 py-2.5 bg-white hover:bg-slate-50 text-slate-800 border border-slate-300 font-medium text-sm rounded-xl transition shadow-xs"
          >
            <Layers className="w-4 h-4 text-[#1d6ce0]" />
            Multi-Group
          </button>
          <button
            type="button"
            onClick={() => setIsNewLedgerOpen(true)}
            className="inline-flex items-center justify-center gap-2 px-5 py-2.5 bg-indigo-600 hover:bg-indigo-700 text-white font-medium text-sm rounded-xl transition shadow-sm"
          >
            <Plus className="w-4 h-4" />
            Create New Ledger
          </button>
        </div>
      </div>

      {/* KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
        <div className="bg-white p-5 rounded-2xl border border-slate-200/80 shadow-sm">
          <p className="text-xs font-medium text-slate-500 uppercase tracking-wider">Accounting Groups</p>
          <h3 className="text-2xl font-bold text-slate-900 mt-1 tabular-nums">{totals.totalGroups}</h3>
          <p className="text-xs text-slate-500 mt-1">{totals.predefinedCount} predefined · {totals.customCount} custom</p>
        </div>
        <div className="bg-white p-5 rounded-2xl border border-slate-200/80 shadow-sm">
          <p className="text-xs font-medium text-slate-500 uppercase tracking-wider">Total General Ledgers</p>
          <h3 className="text-2xl font-bold text-indigo-600 mt-1 tabular-nums">{totals.totalLedgers}</h3>
          <p className="text-xs text-slate-500 mt-1">Unified posting accounts</p>
        </div>
        <div className="bg-white p-5 rounded-2xl border border-slate-200/80 shadow-sm">
          <p className="text-xs font-medium text-slate-500 uppercase tracking-wider">Current Assets Bal</p>
          <h3 className="text-2xl font-bold text-blue-600 mt-1 tabular-nums">{formatINR(totals.assetBal)}</h3>
          <p className="text-xs text-slate-500 mt-1">Bank, Cash, Stock, Debtors</p>
        </div>
        <div className="bg-white p-5 rounded-2xl border border-slate-200/80 shadow-sm">
          <p className="text-xs font-medium text-slate-500 uppercase tracking-wider">Liabilities & Capital</p>
          <h3 className="text-2xl font-bold text-amber-600 mt-1 tabular-nums">{formatINR(totals.liabBal)}</h3>
          <p className="text-xs text-slate-500 mt-1">Duties, Creditors, Capital</p>
        </div>
        <div className="bg-white p-5 rounded-2xl border border-slate-200/80 shadow-sm">
          <p className="text-xs font-medium text-slate-500 uppercase tracking-wider">Total Expenses Bal</p>
          <h3 className="text-2xl font-bold text-rose-600 mt-1 tabular-nums">{formatINR(totals.expBal)}</h3>
          <p className="text-xs text-slate-500 mt-1">Purchases, Direct & Indirect</p>
        </div>
      </div>

      {/* Filter / Controls + View Tabs */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 bg-white p-4 rounded-2xl border border-slate-200/80 shadow-sm">
        <div className="flex flex-wrap items-center gap-3">
          <div className="inline-flex rounded-xl bg-slate-100 p-1 border border-slate-200">
            <button
              type="button"
              onClick={() => setViewMode('hierarchy')}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition ${
                viewMode === 'hierarchy' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Group Hierarchy & Ledgers
            </button>
            <button
              type="button"
              onClick={() => setViewMode('summary')}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition ${
                viewMode === 'summary' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Group Summary & List
            </button>
          </div>

          <div className="relative w-full sm:w-64">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              ref={searchInputRef}
              type="text"
              placeholder="Search group, alias, or ledger (/)..."
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setSelectedRowIdx(0);
              }}
              className="w-full pl-9 pr-4 py-2 bg-slate-50 border border-slate-200 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-[#1d6ce0]/25 focus:border-[#1d6ce0]"
            />
          </div>

          <select
            value={selectedGroupFilter}
            onChange={(e) => {
              setSelectedGroupFilter(e.target.value);
              setSelectedRowIdx(0);
            }}
            className="px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-medium text-slate-700 focus:outline-none focus:ring-2 focus:ring-[#1d6ce0]/25 focus:border-[#1d6ce0]"
            aria-label="Filter by Accounting Group"
          >
            <option value="ALL">All Accounting Groups</option>
            {data.groups.map((g) => (
              <option key={g.group_id} value={g.group_id}>
                {g.hierarchy_path || g.group_name}
              </option>
            ))}
          </select>
        </div>

        <div className="flex items-center gap-2 overflow-x-auto w-full lg:w-auto">
          {['ALL', 'ASSET', 'LIABILITY', 'INCOME', 'EXPENSE'].map((nature) => (
            <button
              key={nature}
              type="button"
              onClick={() => {
                setSelectedNature(nature);
                setSelectedRowIdx(0);
              }}
              className={`px-3 py-1.5 rounded-md text-xs font-semibold border transition ${
                selectedNature === nature
                  ? 'bg-[#e0f2fe] text-[#0369a1] border-[#bae6fd]'
                  : 'bg-slate-50 text-slate-600 border-slate-200 hover:bg-[#f0f7ff]'
              }`}
            >
              {nature}
            </button>
          ))}
        </div>
      </div>

      {/* Main Content Panel */}
      <div ref={coaListRef} className="bg-white rounded-2xl border border-slate-200/80 shadow-sm overflow-hidden">
        {loading ? (
          <div className="p-12 text-center text-slate-400">Loading Accounting Hierarchy & Groups...</div>
        ) : viewMode === 'summary' ? (
          /* LIST OF GROUPS & RECURSIVE GROUP SUMMARY */
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-50 border-b border-slate-200 text-[11px] uppercase font-semibold text-slate-500 tracking-wider">
                <tr>
                  <th className="px-5 py-3">Account Group</th>
                  <th className="px-4 py-3">Under</th>
                  <th className="px-4 py-3">Nature</th>
                  <th className="px-4 py-3 text-right">Ledgers</th>
                  <th className="px-4 py-3 text-right">Closing Debit (₹)</th>
                  <th className="px-4 py-3 text-right">Closing Credit (₹)</th>
                  <th className="px-5 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredSummaries.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="px-6 py-12 text-center text-slate-400">No accounting groups match the current filter.</td>
                  </tr>
                ) : (
                  filteredSummaries.map((g) => {
                    const rIdx = rowIndexMap.get(`sum-${g.group_id}`);
                    const isRowSelected = rIdx === activeRowIndex;
                    return (
                    <tr
                      key={g.group_id}
                      data-coa-active={isRowSelected ? 'true' : undefined}
                      onClick={() => {
                        if (typeof rIdx === 'number') setSelectedRowIdx(rIdx);
                        openDisplayGroup(g.group_id);
                      }}
                      className={`cursor-pointer transition border-l-3 ${
                        isRowSelected
                          ? 'bg-[#e8f2ff] border-l-[#1d6ce0]'
                          : 'border-l-transparent hover:bg-[#f0f7ff]'
                      }`}
                    >
                      <td className="px-5 py-3">
                        <div className="flex items-center gap-2" style={{ paddingLeft: `${Math.min(g.depth || 0, 6) * 16}px` }}>
                          <span className="font-semibold text-slate-900">{g.group_name}</span>
                          {g.alias && <span className="text-[11px] text-slate-400">({g.alias})</span>}
                          {g.is_sub_ledger && (
                            <span className="px-1.5 py-0.5 rounded bg-sky-50 text-sky-700 border border-sky-200 text-[10px] font-medium">
                              Sub-ledger
                            </span>
                          )}
                          {g.net_balance_reporting && (
                            <span className="px-1.5 py-0.5 rounded bg-violet-50 text-violet-700 border border-violet-200 text-[10px] font-medium">
                              Nett
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="px-4 py-3 text-slate-600">{g.parent_group_name || 'Primary'}</td>
                      <td className="px-4 py-3">
                        <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${NATURE_COLORS[g.effective_nature] || ''}`}>
                          {g.effective_nature}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-right tabular-nums text-slate-700">{g.recursive_ledger_count ?? g.total_ledgers ?? 0}</td>
                      <td className="px-4 py-3 text-right tabular-nums font-medium text-slate-900">
                        {parseFloat(g.closing_debit || 0) > 0 ? formatINR(g.closing_debit) : '—'}
                      </td>
                      <td className="px-4 py-3 text-right tabular-nums font-medium text-slate-900">
                        {parseFloat(g.closing_credit || 0) > 0 ? formatINR(g.closing_credit) : '—'}
                      </td>
                      <td className="px-5 py-3 text-right" onClick={(e) => e.stopPropagation()}>
                        <div className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => openDisplayGroup(g.group_id)}
                            className="p-1.5 rounded-lg text-slate-500 hover:text-indigo-600 hover:bg-indigo-50 transition"
                            title="Display Group Summary & Ledgers"
                          >
                            <Eye className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => openAlterGroupModal(g)}
                            className="p-1.5 rounded-lg text-slate-500 hover:text-slate-800 hover:bg-slate-100 transition"
                            title="Alter Group"
                          >
                            <Edit2 className="w-3.5 h-3.5" />
                          </button>
                          {!g.is_system_group && !g.is_system_protected && (
                            <button
                              type="button"
                              onClick={() => handleDeleteGroup(g)}
                              className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 transition"
                              title="Delete Custom Group"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                    );
                  })
                )}
              </tbody>
              {filteredSummaries.length > 0 && (
                <tfoot className="bg-[#eaf3ff] border-t border-slate-200 font-bold text-slate-900">
                  <tr>
                    <td colSpan={4} className="px-5 py-3">Total (Primary Groups)</td>
                    <td className="px-4 py-3 text-right tabular-nums">{formatINR(summaryGrandTotals.debit)}</td>
                    <td className="px-4 py-3 text-right tabular-nums">{formatINR(summaryGrandTotals.credit)}</td>
                    <td className="px-5 py-3" />
                  </tr>
                </tfoot>
              )}
            </table>
          </div>
        ) : filteredGroups.length === 0 ? (
          <div className="p-12 text-center text-slate-400">No account groups found.</div>
        ) : (
          /* HIERARCHICAL TREE OF GROUPS & LEDGERS */
          <div className="divide-y divide-slate-100">
            {filteredGroups.map((group) => {
              const ledgers = ledgersByGroup[group.group_id] || [];
              const summary = summaryByGroupId[group.group_id];
              const isExpanded = expandedGroups[group.group_id];
              const indentPx = Math.min(group.depth || 0, 6) * 20;
              const grpIdx = rowIndexMap.get(`grp-${group.group_id}`);
              const isGroupRowSelected = grpIdx === activeRowIndex;

              return (
                <div key={group.group_id} className="transition">
                  {/* Group Row */}
                  <div
                    data-coa-active={isGroupRowSelected ? 'true' : undefined}
                    onClick={() => {
                      if (typeof grpIdx === 'number') setSelectedRowIdx(grpIdx);
                      toggleGroup(group.group_id);
                    }}
                    className={`flex flex-col sm:flex-row sm:items-center justify-between gap-2 px-6 py-3.5 cursor-pointer select-none transition border-l-3 ${
                      isGroupRowSelected
                        ? 'bg-[#e8f2ff] border-l-[#1d6ce0]'
                        : 'bg-slate-50/70 border-l-transparent hover:bg-[#f0f7ff]'
                    }`}
                  >
                    <div className="flex flex-wrap items-center gap-2.5" style={{ paddingLeft: `${indentPx}px` }}>
                      {isExpanded ? (
                        <ChevronDown className="w-4 h-4 text-slate-400 shrink-0" />
                      ) : (
                        <ChevronRight className="w-4 h-4 text-slate-400 shrink-0" />
                      )}
                      <span className="font-semibold text-slate-900 text-sm">{group.group_name}</span>
                      <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${NATURE_COLORS[group.effective_nature || group.nature] || ''}`}>
                        {group.effective_nature || group.nature}
                      </span>
                      {group.parent_group_id === null ? (
                        <span className="px-2 py-0.5 rounded bg-slate-200/70 text-slate-700 text-[10px] font-semibold">Primary</span>
                      ) : (
                        <span className="text-xs text-slate-500">under {group.parent_group_name}</span>
                      )}
                      {group.effective_affects_gross_profit && (
                        <span className="px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200 text-[10px] font-medium">Gross Profit</span>
                      )}
                      {group.is_sub_ledger && (
                        <span className="px-1.5 py-0.5 rounded bg-sky-50 text-sky-700 border border-sky-200 text-[10px] font-medium">Sub-ledger</span>
                      )}
                      {group.is_system_group && (
                        <span title="Predefined System Group" className="text-slate-400">
                          <Shield className="w-3.5 h-3.5" />
                        </span>
                      )}
                    </div>

                    <div className="flex items-center gap-3 self-end sm:self-center" onClick={(e) => e.stopPropagation()}>
                      {summary && (parseFloat(summary.closing_debit) > 0 || parseFloat(summary.closing_credit) > 0) && (
                        <span className="text-xs font-semibold tabular-nums text-slate-800">
                          {parseFloat(summary.net_closing_balance) > 0
                            ? `${formatINR(summary.net_closing_balance)} ${summary.net_closing_type}`
                            : '₹0.00'}
                        </span>
                      )}
                      <span className="text-xs text-slate-500 font-medium tabular-nums">
                        {ledgers.length} Direct{summary?.recursive_ledger_count > ledgers.length ? ` · ${summary.recursive_ledger_count} Total` : ''}
                      </span>
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => openDisplayGroup(group.group_id)}
                          className="px-2 py-1 bg-white border border-slate-200 hover:border-indigo-300 text-slate-700 hover:text-indigo-600 rounded-lg text-[11px] font-medium flex items-center gap-1"
                          title="Group Summary & Ledgers"
                        >
                          <Eye className="w-3 h-3" /> Summary
                        </button>
                        <button
                          type="button"
                          onClick={() => openCreateGroupModal(group.group_id)}
                          className="px-2 py-1 bg-white border border-slate-200 hover:border-indigo-300 text-slate-700 hover:text-indigo-600 rounded-lg text-[11px] font-medium flex items-center gap-1"
                          title="Create Subgroup under this group"
                        >
                          <Plus className="w-3 h-3" /> Subgroup
                        </button>
                        <button
                          type="button"
                          onClick={() => openAlterGroupModal(group)}
                          className="p-1.5 bg-white border border-slate-200 hover:bg-slate-100 text-slate-600 rounded-lg"
                          title="Alter / Display Group"
                        >
                          <Edit2 className="w-3 h-3" />
                        </button>
                        {!group.is_system_group && !group.is_system_protected && ledgers.length === 0 && (group.child_group_count || 0) === 0 && (
                          <button
                            type="button"
                            onClick={() => handleDeleteGroup(group)}
                            className="p-1.5 bg-white border border-slate-200 hover:border-rose-300 text-slate-400 hover:text-rose-600 rounded-lg"
                            title="Delete Custom Group"
                          >
                            <Trash2 className="w-3 h-3" />
                          </button>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Direct Ledgers inside group */}
                  {isExpanded && ledgers.length > 0 && (
                    <div className="pr-6 divide-y divide-slate-50 bg-white" style={{ paddingLeft: `${indentPx + 48}px` }}>
                      {ledgers.map((l) => {
                        const ledIdx = rowIndexMap.get(`led-${l.ledger_id}`);
                        const isLedgerSelected = ledIdx === activeRowIndex;
                        return (
                        <div
                          key={l.ledger_id}
                          data-coa-active={isLedgerSelected ? 'true' : undefined}
                          onClick={() => {
                            if (typeof ledIdx === 'number') setSelectedRowIdx(ledIdx);
                          }}
                          className={`flex items-center justify-between py-2.5 px-3 rounded-lg transition border-l-3 ${
                            isLedgerSelected
                              ? 'bg-[#e8f2ff] border-l-[#1d6ce0]'
                              : 'border-l-transparent hover:bg-indigo-50/30'
                          }`}
                        >
                          <div className="flex items-center gap-3">
                            <div className="w-2 h-2 rounded-full bg-indigo-500" />
                            <div>
                              <div className="text-sm font-medium text-slate-800">{l.ledger_name}</div>
                              <div className="text-xs text-slate-400 font-mono">{l.ledger_code}</div>
                            </div>
                          </div>

                          <div className="flex items-center gap-4">
                            <div className="text-right tabular-nums">
                              <div className="text-sm font-semibold text-slate-900">
                                {formatINR(l.current_balance)} {l.current_balance_type}
                              </div>
                              <div className="text-[10px] text-slate-400">
                                Op: {formatINR(l.opening_balance)} {l.opening_balance_type}
                              </div>
                            </div>

                            <div className="flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => openEditModal(l)}
                                className="px-2.5 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-lg text-xs font-semibold transition flex items-center gap-1"
                              >
                                <Edit2 className="w-3.5 h-3.5 text-slate-600" />
                                Edit
                              </button>
                              <button
                                type="button"
                                onClick={() => openStatement(l)}
                                className="px-3 py-1.5 bg-slate-100 hover:bg-indigo-50 text-slate-700 hover:text-indigo-600 rounded-lg text-xs font-medium transition flex items-center gap-1.5"
                              >
                                <FileText className="w-3.5 h-3.5" />
                                Statement
                              </button>
                            </div>
                          </div>
                        </div>
                        );
                      })}
                    </div>
                  )}

                  {isExpanded && ledgers.length === 0 && (
                    <div className="py-2 text-xs text-slate-400 italic" style={{ paddingLeft: `${indentPx + 52}px` }}>
                      No direct ledgers under this group.
                    </div>
                  )}
                </div>
              );
            })}
            {reservedPrimaryLedgers.map((l) => {
              const resIdx = rowIndexMap.get(`led-${l.ledger_id}`);
              const isResSelected = resIdx === activeRowIndex;
              return (
                <div
                  key={l.ledger_id}
                  data-coa-active={isResSelected ? 'true' : undefined}
                  onClick={() => {
                    if (typeof resIdx === 'number') setSelectedRowIdx(resIdx);
                  }}
                  className={`px-6 py-3.5 flex items-center justify-between border-l-3 ${
                    isResSelected ? 'bg-[#e8f2ff] border-l-[#1d6ce0]' : 'bg-amber-50/40 border-l-transparent'
                  }`}
                >
                  <div className="flex items-center gap-3">
                    <Shield className="w-4 h-4 text-amber-600" />
                    <div>
                      <div className="text-sm font-bold text-slate-900">
                        {l.ledger_name}{' '}
                        <span className="ml-1.5 text-[10px] font-bold uppercase px-1.5 py-0.5 rounded bg-amber-100 text-amber-800">
                          Reserved · Primary
                        </span>
                      </div>
                      <div className="text-xs text-slate-400 font-mono">{l.ledger_code}</div>
                    </div>
                  </div>
                  <div className="flex items-center gap-4">
                    <div className="text-right tabular-nums">
                      <div className="text-sm font-semibold text-slate-900">
                        {formatINR(l.current_balance)} {l.current_balance_type}
                      </div>
                      <div className="text-[10px] text-slate-400">
                        Op: {formatINR(l.opening_balance)} {l.opening_balance_type}
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => openEditModal(l)}
                        className="px-2.5 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-lg text-xs font-semibold transition flex items-center gap-1"
                      >
                        <Edit2 className="w-3.5 h-3.5 text-slate-600" />
                        Edit
                      </button>
                      <button
                        type="button"
                        onClick={() => openStatement(l)}
                        className="px-3 py-1.5 bg-slate-100 hover:bg-indigo-50 text-slate-700 hover:text-indigo-600 rounded-lg text-xs font-medium transition flex items-center gap-1.5"
                      >
                        <FileText className="w-3.5 h-3.5" />
                        Statement
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* CREATE / ALTER ACCOUNT GROUP MODAL */}
      {groupModalMode && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/40 backdrop-blur-sm">
          <div className="bg-white rounded-2xl shadow-xl w-full max-w-xl overflow-hidden border border-slate-200">
            <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200 bg-slate-50/50">
              <div>
                <p className="text-[10px] uppercase tracking-wider text-indigo-600 font-bold">
                  {groupModalMode === 'create' ? 'Group Master · Creation' : 'Group Master · Alteration'}
                </p>
                <h3 className="text-lg font-bold text-slate-900">
                  {groupModalMode === 'create' ? 'Create Accounting Group' : `Alter Group: ${editingGroup?.group_name}`}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => { setGroupModalMode(null); setEditingGroup(null); setAlterImpact(null); }}
                className="p-1 text-slate-400 hover:text-slate-600 rounded-lg"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={(e) => handleSubmitGroup(e, false)} className="p-6 space-y-4 max-h-[80vh] overflow-y-auto">
              {isPredefinedEditing && (
                <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900 flex items-start gap-2">
                  <Shield className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                  <span>
                    Predefined Tally system group: Parent (Under), Nature, Gross Profit classification, and System Code are protected against alteration.
                  </span>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Group Name *</label>
                  <input
                    type="text"
                    required
                    value={groupForm.group_name}
                    onChange={(e) => setGroupForm({ ...groupForm, group_name: e.target.value })}
                    placeholder="e.g. South India Debtors or Factory Power"
                    className="w-full px-3 py-2 bg-white border border-slate-200 rounded-xl text-sm focus:ring-2 focus:ring-indigo-500/20"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Alias</label>
                  <input
                    type="text"
                    value={groupForm.alias}
                    onChange={(e) => setGroupForm({ ...groupForm, alias: e.target.value })}
                    placeholder="Optional alternate name"
                    className="w-full px-3 py-2 bg-white border border-slate-200 rounded-xl text-sm focus:ring-2 focus:ring-indigo-500/20"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Under (Parent Group) *</label>
                <select
                  disabled={isPredefinedEditing}
                  value={groupForm.parent_group_id}
                  onChange={(e) => {
                    setAlterImpact(null);
                    setGroupForm({ ...groupForm, parent_group_id: e.target.value });
                  }}
                  className="w-full px-3 py-2 bg-white border border-slate-200 rounded-xl text-sm focus:ring-2 focus:ring-indigo-500/20 disabled:bg-slate-100 disabled:text-slate-500"
                >
                  <option value="PRIMARY">♦ Primary (Root Accounting Group)</option>
                  {data.groups
                    .filter((g) => !editingGroup || String(g.group_id) !== String(editingGroup.group_id))
                    .map((g) => (
                      <option key={g.group_id} value={g.group_id}>
                        {g.hierarchy_path || g.group_name} ({g.effective_nature || g.nature})
                      </option>
                    ))}
                </select>
              </div>

              {/* Conditional Primary Nature vs Inherited Subgroup Classification */}
              {groupForm.parent_group_id === 'PRIMARY' ? (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 p-3.5 rounded-xl bg-slate-50 border border-slate-200">
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">Nature of Group *</label>
                    <select
                      disabled={isPredefinedEditing}
                      value={groupForm.nature}
                      onChange={(e) => {
                        const nextNat = e.target.value;
                        setAlterImpact(null);
                        setGroupForm({
                          ...groupForm,
                          nature: nextNat,
                          affects_gross_profit: ['INCOME', 'EXPENSE'].includes(nextNat) ? groupForm.affects_gross_profit : false
                        });
                      }}
                      className="w-full px-3 py-2 bg-white border border-slate-200 rounded-xl text-sm disabled:bg-slate-100"
                    >
                      {Object.entries(NATURE_LABELS).map(([k, lbl]) => (
                        <option key={k} value={k}>{lbl}</option>
                      ))}
                    </select>
                  </div>

                  {['INCOME', 'EXPENSE'].includes(groupForm.nature) && (
                    <div className="flex items-center gap-2.5 pt-5">
                      <input
                        type="checkbox"
                        id="gp_affect_chk"
                        disabled={isPredefinedEditing}
                        checked={groupForm.affects_gross_profit}
                        onChange={(e) => {
                          setAlterImpact(null);
                          setGroupForm({ ...groupForm, affects_gross_profit: e.target.checked });
                        }}
                        className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                      />
                      <label htmlFor="gp_affect_chk" className="text-xs font-semibold text-slate-700 select-none">
                        Does it affect Gross Profits?
                      </label>
                    </div>
                  )}
                </div>
              ) : (
                <div className="p-3.5 rounded-xl bg-[#f0f7ff] border border-[#bae6fd] text-xs text-[#0f2544] space-y-1">
                  <div className="font-semibold">Inherited Classification (from parent hierarchy)</div>
                  <div className="flex flex-wrap gap-3 text-slate-600">
                    <span>Nature: <strong>{NATURE_LABELS[effectiveModalNature] || effectiveModalNature}</strong></span>
                    <span>Report: <strong>{['INCOME', 'EXPENSE'].includes(effectiveModalNature) ? 'Profit & Loss' : 'Balance Sheet'}</strong></span>
                    <span>Primary: <strong>{selectedParentObj?.primary_group_name || selectedParentObj?.group_name}</strong></span>
                    {['INCOME', 'EXPENSE'].includes(effectiveModalNature) && (
                      <span>Affects Gross Profit: <strong>{selectedParentObj?.effective_affects_gross_profit ? 'Yes' : 'No'}</strong></span>
                    )}
                  </div>
                </div>
              )}

              {/* Tally Behavioural Toggles */}
              <div className="space-y-2.5 pt-1">
                <label className="flex items-center gap-2.5 text-xs text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={groupForm.is_sub_ledger}
                    onChange={(e) => setGroupForm({ ...groupForm, is_sub_ledger: e.target.checked })}
                    className="rounded border-slate-300 text-indigo-600"
                  />
                  <span>Group behaves like a sub-ledger (consolidated summary presentation)</span>
                </label>

                <label className="flex items-center gap-2.5 text-xs text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={groupForm.net_balance_reporting}
                    onChange={(e) => setGroupForm({ ...groupForm, net_balance_reporting: e.target.checked })}
                    className="rounded border-slate-300 text-indigo-600"
                  />
                  <span>Nett Debit/Credit Balances for Reporting</span>
                </label>

                {isDutiesOrExpenseOrIncome && (
                  <label className="flex items-center gap-2.5 text-xs text-slate-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={groupForm.used_for_calculation}
                      onChange={(e) => setGroupForm({ ...groupForm, used_for_calculation: e.target.checked })}
                      className="rounded border-slate-300 text-indigo-600"
                    />
                    <span>Used for Calculation (taxes, discounts & additional invoice charges)</span>
                  </label>
                )}

                {isPurchaseAllocEligible && (
                  <div className="pt-1">
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      Method to Allocate when used in Purchase Invoice
                    </label>
                    <select
                      value={groupForm.purchase_allocation_method}
                      onChange={(e) => setGroupForm({ ...groupForm, purchase_allocation_method: e.target.value })}
                      className="w-full px-3 py-2 bg-white border border-slate-200 rounded-xl text-sm"
                    >
                      <option value="NONE">Not Applicable</option>
                      <option value="BY_QUANTITY">Appropriate by Qty</option>
                      <option value="BY_VALUE">Appropriate by Value</option>
                    </select>
                  </div>
                )}
              </div>

              {groupModalMode === 'alter' && !isPredefinedEditing && (
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Audit Reason (Optional)</label>
                  <input
                    type="text"
                    value={groupForm.reason}
                    onChange={(e) => setGroupForm({ ...groupForm, reason: e.target.value })}
                    placeholder="Reason for group alteration..."
                    className="w-full px-3 py-2 bg-white border border-slate-200 rounded-xl text-sm"
                  />
                </div>
              )}

              {/* Financial Impact Confirmation Warning when altering */}
              {alterImpact && (
                <div className="p-4 rounded-xl bg-amber-50 border border-amber-300 space-y-2 text-xs text-amber-950">
                  <div className="flex items-center gap-2 font-bold">
                    <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
                    Reclassification Financial Impact Review
                  </div>
                  <p>
                    Moving <strong>{editingGroup?.group_name}</strong> changes classification from{' '}
                    <strong>{alterImpact.previous_classification?.effective_nature} ({alterImpact.previous_classification?.report_type})</strong>{' '}
                    to <strong>{alterImpact.new_classification?.effective_nature} ({alterImpact.new_classification?.report_type})</strong>.
                  </p>
                  <ul className="list-disc pl-5 space-y-0.5 text-amber-900">
                    <li>Child subgroups affected: <strong>{alterImpact.affected_descendant_groups?.length || 0}</strong></li>
                    <li>Ledgers affected: <strong>{alterImpact.affected_ledgers?.length || 0}</strong></li>
                    <li>Posted vouchers impacted: <strong>{alterImpact.affected_voucher_count || 0}</strong></li>
                  </ul>
                  <div className="pt-2 flex justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setAlterImpact(null)}
                      className="px-3 py-1.5 bg-white border border-amber-300 rounded-lg font-semibold"
                    >
                      Dismiss
                    </button>
                    <button
                      type="button"
                      disabled={savingGroup}
                      onClick={() => handleSubmitGroup(null, true)}
                      className="px-4 py-1.5 bg-amber-600 hover:bg-amber-700 text-white rounded-lg font-semibold"
                    >
                      {savingGroup ? 'Applying...' : 'Confirm & Save Alteration'}
                    </button>
                  </div>
                </div>
              )}

              <div className="flex justify-end gap-3 pt-4 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => { setGroupModalMode(null); setEditingGroup(null); setAlterImpact(null); }}
                  className="px-4 py-2 border border-slate-200 text-slate-600 rounded-xl text-sm hover:bg-slate-50"
                >
                  Cancel
                </button>
                {!alterImpact && (
                  <button
                    type="submit"
                    disabled={savingGroup}
                    className="px-5 py-2 bg-indigo-600 hover:bg-indigo-700 text-white font-medium text-sm rounded-xl transition shadow-sm disabled:opacity-50"
                  >
                    {savingGroup ? 'Saving...' : groupModalMode === 'create' ? 'Create Group' : 'Save Changes'}
                  </button>
                )}
              </div>
            </form>
          </div>
        </div>
      )}

      {/* DISPLAY GROUP / GROUP SUMMARY & GROUP-WISE LEDGER LIST MODAL */}
      {displayGroupModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/40 backdrop-blur-sm">
          <div className="bg-white rounded-2xl shadow-xl w-full max-w-4xl overflow-hidden border border-slate-200">
            <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200 bg-slate-50/50">
              <div>
                <p className="text-[10px] uppercase tracking-wider text-indigo-600 font-bold">Display Group & Group Summary</p>
                <h3 className="text-lg font-bold text-slate-900">
                  {displayGroupLoading ? 'Loading...' : displayGroupModal.group?.group_name}
                </h3>
                {!displayGroupLoading && displayGroupModal.group && (
                  <p className="text-xs text-slate-500 mt-0.5">
                    {displayGroupModal.group.hierarchy_path} · Nature: {displayGroupModal.group.effective_nature} ·{' '}
                    Report: {displayGroupModal.group.report_type} · Normal Bal: {displayGroupModal.group.normal_balance}
                  </p>
                )}
              </div>
              <div className="flex items-center gap-2">
                {!displayGroupLoading && displayGroupModal.group && (
                  <button
                    type="button"
                    onClick={() => openAlterGroupModal(displayGroupModal.group)}
                    className="px-3 py-1.5 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 rounded-lg text-xs font-semibold border border-indigo-200 flex items-center gap-1"
                  >
                    <Edit2 className="w-3.5 h-3.5" /> Alter Group
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setDisplayGroupModal(null)}
                  className="p-1 text-slate-400 hover:text-slate-600 rounded-lg hover:bg-slate-100"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>

            <div className="p-6 space-y-5 max-h-[78vh] overflow-y-auto">
              {displayGroupLoading ? (
                <div className="py-12 text-center text-slate-400">Loading Group Summary...</div>
              ) : (
                <>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                    <div className="p-3 bg-slate-50 rounded-xl border border-slate-200">
                      <span className="text-[10px] font-bold uppercase text-slate-500">Under / Primary</span>
                      <div className="text-sm font-semibold text-slate-900 mt-1">
                        {displayGroupModal.group?.parent_group_name || 'Primary'}
                      </div>
                    </div>
                    <div className="p-3 bg-slate-50 rounded-xl border border-slate-200">
                      <span className="text-[10px] font-bold uppercase text-slate-500">Closing Debit</span>
                      <div className="text-sm font-bold text-slate-900 mt-1 tabular-nums">
                        {formatINR(displayGroupModal.group?.closing_debit)}
                      </div>
                    </div>
                    <div className="p-3 bg-slate-50 rounded-xl border border-slate-200">
                      <span className="text-[10px] font-bold uppercase text-slate-500">Closing Credit</span>
                      <div className="text-sm font-bold text-slate-900 mt-1 tabular-nums">
                        {formatINR(displayGroupModal.group?.closing_credit)}
                      </div>
                    </div>
                    <div className="p-3 bg-slate-50 rounded-xl border border-slate-200">
                      <span className="text-[10px] font-bold uppercase text-slate-500">Net Group Balance</span>
                      <div className="text-sm font-bold text-indigo-700 mt-1 tabular-nums">
                        {formatINR(displayGroupModal.group?.net_closing_balance)} {displayGroupModal.group?.net_closing_type}
                      </div>
                    </div>
                  </div>

                  {/* Child Subgroups */}
                  {displayGroupModal.child_groups?.length > 0 && (
                    <div>
                      <h4 className="text-xs font-bold uppercase tracking-wider text-slate-500 mb-2">Subgroups</h4>
                      <div className="border border-slate-200 rounded-xl overflow-hidden">
                        <table className="w-full text-xs text-left">
                          <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 font-semibold">
                            <tr>
                              <th className="p-3">Subgroup</th>
                              <th className="p-3 text-right">Ledgers</th>
                              <th className="p-3 text-right">Closing Debit</th>
                              <th className="p-3 text-right">Closing Credit</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100">
                            {displayGroupModal.child_groups.map((cg) => (
                              <tr
                                key={cg.group_id}
                                onClick={() => openDisplayGroup(cg.group_id)}
                                className="hover:bg-[#f0f7ff] cursor-pointer"
                              >
                                <td className="p-3 font-semibold text-indigo-700">{cg.group_name}</td>
                                <td className="p-3 text-right tabular-nums">{cg.recursive_ledger_count}</td>
                                <td className="p-3 text-right tabular-nums">{formatINR(cg.closing_debit)}</td>
                                <td className="p-3 text-right tabular-nums">{formatINR(cg.closing_credit)}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}

                  {/* Group-wise Ledger List */}
                  <div>
                    <div className="flex items-center justify-between mb-2">
                      <h4 className="text-xs font-bold uppercase tracking-wider text-slate-500">
                        Group-wise Ledgers ({displayGroupModal.ledgers?.length || 0})
                      </h4>
                    </div>
                    {!displayGroupModal.ledgers?.length ? (
                      <div className="p-6 text-center text-xs text-slate-400 border border-dashed border-slate-200 rounded-xl">
                        No ledgers under this group yet.
                      </div>
                    ) : (
                      <div className="border border-slate-200 rounded-xl overflow-hidden">
                        <table className="w-full text-xs text-left">
                          <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 font-semibold">
                            <tr>
                              <th className="p-3">Ledger</th>
                              <th className="p-3">Group</th>
                              <th className="p-3 text-right">Opening Bal</th>
                              <th className="p-3 text-right">Closing Debit</th>
                              <th className="p-3 text-right">Closing Credit</th>
                              <th className="p-3 text-right">Actions</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100">
                            {displayGroupModal.ledgers.map((l) => (
                              <tr key={l.ledger_id} className="hover:bg-slate-50">
                                <td className="p-3">
                                  <div className="font-semibold text-slate-900">{l.ledger_name}</div>
                                  <div className="text-[11px] font-mono text-slate-400">{l.ledger_code}</div>
                                </td>
                                <td className="p-3 text-slate-600">{l.group_name}</td>
                                <td className="p-3 text-right tabular-nums text-slate-600">
                                  {formatINR(l.opening_balance)} {l.opening_balance_type}
                                </td>
                                <td className="p-3 text-right tabular-nums font-medium">
                                  {parseFloat(l.closing_debit) > 0 ? formatINR(l.closing_debit) : '—'}
                                </td>
                                <td className="p-3 text-right tabular-nums font-medium">
                                  {parseFloat(l.closing_credit) > 0 ? formatINR(l.closing_credit) : '—'}
                                </td>
                                <td className="p-3 text-right">
                                  <div className="inline-flex gap-1.5">
                                    <button
                                      type="button"
                                      onClick={() => openEditModal(l)}
                                      className="px-2 py-1 bg-slate-100 hover:bg-slate-200 rounded text-[11px] font-medium"
                                    >
                                      Edit
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => openStatement(l)}
                                      className="px-2 py-1 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 rounded text-[11px] font-medium"
                                    >
                                      Statement
                                    </button>
                                  </div>
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {/* MULTI-GROUP CREATE / ALTER MODAL */}
      {multiGroupOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/40 backdrop-blur-sm">
          <div className="bg-white rounded-2xl shadow-xl w-full max-w-5xl overflow-hidden border border-slate-200">
            <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200 bg-slate-50/50">
              <div>
                <p className="text-[10px] uppercase tracking-wider text-indigo-600 font-bold">Multi-Group Master</p>
                <h3 className="text-lg font-bold text-slate-900">Batch Group Creation & Alteration</h3>
              </div>
              <button type="button" onClick={() => setMultiGroupOpen(false)} className="p-1 text-slate-400 hover:text-slate-600 rounded-lg">
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleMultiGroupSave} className="p-6 space-y-4 max-h-[80vh] overflow-y-auto">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="inline-flex rounded-xl bg-slate-100 p-1 border border-slate-200">
                  <button
                    type="button"
                    onClick={() => setMultiGroupTab('create')}
                    className={`px-3 py-1.5 rounded-lg text-xs font-semibold ${multiGroupTab === 'create' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'}`}
                  >
                    Multi Create
                  </button>
                  <button
                    type="button"
                    onClick={() => setMultiGroupTab('alter')}
                    className={`px-3 py-1.5 rounded-lg text-xs font-semibold ${multiGroupTab === 'alter' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'}`}
                  >
                    Multi Alter ({multiAlterRows.length} Custom)
                  </button>
                </div>

                {multiGroupTab === 'create' && (
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-semibold text-slate-600">Under Group:</span>
                    <select
                      value={multiUnderId}
                      onChange={(e) => setMultiUnderId(e.target.value)}
                      className="px-3 py-1.5 bg-white border border-slate-200 rounded-lg text-xs"
                    >
                      <option value="PRIMARY">♦ Primary (Root Group)</option>
                      <option value="MIXED">Per-Row Parent Selection</option>
                      {data.groups.map((g) => (
                        <option key={g.group_id} value={g.group_id}>{g.group_name}</option>
                      ))}
                    </select>
                  </div>
                )}
              </div>

              {multiGroupTab === 'create' ? (
                <div className="space-y-3">
                  <div className="border border-slate-200 rounded-xl overflow-x-auto">
                    <table className="w-full text-xs text-left">
                      <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 font-semibold">
                        <tr>
                          <th className="p-2.5">Group Name *</th>
                          <th className="p-2.5">Alias</th>
                          {multiUnderId === 'MIXED' && <th className="p-2.5">Under</th>}
                          {(multiUnderId === 'PRIMARY' || multiUnderId === 'MIXED') && <th className="p-2.5">Nature (if Primary)</th>}
                          <th className="p-2.5 text-center">Sub-ledger</th>
                          <th className="p-2.5 text-center">Nett DR/CR</th>
                          <th className="p-2.5 text-center">Remove</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {multiCreateRows.map((row, idx) => {
                          const rowUnder = multiUnderId === 'MIXED' ? row.parent_group_id : multiUnderId;
                          const isPrimaryRow = rowUnder === 'PRIMARY';
                          return (
                            <tr key={idx}>
                              <td className="p-2">
                                <input
                                  type="text"
                                  value={row.group_name}
                                  onChange={(e) => {
                                    const next = [...multiCreateRows];
                                    next[idx].group_name = e.target.value;
                                    setMultiCreateRows(next);
                                  }}
                                  placeholder="Group name"
                                  className="w-full px-2.5 py-1.5 border border-slate-200 rounded-lg text-xs"
                                />
                              </td>
                              <td className="p-2">
                                <input
                                  type="text"
                                  value={row.alias}
                                  onChange={(e) => {
                                    const next = [...multiCreateRows];
                                    next[idx].alias = e.target.value;
                                    setMultiCreateRows(next);
                                  }}
                                  placeholder="Alias"
                                  className="w-full px-2.5 py-1.5 border border-slate-200 rounded-lg text-xs"
                                />
                              </td>
                              {multiUnderId === 'MIXED' && (
                                <td className="p-2">
                                  <select
                                    value={row.parent_group_id}
                                    onChange={(e) => {
                                      const next = [...multiCreateRows];
                                      next[idx].parent_group_id = e.target.value;
                                      setMultiCreateRows(next);
                                    }}
                                    className="w-full px-2 py-1.5 border border-slate-200 rounded-lg text-xs"
                                  >
                                    <option value="PRIMARY">Primary</option>
                                    {data.groups.map((g) => (
                                      <option key={g.group_id} value={g.group_id}>{g.group_name}</option>
                                    ))}
                                  </select>
                                </td>
                              )}
                              {(multiUnderId === 'PRIMARY' || multiUnderId === 'MIXED') && (
                                <td className="p-2">
                                  {isPrimaryRow ? (
                                    <select
                                      value={row.nature}
                                      onChange={(e) => {
                                        const next = [...multiCreateRows];
                                        next[idx].nature = e.target.value;
                                        setMultiCreateRows(next);
                                      }}
                                      className="w-full px-2 py-1.5 border border-slate-200 rounded-lg text-xs"
                                    >
                                      {Object.entries(NATURE_LABELS).map(([k, lbl]) => (
                                        <option key={k} value={k}>{lbl}</option>
                                      ))}
                                    </select>
                                  ) : (
                                    <span className="text-[11px] text-slate-400 italic">Inherited</span>
                                  )}
                                </td>
                              )}
                              <td className="p-2 text-center">
                                <input
                                  type="checkbox"
                                  checked={row.is_sub_ledger}
                                  onChange={(e) => {
                                    const next = [...multiCreateRows];
                                    next[idx].is_sub_ledger = e.target.checked;
                                    setMultiCreateRows(next);
                                  }}
                                />
                              </td>
                              <td className="p-2 text-center">
                                <input
                                  type="checkbox"
                                  checked={row.net_balance_reporting}
                                  onChange={(e) => {
                                    const next = [...multiCreateRows];
                                    next[idx].net_balance_reporting = e.target.checked;
                                    setMultiCreateRows(next);
                                  }}
                                />
                              </td>
                              <td className="p-2 text-center">
                                {multiCreateRows.length > 1 && (
                                  <button
                                    type="button"
                                    onClick={() => setMultiCreateRows(multiCreateRows.filter((_, i) => i !== idx))}
                                    className="text-rose-500 hover:text-rose-700 font-bold"
                                  >
                                    ✕
                                  </button>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      setMultiCreateRows([
                        ...multiCreateRows,
                        { group_name: '', alias: '', parent_group_id: 'PRIMARY', nature: 'ASSET', affects_gross_profit: false, is_sub_ledger: false, net_balance_reporting: false }
                      ])
                    }
                    className="px-3 py-1.5 border border-slate-300 rounded-lg text-xs font-semibold text-slate-700 hover:bg-slate-50"
                  >
                    + Add Row
                  </button>
                </div>
              ) : multiAlterRows.length === 0 ? (
                <div className="p-8 text-center text-xs text-slate-400 border border-dashed border-slate-200 rounded-xl">
                  No custom user groups exist yet. Predefined Tally system groups cannot be batch-reclassified.
                </div>
              ) : (
                <div className="border border-slate-200 rounded-xl overflow-x-auto">
                  <table className="w-full text-xs text-left">
                    <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 font-semibold">
                      <tr>
                        <th className="p-2.5">Group Name *</th>
                        <th className="p-2.5">Alias</th>
                        <th className="p-2.5">Under</th>
                        <th className="p-2.5 text-center">Sub-ledger</th>
                        <th className="p-2.5 text-center">Nett DR/CR</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {multiAlterRows.map((row, idx) => (
                        <tr key={row.group_id}>
                          <td className="p-2">
                            <input
                              type="text"
                              value={row.group_name}
                              onChange={(e) => {
                                const next = [...multiAlterRows];
                                next[idx].group_name = e.target.value;
                                setMultiAlterRows(next);
                              }}
                              className="w-full px-2.5 py-1.5 border border-slate-200 rounded-lg text-xs"
                            />
                          </td>
                          <td className="p-2">
                            <input
                              type="text"
                              value={row.alias}
                              onChange={(e) => {
                                const next = [...multiAlterRows];
                                next[idx].alias = e.target.value;
                                setMultiAlterRows(next);
                              }}
                              className="w-full px-2.5 py-1.5 border border-slate-200 rounded-lg text-xs"
                            />
                          </td>
                          <td className="p-2">
                            <select
                              value={row.parent_group_id}
                              onChange={(e) => {
                                const next = [...multiAlterRows];
                                next[idx].parent_group_id = e.target.value;
                                setMultiAlterRows(next);
                              }}
                              className="w-full px-2 py-1.5 border border-slate-200 rounded-lg text-xs"
                            >
                              <option value="PRIMARY">Primary</option>
                              {data.groups
                                .filter((g) => String(g.group_id) !== String(row.group_id))
                                .map((g) => (
                                  <option key={g.group_id} value={g.group_id}>{g.group_name}</option>
                                ))}
                            </select>
                          </td>
                          <td className="p-2 text-center">
                            <input
                              type="checkbox"
                              checked={row.is_sub_ledger}
                              onChange={(e) => {
                                const next = [...multiAlterRows];
                                next[idx].is_sub_ledger = e.target.checked;
                                setMultiAlterRows(next);
                              }}
                            />
                          </td>
                          <td className="p-2 text-center">
                            <input
                              type="checkbox"
                              checked={row.net_balance_reporting}
                              onChange={(e) => {
                                const next = [...multiAlterRows];
                                next[idx].net_balance_reporting = e.target.checked;
                                setMultiAlterRows(next);
                              }}
                            />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              <div className="flex justify-end gap-3 pt-4 border-t border-slate-100">
                <button type="button" onClick={() => setMultiGroupOpen(false)} className="px-4 py-2 border border-slate-200 text-slate-600 rounded-xl text-sm hover:bg-slate-50">
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingMultiGroup || (multiGroupTab === 'alter' && multiAlterRows.length === 0)}
                  className="px-5 py-2 bg-indigo-600 hover:bg-indigo-700 text-white font-medium text-sm rounded-xl transition shadow-sm disabled:opacity-50"
                >
                  {savingMultiGroup ? 'Saving...' : multiGroupTab === 'create' ? 'Create All Groups' : 'Save Alterations'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Ledger Statement Modal */}
      {statementModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/40 backdrop-blur-sm">
          <div className="bg-white rounded-2xl shadow-xl w-full max-w-4xl overflow-hidden border border-slate-200">
            <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200 bg-slate-50/50">
              <div>
                <h3 className="text-lg font-bold text-slate-900">{statementModal.ledger_name} - Ledger Book</h3>
                <p className="text-xs text-slate-500 font-mono">Code: {statementModal.ledger_code} | Nature: {statementModal.nature}</p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => openEditModal(statementModal)}
                  className="px-3 py-1.5 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 rounded-lg text-xs font-semibold transition flex items-center gap-1.5 border border-indigo-200"
                >
                  <Edit2 className="w-3.5 h-3.5" />
                  Edit Ledger
                </button>
                <button onClick={() => setStatementModal(null)} className="p-1 text-slate-400 hover:text-slate-600 rounded-lg hover:bg-slate-100">
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>

            <div className="p-6 space-y-4 max-h-[75vh] overflow-y-auto">
              <div className="flex items-center justify-between bg-slate-50 p-4 rounded-xl border border-slate-200">
                <div>
                  <span className="text-xs text-slate-500">Opening Balance:</span>
                  <span className="ml-2 font-bold text-slate-900 tabular-nums">
                    {formatINR(statementData?.opening_balance || statementModal.opening_balance)} {statementModal.opening_balance_type}
                  </span>
                </div>
                <div>
                  <span className="text-xs text-slate-500">Current Closing Balance:</span>
                  <span className="ml-2 font-bold text-indigo-600 tabular-nums">
                    {formatINR(statementModal.current_balance)} {statementModal.current_balance_type}
                  </span>
                </div>
              </div>

              {statementLoading ? (
                <div className="py-12 text-center text-slate-400">Loading ledger statement...</div>
              ) : statementData?.transactions?.length === 0 ? (
                <div className="py-12 text-center text-slate-400">No voucher transactions posted for this ledger yet.</div>
              ) : (
                <div className="border border-slate-200 rounded-xl overflow-hidden">
                  <table className="w-full text-xs text-left">
                    <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 font-semibold">
                      <tr>
                        <th className="p-3">Date</th>
                        <th className="p-3">Voucher Type & #</th>
                        <th className="p-3">Narration / Particulars</th>
                        <th className="p-3 text-right">Debit (₹)</th>
                        <th className="p-3 text-right">Credit (₹)</th>
                        <th className="p-3 text-right">Running Balance</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {statementData?.transactions?.map((t, idx) => (
                        <tr
                          key={t.line_id || idx}
                          onClick={() => openVoucherDetail(t.voucher_id)}
                          className="hover:bg-[#e8f2ff] cursor-pointer transition"
                          title="Click to inspect Original Voucher"
                        >
                          <td className="p-3 text-slate-500 whitespace-nowrap">{new Date(t.voucher_date).toLocaleDateString()}</td>
                          <td className="p-3">
                            <span className="font-semibold text-slate-900">{t.voucher_type_name}</span>
                            <div className="text-[#1d6ce0] font-mono underline decoration-dotted">{t.voucher_number}</div>
                          </td>
                          <td className="p-3 text-slate-700 max-w-xs truncate">{t.line_narration || t.voucher_narration || '-'}</td>
                          <td className="p-3 text-right font-medium text-slate-900 tabular-nums">
                            {parseFloat(t.debit_amount) > 0 ? parseFloat(t.debit_amount).toFixed(2) : '-'}
                          </td>
                          <td className="p-3 text-right font-medium text-slate-900 tabular-nums">
                            {parseFloat(t.credit_amount) > 0 ? parseFloat(t.credit_amount).toFixed(2) : '-'}
                          </td>
                          <td className="p-3 text-right font-bold text-slate-900 whitespace-nowrap tabular-nums">
                            ₹{t.running_balance} {t.running_balance_type}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Create Custom Ledger Modal */}
      {isNewLedgerOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/40 backdrop-blur-sm">
          <div className="bg-white rounded-2xl shadow-xl w-full max-w-lg overflow-hidden border border-slate-200">
            <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200 bg-slate-50/50">
              <h3 className="text-lg font-bold text-slate-900 flex items-center gap-2">
                <Plus className="w-5 h-5 text-indigo-600" />
                Create New Ledger Account
              </h3>
              <button onClick={() => setIsNewLedgerOpen(false)} className="p-1 text-slate-400 hover:text-slate-600 rounded-lg">
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleCreateLedger} className="p-6 space-y-4">
              <LedgerFormFields
                form={ledgerForm}
                setForm={setLedgerForm}
                groups={data.groups}
                companyId={companyId}
                onGroupCreated={async () => {
                  await fetchCoA();
                }}
              />

              <div className="flex justify-end gap-3 pt-4 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setIsNewLedgerOpen(false)}
                  className="px-4 py-2 border border-slate-200 text-slate-600 rounded-xl text-sm hover:bg-slate-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingLedger}
                  className="px-5 py-2 bg-indigo-600 hover:bg-indigo-700 text-white font-medium text-sm rounded-xl transition shadow-sm disabled:opacity-50"
                >
                  {savingLedger ? 'Saving...' : 'Create Ledger'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Edit Ledger Modal */}
      {editingLedger && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white w-full max-w-lg rounded-2xl shadow-xl border border-slate-200 overflow-hidden animate-in fade-in zoom-in-95">
            <div className="px-6 py-4 border-b border-slate-100 flex items-center justify-between bg-slate-50/50">
              <div>
                <p className="text-[10px] uppercase tracking-wider text-indigo-600 font-bold">Edit Account</p>
                <h3 className="text-lg font-bold text-slate-900">Edit Ledger: {editingLedger.ledger_name}</h3>
              </div>
              <button onClick={() => setEditingLedger(null)} className="p-1 text-slate-400 hover:text-slate-600 rounded-lg">
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleUpdateLedger} className="p-6 space-y-4">
              <LedgerFormFields
                form={editLedgerForm}
                setForm={setEditLedgerForm}
                groups={data.groups}
                companyId={companyId}
                editingLedger={editingLedger}
                alterWarning={ledgerAlterWarning}
                confirmImpact={confirmLedgerImpact}
                onToggleConfirmImpact={setConfirmLedgerImpact}
                onGroupCreated={async () => {
                  await fetchCoA();
                }}
              />

              <div className="flex justify-end gap-3 pt-3 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setEditingLedger(null)}
                  className="px-4 py-2 border border-slate-200 text-slate-600 rounded-xl text-sm hover:bg-slate-50 transition"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingEditLedger}
                  className="px-5 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-sm font-semibold transition disabled:opacity-50"
                >
                  {savingEditLedger ? 'Saving...' : 'Update Ledger'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Original Voucher Drill-down Modal */}
      {selectedVoucher && (
        <div className="fixed inset-0 bg-slate-950/60 backdrop-blur-sm z-60 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl shadow-2xl w-full max-w-2xl overflow-hidden border border-slate-200 animate-in zoom-in-95 duration-150">
            <div className="px-5 py-3.5 bg-linear-to-r from-[#f0f7ff] to-[#f8fbff] border-b border-[#bae6fd] text-slate-900 flex items-center justify-between">
              <div>
                <div className="flex items-center gap-2">
                  <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold border uppercase ${VOUCHER_TYPE_COLORS[selectedVoucher.voucher_type_code] || 'bg-slate-100 text-slate-700 border-slate-200'}`}>
                    {selectedVoucher.voucher_type_name}
                  </span>
                  <span className="font-mono text-sm font-bold text-slate-900">{selectedVoucher.voucher_number}</span>
                </div>
                <p className="text-[11px] text-slate-500 mt-0.5 flex items-center gap-2">
                  <Calendar className="w-3 h-3" />
                  <span>{selectedVoucher.voucher_date ? selectedVoucher.voucher_date.split('T')[0] : '—'}</span>
                  {selectedVoucher.branch_name && <span>· {selectedVoucher.branch_name}</span>}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedVoucher(null)}
                className="p-1 text-slate-400 hover:text-slate-700 rounded-lg"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-5 space-y-4">
              {voucherLoading ? (
                <div className="py-10 text-center text-slate-400 text-sm">Loading voucher lines...</div>
              ) : (
                <>
                  {selectedVoucher.narration && (
                    <div className="p-3 bg-[#f8fbff] border border-[#dce7f5] rounded-xl text-xs text-slate-700 flex items-start gap-2">
                      <FileText className="w-4 h-4 text-[#1d6ce0] shrink-0 mt-0.5" />
                      <div>
                        <span className="font-bold text-slate-900 block text-[11px] uppercase">Narration</span>
                        <span>{selectedVoucher.narration}</span>
                      </div>
                    </div>
                  )}

                  <div className="border border-slate-200 rounded-xl overflow-hidden">
                    <table className="w-full text-xs text-left">
                      <thead className="bg-slate-50 border-b border-slate-200 text-[10px] uppercase font-bold text-slate-500">
                        <tr>
                          <th className="px-3 py-2">Ledger Account</th>
                          <th className="px-3 py-2 text-right">Debit (₹)</th>
                          <th className="px-3 py-2 text-right">Credit (₹)</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {(selectedVoucher.lines || []).map((line) => (
                          <tr key={line.line_id} className="hover:bg-slate-50">
                            <td className="px-3 py-2.5">
                              <div className="font-semibold text-slate-900 flex items-center gap-1.5">
                                {Number(line.debit_amount) > 0 ? (
                                  <ArrowUpRight className="w-3.5 h-3.5 text-rose-500 shrink-0" />
                                ) : (
                                  <ArrowDownLeft className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
                                )}
                                <span>{line.ledger_name}</span>
                              </div>
                              {line.line_narration && (
                                <p className="text-[11px] text-slate-400 pl-5 mt-0.5">{line.line_narration}</p>
                              )}
                            </td>
                            <td className="px-3 py-2.5 text-right font-mono font-semibold text-rose-600 tabular-nums">
                              {Number(line.debit_amount) > 0 ? formatINR(line.debit_amount) : '—'}
                            </td>
                            <td className="px-3 py-2.5 text-right font-mono font-semibold text-emerald-600 tabular-nums">
                              {Number(line.credit_amount) > 0 ? formatINR(line.credit_amount) : '—'}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                      <tfoot className="bg-slate-50 border-t border-slate-200 font-bold text-slate-900 text-xs font-mono">
                        <tr>
                          <td className="px-3 py-2">TOTAL DOUBLE-ENTRY BALANCED</td>
                          <td className="px-3 py-2 text-right text-rose-700 tabular-nums">
                            {formatINR((selectedVoucher.lines || []).reduce((s, l) => s + Number(l.debit_amount || 0), 0))}
                          </td>
                          <td className="px-3 py-2 text-right text-emerald-700 tabular-nums">
                            {formatINR((selectedVoucher.lines || []).reduce((s, l) => s + Number(l.credit_amount || 0), 0))}
                          </td>
                        </tr>
                      </tfoot>
                    </table>
                  </div>
                </>
              )}
            </div>

            <div className="px-5 py-3 border-t border-slate-200 bg-slate-50 flex justify-end">
              <button
                type="button"
                onClick={() => setSelectedVoucher(null)}
                className="px-4 py-1.5 bg-slate-900 hover:bg-slate-800 text-white rounded-xl text-xs font-semibold transition"
              >
                Close Voucher View (Esc)
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Slim Keyboard Shortcut Footer */}
      <div className="bg-white/90 border border-[#dce7f5] rounded-xl px-4 py-2 text-[11px] text-slate-600 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <span><kbd className="px-1.5 py-0.5 rounded bg-[#f0f7ff] border border-[#dce7f5] font-mono text-[10px] text-[#0f2544]">↑</kbd> <kbd className="px-1.5 py-0.5 rounded bg-[#f0f7ff] border border-[#dce7f5] font-mono text-[10px] text-[#0f2544]">↓</kbd> Select row</span>
          <span><kbd className="px-1.5 py-0.5 rounded bg-[#f0f7ff] border border-[#dce7f5] font-mono text-[10px] text-[#0f2544]">Enter</kbd> Display Group / Statement</span>
          <span><kbd className="px-1.5 py-0.5 rounded bg-[#f0f7ff] border border-[#dce7f5] font-mono text-[10px] text-[#0f2544]">←</kbd> <kbd className="px-1.5 py-0.5 rounded bg-[#f0f7ff] border border-[#dce7f5] font-mono text-[10px] text-[#0f2544]">→</kbd> Collapse / Expand</span>
          <span><kbd className="px-1.5 py-0.5 rounded bg-[#f0f7ff] border border-[#dce7f5] font-mono text-[10px] text-[#0f2544]">A</kbd> Alter</span>
          <span><kbd className="px-1.5 py-0.5 rounded bg-[#f0f7ff] border border-[#dce7f5] font-mono text-[10px] text-[#0f2544]">Alt+C</kbd> New Group</span>
          <span><kbd className="px-1.5 py-0.5 rounded bg-[#f0f7ff] border border-[#dce7f5] font-mono text-[10px] text-[#0f2544]">Alt+L</kbd> New Ledger</span>
          <span><kbd className="px-1.5 py-0.5 rounded bg-[#f0f7ff] border border-[#dce7f5] font-mono text-[10px] text-[#0f2544]">/</kbd> Search</span>
        </div>
        <span className="text-slate-400">Esc closes modal</span>
      </div>
    </div>
  );
};

export default ChartOfAccounts;
