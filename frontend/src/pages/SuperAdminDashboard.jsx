import React, { useState, useEffect, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { companies as companiesApi } from '../services/api';
import { Building2, Plus, RefreshCw, Search, ArrowRight, FileSpreadsheet, ShieldCheck } from 'lucide-react';

const SuperAdminDashboard = () => {
  const navigate = useNavigate();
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
    loadCompanies();
  }, []);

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

  return (
    <div className="p-3 sm:p-4 max-w-[1600px] mx-auto space-y-3">
      {/* Header Bar */}
      <div className="crm-card px-4 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
        <div className="flex items-center gap-2.5">
          <div className="w-8 h-8 rounded-lg bg-[#f0f7ff] border border-[#bae6fd] text-[#0284c7] flex items-center justify-center shrink-0">
            <Building2 className="w-4 h-4" />
          </div>
          <div>
            <h1 className="text-sm sm:text-base font-bold text-slate-900 tracking-tight">
              Platform Administration Console
            </h1>
            <p className="text-[11px] text-slate-500">
              Live registered SME tenants, GST profiles &amp; central master directory
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => navigate('/super-admin/data-import-export')}
            className="btn-secondary h-8 px-2.5 text-xs"
          >
            <FileSpreadsheet className="w-3.5 h-3.5 text-[#0284c7]" />
            <span>Import / Export</span>
          </button>
          <button
            type="button"
            onClick={() => navigate('/companies')}
            className="btn-primary h-8 px-3 text-xs"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Manage Companies</span>
          </button>
          <button
            type="button"
            onClick={loadCompanies}
            className="w-8 h-8 rounded-md border border-slate-200 bg-white hover:bg-[#f0f7ff] text-slate-600 hover:text-[#0284c7] flex items-center justify-center transition"
            title="Refresh"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin text-[#0284c7]' : ''}`} />
          </button>
        </div>
      </div>

      {/* Live KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div className="crm-card px-3.5 py-3">
          <div className="text-[10.5px] font-bold uppercase tracking-wider text-slate-400">
            Registered Companies
          </div>
          <div className="text-xl font-bold text-slate-900 mt-1 tabular-nums">{stats.total}</div>
          <div className="text-[11px] text-slate-500 mt-1">Active organizations in database</div>
        </div>

        <div className="crm-card px-3.5 py-3">
          <div className="text-[10.5px] font-bold uppercase tracking-wider text-slate-400">
            GST-Registered Entities
          </div>
          <div className="text-xl font-bold text-[#0284c7] mt-1 tabular-nums">{stats.withGst}</div>
          <div className="text-[11px] text-slate-500 mt-1">With verified GSTIN compliance field</div>
        </div>

        <div className="crm-card px-3.5 py-3">
          <div className="text-[10.5px] font-bold uppercase tracking-wider text-slate-400">
            Industry Categories / Cities
          </div>
          <div className="text-xl font-bold text-slate-900 mt-1 tabular-nums">
            {stats.typeBreakdown.length} Types · {stats.uniqueCities} Cities
          </div>
          <div className="text-[11px] text-slate-500 mt-1">Across platform organizations</div>
        </div>
      </div>

      {/* Directory + Breakdown */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-3">
        <div className="lg:col-span-8 crm-card overflow-hidden">
          <div className="px-3.5 py-2.5 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div>
              <h2 className="text-xs sm:text-sm font-bold text-slate-900">Registered Companies</h2>
              <p className="text-[11px] text-slate-500">Live records from companies master table</p>
            </div>
            <div className="relative w-full sm:w-56">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search name or code..."
                className="w-full h-8 pl-8 pr-2.5 bg-[#f8fafd] border border-slate-200 rounded-md text-xs text-slate-800 focus:bg-white focus:border-[#0284c7] focus:outline-none"
              />
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead className="crm-table-head">
                <tr>
                  <th className="py-2 px-3.5">Company</th>
                  <th className="py-2 px-3.5">Code</th>
                  <th className="py-2 px-3.5">Type</th>
                  <th className="py-2 px-3.5">GSTIN</th>
                  <th className="py-2 px-3.5">Contact Email</th>
                  <th className="py-2 px-3.5 text-right">Open</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredCompanies.length === 0 ? (
                  <tr>
                    <td colSpan="6" className="py-8 text-center text-slate-400">
                      {loading ? 'Loading companies...' : 'No companies found.'}
                    </td>
                  </tr>
                ) : (
                  filteredCompanies.map((c) => (
                    <tr key={c.company_id} className="hover:bg-[#f8fbff] transition">
                      <td className="py-2 px-3.5 font-semibold text-slate-900">{c.company_name}</td>
                      <td className="py-2 px-3.5 font-mono text-[#0369a1]">{c.company_code}</td>
                      <td className="py-2 px-3.5 text-slate-600">{c.company_type || 'SME'}</td>
                      <td className="py-2 px-3.5 font-mono text-slate-600">{c.gst_no || '—'}</td>
                      <td className="py-2 px-3.5 text-slate-500">{c.email_id || '—'}</td>
                      <td className="py-2 px-3.5 text-right">
                        <button
                          type="button"
                          onClick={() => navigate('/companies')}
                          className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#0284c7] hover:underline"
                        >
                          Manage <ArrowRight className="w-3 h-3" />
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>

        <div className="lg:col-span-4 crm-card p-3.5 flex flex-col justify-between gap-3">
          <div>
            <div className="flex items-center gap-2 mb-2.5">
              <ShieldCheck className="w-4 h-4 text-[#0284c7]" />
              <h2 className="text-xs sm:text-sm font-bold text-slate-900">Tenant Distribution</h2>
            </div>
            {stats.typeBreakdown.length === 0 ? (
              <p className="text-xs text-slate-400">No company categories available yet.</p>
            ) : (
              <div className="space-y-2.5">
                {stats.typeBreakdown.map((item) => (
                  <div key={item.label}>
                    <div className="flex items-center justify-between text-xs mb-1">
                      <span className="font-medium text-slate-700">{item.label}</span>
                      <span className="font-semibold text-slate-900 tabular-nums">
                        {item.count} ({item.pct}%)
                      </span>
                    </div>
                    <div className="w-full h-1.5 bg-[#f0f7ff] rounded-full overflow-hidden">
                      <div className="h-full bg-[#0284c7] rounded-full" style={{ width: `${item.pct}%` }} />
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

export default SuperAdminDashboard;
