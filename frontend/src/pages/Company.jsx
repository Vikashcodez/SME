import { useState, useEffect } from 'react';
import { useSearchParams } from 'react-router-dom';
import axios from 'axios';
import { 
  FiPlus, 
  FiEdit2, 
  FiTrash2, 
  FiSearch, 
  FiMail, 
  FiPhone,
  FiUpload,
  FiX,
  FiBriefcase,
  FiInfo,
  FiFileText,
  FiHome,
  FiCalendar,
  FiTag,
  FiMapPin
} from 'react-icons/fi';
import toast from 'react-hot-toast';

const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:5000/api';

const CompanyPage = () => {
  const [searchParams, setSearchParams] = useSearchParams();
  const [companyList, setCompanyList] = useState([]);
  const [loading, setLoading] = useState(true);
  const [searchTerm, setSearchTerm] = useState('');
  const [editingCompany, setEditingCompany] = useState(null);
  const [isFormOpen, setIsFormOpen] = useState(() => searchParams.get('action') === 'create');
  
  // State for View Modal
  const [isViewOpen, setIsViewOpen] = useState(false);
  const [viewingCompany, setViewingCompany] = useState(null);

  const [formData, setFormData] = useState({
    company_name: '', company_code: '', logo: null, logoPreview: null,
    establishment_year: '', pan: '', cin: '', gst_no: '', street: '',
    building_no: '', district: '', city: '', state: '', country: '',
    pincode: '', phone_number: '', email_id: '', company_type: '', admin_password: ''
  });

  const [formErrors, setFormErrors] = useState({});
  const [isSubmitting, setIsSubmitting] = useState(false);

  const getAuthHeaders = () => {
    const token = localStorage.getItem('token');
    return { headers: { 'Authorization': `Bearer ${token}` } };
  };

  useEffect(() => {
    fetchCompanies();
  }, []);

  useEffect(() => {
    if (searchParams.get('action') === 'create') {
      setEditingCompany(null);
      setIsFormOpen(true);
      searchParams.delete('action');
      setSearchParams(searchParams, { replace: true });
    }
  }, [searchParams, setSearchParams]);

  useEffect(() => {
    if (!isViewOpen && !isFormOpen) return;
    const handleEsc = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        if (isFormOpen) {
          setIsFormOpen(false);
        } else if (isViewOpen) {
          setIsViewOpen(false);
        }
      }
    };
    window.addEventListener('keydown', handleEsc);
    return () => window.removeEventListener('keydown', handleEsc);
  }, [isViewOpen, isFormOpen]);

  const fetchCompanies = async () => {
    try {
      setLoading(true);
      const response = await axios.get(`${API_URL}/companies`, getAuthHeaders());
      if (response.data.success) setCompanyList(response.data.data);
    } catch (error) {
      toast.error('Failed to fetch companies');
    } finally {
      setLoading(false);
    }
  };

  const handleInputChange = (e) => {
    const { name, value } = e.target;
    setFormData(prev => ({ ...prev, [name]: value }));
    if (formErrors[name]) setFormErrors(prev => ({ ...prev, [name]: '' }));
  };

  const handleFileChange = (e) => {
    const file = e.target.files[0];
    if (file) {
      if (file.size > 5 * 1024 * 1024) return setFormErrors(prev => ({ ...prev, logo: 'File size must be less than 5MB' }));
      const allowedTypes = ['image/jpeg', 'image/png', 'image/jpg', 'image/gif', 'image/webp'];
      if (!allowedTypes.includes(file.type)) return setFormErrors(prev => ({ ...prev, logo: 'Only image files are allowed' }));
      
      setFormData(prev => ({ ...prev, logo: file, logoPreview: URL.createObjectURL(file) }));
      setFormErrors(prev => ({ ...prev, logo: '' }));
    }
  };

  const removeLogo = () => setFormData(prev => ({ ...prev, logo: null, logoPreview: null }));

  const validateForm = () => {
    const errors = {};
    if (!formData.company_name) errors.company_name = 'Company name is required';
    if (!formData.company_code) errors.company_code = 'Company code is required';
    if (!formData.phone_number) errors.phone_number = 'Phone number is required';
    if (!formData.email_id) errors.email_id = 'Email is required';
    if (!editingCompany && !formData.admin_password) errors.admin_password = 'Admin password is required';
    if (!editingCompany && formData.admin_password && formData.admin_password.length < 6) errors.admin_password = 'Password must be at least 6 characters';
    setFormErrors(errors);
    return Object.keys(errors).length === 0;
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!validateForm()) return toast.error('Please fix all errors');
    
    setIsSubmitting(true);
    try {
      const submitData = new FormData();
      submitData.append('company_name', formData.company_name);
      submitData.append('company_code', formData.company_code);
      submitData.append('establishment_year', formData.establishment_year || '');
      submitData.append('pan', formData.pan || '');
      submitData.append('cin', formData.cin || '');
      submitData.append('gst_no', formData.gst_no || '');
      
      const address = {
        street: formData.street, building_no: formData.building_no, district: formData.district,
        city: formData.city, state: formData.state, country: formData.country, pincode: formData.pincode
      };
      submitData.append('address', JSON.stringify(address));
      submitData.append('phone_number', formData.phone_number);
      submitData.append('email_id', formData.email_id);
      submitData.append('company_type', formData.company_type || '');
      
      if (!editingCompany) submitData.append('admin_password', formData.admin_password);
      if (formData.logo) submitData.append('logo', formData.logo);

      const token = localStorage.getItem('token');
      const config = { headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'multipart/form-data' } };
      
      const response = editingCompany 
        ? await axios.put(`${API_URL}/companies/${editingCompany.company_id}`, submitData, config)
        : await axios.post(`${API_URL}/companies`, submitData, config);

      if (response.data.success) {
        toast.success(editingCompany ? 'Company updated successfully' : 'Company created successfully');
        resetForm();
        fetchCompanies();
      }
    } catch (error) {
      toast.error(error.response?.data?.message || 'Failed to save company');
    } finally {
      setIsSubmitting(false);
    }
  };

  const resetForm = () => {
    setFormData({
      company_name: '', company_code: '', logo: null, logoPreview: null, establishment_year: '', 
      pan: '', cin: '', gst_no: '', street: '', building_no: '', district: '', city: '', state: '', 
      country: '', pincode: '', phone_number: '', email_id: '', company_type: '', admin_password: ''
    });
    setFormErrors({});
    setEditingCompany(null);
    setIsFormOpen(false);
  };

  // 🛠️ FIXED: Robust JSON address parsing function
  const parseAddress = (addressData) => {
    let defaultAddress = { street: '', building_no: '', district: '', city: '', state: '', country: '', pincode: '' };
    if (!addressData) return defaultAddress;
    
    try {
      // If it's already an object, return it merged with defaults
      if (typeof addressData === 'object') {
        return { ...defaultAddress, ...addressData };
      }
      // If it's a string, try to parse it as JSON
      if (typeof addressData === 'string') {
        try {
          const parsed = JSON.parse(addressData);
          return { ...defaultAddress, ...parsed };
        } catch (e) {
          // If JSON parse fails, fallback to comma split
          const parts = addressData.split(',').map(s => s.trim());
          if (parts.length >= 3) {
            return {
              street: parts[0] || '', building_no: parts[1] || '', district: parts[2] || '',
              city: parts[3] || '', state: parts[4] || '', country: parts[5] || '', pincode: parts[6] || ''
            };
          }
          return { ...defaultAddress, street: addressData };
        }
      }
    } catch (error) {
      console.error("Error parsing address:", error);
    }
    
    return defaultAddress;
  };

  const handleEdit = (company) => {
    setEditingCompany(company);
    const addressData = parseAddress(company.address);
    
    setFormData({
      company_name: company.company_name || '', company_code: company.company_code || '',
      logo: null, logoPreview: company.logo_url || null, establishment_year: company.establishment_year || '',
      pan: company.pan || '', cin: company.cin || '', gst_no: company.gst_no || '',
      ...addressData, phone_number: company.phone_number || '', email_id: company.email_id || '',
      company_type: company.company_type || '', admin_password: ''
    });
    setIsViewOpen(false); // Close view if open
    setIsFormOpen(true);
  };

  const handleView = (company) => {
    setViewingCompany(company);
    setIsViewOpen(true);
  };

  const handleDelete = async (id) => {
    if (window.confirm('Are you sure you want to delete this company? This action cannot be undone.')) {
      try {
        const response = await axios.delete(`${API_URL}/companies/${id}`, getAuthHeaders());
        if (response.data.success) {
          toast.success('Company deleted successfully');
          fetchCompanies();
        }
      } catch (error) {
        toast.error('Failed to delete company');
      }
    }
  };

  const filteredCompanies = companyList.filter(company =>
    company.company_name.toLowerCase().includes(searchTerm.toLowerCase()) ||
    company.company_code.toLowerCase().includes(searchTerm.toLowerCase())
  );

  const getAvatarGradient = (name) => {
    const gradients = [
      'linear-gradient(135deg, #2563eb, #3b82f6)',
      'linear-gradient(135deg, #7c3aed, #8b5cf6)',
      'linear-gradient(135deg, #10b981, #34d399)',
      'linear-gradient(135deg, #f59e0b, #fbbf24)',
      'linear-gradient(135deg, #ec4899, #f472b6)',
      'linear-gradient(135deg, #6366f1, #818cf8)'
    ];
    const charCode = name ? name.charCodeAt(0) : 0;
    return gradients[charCode % gradients.length];
  };

  const inputClass = "w-full h-9 px-3 text-[13px] bg-white border border-[#cfddef] rounded-lg text-[#0f2544] focus:outline-none focus:ring-2 focus:ring-[#1d6ce0]/15 focus:border-[#1d6ce0] transition";
  const labelClass = "block text-[12px] font-semibold text-[#334e6f] mb-1";
  
  const viewLabelClass = "text-[11.5px] font-medium text-[#5e7491] mb-1 flex items-center gap-1.5";
  const viewValueClass = "text-[13.5px] font-semibold text-[#0f2544]";

  return (
    <div className="space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-[24px] sm:text-[26px] font-bold tracking-tight text-[#0f2544] leading-tight">
            Companies
          </h1>
          <p className="text-xs text-[#5e7491] mt-0.5">
            Manage and track all registered business entities
          </p>
        </div>
        <button
          type="button"
          onClick={() => { setEditingCompany(null); resetForm(); setIsFormOpen(true); }}
          className="h-9 px-4 bg-[#1d6ce0] hover:bg-[#1458c2] text-white rounded-lg text-[13px] font-semibold inline-flex items-center gap-1.5 shadow-xs transition self-start sm:self-auto"
        >
          <FiPlus className="w-4 h-4" /> Create Company
        </button>
      </div>

      {/* Main Content Card */}
      <div className="bg-white border border-[#d6e2f0] rounded-xl shadow-[0_2px_10px_rgba(15,37,68,0.03)] overflow-hidden">
        {/* Toolbar */}
        <div className="px-4 py-3 border-b border-[#e5eef8] flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
          <div className="relative w-full sm:w-80">
            <FiSearch className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              placeholder="Search by name or code..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="w-full h-9 pl-9 pr-3 bg-[#f8fbff] border border-[#cfddef] rounded-lg text-[13px] text-[#0f2544] focus:bg-white focus:border-[#1d6ce0] focus:outline-none"
            />
          </div>
          <span className="px-2.5 py-1 rounded-md bg-[#eef6ff] border border-[#bfd7f2] text-[#0b5ed7] text-xs font-semibold self-start sm:self-auto">
            {filteredCompanies.length} {filteredCompanies.length === 1 ? 'record' : 'records'}
          </span>
        </div>

        {/* Table Area */}
        {loading ? (
          <div className="py-16 text-center text-sm text-slate-400">Loading companies…</div>
        ) : filteredCompanies.length === 0 ? (
          <div className="text-center py-14 px-6">
            <div className="w-14 h-14 bg-[#eef6ff] border border-[#bfd7f2] rounded-full flex items-center justify-center mx-auto mb-3">
              <FiBriefcase className="text-xl text-[#0b5ed7]" />
            </div>
            <h3 className="text-sm font-semibold text-[#0f2544]">No companies found</h3>
            <p className="text-xs text-[#5e7491] mt-1 mb-3">Get started by creating a new company entity.</p>
            <button
              type="button"
              onClick={() => setIsFormOpen(true)}
              className="text-xs font-semibold text-[#0b5ed7] hover:underline"
            >
              + Create Company
            </button>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-[13px]">
              <thead>
                <tr className="bg-[#eaf2fc] border-b border-[#d6e4f5] text-[12px] font-semibold text-[#0f2544]">
                  <th className="py-2.5 px-4">Company</th>
                  <th className="py-2.5 px-4">Code</th>
                  <th className="py-2.5 px-4">Contact</th>
                  <th className="py-2.5 px-4">Type</th>
                  <th className="py-2.5 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#edf3fa]">
                {filteredCompanies.map((company) => (
                  <tr key={company.company_id} className="hover:bg-[#f6faff] transition">
                    <td className="py-3 px-4">
                      <div className="flex items-center gap-2.5">
                        {company.logo_url ? (
                          <img src={company.logo_url} alt={company.company_name} className="w-8 h-8 object-cover rounded-lg border border-[#d6e2f0]" />
                        ) : (
                          <div
                            className="w-8 h-8 rounded-lg flex items-center justify-center text-xs font-bold text-white shrink-0"
                            style={{ background: getAvatarGradient(company.company_name) }}
                          >
                            {company.company_name?.charAt(0)}
                          </div>
                        )}
                        <div>
                          <button
                            type="button"
                            onClick={() => handleView(company)}
                            className="text-[13px] font-semibold text-[#0b5ed7] hover:underline text-left block"
                          >
                            {company.company_name}
                          </button>
                          <span className="text-[11px] text-slate-400">Est. {company.establishment_year || 'N/A'}</span>
                        </div>
                      </div>
                    </td>
                    <td className="py-3 px-4">
                      <span className="px-2 py-0.5 text-[11px] font-mono font-semibold text-[#0f2544] bg-[#eef6ff] border border-[#d6e4f5] rounded">
                        {company.company_code}
                      </span>
                    </td>
                    <td className="py-3 px-4 text-xs text-[#334e6f]">
                      <div className="space-y-0.5">
                        {company.email_id && (
                          <div className="flex items-center gap-1.5">
                            <FiMail className="text-slate-400 shrink-0" />
                            <span>{company.email_id}</span>
                          </div>
                        )}
                        {company.phone_number && (
                          <div className="flex items-center gap-1.5">
                            <FiPhone className="text-slate-400 shrink-0" />
                            <span>{company.phone_number}</span>
                          </div>
                        )}
                      </div>
                    </td>
                    <td className="py-3 px-4">
                      {company.company_type ? (
                        <span className="inline-flex items-center px-2 py-0.5 rounded bg-[#eef6ff] border border-[#bfd7f2] text-[#0b5ed7] text-[11px] font-semibold capitalize">
                          {company.company_type}
                        </span>
                      ) : (
                        <span className="text-xs text-slate-400">N/A</span>
                      )}
                    </td>
                    <td className="py-3 px-4 text-right">
                      <div className="inline-flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => handleEdit(company)}
                          className="p-1.5 text-slate-400 hover:text-[#0b5ed7] hover:bg-[#eef6ff] rounded-lg transition"
                          title="Edit Company"
                        >
                          <FiEdit2 className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDelete(company.company_id)}
                          className="p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-lg transition"
                          title="Delete Company"
                        >
                          <FiTrash2 className="w-3.5 h-3.5" />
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

      {/* Company Details Modal */}
      {isViewOpen && viewingCompany && (
        <div
          data-tectum-open-overlay="true"
          className="fixed inset-0 z-50 bg-slate-900/35 backdrop-blur-xs flex items-center justify-center p-4"
          onMouseDown={() => setIsViewOpen(false)}
        >
          <div
            className="bg-white w-full max-w-4xl max-h-[88vh] rounded-xl border border-[#d6e2f0] shadow-xl flex flex-col overflow-hidden"
            onMouseDown={(e) => e.stopPropagation()}
          >
            {/* View Header */}
            <div className="px-5 py-4 border-b border-[#dbe7f5] bg-[#f4f9ff] flex items-center justify-between gap-3">
              <div className="flex items-center gap-3.5 min-w-0">
                {viewingCompany.logo_url ? (
                  <img src={viewingCompany.logo_url} alt="logo" className="w-12 h-12 object-cover rounded-lg border border-[#d6e2f0]" />
                ) : (
                  <div
                    className="w-12 h-12 rounded-lg flex items-center justify-center text-lg font-bold text-white shrink-0"
                    style={{ background: getAvatarGradient(viewingCompany.company_name) }}
                  >
                    {viewingCompany.company_name?.charAt(0)}
                  </div>
                )}
                <div className="min-w-0">
                  <div className="text-[11px] font-bold uppercase tracking-wider text-[#0b5ed7]">
                    Company Profile
                  </div>
                  <h2 className="text-lg font-bold text-[#0f2544] truncate">{viewingCompany.company_name}</h2>
                  <div className="flex items-center gap-2 mt-0.5">
                    <span className="text-[11px] font-mono bg-white border border-[#d6e4f5] px-2 py-0.5 rounded text-[#0f2544]">
                      {viewingCompany.company_code}
                    </span>
                    {viewingCompany.company_type && (
                      <span className="text-[11px] font-semibold bg-[#dfeeff] text-[#0b5ed7] px-2 py-0.5 rounded capitalize">
                        {viewingCompany.company_type}
                      </span>
                    )}
                  </div>
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => handleEdit(viewingCompany)}
                  className="h-9 px-3.5 bg-[#1d6ce0] hover:bg-[#1458c2] text-white rounded-lg text-xs font-semibold inline-flex items-center gap-1.5"
                >
                  <FiEdit2 /> Edit
                </button>
                <button
                  type="button"
                  onClick={() => setIsViewOpen(false)}
                  className="p-2 text-slate-400 hover:text-slate-700 hover:bg-blue-100/60 rounded-lg"
                >
                  <FiX className="w-4 h-4" />
                </button>
              </div>
            </div>

            {/* View Body */}
            <div className="p-5 overflow-y-auto grid grid-cols-1 md:grid-cols-2 gap-4 bg-[#f8fbff]">
              <div className="space-y-4">
                <div className="bg-white p-4 rounded-xl border border-[#d6e2f0]">
                  <h3 className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-[#0f2544] pb-2.5 mb-3 border-b border-[#edf3fa]">
                    <FiInfo className="text-[#1d6ce0]" /> Basic Information
                  </h3>
                  <div className="grid grid-cols-2 gap-4">
                    <div>
                      <div className={viewLabelClass}><FiTag /> Company Code</div>
                      <div className={viewValueClass}>{viewingCompany.company_code || 'N/A'}</div>
                    </div>
                    <div>
                      <div className={viewLabelClass}><FiCalendar /> Establishment Year</div>
                      <div className={viewValueClass}>{viewingCompany.establishment_year || 'N/A'}</div>
                    </div>
                  </div>
                </div>

                <div className="bg-white p-4 rounded-xl border border-[#d6e2f0]">
                  <h3 className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-[#0f2544] pb-2.5 mb-3 border-b border-[#edf3fa]">
                    <FiFileText className="text-[#1d6ce0]" /> Tax &amp; Compliance
                  </h3>
                  <div className="space-y-3">
                    <div>
                      <div className={viewLabelClass}>PAN Number</div>
                      <div className={viewValueClass}>{viewingCompany.pan || 'N/A'}</div>
                    </div>
                    <div>
                      <div className={viewLabelClass}>CIN</div>
                      <div className={viewValueClass}>{viewingCompany.cin || 'N/A'}</div>
                    </div>
                    <div>
                      <div className={viewLabelClass}>GST Number</div>
                      <div className={viewValueClass}>{viewingCompany.gst_no || 'N/A'}</div>
                    </div>
                  </div>
                </div>
              </div>

              <div className="space-y-4">
                <div className="bg-white p-4 rounded-xl border border-[#d6e2f0]">
                  <h3 className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-[#0f2544] pb-2.5 mb-3 border-b border-[#edf3fa]">
                    <FiPhone className="text-[#1d6ce0]" /> Contact Details
                  </h3>
                  <div className="space-y-3">
                    <div>
                      <div className={viewLabelClass}><FiMail /> Email Address</div>
                      <div className={viewValueClass}>{viewingCompany.email_id || 'N/A'}</div>
                    </div>
                    <div>
                      <div className={viewLabelClass}><FiPhone /> Phone Number</div>
                      <div className={viewValueClass}>{viewingCompany.phone_number || 'N/A'}</div>
                    </div>
                  </div>
                </div>

                <div className="bg-white p-4 rounded-xl border border-[#d6e2f0]">
                  <h3 className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-[#0f2544] pb-2.5 mb-3 border-b border-[#edf3fa]">
                    <FiHome className="text-[#1d6ce0]" /> Registered Address
                  </h3>
                  <div className="grid grid-cols-2 gap-3">
                    {(() => {
                      const addr = parseAddress(viewingCompany.address);
                      return (
                        <>
                          <div className="col-span-2">
                            <div className={viewLabelClass}><FiMapPin /> Street</div>
                            <div className={viewValueClass}>{addr.street || 'N/A'}</div>
                          </div>
                          <div>
                            <div className={viewLabelClass}>Building No</div>
                            <div className={viewValueClass}>{addr.building_no || 'N/A'}</div>
                          </div>
                          <div>
                            <div className={viewLabelClass}>District</div>
                            <div className={viewValueClass}>{addr.district || 'N/A'}</div>
                          </div>
                          <div>
                            <div className={viewLabelClass}>City</div>
                            <div className={viewValueClass}>{addr.city || 'N/A'}</div>
                          </div>
                          <div>
                            <div className={viewLabelClass}>State / Province</div>
                            <div className={viewValueClass}>{addr.state || 'N/A'}</div>
                          </div>
                          <div>
                            <div className={viewLabelClass}>Country</div>
                            <div className={viewValueClass}>{addr.country || 'N/A'}</div>
                          </div>
                          <div>
                            <div className={viewLabelClass}>Pincode / ZIP</div>
                            <div className={viewValueClass}>{addr.pincode || 'N/A'}</div>
                          </div>
                        </>
                      );
                    })()}
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Create / Edit Company Modal */}
      {isFormOpen && (
        <div
          data-tectum-open-overlay="true"
          className="fixed inset-0 z-50 bg-slate-900/35 backdrop-blur-xs flex items-center justify-center p-4"
          onMouseDown={resetForm}
        >
          <div
            className="bg-white w-full max-w-4xl max-h-[90vh] rounded-xl border border-[#d6e2f0] shadow-xl flex flex-col overflow-hidden"
            onMouseDown={(e) => e.stopPropagation()}
          >
            {/* Modal Header */}
            <div className="px-5 py-3.5 border-b border-[#dbe7f5] bg-[#f4f9ff] flex items-center justify-between">
              <div>
                <div className="text-[11px] font-bold uppercase tracking-wider text-[#0b5ed7]">
                  Masters · Companies
                </div>
                <h2 className="text-base font-bold text-[#0f2544]">
                  {editingCompany ? 'Edit Company' : 'Create New Company'}
                </h2>
              </div>
              <button
                type="button"
                onClick={resetForm}
                className="p-1.5 text-slate-400 hover:text-slate-700 hover:bg-blue-100/60 rounded-lg"
              >
                <FiX className="w-4 h-4" />
              </button>
            </div>

            {/* Modal Body */}
            <form onSubmit={handleSubmit} className="flex-1 overflow-y-auto p-5 bg-[#f8fbff]">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="space-y-4">
                  <div className="bg-white p-4 rounded-xl border border-[#d6e2f0] space-y-4">
                    <h3 className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-[#0f2544] pb-2 border-b border-[#edf3fa]">
                      <FiInfo className="text-[#1d6ce0]" /> Basic Information
                    </h3>

                    <div>
                      <label className={labelClass}>Company Logo</label>
                      <div className="flex items-center gap-3">
                        {formData.logoPreview ? (
                          <div className="relative">
                            <img src={formData.logoPreview} alt="Logo preview" className="w-14 h-14 object-cover rounded-lg border border-[#d6e2f0]" />
                            <button type="button" onClick={removeLogo} className="absolute -top-1.5 -right-1.5 bg-white border border-[#d6e2f0] text-slate-500 rounded-full p-0.5">
                              <FiX className="w-3 h-3" />
                            </button>
                          </div>
                        ) : (
                          <div className="w-14 h-14 bg-[#f8fbff] rounded-lg border border-dashed border-[#cfddef] flex items-center justify-center">
                            <FiUpload className="text-slate-400" />
                          </div>
                        )}
                        <div>
                          <label className="cursor-pointer inline-block px-3 py-1.5 text-xs font-semibold text-[#0b5ed7] bg-[#eef6ff] border border-[#bfd7f2] rounded-lg hover:bg-[#dfeeff]">
                            Upload Logo
                            <input type="file" accept="image/*" onChange={handleFileChange} className="hidden" />
                          </label>
                          <p className="text-[11px] text-slate-400 mt-1">PNG, JPG up to 5MB</p>
                        </div>
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label className={labelClass}>Company Name *</label>
                        <input type="text" name="company_name" value={formData.company_name} onChange={handleInputChange} className={inputClass} placeholder="Acme Corp" />
                        {formErrors.company_name && <p className="text-rose-600 text-[11px] mt-1">{formErrors.company_name}</p>}
                      </div>
                      <div>
                        <label className={labelClass}>Company Code *</label>
                        <input type="text" name="company_code" value={formData.company_code} onChange={handleInputChange} className={inputClass} placeholder="ACME001" />
                        {formErrors.company_code && <p className="text-rose-600 text-[11px] mt-1">{formErrors.company_code}</p>}
                      </div>
                      <div>
                        <label className={labelClass}>Establishment Year</label>
                        <input type="number" name="establishment_year" value={formData.establishment_year} onChange={handleInputChange} className={inputClass} placeholder="2020" />
                      </div>
                      <div>
                        <label className={labelClass}>Company Type</label>
                        <select name="company_type" value={formData.company_type} onChange={handleInputChange} className={inputClass}>
                          <option value="">Select Type</option>
                          <option value="manufacturing">Manufacturing</option>
                          <option value="service">Service</option>
                          <option value="both">Both</option>
                        </select>
                      </div>
                    </div>
                  </div>

                  <div className="bg-white p-4 rounded-xl border border-[#d6e2f0] space-y-3">
                    <h3 className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-[#0f2544] pb-2 border-b border-[#edf3fa]">
                      <FiFileText className="text-[#1d6ce0]" /> Tax &amp; Compliance
                    </h3>
                    <div>
                      <label className={labelClass}>PAN Number</label>
                      <input type="text" name="pan" value={formData.pan} onChange={handleInputChange} className={inputClass} placeholder="ABCDE1234F" />
                    </div>
                    <div>
                      <label className={labelClass}>CIN</label>
                      <input type="text" name="cin" value={formData.cin} onChange={handleInputChange} className={inputClass} placeholder="U12345XX2020PTC123456" />
                    </div>
                    <div>
                      <label className={labelClass}>GST Number</label>
                      <input type="text" name="gst_no" value={formData.gst_no} onChange={handleInputChange} className={inputClass} placeholder="22ABCDE1234F1Z5" />
                    </div>
                  </div>
                </div>

                <div className="space-y-4">
                  <div className="bg-white p-4 rounded-xl border border-[#d6e2f0] space-y-3">
                    <h3 className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-[#0f2544] pb-2 border-b border-[#edf3fa]">
                      <FiPhone className="text-[#1d6ce0]" /> Contact Details
                    </h3>
                    <div>
                      <label className={labelClass}>Phone Number *</label>
                      <input type="text" name="phone_number" value={formData.phone_number} onChange={handleInputChange} className={inputClass} placeholder="+91 98765 43210" />
                      {formErrors.phone_number && <p className="text-rose-600 text-[11px] mt-1">{formErrors.phone_number}</p>}
                    </div>
                    <div>
                      <label className={labelClass}>Email Address *</label>
                      <input type="email" name="email_id" value={formData.email_id} onChange={handleInputChange} className={inputClass} placeholder="contact@acmecorp.com" />
                      {formErrors.email_id && <p className="text-rose-600 text-[11px] mt-1">{formErrors.email_id}</p>}
                    </div>
                  </div>

                  <div className="bg-white p-4 rounded-xl border border-[#d6e2f0] space-y-3">
                    <h3 className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-[#0f2544] pb-2 border-b border-[#edf3fa]">
                      <FiHome className="text-[#1d6ce0]" /> Registered Address
                    </h3>
                    <div className="grid grid-cols-2 gap-3">
                      <div className="col-span-2">
                        <label className={labelClass}>Street</label>
                        <input type="text" name="street" value={formData.street} onChange={handleInputChange} className={inputClass} placeholder="123 Main St" />
                      </div>
                      <div>
                        <label className={labelClass}>Building No</label>
                        <input type="text" name="building_no" value={formData.building_no} onChange={handleInputChange} className={inputClass} placeholder="Suite 400" />
                      </div>
                      <div>
                        <label className={labelClass}>District</label>
                        <input type="text" name="district" value={formData.district} onChange={handleInputChange} className={inputClass} placeholder="Central" />
                      </div>
                      <div>
                        <label className={labelClass}>City</label>
                        <input type="text" name="city" value={formData.city} onChange={handleInputChange} className={inputClass} placeholder="Bengaluru" />
                      </div>
                      <div>
                        <label className={labelClass}>State / Province</label>
                        <input type="text" name="state" value={formData.state} onChange={handleInputChange} className={inputClass} placeholder="Karnataka" />
                      </div>
                      <div>
                        <label className={labelClass}>Country</label>
                        <input type="text" name="country" value={formData.country} onChange={handleInputChange} className={inputClass} placeholder="India" />
                      </div>
                      <div>
                        <label className={labelClass}>Pincode / ZIP</label>
                        <input type="text" name="pincode" value={formData.pincode} onChange={handleInputChange} className={inputClass} placeholder="560001" />
                      </div>
                    </div>
                  </div>

                  {!editingCompany && (
                    <div className="bg-white p-4 rounded-xl border border-[#d6e2f0] space-y-2">
                      <h3 className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-[#0f2544] pb-2 border-b border-[#edf3fa]">
                        <FiBriefcase className="text-[#1d6ce0]" /> Admin Setup
                      </h3>
                      <div>
                        <label className={labelClass}>Admin Password *</label>
                        <input type="password" name="admin_password" value={formData.admin_password} onChange={handleInputChange} className={inputClass} placeholder="Set initial admin password" />
                        {formErrors.admin_password && <p className="text-rose-600 text-[11px] mt-1">{formErrors.admin_password}</p>}
                      </div>
                    </div>
                  )}
                </div>
              </div>
            </form>

            {/* Modal Footer */}
            <div className="px-5 py-3 bg-white border-t border-[#e3ecf7] flex justify-end gap-2.5">
              <button
                type="button"
                onClick={resetForm}
                className="h-9 px-4 bg-white border border-[#cfddef] hover:bg-slate-50 text-[#0f2544] rounded-lg text-xs font-semibold"
              >
                Cancel
              </button>
              <button
                type="submit"
                onClick={handleSubmit}
                disabled={isSubmitting}
                className="h-9 px-4 bg-[#1d6ce0] hover:bg-[#1458c2] text-white rounded-lg text-xs font-semibold disabled:opacity-60"
              >
                {isSubmitting ? 'Saving...' : (editingCompany ? 'Save Changes' : 'Create Company')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default CompanyPage;