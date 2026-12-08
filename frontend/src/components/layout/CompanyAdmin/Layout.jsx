import { Outlet } from 'react-router-dom';
import Header from './Header';

const Layout = ({ children }) => {
  return (
    <div className="crm-shell-root tectum-workspace-shell" style={{ '--crm-sidebar-w': '0px' }}>
      <div className="crm-main-shell tectum-main-shell">
        <Header />
        <main className="crm-content-canvas tectum-content-canvas">
          {children || <Outlet />}
        </main>
      </div>
    </div>
  );
};

export default Layout;
