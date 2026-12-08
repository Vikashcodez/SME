import React, { useState, useMemo, useRef, useEffect, useCallback } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import {
  Search,
  Database,
  Network,
  Wallet,
  Users,
  CalendarRange,
  FileText,
  Boxes,
  Package,
  Briefcase,
  Factory,
  UserCheck,
  ShieldCheck,
  Building2,
  ShoppingCart,
  Receipt,
  CreditCard,
  ArrowRightLeft,
  BookOpen,
  Landmark,
  Truck,
  RefreshCw,
  BarChart3,
  TrendingUp,
  Scale,
  LayoutDashboard,
  Layers,
  FileSpreadsheet,
  ChevronRight,
  ChevronDown
} from 'lucide-react';
import { GATEWAY_GROUPS } from '../../config/gatewayMenu';

const ICON_MAP = {
  Database,
  Network,
  Wallet,
  Users,
  CalendarRange,
  FileText,
  Boxes,
  Package,
  Briefcase,
  Factory,
  UserCheck,
  ShieldCheck,
  Building2,
  ShoppingCart,
  Receipt,
  CreditCard,
  ArrowRightLeft,
  BookOpen,
  Landmark,
  Truck,
  RefreshCw,
  BarChart3,
  TrendingUp,
  Scale,
  LayoutDashboard,
  Layers,
  FileSpreadsheet
};

const renderShortcutBadges = (keyStr, isSelected) => {
  if (isSelected && !keyStr) {
    return (
      <kbd className="px-2 py-0.5 rounded bg-white border border-[#bfd7f2] text-[#0f2544] font-medium text-[11px] shadow-2xs">
        Enter
      </kbd>
    );
  }
  if (!keyStr) return null;

  const parts = keyStr.split('+').map((p) => p.trim());
  return (
    <span className="inline-flex items-center gap-1 shrink-0">
      {parts.map((part, idx) => (
        <React.Fragment key={`${part}-${idx}`}>
          {idx > 0 && <span className="text-[11px] text-slate-400">+</span>}
          <kbd
            className={`min-w-[24px] px-1.5 py-0.5 text-center rounded border text-[11px] font-medium leading-tight ${
              isSelected
                ? 'bg-white border-[#bfd7f2] text-[#0f2544]'
                : 'bg-[#f8fafd] border-[#dce6f2] text-slate-600'
            }`}
          >
            {part}
          </kbd>
        </React.Fragment>
      ))}
    </span>
  );
};

