import { useState, useEffect, useCallback, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { companies as companiesApi, branches as branchesApi } from '../services/api';
import TectumBreadcrumb from '../components/layout/TectumBreadcrumb';
import TectumFooter from '../components/layout/TectumFooter';
import CrmModal from '../components/CrmModal';
import toast from 'react-hot-toast';
import {
  Building2,
  Plus,
  RefreshCw,
  Search,
  UserCheck,
  CheckCircle2,
  XCircle,
  Power,
  KeyRound,
  Mail,
  Phone
} from 'lucide-react';

const CompanyDashboard = () => {
  const { user } = useAuth();
  const navigate = useNavigate();
  const companyId = user?.company_id;

  const [companyInfo, setCompanyInfo] = useState(null);
  const [branchList, setBranchList] = useState([]);
  const [summary, setSummary] = useState(null);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [togglingBranchId, setTogglingBranchId] = useState(null);

  // Branch Admin Provision / Update modal state
  const [adminModalBranch, setAdminModalBranch] = useState(null);
  const [adminForm, setAdminForm] = useState({
    first_name: '',
    last_name: '',
    email: '',
    phone_number: '',
    password: '',
    is_active: true
  });
  const [savingAdmin, setSavingAdmin] = useState(false);

  const loadCompanyDashboard = useCallback(async () => {
    if (!companyId) return;
    try {
      setLoading(true);
      const [compRes, brRes] = await Promise.all([
        companiesApi.getMyCompany(),
        branchesApi.getByCompany(companyId)
      ]);
      if (compRes.data?.success) {
        setCompanyInfo(compRes.data.data);
      }
      if (brRes.data?.success) {
        setBranchList(brRes.data.data || []);
        setSummary(brRes.data.summary || null);
      }
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to load company dashboard');
    } finally {
      setLoading(false);
    }
  }, [companyId]);

  useEffect(() => {
    loadCompanyDashboard();
  }, [loadCompanyDashboard]);

  const stats = useMemo(() => {
    const total = summary?.total_branches ?? branchList.length;
    const active = summary?.active_branches ?? branchList.filter((b) => b.is_active !== false).length;
    const inactive = summary?.inactive_branches ?? Math.max(0, total - active);
    const admins = summary?.branch_admins_count ?? branchList.filter((b) => Boolean(b.branch_admin)).length;
    return { total, active, inactive, admins };
  }, [branchList, summary]);

  const filteredBranches = useMemo(() => {
    const q = search.trim().toLowerCase();
    return branchList.filter((b) => {
      if (!q) return true;
      return (
        String(b.branch_name || '').toLowerCase().includes(q) ||
        String(b.branch_code || '').toLowerCase().includes(q) ||
        String(b.email_id || '').toLowerCase().includes(q) ||
        String(b.branch_admin?.email || '').toLowerCase().includes(q)
      );
    });
  }, [branchList, search]);

  const handleToggleBranchStatus = async (branch) => {
    try {
      setTogglingBranchId(branch.branch_id);
      const nextActive = branch.is_active === false;
      const res = await branchesApi.toggleStatus(branch.branch_id, { is_active: nextActive });
      if (res.data?.success) {
        toast.success(res.data.message);
        await loadCompanyDashboard();
      }
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to update branch status');
    } finally {
      setTogglingBranchId(null);
    }
  };

  const openManageAdminModal = (branch) => {
    const existing = branch.branch_admin;
    setAdminModalBranch(branch);
    setAdminForm({
      first_name: existing?.first_name || branch.branch_name || '',
      last_name: existing?.last_name || 'Admin',
      email: existing?.email || branch.email_id || '',
      phone_number: existing?.phone_number || branch.phone_number || '',
      password: '',
      is_active: existing ? existing.is_active !== false : true
    });
  };

  const handleSaveBranchAdmin = async (e) => {
    e.preventDefault();
    if (!adminModalBranch) return;
    try {
      setSavingAdmin(true);
      const payload = {
        first_name: adminForm.first_name,
        last_name: adminForm.last_name,
        email: adminForm.email,
        phone_number: adminForm.phone_number,
        is_active: adminForm.is_active
      };
      if (adminForm.password) {
        payload.password = adminForm.password;
      }
      const res = await branchesApi.manageAdmin(adminModalBranch.branch_id, payload);
      if (res.data?.success) {
        toast.success(res.data.message || 'Branch Admin saved successfully');
        setAdminModalBranch(null);
        await loadCompanyDashboard();
      }
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to update Branch Admin');
    } finally {
      setSavingAdmin(false);
    }
  };

  return (
    <div className="max-w-[1440px] mx-auto px-4 sm:px-6 py-4 space-y-4">
      <div className="space-y-2">
        <TectumBreadcrumb section="Company Control" current="Company Dashboard" />

        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h1 className="text-[24px] sm:text-[26px] font-bold tracking-tight text-[#0f2544] leading-tight">
              {companyInfo?.company_name || user?.company_name || 'Company Dashboard'}
            </h1>
            <p className="text-xs text-[#5e7491] mt-0.5">
              Assigned company administration, branch directory status, and Branch Administrator management
            </p>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => navigate('/branch?action=create')}
              className="h-9 px-4 bg-[#1d6ce0] hover:bg-[#1458c2] text-white rounded-lg text-[13px] font-semibold inline-flex items-center gap-1.5 transition"
            >
              <Plus className="w-4 h-4" />
              <span>Add Branch</span>
            </button>
            <button
              type="button"
              onClick={loadCompanyDashboard}
              className="w-9 h-9 bg-white border border-[#cfddef] hover:bg-[#f4f9ff] text-[#334e6f] rounded-lg flex items-center justify-center transition"
              title="Refresh"
            >
              <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin text-[#1d6ce0]' : ''}`} />
            </button>
          </div>
        </div>
      </div>

      {/* Assigned Company Info Banner */}
      {companyInfo && (
        <div className="bg-white border border-[#d6e2f0] rounded-xl p-4 shadow-[0_2px_10px_rgba(15,37,68,0.03)] flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <div className="w-10 h-10 rounded-lg bg-[#e8f2ff] border border-[#bfd7f2] flex items-center justify-center text-[#0b5ed7] shrink-0">
              <Building2 className="w-5 h-5" />
            </div>
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-sm font-bold text-[#0f2544]">{companyInfo.company_name}</span>
                <span className="text-[11px] font-mono bg-[#f4f9ff] border border-[#cfddef] px-2 py-0.5 rounded text-[#0b5ed7]">
                  {companyInfo.company_code}
                </span>
                <span className="text-[11px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200 px-2 py-0.5 rounded">
                  {companyInfo.is_active !== false ? 'Active Company' : 'Inactive'}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-[#5e7491] mt-1">
                {companyInfo.company_type && <span className="capitalize">Type: {companyInfo.company_type}</span>}
                {companyInfo.gst_no && <span className="font-mono">GSTIN: {companyInfo.gst_no}</span>}
                {companyInfo.email_id && (
                  <span className="inline-flex items-center gap-1">
                    <Mail className="w-3 h-3" /> {companyInfo.email_id}
                  </span>
                )}
                {companyInfo.phone_number && (
                  <span className="inline-flex items-center gap-1">
                    <Phone className="w-3 h-3" /> {companyInfo.phone_number}
                  </span>
                )}
              </div>
            </div>
          </div>
          <div className="text-xs text-[#5e7491] bg-[#f8fbff] border border-[#e2edf9] px-3 py-2 rounded-lg shrink-0">
            Role: <strong className="text-[#0f2544]">Company Admin</strong> (Branch operations isolated to Branch Admins)
          </div>
        </div>
      )}

      {/* KPI Summary Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white border border-[#d6e2f0] rounded-xl p-4 shadow-[0_2px_10px_rgba(15,37,68,0.03)]">
          <div className="text-[11px] font-bold uppercase tracking-wider text-[#5e7491]">Total Branches</div>
          <div className="text-[24px] font-bold text-[#0f2544] mt-1 tabular-nums">{stats.total}</div>
          <div className="text-xs text-slate-500 mt-1">Configured in {companyInfo?.company_name || 'your company'}</div>
        </div>

        <div className="bg-white border border-[#d6e2f0] rounded-xl p-4 shadow-[0_2px_10px_rgba(15,37,68,0.03)]">
          <div className="text-[11px] font-bold uppercase tracking-wider text-emerald-600">Active Branches</div>
          <div className="text-[24px] font-bold text-emerald-700 mt-1 tabular-nums">{stats.active}</div>
          <div className="text-xs text-slate-500 mt-1">Operational &amp; login enabled</div>
        </div>

        <div className="bg-white border border-[#d6e2f0] rounded-xl p-4 shadow-[0_2px_10px_rgba(15,37,68,0.03)]">
          <div className="text-[11px] font-bold uppercase tracking-wider text-rose-600">Inactive Branches</div>
          <div className="text-[24px] font-bold text-rose-700 mt-1 tabular-nums">{stats.inactive}</div>
          <div className="text-xs text-slate-500 mt-1">Deactivated branch locations</div>
        </div>

        <div className="bg-white border border-[#d6e2f0] rounded-xl p-4 shadow-[0_2px_10px_rgba(15,37,68,0.03)]">
          <div className="text-[11px] font-bold uppercase tracking-wider text-[#0b5ed7]">Branch Admins</div>
          <div className="text-[24px] font-bold text-[#0f2544] mt-1 tabular-nums">{stats.admins}</div>
          <div className="text-xs text-slate-500 mt-1">Branches with assigned administrator</div>
        </div>
      </div>

      {/* Branches & Branch Admin Summary Table */}
      <div className="bg-white border border-[#d6e2f0] rounded-xl shadow-[0_2px_10px_rgba(15,37,68,0.03)] overflow-hidden">
        <div className="px-4 py-3 border-b border-[#e5eef8] flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
          <div>
            <h2 className="text-[15px] font-bold text-[#0f2544]">Branch &amp; Administrator Summary</h2>
            <p className="text-xs text-[#5e7491]">Manage branch availability and Branch Admin accounts without accessing branch accounting ledgers</p>
          </div>
          <div className="relative w-full sm:w-64">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search branch or admin..."
              className="w-full h-9 pl-9 pr-3 bg-[#f8fbff] border border-[#cfddef] rounded-lg text-[13px] text-[#0f2544] focus:bg-white focus:border-[#1d6ce0] focus:outline-none"
            />
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-[13px]">
            <thead>
              <tr className="bg-[#eaf2fc] border-b border-[#d6e4f5] text-[12px] font-semibold text-[#0f2544]">
                <th className="py-2.5 px-4">Branch</th>
                <th className="py-2.5 px-4">Contact</th>
                <th className="py-2.5 px-4">Branch Admin</th>
                <th className="py-2.5 px-4">Admin Status</th>
                <th className="py-2.5 px-4">Branch Status</th>
                <th className="py-2.5 px-4 text-right">Administration</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#edf3fa]">
              {filteredBranches.length === 0 ? (
                <tr>
                  <td colSpan="6" className="py-10 text-center text-slate-400">
                    {loading ? 'Loading branches...' : 'No branches configured yet.'}
                  </td>
                </tr>
              ) : (
                filteredBranches.map((b) => {
                  const isActive = b.is_active !== false;
                  const admin = b.branch_admin;
                  const adminActive = admin ? admin.is_active !== false : false;
                  return (
                    <tr key={b.branch_id} className="hover:bg-[#f6faff] transition">
                      <td className="py-2.5 px-4">
                        <div className="font-semibold text-[#0f2544]">{b.branch_name}</div>
                        <div className="text-[11px] font-mono text-[#0b5ed7]">{b.branch_code}</div>
                      </td>
                      <td className="py-2.5 px-4">
                        <div className="text-[#334e6f]">{b.email_id}</div>
                        <div className="text-[11px] text-slate-500">{b.phone_number}</div>
                      </td>
                      <td className="py-2.5 px-4">
                        {admin ? (
                          <div>
                            <div className="font-medium text-[#0f2544] flex items-center gap-1">
                              <UserCheck className="w-3.5 h-3.5 text-[#1d6ce0]" />
                              {`${admin.first_name || ''} ${admin.last_name || ''}`.trim()}
                            </div>
                            <div className="text-[11px] text-slate-500">{admin.email}</div>
                          </div>
                        ) : (
                          <span className="text-xs text-amber-600 font-medium">No Branch Admin assigned</span>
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
                            {adminActive ? 'Active' : 'Inactive'}
                          </span>
                        ) : (
                          <span className="text-xs text-slate-400">Unassigned</span>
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
                            onClick={() => openManageAdminModal(b)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-[#eef6ff] hover:bg-[#dfeeff] border border-[#bfd7f2] text-xs font-semibold text-[#0b5ed7]"
                          >
                            <KeyRound className="w-3 h-3" />
                            {admin ? 'Manage Admin' : 'Assign Admin'}
                          </button>
                          <button
                            type="button"
                            disabled={togglingBranchId === b.branch_id}
                            onClick={() => handleToggleBranchStatus(b)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-[#cfddef] hover:bg-[#f4f9ff] text-xs font-semibold text-[#0f2544] disabled:opacity-50"
                          >
                            <Power className="w-3 h-3" />
                            {isActive ? 'Deactivate' : 'Activate'}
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

      {/* Manage Branch Admin Modal */}
      {adminModalBranch && (
        <CrmModal
          isOpen={Boolean(adminModalBranch)}
          onClose={() => setAdminModalBranch(null)}
          title={`${adminModalBranch.branch_admin ? 'Manage' : 'Provision'} Branch Admin · ${adminModalBranch.branch_name}`}
        >
          <form onSubmit={handleSaveBranchAdmin} className="space-y-3.5">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-[#0f2544] mb-1">First Name</label>
                <input
                  type="text"
                  required
                  value={adminForm.first_name}
                  onChange={(e) => setAdminForm((p) => ({ ...p, first_name: e.target.value }))}
                  className="w-full h-9 px-3 bg-[#f8fbff] border border-[#cfddef] rounded-lg text-[13px]"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#0f2544] mb-1">Last Name</label>
                <input
                  type="text"
                  value={adminForm.last_name}
                  onChange={(e) => setAdminForm((p) => ({ ...p, last_name: e.target.value }))}
                  className="w-full h-9 px-3 bg-[#f8fbff] border border-[#cfddef] rounded-lg text-[13px]"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-[#0f2544] mb-1">Login Email</label>
                <input
                  type="email"
                  required
                  value={adminForm.email}
                  onChange={(e) => setAdminForm((p) => ({ ...p, email: e.target.value }))}
                  className="w-full h-9 px-3 bg-[#f8fbff] border border-[#cfddef] rounded-lg text-[13px]"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#0f2544] mb-1">Phone Number</label>
                <input
                  type="tel"
                  required
                  value={adminForm.phone_number}
                  onChange={(e) => setAdminForm((p) => ({ ...p, phone_number: e.target.value }))}
                  className="w-full h-9 px-3 bg-[#f8fbff] border border-[#cfddef] rounded-lg text-[13px]"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-[#0f2544] mb-1">
                {adminModalBranch.branch_admin ? 'New Password (leave blank to keep current)' : 'Initial Password'}
              </label>
              <input
                type="password"
                required={!adminModalBranch.branch_admin}
                minLength={6}
                placeholder={adminModalBranch.branch_admin ? 'Enter new password to reset' : 'Minimum 6 characters'}
                value={adminForm.password}
                onChange={(e) => setAdminForm((p) => ({ ...p, password: e.target.value }))}
                className="w-full h-9 px-3 bg-[#f8fbff] border border-[#cfddef] rounded-lg text-[13px]"
              />
            </div>

            <label className="inline-flex items-center gap-2 text-xs font-semibold text-[#0f2544] cursor-pointer">
              <input
                type="checkbox"
                checked={adminForm.is_active}
                onChange={(e) => setAdminForm((p) => ({ ...p, is_active: e.target.checked }))}
                className="rounded border-[#cfddef]"
              />
              <span>Branch Admin Account Active</span>
            </label>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setAdminModalBranch(null)}
                className="h-9 px-4 bg-white border border-[#cfddef] rounded-lg text-xs font-semibold text-[#334e6f]"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingAdmin}
                className="h-9 px-4 bg-[#1d6ce0] hover:bg-[#1458c2] text-white rounded-lg text-xs font-semibold disabled:opacity-50"
              >
                {savingAdmin ? 'Saving...' : 'Save Branch Admin'}
              </button>
            </div>
          </form>
        </CrmModal>
      )}

      <TectumFooter hints={[{ keys: ['Esc'], label: 'Close' }]} />
    </div>
  );
};

export default CompanyDashboard;
