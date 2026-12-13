import { useState, useEffect, useRef, useMemo } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { useFinancialYear } from '../../context/FinancialYearContext';
import { useTallyKeyboard } from '../../context/TallyKeyboardContext';
import { branches as branchesApi } from '../../services/api';
import { buildGatewaySections } from '../../config/gatewayMenu';
import TectumGatewayMenu from './TectumGatewayMenu';
import { Building2, ChevronDown, CalendarRange, LogOut, Menu, Check } from 'lucide-react';

export const TectumLogoMark = ({ className = 'w-6 h-6' }) => (
  <svg viewBox="0 0 28 28" fill="none" className={className} aria-hidden="true">
    <path
      d="M4 5.5C4 4.67157 4.67157 4 5.5 4H22.5C23.3284 4 24 4.67157 24 5.5V8.5C24 9.32843 23.3284 10 22.5 10H16.5V22.5C16.5 23.3284 15.8284 24 15 24H12.5C11.6716 24 11 23.3284 11 22.5V10H5.5C4.67157 10 4 9.32843 4 8.5V5.5Z"
      fill="#0f2544"
    />
    <path d="M16.5 10H23.5L19.5 14H16.5V10Z" fill="#1d6ce0" />
  </svg>
);

const getUserInitials = (user) => {
  const first = (user?.first_name || '').trim();
  const last = (user?.last_name || '').trim();
  if (first && last) return `${first[0]}${last[0]}`.toUpperCase();
  if (first) return first.slice(0, 2).toUpperCase();
  const email = (user?.email || '').trim();
  if (email) return email.slice(0, 2).toUpperCase();
  return 'U';
};

