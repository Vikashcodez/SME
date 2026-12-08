import React, { createContext, useContext, useEffect, useMemo, useRef, useState, useCallback } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from './AuthContext';
import { getAuthorizedCommands } from '../config/gatewayMenu';
import { Search, ArrowRight, Keyboard, X } from 'lucide-react';

const TallyKeyboardContext = createContext(null);

export const useTallyKeyboard = () => useContext(TallyKeyboardContext);

const HOTKEY_ROUTES = (role) => getAuthorizedCommands(role);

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
    'input:not([type="hidden"]):not([disabled]):not([readonly]), select:not([disabled]), textarea:not([disabled]):not([readonly]), button[type="submit"]:not([disabled]), [data-tally-focusable="true"]:not([disabled])'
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
    const nextEl = list[nextIdx];
    if (nextEl.tagName === 'SELECT') {
      nextEl.dataset.tallyNavFocus = 'true';
    }
    nextEl.focus();
    if (typeof nextEl.select === 'function' && nextEl.tagName === 'INPUT') {
      try {
        nextEl.select();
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

const findScrollableTarget = (startEl) => {
  // Prefer open modal/drawer scroll container if present
  const modalRoot = document.querySelector(
    '[data-tectum-open-overlay="true"], [data-tally-page-modal="true"], .crm-modal-dialog'
  );
  if (modalRoot) {
    const innerScroll =
      modalRoot.querySelector('.overflow-y-auto') ||
      (modalRoot.scrollHeight > modalRoot.clientHeight + 2 ? modalRoot : null);
    if (innerScroll) return innerScroll;
  }

  let el = startEl instanceof Element ? startEl : null;
  while (el && el !== document.body && el !== document.documentElement) {
    const style = window.getComputedStyle(el);
    const canScrollY = style.overflowY === 'auto' || style.overflowY === 'scroll';
    if (canScrollY && el.scrollHeight > el.clientHeight + 2) {
      return el;
    }
    el = el.parentElement;
  }

  return document.scrollingElement || document.documentElement || document.body;
};

const scrollContainerBy = (container, deltaY) => {
  if (!container) return;
  if (
    container === document.documentElement ||
    container === document.body ||
    container === document.scrollingElement
  ) {
    window.scrollBy({ top: deltaY, behavior: 'auto' });
  } else if (typeof container.scrollBy === 'function') {
    container.scrollBy({ top: deltaY, behavior: 'auto' });
  } else {
    container.scrollTop += deltaY;
  }
};

export const TallyKeyboardProvider = ({ children }) => {
  const navigate = useNavigate();
  const location = useLocation();
  const { isAuthenticated, isSuperAdmin, isCompanyAdmin, isBranchAdmin } = useAuth();

  const roleKey = isSuperAdmin
    ? 'super_admin'
    : isBranchAdmin
    ? 'branch_admin'
    : isCompanyAdmin
    ? 'company_admin'
    : 'employee';

  const routes = useMemo(() => HOTKEY_ROUTES(roleKey), [roleKey]);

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
      const viaNavFocus = target.dataset.tallyNavFocus === 'true';
      if (viaNavFocus) {
        delete target.dataset.tallyNavFocus;
      }
      // Open cleanly when navigated via keyboard (Enter/Backspace/Tab) or click shortly before focus
      if (viaNavFocus || Date.now() - lastUserActionRef.current < 400) {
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
      const openCustomOverlay = document.querySelector('[data-tectum-open-overlay="true"]');

      // If a custom Tectum picker / Gateway dropdown is open, let it handle Arrow/Enter/Escape/typing
      if (openCustomOverlay && ['ArrowDown', 'ArrowUp', 'Enter', 'Escape'].includes(e.key)) {
        return;
      }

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

      // 5. Escape -> Close Modal Page / Blur Search / Step Back to previous stage or Gateway
      if (e.key === 'Escape') {
        if (tryCloseTopModal()) {
          e.preventDefault();
          return;
        }
        if (isTextEntryElement(activeEl) && !activeEl?.closest?.('form')) {
          activeEl.blur();
          return;
        }
        const gatewayHome = routes[0]?.path || '/';
        if (location.search.includes('view=overview')) {
          e.preventDefault();
          navigate(gatewayHome);
          return;
        }
        if (location.pathname !== gatewayHome) {
          e.preventDefault();
          if (window.history.length > 1) {
            navigate(-1);
          } else {
            navigate(gatewayHome);
          }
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
        if (tag === 'TEXTAREA') {
          const scope = getActiveContainer(activeEl);
          if (scope) {
            e.preventDefault();
            focusRelative(activeEl, +1);
            return;
          }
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
          if (
            (activeEl.tagName === 'INPUT' && (activeEl.value === '' || ['checkbox', 'radio', 'date'].includes(t))) ||
            (activeEl.tagName === 'TEXTAREA' && activeEl.value === '')
          ) {
            e.preventDefault();
            focusRelative(activeEl, -1);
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

        // Outside editable inputs/forms: close modal immediately if one is open; otherwise bubble handles route back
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
      const isModifierSafe = !e.ctrlKey && !e.metaKey && !e.shiftKey;
      const inEditable = isTextEntryElement(activeEl);
      if (isModifierSafe && e.key.length === 1 && (e.altKey || !inEditable)) {
        const pressed = e.key.toUpperCase();
        if (pressed === 'G' && !inEditable) {
          e.preventDefault();
          setGoToOpen(true);
          return;
        }
        const token = e.altKey ? `ALT+${pressed}` : pressed;
        const routeMatch = routes.find((r) => r.key && r.key.toUpperCase() === token);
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
    location.search,
    routes,
    goToOpen,
    selectOverlay,
    filteredSelectOptions,
    closeSelectOverlay,
    navigateToHotRoute,
    tryCloseTopModal,
    navigate
  ]);

  // Universal Zero-Mouse Keyboard Scrolling + Bubble-Phase Tally Backspace Route Back
  useEffect(() => {
    if (!isAuthenticated || location.pathname === '/login') return;

    const onScrollOrBackKeyDown = (e) => {
      if (e.defaultPrevented) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (goToOpen || selectOverlay?.el) return;

      const activeEl = document.activeElement;
      if (isTextEntryElement(activeEl) || activeEl?.tagName === 'SELECT') return;

      const key = e.key;

      // Tally Backspace outside inputs/forms -> step back one stage/page if page handler did not handle it
      if (
        key === 'Backspace' &&
        !e.shiftKey &&
        !activeEl?.closest?.('.crm-modal-dialog, .fixed.inset-0:not([data-keep-popup="true"]) form, form, nav') &&
        !document.querySelector('[data-tectum-open-overlay="true"]')
      ) {
        const gatewayHome = routes[0]?.path || '/';
        if (location.search.includes('view=overview')) {
          e.preventDefault();
          navigate(gatewayHome);
          return;
        }
        if (location.pathname !== gatewayHome) {
          e.preventDefault();
          if (window.history.length > 1) {
            navigate(-1);
          } else {
            navigate(gatewayHome);
          }
          return;
        }
      }

      const isShiftScrollArrow = e.shiftKey && (key === 'ArrowDown' || key === 'ArrowUp');
      const isPlainArrow = !e.shiftKey && (key === 'ArrowDown' || key === 'ArrowUp');
      const isPageKey = !e.shiftKey && (key === 'PageDown' || key === 'PageUp' || key === 'Home' || key === 'End');
      const isSpaceScroll =
        key === ' ' &&
        !activeEl?.closest?.('button, a, summary, [role="button"], [role="link"], input, select, textarea');

      if (!isShiftScrollArrow && !isPlainArrow && !isPageKey && !isSpaceScroll) return;

      const scrollTarget = findScrollableTarget(activeEl);
      const viewportH =
        scrollTarget === document.documentElement ||
        scrollTarget === document.body ||
        scrollTarget === document.scrollingElement
          ? window.innerHeight
          : scrollTarget?.clientHeight || window.innerHeight;
      const pageStep = Math.max(260, Math.round(viewportH * 0.8));

      e.preventDefault();
      if (key === 'PageDown' || (isSpaceScroll && !e.shiftKey)) {
        scrollContainerBy(scrollTarget, pageStep);
      } else if (key === 'PageUp' || (isSpaceScroll && e.shiftKey)) {
        scrollContainerBy(scrollTarget, -pageStep);
      } else if (key === 'ArrowDown') {
        scrollContainerBy(scrollTarget, isShiftScrollArrow ? 180 : 120);
      } else if (key === 'ArrowUp') {
        scrollContainerBy(scrollTarget, isShiftScrollArrow ? -180 : -120);
      } else if (key === 'Home') {
        if (
          scrollTarget === document.documentElement ||
          scrollTarget === document.body ||
          scrollTarget === document.scrollingElement
        ) {
          window.scrollTo({ top: 0, behavior: 'auto' });
        } else if (scrollTarget?.scrollTo) {
          scrollTarget.scrollTo({ top: 0, behavior: 'auto' });
        }
      } else if (key === 'End') {
        const maxTop = scrollTarget?.scrollHeight || document.documentElement.scrollHeight;
        if (
          scrollTarget === document.documentElement ||
          scrollTarget === document.body ||
          scrollTarget === document.scrollingElement
        ) {
          window.scrollTo({ top: maxTop, behavior: 'auto' });
        } else if (scrollTarget?.scrollTo) {
          scrollTarget.scrollTo({ top: maxTop, behavior: 'auto' });
        }
      }
    };

    window.addEventListener('keydown', onScrollOrBackKeyDown, false);
    return () => window.removeEventListener('keydown', onScrollOrBackKeyDown, false);
  }, [isAuthenticated, location.pathname, location.search, routes, navigate, goToOpen, selectOverlay?.el]);

  // Helper to return Tally hotkey string for a route path
  const getHotkeyForPath = useCallback(
    (path) => {
      const found = routes.find((r) => r.path === path);
      return found?.key || '';
    },
    [routes]
  );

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

      {/* Bottom function bar removed across all roles — universal TectumFooter is rendered per page */}
    </TallyKeyboardContext.Provider>
  );
};

export default TallyKeyboardProvider;
