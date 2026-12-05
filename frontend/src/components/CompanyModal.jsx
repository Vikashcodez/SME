import React, { useState, useEffect } from 'react';
import { Building2, Check } from 'lucide-react';
import CrmModal from './CrmModal';

const CompanyModal = ({ isOpen, onClose, onSubmit, company, title }) => {
  const [formData, setFormData] = useState({
    company_name: '',
    company_code: '',
    logo_url: '',
    establishment_year: '',
    pan: '',
    cin: '',
    gst_no: '',
    full_address: '',
    phone_number: '',
    email_id: '',
    company_type: ''
  });

  useEffect(() => {
    if (company) {
      setFormData(company);
    } else {
      setFormData({
        company_name: '',
        company_code: '',
        logo_url: '',
        establishment_year: '',
        pan: '',
        cin: '',
        gst_no: '',
        full_address: '',
        phone_number: '',
        email_id: '',
        company_type: ''
      });
    }
  }, [company]);

  const handleChange = (e) => {
    setFormData({
      ...formData,
      [e.target.name]: e.target.value
    });
  };

  const handleSubmit = (e) => {
    e.preventDefault();
    onSubmit(formData);
  };

  return (
    <CrmModal
      isOpen={isOpen}
      onClose={onClose}
      size="lg"
      icon={Building2}
      title={title || (company ? 'Update Company' : 'Create Company')}
      subtitle="Organization tax registration, PAN, CIN & contact profile"
      footer={
        <>
          <button type="button" onClick={onClose} className="btn-secondary">
            Cancel
          </button>
          <button type="submit" form="company-modal-form" className="btn-primary">
            <Check className="w-3.5 h-3.5" />
            {company ? 'Update' : 'Create'} Company
          </button>
        </>
      }
    >
      <form id="company-modal-form" onSubmit={handleSubmit} className="space-y-3">
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <div>
            <label className="input-label">Company Name *</label>
            <input
              type="text"
              name="company_name"
              value={formData.company_name}
              onChange={handleChange}
              className="input-field"
              required
            />
          </div>

          <div>
            <label className="input-label">Company Code *</label>
            <input
              type="text"
              name="company_code"
              value={formData.company_code}
              onChange={handleChange}
              className="input-field font-mono"
              required
            />
          </div>

          <div>
            <label className="input-label">Logo URL</label>
            <input
              type="text"
              name="logo_url"
              value={formData.logo_url}
              onChange={handleChange}
              className="input-field"
            />
          </div>

          <div>
            <label className="input-label">Establishment Year</label>
            <input
              type="number"
              name="establishment_year"
              value={formData.establishment_year}
              onChange={handleChange}
              className="input-field"
            />
          </div>

          <div>
            <label className="input-label">PAN</label>
            <input
              type="text"
              name="pan"
              value={formData.pan}
              onChange={handleChange}
              className="input-field font-mono uppercase"
            />
          </div>

          <div>
            <label className="input-label">CIN</label>
            <input
              type="text"
              name="cin"
              value={formData.cin}
              onChange={handleChange}
              className="input-field font-mono uppercase"
            />
          </div>

          <div>
            <label className="input-label">GST No</label>
            <input
              type="text"
              name="gst_no"
              value={formData.gst_no}
              onChange={handleChange}
              className="input-field font-mono uppercase"
            />
          </div>

          <div>
            <label className="input-label">Phone Number</label>
            <input
              type="text"
              name="phone_number"
              value={formData.phone_number}
              onChange={handleChange}
              className="input-field"
            />
          </div>

          <div>
            <label className="input-label">Email ID</label>
            <input
              type="email"
              name="email_id"
              value={formData.email_id}
              onChange={handleChange}
              className="input-field"
            />
          </div>

          <div>
            <label className="input-label">Company Type</label>
            <input
              type="text"
              name="company_type"
              value={formData.company_type}
              onChange={handleChange}
              className="input-field"
            />
          </div>

          <div className="md:col-span-2">
            <label className="input-label">Full Address</label>
            <textarea
              name="full_address"
              value={formData.full_address}
              onChange={handleChange}
              rows="2"
              className="input-field resize-none"
            />
          </div>
        </div>
      </form>
    </CrmModal>
  );
};

export default CompanyModal;
