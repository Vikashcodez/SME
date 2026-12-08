import { useState, useEffect, useMemo } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { companies as companiesApi } from '../services/api';
import TectumGatewayLanding from '../components/dashboard/TectumGatewayLanding';
import TectumBreadcrumb from '../components/layout/TectumBreadcrumb';
import TectumFooter from '../components/layout/TectumFooter';
import { Plus, RefreshCw, Search, ArrowRight, FileSpreadsheet } from 'lucide-react';

const SuperAdminDashboard = () => {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const isOverview = searchParams.get('view') === 'overview';
  const [companyList, setCompanyList] = useState([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');

  const loadCompanies = async () => {
    try {
      setLoading(true);
      const res = await companiesApi.getAll();
      setCompanyList(res.data?.data || []);
    } catch (err) {
      console.error('Failed to load companies:', err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!isOverview) return;
    let cancelled = false;
    companiesApi
      .getAll()
      .then((res) => {
        if (!cancelled) {
          setCompanyList(res.data?.data || []);
        }
      })
      .catch((err) => {
        console.error('Failed to load companies:', err);
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [isOverview]);

  const stats = useMemo(() => {
    const total = companyList.length;
    const withGst = companyList.filter((c) => Boolean(c.gst_no)).length;
    const typesMap = new Map();
    companyList.forEach((c) => {
      const t = (c.company_type || 'SME / General').trim();
      typesMap.set(t, (typesMap.get(t) || 0) + 1);
    });
    const typeBreakdown = Array.from(typesMap.entries())
      .map(([label, count]) => ({
        label,
        count,
        pct: total > 0 ? Math.round((count / total) * 100) : 0
      }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 5);

    const uniqueCities = new Set(
      companyList.map((c) => String(c.city || '').trim()).filter(Boolean)
    ).size;

    return { total, withGst, uniqueCities, typeBreakdown };
  }, [companyList]);

  const filteredCompanies = useMemo(() => {
    const q = search.trim().toLowerCase();
    return companyList.filter(
      (c) =>
        !q ||
        String(c.company_name || '').toLowerCase().includes(q) ||
        String(c.company_code || '').toLowerCase().includes(q) ||
        String(c.email_id || '').toLowerCase().includes(q)
    );
  }, [companyList, search]);

  if (!isOverview) {
    return <TectumGatewayLanding subtitle="Platform Console" />;
  }

  return (
    <div className="max-w-[1440px] mx-auto px-4 sm:px-6 py-4 space-y-4">
      <div className="space-y-2">
        <TectumBreadcrumb section="Reports" current="Platform Overview" />

        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h1 className="text-[24px] sm:text-[26px] font-bold tracking-tight text-[#0f2544] leading-tight">
              Platform Overview
            </h1>
            <p className="text-xs text-[#5e7491] mt-0.5">
              Registered SME tenants, GST profiles, and central master directory
            </p>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            <button
              type="button"
              onClick={() => navigate('/super-admin/data-import-export')}
              className="h-9 px-3.5 bg-white border border-[#cfddef] hover:bg-[#f4f9ff] text-[#0f2544] rounded-lg text-[13px] font-semibold inline-flex items-center gap-1.5 transition"
            >
              <FileSpreadsheet className="w-4 h-4 text-[#1d6ce0]" />
              <span>Import / Export</span>
            </button>
            <button
              type="button"
              onClick={() => navigate('/companies')}
              className="h-9 px-4 bg-[#1d6ce0] hover:bg-[#1458c2] text-white rounded-lg text-[13px] font-semibold inline-flex items-center gap-1.5 transition"
            >
              <Plus className="w-4 h-4" />
              <span>Manage Companies</span>
            </button>
            <button
              type="button"
              onClick={loadCompanies}
              className="w-9 h-9 bg-white border border-[#cfddef] hover:bg-[#f4f9ff] text-[#334e6f] rounded-lg flex items-center justify-center transition"
              title="Refresh"
            >
              <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin text-[#1d6ce0]' : ''}`} />
            </button>
          </div>
        </div>
      </div>

      {/* KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="bg-white border border-[#d6e2f0] rounded-xl p-4 shadow-[0_2px_10px_rgba(15,37,68,0.03)]">
          <div className="text-[11px] font-bold uppercase tracking-wider text-[#5e7491]">
            Registered Companies
          </div>
          <div className="text-[24px] font-bold text-[#0f2544] mt-1 tabular-nums">{stats.total}</div>
          <div className="text-xs text-slate-500 mt-1">Active organizations in database</div>
        </div>

        <div className="bg-white border border-[#d6e2f0] rounded-xl p-4 shadow-[0_2px_10px_rgba(15,37,68,0.03)]">
          <div className="text-[11px] font-bold uppercase tracking-wider text-[#5e7491]">
            GST-Registered Entities
          </div>
          <div className="text-[24px] font-bold text-[#0b5ed7] mt-1 tabular-nums">{stats.withGst}</div>
          <div className="text-xs text-slate-500 mt-1">With verified GSTIN compliance field</div>
        </div>

        <div className="bg-white border border-[#d6e2f0] rounded-xl p-4 shadow-[0_2px_10px_rgba(15,37,68,0.03)]">
          <div className="text-[11px] font-bold uppercase tracking-wider text-[#5e7491]">
            Categories &amp; Cities
          </div>
          <div className="text-[24px] font-bold text-[#0f2544] mt-1 tabular-nums">
            {stats.typeBreakdown.length} Types · {stats.uniqueCities} Cities
          </div>
          <div className="text-xs text-slate-500 mt-1">Across platform organizations</div>
        </div>
      </div>

      {/* Directory + Tenant Breakdown */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
        <div className="lg:col-span-8 bg-white border border-[#d6e2f0] rounded-xl shadow-[0_2px_10px_rgba(15,37,68,0.03)] overflow-hidden">
          <div className="px-4 py-3 border-b border-[#e5eef8] flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
            <div>
              <h2 className="text-[15px] font-bold text-[#0f2544]">Registered Companies</h2>
              <p className="text-xs text-[#5e7491]">Live records from companies master table</p>
            </div>
            <div className="relative w-full sm:w-64">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search name or code..."
                className="w-full h-9 pl-9 pr-3 bg-[#f8fbff] border border-[#cfddef] rounded-lg text-[13px] text-[#0f2544] focus:bg-white focus:border-[#1d6ce0] focus:outline-none"
              />
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-[13px]">
              <thead>
                <tr className="bg-[#eaf2fc] border-b border-[#d6e4f5] text-[12px] font-semibold text-[#0f2544]">
                  <th className="py-2.5 px-4">Company</th>
                  <th className="py-2.5 px-4">Code</th>
                  <th className="py-2.5 px-4">Type</th>
                  <th className="py-2.5 px-4">GSTIN</th>
                  <th className="py-2.5 px-4">Contact Email</th>
                  <th className="py-2.5 px-4 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#edf3fa]">
                {filteredCompanies.length === 0 ? (
                  <tr>
                    <td colSpan="6" className="py-10 text-center text-slate-400">
                      {loading ? 'Loading companies...' : 'No companies found.'}
                    </td>
                  </tr>
                ) : (
                  filteredCompanies.map((c) => (
                    <tr key={c.company_id} className="hover:bg-[#f6faff] transition">
                      <td className="py-2.5 px-4 font-semibold text-[#0f2544]">{c.company_name}</td>
                      <td className="py-2.5 px-4 font-mono text-[#0b5ed7]">{c.company_code}</td>
                      <td className="py-2.5 px-4 text-[#334e6f]">{c.company_type || 'SME'}</td>
                      <td className="py-2.5 px-4 font-mono text-[#334e6f]">{c.gst_no || '—'}</td>
                      <td className="py-2.5 px-4 text-slate-500">{c.email_id || '—'}</td>
                      <td className="py-2.5 px-4 text-right">
                        <button
                          type="button"
                          onClick={() => navigate('/companies')}
                          className="inline-flex items-center gap-1 text-xs font-semibold text-[#0b5ed7] hover:underline"
                        >
                          Manage <ArrowRight className="w-3.5 h-3.5" />
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>

        <div className="lg:col-span-4 bg-white border border-[#d6e2f0] rounded-xl shadow-[0_2px_10px_rgba(15,37,68,0.03)] p-5 space-y-4">
          <h2 className="text-[16px] font-bold text-[#0f2544]">Tenant Distribution</h2>
          {stats.typeBreakdown.length === 0 ? (
            <p className="text-xs text-slate-400">No company categories available yet.</p>
          ) : (
            <div className="divide-y divide-[#edf3fa]">
              {stats.typeBreakdown.map((item) => (
                <div key={item.label} className="py-2.5 space-y-1.5">
                  <div className="flex items-center justify-between text-[13px]">
                    <span className="font-medium text-[#0f2544]">{item.label}</span>
                    <span className="font-semibold text-[#0f2544] tabular-nums">
                      {item.count} ({item.pct}%)
                    </span>
                  </div>
                  <div className="w-full h-2.5 bg-[#e6f1fe] rounded-full overflow-hidden">
                    <div className="h-full bg-[#1d6ce0] rounded-full" style={{ width: `${item.pct}%` }} />
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      <TectumFooter
        hints={[
          { keys: ['Alt+G'], label: 'Gateway switcher' },
          { keys: ['C'], label: 'Companies Directory' },
          { keys: ['I'], label: 'Import / Export' },
          { keys: ['Esc'], label: 'Back' }
        ]}
        rightContent={
          <button
            type="button"
            onClick={() => navigate('/dashboard')}
            className="text-xs font-semibold text-[#0b5ed7] hover:underline"
          >
            Gateway
          </button>
        }
      />
    </div>
  );
};

export default SuperAdminDashboard;
