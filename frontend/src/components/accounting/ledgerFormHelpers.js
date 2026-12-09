const EMPTY_MAILING = {
  contact_person: '',
  phone: '',
  email: '',
  address: '',
  city: '',
  state: '',
  pincode: ''
};

const EMPTY_BANKING = {
  bank_name: '',
  account_number: '',
  ifsc_code: '',
  branch_name: '',
  account_type: 'CURRENT'
};

const EMPTY_TAX = {
  gstin: '',
  pan: '',
  gst_registration_type: 'REGULAR'
};

export const createEmptyLedgerForm = () => ({
  group_id: '',
  ledger_name: '',
  alias: '',
  ledger_code: '',
  opening_balance: '',
  opening_balance_type: 'DR',
  opening_balance_date: new Date().toISOString().split('T')[0],
  maintain_bill_by_bill: false,
  default_credit_period_days: 0,
  credit_limit: 0,
  is_cost_centres_applicable: false,
  is_reconciliation_enabled: false,
  tax_type: 'NONE',
  mailing_details: { ...EMPTY_MAILING },
  banking_details: { ...EMPTY_BANKING },
  tax_details: { ...EMPTY_TAX },
  notes: ''
});

export const mapLedgerToForm = (ledger = {}) => ({
  group_id: ledger.group_id ? String(ledger.group_id) : '',
  ledger_name: ledger.ledger_name || '',
  alias: ledger.alias || '',
  ledger_code: ledger.ledger_code || '',
  opening_balance: ledger.opening_balance ?? '',
  opening_balance_type: ledger.opening_balance_type || 'DR',
  opening_balance_date: ledger.opening_balance_date
    ? String(ledger.opening_balance_date).split('T')[0]
    : new Date().toISOString().split('T')[0],
  maintain_bill_by_bill: Boolean(ledger.maintain_bill_by_bill),
  default_credit_period_days: Number(ledger.default_credit_period_days || 0),
  credit_limit: Number(ledger.credit_limit || 0),
  is_cost_centres_applicable: Boolean(ledger.is_cost_centres_applicable),
  is_reconciliation_enabled: Boolean(ledger.is_reconciliation_enabled),
  tax_type: ledger.tax_type || 'NONE',
  mailing_details: { ...EMPTY_MAILING, ...(ledger.mailing_details || {}) },
  banking_details: { ...EMPTY_BANKING, ...(ledger.banking_details || {}) },
  tax_details: { ...EMPTY_TAX, ...(ledger.tax_details || {}) },
  notes: ledger.notes || ''
});

export const buildLedgerPayload = (form, companyId, confirmImpact = false) => ({
  company_id: companyId,
  group_id: form.group_id ? Number(form.group_id) : null,
  ledger_name: String(form.ledger_name || '').trim(),
  alias: String(form.alias || '').trim() || null,
  ledger_code: form.ledger_code ? String(form.ledger_code).trim().toUpperCase() : '',
  opening_balance: Number(form.opening_balance || 0),
  opening_balance_type: form.opening_balance_type || 'DR',
  opening_balance_date: form.opening_balance_date || undefined,
  maintain_bill_by_bill: Boolean(form.maintain_bill_by_bill),
  default_credit_period_days: Number(form.default_credit_period_days || 0),
  credit_limit: Number(form.credit_limit || 0),
  is_cost_centres_applicable: Boolean(form.is_cost_centres_applicable),
  is_reconciliation_enabled: Boolean(form.is_reconciliation_enabled),
  tax_type: form.tax_type || 'NONE',
  mailing_details: form.mailing_details,
  banking_details: form.banking_details,
  tax_details: form.tax_details,
  notes: form.notes || null,
  ...(confirmImpact ? { confirm_impact: true } : {})
});