const TectumGatewayMenu = ({
  commands = [],
  variant = 'page', // 'page' | 'dropdown'
  onClose,
  autoFocusSearch = false
}) => {
  const navigate = useNavigate();
  const location = useLocation();
  const [query, setQuery] = useState('');
  const [expandedGroups, setExpandedGroups] = useState({});
  const searchInputRef = useRef(null);
  const listContainerRef = useRef(null);

  const gatewayItems = useMemo(
    () => commands.filter((c) => c.gatewayGroup && GATEWAY_GROUPS.includes(c.gatewayGroup)),
    [commands]
  );

  // Build visible flat rows for keyboard arrow navigation
  const { groupedSections, flatRows } = useMemo(() => {
    const q = query.trim().toLowerCase();
    const sections = [];
    const flat = [];

    for (const groupName of GATEWAY_GROUPS) {
      const inGroup = gatewayItems.filter((item) => item.gatewayGroup === groupName);
      if (inGroup.length === 0) continue;

      if (q) {
        const matches = inGroup.filter(
          (item) =>
            item.label.toLowerCase().includes(q) ||
            (item.key && item.key.toLowerCase().includes(q)) ||
            (item.keywords && item.keywords.toLowerCase().includes(q)) ||
            groupName.toLowerCase().includes(q)
        );
        if (matches.length > 0) {
          const rows = matches.map((item) => ({ type: 'item', item }));
          sections.push({ groupName, rows });
          flat.push(...rows);
        }
      } else {
        const isExpanded = Boolean(expandedGroups[groupName]);
        const primaryItems = inGroup.filter((item) => item.primary);
        const extraItems = inGroup.filter((item) => !item.primary);
        const shownItems = isExpanded ? inGroup : primaryItems;
        const rows = shownItems.map((item) => ({ type: 'item', item }));
        if (extraItems.length > 0) {
          rows.push({
            type: 'toggle',
            groupName,
            expanded: isExpanded,
            extraCount: extraItems.length
          });
        }
        sections.push({ groupName, rows });
        flat.push(...rows);
      }
    }

    return { groupedSections: sections, flatRows: flat };
  }, [gatewayItems, query, expandedGroups]);

  // Default highlighted index: Sales voucher on initial Gateway page, or 0
  const defaultSelectedIdx = useMemo(() => {
    const salesIdx = flatRows.findIndex(
      (r) => r.type === 'item' && r.item.id === 'sales-voucher'
    );
    return salesIdx >= 0 ? salesIdx : 0;
  }, [flatRows]);

  const [selectedIndexState, setSelectedIndex] = useState(defaultSelectedIdx);
  const selectedIndex = useMemo(() => {
    if (flatRows.length === 0) return 0;
    if (selectedIndexState >= flatRows.length) return flatRows.length - 1;
    if (selectedIndexState < 0) return 0;
    return selectedIndexState;
  }, [selectedIndexState, flatRows.length]);

  // Focus search input when requested (dropdown open or `/` key)
  useEffect(() => {
    if (autoFocusSearch) {
      const t = setTimeout(() => searchInputRef.current?.focus(), 10);
      return () => clearTimeout(t);
    }
  }, [autoFocusSearch]);

  const activateRow = useCallback(
    (row) => {
      if (!row) return;
      if (row.type === 'toggle') {
        setExpandedGroups((prev) => ({ ...prev, [row.groupName]: !prev[row.groupName] }));
        return;
      }
      const item = row.item;
      if (item.voucherMode && location.pathname.includes('/voucher-entry')) {
        window.dispatchEvent(
          new CustomEvent('tectum:voucher-mode', {
            detail: { mode: item.voucherMode, acct: item.acct || '' }
          })
        );
      }
      navigate(item.path);
      onClose?.();
    },
    [location.pathname, navigate, onClose]
  );

  // Scroll highlighted row into view
  useEffect(() => {
    const activeEl = listContainerRef.current?.querySelector('[data-gw-active="true"]');
    if (activeEl) {
      activeEl.scrollIntoView({ block: 'nearest' });
    }
  }, [selectedIndex, query, expandedGroups]);

  // Keyboard navigation inside Gateway menu
  const handleKeyDown = useCallback(
    (e) => {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        e.stopPropagation();
        if (flatRows.length === 0) return;
        setSelectedIndex((prev) => (prev + 1) % flatRows.length);
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        e.stopPropagation();
        if (flatRows.length === 0) return;
        setSelectedIndex((prev) => (prev - 1 + flatRows.length) % flatRows.length);
      } else if (e.key === 'Enter') {
        if (flatRows.length > 0 && flatRows[selectedIndex]) {
          e.preventDefault();
          e.stopPropagation();
          activateRow(flatRows[selectedIndex]);
        }
      } else if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        if (query.trim()) {
          setQuery('');
          setSelectedIndex(defaultSelectedIdx);
        } else if (Object.values(expandedGroups).some(Boolean)) {
          setExpandedGroups({});
        } else if (variant === 'dropdown' && onClose) {
          onClose();
        }
      }
    },
    [flatRows, selectedIndex, activateRow, query, expandedGroups, variant, onClose, defaultSelectedIdx]
  );

  // Global `/` to focus search and Arrow/Enter navigation on Gateway landing page
  useEffect(() => {
    if (variant !== 'page') return;

    const onWindowKeyDown = (e) => {
      const target = e.target;
      const inOtherInput =
        target instanceof Element &&
        target !== searchInputRef.current &&
        target.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])');
      if (inOtherInput) return;
      if (document.querySelector('[data-tectum-open-overlay="true"]')) return;

      if (e.key === '/' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        searchInputRef.current?.focus();
        return;
      }

      if (['ArrowDown', 'ArrowUp', 'Enter'].includes(e.key) && !e.ctrlKey && !e.metaKey && !e.altKey) {
        handleKeyDown(e);
      } else if (e.key === 'Escape' && (query.trim() || Object.values(expandedGroups).some(Boolean))) {
        handleKeyDown(e);
      }
    };

    window.addEventListener('keydown', onWindowKeyDown, true);
    return () => window.removeEventListener('keydown', onWindowKeyDown, true);
  }, [variant, handleKeyDown, query, expandedGroups]);

  let runningRowIdx = -1;

  return (
    <div
      data-tectum-open-overlay={variant === 'dropdown' ? 'true' : undefined}
      onKeyDown={variant === 'dropdown' ? handleKeyDown : undefined}
      className={`bg-white border border-[#d4e3f4] rounded-xl shadow-[0_12px_36px_rgba(15,37,68,0.08)] overflow-hidden flex flex-col ${
        variant === 'dropdown' ? 'w-[370px] max-w-[calc(100vw-24px)] max-h-[78vh]' : 'w-full max-w-[420px]'
      }`}
    >
      {/* Header + Search */}
      <div className="px-5 pt-4 pb-3">
        <div className="flex items-center justify-between mb-3">
          <h2 className="text-[20px] font-bold tracking-tight text-[#0f2544]">Gateway</h2>
          {variant === 'dropdown' && (
            <span className="text-[11px] font-medium text-slate-400">Esc to close</span>
          )}
        </div>

        <div className="flex items-center gap-2.5 bg-[#f8fbff] border border-[#cfddef] focus-within:border-[#1d6ce0] focus-within:bg-white focus-within:ring-2 focus-within:ring-[#1d6ce0]/15 rounded-lg px-3 h-10 transition">
          <Search className="w-4 h-4 text-slate-400 shrink-0" />
          <input
            ref={searchInputRef}
            type="text"
            data-no-tally-enter="true"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setSelectedIndex(0);
            }}
            onKeyDown={(e) => {
              if (['ArrowDown', 'ArrowUp', 'Enter', 'Escape'].includes(e.key)) {
                handleKeyDown(e);
              }
            }}
            placeholder="Find a menu or action"
            aria-label="Find a menu or action"
            className="w-full bg-transparent text-[13px] text-[#0f2544] placeholder:text-slate-400 focus:outline-none"
          />
          <kbd className="w-6 h-6 rounded border border-[#d6e2f0] bg-white text-[11px] font-mono font-semibold text-slate-500 flex items-center justify-center shrink-0">
            /
          </kbd>
        </div>
      </div>

      {/* Grouped Vertical List */}
      <div
        ref={listContainerRef}
        className={`px-3 pb-3 overflow-y-auto ${variant === 'dropdown' ? 'max-h-[58vh]' : 'max-h-[64vh]'}`}
      >
        {groupedSections.length === 0 ? (
          <div className="py-8 text-center text-xs text-slate-400">
            No matching modules for &ldquo;{query}&rdquo;
          </div>
        ) : (
          groupedSections.map((section, sIdx) => (
            <div key={section.groupName} className={sIdx > 0 ? 'mt-3' : 'mt-1'}>
              <div className="px-2.5 pb-1.5 text-[10.5px] font-bold uppercase tracking-[0.08em] text-[#556b87]">
                {section.groupName}
              </div>
              <div className="divide-y divide-[#edf3fa]">
                {section.rows.map((row) => {
                  runningRowIdx += 1;
                  const rowIdx = runningRowIdx;
                  const isSelected = rowIdx === selectedIndex;

                  if (row.type === 'toggle') {
                    return (
                      <button
                        key={`toggle-${row.groupName}`}
                        type="button"
                        data-gw-active={isSelected ? 'true' : 'false'}
                        onMouseEnter={() => setSelectedIndex(rowIdx)}
                        onClick={() => activateRow(row)}
                        className={`w-full px-3 py-2 text-left flex items-center justify-between gap-2 rounded-lg text-[12.5px] transition ${
                          isSelected
                            ? 'bg-[#dfeeff] text-[#0b5ed7] font-semibold'
                            : 'text-[#47607f] hover:bg-[#f4f9ff]'
                        }`}
                      >
                        <span className="flex items-center gap-2.5 truncate">
                          {row.expanded ? (
                            <ChevronDown className="w-4 h-4 shrink-0 text-[#1d6ce0]" />
                          ) : (
                            <ChevronRight className="w-4 h-4 shrink-0 text-slate-400" />
                          )}
                          <span className="truncate">
                            {row.expanded
                              ? `Show fewer ${row.groupName.toLowerCase()}`
                              : `More ${row.groupName.toLowerCase()} (${row.extraCount})`}
                          </span>
                        </span>
                        <span className="text-[11px] text-slate-400 shrink-0">
                          {row.expanded ? 'Collapse' : 'Submenu'}
                        </span>
                      </button>
                    );
                  }

                  const { item } = row;
                  const Icon = ICON_MAP[item.icon] || FileText;

                  return (
                    <button
                      key={item.id}
                      type="button"
                      data-gw-active={isSelected ? 'true' : 'false'}
                      onMouseEnter={() => setSelectedIndex(rowIdx)}
                      onClick={() => activateRow(row)}
                      className={`w-full px-3 py-2.5 text-left flex items-center justify-between gap-2 rounded-lg text-[13.5px] transition ${
                        isSelected
                          ? 'bg-[#dfeeff] text-[#0b5ed7] font-semibold'
                          : 'text-[#0f2544] hover:bg-[#f4f9ff] font-medium'
                      }`}
                    >
                      <span className="flex items-center gap-3 min-w-0">
                        <Icon
                          className={`w-4 h-4 shrink-0 ${
                            isSelected ? 'text-[#0b5ed7]' : 'text-[#475d79]'
                          }`}
                        />
                        <span className="truncate">{item.label}</span>
                      </span>
                      {renderShortcutBadges(item.key, isSelected)}
                    </button>
                  );
                })}
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
};

export default TectumGatewayMenu;
