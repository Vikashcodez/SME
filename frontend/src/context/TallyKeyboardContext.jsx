import React, { createContext, useContext, useEffect, useMemo, useRef, useState, useCallback } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from './AuthContext';
import { Search, ArrowRight, Keyboard, X } from 'lucide-react';
import toast from 'react-hot-toast';

const TallyKeyboardContext = createContext(null);

export const useTallyKeyboard = () => useContext(TallyKeyboardContext);

const HOTKEY_ROUTES = (prefix, role) => {
  if (role === 'super_admin') {
    return [
      { key: 'H', label: 'Platform Overview', path: '/dashboard', group: 'Platform' },
      { key: 'C', label: 'Companies Directory', path: '/companies', group: 'Platform' },
      { key: 'I', label: 'Data Import / Export', path: '/super-admin/data-import-export', group: 'Data' }
    ];
  }
  if (role === 'employee') {
    return [
      { key: 'H', label: 'My Workspace', path: '/employee-dashboard', group: 'Desk' },
      { key: 'P', label: 'Payroll & Form-16', path: '/employee/compliance', group: 'Statutory' }
    ];
  }
  const dashPath = role === 'branch_admin' ? '/branch-dashboard' : '/company-dashboard';
  const items = [
    { key: 'H', label: 'Finance Dashboard', path: dashPath, group: 'Gateway' },
    { key: 'V', label: 'Tally Voucher Entry (All)', path: `${prefix}/voucher-entry`, group: 'Tally' },
    { key: 'F9', label: 'Purchase / GRN Inward Voucher', path: `${prefix}/voucher-entry?mode=PURCHASE_INWARD`, group: 'F-Key', voucherMode: 'PURCHASE_INWARD' },
    { key: 'F8', label: 'Sales Outward Voucher', path: `${prefix}/voucher-entry?mode=SALES_OUTWARD`, group: 'F-Key', voucherMode: 'SALES_OUTWARD' },
    { key: 'F6', label: 'Receipt Voucher', path: `${prefix}/voucher-entry?mode=RECEIPT`, group: 'F-Key', voucherMode: 'RECEIPT' },
    { key: 'F5', label: 'Payment Voucher', path: `${prefix}/voucher-entry?mode=PAYMENT`, group: 'F-Key', voucherMode: 'PAYMENT' },
    { key: 'F7', label: 'Journal Voucher', path: `${prefix}/voucher-entry?mode=ACCOUNTING_VOUCHER&acct=JOURNAL`, group: 'F-Key', voucherMode: 'ACCOUNTING_VOUCHER', acct: 'JOURNAL' },
    { key: 'F4', label: 'Contra Voucher', path: `${prefix}/voucher-entry?mode=ACCOUNTING_VOUCHER&acct=CONTRA`, group: 'F-Key', voucherMode: 'ACCOUNTING_VOUCHER', acct: 'CONTRA' },
    { key: 'Alt+F7', label: 'Stock In / Out & Mfg Journal', path: `${prefix}/voucher-entry?mode=STOCK_MOVEMENT`, group: 'F-Key', voucherMode: 'STOCK_MOVEMENT' },
    { key: 'D', label: 'Day Book & Monthly P&L', path: `${prefix}/day-book`, group: 'Accounting' },
    { key: 'Y', label: 'Financial Year Configuration', path: `${prefix}/financial-year`, group: 'Accounting' },
    { key: 'L', label: 'Ledgers & Banking', path: `${prefix}/ledger-management`, group: 'Accounting' },
    { key: 'C', label: 'Chart of Accounts', path: `${prefix}/chart-of-accounts`, group: 'Accounting' },
    { key: 'T', label: 'Trial Balance', path: `${prefix}/trial-balance`, group: 'Reports' },
    { key: 'P', label: 'Profit & Loss Account', path: `${prefix}/profit-and-loss`, group: 'Reports' },
    { key: 'B', label: 'Balance Sheet', path: `${prefix}/balance-sheet`, group: 'Reports' },
    { key: 'S', label: 'Sales Invoices', path: `${prefix}/sales-invoices`, group: 'Sales' },
    { key: 'U', label: 'Purchase Bills', path: `${prefix}/purchase-invoices`, group: 'Purchase' },
    { key: 'R', label: 'Receipts & Settlements', path: `${prefix}/receipts-settlement`, group: 'Cash/Bank' },
    { key: 'Q', label: 'Quotations & Orders', path: `${prefix}/quotations-orders`, group: 'Sales' },
    { key: 'M', label: 'Party Master', path: `${prefix}/party-master`, group: 'Masters' },
    { key: 'N', label: 'Goods Receipt (GRN)', path: `${prefix}/grn`, group: 'Inventory' },
    { key: 'J', label: 'Stock & Mfg Journal', path: `${prefix}/manufacturing-journal`, group: 'Inventory' },
    { key: 'K', label: 'Raw Material Master', path: `${prefix}/raw-materials`, group: 'Inventory' },
    { key: 'O', label: 'Product Master', path: `${prefix}/products`, group: 'Inventory' },
    { key: 'E', label: 'Staff / Employees', path: `${prefix}/employees`, group: 'HR' },
    { key: 'I', label: 'Excel Import / Export Hub', path: `${prefix}/data-import-export`, group: 'Data' }
  ];
  if (role === 'company_admin') {
    items.push({ key: 'A', label: 'Branches Master', path: '/branch', group: 'Organization' });
  }
  return items;
};

