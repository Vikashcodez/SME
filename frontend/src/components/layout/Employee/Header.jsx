import React, { useState, useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../../../context/AuthContext';
import { Menu, LogOut, ChevronDown } from 'lucide-react';

const Header = ({ toggleSidebar }) => {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const [now, setNow] = useState(new Date());
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const dropdownRef = useRef(null);

  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 30000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    const handleClickOutside = (e) => {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target)) {
        setDropdownOpen(false);
      }
    };
    if (dropdownOpen) document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [dropdownOpen]);

  const handleLogout = () => {
    setDropdownOpen(false);
    logout();
    navigate('/login');
  };

  const h = now.getHours();
  const m = now.getMinutes();
  const ampm = h >= 12 ? 'PM' : 'AM';
  const h12 = h % 12 || 12;
  const timeStr = `${String(h12).padStart(2, '0')}:${String(m).padStart(2, '0')} ${ampm}`;
  const dateStr = now.toLocaleDateString('en-IN', { day: '2-digit', month: 'short' });

  return (
    <header className="crm-header">
      <div className="flex items-center gap-2.5 min-w-0">
        <button
          type="button"
          onClick={toggleSidebar}
          className="lg:hidden p-1.5 rounded-md text-slate-600 hover:bg-[#f0f7ff] hover:text-[#0284c7] transition shrink-0"
          aria-label="Open Navigation"
        >
          <Menu className="w-4 h-4" />
        </button>

        <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-[#f0f7ff] border border-[#bae6fd] text-[#0369a1] text-[11px] font-semibold shrink-0">
          <span className="w-1.5 h-1.5 rounded-full bg-[#0284c7]" />
          {user?.company_name || 'Staff Workspace'}
        </span>

        {user?.department && (
          <span className="hidden sm:inline-block px-2 py-0.5 rounded bg-slate-100 text-slate-600 text-[11px] font-medium">
            {user.department}
          </span>
        )}
      </div>

      <div className="flex items-center gap-2.5 shrink-0">
        <div className="hidden sm:flex items-center gap-1.5 text-[11px] text-slate-500 font-medium pr-2.5 border-r border-slate-200">
          <span>{dateStr}</span>
          <span className="text-slate-300">•</span>
          <span className="font-semibold text-slate-700 tabular-nums">{timeStr}</span>
        </div>

        <div ref={dropdownRef} className="relative">
          <button
            type="button"
            onClick={() => setDropdownOpen(!dropdownOpen)}
            className="flex items-center gap-2 px-1.5 py-1 rounded-md hover:bg-[#f0f7ff] border border-transparent hover:border-[#bae6fd] transition"
          >
            <div className="w-7 h-7 rounded-md bg-[#e0f2fe] text-[#0369a1] border border-[#bae6fd] flex items-center justify-center text-xs font-bold shrink-0">
              {user?.first_name?.charAt(0)?.toUpperCase() || 'E'}
            </div>
            <div className="hidden sm:block text-left leading-tight">
              <div className="text-xs font-semibold text-slate-800 max-w-[130px] truncate">
                {user?.first_name ? `${user.first_name} ${user.last_name || ''}`.trim() : 'Employee'}
              </div>
              <div className="text-[10px] font-medium text-[#0284c7]">{user?.role || 'Staff Desk'}</div>
            </div>
            <ChevronDown className="w-3.5 h-3.5 text-slate-400" />
          </button>

          {dropdownOpen && (
            <div className="absolute right-0 top-[calc(100%+6px)] w-52 bg-white border border-slate-200 rounded-lg shadow-lg p-1.5 z-50">
              <div className="px-2.5 py-2 border-b border-slate-100 mb-1">
                <div className="text-xs font-bold text-slate-900 truncate">
                  {user?.first_name} {user?.last_name}
                </div>
                <div className="text-[11px] text-slate-500 truncate mt-0.5">{user?.email}</div>
              </div>
              <button
                type="button"
                onClick={handleLogout}
                className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-md text-xs font-semibold text-rose-600 hover:bg-rose-50 transition"
              >
                <LogOut className="w-3.5 h-3.5" />
                Sign Out
              </button>
            </div>
          )}
        </div>
      </div>
    </header>
  );
};

export default Header;
