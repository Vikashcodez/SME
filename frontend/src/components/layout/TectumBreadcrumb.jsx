import { Link } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';

const TectumBreadcrumb = ({ section = 'Reports', current }) => {
  const { isSuperAdmin, isBranchAdmin, isEmployee } = useAuth();
  const homePath = isSuperAdmin
    ? '/dashboard'
    : isEmployee
    ? '/employee-dashboard'
    : isBranchAdmin
    ? '/branch-dashboard'
    : '/company-dashboard';

  return (
    <nav aria-label="Breadcrumb" className="flex items-center gap-1.5 text-[12px] font-medium text-slate-500">
      <Link to={homePath} className="hover:text-[#0b5ed7] transition">
        Workspace
      </Link>
      <span className="text-slate-300">/</span>
      <span className={current ? 'text-slate-600' : 'text-[#0b5ed7] font-semibold'}>{section}</span>
      {current && (
        <>
          <span className="text-slate-300">/</span>
          <span className="text-[#0b5ed7] font-semibold">{current}</span>
        </>
      )}
    </nav>
  );
};

export default TectumBreadcrumb;
