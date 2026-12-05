import React, { useState, useRef, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { Search, ArrowRight, Plus, CalendarRange } from 'lucide-react';
import { useFinancialYear } from '../../context/FinancialYearContext';
import { useTallyKeyboard } from '../../context/TallyKeyboardContext';

export const CrmHeaderQuickTools = ({ routes = [], fyConfigPath = '/financial-year', voucherPath = '/voucher-entry' }) => {
  const navigate = useNavigate();
  const { financialYears, activeFY, switchFinancialYear } = useFinancialYear();
  const tallyKb = useTallyKeyboard();
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const wrapRef = useRef(null);

  useEffect(() => {
    const onDown = (e) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, []);

  const matches = query.trim()
    ? routes
        .filter(
          (r) =>
            r.label.toLowerCase().includes(query.toLowerCase()) ||
            r.group.toLowerCase().includes(query.toLowerCase())
        )
        .slice(0, 8)
    : routes.slice(0, 6);

  return {
    searchBox: (
      <div ref={wrapRef} className="relative w-full max-w-[290px] hidden sm:block">
        <div className="flex items-center gap-2 bg-[#f8fafc] border border-[#e2e8f0] focus-within:border-[#0284c7] focus-within:bg-white focus-within:ring-2 focus-within:ring-[#0284c7]/10 rounded-md px-2.5 h-8 transition">
          <Search className="w-3.5 h-3.5 text-slate-400 shrink-0" />
          <input
            type="text"
            data-no-tally-enter="true"
            value={query}
            onFocus={() => setOpen(true)}
            onChange={(e) => {
              setQuery(e.target.value);
              setOpen(true);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && matches.length > 0) {
                navigate(matches[0].path);
                setOpen(false);
                setQuery('');
              } else if (e.key === 'Escape') {
                setOpen(false);
              }
            }}
            placeholder="Quick jump (Day Book, Ledger, Sales, FY...)"
            className="w-full bg-transparent text-xs text-slate-800 placeholder:text-slate-400 focus:outline-none"
          />
          <button
            type="button"
            onClick={() => tallyKb?.openGoTo?.()}
            className="px-1.5 py-0.5 rounded bg-[#f0f7ff] border border-[#bae6fd] text-[10px] font-mono font-bold text-[#0369a1] hover:bg-[#e0f2fe] shrink-0"
            title="Open Tally Go To (Alt+G)"
          >
            Alt+G
          </button>
        </div>
        {open && matches.length > 0 && (
          <div className="absolute left-0 right-0 top-[calc(100%+5px)] bg-white border border-slate-200 rounded-lg shadow-lg py-1 z-50">
            <div className="px-3 py-1 text-[10px] font-bold uppercase tracking-wider text-slate-400">
              {query.trim() ? 'Matching Modules' : 'Quick Navigation'}
            </div>
            {matches.map((item) => (
              <button
                key={`${item.path}-${item.label}`}
                type="button"
                onClick={() => {
                  navigate(item.path);
                  setOpen(false);
                  setQuery('');
                }}
                className="w-full px-3 py-1.5 text-left text-xs hover:bg-[#f0f7ff] flex items-center justify-between gap-2 text-slate-700 hover:text-[#0369a1] transition"
              >
                <span className="font-medium truncate">{item.label}</span>
                <span className="inline-flex items-center gap-1 text-[10px] text-slate-400 shrink-0">
                  {item.group}
                  <ArrowRight className="w-3 h-3" />
                </span>
              </button>
            ))}
          </div>
        )}
      </div>
    ),
    fyAndQuickAction: (
      <div className="flex items-center gap-2">
        {financialYears.length > 0 && activeFY && (
          <div className="flex items-center gap-1.5 bg-[#f0f7ff] border border-[#bae6fd] rounded-md px-2.5 h-8 text-xs">
            <CalendarRange className="w-3.5 h-3.5 text-[#0284c7] hidden sm:block shrink-0" />
            <span className="text-[11px] font-bold text-[#0369a1] hidden md:inline">FY</span>
            <select
              value={String(activeFY.financial_year_id)}
              onChange={(e) => switchFinancialYear(e.target.value, true)}
              className="bg-transparent font-bold text-slate-900 text-[11.5px] focus:outline-none cursor-pointer"
              title="Switch Active Financial Year"
            >
              {financialYears.map((fy) => (
                <option key={fy.financial_year_id} value={fy.financial_year_id}>
                  {fy.year_label}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => navigate(fyConfigPath)}
              className="text-[10.5px] font-semibold text-[#0284c7] hover:underline pl-1.5 border-l border-[#bae6fd] hidden sm:inline"
              title="Configure Financial Year"
            >
              Config
            </button>
          </div>
        )}

        <button
          type="button"
          onClick={() => navigate(voucherPath)}
          className="hidden md:inline-flex items-center gap-1 px-2.5 h-8 bg-[#0284c7] hover:bg-[#0369a1] text-white rounded-md text-xs font-semibold transition shrink-0"
          title="Open Tally Voucher Entry"
        >
          <Plus className="w-3.5 h-3.5" />
          <span>Voucher</span>
        </button>
      </div>
    )
  };
};

export default CrmHeaderQuickTools;
