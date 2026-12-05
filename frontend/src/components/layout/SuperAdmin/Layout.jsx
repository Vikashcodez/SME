import React, { useState, useEffect } from 'react';
import { Outlet, useLocation } from 'react-router-dom';
import Sidebar from './Sidebar';
import Header from './Header';

const Layout = ({ children }) => {
  const [isCollapsed, setIsCollapsed] = useState(false);
  const [isMobileOpen, setIsMobileOpen] = useState(false);
  const location = useLocation();

  useEffect(() => {
    setIsMobileOpen(false);
  }, [location.pathname, location.hash]);

  const sidebarWidth = isCollapsed ? '56px' : '224px';

  return (
    <div className="crm-shell-root" style={{ '--crm-sidebar-w': sidebarWidth }}>
      <div
        className={`crm-mobile-backdrop ${isMobileOpen ? 'crm-backdrop-open' : ''}`}
        onClick={() => setIsMobileOpen(false)}
      />

      <Sidebar
        isCollapsed={isCollapsed}
        onToggleCollapse={() => setIsCollapsed(!isCollapsed)}
        isMobileOpen={isMobileOpen}
        onCloseMobile={() => setIsMobileOpen(false)}
      />

      <div className="crm-main-shell">
        <Header toggleSidebar={() => setIsMobileOpen(!isMobileOpen)} />
        <main className="crm-content-canvas">
          {children || <Outlet />}
        </main>
      </div>
    </div>
  );
};

export default Layout;
