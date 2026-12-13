import axios from 'axios';
import toast from 'react-hot-toast';

const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:5000/api';

const api = axios.create({
  baseURL: API_URL,
  headers: {
    'Content-Type': 'application/json',
  },
});

// Add token to requests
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

// Handle response errors
api.interceptors.response.use(
  (response) => response,
  (error) => {
    const reqUrl = String(error.config?.url || '');
    const isLoginRequest = reqUrl.includes('/auth/login');
    if (error.response?.status === 401 && !isLoginRequest) {
      Object.keys(localStorage).forEach((k) => {
        if (k === 'token' || k === 'user' || k === 'active_fy_id' || k.startsWith('active_branch_id_') || k.startsWith('active_fy_id_')) {
          localStorage.removeItem(k);
        }
      });
      if (window.location.pathname !== '/login') {
        toast.error(error.response?.data?.message || 'Session expired. Please login again.');
        window.location.href = '/login';
      }
    }
    return Promise.reject(error);
  }
);

export const auth = {
  login: (data) => api.post('/auth/login', data),
  logout: () => api.post('/auth/logout'),
  verify: () => api.get('/auth/verify'),
  getCurrentUser: () => api.get('/auth/me'),
};

export const companies = {
  getAll: (params) => api.get('/companies', { params }),
  getMyCompany: () => api.get('/companies/my-company'),
  getById: (id) => api.get(`/companies/${id}`),
  create: (data) => api.post('/companies', data),
  update: (id, data) => api.put(`/companies/${id}`, data),
  toggleStatus: (id, data) => api.patch(`/companies/${id}/status`, data),
  delete: (id) => api.delete(`/companies/${id}`),
};

export const branches = {
  getAll: (params) => api.get('/branches', { params }),
  getByCompany: (companyId) => api.get('/branches/company', { params: { company_id: companyId } }),
  getById: (id) => api.get(`/branches/${id}`),
  bulkImport: (data) => api.post('/branches/bulk-import', data),
  create: (data) => api.post('/branches', data),
  update: (id, data) => api.put(`/branches/${id}`, data),
  toggleStatus: (id, data) => api.patch(`/branches/${id}/status`, data),
  manageAdmin: (id, data) => api.put(`/branches/${id}/admin`, data),
  delete: (id) => api.delete(`/branches/${id}`),
};

export const roles = {
  create: (data) => api.post('/roles/createRole', data),
  bulkImport: (data) => api.post('/roles/bulk-import', data),
  update: (id, data) => api.put(`/roles/updateRole/${id}`, data),
  getByBranch: (branchId, params) => api.get(`/roles/getRolesByBranch/${branchId}`, { params }),
  getById: (id) => api.get(`/roles/getRoleById/${id}`),
  softDelete: (id) => api.delete(`/roles/softDeleteRole/${id}`),
  restore: (id) => api.put(`/roles/restoreRole/${id}`),
};

export const departments = {
  create: (data) => api.post('/departments', data),
  bulkImport: (data) => api.post('/departments/bulk-import', data),
  update: (id, data) => api.put(`/departments/${id}`, data),
  getByBranch: (branchId, params) => api.get(`/departments/branch/${branchId}`, { params }),
  getByBranchWithCount: (branchId, params) => api.get(`/departments/branch/${branchId}/with-count`, { params }),
  getById: (id) => api.get(`/departments/${id}`),
  softDelete: (id) => api.delete(`/departments/${id}`),
  restore: (id) => api.put(`/departments/${id}/restore`),
  bulkDelete: (data) => api.delete('/departments/bulk/delete', { data }),
};

export const employees = {
  getAll: (params) => api.get('/employees', { params }),
  getById: (id) => api.get(`/employees/${id}`),
  bulkImport: (data) => api.post('/employees/bulk-import', data),
  create: (data) => api.post('/employees', data),
  update: (id, data) => api.put(`/employees/${id}`, data),
  delete: (id) => api.delete(`/employees/${id}`),
  resetPassword: (id) => api.put(`/employees/reset-password/${id}`),
  changePassword: (id, data) => api.put(`/employees/change-password/${id}`, data),
};

export const vendors = {
  getAll: (params) => api.get('/vendors', { params }),
  getById: (id) => api.get(`/vendors/${id}`),
  bulkImport: (data) => api.post('/vendors/bulk-import', data),
  create: (data) => api.post('/vendors', data),
  update: (id, data) => api.put(`/vendors/${id}`, data),
  delete: (id) => api.delete(`/vendors/${id}`),
  restore: (id) => api.put(`/vendors/${id}/restore`),
  getStats: (params) => api.get('/vendors/stats/summary', { params }),
};