const TectumWorkspaceHeader = ({ mode = 'company' }) => {
  const { user, logout, isSuperAdmin, isBranchAdmin, isEmployee } = useAuth();
  const { financialYears, activeFY, switchFinancialYear } = useFinancialYear();
  const tallyKb = useTallyKeyboard();
  const navigate = useNavigate();
  const location = useLocation();

  const companyId = user?.company_id;
  const effectiveMode =
    mode === 'super_admin' || isSuperAdmin
      ? 'super_admin'
      : mode === 'employee' || isEmployee
      ? 'employee'
      : mode === 'branch' || isBranchAdmin
      ? 'branch'
      : 'company';

  const homePath =
    effectiveMode === 'super_admin'
      ? '/dashboard'
      : effectiveMode === 'employee'
      ? '/employee-dashboard'
      : effectiveMode === 'branch'
      ? '/branch-dashboard'
      : '/company-dashboard';
  const fyConfigPath = effectiveMode === 'branch' ? '/branch/financial-year' : '/financial-year';

  // Gateway landing check: show Gateway dropdown on inner pages (and when ?view=overview)
  const searchParams = new URLSearchParams(location.search);
  const isGatewayLanding =
    ['/company-dashboard', '/branch-dashboard', '/dashboard', '/employee-dashboard'].includes(
      location.pathname
    ) && searchParams.get('view') !== 'overview';

  const [gatewayOpen, setGatewayOpen] = useState(false);
  const [gatewayInitialParent, setGatewayInitialParent] = useState(null);
  const [branchMenuOpen, setBranchMenuOpen] = useState(false);
  const [userMenuOpen, setUserMenuOpen] = useState(false);
  const [branchesList, setBranchesList] = useState([]);
  const [selectedBranchId, setSelectedBranchId] = useState(() => {
    if (user?.branch_id) return String(user.branch_id);
    if (companyId) return localStorage.getItem(`active_branch_id_${companyId}`) || '';
    return '';
  });

  const gatewayTriggerRef = useRef(null);
  const gatewayWrapRef = useRef(null);
  const branchWrapRef = useRef(null);
  const userWrapRef = useRef(null);

  // Close menus on route change (keyed via callback wrapper or pathname/search handler)
  const [lastNavKey, setLastNavKey] = useState(`${location.pathname}${location.search}`);
  const currentNavKey = `${location.pathname}${location.search}`;
  if (currentNavKey !== lastNavKey) {
    setLastNavKey(currentNavKey);
    if (gatewayOpen) setGatewayOpen(false);
    if (branchMenuOpen) setBranchMenuOpen(false);
    if (userMenuOpen) setUserMenuOpen(false);
  }

  // Load company branches for active branch display & selection
  useEffect(() => {
    if (!companyId) return;
    let active = true;
    branchesApi
      .getAll({ company_id: companyId })
      .then((res) => {
        if (!active) return;
        const list = res.data?.data || [];
        setBranchesList(list);
        if (user?.branch_id) {
          setSelectedBranchId(String(user.branch_id));
        } else {
          const saved = localStorage.getItem(`active_branch_id_${companyId}`);
          const validSaved = saved && list.some((b) => String(b.branch_id) === String(saved));
          const nextId = validSaved ? saved : list[0]?.branch_id ? String(list[0].branch_id) : '';
          if (nextId) {
            setSelectedBranchId(nextId);
            localStorage.setItem(`active_branch_id_${companyId}`, nextId);
          }
        }
      })
      .catch(() => {
        // Ignore branch fetch errors silently; fallback to user branch_name
      });
    return () => {
      active = false;
    };
  }, [companyId, user?.branch_id]);

  // Outside click closes dropdowns
  useEffect(() => {
    const onMouseDown = (e) => {
      if (gatewayWrapRef.current && !gatewayWrapRef.current.contains(e.target)) {
        setGatewayOpen(false);
      }
      if (branchWrapRef.current && !branchWrapRef.current.contains(e.target)) {
        setBranchMenuOpen(false);
      }
      if (userWrapRef.current && !userWrapRef.current.contains(e.target)) {
        setUserMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onMouseDown);
    return () => document.removeEventListener('mousedown', onMouseDown);
  }, []);

  // Close open header menus on Escape and restore focus to Gateway trigger; Alt+1..6 opens parent menu directly
  const parentIdByDigit = useMemo(() => {
    const sections = buildGatewaySections(tallyKb?.routes || []);
    const map = new Map();
    sections.forEach((sec) => {
      sec.entries.forEach((entry) => {
        if (entry.type === 'parent' && entry.digit) {
          map.set(entry.digit, entry.id);
        }
      });
    });
    return map;
  }, [tallyKb?.routes]);

  useEffect(() => {
    if (isGatewayLanding || gatewayOpen) return;
    const onShortcut = (e) => {
      if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      if (!parentIdByDigit.has(e.key)) return;
      if (document.querySelector('[data-tectum-open-overlay="true"]')) return;
      e.preventDefault();
      e.stopPropagation();
      setBranchMenuOpen(false);
      setUserMenuOpen(false);
      setGatewayInitialParent(parentIdByDigit.get(e.key));
      setGatewayOpen(true);
    };
    window.addEventListener('keydown', onShortcut, true);
    return () => window.removeEventListener('keydown', onShortcut, true);
  }, [isGatewayLanding, gatewayOpen, parentIdByDigit]);

  useEffect(() => {
    if (!gatewayOpen && !branchMenuOpen && !userMenuOpen) return;
    const onKeyDown = (e) => {
      if (e.key !== 'Escape') return;
      if (branchMenuOpen) {
        e.preventDefault();
        setBranchMenuOpen(false);
      } else if (userMenuOpen) {
        e.preventDefault();
        setUserMenuOpen(false);
      } else if (gatewayOpen) {
        e.preventDefault();
        setGatewayOpen(false);
        setGatewayInitialParent(null);
        setTimeout(() => gatewayTriggerRef.current?.focus(), 0);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [gatewayOpen, branchMenuOpen, userMenuOpen]);

  const activeBranchObj = useMemo(
    () => branchesList.find((b) => String(b.branch_id) === String(selectedBranchId)) || null,
    [branchesList, selectedBranchId]
  );

  const activeBranchName =
    effectiveMode === 'super_admin'
      ? 'Platform Console'
      : effectiveMode === 'employee'
      ? user?.department || user?.company_name || 'Staff Desk'
      : effectiveMode === 'company'
      ? (activeBranchObj
          ? `Company Admin · #${activeBranchObj.branch_id} ${activeBranchObj.branch_name}`
          : user?.company_name || 'Company Admin')
      : activeBranchObj?.branch_name ||
        user?.branch_name ||
        user?.company_name ||
        'Branch';

  const canSwitchBranch =
    effectiveMode === 'company' && !user?.branch_id && branchesList.length > 1;

  const handleSelectBranch = (branchId) => {
    const idStr = String(branchId);
    setSelectedBranchId(idStr);
    if (companyId) {
      localStorage.setItem(`active_branch_id_${companyId}`, idStr);
    }
    window.dispatchEvent(new CustomEvent('tectum:branch-change', { detail: { branchId: idStr } }));
    setBranchMenuOpen(false);
  };

  const closeGatewayAndRestoreFocus = () => {
    setGatewayOpen(false);
    setGatewayInitialParent(null);
    setTimeout(() => gatewayTriggerRef.current?.focus(), 0);
  };

  const handleLogout = () => {
    setUserMenuOpen(false);
    logout();
    navigate('/login');
  };

  const initials = getUserInitials(user);
  const displayName = user?.first_name
    ? `${user.first_name} ${user.last_name || ''}`.trim()
    : user?.email ||
      (effectiveMode === 'super_admin'
        ? 'Super Admin'
        : effectiveMode === 'employee'
        ? 'Employee'
        : effectiveMode === 'branch'
        ? 'Branch Admin'
        : 'Company Admin');
  const roleLabel =
    effectiveMode === 'super_admin'
      ? 'Super Admin'
      : effectiveMode === 'employee'
      ? user?.role || 'Staff'
      : effectiveMode === 'branch'
      ? 'Branch Admin'
      : 'Company Admin';

  return (
    <header className="tectum-header h-12 min-h-[48px] bg-white border-b border-[#dbe7f5] px-4 sm:px-6 flex items-center justify-between gap-3 sticky top-0 z-40">
      {/* LEFT: Brand Mark + TectumSME + Inner-page Gateway Dropdown */}
      <div className="flex items-center gap-3 min-w-0">
        <button
          type="button"
          onClick={() => navigate(homePath)}
          className="flex items-center gap-2 text-left rounded-md py-1 px-1 -ml-1 hover:bg-[#f4f9ff] transition shrink-0"
          title="Go to TectumSME Gateway"
        >
          <TectumLogoMark className="w-5 h-5 shrink-0" />
          <span className="text-[16px] font-bold tracking-tight text-[#0f2544] leading-none">
            TectumSME
          </span>
        </button>

        {!isGatewayLanding && (
          <>
            <span className="h-5 w-px bg-[#dce6f2] shrink-0" aria-hidden="true" />
            <div ref={gatewayWrapRef} className="relative">
              <button
                ref={gatewayTriggerRef}
                type="button"
                onClick={() => {
                  setGatewayInitialParent(null);
                  setGatewayOpen((prev) => !prev);
                }}
                aria-expanded={gatewayOpen}
                aria-haspopup="menu"
                className={`inline-flex items-center gap-1.5 h-8 px-2.5 rounded-lg border text-[12.5px] font-medium transition ${
                  gatewayOpen
                    ? 'bg-[#e8f2ff] border-[#1d6ce0] text-[#0b5ed7]'
                    : 'bg-white border-[#d6e2f0] text-[#0f2544] hover:bg-[#f4f9ff] hover:border-[#b9cde6]'
                }`}
              >
                <Menu className="w-3.5 h-3.5 text-[#475d79]" />
                <span>Gateway</span>
                <ChevronDown className="w-3.5 h-3.5 text-slate-400" />
              </button>

              {gatewayOpen && (
                <div className="absolute left-0 top-[calc(100%+8px)] z-50">
                  <TectumGatewayMenu
                    key={gatewayInitialParent || 'root'}
                    commands={tallyKb?.routes || []}
                    variant="dropdown"
                    initialParentId={gatewayInitialParent}
                    autoFocusSearch
                    onClose={closeGatewayAndRestoreFocus}
                  />
                </div>
              )}
            </div>
          </>
        )}
      </div>

      {/* RIGHT: Financial Year Switcher + Active Branch + User Avatar */}
      <div className="flex items-center gap-2.5 sm:gap-3 shrink-0">
        {effectiveMode !== 'super_admin' && financialYears.length > 0 && activeFY && (
          <>
            <div
              className="inline-flex items-center gap-1.5 h-8 px-2.5 rounded-lg bg-[#f4f8fe] border border-[#d6e2f0] hover:border-[#1d6ce0] text-[12.5px] font-semibold text-[#0f2544] transition"
              title="Switch Financial Year (including previous imported years)"
            >
              <CalendarRange className="w-3.5 h-3.5 text-[#1d6ce0] shrink-0" />
              <select
                data-native-select="true"
                aria-label="Switch Financial Year"
                value={String(activeFY.financial_year_id)}
                onChange={(e) => switchFinancialYear(e.target.value, true)}
                className="bg-transparent text-[#0f2544] font-semibold focus:outline-none cursor-pointer pr-1"
              >
                {financialYears.map((fy) => (
                  <option key={fy.financial_year_id} value={fy.financial_year_id}>
                    {fy.year_label}
                  </option>
                ))}
              </select>
            </div>
            <span className="h-5 w-px bg-[#dce6f2] shrink-0" aria-hidden="true" />
          </>
        )}

        {/* Branch Indicator / Switcher */}
        <div ref={branchWrapRef} className="relative">
          {canSwitchBranch ? (
            <button
              type="button"
              onClick={() => setBranchMenuOpen((prev) => !prev)}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-[13px] font-medium text-[#0f2544] hover:bg-[#f4f9ff] transition"
              title="Active Branch"
            >
              <Building2 className="w-4 h-4 text-[#475d79] shrink-0" />
              <span className="max-w-[140px] sm:max-w-[200px] truncate">{activeBranchName}</span>
              <ChevronDown className="w-3.5 h-3.5 text-slate-400 shrink-0" />
            </button>
          ) : (
            <div
              className="inline-flex items-center gap-1.5 px-2 py-1 rounded-lg text-[13px] font-medium text-[#0f2544]"
              title={user?.company_name ? `${user.company_name} · ${activeBranchName}` : activeBranchName}
            >
              <Building2 className="w-4 h-4 text-[#475d79] shrink-0" />
              <span className="max-w-[140px] sm:max-w-[280px] truncate">{activeBranchName}</span>
            </div>
          )}

          {branchMenuOpen && canSwitchBranch && (
            <div
              data-tectum-open-overlay="true"
              className="absolute right-0 top-[calc(100%+6px)] w-60 bg-white border border-[#d6e2f0] rounded-xl shadow-lg p-1.5 z-50"
            >
              <div className="px-2.5 py-1.5 text-[10.5px] font-bold uppercase tracking-wider text-slate-400">
                Active Branch
              </div>
              <div className="max-h-60 overflow-y-auto space-y-0.5">
                {branchesList.map((b) => {
                  const isCurrent = String(b.branch_id) === String(selectedBranchId);
                  return (
                    <button
                      key={b.branch_id}
                      type="button"
                      onClick={() => handleSelectBranch(b.branch_id)}
                      className={`w-full px-2.5 py-1.5 rounded-lg text-left text-xs flex items-center justify-between gap-2 transition ${
                        isCurrent
                          ? 'bg-[#e8f2ff] text-[#0b5ed7] font-semibold'
                          : 'text-slate-700 hover:bg-[#f4f9ff]'
                      }`}
                    >
                      <span className="truncate">{b.branch_name}</span>
                      {isCurrent && <Check className="w-3.5 h-3.5 shrink-0" />}
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        <span className="h-5 w-px bg-[#dce6f2] shrink-0" aria-hidden="true" />

        {/* User Avatar & Profile Menu */}
        <div ref={userWrapRef} className="relative">
          <button
            type="button"
            onClick={() => setUserMenuOpen((prev) => !prev)}
            className="w-8 h-8 rounded-full bg-[#dceafe] hover:bg-[#cde2fd] text-[#0b5ed7] border border-[#bfd7f2] flex items-center justify-center text-[12px] font-bold transition shrink-0"
            aria-label="User menu"
            title={displayName}
          >
            {initials}
          </button>

          {userMenuOpen && (
            <div
              data-tectum-open-overlay="true"
              className="absolute right-0 top-[calc(100%+8px)] w-64 bg-white border border-[#d6e2f0] rounded-xl shadow-lg p-2 z-50"
            >
              <div className="px-2.5 py-2 border-b border-slate-100">
                <div className="text-xs font-bold text-[#0f2544] truncate">{displayName}</div>
                {user?.email && (
                  <div className="text-[11px] text-slate-500 truncate mt-0.5">{user.email}</div>
                )}
                <div className="mt-1.5 flex items-center gap-1.5 flex-wrap">
                  <span className="px-2 py-0.5 rounded bg-[#f0f7ff] border border-[#bae6fd] text-[#0b5ed7] text-[10px] font-semibold">
                    {roleLabel}
                  </span>
                  {user?.company_name && (
                    <span className="px-2 py-0.5 rounded bg-slate-100 text-slate-600 text-[10px] font-medium truncate max-w-[140px]">
                      {user.company_name}
                    </span>
                  )}
                </div>
              </div>

              {financialYears.length > 0 && activeFY && (
                <div className="px-2.5 py-2 border-b border-slate-100 space-y-1.5">
                  <div className="flex items-center justify-between">
                    <span className="text-[10.5px] font-bold uppercase tracking-wider text-slate-400 flex items-center gap-1">
                      <CalendarRange className="w-3 h-3 text-[#1d6ce0]" /> Financial Year
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setUserMenuOpen(false);
                        navigate(fyConfigPath);
                      }}
                      className="text-[11px] font-semibold text-[#0b5ed7] hover:underline"
                    >
                      Configure
                    </button>
                  </div>
                  <select
                    data-native-select="true"
                    value={String(activeFY.financial_year_id)}
                    onChange={(e) => switchFinancialYear(e.target.value, true)}
                    className="w-full px-2 py-1.5 bg-[#f8fbff] border border-[#d6e2f0] rounded-lg text-xs font-semibold text-[#0f2544] focus:outline-none focus:border-[#1d6ce0]"
                  >
                    {financialYears.map((fy) => (
                      <option key={fy.financial_year_id} value={fy.financial_year_id}>
                        {fy.year_label}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div className="pt-1.5">
                <button
                  type="button"
                  onClick={handleLogout}
                  className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-xs font-semibold text-rose-600 hover:bg-rose-50 transition"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  Sign Out
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </header>
  );
};

export default TectumWorkspaceHeader;
