import { useSearchParams } from 'react-router-dom';
import { useFinancialYear } from '../../context/FinancialYearContext';
import TectumGatewayLanding from './TectumGatewayLanding';
import TectumBreadcrumb from '../layout/TectumBreadcrumb';
import TectumFooter from '../layout/TectumFooter';
import FinanceWorkspaceDashboard from './FinanceWorkspaceDashboard';

const formatFyDisplay = (fy) => {
  if (!fy) return 'Active financial year';
  const label = String(fy.year_label || '').trim();
  if (!label) return 'Active financial year';
  if (/^fy\s+/i.test(label)) {
    return `Financial year ${label.replace(/^fy\s+/i, '')}`;
  }
  if (/^financial\s+year/i.test(label)) {
    return label;
  }
  return `Financial year ${label}`;
};

const TectumGatewayWorkspace = ({ mode = 'company', fySectionTitle }) => {
  const [searchParams] = useSearchParams();
  const { activeFY } = useFinancialYear();

  if (searchParams.get('view') === 'overview') {
    return (
      <div className="max-w-[1440px] mx-auto px-4 sm:px-6 py-4 space-y-4">
        <TectumBreadcrumb section="Reports" current="Finance Overview" />
        <div className="tectum-universal-page">
          <FinanceWorkspaceDashboard mode={mode} fySectionTitle={fySectionTitle} />
        </div>
        <TectumFooter
          hints={[
            { keys: ['Alt+G'], label: 'Gateway switcher' },
            { keys: ['F8'], label: 'Sales voucher' },
            { keys: ['F5'], label: 'Payment voucher' },
            { keys: ['Esc'], label: 'Back' }
          ]}
        />
      </div>
    );
  }

  return <TectumGatewayLanding subtitle={formatFyDisplay(activeFY)} />;
};

export default TectumGatewayWorkspace;