export const rawMaterials = {
  getAll: (params) => api.get('/raw-materials', { params }),
  getById: (id) => api.get(`/raw-materials/${id}`),
  bulkImport: (data) => api.post('/raw-materials/bulk-import', data),
  create: (data) => api.post('/raw-materials', data),
  update: (id, data) => api.put(`/raw-materials/${id}`, data),
  delete: (id) => api.delete(`/raw-materials/${id}`),
  restore: (id) => api.put(`/raw-materials/${id}/restore`),
  getCategories: (params) => api.get('/raw-materials/categories', { params }),
};

export const rawMaterialInventory = {
  getOverview: (params) => api.get('/raw-material-inventory', { params }),
  getBatches: (params) => api.get('/raw-material-inventory/batches', { params }),
  bulkImport: (data) => api.post('/raw-material-inventory/bulk-import', data),
  recordMovement: (data) => {
    if (data instanceof FormData) {
      return api.post('/raw-material-inventory/movement', data, {
        headers: { 'Content-Type': 'multipart/form-data' }
      });
    }
    return api.post('/raw-material-inventory/movement', data);
  },
  uploadInvoice: (formData) => api.post('/raw-material-inventory/upload-invoice', formData, {
    headers: { 'Content-Type': 'multipart/form-data' }
  }),
  getMovements: (params) => api.get('/raw-material-inventory/movements', { params }),
  recordReturn: (data) => api.post('/raw-material-inventory/returns', data),
  getReturns: (params) => api.get('/raw-material-inventory/returns', { params }),
  updateReturnStatus: (id, data) => api.put(`/raw-material-inventory/returns/${id}`, data),
  getStats: (params) => api.get('/raw-material-inventory/stats/summary', { params }),
};

export const assets = {
  getAll: (params) => api.get('/assets', { params }),
  getById: (id) => api.get(`/assets/${id}`),
  bulkImport: (data) => api.post('/assets/bulk-import', data),
  create: (data) => api.post('/assets', data),
  update: (id, data) => api.put(`/assets/${id}`, data),
  delete: (id) => api.delete(`/assets/${id}`),
  recordMaintenance: (id, data) => api.post(`/assets/${id}/maintenance`, data),
  recordDamageOrReturn: (id, data) => api.post(`/assets/${id}/damage-returns`, data),
  getDamageReturns: (params) => api.get('/assets/damage-returns', { params }),
  getStats: (params) => api.get('/assets/stats/summary', { params }),
};

export const products = {
  getAll: (params) => api.get('/products', { params }),
  getById: (id) => api.get(`/products/${id}`),
  bulkImport: (data) => api.post('/products/bulk-import', data),
  uploadImage: (formData) => api.post('/products/upload-image', formData, {
    headers: { 'Content-Type': 'multipart/form-data' }
  }),
  create: (data) => {
    if (data instanceof FormData) {
      return api.post('/products', data, {
        headers: { 'Content-Type': 'multipart/form-data' }
      });
    }
    return api.post('/products', data);
  },
  update: (id, data) => {
    if (data instanceof FormData) {
      return api.put(`/products/${id}`, data, {
        headers: { 'Content-Type': 'multipart/form-data' }
      });
    }
    return api.put(`/products/${id}`, data);
  },
  delete: (id) => api.delete(`/products/${id}`),
  restore: (id) => api.put(`/products/${id}/restore`),
  getCategories: (params) => api.get('/products/categories', { params }),
};

export const services = {
  getAll: (params) => api.get('/services', { params }),
  getById: (id) => api.get(`/services/${id}`),
  bulkImport: (data) => api.post('/services/bulk-import', data),
  create: (data) => {
    if (data instanceof FormData) {
      return api.post('/services', data, {
        headers: { 'Content-Type': 'multipart/form-data' }
      });
    }
    return api.post('/services', data);
  },
  update: (id, data) => {
    if (data instanceof FormData) {
      return api.put(`/services/${id}`, data, {
        headers: { 'Content-Type': 'multipart/form-data' }
      });
    }
    return api.put(`/services/${id}`, data);
  },
  delete: (id) => api.delete(`/services/${id}`),
  restore: (id) => api.put(`/services/${id}/restore`),
  getCategories: (params) => api.get('/services/categories', { params }),
};

