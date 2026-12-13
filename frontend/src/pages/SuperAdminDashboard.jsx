import { useState, useEffect, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { companies as companiesApi } from '../services/api';
import TectumBreadcrumb from '../components/layout/TectumBreadcrumb';
import TectumFooter from '../components/layout/TectumFooter';
import toast from 'react-hot-toast';
import { Plus, RefreshCw, Search, Building2, CheckCircle2, XCircle, Power } from 'lucide-react';

const SuperAdminDashboard = () => {
  const navigate = useNavigate();
  const [companyList, setCompanyList] = useState([]);
  const [summary, setSummary] = useState(null);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('all'); // 'all' | 'active' | 'inactive'
  const [togglingId, setTogglingId] = useState(null);

  const loadCompanies = async () => {
    try {
      setLoading(true);
      const res = await companiesApi.getAll({ limit: 100 });
      setCompanyList(res.data?.data || []);
      setSummary(res.data?.summary || null);
    } catch (err) {
      console.error('Failed to load companies:', err);
      toast.error(err.response?.data?.message || 'Failed to load company overview');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadCompanies();
  }, []);

  const handleToggleCompanyStatus = async (company) => {
    try {
      setTogglingId(company.company_id);
      const nextActive = company.is_active === false;
      const res = await companiesApi.toggleStatus(company.company_id, { is_active: nextActive });
      if (res.data?.success) {
        toast.success(res.data.message);
        await loadCompanies();
      }
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to update company status');
    } finally {
      setTogglingId(null);
    }
  };

  const stats = useMemo(() => {
    const total = summary?.total_companies ?? companyList.length;
    const active = summary?.active_companies ?? companyList.filter((c) => c.is_active !== false).length;
    const inactive = summary?.inactive_companies ?? Math.max(0, total - active);
    const totalBranches = companyList.reduce((acc, c) => acc + Number(c.total_branches || 0), 0);
    return { total, active, inactive, totalBranches };
  }, [companyList, summary]);

  const filteredCompanies = useMemo(() => {
    const q = search.trim().toLowerCase();
    return companyList.filter((c) => {
      const matchesSearch =
        !q ||
        String(c.company_name || '').toLowerCase().includes(q) ||
        String(c.company_code || '').toLowerCase().includes(q) ||
        String(c.email_id || '').toLowerCase().includes(q) ||
        String(c.company_admin?.email || '').toLowerCase().includes(q);
      const isAct = c.is_active !== false;
      const matchesStatus =
        statusFilter === 'all' || (statusFilter === 'active' && isAct) || (statusFilter === 'inactive' && !isAct);
      return matchesSearch && matchesStatus;
    });
  }, [companyList, search, statusFilter]);

  return (
    <div className="max-w-[1440px] mx-auto px-4 sm:px-6 py-4 space-y-4">
      <div className="space-y-2">
        <TectumBreadcrumb section="Platform Control" current="Company Overview" />

        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h1 className="text-[24px] sm:text-[26px] font-bold tracking-tight text-[#0f2544] leading-tight">
              Company Overview
            </h1>
            <p className="text-xs text-[#5e7491] mt-0.5">
              Platform-wide company directory, branch counts, and Company Administrator provisioning status
            </p>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            <button
              type="button"
              onClick={() => navigate('/companies?action=create')}
              className="h-9 px-4 bg-[#1d6ce0] hover:bg-[#1458c2] text-white rounded-lg text-[13px] font-semibold inline-flex items-center gap-1.5 transition"
            >
              <Plus className="w-4 h-4" />
              <span>Add Company</span>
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
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white border border-[#d6e2f0] rounded-xl p-4 shadow-[0_2px_10px_rgba(15,37,68,0.03)]">
          <div className="text-[11px] font-bold uppercase tracking-wider text-[#5e7491]">
            Total Companies
          </div>
          <div className="text-[24px] font-bold text-[#0f2544] mt-1 tabular-nums">{stats.total}</div>
          <div className="text-xs text-slate-500 mt-1">All registered tenant entities</div>
        </div>

        <div className="bg-white border border-[#d6e2f0] rounded-xl p-4 shadow-[0_2px_10px_rgba(15,37,68,0.03)]">
          <div className="text-[11px] font-bold uppercase tracking-wider text-emerald-600">
            Active Companies
          </div>
          <div className="text-[24px] font-bold text-emerald-700 mt-1 tabular-nums">{stats.active}</div>
          <div className="text-xs text-slate-500 mt-1">Authorized for tenant login</div>
        </div>

        <div className="bg-white border border-[#d6e2f0] rounded-xl p-4 shadow-[0_2px_10px_rgba(15,37,68,0.03)]">
          <div className="text-[11px] font-bold uppercase tracking-wider text-rose-600">
            Inactive Companies
          </div>
          <div className="text-[24px] font-bold text-rose-700 mt-1 tabular-nums">{stats.inactive}</div>
          <div className="text-xs text-slate-500 mt-1">Suspended / deactivated tenants</div>
        </div>

        <div className="bg-white border border-[#d6e2f0] rounded-xl p-4 shadow-[0_2px_10px_rgba(15,37,68,0.03)]">
          <div className="text-[11px] font-bold uppercase tracking-wider text-[#0b5ed7]">
            Total Branches
          </div>
          <div className="text-[24px] font-bold text-[#0f2544] mt-1 tabular-nums">{stats.totalBranches}</div>
          <div className="text-xs text-slate-500 mt-1">Provisioned across companies</div>
        </div>
      </div>

      {/* Company Overview Directory */}
      <div className="bg-white border border-[#d6e2f0] rounded-xl shadow-[0_2px_10px_rgba(15,37,68,0.03)] overflow-hidden">
        <div className="px-4 py-3 border-b border-[#e5eef8] flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
          <div className="flex items-center gap-2">
            <Building2 className="w-4 h-4 text-[#1d6ce0]" />
            <div>
              <h2 className="text-[15px] font-bold text-[#0f2544]">Companies &amp; Administrators</h2>
              <p className="text-xs text-[#5e7491]">Live platform directory (branch accounting data isolated per tenant)</p>
            </div>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              aria-label="Filter company status"
              className="h-9 px-2.5 bg-[#f8fbff] border border-[#cfddef] rounded-lg text-xs font-semibold text-[#0f2544] focus:outline-none focus:border-[#1d6ce0]"
            >
              <option value="all">All Status</option>
              <option value="active">Active Only</option>
              <option value="inactive">Inactive Only</option>
            </select>

            <div className="relative w-full sm:w-64">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search company, code or admin..."
                className="w-full h-9 pl-9 pr-3 bg-[#f8fbff] border border-[#cfddef] rounded-lg text-[13px] text-[#0f2544] focus:bg-white focus:border-[#1d6ce0] focus:outline-none"
              />
            </div>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-[13px]">
            <thead>
              <tr className="bg-[#eaf2fc] border-b border-[#d6e4f5] text-[12px] font-semibold text-[#0f2544]">
                <th className="py-2.5 px-4">Company</th>
                <th className="py-2.5 px-4">Type / GSTIN</th>
                <th className="py-2.5 px-4">Branches</th>
                <th className="py-2.5 px-4">Company Administrator</th>
                <th className="py-2.5 px-4">Admin Status</th>
                <th className="py-2.5 px-4">Company Status</th>
                <th className="py-2.5 px-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#edf3fa]">
              {filteredCompanies.length === 0 ? (
                <tr>
                  <td colSpan="7" className="py-10 text-center text-slate-400">
                    {loading ? 'Loading companies...' : 'No companies found.'}
                  </td>
                </tr>
              ) : (
                filteredCompanies.map((c) => {
                  const isActive = c.is_active !== false;
                  const admin = c.company_admin;
                  const adminActive = admin ? admin.is_active !== false : false;
                  return (
                    <tr key={c.company_id} className="hover:bg-[#f6faff] transition">
                      <td className="py-2.5 px-4">
                        <div className="font-semibold text-[#0f2544]">{c.company_name}</div>
                        <div className="text-[11px] font-mono text-[#0b5ed7]">
                          {c.company_code} · {c.email_id}
                        </div>
                      </td>
                      <td className="py-2.5 px-4">
                        <div className="capitalize text-[#334e6f] font-medium">{c.company_type || 'SME'}</div>
                        <div className="text-[11px] font-mono text-slate-500">{c.gst_no || 'No GSTIN'}</div>
                      </td>
                      <td className="py-2.5 px-4 tabular-nums">
                        <div className="font-semibold text-[#0f2544]">
                          {c.total_branches ?? 0} total
                        </div>
                        <div className="text-[11px] text-slate-500">
                          {c.active_branches ?? 0} active · {c.inactive_branches ?? 0} inactive
                        </div>
                      </td>
                      <td className="py-2.5 px-4">
                        {admin ? (
                          <div>
                            <div className="font-medium text-[#0f2544]">
                              {`${admin.first_name || ''} ${admin.last_name || ''}`.trim()}
                            </div>
                            <div className="text-[11px] text-slate-500">{admin.email}</div>
                          </div>
                        ) : (
                          <span className="text-xs text-amber-600 font-medium">Unassigned</span>
                        )}
                      </td>
                      <td className="py-2.5 px-4">
                        {admin ? (
                          <span
                            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-semibold ${
                              adminActive
                                ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                                : 'bg-rose-50 text-rose-700 border border-rose-200'
                            }`}
                          >
                            {adminActive ? <CheckCircle2 className="w-3 h-3" /> : <XCircle className="w-3 h-3" />}
                            {adminActive ? 'Provisioned (Active)' : 'Disabled'}
                          </span>
                        ) : (
                          <span className="text-[11px] text-slate-400">Pending</span>
                        )}
                      </td>
                      <td className="py-2.5 px-4">
                        <span
                          className={`inline-flex items-center px-2 py-0.5 rounded text-[11px] font-semibold ${
                            isActive
                              ? 'bg-[#e8f2ff] text-[#0b5ed7] border border-[#bfd7f2]'
                              : 'bg-slate-100 text-slate-600 border border-slate-200'
                          }`}
                        >
                          {isActive ? 'Active' : 'Inactive'}
                        </span>
                      </td>
                      <td className="py-2.5 px-4 text-right">
                        <div className="inline-flex items-center gap-2">
                          <button
                            type="button"
                            disabled={togglingId === c.company_id}
                            onClick={() => handleToggleCompanyStatus(c)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-[#cfddef] hover:bg-[#f4f9ff] text-xs font-semibold text-[#0f2544] disabled:opacity-50"
                            title={isActive ? 'Deactivate company' : 'Activate company'}
                          >
                            <Power className="w-3 h-3" />
                            {isActive ? 'Deactivate' : 'Activate'}
                          </button>
                          <button
                            type="button"
                            onClick={() => navigate('/companies')}
                            className="text-xs font-semibold text-[#0b5ed7] hover:underline"
                          >
                            Edit
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      <TectumFooter hints={[{ keys: ['Esc'], label: 'Close' }]} />
    </div>
  );
};

export default SuperAdminDashboard;
