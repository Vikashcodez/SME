import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Building2, CalendarRange, Zap } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { useFinancialYear } from '../../context/FinancialYearContext';
import { useTallyKeyboard } from '../../context/TallyKeyboardContext';
import { branches as branchesApi } from '../../services/api';
import { getQuickAccessItems } from '../../config/gatewayMenu';
import TectumGatewayMenu from '../layout/TectumGatewayMenu';
import gatewayBuildingImg from '../../assets/gateway-building.png';

const formatFyText = (fy) => {
  if (!fy) return null;
  const label = String(fy.year_label || '').trim();
  if (!label) return null;
  if (/^fy\s+/i.test(label)) {
    return `Financial year ${label.replace(/^fy\s+/i, '')}`;
  }
  if (/^financial\s+year/i.test(label)) {
    return label;
  }
  return `Financial year ${label}`;
};

const TectumGatewayLanding = ({ subtitle }) => {
  const navigate = useNavigate();
  const { user, isSuperAdmin, isCompanyAdmin, isBranchAdmin } = useAuth();
  const { activeFY } = useFinancialYear();
  const tallyKb = useTallyKeyboard();

  const companyId = user?.company_id;
  const [branchesList, setBranchesList] = useState([]);
  const [activeBranchId, setActiveBranchId] = useState(() => {
    if (user?.branch_id) return String(user.branch_id);
    if (companyId) return localStorage.getItem(`active_branch_id_${companyId}`) || '';
    return '';
  });

  useEffect(() => {
    if (!companyId) return;
    let active = true;
    branchesApi
      .getAll({ company_id: companyId })
      .then((res) => {
        if (!active) return;
        const list = res.data?.data || [];
        setBranchesList(list);
        if (user?.branch_id) {
          setActiveBranchId(String(user.branch_id));
        } else {
          const saved = localStorage.getItem(`active_branch_id_${companyId}`);
          const validSaved = saved && list.some((b) => String(b.branch_id) === String(saved));
          const resolvedId = validSaved
            ? saved
            : list[0]?.branch_id
            ? String(list[0].branch_id)
            : '';
          if (resolvedId) setActiveBranchId(resolvedId);
        }
      })
      .catch(() => {
        // Fallback to user payload fields silently
      });
    return () => {
      active = false;
    };
  }, [companyId, user?.branch_id]);

  // Keep in sync when user switches active branch from the header
  useEffect(() => {
    const onBranchChange = (e) => {
      const nextId = e?.detail?.branchId;
      if (nextId) setActiveBranchId(String(nextId));
    };
    window.addEventListener('tectum:branch-change', onBranchChange);
    return () => window.removeEventListener('tectum:branch-change', onBranchChange);
  }, []);

  const activeBranchObj = useMemo(
    () => branchesList.find((b) => String(b.branch_id) === String(activeBranchId)) || null,
    [branchesList, activeBranchId]
  );

  const companyDisplayName = isSuperAdmin
    ? user?.company_name || 'TectumSME'
    : user?.company_name || 'TectumSME';

  const branchDisplayName = isSuperAdmin
    ? 'Platform Console'
    : activeBranchObj?.branch_name
    ? `${isCompanyAdmin && !isBranchAdmin ? 'Company Admin · ' : ''}Branch #${activeBranchObj.branch_id}: ${activeBranchObj.branch_name}`
    : user?.branch_name || user?.department || '';

  const fyDisplay = formatFyText(activeFY) || subtitle || '';

  const quickAccessItems = useMemo(
    () => getQuickAccessItems(tallyKb?.routes || []),
    [tallyKb?.routes]
  );

  return (
    <div className="min-h-[calc(100vh-48px)] w-full flex flex-col justify-between bg-linear-to-br from-[#edf4fd] via-[#e4effc] to-[#ebf3fd]">
      {/* Upper Stage: Architectural Illustration + Company/Branch/FY (Left) + Gateway Menu (Right) */}
      <div className="relative flex-1 flex items-center justify-center overflow-hidden px-4 sm:px-8 lg:px-12 py-6">
        <img
          src={gatewayBuildingImg}
          alt=""
          aria-hidden="true"
          className="hidden lg:block absolute left-0 bottom-0 w-[300px] xl:w-[350px] h-auto pointer-events-none select-none"
        />

        <div className="relative z-10 w-full max-w-[1260px] flex flex-col lg:flex-row items-center lg:items-start justify-between gap-8 lg:gap-12">
          {/* Left: Logged Company Name, Branch Name, and Financial Year */}
          <div className="w-full lg:flex-1 lg:max-w-[520px] lg:pt-12 text-center lg:text-left">
            <h1 className="text-[28px] sm:text-[36px] font-bold tracking-tight text-[#0f2544] leading-tight">
              {companyDisplayName}
            </h1>

            <div className="mt-3 flex flex-col items-center lg:items-start gap-1.5">
              {branchDisplayName && (
                <div className="inline-flex items-center gap-2 text-[15px] font-semibold text-[#1c3556]">
                  <Building2 className="w-4 h-4 text-[#1d6ce0] shrink-0" />
                  <span>{branchDisplayName}</span>
                </div>
              )}

              {fyDisplay && (
                <div className="inline-flex items-center gap-2 text-[14.5px] font-medium text-[#4f6d92]">
                  <CalendarRange className="w-4 h-4 text-[#4f6d92] shrink-0" />
                  <span>{fyDisplay}</span>
                </div>
              )}
            </div>
          </div>

          {/* Right: Single White Gateway Menu Panel */}
          <div className="w-full lg:w-[430px] shrink-0 flex justify-center lg:justify-end">
            <TectumGatewayMenu commands={tallyKb?.routes || []} variant="page" />
          </div>
        </div>
      </div>

      {/* Bottom Quick Access Bar: Direct Shortcuts Reference & Clickable Jumps */}
      {quickAccessItems.length > 0 && (
        <div className="relative z-20 bg-white/95 backdrop-blur-xs border-t border-[#d4e3f4] px-4 sm:px-8 lg:px-12 py-2.5">
          <div className="max-w-[1260px] mx-auto flex flex-col xl:flex-row xl:items-center justify-between gap-2.5">
            <div className="flex items-center gap-2 shrink-0">
              <span className="inline-flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-[0.07em] text-[#0b5ed7]">
                <Zap className="w-3.5 h-3.5" />
                Quick Access
              </span>
              <span className="text-[11px] text-[#5e7491] hidden sm:inline">
                Press shortcut key anytime or click to open
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              {quickAccessItems.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => navigate(item.path)}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-[#f8fbff] hover:bg-[#dfeeff] border border-[#d6e4f5] hover:border-[#1d6ce0] text-[12px] font-medium text-[#0f2544] hover:text-[#0b5ed7] transition"
                >
                  <kbd className="min-w-[20px] px-1.5 py-0.5 text-center rounded bg-white border border-[#cdddf0] text-[10.5px] font-mono font-semibold text-[#1d6ce0] leading-none">
                    {item.key}
                  </kbd>
                  <span>{item.quickLabel || item.label}</span>
                </button>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default TectumGatewayLanding;