export const hsn = {
  getAll: (params) => api.get('/hsn', { params }),
  getByCode: (code) => api.get(`/hsn/by-code/${code}`),
  getCategories: () => api.get('/hsn/categories'),
  sync: () => api.post('/hsn/sync'),
  create: (data) => api.post('/hsn', data),
};

export const production = {
  checkMaterials: (params) => api.get('/production/check-materials', { params }),
  recordRun: (data) => api.post('/production', data),
  getAll: (params) => api.get('/production', { params }),
  getById: (id) => api.get(`/production/${id}`),
  getStats: (params) => api.get('/production/stats/summary', { params }),
};

// ==========================================
// 17-TABLE MANUFACTURING & INVENTORY MODULES
// ==========================================

export const categories = {
  getRawMaterials: (params) => api.get('/categories/raw-materials', { params }),
  createRawMaterial: (data) => api.post('/categories/raw-materials', data),
  updateRawMaterial: (id, data) => api.put(`/categories/raw-materials/${id}`, data),
  deleteRawMaterial: (id) => api.delete(`/categories/raw-materials/${id}`),
  getProducts: (params) => api.get('/categories/products', { params }),
  createProduct: (data) => api.post('/categories/products', data),
  updateProduct: (id, data) => api.put(`/categories/products/${id}`, data),
  deleteProduct: (id) => api.delete(`/categories/products/${id}`),
};

export const grn = {
  getAll: (params) => api.get('/grn', { params }),
  getById: (id) => api.get(`/grn/${id}`),
  bulkImport: (data) => api.post('/grn/bulk-import', data),
  create: (data) => {
    if (data instanceof FormData) {
      return api.post('/grn', data, {
        headers: { 'Content-Type': 'multipart/form-data' }
      });
    }
    return api.post('/grn', data);
  },
  update: (id, data) => api.put(`/grn/${id}`, data),
};

export const productionMasters = {
  getAll: (params) => api.get('/production-masters', { params }),
  getById: (id) => api.get(`/production-masters/${id}`),
  create: (data) => api.post('/production-masters', data),
  update: (id, data) => api.put(`/production-masters/${id}`, data),
};

export const productionOrders = {
  calculateRequirements: (params) => api.get('/production-orders/calculate-requirements', { params }),
  getAll: (params) => api.get('/production-orders', { params }),
  getById: (id) => api.get(`/production-orders/${id}`),
  create: (data) => api.post('/production-orders', data),
  start: (id) => api.post(`/production-orders/${id}/start`),
  completeBatch: (batchId, data) => api.post(`/production-orders/batches/${batchId}/complete`, data),
};

export const qualityChecks = {
  getAll: (params) => api.get('/quality-checks', { params }),
  getPendingBatches: (params) => api.get('/quality-checks/pending-batches', { params }),
  record: (data) => api.post('/quality-checks', data),
  getReworks: (params) => api.get('/quality-checks/reworks', { params }),
  completeRework: (reworkId, data) => api.post(`/quality-checks/reworks/${reworkId}/complete`, data),
  sendToRework: (reworkId, data) => api.post(`/quality-checks/reworks/${reworkId}/send-rework`, data),
  scrapProduct: (reworkId, data) => api.post(`/quality-checks/reworks/${reworkId}/scrap`, data),
};

export const productInventory = {
  getAll: (params) => api.get('/product-inventory', { params }),
  getGrouped: (params) => api.get('/product-inventory/grouped', { params }),
  getSummary: (params) => api.get('/product-inventory/summary', { params }),
  updateBatch: (id, data) => api.put(`/product-inventory/${id}`, data),
};

export const customers = {
  getAll: (params) => api.get('/customers', { params }),
  getById: (id) => api.get(`/customers/${id}`),
  bulkImport: (data) => api.post('/customers/bulk-import', data),
  create: (data) => api.post('/customers', data),
  update: (id, data) => api.put(`/customers/${id}`, data),
};

