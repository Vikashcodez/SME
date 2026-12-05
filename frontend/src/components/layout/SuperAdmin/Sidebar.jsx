import React, { useState } from 'react';
import { NavLink } from 'react-router-dom';
import { useTallyKeyboard } from '../../../context/TallyKeyboardContext';
import Logo from '../../../assets/logo.png';
import {
  LayoutDashboard,
  Building2,
  FileSpreadsheet,
  Search,
  PanelLeftClose,
  PanelLeftOpen
} from 'lucide-react';

const Sidebar = ({ isCollapsed, onToggleCollapse, isMobileOpen, onCloseMobile }) => {
  const [searchQuery, setSearchQuery] = useState('');
  const tallyKb = useTallyKeyboard();

  const menuSections = [
    {
      label: 'Platform Control',
      items: [
        { path: '/dashboard', label: 'Platform Overview', icon: LayoutDashboard },
        { path: '/companies', label: 'Companies Directory', icon: Building2 },
        { path: '/super-admin/data-import-export', label: 'Data Import / Export', icon: FileSpreadsheet }
      ]
    }
  ];

  const filteredSections = menuSections
    .map((section) => ({
      ...section,
      items: section.items.filter(
        (item) => !searchQuery || item.label.toLowerCase().includes(searchQuery.toLowerCase())
      )
    }))
    .filter((section) => section.items.length > 0);

  return (
    <aside className={`crm-sidebar-fixed ${isMobileOpen ? 'crm-sidebar-open' : ''}`}>
      {/* Brand Bar */}
      <div className="crm-sidebar-brand">
        <div className="flex items-center gap-2 min-w-0">
          <div className="w-7 h-7 rounded-md bg-[#f0f7ff] border border-[#bae6fd] flex items-center justify-center shrink-0 p-0.5">
            <img src={Logo} alt="Tectum FinCRM" className="w-full h-full object-contain" />
          </div>
          {!isCollapsed && (
            <div className="min-w-0">
              <div className="text-[13px] font-bold tracking-tight text-slate-900 leading-none truncate">
                Tectum <span className="text-[#0284c7]">Platform</span>
              </div>
              <div className="text-[10px] text-slate-400 font-medium truncate mt-0.5">
                Super Admin Console
              </div>
            </div>
          )}
        </div>
        <button
          type="button"
          onClick={onToggleCollapse}
          className="hidden lg:inline-flex items-center justify-center w-6 h-6 rounded text-slate-400 hover:text-[#0284c7] hover:bg-[#f0f7ff] transition shrink-0"
          title={isCollapsed ? 'Expand Sidebar' : 'Collapse Sidebar'}
        >
          {isCollapsed ? <PanelLeftOpen className="w-3.5 h-3.5" /> : <PanelLeftClose className="w-3.5 h-3.5" />}
        </button>
      </div>

      {/* Search */}
      {!isCollapsed && (
        <div className="px-2.5 pt-2.5 pb-2 border-b border-slate-100 shrink-0">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Filter console..."
              className="w-full h-[30px] pl-8 pr-2.5 bg-[#f8fafd] border border-slate-200 rounded-md text-xs text-slate-800 placeholder:text-slate-400 focus:bg-white focus:border-[#0284c7] focus:outline-none"
            />
          </div>
        </div>
      )}

      {/* Menu */}
      <nav className="flex-1 min-h-0 overflow-y-auto px-2 py-2 space-y-2">
        {filteredSections.map((section) => (
          <div key={section.label}>
            {!isCollapsed && (
              <div className="px-2 py-1 text-[10px] font-bold uppercase tracking-wider text-slate-400">
                {section.label}
              </div>
            )}
            <ul className="space-y-0.5">
              {section.items.map((item) => {
                const Icon = item.icon;
                return (
                  <li key={item.path}>
                    <NavLink
                      to={item.path}
                      onClick={() => onCloseMobile?.()}
                      title={item.label}
                      className={({ isActive }) =>
                        `crm-nav-item ${isCollapsed ? 'justify-center px-0' : ''} ${isActive ? 'active' : ''}`
                      }
                    >
                      {({ isActive }) => (
                        <>
                          <Icon className={`w-3.5 h-3.5 shrink-0 ${isActive ? 'text-[#0284c7]' : 'text-slate-400'}`} />
                          {!isCollapsed && <span className="flex-1 truncate">{item.label}</span>}
                          {!isCollapsed && tallyKb?.getHotkeyForPath?.(item.path) && (
                            <kbd className="px-1.5 py-0.5 text-[9px] font-mono font-bold rounded bg-[#f0f7ff] text-[#0369a1] border border-[#bae6fd] shrink-0 leading-none">
                              {tallyKb.getHotkeyForPath(item.path)}
                            </kbd>
                          )}
                        </>
                      )}
                    </NavLink>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </nav>

      {/* Footer */}
      <div className="px-3 py-2 border-t border-slate-100 bg-[#f8fafd] flex items-center justify-between text-[10px] text-slate-400 font-semibold shrink-0">
        {!isCollapsed && <span>Tectum Platform</span>}
        <span>Admin</span>
      </div>
    </aside>
  );
};

export default Sidebar;
