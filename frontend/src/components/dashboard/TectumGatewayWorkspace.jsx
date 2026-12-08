import { useSearchParams } from 'react-router-dom';
import { useFinancialYear } from '../../context/FinancialYearContext';
import { useTallyKeyboard } from '../../context/TallyKeyboardContext';
import TectumGatewayMenu from '../layout/TectumGatewayMenu';
import TectumBreadcrumb from '../layout/TectumBreadcrumb';
import FinanceWorkspaceDashboard from './FinanceWorkspaceDashboard';
import gatewayBuildingImg from '../../assets/gateway-building.png';

const formatFyDisplay = (fy) => {
  if (!fy) return 'Active financial year';
  const label = String(fy.year_label || '').trim();
  if (!label) return 'Active financial year';
  // Normalize "FY 2026-2027" -> "Financial year 2026–27" or show exact label cleanly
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
  const tallyKb = useTallyKeyboard();

  if (searchParams.get('view') === 'overview') {
    return (
      <div className="max-w-[1440px] mx-auto px-4 sm:px-6 py-4 space-y-3">
        <TectumBreadcrumb section="Reports" current="Finance Overview" />
        <FinanceWorkspaceDashboard mode={mode} fySectionTitle={fySectionTitle} />
      </div>
    );
  }

  return (
    <div className="relative min-h-[calc(100vh-48px)] w-full overflow-hidden bg-linear-to-br from-[#edf4fd] via-[#e4effc] to-[#ebf3fd] flex items-center justify-center px-4 sm:px-8 py-8">
      {/* Subtle pale-blue architectural illustration exclusive to Gateway landing page */}
      <img
        src={gatewayBuildingImg}
        alt=""
        aria-hidden="true"
        className="hidden lg:block absolute left-0 bottom-0 w-[310px] xl:w-[360px] h-auto pointer-events-none select-none"
      />

      {/* Main 2-part Gateway Stage */}
      <div className="relative z-10 w-full max-w-[1160px] flex flex-col lg:flex-row items-center lg:items-start justify-center lg:justify-between gap-8 lg:gap-12">
        {/* Left: Workspace Title & Active Financial Year */}
        <div className="w-full lg:w-[300px] lg:pt-16 text-center lg:text-left shrink-0">
          <h1 className="text-[32px] sm:text-[38px] font-bold tracking-tight text-[#0f2544] leading-tight">
            Workspace
          </h1>
          <p className="mt-1.5 text-[15px] font-medium text-[#4f6d92]">
            {formatFyDisplay(activeFY)}
          </p>
        </div>

        {/* Center: Single White Gateway Menu Panel */}
        <div className="w-full flex justify-center lg:justify-start lg:pr-20">
          <TectumGatewayMenu commands={tallyKb?.routes || []} variant="page" />
        </div>
      </div>
    </div>
  );
};

export default TectumGatewayWorkspace;
