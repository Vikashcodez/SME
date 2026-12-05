import { useState } from 'react';
import { NavLink } from 'react-router-dom';
import { useAuth } from '../../../context/AuthContext';
import Logo from '../../../assets/logo.png';
import { ChevronDown, ChevronRight } from 'lucide-react';

const Sidebar = ({ isCollapsed, onToggleCollapse }) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [expandedSections, setExpandedSections] = useState({});
  const { user } = useAuth();

  const menuSections = [
    {
      label: 'Overview',
      items: [
        { path: '/branch-dashboard', label: 'Branch Dashboard' },
        { path: '/branch/voucher-entry', label: 'Tally Voucher Entry' },
        { path: '/branch/financial-year', label: 'Financial Year Config' },
        { path: '/branch/data-import-export', label: 'Import & Export Hub' },
      ]
    },
    {
      label: 'Finance & Accounting',
      items: [
        { path: '/branch/voucher-entry', label: 'Tally Voucher Entry (All)' },
        { path: '/branch/financial-year', label: 'Financial Year Config' },
        { path: '/branch/ledger-management', label: 'Ledger & Banking' },
        { path: '/branch/chart-of-accounts', label: 'Chart of Accounts' },
        { path: '/branch/tax-master', label: 'Tax Master' },
        { path: '/branch/purchase-invoices', label: 'Purchase Invoices & Bills' },
        { path: '/branch/sales-invoices', label: 'Sales Invoices & Billing' },
        { path: '/branch/receipts-settlement', label: 'Receipts & Settlements' },
        { path: '/branch/day-book', label: 'Day Book & Vouchers' },
        { path: '/branch/trial-balance', label: 'Trial Balance & Audit' },
        { path: '/branch/profit-and-loss', label: 'Profit & Loss Account' },
        { path: '/branch/balance-sheet', label: 'Balance Sheet' },
      ]
    },
    {
      label: 'Inventory Management',
      items: [
        { path: '/branch/raw-materials', label: 'Raw Material Master' },
        { path: '/branch/products', label: 'Product Master' },
        { path: '/branch/grn', label: 'Goods Receipt (GRN)' },
        { path: '/branch/raw-material-inventory', label: 'Raw Materials Stock' },
        { path: '/branch/manufacturing-journal', label: 'Stock & Mfg Journal' },
        { path: '/branch/product-inventory', label: 'Finished Goods Stock' },
        { path: '/branch/assets-inventory', label: 'Assets Inventory' },
      ]
    },
    {
      label: 'Procurement & Suppliers',
      items: [
        { path: '/branch/party-master', label: 'Party Master' },
        { path: '/branch-dashboard#purchase-tracking', label: 'Purchase Tracking' },
      ]
    },
    {
      label: 'Production & Manufacturing',
      items: [
        { path: '/branch/production', label: 'Production & Manufacturing' },
        { path: '/branch/quality-checks', label: 'Quality Check (QC)' },
        { path: '/branch/rework-management', label: 'Rework & Rejections' },
      ]
    },
    {
      label: 'Sales & Customers',
      items: [
        { path: '/branch/quotations-orders', label: 'Quotations' },
        { path: '/branch/services', label: 'Service Master' },
      ]
    },
    {
      label: 'HR & Administration',
      items: [
        { path: '/branch/roles', label: 'Roles Master' },
        { path: '/branch/departments', label: 'Departments' },
        { path: '/branch/employees', label: 'Employees' },
        { path: '/branch/compliance', label: 'Compliance & Payroll' },
        { path: '/branch/financial-year', label: 'Financial Year Settings' },
        { path: '/branch-dashboard#settings', label: 'Branch Settings' },
      ]
    },
    {
      label: 'Compliance & Statutory Management',
      items: [
        { path: '/branch/compliance', label: 'GST Compliance' },
        { path: '/branch/compliance#tds', label: 'TDS' },
        { path: '/branch/compliance#pf-esi', label: 'PF & ESI' },
        { path: '/branch/compliance#professional-tax', label: 'Professional Tax' },
        { path: '/branch/compliance#payroll', label: 'Payroll Compliance' },
        { path: '/branch/compliance#statutory-reports', label: 'Statutory Reports' },
        { path: '/branch/compliance#due-date-alerts', label: 'Compliance Due-Date Alerts' },
      ]
    },
    {
      label: 'Business Intelligence & Reports',
      items: [
        { path: '/branch-dashboard#analytics', label: 'Branch Analytics' },
        { path: '/branch-dashboard#reports', label: 'Daily Reports' },
        { path: '/branch-dashboard#financial-analytics', label: 'Financial Analytics' },
        { path: '/branch-dashboard#inventory-analytics', label: 'Inventory Analytics' },
        { path: '/branch-dashboard#procurement-analytics', label: 'Procurement Analytics' },
        { path: '/branch-dashboard#production-analytics', label: 'Production Analytics' },
        { path: '/branch-dashboard#sales-analytics', label: 'Sales Analytics' },
        { path: '/branch-dashboard#performance', label: 'Business Performance Dashboard' },
      ]
    }
  ];

  const filteredSections = menuSections.map(section => ({
    ...section,
    items: section.items.filter(item =>
      !searchQuery || item.label.toLowerCase().includes(searchQuery.toLowerCase())
    )
  })).filter(section => section.items.length > 0);

  const toggleSection = (label) => {
    setExpandedSections(current => ({
      ...current,
      [label]: !current[label]
    }));
  };

  const sidebarWidth = isCollapsed ? 62 : 236;

  return (
    <>
      <style>{`
        @import url('https://fonts.googleapis.com/css2?family=Inter:wght@300;400;500;600;700;800&display=swap');

        .crm-sidebar * {
          font-family: 'Inter', -apple-system, BlinkMacSystemFont, sans-serif;
          box-sizing: border-box;
        }

        .crm-sidebar::-webkit-scrollbar { width: 0; }

        .crm-nav-scroll {
          overflow-y: auto;
          overflow-x: hidden;
          scrollbar-width: thin;
          scrollbar-color: #cbd5e1 transparent;
        }
        .crm-nav-scroll::-webkit-scrollbar {
          width: 4px;
        }
        .crm-nav-scroll::-webkit-scrollbar-track {
          background: transparent;
        }
        .crm-nav-scroll::-webkit-scrollbar-thumb {
          background: #cbd5e1;
          border-radius: 4px;
        }
        .crm-nav-scroll::-webkit-scrollbar-thumb:hover {
          background: #94a3b8;
        }

        .crm-nav-link {
          display: flex;
          align-items: center;
          padding: 0 14px;
          height: 33px;
          border-radius: 6px;
          color: #334155;
          text-decoration: none;
          transition: color 0.12s, background 0.12s;
          font-size: 12.5px;
          font-weight: 500;
          letter-spacing: 0.01em;
          position: relative;
          cursor: pointer;
        }
        .crm-nav-link:hover {
          color: #374151;
          background: #f9fafb;
        }
        .crm-nav-link.active {
          color: #1d4ed8;
          background: #eff6ff;
          font-weight: 600;
        }
        .crm-nav-link.active::before {
          content: '';
          position: absolute;
          left: 0;
          top: 9px;
          bottom: 9px;
          width: 2.5px;
          background: #2563eb;
          border-radius: 2px;
        }

        .crm-nav-link-collapsed {
          display: flex;
          align-items: center;
          justify-content: center;
          height: 33px;
          border-radius: 6px;
          color: #9ca3af;
          text-decoration: none;
          transition: color 0.12s, background 0.12s;
          font-size: 11px;
          font-weight: 600;
          letter-spacing: 0.02em;
          cursor: pointer;
        }
        .crm-nav-link-collapsed:hover {
          color: #6b7280;
          background: #f9fafb;
        }
        .crm-nav-link-collapsed.active {
          color: #2563eb;
          background: #eff6ff;
        }

        .crm-tip-wrap { position: relative; }
        .crm-tip-wrap .crm-tip {
          position: absolute;
          left: calc(100% + 10px);
          top: 50%;
          transform: translateY(-50%);
          background: #1e293b;
          color: #f1f5f9;
          padding: 4px 9px;
          border-radius: 5px;
          font-size: 11px;
          font-weight: 500;
          white-space: nowrap;
          pointer-events: none;
          opacity: 0;
          transition: opacity 0.12s;
          z-index: 200;
          box-shadow: 0 3px 10px rgba(0,0,0,0.2);
        }
        .crm-tip-wrap .crm-tip::before {
          content: '';
          position: absolute;
          left: -3px;
          top: 50%;
          transform: translateY(-50%) rotate(45deg);
          width: 6px;
          height: 6px;
          background: #1e293b;
        }
        .crm-tip-wrap:hover .crm-tip { opacity: 1; }

        .crm-search {
          width: 100%;
          padding: 7px 11px;
          background: #f9fafb;
          border: 1px solid #f3f4f6;
          border-radius: 6px;
          color: #111827;
          font-size: 12px;
          font-weight: 400;
          outline: none;
          transition: border-color 0.15s, background 0.15s, box-shadow 0.15s;
        }
        .crm-search:focus {
          background: #fff;
          border-color: #bfdbfe;
          box-shadow: 0 0 0 2px rgba(37,99,235,0.06);
        }
        .crm-search::placeholder { color: #9ca3af; }

        .crm-col-btn {
          background: none;
          border: 1px solid #f3f4f6;
          color: #9ca3af;
          cursor: pointer;
          display: flex;
          align-items: center;
          justify-content: center;
          width: 22px;
          height: 22px;
          border-radius: 5px;
          transition: all 0.12s;
          padding: 0;
          font-size: 13px;
          line-height: 1;
          flex-shrink: 0;
        }
        .crm-col-btn:hover {
          color: #6b7280;
          border-color: #e5e7eb;
          background: #f9fafb;
        }
      `}</style>

      <div
        className="crm-sidebar"
        style={{
          width: sidebarWidth,
          height: '100vh',
          maxHeight: '100vh',
          background: '#ffffff',
          position: 'fixed',
          left: 0,
          top: 0,
          bottom: 0,
          zIndex: 50,
          display: 'flex',
          flexDirection: 'column',
          transition: 'width 0.2s cubic-bezier(0.22,1,0.36,1)',
          overflow: 'hidden',
          borderRight: '1px solid #f0f0f0'
        }}
      >
        {/* Top accent line */}
        <div style={{
          height: '2px',
          background: 'linear-gradient(90deg, #10b981 0%, #059669 40%, #2563eb 100%)',
          flexShrink: 0
        }} />

        {/* Header */}
        <div style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '0 14px',
          height: '52px',
          minHeight: '52px',
          maxHeight: '52px',
          flexShrink: 0
        }}>
          <div style={{
            display: 'flex',
            alignItems: 'center',
            gap: '8px',
            overflow: 'hidden',
            flex: 1,
            minWidth: 0
          }}>
            <img
              src={Logo}
              alt="Tectum SME"
              style={{
                width: '28px',
                height: '28px',
                objectFit: 'contain',
                flexShrink: 0
              }}
            />
            {!isCollapsed && (
              <div style={{ display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
                <span style={{
                  fontSize: '13px',
                  fontWeight: 700,
                  color: '#111827',
                  letterSpacing: '-0.02em',
                  whiteSpace: 'nowrap',
                  overflow: 'hidden'
                }}>
                  Tectum<span style={{ color: '#059669' }}>Branch</span>
                </span>
                <span style={{
                  fontSize: '10px',
                  color: '#6b7280',
                  fontWeight: 500,
                  whiteSpace: 'nowrap',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis'
                }}>
                  {user?.branch_name || user?.company_name || 'Branch Admin'}
                </span>
              </div>
            )}
          </div>

          <button
            onClick={onToggleCollapse}
            className="crm-col-btn"
            title={isCollapsed ? 'Expand' : 'Collapse'}
          >
            {isCollapsed ? '→' : '←'}
          </button>
        </div>

        {/* Search */}
        {!isCollapsed && (
          <div style={{ padding: '0 16px 12px', flexShrink: 0 }}>
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="crm-search"
              placeholder="Search branch..."
            />
          </div>
        )}

        {/* Navigation */}
        <nav
          className="crm-nav-scroll"
          style={{
            flex: '1 1 0%',
            minHeight: 0,
            overflowY: 'auto',
            overflowX: 'hidden',
            padding: '2px 0 20px 0'
          }}
        >
          {filteredSections.map((section, sIdx) => (
            <div key={section.label}>
              {!isCollapsed ? (
                <button
                  type="button"
                  onClick={() => toggleSection(section.label)}
                  aria-expanded={Boolean(searchQuery || expandedSections[section.label])}
                  style={{
                    width: '100%',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    padding: sIdx === 0 ? '6px 14px 5px 18px' : '14px 14px 5px 18px',
                    border: 0,
                    background: 'transparent',
                    cursor: 'pointer',
                    fontSize: '9px',
                    fontWeight: 700,
                    color: '#1f2937',
                    letterSpacing: '0.09em',
                    textTransform: 'uppercase',
                    textAlign: 'left'
                  }}
                >
                  <span>{section.label}</span>
                  {searchQuery || expandedSections[section.label]
                    ? <ChevronDown size={13} />
                    : <ChevronRight size={13} />}
                </button>
              ) : (
                <>
                  {sIdx > 0 && (
                    <div style={{ margin: '6px 14px', height: '1px', background: '#f3f4f6' }} />
                  )}
                </>
              )}

              {(isCollapsed || searchQuery || expandedSections[section.label]) && <ul style={{
                listStyle: 'none',
                margin: 0,
                padding: isCollapsed ? '0 10px' : '0 8px',
                display: 'flex',
                flexDirection: 'column',
                gap: '1px'
              }}>
                {section.items.map((item) => (
                  <li key={item.label}>
                    {isCollapsed ? (
                      <div className="crm-tip-wrap">
                        <NavLink
                          to={item.path}
                          className={({ isActive }) =>
                            `crm-nav-link-collapsed${isActive ? ' active' : ''}`
                          }
                          title={item.label}
                        >
                          {item.label.charAt(0)}
                        </NavLink>
                        <div className="crm-tip">{item.label}</div>
                      </div>
                    ) : (
                      <NavLink
                        to={item.path}
                        className={({ isActive }) =>
                          `crm-nav-link${isActive ? ' active' : ''}`
                        }
                      >
                        <span style={{
                          flex: 1,
                          whiteSpace: 'nowrap',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          minWidth: 0
                        }}>
                          {item.label}
                        </span>
                        {item.badge && (
                          <span style={{
                            fontSize: '9.5px',
                            fontWeight: 600,
                            color: '#059669',
                            background: '#ecfdf5',
                            padding: '1px 6px',
                            borderRadius: '7px',
                            flexShrink: 0,
                            lineHeight: '1.5'
                          }}>
                            {item.badge}
                          </span>
                        )}
                      </NavLink>
                    )}
                  </li>
                ))}
              </ul>}
            </div>
          ))}
        </nav>

        {/* Bottom — branch tag & version */}
        <div style={{
          padding: '10px 16px',
          borderTop: '1px solid #f5f5f5',
          background: '#ffffff',
          flexShrink: 0,
          display: 'flex',
          alignItems: 'center',
          justifyContent: isCollapsed ? 'center' : 'space-between',
          zIndex: 10
        }}>
          {!isCollapsed && (
            <span style={{
              fontSize: '10px',
              color: '#059669',
              fontWeight: 600,
              background: '#ecfdf5',
              padding: '2px 6px',
              borderRadius: '4px'
            }}>
              {user?.branch_code || 'BRANCH'}
            </span>
          )}
          <span style={{
            fontSize: '9px',
            color: '#d1d5db',
            fontWeight: 600,
            letterSpacing: '0.05em'
          }}>
            {isCollapsed ? '·' : 'v2.4'}
          </span>
        </div>
      </div>
    </>
  );
};

export default Sidebar;
