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
  ArrowLeft,
  ChevronRight,
  PlusCircle,
  FolderTree,
  FileCode2
} from 'lucide-react';
import { buildGatewaySections, getQuickAccessItems } from '../../config/gatewayMenu';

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
  FileSpreadsheet,
  PlusCircle,
  FolderTree,
  FileCode2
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

const matchesQuery = (item, q) =>
  item.label?.toLowerCase().includes(q) ||
  (item.key && item.key.toLowerCase().includes(q)) ||
  (item.keywords && item.keywords.toLowerCase().includes(q));

const TectumGatewayMenu = ({
  commands = [],
  variant = 'page', // 'page' | 'dropdown'
  initialParentId = null,
  onClose,
  autoFocusSearch = false
}) => {
  const navigate = useNavigate();
  const location = useLocation();
  const [query, setQuery] = useState('');
  const [activeParentId, setActiveParentId] = useState(initialParentId);
  const searchInputRef = useRef(null);
  const listContainerRef = useRef(null);

  const rawSections = useMemo(() => buildGatewaySections(commands), [commands]);
  const dropdownQuickItems = useMemo(
    () => (variant === 'dropdown' ? getQuickAccessItems(commands).slice(0, 6) : []),
    [variant, commands]
  );

  // O(1) lookup for parent menus by id and digit shortcut (1..6)
  const { parentById, parentByDigit } = useMemo(() => {
    const byId = new Map();
    const byDigit = new Map();
    rawSections.forEach((sec) => {
      sec.entries.forEach((entry) => {
        if (entry.type === 'parent') {
          byId.set(entry.id, { sectionName: sec.groupName, parent: entry });
          if (entry.digit) {
            byDigit.set(entry.digit, entry.id);
          }
        }
      });
    });
    return { parentById: byId, parentByDigit: byDigit };
  }, [rawSections]);

  const activeParentInfo = activeParentId ? parentById.get(activeParentId) || null : null;

  // Build visible menu sections + flat keyboard navigation list
  const { visibleSections, flatRows } = useMemo(() => {
    const q = query.trim().toLowerCase();
    const sections = [];
    const flat = [];

    // 1. Inside a Parent Menu -> show ONLY its Child Menus in the same menu panel
    if (activeParentInfo) {
      const { parent, sectionName } = activeParentInfo;
      const children = q ? parent.children.filter((c) => matchesQuery(c, q)) : parent.children;

      if (children.length > 0) {
        const rows = children.map((child) => {
          const row = {
            type: 'item',
            item: child,
            rowKey: `sub-${parent.id}-${child.id}`
          };
          flat.push(row);
          return row;
        });
        sections.push({
          groupName: `${sectionName} · ${parent.label}`,
          rows
        });
      }
      return { visibleSections: sections, flatRows: flat };
    }

    // 2. Root Gateway search -> match Parent Menus + Child Menus across sections
    if (q) {
      const seenPaths = new Set();
      for (const sec of rawSections) {
        const rows = [];
        for (const entry of sec.entries) {
          if (entry.type === 'parent') {
            if (matchesQuery(entry, q)) {
              const pRow = { type: 'parent', parent: entry, rowKey: `q-p-${entry.id}` };
              rows.push(pRow);
              flat.push(pRow);
            }
            for (const child of entry.children) {
              if (matchesQuery(child, q) && !seenPaths.has(`${child.path}::${child.label}`)) {
                seenPaths.add(`${child.path}::${child.label}`);
                const cRow = {
                  type: 'item',
                  item: child,
                  parentHint: entry.label,
                  rowKey: `q-c-${entry.id}-${child.id}`
                };
                rows.push(cRow);
                flat.push(cRow);
              }
            }
          } else if (
            matchesQuery(entry.item, q) &&
            !seenPaths.has(`${entry.item.path}::${entry.item.label}`)
          ) {
            seenPaths.add(`${entry.item.path}::${entry.item.label}`);
            const row = { type: 'item', item: entry.item, rowKey: `q-i-${entry.item.id}` };
            rows.push(row);
            flat.push(row);
          }
        }
        if (rows.length > 0) {
          sections.push({ groupName: sec.groupName, rows });
        }
      }
      return { visibleSections: sections, flatRows: flat };
    }

    // 3. Default Root Gateway -> display ALL Parent Menus with their own shortcuts
    for (const sec of rawSections) {
      const rows = sec.entries.map((entry) => {
        if (entry.type === 'parent') {
          const row = { type: 'parent', parent: entry, rowKey: `parent-${entry.id}` };
          flat.push(row);
          return row;
        }
        const row = { type: 'item', item: entry.item, rowKey: `item-${entry.item.id}` };
        flat.push(row);
        return row;
      });
      if (rows.length > 0) {
        sections.push({ groupName: sec.groupName, rows });
      }
    }

    return { visibleSections: sections, flatRows: flat };
  }, [rawSections, activeParentInfo, query]);

  const [selectedIndexState, setSelectedIndex] = useState(0);
  const selectedIndex = useMemo(() => {
    if (flatRows.length === 0) return 0;
    if (selectedIndexState >= flatRows.length) return flatRows.length - 1;
    if (selectedIndexState < 0) return 0;
    return selectedIndexState;
  }, [selectedIndexState, flatRows.length]);

  const rowIndexMap = useMemo(() => {
    const m = new Map();
    flatRows.forEach((r, idx) => m.set(r.rowKey, idx));
    return m;
  }, [flatRows]);

  // Focus search input when requested (dropdown open or `/` key)
  useEffect(() => {
    if (autoFocusSearch) {
      const t = setTimeout(() => searchInputRef.current?.focus(), 10);
      return () => clearTimeout(t);
    }
  }, [autoFocusSearch]);

  const enterParentMenu = useCallback((parentId) => {
    setActiveParentId(parentId);
    setQuery('');
    setSelectedIndex(0);
  }, []);

  const exitParentMenu = useCallback(() => {
    const previousParentId = activeParentId;
    setActiveParentId(null);
    setQuery('');
    if (previousParentId) {
      let idx = 0;
      for (const sec of rawSections) {
        for (const entry of sec.entries) {
          if (entry.type === 'parent' && entry.id === previousParentId) {
            setSelectedIndex(idx);
            return;
          }
          idx += 1;
        }
      }
    }
    setSelectedIndex(0);
  }, [activeParentId, rawSections]);

  const navigateToItem = useCallback(
    (item) => {
      if (!item) return;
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

  const activateRow = useCallback(
    (row) => {
      if (!row) return;
      if (row.type === 'parent') {
        enterParentMenu(row.parent.id);
        return;
      }
      navigateToItem(row.item);
    },
    [enterParentMenu, navigateToItem]
  );

  // Scroll highlighted row into view
  useEffect(() => {
    const activeEl = listContainerRef.current?.querySelector('[data-gw-active="true"]');
    if (activeEl) {
      activeEl.scrollIntoView({ block: 'nearest' });
    }
  }, [selectedIndex, query, activeParentId]);

  // Keyboard navigation inside Gateway & Submenus
  const handleKeyDown = useCallback(
    (e) => {
      const activeRow = flatRows[selectedIndex];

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
      } else if (e.key === 'ArrowRight' && activeRow?.type === 'parent') {
        e.preventDefault();
        e.stopPropagation();
        enterParentMenu(activeRow.parent.id);
      } else if (e.key === 'ArrowLeft' && activeParentInfo) {
        const inSearchWithText =
          document.activeElement === searchInputRef.current && query.length > 0;
        if (!inSearchWithText) {
          e.preventDefault();
          e.stopPropagation();
          exitParentMenu();
        }
      } else if (e.key === 'Enter') {
        if (activeRow) {
          e.preventDefault();
          e.stopPropagation();
          activateRow(activeRow);
        }
      } else if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        if (query.trim()) {
          setQuery('');
          setSelectedIndex(0);
        } else if (activeParentInfo) {
          exitParentMenu();
        } else if (variant === 'dropdown' && onClose) {
          onClose();
        }
      }
    },
    [
      flatRows,
      selectedIndex,
      enterParentMenu,
      activeParentInfo,
      query,
      exitParentMenu,
      activateRow,
      variant,
      onClose
    ]
  );

  // Capture keyboard shortcuts: `/`, Arrows, Enter, Esc, and Parent Menu shortcuts (`Alt+1`..`Alt+6` or `1`..`6`)
  useEffect(() => {
    const onWindowKeyDown = (e) => {
      const target = e.target;
      const inSearchInput = target === searchInputRef.current;
      const inOtherInput =
        target instanceof Element &&
        !inSearchInput &&
        target.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])');
      if (inOtherInput) return;

      // On Gateway landing page, yield if any modal or header dropdown is open above it
      if (variant === 'page' && document.querySelector('[data-tectum-open-overlay="true"]')) {
        return;
      }

      if (e.key === '/' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        e.stopPropagation();
        searchInputRef.current?.focus();
        return;
      }

      // Parent menu shortcuts: Alt+1..Alt+6 (works even in search) or 1..6 (when not typing in search)
      if (!e.ctrlKey && !e.metaKey && (e.altKey || !inSearchInput) && parentByDigit.has(e.key)) {
        e.preventDefault();
        e.stopPropagation();
        enterParentMenu(parentByDigit.get(e.key));
        return;
      }

      if (
        ['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight', 'Enter'].includes(e.key) &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey
      ) {
        handleKeyDown(e);
      } else if (
        e.key === 'Escape' &&
        (variant === 'dropdown' || query.trim() || activeParentInfo)
      ) {
        handleKeyDown(e);
      }
    };

    window.addEventListener('keydown', onWindowKeyDown, true);
    return () => window.removeEventListener('keydown', onWindowKeyDown, true);
  }, [variant, handleKeyDown, query, activeParentInfo, parentByDigit, enterParentMenu]);

  return (
    <div
      data-tectum-open-overlay={variant === 'dropdown' ? 'true' : undefined}
      className={`bg-white border border-[#d4e3f4] rounded-xl shadow-[0_12px_36px_rgba(15,37,68,0.08)] overflow-hidden flex flex-col ${
        variant === 'dropdown'
          ? 'w-[390px] max-w-[calc(100vw-24px)] max-h-[80vh]'
          : 'w-full max-w-[430px]'
      }`}
    >
      {/* Header + Search */}
      <div className="px-5 pt-4 pb-3 border-b border-[#edf3fa]">
        <div className="flex items-center justify-between gap-2 mb-3">
          {activeParentInfo ? (
            <div className="flex items-center gap-2 min-w-0">
              <button
                type="button"
                onClick={exitParentMenu}
                title="Back to Gateway (Esc)"
                className="inline-flex items-center gap-1 px-2 py-1 -ml-1.5 rounded-md text-xs font-semibold text-[#1d6ce0] bg-[#eff6ff] hover:bg-[#dfeeff] border border-[#cde0f7] transition shrink-0"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>Gateway</span>
              </button>
              <span className="text-slate-300 text-sm">/</span>
              <h2 className="text-[19px] font-bold tracking-tight text-[#0f2544] truncate">
                {activeParentInfo.parent.label}
              </h2>
            </div>
          ) : (
            <h2 className="text-[20px] font-bold tracking-tight text-[#0f2544]">Gateway</h2>
          )}

          {activeParentInfo ? (
            <button
              type="button"
              onClick={exitParentMenu}
              className="text-[11px] font-medium text-slate-400 hover:text-[#0f2544] shrink-0"
            >
              Esc to back
            </button>
          ) : variant === 'dropdown' ? (
            <span className="text-[11px] font-medium text-slate-400 shrink-0">Esc to close</span>
          ) : null}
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
            placeholder={
              activeParentInfo
                ? `Find in ${activeParentInfo.parent.label}...`
                : 'Find a menu or action'
            }
            aria-label={
              activeParentInfo
                ? `Find in ${activeParentInfo.parent.label}`
                : 'Find a menu or action'
            }
            className="w-full bg-transparent text-[13px] text-[#0f2544] placeholder:text-slate-400 focus:outline-none"
          />
          <kbd className="w-6 h-6 rounded border border-[#d6e2f0] bg-white text-[11px] font-mono font-semibold text-slate-500 flex items-center justify-center shrink-0">
            /
          </kbd>
        </div>
      </div>

      {/* Menu List: either Root Parent Menus or Selected Parent's Child Submenus */}
      <div
        ref={listContainerRef}
        className={`px-3 py-2.5 overflow-y-auto ${variant === 'dropdown' ? 'max-h-[58vh]' : 'max-h-[64vh]'}`}
      >
        {visibleSections.length === 0 ? (
          <div className="py-8 text-center text-xs text-slate-400">
            No matching items for &ldquo;{query}&rdquo;
          </div>
        ) : (
          visibleSections.map((section, sIdx) => (
            <div key={section.groupName} className={sIdx > 0 ? 'mt-3' : 'mt-0.5'}>
              <div className="px-2.5 pb-1.5 text-[10.5px] font-bold uppercase tracking-[0.08em] text-[#556b87]">
                {section.groupName}
              </div>

              <div className="divide-y divide-[#edf3fa]">
                {section.rows.map((row) => {
                  const rowIdx = rowIndexMap.get(row.rowKey) ?? -1;
                  const isSelected = rowIdx === selectedIndex;

                  if (row.type === 'parent') {
                    const ParentIcon = ICON_MAP[row.parent.icon] || Database;
                    return (
                      <button
                        key={row.rowKey}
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
                          <ParentIcon
                            className={`w-4 h-4 shrink-0 ${
                              isSelected ? 'text-[#0b5ed7]' : 'text-[#475d79]'
                            }`}
                          />
                          <span className="truncate">{row.parent.label}</span>
                        </span>
                        <span className="flex items-center gap-2 shrink-0">
                          {renderShortcutBadges(row.parent.key, isSelected)}
                          <ChevronRight
                            className={`w-4 h-4 ${
                              isSelected ? 'text-[#0b5ed7]' : 'text-slate-400'
                            }`}
                          />
                        </span>
                      </button>
                    );
                  }

                  const { item } = row;
                  const Icon = ICON_MAP[item.icon] || FileText;

                  return (
                    <button
                      key={row.rowKey}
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
                        {row.parentHint && (
                          <span className="text-[10.5px] px-1.5 py-0.5 rounded bg-[#eff6ff] text-[#1d6ce0] border border-[#d6e4f5] shrink-0">
                            {row.parentHint}
                          </span>
                        )}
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

      {variant === 'dropdown' && dropdownQuickItems.length > 0 && (
        <div className="px-3 py-2 bg-[#f7fbff] border-t border-[#e3edf8]">
          <div className="text-[10px] font-bold uppercase tracking-[0.07em] text-[#556b87] mb-1.5">
            Quick Access
          </div>
          <div className="flex flex-wrap gap-1">
            {dropdownQuickItems.map((item) => (
              <button
                key={`dd-qa-${item.id}`}
                type="button"
                onClick={() => navigateToItem(item)}
                className="inline-flex items-center gap-1 px-2 py-1 rounded bg-white hover:bg-[#dfeeff] border border-[#d6e4f5] hover:border-[#1d6ce0] text-[11px] font-medium text-[#0f2544] hover:text-[#0b5ed7] transition"
              >
                <kbd className="px-1 py-0.2 rounded bg-[#f4f9ff] border border-[#d0e0f3] text-[10px] font-mono font-semibold text-[#1d6ce0]">
                  {item.key}
                </kbd>
                <span>{item.quickLabel || item.label}</span>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};

export default TectumGatewayMenu;