const isVisible = (el) => {
  if (!el || el.disabled) return false;
  if (el.type === 'hidden') return false;
  const style = window.getComputedStyle(el);
  if (style.display === 'none' || style.visibility === 'hidden') return false;
  return el.offsetWidth > 0 || el.offsetHeight > 0 || el.getClientRects().length > 0;
};

const getActiveContainer = (el) => {
  const modal = el?.closest?.('.crm-modal-dialog, .fixed.inset-0:not([data-keep-popup="true"])');
  if (modal) return modal;
  const form = el?.closest?.('form');
  if (form) return form;
  return document.querySelector('.crm-content-canvas') || document.body;
};

const getFocusableInScope = (scope) => {
  if (!scope) return [];
  const raw = scope.querySelectorAll(
    'input:not([type="hidden"]):not([disabled]), select:not([disabled]), textarea:not([disabled]), button:not([disabled]):not([tabindex="-1"])'
  );
  return Array.from(raw).filter(isVisible);
};

const focusRelative = (currentEl, delta) => {
  const scope = getActiveContainer(currentEl);
  const list = getFocusableInScope(scope);
  if (list.length === 0) return false;
  const idx = list.indexOf(currentEl);
  const nextIdx = idx === -1 ? 0 : idx + delta;
  if (nextIdx >= 0 && nextIdx < list.length) {
    list[nextIdx].focus();
    if (typeof list[nextIdx].select === 'function' && list[nextIdx].tagName === 'INPUT') {
      try {
        list[nextIdx].select();
      } catch {
        // date/number inputs may not support select()
      }
    }
    return true;
  }
  return false;
};

const commitSelectValue = (selectEl, newValue) => {
  if (!selectEl) return;
  const descriptor = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value');
  if (descriptor?.set) {
    descriptor.set.call(selectEl, newValue);
  } else {
    selectEl.value = newValue;
  }
  selectEl.dispatchEvent(new Event('change', { bubbles: true }));
};

const isTextEntryElement = (el) => {
  if (!el) return false;
  const tag = el.tagName;
  if (tag === 'TEXTAREA') return true;
  if (el.isContentEditable) return true;
  if (tag === 'INPUT') {
    const t = (el.type || 'text').toLowerCase();
    return !['button', 'submit', 'reset', 'checkbox', 'radio', 'file'].includes(t);
  }
  return false;
};

