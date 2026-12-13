import { useState, useEffect, useCallback } from 'react';
import { useAuth } from '../context/AuthContext';
import axios from 'axios';
import { 
  Plus, 
  Search, 
  Edit, 
  Trash2, 
  Eye, 
  X, 
  Check,
  Building,
  Mail,
  Phone,
  MapPin,
  Calendar,
  Key,
  AlertCircle,
  RefreshCw,
  FileSpreadsheet
} from 'lucide-react';
import ExcelImportModal from '../components/ExcelImportModal';

const BRANCH_IMPORT_COLUMNS = [
  { key: 'branch_name', label: 'Branch Name', required: true, example: 'Hosur Manufacturing Plant' },
  { key: 'branch_code', label: 'Branch Code', required: false, example: 'BR-HSR-01' },
  { key: 'address', label: 'Address', required: false, example: 'Plot 88, SIPCOT Phase 1, Industrial Area' },
  { key: 'phone_number', label: 'Phone Number', required: false, example: '04344278910' },
  { key: 'email_id', label: 'Email Address', required: false, example: 'hosur.plant@sme-corp.com' }
];

const BRANCH_IMPORT_SAMPLES = [
  {
    'Branch Name': 'Hosur Manufacturing Plant',
    'Branch Code': 'BR-HSR-01',
    'Address': 'Plot 88, SIPCOT Phase 1, Industrial Area',
    'Phone Number': '04344278910',
    'Email Address': 'hosur.plant@sme-corp.com'
  },
  {
    'Branch Name': 'Pune Assembly & Warehouse',
    'Branch Code': 'BR-PUN-02',
    'Address': 'Sector 10, MIDC Bhosari',
    'Phone Number': '02027123456',
    'Email Address': 'pune.branch@sme-corp.com'
  }
];

// API base URL
const API_BASE_URL = import.meta.env.VITE_API_URL;

// Axios instance with auth interceptor
const api = axios.create({
  baseURL: API_BASE_URL,
  headers: {
    'Content-Type': 'application/json',
  },
});

api.interceptors.request.use(
  (config) => {
    const token = localStorage.getItem('token');
    if (token) {
      config.headers.Authorization = `Bearer ${token}`;
    }
    return config;
  },
  (error) => Promise.reject(error)
);

