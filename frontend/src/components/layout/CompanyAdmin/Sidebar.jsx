import { useState } from 'react';
import { NavLink, useNavigate } from 'react-router-dom';
import { useAuth } from '../../../context/AuthContext';
import { useTallyKeyboard } from '../../../context/TallyKeyboardContext';
import Logo from '../../../assets/logo.png';
import {
  LayoutDashboard,
  BookOpen,
  CalendarRange,
  FileSpreadsheet,
  Wallet,
  Building2,
  Network,
  Receipt,
  FileText,
  Scale,
  TrendingUp,
  Landmark,
  Boxes,
  Package,
  Truck,
  Factory,
  ShieldCheck,
  RefreshCw,
  Users,
  Briefcase,
  UserCheck,
  Plus,
  Search,
  ChevronDown,
  ChevronRight,
  PanelLeftClose,
  PanelLeftOpen
} from 'lucide-react';

const Sidebar = ({ isCollapsed, onToggleCollapse, isMobileOpen, onCloseMobile }) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [expandedSections, setExpandedSections] = useState({
    'Gateway & Accounting': true,
    'Sales & Purchase': true,
    'Inventory & Mfg': false,
    'Organization & Masters': false
  });
  const { user } = useAuth();
  const navigate = useNavigate();
  const tallyKb = useTallyKeyboard();

  // De-duplicated Company Admin SME Finance + Tally + CRM Navigation
  const menuSections = [
    {
      label: 'Gateway & Accounting',
      items: [
        { path: '/company-dashboard', label: 'Finance Dashboard', icon: LayoutDashboard },
        { path: '/voucher-entry', label: 'Voucher Entry', icon: BookOpen, badge: 'F4–F9' },
        { path: '/day-book', label: 'Day Book & P&L', icon: BookOpen },
        { path: '/financial-year', label: 'Financial Year', icon: CalendarRange, badge: 'FY' },
        { path: '/ledger-management', label: 'Ledgers & Banking', icon: Wallet },
        { path: '/chart-of-accounts', label: 'Chart of Accounts', icon: Network },
        { path: '/trial-balance', label: 'Trial Balance', icon: Scale },
        { path: '/profit-and-loss', label: 'Profit & Loss A/c', icon: TrendingUp },
        { path: '/balance-sheet', label: 'Balance Sheet', icon: Scale }
      ]
    },
    {
      label: 'Sales & Purchase',
      items: [
        { path: '/sales-invoices', label: 'Sales Invoices', icon: Receipt },
        { path: '/quotations-orders', label: 'Quotations & Orders', icon: FileText },
        { path: '/purchase-invoices', label: 'Purchase Bills', icon: FileText },
        { path: '/receipts-settlement', label: 'Receipts & Settling', icon: Landmark },
        { path: '/party-master', label: 'Party Master', icon: Users },
        { path: '/tax-master', label: 'GST & Tax Master', icon: FileText }
      ]
    },
    {
      label: 'Inventory & Mfg',
      items: [
        { path: '/grn', label: 'Goods Receipt (GRN)', icon: Truck },
        { path: '/manufacturing-journal', label: 'Stock & Mfg Journal', icon: Factory },
        { path: '/raw-materials', label: 'Raw Material Master', icon: Package },
        { path: '/raw-material-inventory', label: 'Raw Materials Stock', icon: Package },
        { path: '/products', label: 'Product Master', icon: Boxes },
        { path: '/product-inventory', label: 'Finished Goods Stock', icon: Boxes },
        { path: '/production-masters', label: 'BOM & Production', icon: Factory },
        { path: '/production-orders', label: 'Production Orders', icon: Factory },
        { path: '/quality-checks', label: 'Quality Check (QC)', icon: ShieldCheck },
        { path: '/rework-management', label: 'Rework & Scrap', icon: RefreshCw },
        { path: '/assets-inventory', label: 'Fixed Assets', icon: Briefcase }
      ]
    },
    {
      label: 'Organization & Masters',
      items: [
        { path: '/branch', label: 'Branches', icon: Building2 },
        { path: '/employees', label: 'Employees', icon: UserCheck },
        { path: '/departments', label: 'Departments', icon: Network },
        { path: '/roles', label: 'Roles Master', icon: ShieldCheck },
        { path: '/services', label: 'Service Master', icon: Briefcase },
        { path: '/compliance', label: 'Statutory & GST/TDS', icon: ShieldCheck },
        { path: '/data-import-export', label: 'Excel Import / Export', icon: FileSpreadsheet, badge: 'Excel' }
      ]
    }
  ];

  const visibleMenuSections = menuSections
    .map((section) => ({
      ...section,
      items: section.items.filter(
        (item) => !searchQuery || item.label.toLowerCase().includes(searchQuery.toLowerCase())
      )
    }))
    .filter((section) => section.items.length > 0);

  const toggleSection = (label) => {
    setExpandedSections((current) => ({
      ...current,
      [label]: current[label] === undefined ? true : !current[label]
    }));
  };

  return (
    <aside className={`crm-sidebar-fixed ${isMobileOpen ? 'crm-sidebar-open' : ''}`}>
      {/* Brand Bar: flush 48px matching Top Header */}
      <div className="crm-sidebar-brand">
        <div className="flex items-center gap-2 min-w-0">
          <div className="w-7 h-7 rounded-md bg-[#f0f7ff] border border-[#bae6fd] flex items-center justify-center shrink-0 p-0.5">
            <img src={Logo} alt="Tectum Books" className="w-full h-full object-contain" />
          </div>
          {!isCollapsed && (
            <div className="min-w-0">
              <div className="text-[13px] font-bold tracking-tight text-slate-900 leading-none truncate">
                Tectum <span className="text-[#0284c7]">Books</span>
              </div>
              <div className="text-[10px] text-slate-400 font-medium truncate mt-0.5">
                {user?.company_name || 'Finance & CRM'}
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

      {/* Quick Voucher CTA + Search */}
      <div className="px-2.5 pt-2.5 pb-2 space-y-1.5 border-b border-slate-100 shrink-0">
        <button
          type="button"
          onClick={() => {
            navigate('/voucher-entry');
            onCloseMobile?.();
          }}
          className={`w-full flex items-center justify-center gap-1.5 bg-[#0284c7] hover:bg-[#0369a1] text-white font-semibold rounded-md transition ${
            isCollapsed ? 'h-8 px-0' : 'h-8 px-2.5 text-xs'
          }`}
          title="New Tally Voucher"
        >
          <Plus className="w-3.5 h-3.5 shrink-0" />
          {!isCollapsed && <span>New Voucher</span>}
        </button>

        {!isCollapsed && (
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Filter menu..."
              className="w-full h-[30px] pl-8 pr-2.5 bg-[#f8fafd] border border-slate-200 rounded-md text-xs text-slate-800 placeholder:text-slate-400 focus:bg-white focus:border-[#0284c7] focus:outline-none"
            />
          </div>
        )}
      </div>

      {/* Scrollable Menu Tree */}
      <nav className="flex-1 min-h-0 overflow-y-auto px-2 py-2 space-y-1">
        {visibleMenuSections.map((section) => {
          const isOpen = searchQuery ? true : (expandedSections[section.label] ?? true);
          return (
            <div key={section.label} className="pb-1">
              {!isCollapsed ? (
                <button
                  type="button"
                  onClick={() => toggleSection(section.label)}
                  className="w-full flex items-center justify-between px-2 py-1 text-[10px] font-bold uppercase tracking-wider text-slate-400 hover:text-slate-700 transition"
                >
                  <span className="truncate">{section.label}</span>
                  {isOpen ? (
                    <ChevronDown className="w-3 h-3 shrink-0" />
                  ) : (
                    <ChevronRight className="w-3 h-3 shrink-0" />
                  )}
                </button>
              ) : (
                <div className="my-1.5 mx-2 h-px bg-slate-100" />
              )}

              {(isCollapsed || isOpen) && (
                <ul className="space-y-0.5">
                  {section.items.map((item) => {
                    const Icon = item.icon || BookOpen;
                    return (
                      <li key={`${section.label}-${item.path}`}>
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
                              <Icon
                                className={`w-3.5 h-3.5 shrink-0 ${
                                  isActive ? 'text-[#0284c7]' : 'text-slate-400'
                                }`}
                              />
                              {!isCollapsed && (
                                <span className="flex-1 truncate">{item.label}</span>
                              )}
                              {!isCollapsed && (item.badge || tallyKb?.getHotkeyForPath?.(item.path)) && (
                                <kbd className="px-1.5 py-0.5 text-[9px] font-mono font-bold rounded bg-[#f0f7ff] text-[#0369a1] border border-[#bae6fd] shrink-0 leading-none">
                                  {item.badge || tallyKb?.getHotkeyForPath?.(item.path)}
                                </kbd>
                              )}
                            </>
                          )}
                        </NavLink>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          );
        })}
      </nav>

      {/* Clean Footer */}
      <div className="px-3 py-2 border-t border-slate-100 bg-[#f8fafd] flex items-center justify-between text-[10px] text-slate-400 font-semibold shrink-0">
        {!isCollapsed && <span>Tectum FinCRM</span>}
        <span>Tally Mode</span>
      </div>
    </aside>
  );
};

export default Sidebar;