export const TallyKeyboardProvider = ({ children }) => {
  const navigate = useNavigate();
  const location = useLocation();
  const { user, isAuthenticated, isSuperAdmin, isCompanyAdmin, isBranchAdmin } = useAuth();

  const roleKey = isSuperAdmin
    ? 'super_admin'
    : isBranchAdmin
    ? 'branch_admin'
    : isCompanyAdmin
    ? 'company_admin'
    : 'employee';

  const prefix = roleKey === 'branch_admin' ? '/branch' : '';

  const routes = useMemo(() => HOTKEY_ROUTES(prefix, roleKey), [prefix, roleKey]);

  // Go-To Command Palette state (Alt+G / G)
  const [goToOpen, setGoToOpen] = useState(false);
  const [goToQuery, setGoToQuery] = useState('');
  const [goToIndex, setGoToIndex] = useState(0);
  const goToInputRef = useRef(null);

  // Universal Searchable <select> Overlay state
  const [selectOverlay, setSelectOverlay] = useState(null); // { el, options, rect, query, highlightIdx }
  const selectListRef = useRef(null);
  const lastUserActionRef = useRef(0);

  const openSelectOverlay = useCallback((selectEl) => {
    if (!selectEl || selectEl.dataset.nativeSelect === 'true' || selectEl.disabled) return;
    const opts = Array.from(selectEl.options || []).map((opt, idx) => ({
      value: opt.value,
      label: opt.textContent || opt.label || '',
      disabled: opt.disabled,
      index: idx
    }));
    const rect = selectEl.getBoundingClientRect();
    const currentIdx = Math.max(
      0,
      opts.findIndex((o) => o.value === selectEl.value)
    );
    selectEl.classList.add('tally-select-active');
    setSelectOverlay({
      el: selectEl,
      options: opts,
      rect,
      query: '',
      highlightIdx: currentIdx
    });
  }, []);

  const closeSelectOverlay = useCallback(() => {
    setSelectOverlay((prev) => {
      if (prev?.el) prev.el.classList.remove('tally-select-active');
      return null;
    });
  }, []);

  // Filtered options inside active Tally Select Overlay
  const filteredSelectOptions = useMemo(() => {
    if (!selectOverlay) return [];
    const q = selectOverlay.query.trim().toLowerCase();
    if (!q) return selectOverlay.options;
    return selectOverlay.options.filter((o) => o.label.toLowerCase().includes(q));
  }, [selectOverlay]);

  // Keep Go-To matches synced
  const goToMatches = useMemo(() => {
    const q = goToQuery.trim().toLowerCase();
    if (!q) return routes;
    return routes.filter(
      (r) =>
        r.label.toLowerCase().includes(q) ||
        r.key.toLowerCase().includes(q) ||
        r.group.toLowerCase().includes(q)
    );
  }, [routes, goToQuery]);

  // Focus Go-To search input when opened
  useEffect(() => {
    if (goToOpen) {
      setGoToQuery('');
      setGoToIndex(0);
      setTimeout(() => goToInputRef.current?.focus(), 10);
    }
  }, [goToOpen]);

  // Close overlays when route changes
  useEffect(() => {
    closeSelectOverlay();
    setGoToOpen(false);
  }, [location.pathname, location.search, closeSelectOverlay]);

  // Scroll highlighted option into view inside select listbox
  useEffect(() => {
    if (!selectOverlay || !selectListRef.current) return;
    const activeRow = selectListRef.current.querySelector('[data-active-opt="true"]');
    if (activeRow) activeRow.scrollIntoView({ block: 'nearest' });
  }, [selectOverlay?.highlightIdx, selectOverlay?.query]);

  // Navigate to a Tally route or switch Voucher Mode live
  const navigateToHotRoute = useCallback(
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
    },
    [navigate, location.pathname]
  );

  // Close top-most modal on Escape
  const tryCloseTopModal = useCallback(() => {
    const modalBackdrop =
      document.querySelector('[data-tally-page-modal="true"]') ||
      document.querySelector('.crm-content-canvas .fixed.inset-0:not([data-keep-popup="true"])');
    if (!modalBackdrop) return false;
    const closeBtn = modalBackdrop.querySelector(
      'button[aria-label*="Close" i], button[title*="Close" i], button[title*="Quit" i], .crm-modal-header button, button:has(svg.lucide-x)'
    );
    if (closeBtn) {
      closeBtn.click();
      return true;
    }
    return false;
  }, []);

  // Track mousedown / focusin on <select> globally to turn EVERY <select> into Tally typeable list
  useEffect(() => {
    if (!isAuthenticated || location.pathname === '/login') return;

    const markUser = () => {
      lastUserActionRef.current = Date.now();
    };

    const onMouseDown = (e) => {
      markUser();
      const target = e.target;
      if (target && target.tagName === 'SELECT' && target.dataset.nativeSelect !== 'true') {
        e.preventDefault();
        if (selectOverlay?.el === target) {
          closeSelectOverlay();
          return;
        }
        target.focus();
        openSelectOverlay(target);
        return;
      }
      if (!target?.closest?.('[data-tally-select-overlay="true"]')) {
        closeSelectOverlay();
      }
    };

    const onFocusIn = (e) => {
      const target = e.target;
      if (!target || target.tagName !== 'SELECT' || target.dataset.nativeSelect === 'true') {
        if (target && !target.closest?.('[data-tally-select-overlay="true"]')) {
          closeSelectOverlay();
        }
        return;
      }
      // Open cleanly when navigated via keyboard or click shortly before focus
      if (Date.now() - lastUserActionRef.current < 400) {
        openSelectOverlay(target);
      }
    };

    window.addEventListener('mousedown', onMouseDown, true);
    window.addEventListener('focusin', onFocusIn, true);
    window.addEventListener('keydown', markUser, true);
    return () => {
      window.removeEventListener('mousedown', onMouseDown, true);
      window.removeEventListener('focusin', onFocusIn, true);
      window.removeEventListener('keydown', markUser, true);
    };
  }, [isAuthenticated, location.pathname, openSelectOverlay, closeSelectOverlay, selectOverlay]);

  // Master Capture Keyboard Listener (Zero-Mouse Tally Navigation Engine)
  useEffect(() => {
    if (!isAuthenticated || location.pathname === '/login') return;

    const onKeyDown = (e) => {
      const activeEl = document.activeElement;

      // 1. Go-To Command Palette (Alt+G)
      if (e.altKey && e.key.toLowerCase() === 'g') {
        e.preventDefault();
        e.stopPropagation();
        closeSelectOverlay();
        setGoToOpen((prev) => !prev);
        return;
      }

      if (goToOpen) {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          setGoToOpen(false);
        }
        return;
      }

      // 2. When Tally Type-to-Filter <select> Overlay is open or focus is on a <select>
      if (selectOverlay?.el && activeEl === selectOverlay.el) {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          closeSelectOverlay();
          return;
        }
        if (e.key === 'ArrowDown') {
          e.preventDefault();
          setSelectOverlay((prev) => {
            if (!prev) return null;
            const len = filteredSelectOptions.length;
            if (!len) return prev;
            return { ...prev, highlightIdx: Math.min(len - 1, prev.highlightIdx + 1) };
          });
          return;
        }
        if (e.key === 'ArrowUp') {
          e.preventDefault();
          setSelectOverlay((prev) => {
            if (!prev) return null;
            return { ...prev, highlightIdx: Math.max(0, prev.highlightIdx - 1) };
          });
          return;
        }
        if (e.key === 'Enter') {
          e.preventDefault();
          const chosen = filteredSelectOptions[selectOverlay.highlightIdx];
          if (chosen && !chosen.disabled) {
            commitSelectValue(selectOverlay.el, chosen.value);
          }
          const elRef = selectOverlay.el;
          closeSelectOverlay();
          focusRelative(elRef, +1);
          return;
        }
        if (e.key === 'Backspace') {
          e.preventDefault();
          if (selectOverlay.query.length > 0) {
            setSelectOverlay((prev) =>
              prev ? { ...prev, query: prev.query.slice(0, -1), highlightIdx: 0 } : null
            );
          } else {
            const elRef = selectOverlay.el;
            closeSelectOverlay();
            focusRelative(elRef, -1);
          }
          return;
        }
        if (e.key === 'Tab') {
          closeSelectOverlay();
          return;
        }
        if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
          e.preventDefault();
          setSelectOverlay((prev) =>
            prev ? { ...prev, query: prev.query + e.key, highlightIdx: 0 } : null
          );
          return;
        }
      }

      // Focus is on a <select> whose overlay was closed (e.g. via Esc): typing re-opens it!
      if (activeEl?.tagName === 'SELECT' && activeEl.dataset.nativeSelect !== 'true') {
        if (
          e.key === ' ' ||
          e.key === 'F2' ||
          (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey)
        ) {
          e.preventDefault();
          const initialQ = e.key === ' ' || e.key === 'F2' ? '' : e.key;
          const opts = Array.from(activeEl.options || []).map((opt, idx) => ({
            value: opt.value,
            label: opt.textContent || opt.label || '',
            disabled: opt.disabled,
            index: idx
          }));
          activeEl.classList.add('tally-select-active');
          setSelectOverlay({
            el: activeEl,
            options: opts,
            rect: activeEl.getBoundingClientRect(),
            query: initialQ,
            highlightIdx: 0
          });
          return;
        }
      }

      // 3. Ctrl+A -> Accept / Save active form (Tally signature shortcut!)
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') {
        const activeForm =
          activeEl?.closest?.('form') ||
          document.querySelector(
            '[data-tally-page-modal="true"] form, .crm-content-canvas .fixed.inset-0:not([data-keep-popup="true"]) form, .crm-content-canvas form[data-tally-primary]'
          );
        if (activeForm) {
          e.preventDefault();
          if (typeof activeForm.requestSubmit === 'function') {
            activeForm.requestSubmit();
          } else {
            activeForm.querySelector('button[type="submit"]')?.click();
          }
          return;
        }
      }

      // 4. Global F-Keys (work everywhere, including inside voucher fields like Tally!)
      if (['F4', 'F5', 'F6', 'F7', 'F8', 'F9'].includes(e.key)) {
        const keyToken = e.altKey && e.key === 'F7' ? 'Alt+F7' : e.key;
        const match = routes.find((r) => r.key.toUpperCase() === keyToken.toUpperCase());
        if (match) {
          e.preventDefault();
          closeSelectOverlay();
          navigateToHotRoute(match);
          return;
        }
      }

      if (e.key === 'F2') {
        const fyRoute = routes.find((r) => r.key === 'Y');
        if (fyRoute) {
          e.preventDefault();
          closeSelectOverlay();
          navigateToHotRoute(fyRoute);
          return;
        }
      }

      // 5. Escape -> Close Modal Page / Blur Search / Step Back
      if (e.key === 'Escape') {
        if (tryCloseTopModal()) {
          e.preventDefault();
          return;
        }
        if (isTextEntryElement(activeEl) && !activeEl?.closest?.('form')) {
          activeEl.blur();
          return;
        }
        if (location.pathname !== routes[0]?.path) {
          e.preventDefault();
          navigate(-1);
        }
        return;
      }

      // 6. Enter -> Forward Field Navigation inside forms & modals
      if (
        e.key === 'Enter' &&
        !e.shiftKey &&
        !e.ctrlKey &&
        !e.altKey &&
        activeEl &&
        activeEl.closest?.('.crm-content-canvas')
      ) {
        if (activeEl.dataset.noTallyEnter === 'true') return;
        const tag = activeEl.tagName;
        if (tag === 'SELECT') {
          e.preventDefault();
          focusRelative(activeEl, +1);
          return;
        }
        if (tag === 'INPUT') {
          const inputType = (activeEl.type || 'text').toLowerCase();
          if (['submit', 'button', 'reset'].includes(inputType)) return;
          const form = activeEl.closest('form');
          const scope = getActiveContainer(activeEl);
          const fieldsInForm = form ? getFocusableInScope(form).filter((x) => x.tagName !== 'BUTTON') : [];
          // Let single-input quick bars (e.g. Add Task) submit naturally
          if (form && fieldsInForm.length <= 1 && !activeEl.closest('.crm-modal-dialog, .fixed.inset-0')) {
            return;
          }
          if (scope) {
            e.preventDefault();
            focusRelative(activeEl, +1);
            return;
          }
        }
      }

      // 7. Backspace -> Reverse Field Navigation (when field empty/non-text) or Back Out
      if (
        e.key === 'Backspace' &&
        !e.ctrlKey &&
        !e.altKey &&
        !e.metaKey
      ) {
        if (isTextEntryElement(activeEl)) {
          const t = (activeEl.type || 'text').toLowerCase();
          if (activeEl.tagName === 'INPUT' && (activeEl.value === '' || ['checkbox', 'radio', 'date'].includes(t))) {
            if (activeEl.value === '') {
              e.preventDefault();
              focusRelative(activeEl, -1);
            }
          }
          return;
        }

        // Non-text focused inside form/modal (e.g. button/select/checkbox): move previous field
        if (activeEl && activeEl.closest?.('.crm-modal-dialog, .fixed.inset-0:not([data-keep-popup="true"]) form, form')) {
          const moved = focusRelative(activeEl, -1);
          if (moved) {
            e.preventDefault();
            return;
          }
        }

        // Outside editable inputs/forms: step back like Tally Esc/Backspace
        if (!activeEl?.closest?.('nav')) {
          if (tryCloseTopModal()) {
            e.preventDefault();
            return;
          }
        }
      }

      // 8. Sidebar Menu Arrow Navigation (Up / Down + Enter + Home/End)
      if (activeEl?.closest?.('aside nav')) {
        const navLinks = Array.from(document.querySelectorAll('aside nav .crm-nav-item')).filter(isVisible);
        const curIdx = navLinks.indexOf(activeEl);
        if (e.key === 'ArrowDown' && navLinks.length > 0) {
          e.preventDefault();
          const next = navLinks[(curIdx + 1) % navLinks.length];
          next?.focus();
          return;
        }
        if (e.key === 'ArrowUp' && navLinks.length > 0) {
          e.preventDefault();
          const prev = navLinks[(curIdx - 1 + navLinks.length) % navLinks.length];
          prev?.focus();
          return;
        }
      }

      // 9. Alt + Hotkey (works anywhere) OR Single-Letter Tally Menu Shortcut (when not typing)
      const isModifierSafe = !e.ctrlKey && !e.metaKey;
      const inEditable = isTextEntryElement(activeEl);
      if (isModifierSafe && e.key.length === 1 && (e.altKey || !inEditable)) {
        const pressed = e.key.toUpperCase();
        if (pressed === 'G' && !inEditable) {
          e.preventDefault();
          setGoToOpen(true);
          return;
        }
        const routeMatch = routes.find((r) => r.key.length === 1 && r.key === pressed);
        if (routeMatch) {
          e.preventDefault();
          closeSelectOverlay();
          navigateToHotRoute(routeMatch);
        }
      }
    };

    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [
    isAuthenticated,
    location.pathname,
    routes,
    goToOpen,
    selectOverlay,
    filteredSelectOptions,
    closeSelectOverlay,
    navigateToHotRoute,
    tryCloseTopModal,
    navigate
  ]);

  // Helper to return Tally hotkey string for a route path
  const getHotkeyForPath = useCallback(
    (path) => {
      const found = routes.find((r) => r.path === path);
      return found?.key || '';
    },
    [routes]
  );

  // Bottom bar primary shortcuts for current role
  const bottomBarKeys = useMemo(() => {
    if (roleKey === 'super_admin') {
      return [
        { k: 'Alt+G', label: 'Go To', action: () => setGoToOpen(true) },
        { k: 'H', label: 'Overview', path: '/dashboard' },
        { k: 'C', label: 'Companies', path: '/companies' },
        { k: 'I', label: 'Import/Export', path: '/super-admin/data-import-export' }
      ];
    }
    if (roleKey === 'employee') {
      return [
        { k: 'Alt+G', label: 'Go To', action: () => setGoToOpen(true) },
        { k: 'H', label: 'Workspace', path: '/employee-dashboard' },
        { k: 'P', label: 'Payroll/TDS', path: '/employee/compliance' }
      ];
    }
    return [
      { k: 'Alt+G', label: 'Go To', action: () => setGoToOpen(true) },
      { k: 'H', label: 'Home', path: roleKey === 'branch_admin' ? '/branch-dashboard' : '/company-dashboard' },
      { k: 'F9', label: 'Purchase/GRN', path: `${prefix}/voucher-entry?mode=PURCHASE_INWARD` },
      { k: 'F8', label: 'Sales', path: `${prefix}/voucher-entry?mode=SALES_OUTWARD` },
      { k: 'F6', label: 'Receipt', path: `${prefix}/voucher-entry?mode=RECEIPT` },
      { k: 'F5', label: 'Payment', path: `${prefix}/voucher-entry?mode=PAYMENT` },
      { k: 'F7', label: 'Journal', path: `${prefix}/voucher-entry?mode=ACCOUNTING_VOUCHER&acct=JOURNAL` },
      { k: 'D', label: 'Day Book', path: `${prefix}/day-book` },
      { k: 'P', label: 'P&L', path: `${prefix}/profit-and-loss` },
      { k: 'B', label: 'Bal Sheet', path: `${prefix}/balance-sheet` },
      { k: 'L', label: 'Ledgers', path: `${prefix}/ledger-management` },
      { k: 'Y', label: 'FY Config', path: `${prefix}/financial-year` }
    ];
  }, [roleKey, prefix]);

  return (
    <TallyKeyboardContext.Provider
      value={{
        routes,
        openGoTo: () => setGoToOpen(true),
        getHotkeyForPath,
        userRole: roleKey
      }}
    >
      {children}

      {/* 1. Universal Tally Type-to-Filter <select> Picker Overlay */}
      {selectOverlay && (
        <div
          data-tally-select-overlay="true"
          style={{
            position: 'fixed',
            left: Math.max(8, Math.min(selectOverlay.rect.left, window.innerWidth - Math.max(selectOverlay.rect.width, 280) - 8)),
            top:
              window.innerHeight - selectOverlay.rect.bottom > 220
                ? selectOverlay.rect.bottom + 3
                : Math.max(52, selectOverlay.rect.top - 224),
            width: Math.max(selectOverlay.rect.width, 280),
            maxWidth: 'calc(100vw - 16px)',
            zIndex: 110
          }}
          className="bg-white border border-[#0284c7] rounded-md shadow-xl overflow-hidden flex flex-col"
        >
          <div className="px-2.5 py-1.5 bg-[#f0f7ff] border-b border-[#bae6fd] flex items-center justify-between gap-2 text-[11px]">
            <span className="font-bold text-[#0369a1] truncate">
              {selectOverlay.query ? `Filter: "${selectOverlay.query}"` : 'Type to filter list...'}
            </span>
            <span className="text-[10px] text-slate-500 font-mono shrink-0">
              {filteredSelectOptions.length} items · Enter: Pick
            </span>
          </div>

          <div ref={selectListRef} className="max-h-48 overflow-y-auto divide-y divide-slate-100">
            {filteredSelectOptions.length === 0 ? (
              <div className="px-3 py-3 text-xs text-slate-400 text-center">
                No matching option for &ldquo;{selectOverlay.query}&rdquo; (Backspace to clear)
              </div>
            ) : (
              filteredSelectOptions.map((opt, i) => {
                const isHighlighted = i === selectOverlay.highlightIdx;
                return (
                  <button
                    key={`${opt.index}-${opt.value}`}
                    type="button"
                    data-active-opt={isHighlighted ? 'true' : 'false'}
                    disabled={opt.disabled}
                    onMouseDown={(ev) => {
                      ev.preventDefault();
                      if (opt.disabled) return;
                      commitSelectValue(selectOverlay.el, opt.value);
                      const elRef = selectOverlay.el;
                      closeSelectOverlay();
                      focusRelative(elRef, +1);
                    }}
                    className={`w-full px-3 py-1.5 text-left text-xs flex items-center justify-between gap-2 transition ${
                      opt.disabled
                        ? 'text-slate-300 cursor-not-allowed'
                        : isHighlighted
                        ? 'bg-[#e0f2fe] text-[#0369a1] font-semibold'
                        : 'text-slate-700 hover:bg-[#f8fbff]'
                    }`}
                  >
                    <span className="truncate">{opt.label || '(Blank)'}</span>
                    {opt.value === selectOverlay.el.value && (
                      <span className="text-[9.5px] font-bold uppercase text-[#0284c7] shrink-0">Current</span>
                    )}
                  </button>
                );
              })
            )}
          </div>
        </div>
      )}

      {/* 2. Tally "Alt+G" Go-To Universal Command Palette */}
      {goToOpen && (
        <div
          data-keep-popup="true"
          className="fixed inset-0 z-[120] bg-slate-900/35 backdrop-blur-xs flex items-start justify-center pt-16 px-4"
          onMouseDown={() => setGoToOpen(false)}
        >
          <div
            className="w-full max-w-xl bg-white border border-[#bae6fd] rounded-lg shadow-2xl overflow-hidden"
            onMouseDown={(e) => e.stopPropagation()}
          >
            <div className="px-4 py-2.5 bg-linear-to-r from-[#f0f7ff] to-[#e0f2fe] border-b border-[#bae6fd] flex items-center justify-between">
              <div className="flex items-center gap-2 text-xs font-bold text-[#0369a1]">
                <Keyboard className="w-4 h-4 text-[#0284c7]" />
                <span>Tally Go To (Alt+G) · Zero-Mouse Module Switcher</span>
              </div>
              <button
                type="button"
                onClick={() => setGoToOpen(false)}
                className="text-slate-400 hover:text-slate-700 p-1 rounded"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-2.5 border-b border-slate-100">
              <div className="flex items-center gap-2 bg-[#f8fafd] border border-[#0284c7] rounded-md px-3 h-9">
                <Search className="w-4 h-4 text-[#0284c7] shrink-0" />
                <input
                  ref={goToInputRef}
                  type="text"
                  data-no-tally-enter="true"
                  value={goToQuery}
                  onChange={(e) => {
                    setGoToQuery(e.target.value);
                    setGoToIndex(0);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'ArrowDown') {
                      e.preventDefault();
                      setGoToIndex((i) => Math.min(Math.max(0, goToMatches.length - 1), i + 1));
                    } else if (e.key === 'ArrowUp') {
                      e.preventDefault();
                      setGoToIndex((i) => Math.max(0, i - 1));
                    } else if (e.key === 'Enter' && goToMatches[goToIndex]) {
                      e.preventDefault();
                      navigateToHotRoute(goToMatches[goToIndex]);
                      setGoToOpen(false);
                    } else if (e.key === 'Escape') {
                      e.preventDefault();
                      setGoToOpen(false);
                    }
                  }}
                  placeholder="Type module name or hotkey (Day Book, Sales, P&L, Voucher, FY...)"
                  className="w-full bg-transparent text-xs text-slate-900 focus:outline-none"
                />
              </div>
            </div>

            <div className="max-h-80 overflow-y-auto divide-y divide-slate-100">
              {goToMatches.length === 0 ? (
                <div className="py-8 text-center text-xs text-slate-400">No matching modules.</div>
              ) : (
                goToMatches.map((item, idx) => (
                  <button
                    key={`${item.key}-${item.path}`}
                    type="button"
                    onClick={() => {
                      navigateToHotRoute(item);
                      setGoToOpen(false);
                    }}
                    className={`w-full px-4 py-2 text-left flex items-center justify-between text-xs transition ${
                      idx === goToIndex
                        ? 'bg-[#e0f2fe] text-[#0369a1] font-semibold'
                        : 'text-slate-700 hover:bg-[#f8fbff]'
                    }`}
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <kbd className="min-w-[38px] px-1.5 py-0.5 text-center rounded bg-white border border-[#bae6fd] text-[#0369a1] font-mono text-[10px] font-bold shrink-0">
                        {item.key}
                      </kbd>
                      <span className="truncate">{item.label}</span>
                    </div>
                    <span className="inline-flex items-center gap-1.5 text-[10.5px] text-slate-400 shrink-0">
                      {item.group}
                      <ArrowRight className="w-3 h-3" />
                    </span>
                  </button>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {/* 3. Authentic Tally Bottom Keyboard Function Bar */}
      {isAuthenticated && location.pathname !== '/login' && (
        <div
          className="fixed bottom-0 right-0 z-40 h-[30px] bg-[#f0f7ff] border-t border-[#bae6fd] px-3 hidden lg:flex items-center justify-between gap-2 text-[10.5px] text-slate-700 overflow-x-auto"
          style={{ left: 'var(--crm-sidebar-w, 224px)' }}
        >
          <div className="flex items-center gap-1.5 shrink-0">
            {bottomBarKeys.map((item) => (
              <button
                key={item.k}
                type="button"
                onClick={() => {
                  if (item.action) item.action();
                  else if (item.path) navigate(item.path);
                }}
                className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded hover:bg-[#e0f2fe] text-slate-700 hover:text-[#0369a1] transition whitespace-nowrap"
              >
                <kbd className="font-mono font-bold text-[#0369a1]">{item.k}</kbd>
                <span>{item.label}</span>
              </button>
            ))}
          </div>

          <div className="flex items-center gap-2 text-[10px] text-slate-500 font-medium shrink-0">
            <span><strong>Enter</strong> Next/Pick</span>
            <span>·</span>
            <span><strong>Backspace</strong> Prev</span>
            <span>·</span>
            <span><strong>Ctrl+A</strong> Save</span>
            <span>·</span>
            <span><strong>Esc</strong> Back</span>
          </div>
        </div>
      )}
    </TallyKeyboardContext.Provider>
  );
};

export default TallyKeyboardProvider;