const BranchManagement = () => {
  const { user } = useAuth();
  const companyId = user?.company_id; 
  
  // State
  const [branches, setBranches] = useState([]);
  const [loading, setLoading] = useState(false);
  const [searchTerm, setSearchTerm] = useState('');
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [showEditModal, setShowEditModal] = useState(false);
  const [showImportModal, setShowImportModal] = useState(false);
  const [showDetailsModal, setShowDetailsModal] = useState(false);
  const [selectedBranch, setSelectedBranch] = useState(null);
  const [toast, setToast] = useState(null);

  const showToast = useCallback((type, message) => {
    setToast({ type, message });
    setTimeout(() => setToast(null), 5000);
  }, []);

  const fetchBranches = useCallback(async () => {
    if (!companyId) {
      showToast('error', 'No company found. Please login again.');
      return;
    }

    setLoading(true);
    try {
      const response = await api.get('/branches/company', {
        params: { company_id: companyId }
      });
      setBranches(response.data.data || []);
    } catch (error) {
      showToast('error', error.response?.data?.message || 'Failed to fetch branches');
    } finally {
      setLoading(false);
    }
  }, [companyId, showToast]);

  const handleBulkImportBranches = async (rows) => {
    try {
      const payload = {
        items: rows,
        company_id: companyId
      };
      const response = await api.post('/branches/bulk-import', payload);
      if (response.data.success) {
        showToast('success', response.data.message || `Successfully imported ${rows.length} branches!`);
        await fetchBranches();
        return {
          success: true,
          message: response.data.message || `Successfully imported ${rows.length} branches!`
        };
      }
      return {
        success: false,
        message: response.data.message || 'Failed to import branches.'
      };
    } catch (err) {
      return {
        success: false,
        message: err.response?.data?.message || 'Error importing branches.'
      };
    }
  };

  // Form state for create
  const [formData, setFormData] = useState({
    company_id: companyId || '',
    branch_name: '',
    branch_code: '',
    address: '',
    phone_number: '',
    email_id: '',
    password: ''
  });

  // Form state for edit
  const [editFormData, setEditFormData] = useState({
    branch_name: '',
    branch_code: '',
    address: '',
    phone_number: '',
    email_id: ''
  });

  useEffect(() => {
    if (!companyId) return undefined;
    let active = true;
    Promise.resolve().then(() => {
      if (active) fetchBranches();
    });
    return () => {
      active = false;
    };
  }, [companyId, fetchBranches]);

  const handleCreateBranch = async (e) => {
    e.preventDefault();
    setLoading(true);
    try {
      const response = await api.post('/branches', formData);
      if (response.data.success) {
        showToast('success', 'Branch created successfully!');
        setShowCreateModal(false);
        resetForm();
        fetchBranches();
      }
    } catch (error) {
      showToast('error', error.response?.data?.message || 'Failed to create branch');
    } finally {
      setLoading(false);
    }
  };

  const handleUpdateBranch = async (e) => {
    e.preventDefault();
    setLoading(true);
    try {
      const response = await api.put(`/branches/${selectedBranch.branch_id}`, editFormData);
      if (response.data.success) {
        showToast('success', 'Branch updated successfully!');
        setShowEditModal(false);
        fetchBranches();
      }
    } catch (error) {
      showToast('error', error.response?.data?.message || 'Failed to update branch');
    } finally {
      setLoading(false);
    }
  };

  const handleDeleteBranch = async (id) => {
    if (!window.confirm('Are you sure you want to delete this branch?')) {
      return;
    }
    
    setLoading(true);
    try {
      const response = await api.delete(`/branches/${id}`);
      if (response.data.success) {
        showToast('success', 'Branch deleted successfully!');
        fetchBranches();
      }
    } catch (error) {
      showToast('error', error.response?.data?.message || 'Failed to delete branch');
    } finally {
      setLoading(false);
    }
  };

  const resetForm = () => {
    setFormData({
      company_id: companyId || '',
      branch_name: '',
      branch_code: '',
      address: '',
      phone_number: '',
      email_id: '',
      password: ''
    });
  };

  const openEditModal = (branch) => {
    setSelectedBranch(branch);
    setEditFormData({
      branch_name: branch.branch_name || '',
      branch_code: branch.branch_code || '',
      address: branch.address || '',
      phone_number: branch.phone_number || '',
      email_id: branch.email_id || ''
    });
    setShowEditModal(true);
  };

  const openDetailsModal = (branch) => {
    setSelectedBranch(branch);
    setShowDetailsModal(true);
  };

  const handleInputChange = (e) => {
    const { name, value } = e.target;
    setFormData(prev => ({ ...prev, [name]: value }));
  };

  const handleEditInputChange = (e) => {
    const { name, value } = e.target;
    setEditFormData(prev => ({ ...prev, [name]: value }));
  };

  const filteredBranches = branches.filter(branch =>
    String(branch.branch_id || '').includes(searchTerm.trim()) ||
    branch.branch_name.toLowerCase().includes(searchTerm.toLowerCase()) ||
    branch.branch_code.toLowerCase().includes(searchTerm.toLowerCase()) ||
    branch.email_id.toLowerCase().includes(searchTerm.toLowerCase())
  );

  if (!companyId) {
    return (
      <div className="py-12 flex items-center justify-center">
        <div className="text-center p-8 bg-white border border-[#d6e2f0] rounded-xl shadow-[0_2px_10px_rgba(15,37,68,0.03)] max-w-sm w-full">
          <div className="w-12 h-12 bg-rose-50 border border-rose-200 rounded-full flex items-center justify-center mx-auto">
            <AlertCircle className="text-rose-600" size={24} />
          </div>
          <h2 className="mt-4 text-base font-bold text-[#0f2544]">No Company Found</h2>
          <p className="mt-1 text-xs text-[#5e7491]">Please login again to access your branches.</p>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Toast Notification */}
      {toast && (
        <div className="fixed top-6 right-6 z-[100] p-3.5 rounded-xl shadow-lg flex items-center gap-3 max-w-md border bg-white border-[#d6e2f0]">
          <div className={`p-1 rounded-full ${toast.type === 'success' ? 'text-emerald-600 bg-emerald-50' : 'text-rose-600 bg-rose-50'}`}>
            {toast.type === 'success' ? <Check size={16} /> : <AlertCircle size={16} />}
          </div>
          <span className="text-xs font-semibold text-[#0f2544]">
            {toast.message}
          </span>
          <button onClick={() => setToast(null)} className="ml-4 text-slate-400 hover:text-[#0f2544]">
            <X size={16} />
          </button>
        </div>
      )}

      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-[24px] font-bold text-[#0f2544] tracking-tight leading-tight">
            Branches &amp; Branch IDs
          </h1>
          <p className="text-xs text-[#5e7491] mt-0.5">
            Company: <strong className="text-[#0f2544]">{user?.company_name || `ID #${companyId}`}</strong> · {branches.length} {branches.length === 1 ? 'branch' : 'branches'} configured
          </p>
        </div>
      </div>

      {/* Toolbar */}
      <div className="bg-white border border-[#d6e2f0] rounded-xl p-3.5 shadow-[0_2px_10px_rgba(15,37,68,0.03)] flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div className="relative w-full md:max-w-xs">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" size={15} />
          <input
            type="text"
            placeholder="Search branch ID, name or code..."
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            className="w-full h-9 pl-9 pr-3 bg-[#f8fbff] border border-[#cfddef] rounded-lg text-[13px] text-[#0f2544] placeholder:text-slate-400 focus:outline-none focus:border-[#1d6ce0] focus:bg-white transition"
          />
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => setShowImportModal(true)}
            className="h-9 px-3 bg-[#eef6ff] border border-[#bfd7f2] hover:bg-[#e1effe] text-[#0b5ed7] rounded-lg font-semibold flex items-center gap-1.5 transition text-xs cursor-pointer"
          >
            <FileSpreadsheet size={14} />
            Import Excel
          </button>
          <button
            type="button"
            onClick={fetchBranches}
            className="h-9 px-3 bg-white border border-[#cfddef] hover:bg-[#f4f9ff] text-[#334e6f] rounded-lg font-semibold flex items-center gap-1.5 transition text-xs"
            disabled={loading}
          >
            <RefreshCw size={14} className={loading ? 'animate-spin text-[#1d6ce0]' : ''} />
            Refresh
          </button>
          <button
            type="button"
            onClick={() => {
              resetForm();
              setShowCreateModal(true);
            }}
            className="h-9 px-3.5 bg-[#1d6ce0] hover:bg-[#1458c2] text-white rounded-lg font-semibold flex items-center gap-1.5 transition text-xs shadow-xs"
          >
            <Plus size={15} />
            Add Branch
          </button>
        </div>
      </div>

      {/* Branch Table */}
      <div className="bg-white border border-[#d6e2f0] rounded-xl shadow-[0_2px_10px_rgba(15,37,68,0.03)] overflow-hidden">
        {loading && branches.length === 0 ? (
          <div className="py-16 text-center text-sm text-slate-400">
            Loading branches…
          </div>
        ) : filteredBranches.length === 0 ? (
          <div className="p-12 text-center">
            <div className="w-12 h-12 rounded-full bg-[#eef6ff] border border-[#bfd7f2] flex items-center justify-center mx-auto">
              <Building className="text-[#0b5ed7]" size={22} />
            </div>
            <h3 className="mt-3 text-sm font-bold text-[#0f2544]">No branches found</h3>
            <p className="mt-1 text-xs text-[#5e7491]">
              {searchTerm ? 'No branches match your search.' : 'Get started by creating your first branch.'}
            </p>
            {!searchTerm && (
              <button
                type="button"
                onClick={() => {
                  resetForm();
                  setShowCreateModal(true);
                }}
                className="mt-4 px-3.5 py-2 bg-[#1d6ce0] text-white text-xs rounded-lg hover:bg-[#1458c2] transition font-semibold"
              >
                Create Branch
              </button>
            )}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-[13px]">
              <thead>
                <tr className="bg-[#eaf2fc] border-b border-[#d6e4f5] text-[12px] font-semibold text-[#0f2544]">
                  <th className="py-2.5 px-4 w-28">Branch ID</th>
                  <th className="py-2.5 px-4">Branch Name</th>
                  <th className="py-2.5 px-4">Code</th>
                  <th className="py-2.5 px-4 hidden md:table-cell">Contact</th>
                  <th className="py-2.5 px-4 hidden lg:table-cell">Address</th>
                  <th className="py-2.5 px-4 hidden md:table-cell">Created</th>
                  <th className="py-2.5 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#edf3fa]">
                {filteredBranches.map((branch) => (
                  <tr key={branch.branch_id} className="hover:bg-[#f4f9ff] transition-colors">
                    <td className="py-3 px-4 font-mono font-bold text-[#0b5ed7] tabular-nums">
                      #{branch.branch_id}
                    </td>
                    <td className="py-3 px-4 font-semibold text-[#0f2544]">
                      {branch.branch_name}
                    </td>
                    <td className="py-3 px-4">
                      <span className="px-2 py-0.5 text-[11px] font-mono font-semibold text-[#0b5ed7] bg-[#eef6ff] border border-[#d6e4f5] rounded">
                        {branch.branch_code}
                      </span>
                    </td>
                    <td className="py-3 px-4 hidden md:table-cell text-xs text-[#334e6f]">
                      <div className="space-y-0.5">
                        <div className="flex items-center gap-1.5">
                          <Mail size={12} className="text-slate-400 shrink-0" />
                          <span className="truncate max-w-[180px]">{branch.email_id}</span>
                        </div>
                        <div className="flex items-center gap-1.5">
                          <Phone size={12} className="text-slate-400 shrink-0" />
                          <span>{branch.phone_number}</span>
                        </div>
                      </div>
                    </td>
                    <td className="py-3 px-4 hidden lg:table-cell text-xs text-[#334e6f]">
                      <div className="flex items-start gap-1.5 max-w-[200px]">
                        <MapPin size={12} className="text-slate-400 mt-0.5 shrink-0" />
                        <span className="truncate" title={branch.address || 'N/A'}>
                          {branch.address || 'N/A'}
                        </span>
                      </div>
                    </td>
                    <td className="py-3 px-4 hidden md:table-cell text-xs text-slate-500 tabular-nums">
                      {branch.created_at ? new Date(branch.created_at).toLocaleDateString() : '—'}
                    </td>
                    <td className="py-3 px-4">
                      <div className="flex gap-1 justify-end">
                        <button
                          type="button"
                          onClick={() => openDetailsModal(branch)}
                          className="p-1.5 text-slate-400 hover:text-[#0b5ed7] hover:bg-[#eef6ff] rounded-lg transition-colors"
                          title="View Details"
                        >
                          <Eye size={14} />
                        </button>
                        <button
                          type="button"
                          onClick={() => openEditModal(branch)}
                          className="p-1.5 text-slate-400 hover:text-[#0b5ed7] hover:bg-[#eef6ff] rounded-lg transition-colors"
                          title="Edit"
                        >
                          <Edit size={14} />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDeleteBranch(branch.branch_id)}
                          className="p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-lg transition-colors"
                          title="Delete"
                        >
                          <Trash2 size={14} />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Create Modal */}
      {showCreateModal && (
        <Modal onClose={() => setShowCreateModal(false)} title="Add New Branch">
          <form onSubmit={handleCreateBranch}>
            <div className="space-y-4">
              <Input
                label="Company ID"
                name="company_id"
                type="number"
                value={formData.company_id}
                onChange={handleInputChange}
                required
                icon={<Building size={14} />}
                disabled
              />
              <Input
                label="Branch Name"
                name="branch_name"
                value={formData.branch_name}
                onChange={handleInputChange}
                required
                icon={<Building size={14} />}
              />
              <Input
                label="Branch Code"
                name="branch_code"
                value={formData.branch_code}
                onChange={handleInputChange}
                required
                placeholder="e.g., DT001"
                icon={<Key size={14} />}
              />
              <Input
                label="Address"
                name="address"
                value={formData.address}
                onChange={handleInputChange}
                icon={<MapPin size={14} />}
              />
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <Input
                  label="Phone Number"
                  name="phone_number"
                  type="tel"
                  value={formData.phone_number}
                  onChange={handleInputChange}
                  required
                  icon={<Phone size={14} />}
                />
                <Input
                  label="Email Address"
                  name="email_id"
                  type="email"
                  value={formData.email_id}
                  onChange={handleInputChange}
                  required
                  icon={<Mail size={14} />}
                />
              </div>
              <Input
                label="Admin Password"
                name="password"
                type="password"
                value={formData.password}
                onChange={handleInputChange}
                required
                placeholder="Min 6 characters"
                icon={<Key size={14} />}
              />
            </div>
            <div className="flex gap-2 mt-6">
              <button
                type="submit"
                disabled={loading}
                className="flex-1 px-4 py-2 bg-[#1d6ce0] hover:bg-[#1458c2] text-white rounded-lg font-semibold transition-colors disabled:opacity-50 disabled:cursor-not-allowed text-xs"
              >
                {loading ? 'Creating...' : 'Create Branch'}
              </button>
              <button
                type="button"
                onClick={() => setShowCreateModal(false)}
                className="px-4 py-2 bg-white border border-[#d6e2f0] hover:bg-[#f4f9ff] text-[#334e6f] rounded-lg font-semibold transition-colors text-xs"
              >
                Cancel
              </button>
            </div>
          </form>
        </Modal>
      )}

      {/* Edit Modal */}
      {showEditModal && selectedBranch && (
        <Modal onClose={() => setShowEditModal(false)} title="Edit Branch">
          <form onSubmit={handleUpdateBranch}>
            <div className="space-y-4">
              <Input
                label="Branch Name"
                name="branch_name"
                value={editFormData.branch_name}
                onChange={handleEditInputChange}
                required
                icon={<Building size={14} />}
              />
              <Input
                label="Branch Code"
                name="branch_code"
                value={editFormData.branch_code}
                onChange={handleEditInputChange}
                required
                icon={<Key size={14} />}
              />
              <Input
                label="Address"
                name="address"
                value={editFormData.address}
                onChange={handleEditInputChange}
                icon={<MapPin size={14} />}
              />
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <Input
                  label="Phone Number"
                  name="phone_number"
                  type="tel"
                  value={editFormData.phone_number}
                  onChange={handleEditInputChange}
                  required
                  icon={<Phone size={14} />}
                />
                <Input
                  label="Email Address"
                  name="email_id"
                  type="email"
                  value={editFormData.email_id}
                  onChange={handleEditInputChange}
                  required
                  icon={<Mail size={14} />}
                />
              </div>
            </div>
            <div className="flex gap-2 mt-6">
              <button
                type="submit"
                disabled={loading}
                className="flex-1 px-4 py-2 bg-[#1d6ce0] hover:bg-[#1458c2] text-white rounded-lg font-semibold transition-colors disabled:opacity-50 disabled:cursor-not-allowed text-xs"
              >
                {loading ? 'Updating...' : 'Update Branch'}
              </button>
              <button
                type="button"
                onClick={() => setShowEditModal(false)}
                className="px-4 py-2 bg-white border border-[#d6e2f0] hover:bg-[#f4f9ff] text-[#334e6f] rounded-lg font-semibold transition-colors text-xs"
              >
                Cancel
              </button>
            </div>
          </form>
        </Modal>
      )}

      {/* Details Modal */}
      {showDetailsModal && selectedBranch && (
        <Modal onClose={() => setShowDetailsModal(false)} title="Branch Details">
          <div className="space-y-1">
            <DetailItem icon={<Key size={14} />} label="Branch ID" value={`#${selectedBranch.branch_id}`} />
            <DetailItem icon={<Building size={14} />} label="Branch Name" value={selectedBranch.branch_name} />
            <DetailItem icon={<Key size={14} />} label="Branch Code" value={selectedBranch.branch_code} />
            <DetailItem icon={<Building size={14} />} label="Company ID" value={`#${selectedBranch.company_id || companyId}`} />
            <DetailItem icon={<MapPin size={14} />} label="Address" value={selectedBranch.address || 'N/A'} />
            <DetailItem icon={<Phone size={14} />} label="Phone Number" value={selectedBranch.phone_number} />
            <DetailItem icon={<Mail size={14} />} label="Email Address" value={selectedBranch.email_id} />
            <DetailItem icon={<Calendar size={14} />} label="Created At" value={selectedBranch.created_at ? new Date(selectedBranch.created_at).toLocaleString() : 'N/A'} />
          </div>
          <div className="mt-6 flex gap-2">
            <button
              type="button"
              onClick={() => {
                setShowDetailsModal(false);
                openEditModal(selectedBranch);
              }}
              className="flex-1 px-4 py-2 bg-[#1d6ce0] hover:bg-[#1458c2] text-white rounded-lg font-semibold transition-colors text-xs"
            >
              Edit Branch
            </button>
            <button
              type="button"
              onClick={() => setShowDetailsModal(false)}
              className="px-4 py-2 bg-white border border-[#d6e2f0] hover:bg-[#f4f9ff] text-[#334e6f] rounded-lg font-semibold transition-colors text-xs"
            >
              Close
            </button>
          </div>
        </Modal>
      )}

      {/* Excel Import Modal */}
      <ExcelImportModal
        isOpen={showImportModal}
        onClose={() => setShowImportModal(false)}
        title="Import Branches"
        moduleName="Branch Management"
        columns={BRANCH_IMPORT_COLUMNS}
        sampleData={BRANCH_IMPORT_SAMPLES}
        onImport={handleBulkImportBranches}
      />
    </div>
  );
};

// Modal Component
const Modal = ({ children, onClose, title }) => {
  return (
    <div data-tectum-open-overlay="true" className="fixed inset-0 z-[100] flex items-center justify-center p-4 bg-slate-900/35 backdrop-blur-xs">
      <div className="bg-white border border-[#d6e2f0] rounded-xl shadow-xl max-w-lg w-full max-h-[90vh] overflow-y-auto">
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-[#e5eef8] sticky top-0 bg-white z-10">
          <h2 className="text-[15px] font-bold text-[#0f2544]">{title}</h2>
          <button type="button" onClick={onClose} className="text-slate-400 hover:text-[#0f2544] p-1 rounded-lg hover:bg-[#f4f9ff] transition-colors">
            <X size={18} />
          </button>
        </div>
        <div className="p-5">
          {children}
        </div>
      </div>
    </div>
  );
};

// Input Component
const Input = ({ label, icon, disabled, ...props }) => {
  return (
    <div>
      <label className="block text-xs font-semibold text-[#0f2544] mb-1">
        {label}
      </label>
      <div className="relative">
        {icon && (
          <div className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400">
            {icon}
          </div>
        )}
        <input
          {...props}
          disabled={disabled}
          className={`w-full ${icon ? 'pl-9' : 'pl-3'} pr-3 py-2 bg-[#f8fbff] border border-[#cfddef] rounded-lg text-[13px] text-[#0f2544] focus:outline-none focus:border-[#1d6ce0] focus:bg-white transition ${
            disabled ? 'cursor-not-allowed opacity-70' : ''
          }`}
        />
      </div>
    </div>
  );
};

// Detail Item Component
const DetailItem = ({ icon, label, value }) => {
  return (
    <div className="flex items-center justify-between py-2.5 border-b border-[#edf3fa] last:border-0">
      <div className="flex items-center gap-2 text-[#5e7491]">
        {icon}
        <span className="text-[11px] font-semibold uppercase tracking-wider">{label}</span>
      </div>
      <p className="text-[13px] text-[#0f2544] font-semibold text-right">{value}</p>
    </div>
  );
};

export default BranchManagement;