export const accounting = {
  getChartOfAccounts: (params) => api.get('/accounting/chart-of-accounts', { params }),
  getGroups: (params) => api.get('/accounting/groups', { params }),
  getGroupHierarchy: (params) => api.get('/accounting/groups/hierarchy', { params }),
  getGroupSummary: (params) => api.get('/accounting/groups/summary', { params }),
  getGroupById: (groupId, params) => api.get(`/accounting/groups/${groupId}`, { params }),
  getGroupClassification: (groupId, params) => api.get(`/accounting/groups/${groupId}/classification`, { params }),
  getGroupLedgers: (groupId, params) => api.get(`/accounting/groups/${groupId}/ledgers`, { params }),
  createGroup: (data) => api.post('/accounting/groups', data),
  previewGroupAlterImpact: (groupId, data) => api.post(`/accounting/groups/${groupId}/alter-preview`, data),
  updateGroup: (groupId, data) => api.put(`/accounting/groups/${groupId}`, data),
  deleteGroup: (groupId, params) => api.delete(`/accounting/groups/${groupId}`, { params }),
  bulkCreateGroups: (data) => api.post('/accounting/groups/bulk', data),
  bulkUpdateGroups: (data) => api.put('/accounting/groups/bulk', data),
  getLedgers: (params) => api.get('/accounting/ledgers', { params }),
  getLedgerById: (ledgerId) => api.get(`/accounting/ledgers/${ledgerId}`),
  getLedgerMigrationAssessment: (params) => api.get('/accounting/ledgers/migration-assessment', { params }),
  bulkImportLedgers: (data) => api.post('/accounting/ledgers/bulk-import', data),
  createLedger: (data) => api.post('/accounting/ledgers', data),
  previewLedgerAlterImpact: (ledgerId, data) => api.post(`/accounting/ledgers/${ledgerId}/alter-preview`, data),
  updateLedger: (ledgerId, data) => api.put(`/accounting/ledgers/${ledgerId}`, data),
  deleteLedger: (ledgerId) => api.delete(`/accounting/ledgers/${ledgerId}`),
  getLedgerStatement: (ledgerId, params) => api.get(`/accounting/ledgers/${ledgerId}/statement`, { params }),
  getBankAccounts: (params) => api.get('/accounting/bank-accounts', { params }),
  createBankAccount: (data) => api.post('/accounting/bank-accounts', data),
  getEligibleVoucherLedgers: (params) => api.get('/accounting/vouchers/eligible-ledgers', { params }),
  getVouchers: (params) => api.get('/accounting/vouchers', { params }),
  createVoucher: (data) => api.post('/accounting/vouchers', data),
  getVoucherById: (id) => api.get(`/accounting/vouchers/${id}`),
  updateVoucher: (id, data) => api.put(`/accounting/vouchers/${id}`, data),
  postVoucher: (id) => api.post(`/accounting/vouchers/${id}/post`),
  cancelVoucher: (id, data) => api.post(`/accounting/vouchers/${id}/cancel`, data),
  reverseVoucher: (id) => api.post(`/accounting/vouchers/${id}/reverse`),
  deleteVoucher: (id) => api.delete(`/accounting/vouchers/${id}`),
  getTrialBalance: (params) => api.get('/accounting/reports/trial-balance', { params }),
  getDayBook: (params) => api.get('/accounting/reports/day-book', { params }),
  getDayBookMonthlySummary: (params) => api.get('/accounting/reports/daybook-monthly-summary', { params }),
  getProfitAndLoss: (params) => api.get('/accounting/reports/profit-loss', { params }),
  getBalanceSheet: (params) => api.get('/accounting/reports/balance-sheet', { params }),
  getExpenses: (params) => api.get('/accounting/reports/expenses', { params }),
  getFinancialYears: (params) => api.get('/accounting/financial-years', { params }),
  createFinancialYear: (data) => api.post('/accounting/financial-years', data),
  updateFinancialYear: (fyId, data) => api.put(`/accounting/financial-years/${fyId}`, data),
  setCurrentFinancialYear: (fyId, data) => api.patch(`/accounting/financial-years/${fyId}/set-current`, data),
  toggleFinancialYearClose: (fyId, data) => api.post(`/accounting/financial-years/${fyId}/close`, data),
  setPeriodLock: (periodId, data) => api.post(`/accounting/periods/${periodId}/lock`, data),
  getTallyImportSchema: (params) => api.get('/accounting/tally-imports/schema', { params }),
  getTallyImportHistory: (params) => api.get('/accounting/tally-imports/history', { params }),
  getTallyImportById: (importId, params) => api.get(`/accounting/tally-imports/history/${importId}`, { params }),
  getXmlMappingProfiles: (params) => api.get('/accounting/tally-imports/mapping-profiles', { params }),
  saveXmlMappingProfile: (data) => api.post('/accounting/tally-imports/mapping-profiles', data),
  deleteXmlMappingProfile: (profileId, params) => api.delete(`/accounting/tally-imports/mapping-profiles/${profileId}`, { params }),
  previewTallyXml: (payload) => {
    if (payload instanceof FormData) {
      return api.post('/accounting/tally-imports/preview', payload, {
        headers: { 'Content-Type': 'multipart/form-data' }
      });
    }
    return api.post('/accounting/tally-imports/preview', payload);
  },
  executeTallyXml: (payload) => {
    if (payload instanceof FormData) {
      return api.post('/accounting/tally-imports/execute', payload, {
        headers: { 'Content-Type': 'multipart/form-data' }
      });
    }
    return api.post('/accounting/tally-imports/execute', payload);
  },
  previewTallyXmlExport: (payload) =>
    api.post('/accounting/tally-imports/export-preview', payload),
  exportTallyXmlBundle: (payload) =>
    api.post('/accounting/tally-imports/export-bundle', payload),
  getTallyExportHistory: (params) =>
    api.get('/accounting/tally-imports/export-history', { params }),
  exportTallyXml: (params) =>
    api.get('/accounting/tally-imports/export', { params, responseType: 'blob' }),
};

export const sales = {
  getInvoices: (params) => api.get('/sales/invoices', { params }),
  getInvoiceById: (id) => api.get(`/sales/invoices/${id}`),
  createInvoice: (data) => api.post('/sales/invoices', data),
  recordReceipt: (data) => api.post('/sales/receipts', data),
  getQuotations: (params) => api.get('/sales/quotations', { params }),
  createQuotation: (data) => api.post('/sales/quotations', data),
  convertQuotationToOrder: (id) => api.post(`/sales/quotations/${id}/convert-to-order`),
  getOrders: (params) => api.get('/sales/orders', { params }),
  createOrder: (data) => api.post('/sales/orders', data),
};

export const purchases = {
  getInvoices: (params) => api.get('/purchases/invoices', { params }),
  getInvoiceById: (id) => api.get(`/purchases/invoices/${id}`),
  getPendingGrns: (params) => api.get('/purchases/grns/pending', { params }),
  createInvoice: (data) => api.post('/purchases/invoices', data),
  recordPayment: (data) => api.post('/purchases/payments', data),
  getVendorBillsDue: (vendorId, params) => api.get(`/purchases/vendors/${vendorId}/outstanding-bills`, { params }),
};

export const manufacturingAccounting = {
  recordStockJournal: (data) => api.post('/manufacturing-accounting/stock-journal', data),
  recordScrap: (data) => api.post('/manufacturing-accounting/scrap', data),
  recordRework: (data) => api.post('/manufacturing-accounting/rework', data),
  getVouchers: (params) => api.get('/manufacturing-accounting/vouchers', { params }),
  getCostSummary: (params) => api.get('/manufacturing-accounting/cost-summary', { params }),
};

export const compliance = {
  getDashboard: (params) => api.get('/compliance/dashboard', { params }),
  getSettings: (params) => api.get('/compliance/settings', { params }),
  saveSettings: (data) => api.post('/compliance/settings', data),
  getRecords: (params) => api.get('/compliance/records', { params }),
  createPayroll: (data) => api.post('/compliance/payroll-runs', data),
  createChallan: (data) => api.post('/compliance/challans', data),
  getForm16: (params) => api.get('/compliance/form16', { params }),
  generateForm16: (data) => api.post('/compliance/form16/generate', data),
};

export const taxes = {
  getAll: (params) => api.get('/taxes', { params }),
  bulkImport: (data) => api.post('/taxes/bulk-import', data),
  create: (data) => api.post('/taxes', data),
  update: (taxId, data) => api.put(`/taxes/${taxId}`, data),
  remove: (taxId, params) => api.delete(`/taxes/${taxId}`, { params }),
};

export const parties = {
  getAll: (params) => api.get('/parties', { params }),
  getById: (partyId, params) => api.get(`/parties/${partyId}`, { params }),
  create: (data) => api.post('/parties', data),
  bulkImport: (data) => api.post('/parties/bulk-import', data),
  update: (partyId, data) => api.put(`/parties/${partyId}`, data),
  remove: (partyId, params) => api.delete(`/parties/${partyId}`, { params }),
};

export const uploadMedia = (formData) => api.post('/products/upload-image', formData, {
  headers: { 'Content-Type': 'multipart/form-data' }
});

export default api;