import { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { useSearchParams, useNavigate } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { useFinancialYear } from '../../context/FinancialYearContext';
import TectumBreadcrumb from '../../components/layout/TectumBreadcrumb';
import TectumFooter from '../../components/layout/TectumFooter';
import { formatINR, formatAmount, formatDisplayDate } from '../../utils/formatters';
import {
  sales as salesApi,
  purchases as purchaseApi,
  grn as grnApi,
  rawMaterials as rawMaterialsApi,
  rawMaterialInventory as rawMaterialInventoryApi,
  products as productsApi,
  services as servicesApi,
  vendors as vendorsApi,
  parties as partyApi,
  customers as customersApi,
  taxes as taxApi,
  branches as branchesApi,
  accounting as accountingApi,
  manufacturingAccounting as mfgApi
} from '../../services/api';
import toast from 'react-hot-toast';
import {
  Truck,
  Receipt,
  CreditCard,
  DollarSign,
  ArrowRightLeft,
  Boxes,
  Plus,
  Trash2,
  RefreshCw,
  Calendar,
  Building2,
  Eye,
  X,
  Search,
  CornerDownLeft,
  Package
} from 'lucide-react';

const VOUCHER_MODES = [
  {
    id: 'PURCHASE_INWARD',
    shortcut: 'F9',
    label: 'Purchase / GRN Inward',
    sublabel: 'GRN Stock + Supplier Bill',
    color: 'blue',
    icon: Truck
  },
  {
    id: 'SALES_OUTWARD',
    shortcut: 'F8',
    label: 'Sales Outward',
    sublabel: 'Tax Invoice + Collect',
    color: 'indigo',
    icon: Receipt
  },
  {
    id: 'RECEIPT',
    shortcut: 'F6',
    label: 'Receipt (Collect)',
    sublabel: 'Customer Payment In',
    color: 'emerald',
    icon: DollarSign
  },
  {
    id: 'PAYMENT',
    shortcut: 'F5',
    label: 'Payment (Pay)',
    sublabel: 'Vendor Bill Settlement',
    color: 'amber',
    icon: CreditCard
  },
  {
    id: 'STOCK_MOVEMENT',
    shortcut: 'Alt+F7',
    label: 'Stock In / Out',
    sublabel: 'Raw Stock & Mfg Journal',
    color: 'purple',
    icon: Boxes
  },
  {
    id: 'ACCOUNTING_VOUCHER',
    shortcut: 'F7 / F4',
    label: 'Journal / Contra',
    sublabel: 'Double-Entry Dr/Cr',
    color: 'slate',
    icon: ArrowRightLeft
  }
];

const round2 = (n) => Math.round((Number(n || 0) + Number.EPSILON) * 100) / 100;
const todayStr = () => new Date().toISOString().split('T')[0];
const plusDaysStr = (days) => new Date(Date.now() + days * 86400000).toISOString().split('T')[0];
const generateBatchCode = () => `BATCH-${new Date().getFullYear()}-${Math.floor(1000 + Math.random() * 9000)}`;

const NarrationField = ({ value, onChange, label = 'Narration', placeholder = 'Being transaction recorded...' }) => (
  <div>
    <label className="block text-xs font-semibold text-slate-700 mb-1">
      {label} <span className="text-[10px] font-normal text-slate-400">(Tally Narration)</span>
    </label>
    <input
      type="text"
      value={value || ''}
      onChange={(e) => onChange(e.target.value)}
      placeholder={placeholder}
      className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs focus:bg-white focus:border-indigo-400 focus:outline-none"
    />
  </div>
);

const SalesItemLookup = ({
  row,
  productsList,
  servicesList,
  isActiveRow,
  onFocusRow,
  onSelectItem,
  inputRef,
  onAfterSelectFocusQty
}) => {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [highlightIdx, setHighlightIdx] = useState(0);
  const wrapRef = useRef(null);
  const listRef = useRef(null);

  const selectedLabel = useMemo(() => {
    if (row.item_type === 'SERVICE' && row.service_id) {
      const srv = servicesList.find((s) => String(s.service_id) === String(row.service_id));
      return srv ? `${srv.service_name}${srv.service_code ? ` (${srv.service_code})` : ''}` : '';
    }
    if (row.product_id) {
      const prod = productsList.find((p) => String(p.product_id) === String(row.product_id));
      return prod ? `${prod.product_name}${prod.product_code ? ` (${prod.product_code})` : ''}` : '';
    }
    return '';
  }, [row.item_type, row.service_id, row.product_id, productsList, servicesList]);

  const combinedOptions = useMemo(() => {
    const prodOpts = productsList.map((p) => ({
      key: `PROD-${p.product_id}`,
      item_type: 'PRODUCT',
      id: String(p.product_id),
      name: p.product_name || 'Product',
      code: p.product_code || p.code || '',
      rate: parseFloat(p.selling_price || p.price || 0),
      gst: parseFloat(p.gst_rate ?? 18),
      hsn: p.hsn_code || '',
      uom: p.unit_of_measure || 'PCS'
    }));
    const srvOpts = servicesList.map((s) => ({
      key: `SRV-${s.service_id}`,
      item_type: 'SERVICE',
      id: String(s.service_id),
      name: s.service_name || 'Service',
      code: s.service_code || '',
      rate: parseFloat(s.service_charge || s.selling_price || 0),
      gst: parseFloat(s.gst_rate ?? 18),
      hsn: s.sac_code || s.hsn_code || '',
      uom: s.unit_of_measure || 'HRS'
    }));
    const all = [...prodOpts, ...srvOpts];
    const q = query.trim().toLowerCase();
    if (!q) return all.slice(0, 30);
    return all
      .filter(
        (o) =>
          o.name.toLowerCase().includes(q) ||
          o.code.toLowerCase().includes(q) ||
          o.item_type.toLowerCase().includes(q)
      )
      .slice(0, 30);
  }, [productsList, servicesList, query]);

  useEffect(() => {
    const onMouseDown = (e) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onMouseDown);
    return () => document.removeEventListener('mousedown', onMouseDown);
  }, []);

  useEffect(() => {
    if (!open || !listRef.current) return;
    const active = listRef.current.querySelector('[data-item-active="true"]');
    if (active) active.scrollIntoView({ block: 'nearest' });
  }, [highlightIdx, open]);

  const commitOption = (opt) => {
    if (!opt) return;
    onSelectItem(opt);
    setQuery('');
    setOpen(false);
    setTimeout(() => onAfterSelectFocusQty?.(), 0);
  };

  return (
    <div ref={wrapRef} className="relative">
      <div
        className={`flex items-center gap-2 rounded-lg border px-2.5 h-9 transition ${
          open || isActiveRow
            ? 'bg-white border-[#1d6ce0] ring-2 ring-[#1d6ce0]/15'
            : 'bg-white border-transparent hover:border-[#cfddef]'
        }`}
      >
        <Search className="w-3.5 h-3.5 text-slate-400 shrink-0" />
        <input
          ref={inputRef}
          type="text"
          data-no-tally-enter="true"
          value={open ? query : selectedLabel || query}
          placeholder="Search or add item..."
          onFocus={() => {
            onFocusRow?.();
            setOpen(true);
            setHighlightIdx(0);
          }}
          onBlur={(e) => {
            if (!wrapRef.current?.contains(e.relatedTarget)) {
              setOpen(false);
            }
          }}
          onChange={(e) => {
            setQuery(e.target.value);
            setOpen(true);
            setHighlightIdx(0);
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              e.stopPropagation();
              setOpen(true);
              setHighlightIdx((i) => Math.min(Math.max(0, combinedOptions.length - 1), i + 1));
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              e.stopPropagation();
              setOpen(true);
              setHighlightIdx((i) => Math.max(0, i - 1));
            } else if (e.key === 'Enter') {
              e.preventDefault();
              e.stopPropagation();
              if (open && combinedOptions[highlightIdx]) {
                commitOption(combinedOptions[highlightIdx]);
              } else if (selectedLabel) {
                setOpen(false);
                onAfterSelectFocusQty?.();
              } else {
                setOpen(true);
              }
            } else if (e.key === 'Escape') {
              if (open) {
                e.preventDefault();
                e.stopPropagation();
                setOpen(false);
                setQuery('');
              }
            } else if (e.key === 'Tab') {
              setOpen(false);
            }
          }}
          className="w-full bg-transparent text-[13px] font-medium text-[#0f2544] placeholder:text-slate-400 focus:outline-none"
        />
        {row.item_type === 'SERVICE' && row.service_id && (
          <span className="px-1.5 py-0.5 rounded bg-[#eef6ff] text-[#0b5ed7] text-[10px] font-semibold shrink-0">
            Service
          </span>
        )}
      </div>

      {open && (
        <div
          data-tectum-open-overlay="true"
          ref={listRef}
          className="absolute left-0 top-[calc(100%+4px)] w-full min-w-[290px] max-h-60 overflow-y-auto bg-white border border-[#bfd7f2] rounded-xl shadow-[0_10px_28px_rgba(15,37,68,0.12)] z-50 divide-y divide-slate-100"
        >
          {combinedOptions.length === 0 ? (
            <div className="px-3 py-4 text-xs text-slate-400 text-center">
              No matching products or services.
            </div>
          ) : (
            combinedOptions.map((opt, idx) => {
              const active = idx === highlightIdx;
              return (
                <button
                  key={opt.key}
                  type="button"
                  data-item-active={active ? 'true' : 'false'}
                  onMouseEnter={() => setHighlightIdx(idx)}
                  onMouseDown={(ev) => {
                    ev.preventDefault();
                    commitOption(opt);
                  }}
                  className={`w-full px-3 py-2 text-left flex items-center justify-between gap-2 transition ${
                    active ? 'bg-[#dfeeff] text-[#0b5ed7]' : 'bg-white text-[#0f2544] hover:bg-[#f4f9ff]'
                  }`}
                >
                  <div className="flex items-start gap-2.5 min-w-0">
                    <Package className={`w-4 h-4 mt-0.5 shrink-0 ${active ? 'text-[#0b5ed7]' : 'text-slate-400'}`} />
                    <div className="min-w-0">
                      <div className="text-[13px] font-semibold truncate">{opt.name}</div>
                      <div className="text-[11px] text-slate-500 font-mono truncate">
                        {opt.code || opt.item_type} · {formatINR(opt.rate)} · GST {opt.gst}%
                      </div>
                    </div>
                  </div>
                  {active && <CornerDownLeft className="w-3.5 h-3.5 text-[#0b5ed7] shrink-0" />}
                </button>
              );
            })
          )}
        </div>
      )}
    </div>
  );
};

const VoucherEntry = () => {
  const { user, isBranchAdmin } = useAuth();
  const { financialYears, activeFY, switchFinancialYear } = useFinancialYear();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const companyId = user?.company_id;

  const urlMode = searchParams.get('mode');
  const urlAcct = searchParams.get('acct');

  // Active Tally Voucher Type
  const [activeMode, setActiveMode] = useState(urlMode || 'PURCHASE_INWARD');
  const [selectedBranchId, setSelectedBranchId] = useState(() => {
    if (user?.branch_id) return String(user.branch_id);
    if (companyId) return localStorage.getItem(`active_branch_id_${companyId}`) || '';
    return '';
  });
  const [submitting, setSubmitting] = useState(false);
  const submittingRef = useRef(false);
  const activeFormRef = useRef(null);
  const salesItemInputRefs = useRef([]);
  const salesQtyInputRefs = useRef([]);
  const [activeSalesRowIdx, setActiveSalesRowIdx] = useState(0);
  const [activePaymentRowIdx, setActivePaymentRowIdx] = useState(0);

  // Master Data Lists
  const [branchesList, setBranchesList] = useState([]);
  const [vendorsList, setVendorsList] = useState([]);       // For GRN (vendors table IDs)
  const [supplierParties, setSupplierParties] = useState([]); // For Purchase Invoices / Vendor Payments
  const [customerParties, setCustomerParties] = useState([]); // For Sales Invoices / Receipts
  const [rawMaterialsList, setRawMaterialsList] = useState([]);
  const [productsList, setProductsList] = useState([]);
  const [servicesList, setServicesList] = useState([]);
  const [taxesList, setTaxesList] = useState([]);
  const [ledgersList, setLedgersList] = useState([]);
  const [bankAccounts, setBankAccounts] = useState([]);
  const [cashLedgers, setCashLedgers] = useState([]);
  const [pendingGrns, setPendingGrns] = useState([]);

  // Bottom Register Data
  const [registerTab, setRegisterTab] = useState('vouchers'); // 'vouchers' | 'grn' | 'sales' | 'purchases' | 'stock'
  const [loadingRegister, setLoadingRegister] = useState(false);
  const [dayBookVouchers, setDayBookVouchers] = useState([]);
  const [recentGrns, setRecentGrns] = useState([]);
  const [recentSales, setRecentSales] = useState([]);
  const [recentPurchases, setRecentPurchases] = useState([]);
  const [recentStockMovements, setRecentStockMovements] = useState([]);
  const [inspectVoucher, setInspectVoucher] = useState(null);

  // -----------------------------------------------------------------------
  // F9: Purchase / GRN Inward State
  // -----------------------------------------------------------------------
  const [purchaseSubMode, setPurchaseSubMode] = useState('GRN_INWARD'); // 'GRN_INWARD' | 'DIRECT_BILL'
  const [grnForm, setGrnForm] = useState({
    vendor_id: '',
    invoice_number: '',
    invoice_date: todayStr(),
    received_date: todayStr(),
    remarks: '',
    invoice_file: null,
    items: [
      { raw_material_id: '', batch_number: generateBatchCode(), received_quantity: 1, free_quantity: 0, unit_cost: '', gst_rate: 18, warehouse_location: 'Main Store' }
    ]
  });
  const [purchaseBillForm, setPurchaseBillForm] = useState({
    vendor_id: '',
    grn_id: '',
    supplier_invoice_number: '',
    supplier_invoice_date: todayStr(),
    due_date: plusDaysStr(30),
    other_charges: 0,
    narration: '',
    items: [
      { raw_material_id: '', quantity: 1, unit_rate: 0, tax_rate: 18, unit_of_measure: 'PCS', batch_number: '' }
    ]
  });

  // -----------------------------------------------------------------------
  // F8: Sales Outward State
  // -----------------------------------------------------------------------
  const [salesForm, setSalesForm] = useState({
    customer_id: '',
    invoice_date: todayStr(),
    due_date: plusDaysStr(30),
    freight_charges: 0,
    other_charges: 0,
    narration: '',
    collect_immediately: false,
    payment_mode: 'BANK',
    bank_account_id: '',
    payment_ledger_id: '',
    instrument_type: 'NEFT',
    instrument_reference_number: '',
    items: [
      { item_type: 'PRODUCT', product_id: '', service_id: '', quantity: 1, unit_rate: 0, unit_of_measure: 'PCS', discount_percentage: 0, tax_rate: 18, hsn_sac_code: '' }
    ]
  });

  // -----------------------------------------------------------------------
  // F6: Receipt (Collect) State
  // -----------------------------------------------------------------------
  const [receiptForm, setReceiptForm] = useState({
    customer_id: '',
    amount: '',
    payment_mode: 'BANK',
    bank_account_id: '',
    payment_ledger_id: '',
    instrument_type: 'NEFT',
    instrument_reference_number: '',
    settlement_date: todayStr(),
    narration: '',
    selected_invoice_id: ''
  });
  const [unpaidSalesInvoices, setUnpaidSalesInvoices] = useState([]);

  // -----------------------------------------------------------------------
  // F5: Payment (Vendor Settlement) State
  // -----------------------------------------------------------------------
  const [paymentForm, setPaymentForm] = useState({
    vendor_id: '',
    amount: '',
    payment_mode: 'BANK',
    bank_account_id: '',
    payment_ledger_id: '',
    instrument_type: 'NEFT',
    instrument_reference_number: '',
    payment_date: todayStr(),
    narration: '',
    selected_bill_id: ''
  });
  const [unpaidPurchaseBills, setUnpaidPurchaseBills] = useState([]);

  // -----------------------------------------------------------------------
  // Alt+F7: Stock Inward / Outward & Mfg Conversion State
  // -----------------------------------------------------------------------
  const [stockSubMode, setStockSubMode] = useState('STOCK_IN'); // 'STOCK_IN' | 'STOCK_OUT' | 'MFG_JOURNAL'
  const [stockMovementForm, setStockMovementForm] = useState({
    material_id: '',
    quantity: 1,
    unit_cost: '',
    vendor_id: '',
    warehouse_location: 'Main Store',
    batch_no: generateBatchCode(),
    reference_no: '',
    notes: ''
  });
  const [mfgJournalForm, setMfgJournalForm] = useState({
    voucher_date: todayStr(),
    source_items: [{ raw_material_id: '', quantity: 1, unit_cost: 0 }],
    destination_items: [{ product_id: '', quantity: 1, unit_cost: 0 }],
    additional_costs: 0,
    narration: ''
  });

  // -----------------------------------------------------------------------
  // F7 / F4: Accounting Double-Entry Voucher State
  // -----------------------------------------------------------------------
  const [acctVoucherForm, setAcctVoucherForm] = useState({
    voucher_type_code: 'JOURNAL', // JOURNAL | CONTRA | CREDIT_NOTE | DEBIT_NOTE
    voucher_date: todayStr(),
    reference_number: '',
    narration: '',
    lines: [
      { ledger_id: '', debit_amount: '', credit_amount: '', narration: '' },
      { ledger_id: '', debit_amount: '', credit_amount: '', narration: '' }
    ]
  });

  // Sync Tally mode from URL query (?mode=...&acct=...) or global hotkey events
  useEffect(() => {
    if (urlMode) {
      setActiveMode(urlMode);
    }
    if (urlAcct) {
      setAcctVoucherForm(prev => ({ ...prev, voucher_type_code: urlAcct }));
    }
  }, [urlMode, urlAcct]);

  useEffect(() => {
    const onVoucherModeEvent = (ev) => {
      const { mode, acct } = ev.detail || {};
      if (mode) setActiveMode(mode);
      if (acct) setAcctVoucherForm(prev => ({ ...prev, voucher_type_code: acct }));
    };
    window.addEventListener('tectum:voucher-mode', onVoucherModeEvent);
    return () => window.removeEventListener('tectum:voucher-mode', onVoucherModeEvent);
  }, []);

  // -----------------------------------------------------------------------
  // Tally Keyboard Shortcuts (F4..F9, Alt+F7)
  // -----------------------------------------------------------------------
  useEffect(() => {
    const handleKeyDown = (e) => {
      if (e.key === 'F9') {
        e.preventDefault();
        setActiveMode('PURCHASE_INWARD');
      } else if (e.key === 'F8') {
        e.preventDefault();
        setActiveMode('SALES_OUTWARD');
      } else if (e.key === 'F6') {
        e.preventDefault();
        setActiveMode('RECEIPT');
      } else if (e.key === 'F5') {
        e.preventDefault();
        setActiveMode('PAYMENT');
      } else if (e.key === 'F7' && e.altKey) {
        e.preventDefault();
        setActiveMode('STOCK_MOVEMENT');
      } else if (e.key === 'F7') {
        e.preventDefault();
        setActiveMode('ACCOUNTING_VOUCHER');
        setAcctVoucherForm(prev => ({ ...prev, voucher_type_code: 'JOURNAL' }));
      } else if (e.key === 'F4') {
        e.preventDefault();
        setActiveMode('ACCOUNTING_VOUCHER');
        setAcctVoucherForm(prev => ({ ...prev, voucher_type_code: 'CONTRA' }));
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  // Auto-focus first editable field when opening or switching Voucher modes (zero-mouse Tally UX)
  useEffect(() => {
    const t = setTimeout(() => {
      if (document.querySelector('[data-tectum-open-overlay="true"]')) return;
      const firstField = activeFormRef.current?.querySelector(
        'select:not([disabled]), input:not([type="hidden"]):not([disabled]):not([readonly])'
      );
      if (firstField && document.activeElement?.closest?.('form') !== activeFormRef.current) {
        firstField.focus();
      }
    }, 60);
    return () => clearTimeout(t);
  }, [activeMode]);

  // Sync active branch changes broadcast from TectumWorkspaceHeader
  useEffect(() => {
    const onBranchChange = (ev) => {
      if (ev.detail?.branchId && !user?.branch_id) {
        setSelectedBranchId(String(ev.detail.branchId));
      }
    };
    window.addEventListener('tectum:branch-change', onBranchChange);
    return () => window.removeEventListener('tectum:branch-change', onBranchChange);
  }, [user?.branch_id]);

  // Ctrl+S / Esc shortcuts for VoucherEntry
  useEffect(() => {
    const onShortcut = (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        if (activeFormRef.current) {
          e.preventDefault();
          e.stopPropagation();
          if (typeof activeFormRef.current.requestSubmit === 'function') {
            activeFormRef.current.requestSubmit();
          } else {
            activeFormRef.current.querySelector('button[type="submit"]')?.click();
          }
        }
      }
    };
    window.addEventListener('keydown', onShortcut, true);
    return () => window.removeEventListener('keydown', onShortcut, true);
  }, []);

  // Load Master Data
  const fetchMasters = async () => {
    if (!companyId) return;
    try {
      const [
        brRes, vRes, supRes, custRes, custFallbackRes,
        rmRes, prodRes, srvRes, taxRes, ledRes, bankRes, cashRes, pGrnRes
      ] = await Promise.allSettled([
        branchesApi.getAll({ company_id: companyId }),
        vendorsApi.getAll({ company_id: companyId }),
        partyApi.getAll({ company_id: companyId, role: 'SUPPLIER' }),
        partyApi.getAll({ company_id: companyId, role: 'CUSTOMER' }),
        customersApi.getAll({ company_id: companyId }),
        rawMaterialsApi.getAll({ company_id: companyId }),
        productsApi.getAll({ company_id: companyId }),
        servicesApi.getAll({ company_id: companyId, status: 'Active' }),
        taxApi.getAll({ company_id: companyId }),
        accountingApi.getLedgers({ company_id: companyId }),
        accountingApi.getBankAccounts({ company_id: companyId }),
        accountingApi.getLedgers({ company_id: companyId, group_code: 'GRP-CASH,CASH_IN_HAND' }),
        purchaseApi.getPendingGrns({ company_id: companyId })
      ]);

      const brList = brRes.status === 'fulfilled' ? (brRes.value.data?.data || []) : [];
      setBranchesList(brList);
      if (!selectedBranchId && brList.length > 0) {
        setSelectedBranchId(String(brList[0].branch_id));
      }

      if (vRes.status === 'fulfilled') setVendorsList(vRes.value.data?.data || []);
      if (supRes.status === 'fulfilled') setSupplierParties(supRes.value.data?.data || []);

      const custs = (custRes.status === 'fulfilled' && custRes.value.data?.data?.length > 0)
        ? custRes.value.data.data
        : (custFallbackRes.status === 'fulfilled' ? (custFallbackRes.value.data?.data || []) : []);
      setCustomerParties(custs);

      if (rmRes.status === 'fulfilled') setRawMaterialsList(rmRes.value.data?.data || rmRes.value.data || []);
      if (prodRes.status === 'fulfilled') setProductsList(prodRes.value.data?.data || prodRes.value.data || []);
      if (srvRes.status === 'fulfilled') setServicesList(srvRes.value.data?.data || []);
      if (taxRes.status === 'fulfilled') setTaxesList((taxRes.value.data?.data || []).filter(t => t.is_active));
      if (pGrnRes.status === 'fulfilled') setPendingGrns(pGrnRes.value.data?.data || []);

      const allLedgers = ledRes.status === 'fulfilled' ? (ledRes.value.data?.data || []) : [];
      setLedgersList(allLedgers);

      let banks = bankRes.status === 'fulfilled' ? (bankRes.value.data?.data || []) : [];
      if (banks.length === 0 && allLedgers.length > 0) {
        banks = allLedgers
          .filter(l => !l.is_reserved_system_account && (l.capabilities?.is_bank || ['GRP-BANK', 'BANK_ACCOUNTS', 'BANK_OD'].includes(l.group_code)))
          .map(l => ({
            bank_account_id: l.ledger_id,
            ledger_id: l.ledger_id,
            bank_name: l.ledger_name,
            account_number: l.ledger_code,
            current_balance: l.current_balance,
            current_balance_type: l.current_balance_type || 'DR'
          }));
      }
      setBankAccounts(banks);

      let cashList = cashRes.status === 'fulfilled' ? (cashRes.value.data?.data || []) : [];
      if (cashList.length === 0 && allLedgers.length > 0) {
        cashList = allLedgers.filter(l => !l.is_reserved_system_account && (l.capabilities?.is_cash || ['GRP-CASH', 'CASH_IN_HAND'].includes(l.group_code)));
      }
      setCashLedgers(cashList);

      const defaultBank = banks.find(b => parseFloat(b.current_balance || 0) > 0) || banks[0];
      const defaultCash = cashList.find(c => parseFloat(c.current_balance || 0) > 0) || cashList[0];

      if (defaultBank) {
        const bId = String(defaultBank.bank_account_id);
        setSalesForm(p => p.bank_account_id ? p : { ...p, bank_account_id: bId });
        setReceiptForm(p => p.bank_account_id ? p : { ...p, bank_account_id: bId });
        setPaymentForm(p => p.bank_account_id ? p : { ...p, bank_account_id: bId });
      }
      if (defaultCash) {
        const cId = String(defaultCash.ledger_id);
        setSalesForm(p => p.payment_ledger_id ? p : { ...p, payment_ledger_id: cId });
        setReceiptForm(p => p.payment_ledger_id ? p : { ...p, payment_ledger_id: cId });
        setPaymentForm(p => p.payment_ledger_id ? p : { ...p, payment_ledger_id: cId });
      }
    } catch (err) {
      console.error('Error fetching masters:', err);
    }
  };

  // Load Recent Activity Register
  const fetchRegister = async () => {
    if (!companyId) return;
    setLoadingRegister(true);
    try {
      const fiscalYearStart = `${new Date().getMonth() >= 3 ? new Date().getFullYear() : new Date().getFullYear() - 1}-04-01`;
      const [dbRes, gRes, sRes, pRes, mRes] = await Promise.allSettled([
        accountingApi.getDayBook({ company_id: companyId, from_date: fiscalYearStart, to_date: todayStr() }),
        grnApi.getAll({ company_id: companyId, limit: 25 }),
        salesApi.getInvoices({ company_id: companyId }),
        purchaseApi.getInvoices({ company_id: companyId }),
        rawMaterialInventoryApi.getMovements({ company_id: companyId })
      ]);

      if (dbRes.status === 'fulfilled') setDayBookVouchers(dbRes.value.data?.data?.vouchers || []);
      if (gRes.status === 'fulfilled') setRecentGrns(gRes.value.data?.data || []);
      if (sRes.status === 'fulfilled') setRecentSales(sRes.value.data?.data || []);
      if (pRes.status === 'fulfilled') setRecentPurchases(pRes.value.data?.data || []);
      if (mRes.status === 'fulfilled') setRecentStockMovements(mRes.value.data?.data || []);
    } catch (err) {
      console.error('Error loading register:', err);
    } finally {
      setLoadingRegister(false);
    }
  };

  useEffect(() => {
    fetchMasters();
    fetchRegister();
  }, [companyId]);

  // Load Customer's Unpaid Sales Invoices for Receipt Mode
  useEffect(() => {
    if (!receiptForm.customer_id || !companyId) {
      setUnpaidSalesInvoices([]);
      return;
    }
    salesApi.getInvoices({ company_id: companyId, customer_id: receiptForm.customer_id })
      .then(res => {
        const due = (res.data?.data || []).filter(i => i.payment_status !== 'PAID' && parseFloat(i.outstanding_amount || 0) > 0);
        setUnpaidSalesInvoices(due);
      })
      .catch(() => setUnpaidSalesInvoices([]));
  }, [receiptForm.customer_id, companyId]);

  // Load Vendor's Unpaid Purchase Bills for Payment Mode
  useEffect(() => {
    if (!paymentForm.vendor_id || !companyId) {
      setUnpaidPurchaseBills([]);
      return;
    }
    purchaseApi.getVendorBillsDue(paymentForm.vendor_id, { company_id: companyId })
      .then(res => setUnpaidPurchaseBills(res.data?.data || []))
      .catch(() => setUnpaidPurchaseBills([]));
  }, [paymentForm.vendor_id, companyId]);

  // -----------------------------------------------------------------------
  // Computations & Previews
  // -----------------------------------------------------------------------
  const grnTotals = useMemo(() => {
    return grnForm.items.reduce((acc, it) => {
      const qty = parseFloat(it.received_quantity) || 0;
      const cost = parseFloat(it.unit_cost) || 0;
      const gst = parseFloat(it.gst_rate ?? 0) || 0;
      const taxable = round2(qty * cost);
      const tax = round2(taxable * (gst / 100));
      return {
        taxable: round2(acc.taxable + taxable),
        tax: round2(acc.tax + tax),
        grand: round2(acc.grand + taxable + tax)
      };
    }, { taxable: 0, tax: 0, grand: 0 });
  }, [grnForm.items]);

  const directBillTotals = useMemo(() => {
    const lineSums = purchaseBillForm.items.reduce((acc, it) => {
      const qty = parseFloat(it.quantity) || 0;
      const rate = parseFloat(it.unit_rate) || 0;
      const gst = parseFloat(it.tax_rate ?? 18) || 0;
      const taxable = round2(qty * rate);
      const tax = round2(taxable * (gst / 100));
      return { taxable: round2(acc.taxable + taxable), tax: round2(acc.tax + tax) };
    }, { taxable: 0, tax: 0 });
    const other = round2(purchaseBillForm.other_charges || 0);
    const sub = round2(lineSums.taxable + lineSums.tax + other);
    return { ...lineSums, other, net: Math.round(sub) };
  }, [purchaseBillForm.items, purchaseBillForm.other_charges]);

  const salesTotals = useMemo(() => {
    const selectedCust = customerParties.find(c => String(c.customer_id) === String(salesForm.customer_id));
    const isIntra = !selectedCust?.billing_state_code || selectedCust.billing_state_code === '27';
    let taxable = 0, cgst = 0, sgst = 0, igst = 0;

    for (const it of salesForm.items) {
      const qty = parseFloat(it.quantity) || 0;
      const rate = parseFloat(it.unit_rate) || 0;
      const disc = parseFloat(it.discount_percentage) || 0;
      const lineTaxable = round2((qty * rate) * (1 - disc / 100));
      const gst = parseFloat(it.tax_rate ?? 18) || 0;
      taxable = round2(taxable + lineTaxable);
      if (isIntra) {
        cgst = round2(cgst + lineTaxable * (gst / 2 / 100));
        sgst = round2(sgst + lineTaxable * (gst / 2 / 100));
      } else {
        igst = round2(igst + lineTaxable * (gst / 100));
      }
    }
    const freight = round2(salesForm.freight_charges || 0);
    const other = round2(salesForm.other_charges || 0);
    const sub = round2(taxable + cgst + sgst + igst + freight + other);
    const net = Math.round(sub);
    return { taxable, cgst, sgst, igst, totalTax: round2(cgst + sgst + igst), freight, other, roundOff: round2(net - sub), net, isIntra };
  }, [salesForm.items, salesForm.freight_charges, salesForm.other_charges, salesForm.customer_id, customerParties]);

  const selectedReceiptInvoice = useMemo(
    () => unpaidSalesInvoices.find(i => String(i.sales_invoice_id) === String(receiptForm.selected_invoice_id)) || null,
    [unpaidSalesInvoices, receiptForm.selected_invoice_id]
  );

  const receiptPreview = useMemo(() => {
    const total = round2(receiptForm.amount);
    if (total <= 0) return { total: 0, salesRevenue: 0, totalTax: 0, cgst: 0, sgst: 0, igst: 0, roundOff: 0 };
    if (!selectedReceiptInvoice) return { total, salesRevenue: total, totalTax: 0, cgst: 0, sgst: 0, igst: 0, roundOff: 0 };

    const netTotal = round2(selectedReceiptInvoice.net_total_amount);
    if (netTotal <= 0) return { total, salesRevenue: total, totalTax: 0, cgst: 0, sgst: 0, igst: 0, roundOff: 0 };

    const prevPaid = round2(selectedReceiptInvoice.paid_amount);
    const newPaid = round2(prevPaid + total);
    const prevRatio = Math.min(1, Math.max(0, prevPaid / netTotal));
    const newRatio = newPaid >= netTotal - 0.01 ? 1 : Math.min(1, Math.max(0, newPaid / netTotal));

    const cgst = round2(round2(selectedReceiptInvoice.total_cgst_amount * newRatio) - round2(selectedReceiptInvoice.total_cgst_amount * prevRatio));
    const sgst = round2(round2(selectedReceiptInvoice.total_sgst_amount * newRatio) - round2(selectedReceiptInvoice.total_sgst_amount * prevRatio));
    const igst = round2(round2(selectedReceiptInvoice.total_igst_amount * newRatio) - round2(selectedReceiptInvoice.total_igst_amount * prevRatio));
    const roundOff = round2(round2(selectedReceiptInvoice.round_off_amount * newRatio) - round2(selectedReceiptInvoice.round_off_amount * prevRatio));
    const totalTax = round2(cgst + sgst + igst);
    const salesRevenue = round2(total - totalTax - roundOff);
    return { total, salesRevenue, totalTax, cgst, sgst, igst, roundOff };
  }, [receiptForm.amount, selectedReceiptInvoice]);

  const acctTotals = useMemo(() => {
    const dr = acctVoucherForm.lines.reduce((s, l) => s + (parseFloat(l.debit_amount) || 0), 0);
    const cr = acctVoucherForm.lines.reduce((s, l) => s + (parseFloat(l.credit_amount) || 0), 0);
    return { dr: round2(dr), cr: round2(cr), balanced: dr > 0 && Math.abs(dr - cr) < 0.0001 };
  }, [acctVoucherForm.lines]);

  // Group-ancestry eligible ledger options for Journal / Contra / Payment / Receipt / Credit Note / Debit Note
  const eligibleAcctLedgers = useMemo(() => {
    const vt = (acctVoucherForm.voucher_type_code || 'JOURNAL').toUpperCase();
    return ledgersList.filter((l) => {
      if (l.is_reserved_system_account || l.system_role === 'PROFIT_AND_LOSS' || l.is_active === false) return false;
      const caps = l.capabilities || {};
      if (vt === 'CONTRA') {
        return Boolean(
          caps.eligible_for_contra ||
          caps.is_cash ||
          caps.is_bank ||
          ['GRP-CASH', 'CASH_IN_HAND', 'GRP-BANK', 'BANK_ACCOUNTS', 'BANK_OD'].includes(l.group_code)
        );
      }
      if (vt === 'PAYMENT') return !caps.is_sales;
      if (vt === 'RECEIPT') return !caps.is_purchase;
      return true;
    });
  }, [ledgersList, acctVoucherForm.voucher_type_code]);

  const activeBranchLabel = useMemo(() => {
    const found = branchesList.find((b) => String(b.branch_id) === String(selectedBranchId));
    return found?.branch_name || user?.branch_name || user?.company_name || 'Branch';
  }, [branchesList, selectedBranchId, user?.branch_name, user?.company_name]);

  const selectedSalesPartyName = useMemo(() => {
    const c = customerParties.find((p) => String(p.customer_id) === String(salesForm.customer_id));
    return c ? (c.party_name || c.trade_name) : '';
  }, [customerParties, salesForm.customer_id]);

  const selectedPaymentVendorName = useMemo(() => {
    const s = supplierParties.find(
      (p) => String(p.vendor_profile_id || p.existing_vendor_id || p.party_id) === String(paymentForm.vendor_id)
    );
    return s?.party_name || '';
  }, [supplierParties, paymentForm.vendor_id]);

  const selectedPaymentAccountLabel = useMemo(() => {
    if (paymentForm.payment_mode === 'BANK') {
      const b = bankAccounts.find((x) => String(x.bank_account_id) === String(paymentForm.bank_account_id));
      return b ? `${b.bank_name}${b.account_number ? ` (${b.account_number})` : ''}` : 'Bank';
    }
    const c = cashLedgers.find((x) => String(x.ledger_id) === String(paymentForm.payment_ledger_id));
    return c ? c.ledger_name : 'Cash in Hand';
  }, [paymentForm.payment_mode, paymentForm.bank_account_id, paymentForm.payment_ledger_id, bankAccounts, cashLedgers]);

  const paymentAmountNum = useMemo(() => round2(parseFloat(paymentForm.amount) || 0), [paymentForm.amount]);

  const handleDiscardSales = useCallback(() => {
    setSalesForm((prev) => ({
      ...prev,
      customer_id: '',
      invoice_date: todayStr(),
      due_date: plusDaysStr(30),
      freight_charges: 0,
      other_charges: 0,
      narration: '',
      collect_immediately: false,
      instrument_reference_number: '',
      items: [
        { item_type: 'PRODUCT', product_id: '', service_id: '', quantity: 1, unit_rate: 0, unit_of_measure: 'PCS', discount_percentage: 0, tax_rate: 18, hsn_sac_code: '' }
      ]
    }));
    setActiveSalesRowIdx(0);
    toast.success('Draft cleared');
  }, []);

  const handleDiscardPayment = useCallback(() => {
    setPaymentForm((prev) => ({
      ...prev,
      vendor_id: '',
      amount: '',
      instrument_reference_number: '',
      payment_date: todayStr(),
      narration: '',
      selected_bill_id: ''
    }));
    setActivePaymentRowIdx(0);
    toast.success('Draft cleared');
  }, []);

  // -----------------------------------------------------------------------
  // Submit Handlers (Delegating directly to Existing Domain APIs)
  // -----------------------------------------------------------------------
  const refreshAll = async () => {
    await Promise.all([fetchMasters(), fetchRegister()]);
  };

  // Submit F9: GRN Inward or Direct Purchase Bill
  const handleSubmitPurchase = async (e) => {
    e.preventDefault();
    if (submittingRef.current) return;
    submittingRef.current = true;
    setSubmitting(true);
    try {
      if (purchaseSubMode === 'GRN_INWARD') {
        if (!grnForm.vendor_id) {
          toast.error('Please select a Supplier / Vendor');
          return;
        }
        for (let i = 0; i < grnForm.items.length; i++) {
          const it = grnForm.items[i];
          if (!it.raw_material_id || !(parseFloat(it.received_quantity) > 0)) {
            toast.error(`Row ${i + 1}: Select Raw Material and enter a positive quantity.`);
            return;
          }
        }
        const fd = new FormData();
        fd.append('company_id', companyId || '');
        fd.append('branch_id', selectedBranchId || user?.branch_id || '');
        fd.append('vendor_id', grnForm.vendor_id);
        fd.append('invoice_number', grnForm.invoice_number);
        fd.append('invoice_date', grnForm.invoice_date);
        fd.append('received_date', grnForm.received_date);
        fd.append('remarks', grnForm.remarks || 'Recorded via Unified Tally Voucher Entry');
        fd.append('items', JSON.stringify(grnForm.items.map((it, idx) => ({
          ...it,
          batch_number: it.batch_number?.trim() || `${generateBatchCode()}-${idx + 1}`
        }))));
        if (grnForm.invoice_file) fd.append('invoice_file', grnForm.invoice_file);

        const res = await grnApi.create(fd);
        if (res.data?.success) {
          toast.success(res.data.message || 'GRN Stock Inward & Purchase Bill posted!');
          setGrnForm({
            vendor_id: '',
            invoice_number: '',
            invoice_date: todayStr(),
            received_date: todayStr(),
            remarks: '',
            invoice_file: null,
            items: [{ raw_material_id: '', batch_number: generateBatchCode(), received_quantity: 1, free_quantity: 0, unit_cost: '', gst_rate: 18, warehouse_location: 'Main Store' }]
          });
          await refreshAll();
        } else {
          toast.error(res.data?.warning || res.data?.message || 'GRN recorded with warning.');
        }
      } else {
        if (!purchaseBillForm.vendor_id || !purchaseBillForm.supplier_invoice_number) {
          toast.error('Supplier and Supplier Bill Number are required.');
          return;
        }
        const res = await purchaseApi.createInvoice({
          ...purchaseBillForm,
          company_id: companyId,
          branch_id: selectedBranchId || user?.branch_id || null,
          grn_id: purchaseBillForm.grn_id || null,
          items: purchaseBillForm.grn_id ? [] : purchaseBillForm.items
        });
        toast.success(res.data?.message || 'Purchase Bill posted successfully!');
        setPurchaseBillForm({
          vendor_id: '',
          grn_id: '',
          supplier_invoice_number: '',
          supplier_invoice_date: todayStr(),
          due_date: plusDaysStr(30),
          other_charges: 0,
          narration: '',
          items: [{ raw_material_id: '', quantity: 1, unit_rate: 0, tax_rate: 18, unit_of_measure: 'PCS', batch_number: '' }]
        });
        await refreshAll();
      }
    } catch (err) {
      toast.error(err.response?.data?.message || err.message || 'Failed to record purchase voucher');
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  // Submit F8: Sales Outward
  const handleSubmitSales = async (e) => {
    e.preventDefault();
    if (submittingRef.current) return;
    if (!salesForm.customer_id) {
      toast.error('Please select a Party ledger (Customer)');
      return;
    }
    if (salesForm.items.some(it => !(it.item_type === 'SERVICE' ? it.service_id : it.product_id) || !(parseFloat(it.quantity) > 0))) {
      toast.error('All rows must have a selected Item and a positive quantity.');
      return;
    }

    submittingRef.current = true;
    setSubmitting(true);
    try {
      const invRes = await salesApi.createInvoice({
        customer_id: salesForm.customer_id,
        invoice_date: salesForm.invoice_date,
        due_date: salesForm.due_date,
        freight_charges: salesForm.freight_charges,
        other_charges: salesForm.other_charges,
        narration: salesForm.narration,
        company_id: companyId,
        branch_id: selectedBranchId || user?.branch_id || null,
        items: salesForm.items.map(it => ({
          ...it,
          product_id: it.product_id || null,
          service_id: it.service_id || null
        }))
      });

      const createdInvoice = invRes.data?.data;

      if (salesForm.collect_immediately && createdInvoice?.sales_invoice_id) {
        await salesApi.recordReceipt({
          company_id: companyId,
          branch_id: selectedBranchId || user?.branch_id || null,
          customer_id: parseInt(salesForm.customer_id),
          amount: parseFloat(createdInvoice.net_total_amount),
          payment_mode: salesForm.payment_mode,
          bank_account_id: salesForm.payment_mode === 'BANK' ? salesForm.bank_account_id : null,
          payment_ledger_id: salesForm.payment_mode === 'CASH' ? salesForm.payment_ledger_id : null,
          payment_instrument_type: salesForm.instrument_type,
          instrument_reference_number: salesForm.instrument_reference_number,
          settlement_date: salesForm.invoice_date,
          narration: salesForm.narration?.trim() || `Immediate collection on Sales Invoice ${createdInvoice.invoice_number}`,
          allocations: [{
            invoice_id: createdInvoice.sales_invoice_id,
            allocated_amount: parseFloat(createdInvoice.net_total_amount)
          }]
        });
        toast.success(`Sales Invoice ${createdInvoice.invoice_number} created & payment collected (Ex-Tax Profit + Output GST posted)!`);
      } else {
        toast.success(`Sales Invoice ${createdInvoice?.invoice_number || ''} created! Collect payment via F6 Receipt to realize profit.`);
      }

      setSalesForm(prev => ({
        ...prev,
        customer_id: '',
        freight_charges: 0,
        other_charges: 0,
        narration: '',
        instrument_reference_number: '',
        items: [{ item_type: 'PRODUCT', product_id: '', service_id: '', quantity: 1, unit_rate: 0, unit_of_measure: 'PCS', discount_percentage: 0, tax_rate: 18, hsn_sac_code: '' }]
      }));
      await refreshAll();
    } catch (err) {
      toast.error(err.response?.data?.message || err.message || 'Failed to create sales voucher');
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  // Submit F6: Receipt (Collection)
  const handleSubmitReceipt = async (e) => {
    e.preventDefault();
    const amt = parseFloat(receiptForm.amount);
    if (!receiptForm.customer_id || !amt || amt <= 0) {
      toast.error('Please select a Customer and enter a valid Receipt Amount.');
      return;
    }
    if (unpaidSalesInvoices.length > 0 && !receiptForm.selected_invoice_id) {
      toast.error('Select an unpaid invoice to settle against this collection.');
      return;
    }

    setSubmitting(true);
    try {
      const allocs = receiptForm.selected_invoice_id
        ? [{ invoice_id: parseInt(receiptForm.selected_invoice_id), allocated_amount: amt }]
        : [];
      const res = await salesApi.recordReceipt({
        company_id: companyId,
        branch_id: selectedBranchId || user?.branch_id || null,
        customer_id: parseInt(receiptForm.customer_id),
        amount: amt,
        payment_mode: receiptForm.payment_mode,
        bank_account_id: receiptForm.payment_mode === 'BANK' ? receiptForm.bank_account_id : null,
        payment_ledger_id: receiptForm.payment_mode === 'CASH' ? receiptForm.payment_ledger_id : null,
        payment_instrument_type: receiptForm.instrument_type,
        instrument_reference_number: receiptForm.instrument_reference_number,
        settlement_date: receiptForm.settlement_date,
        narration: receiptForm.narration,
        allocations: allocs
      });
      toast.success(res.data?.message || 'Receipt voucher posted successfully!');
      setReceiptForm(prev => ({ ...prev, amount: '', instrument_reference_number: '', narration: '', selected_invoice_id: '' }));
      await refreshAll();
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to record receipt');
    } finally {
      setSubmitting(false);
    }
  };

  // Submit F5: Vendor Payment
  const handleSubmitPayment = async (e) => {
    e.preventDefault();
    if (submittingRef.current) return;
    const amt = parseFloat(paymentForm.amount);
    if (!paymentForm.vendor_id || !amt || amt <= 0) {
      toast.error('Please select a Supplier and enter a valid Payment Amount.');
      return;
    }
    if (paymentForm.payment_mode === 'BANK' && !paymentForm.bank_account_id && bankAccounts.length > 0) {
      toast.error('Please select a Bank Account.');
      return;
    }
    if (paymentForm.payment_mode === 'CASH' && !paymentForm.payment_ledger_id && cashLedgers.length > 0) {
      toast.error('Please select a Cash Ledger.');
      return;
    }

    submittingRef.current = true;
    setSubmitting(true);
    try {
      const settleList = paymentForm.selected_bill_id
        ? [{ purchase_invoice_id: parseInt(paymentForm.selected_bill_id), amount: amt }]
        : [];
      await purchaseApi.recordPayment({
        company_id: companyId,
        branch_id: selectedBranchId || user?.branch_id || null,
        vendor_id: paymentForm.vendor_id,
        amount: amt,
        payment_mode: paymentForm.payment_mode,
        bank_account_id: paymentForm.payment_mode === 'BANK' ? paymentForm.bank_account_id : null,
        payment_ledger_id: paymentForm.payment_mode === 'CASH' ? paymentForm.payment_ledger_id : null,
        instrument_type: paymentForm.instrument_type,
        instrument_reference_number: paymentForm.instrument_reference_number,
        payment_date: paymentForm.payment_date,
        narration: paymentForm.narration,
        invoices_to_settle: settleList
      });
      toast.success('Vendor Payment Voucher posted successfully!');
      setPaymentForm(prev => ({ ...prev, amount: '', instrument_reference_number: '', narration: '', selected_bill_id: '' }));
      await refreshAll();
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to record payment');
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  // Submit Alt+F7: Stock Inward / Outward or Mfg Conversion Journal
  const handleSubmitStock = async (e) => {
    e.preventDefault();
    if (submittingRef.current) return;
    submittingRef.current = true;
    setSubmitting(true);
    try {
      if (stockSubMode === 'MFG_JOURNAL') {
        const res = await mfgApi.recordStockJournal({
          ...mfgJournalForm,
          company_id: companyId,
          branch_id: selectedBranchId || user?.branch_id || null
        });
        toast.success(res.data?.message || 'Manufacturing Stock Conversion Journal posted!');
        setMfgJournalForm({
          voucher_date: todayStr(),
          source_items: [{ raw_material_id: '', quantity: 1, unit_cost: 0 }],
          destination_items: [{ product_id: '', quantity: 1, unit_cost: 0 }],
          additional_costs: 0,
          narration: ''
        });
      } else {
        const effBranch = selectedBranchId || user?.branch_id;
        if (!effBranch) {
          toast.error('Please select a Branch for Stock Inward / Outward');
          return;
        }
        if (!stockMovementForm.material_id || !(parseFloat(stockMovementForm.quantity) > 0)) {
          toast.error('Please select Raw Material and enter positive quantity.');
          return;
        }
        const fd = new FormData();
        fd.append('company_id', companyId || '');
        fd.append('branch_id', effBranch);
        fd.append('item_type', 'Raw Material');
        fd.append('movement_type', stockSubMode === 'STOCK_IN' ? 'Stock In / GRN' : 'Stock Out / Issue');
        fd.append('material_id', stockMovementForm.material_id);
        fd.append('quantity', stockMovementForm.quantity);
        fd.append('unit_cost', stockMovementForm.unit_cost || '0');
        fd.append('warehouse_location', stockMovementForm.warehouse_location || 'Main Store');
        fd.append('batch_no', stockMovementForm.batch_no || '');
        fd.append('reference_no', stockMovementForm.reference_no || '');
        fd.append('notes', stockMovementForm.notes || '');
        if (stockMovementForm.vendor_id) fd.append('vendor_id', stockMovementForm.vendor_id);

        const res = await rawMaterialInventoryApi.recordMovement(fd);
        toast.success(res.data?.message || `Stock ${stockSubMode === 'STOCK_IN' ? 'Inward' : 'Outward'} recorded!`);
        setStockMovementForm(p => ({ ...p, material_id: '', quantity: 1, unit_cost: '', reference_no: '', notes: '', batch_no: generateBatchCode() }));
      }
      await refreshAll();
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to post stock voucher');
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  // Submit F7 / F4: Double-Entry Journal / Contra
  const handleSubmitAccountingVoucher = async (e) => {
    e.preventDefault();
    if (submittingRef.current) return;
    const parsedLines = acctVoucherForm.lines
      .filter(l => l.ledger_id && (parseFloat(l.debit_amount) > 0 || parseFloat(l.credit_amount) > 0))
      .map(l => ({
        ledger_id: parseInt(l.ledger_id),
        debit_amount: parseFloat(l.debit_amount) || 0,
        credit_amount: parseFloat(l.credit_amount) || 0,
        narration: l.narration
      }));

    if (parsedLines.length < 2) {
      toast.error('A double-entry voucher needs at least 2 ledger lines.');
      return;
    }
    if (!acctTotals.balanced) {
      toast.error(`Debit (₹${acctTotals.dr.toFixed(2)}) must equal Credit (₹${acctTotals.cr.toFixed(2)})`);
      return;
    }

    submittingRef.current = true;
    setSubmitting(true);
    try {
      const idemKey = `${acctVoucherForm.voucher_type_code}-${companyId}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      await accountingApi.createVoucher({
        ...acctVoucherForm,
        company_id: companyId,
        branch_id: selectedBranchId || user?.branch_id || null,
        idempotency_key: idemKey,
        lines: parsedLines
      });
      toast.success(`${acctVoucherForm.voucher_type_code} voucher posted!`);
      setAcctVoucherForm(p => ({
        ...p,
        reference_number: '',
        narration: '',
        lines: [
          { ledger_id: '', debit_amount: '', credit_amount: '', narration: '' },
          { ledger_id: '', debit_amount: '', credit_amount: '', narration: '' }
        ]
      }));
      await refreshAll();
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to post voucher');
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  const currentModeMeta = VOUCHER_MODES.find((m) => m.id === activeMode) || VOUCHER_MODES[0];
  const isRedesignedMode = activeMode === 'SALES_OUTWARD' || activeMode === 'PAYMENT';
  const homePath = isBranchAdmin ? '/branch-dashboard' : '/company-dashboard';

  return (
    <div className="max-w-[1440px] mx-auto px-4 sm:px-6 py-4 space-y-4">
      {/* Breadcrumb + Title + Compact Mode Switcher */}
      <div className="space-y-2">
        <TectumBreadcrumb section="Transactions" />

        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="flex items-center gap-3 flex-wrap">
            <h1 className="text-[24px] sm:text-[26px] font-bold tracking-tight text-[#0f2544] leading-tight">
              {activeMode === 'SALES_OUTWARD'
                ? 'Sales voucher'
                : activeMode === 'PAYMENT'
                ? 'Payment voucher'
                : currentModeMeta.label}
            </h1>
            <span className="px-2.5 py-0.5 rounded-md bg-[#dfeeff] text-[#3b669a] text-[12px] font-semibold">
              {submitting ? 'Saving…' : 'Draft'}
            </span>
          </div>

          {/* Mode Switcher Strip + Location/FY/Refresh */}
          <div className="flex items-center gap-2 flex-wrap">
            <div className="inline-flex items-center flex-wrap gap-1 bg-white border border-[#d6e2f0] rounded-lg p-1">
              {VOUCHER_MODES.map((m) => {
                const active = activeMode === m.id;
                return (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => setActiveMode(m.id)}
                    className={`px-2.5 py-1 rounded-md text-[11.5px] font-semibold inline-flex items-center gap-1.5 transition ${
                      active
                        ? 'bg-[#1d6ce0] text-white'
                        : 'text-[#334e6f] hover:bg-[#f0f7ff]'
                    }`}
                  >
                    <span
                      className={`font-mono text-[10px] px-1 rounded ${
                        active ? 'bg-white/20 text-white' : 'bg-[#eef5fc] text-[#0b5ed7]'
                      }`}
                    >
                      {m.shortcut}
                    </span>
                    <span className="hidden sm:inline">{m.label.replace(' Inward', '').replace(' (Collect)', '').replace(' (Pay)', '')}</span>
                  </button>
                );
              })}
            </div>

            {!isRedesignedMode && financialYears.length > 0 && activeFY && (
              <div className="flex items-center gap-1.5 bg-white border border-[#d6e2f0] rounded-lg px-2.5 h-9 text-xs">
                <Calendar className="w-3.5 h-3.5 text-[#1d6ce0]" />
                <select
                  value={String(activeFY.financial_year_id)}
                  onChange={(e) => switchFinancialYear(e.target.value, true)}
                  className="bg-transparent font-semibold text-[#0f2544] focus:outline-none cursor-pointer"
                >
                  {financialYears.map((fy) => (
                    <option key={fy.financial_year_id} value={fy.financial_year_id}>{fy.year_label}</option>
                  ))}
                </select>
              </div>
            )}

            {branchesList.length > 0 && (
              <div className="flex items-center gap-1.5 bg-white border border-[#d6e2f0] rounded-lg px-2.5 h-9 text-xs">
                <Building2 className="w-3.5 h-3.5 text-slate-400" />
                <select
                  value={selectedBranchId}
                  onChange={(e) => setSelectedBranchId(e.target.value)}
                  disabled={Boolean(user?.branch_id)}
                  className="bg-transparent font-medium text-[#0f2544] focus:outline-none disabled:opacity-80"
                  aria-label="Voucher branch"
                >
                  {branchesList.map((b) => (
                    <option key={b.branch_id} value={b.branch_id}>{b.branch_name}</option>
                  ))}
                </select>
              </div>
            )}

            <button
              type="button"
              onClick={refreshAll}
              className="w-9 h-9 bg-white border border-[#d6e2f0] hover:bg-[#f0f7ff] rounded-lg text-[#334e6f] flex items-center justify-center transition"
              title="Refresh Masters & Register"
            >
              <RefreshCw className={`w-4 h-4 ${loadingRegister ? 'animate-spin text-[#1d6ce0]' : ''}`} />
            </button>
          </div>
        </div>
      </div>

      {/* ================================================================= */}
      {/* ACTIVE VOUCHER WORKSPACE                                          */}
      {/* ================================================================= */}
      <div className={isRedesignedMode ? '' : 'bg-white rounded-xl border border-[#d6e2f0] overflow-hidden'}>
        {/* --------------------------------------------------------------- */}
        {/* F9: PURCHASE / GRN INWARD                                       */}
        {/* --------------------------------------------------------------- */}
        {activeMode === 'PURCHASE_INWARD' && (
          <form ref={activeFormRef} data-tally-primary="true" onSubmit={handleSubmitPurchase} className="p-4 sm:p-5 space-y-3.5">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-100 pb-4">
              <div>
                <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
                  <Truck className="w-5 h-5 text-blue-600" />
                  Purchase / GRN Stock Inward Voucher (F9)
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Receive raw materials into warehouse inventory and auto-post Purchase Invoice &amp; Input GST credit.
                </p>
              </div>
              <div className="flex p-1 bg-slate-100 rounded-xl border border-slate-200 text-xs">
                <button
                  type="button"
                  onClick={() => setPurchaseSubMode('GRN_INWARD')}
                  className={`px-3 py-1.5 rounded-lg font-semibold transition ${
                    purchaseSubMode === 'GRN_INWARD' ? 'bg-white text-blue-700 shadow-xs' : 'text-slate-600'
                  }`}
                >
                  GRN Stock Inward + Auto Bill
                </button>
                <button
                  type="button"
                  onClick={() => setPurchaseSubMode('DIRECT_BILL')}
                  className={`px-3 py-1.5 rounded-lg font-semibold transition ${
                    purchaseSubMode === 'DIRECT_BILL' ? 'bg-white text-blue-700 shadow-xs' : 'text-slate-600'
                  }`}
                >
                  Direct Purchase Bill / Pending GRN
                </button>
              </div>
            </div>

            {purchaseSubMode === 'GRN_INWARD' ? (
              <>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">Supplier / Vendor *</label>
                    <select
                      required
                      value={grnForm.vendor_id}
                      onChange={(e) => setGrnForm({ ...grnForm, vendor_id: e.target.value })}
                      className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs"
                    >
                      <option value="">Select Vendor...</option>
                      {vendorsList.map(v => (
                        <option key={v.vendor_id} value={v.vendor_id}>{v.vendor_name} {v.vendor_code ? `(${v.vendor_code})` : ''}</option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">Supplier Invoice / Challan #</label>
                    <input
                      type="text"
                      placeholder="e.g. SUP-INV-2026-01"
                      value={grnForm.invoice_number}
                      onChange={(e) => setGrnForm({ ...grnForm, invoice_number: e.target.value })}
                      className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-mono"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">Invoice Date</label>
                    <input
                      type="date"
                      value={grnForm.invoice_date}
                      onChange={(e) => setGrnForm({ ...grnForm, invoice_date: e.target.value })}
                      className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">Received Date</label>
                    <input
                      type="date"
                      value={grnForm.received_date}
                      onChange={(e) => setGrnForm({ ...grnForm, received_date: e.target.value })}
                      className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs"
                    />
                  </div>
                </div>

                {/* Items Table */}
                <div className="border border-slate-200 rounded-xl overflow-x-auto">
                  <table className="w-full text-xs text-left">
                    <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 font-semibold">
                      <tr>
                        <th className="p-2.5">Raw Material *</th>
                        <th className="p-2.5 w-32">Batch #</th>
                        <th className="p-2.5 w-24 text-right">Qty *</th>
                        <th className="p-2.5 w-20 text-right">Free</th>
                        <th className="p-2.5 w-28 text-right">Unit Cost (₹)</th>
                        <th className="p-2.5 w-24 text-right">GST %</th>
                        <th className="p-2.5 w-28 text-right">Line Total</th>
                        <th className="p-2.5 w-10"></th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {grnForm.items.map((row, idx) => {
                        const taxable = round2((parseFloat(row.received_quantity) || 0) * (parseFloat(row.unit_cost) || 0));
                        const taxAmt = round2(taxable * ((parseFloat(row.gst_rate) || 0) / 100));
                        return (
                          <tr key={idx}>
                            <td className="p-2">
                              <select
                                required
                                value={row.raw_material_id}
                                onChange={(e) => {
                                  const mat = rawMaterialsList.find(m => String(m.material_id) === String(e.target.value));
                                  const next = [...grnForm.items];
                                  next[idx] = {
                                    ...next[idx],
                                    raw_material_id: e.target.value,
                                    unit_cost: mat ? parseFloat(mat.unit_price || mat.standard_cost || 0) : next[idx].unit_cost,
                                    gst_rate: mat?.gst_rate !== undefined ? parseFloat(mat.gst_rate) : next[idx].gst_rate
                                  };
                                  setGrnForm({ ...grnForm, items: next });
                                }}
                                className="w-full px-2.5 py-1.5 bg-slate-50 border border-slate-200 rounded-lg"
                              >
                                <option value="">Select Material...</option>
                                {rawMaterialsList.map(m => (
                                  <option key={m.material_id} value={m.material_id}>{m.material_name} ({m.material_code})</option>
                                ))}
                              </select>
                            </td>
                            <td className="p-2">
                              <input
                                type="text"
                                value={row.batch_number}
                                onChange={(e) => {
                                  const next = [...grnForm.items];
                                  next[idx].batch_number = e.target.value;
                                  setGrnForm({ ...grnForm, items: next });
                                }}
                                className="w-full px-2 py-1.5 bg-slate-50 border border-slate-200 rounded-lg font-mono"
                              />
                            </td>
                            <td className="p-2">
                              <input
                                type="number" min="0.01" step="0.01" required
                                value={row.received_quantity}
                                onChange={(e) => {
                                  const next = [...grnForm.items];
                                  next[idx].received_quantity = e.target.value;
                                  setGrnForm({ ...grnForm, items: next });
                                }}
                                className="w-full px-2 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-right font-mono"
                              />
                            </td>
                            <td className="p-2">
                              <input
                                type="number" min="0" step="0.01"
                                value={row.free_quantity}
                                onChange={(e) => {
                                  const next = [...grnForm.items];
                                  next[idx].free_quantity = e.target.value;
                                  setGrnForm({ ...grnForm, items: next });
                                }}
                                className="w-full px-2 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-right font-mono"
                              />
                            </td>
                            <td className="p-2">
                              <input
                                type="number" min="0" step="0.01"
                                value={row.unit_cost}
                                onChange={(e) => {
                                  const next = [...grnForm.items];
                                  next[idx].unit_cost = e.target.value;
                                  setGrnForm({ ...grnForm, items: next });
                                }}
                                className="w-full px-2 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-right font-mono"
                              />
                            </td>
                            <td className="p-2">
                              <input
                                type="number" min="0" step="0.01"
                                value={row.gst_rate}
                                onChange={(e) => {
                                  const next = [...grnForm.items];
                                  next[idx].gst_rate = e.target.value;
                                  setGrnForm({ ...grnForm, items: next });
                                }}
                                className="w-full px-2 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-right font-mono"
                              />
                            </td>
                            <td className="p-2 text-right font-bold text-slate-900 font-mono">
                              ₹{(taxable + taxAmt).toFixed(2)}
                            </td>
                            <td className="p-2 text-center">
                              {grnForm.items.length > 1 && (
                                <button
                                  type="button"
                                  onClick={() => setGrnForm({ ...grnForm, items: grnForm.items.filter((_, i) => i !== idx) })}
                                  className="p-1 text-rose-500 hover:bg-rose-50 rounded"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
                  <button
                    type="button"
                    onClick={() => setGrnForm({
                      ...grnForm,
                      items: [...grnForm.items, { raw_material_id: '', batch_number: generateBatchCode(), received_quantity: 1, free_quantity: 0, unit_cost: '', gst_rate: 18, warehouse_location: 'Main Store' }]
                    })}
                    className="px-3 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-lg text-xs font-semibold inline-flex items-center gap-1"
                  >
                    <Plus className="w-3.5 h-3.5" /> Add Material Row
                  </button>

                  <div className="flex items-center gap-4 bg-blue-50/70 border border-blue-100 px-4 py-2.5 rounded-xl text-xs">
                    <div><span className="text-slate-500">Taxable Purchase:</span> <strong className="font-mono text-slate-900">₹{grnTotals.taxable.toFixed(2)}</strong></div>
                    <div><span className="text-slate-500">Input GST Credit:</span> <strong className="font-mono text-emerald-700">₹{grnTotals.tax.toFixed(2)}</strong></div>
                    <div><span className="text-slate-500">Total Payable:</span> <strong className="font-mono text-blue-700 text-sm">₹{grnTotals.grand.toFixed(2)}</strong></div>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2">
                  <NarrationField
                    label="Narration / Remarks"
                    value={grnForm.remarks}
                    onChange={(val) => setGrnForm({ ...grnForm, remarks: val })}
                    placeholder="Being goods received from supplier..."
                  />
                  <div className="flex items-end justify-end">
                    <button
                      type="submit"
                      disabled={submitting}
                      className="px-6 py-2.5 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs font-bold shadow-sm disabled:opacity-50"
                    >
                      {submitting ? 'Posting GRN & Bill...' : 'Post GRN Inward & Auto Purchase Bill'}
                    </button>
                  </div>
                </div>
              </>
            ) : (
              <>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">Pending GRN (Optional)</label>
                    <select
                      value={purchaseBillForm.grn_id}
                      onChange={(e) => {
                        const grn = pendingGrns.find(g => String(g.id) === String(e.target.value));
                        setPurchaseBillForm(p => ({
                          ...p,
                          grn_id: e.target.value,
                          vendor_id: grn?.vendor_id ? String(grn.vendor_id) : p.vendor_id,
                          supplier_invoice_number: grn?.invoice_number || p.supplier_invoice_number
                        }));
                      }}
                      className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs"
                    >
                      <option value="">Manual Bill Entry</option>
                      {pendingGrns.map(g => (
                        <option key={g.id} value={g.id}>{g.grn_number} - {g.vendor_name}</option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">Supplier *</label>
                    <select
                      required
                      value={purchaseBillForm.vendor_id}
                      onChange={(e) => setPurchaseBillForm({ ...purchaseBillForm, vendor_id: e.target.value })}
                      className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs"
                    >
                      <option value="">Select Supplier...</option>
                      {supplierParties.map(s => (
                        <option key={s.party_id} value={s.vendor_profile_id || s.existing_vendor_id || s.party_id}>
                          {s.party_name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">Supplier Bill # *</label>
                    <input
                      type="text" required
                      value={purchaseBillForm.supplier_invoice_number}
                      onChange={(e) => setPurchaseBillForm({ ...purchaseBillForm, supplier_invoice_number: e.target.value })}
                      placeholder="BILL-001"
                      className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-mono"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">Bill Date</label>
                    <input
                      type="date"
                      value={purchaseBillForm.supplier_invoice_date}
                      onChange={(e) => setPurchaseBillForm({ ...purchaseBillForm, supplier_invoice_date: e.target.value })}
                      className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs"
                    />
                  </div>
                </div>

                {!purchaseBillForm.grn_id && (
                  <div className="border border-slate-200 rounded-xl overflow-x-auto">
                    <table className="w-full text-xs text-left">
                      <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 font-semibold">
                        <tr>
                          <th className="p-2.5">Material</th>
                          <th className="p-2.5 w-24 text-right">Qty</th>
                          <th className="p-2.5 w-28 text-right">Rate (₹)</th>
                          <th className="p-2.5 w-24 text-right">GST %</th>
                          <th className="p-2.5 w-28 text-right">Total</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {purchaseBillForm.items.map((it, idx) => (
                          <tr key={idx}>
                            <td className="p-2">
                              <select
                                value={it.raw_material_id}
                                onChange={(e) => {
                                  const mat = rawMaterialsList.find(m => String(m.material_id) === String(e.target.value));
                                  const next = [...purchaseBillForm.items];
                                  next[idx] = { ...next[idx], raw_material_id: e.target.value, unit_rate: mat?.unit_price || 0, tax_rate: mat?.gst_rate ?? 18 };
                                  setPurchaseBillForm({ ...purchaseBillForm, items: next });
                                }}
                                className="w-full px-2.5 py-1.5 bg-slate-50 border border-slate-200 rounded-lg"
                              >
                                <option value="">Select Material...</option>
                                {rawMaterialsList.map(m => <option key={m.material_id} value={m.material_id}>{m.material_name}</option>)}
                              </select>
                            </td>
                            <td className="p-2">
                              <input type="number" min="1" step="0.01" value={it.quantity} onChange={(e) => { const n = [...purchaseBillForm.items]; n[idx].quantity = e.target.value; setPurchaseBillForm({ ...purchaseBillForm, items: n }); }} className="w-full px-2 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-right font-mono" />
                            </td>
                            <td className="p-2">
                              <input type="number" min="0" step="0.01" value={it.unit_rate} onChange={(e) => { const n = [...purchaseBillForm.items]; n[idx].unit_rate = e.target.value; setPurchaseBillForm({ ...purchaseBillForm, items: n }); }} className="w-full px-2 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-right font-mono" />
                            </td>
                            <td className="p-2">
                              <input type="number" min="0" step="0.01" value={it.tax_rate} onChange={(e) => { const n = [...purchaseBillForm.items]; n[idx].tax_rate = e.target.value; setPurchaseBillForm({ ...purchaseBillForm, items: n }); }} className="w-full px-2 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-right font-mono" />
                            </td>
                            <td className="p-2 text-right font-bold font-mono">
                              ₹{round2((parseFloat(it.quantity) || 0) * (parseFloat(it.unit_rate) || 0) * (1 + (parseFloat(it.tax_rate) || 0) / 100)).toFixed(2)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2 items-end">
                  <NarrationField
                    value={purchaseBillForm.narration}
                    onChange={(val) => setPurchaseBillForm({ ...purchaseBillForm, narration: val })}
                    placeholder="Being purchase bill booked from supplier..."
                  />
                  <div className="flex justify-between sm:justify-end items-center gap-4">
                    <div className="text-xs text-slate-600">
                      Bill Total: <strong className="font-mono text-slate-900">₹{directBillTotals.net.toFixed(2)}</strong>
                    </div>
                    <button type="submit" disabled={submitting} className="px-6 py-2.5 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs font-bold shadow-sm disabled:opacity-50">
                      {submitting ? 'Posting Bill...' : 'Post Purchase Bill Voucher'}
                    </button>
                  </div>
                </div>
              </>
            )}
          </form>
        )}

        {/* --------------------------------------------------------------- */}
        {/* F8: SALES OUTWARD (TectumSME Reference 2-Column Layout)         */}
        {/* --------------------------------------------------------------- */}
        {activeMode === 'SALES_OUTWARD' && (
          <form
            ref={activeFormRef}
            data-tally-primary="true"
            onSubmit={handleSubmitSales}
            className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start"
          >
            {/* Main Editor Card */}
            <div className="lg:col-span-8 bg-white border border-[#d6e2f0] rounded-xl shadow-[0_2px_10px_rgba(15,37,68,0.03)] p-5 space-y-4">
              {/* Row 1: Party Ledger & Date */}
              <div className="grid grid-cols-1 sm:grid-cols-12 gap-4">
                <div className="sm:col-span-7">
                  <label className="block text-[12.5px] font-semibold text-[#0f2544] mb-1.5">
                    Party ledger <span className="text-rose-500">*</span>
                  </label>
                  <select
                    required
                    value={salesForm.customer_id}
                    onChange={(e) => setSalesForm({ ...salesForm, customer_id: e.target.value })}
                    className="w-full h-10 px-3 bg-white border border-[#cfddef] rounded-lg text-[13px] font-medium text-[#0f2544] focus:border-[#1d6ce0] focus:outline-none"
                  >
                    <option value="">Select Customer...</option>
                    {customerParties.map((c) => (
                      <option key={c.customer_id} value={c.customer_id}>
                        {c.party_name || c.trade_name}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="sm:col-span-5">
                  <label className="block text-[12.5px] font-semibold text-[#0f2544] mb-1.5">
                    Date <span className="text-rose-500">*</span>
                  </label>
                  <div className="relative flex items-center">
                    <Calendar className="w-4 h-4 text-slate-400 absolute left-3 pointer-events-none" />
                    <input
                      type="date"
                      required
                      value={salesForm.invoice_date}
                      onChange={(e) => setSalesForm({ ...salesForm, invoice_date: e.target.value })}
                      className="w-full h-10 pl-9 pr-3 bg-white border border-[#cfddef] rounded-lg text-[13px] font-medium text-[#0f2544] focus:border-[#1d6ce0] focus:outline-none"
                    />
                  </div>
                </div>
              </div>

              {/* Editable Item Grid */}
              <div className="border border-[#dce7f4] rounded-xl overflow-visible">
                <div className="overflow-x-auto overflow-y-visible">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="bg-[#eaf2fc] border-b border-[#d6e4f5] text-[12px] font-semibold text-[#233b5b]">
                        <th className="py-2.5 px-3 min-w-[230px]">Item</th>
                        <th className="py-2.5 px-2.5 w-20 text-right">Qty</th>
                        <th className="py-2.5 px-2.5 w-28 text-right">Rate</th>
                        <th className="py-2.5 px-2 w-18 text-right">Disc %</th>
                        <th className="py-2.5 px-2 w-18 text-right">GST %</th>
                        <th className="py-2.5 px-3 w-28 text-right">Amount</th>
                        <th className="py-2.5 px-2 w-10"></th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#edf3fa] text-[13px]">
                      {salesForm.items.map((row, idx) => {
                        const lineTaxable = round2(
                          (parseFloat(row.quantity) || 0) *
                            (parseFloat(row.unit_rate) || 0) *
                            (1 - (parseFloat(row.discount_percentage) || 0) / 100)
                        );
                        const lineTax = round2(lineTaxable * ((parseFloat(row.tax_rate) || 0) / 100));
                        const lineTotal = round2(lineTaxable + lineTax);
                        const isActiveRow = idx === activeSalesRowIdx;

                        return (
                          <tr
                            key={idx}
                            onClick={() => setActiveSalesRowIdx(idx)}
                            className={`transition ${isActiveRow ? 'bg-[#f8fbff]' : 'bg-white'}`}
                          >
                            <td className="p-2">
                              <SalesItemLookup
                                row={row}
                                productsList={productsList}
                                servicesList={servicesList}
                                isActiveRow={isActiveRow}
                                onFocusRow={() => setActiveSalesRowIdx(idx)}
                                inputRef={(el) => {
                                  salesItemInputRefs.current[idx] = el;
                                }}
                                onAfterSelectFocusQty={() => {
                                  const qtyEl = salesQtyInputRefs.current[idx];
                                  if (qtyEl) {
                                    qtyEl.focus();
                                    qtyEl.select?.();
                                  }
                                }}
                                onSelectItem={(opt) => {
                                  const next = [...salesForm.items];
                                  next[idx] = {
                                    ...next[idx],
                                    item_type: opt.item_type,
                                    product_id: opt.item_type === 'PRODUCT' ? opt.id : '',
                                    service_id: opt.item_type === 'SERVICE' ? opt.id : '',
                                    unit_rate: opt.rate,
                                    tax_rate: opt.gst,
                                    hsn_sac_code: opt.hsn,
                                    unit_of_measure: opt.uom
                                  };
                                  setSalesForm({ ...salesForm, items: next });
                                }}
                              />
                            </td>
                            <td className="p-2">
                              <input
                                ref={(el) => {
                                  salesQtyInputRefs.current[idx] = el;
                                }}
                                type="number"
                                min="0.01"
                                step="0.01"
                                required
                                value={row.quantity}
                                onFocus={() => setActiveSalesRowIdx(idx)}
                                onChange={(e) => {
                                  const n = [...salesForm.items];
                                  n[idx].quantity = e.target.value;
                                  setSalesForm({ ...salesForm, items: n });
                                }}
                                className="w-full h-9 px-2 bg-white border border-[#dbe6f3] rounded-lg text-right tabular-nums text-[13px] font-medium text-[#0f2544] focus:border-[#1d6ce0] focus:outline-none"
                              />
                            </td>
                            <td className="p-2">
                              <input
                                type="number"
                                min="0"
                                step="0.01"
                                value={row.unit_rate}
                                onFocus={() => setActiveSalesRowIdx(idx)}
                                onChange={(e) => {
                                  const n = [...salesForm.items];
                                  n[idx].unit_rate = e.target.value;
                                  setSalesForm({ ...salesForm, items: n });
                                }}
                                className="w-full h-9 px-2 bg-white border border-[#dbe6f3] rounded-lg text-right tabular-nums text-[13px] font-medium text-[#0f2544] focus:border-[#1d6ce0] focus:outline-none"
                              />
                            </td>
                            <td className="p-2">
                              <input
                                type="number"
                                min="0"
                                max="100"
                                step="0.01"
                                value={row.discount_percentage}
                                onFocus={() => setActiveSalesRowIdx(idx)}
                                onChange={(e) => {
                                  const n = [...salesForm.items];
                                  n[idx].discount_percentage = e.target.value;
                                  setSalesForm({ ...salesForm, items: n });
                                }}
                                className="w-full h-9 px-2 bg-white border border-[#dbe6f3] rounded-lg text-right tabular-nums text-[12.5px] text-[#0f2544] focus:border-[#1d6ce0] focus:outline-none"
                              />
                            </td>
                            <td className="p-2">
                              <input
                                type="number"
                                min="0"
                                step="0.01"
                                value={row.tax_rate}
                                onFocus={() => setActiveSalesRowIdx(idx)}
                                onChange={(e) => {
                                  const n = [...salesForm.items];
                                  n[idx].tax_rate = e.target.value;
                                  setSalesForm({ ...salesForm, items: n });
                                }}
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter' && idx === salesForm.items.length - 1) {
                                    e.preventDefault();
                                    e.stopPropagation();
                                    const nextIdx = salesForm.items.length;
                                    setSalesForm((prev) => ({
                                      ...prev,
                                      items: [
                                        ...prev.items,
                                        { item_type: 'PRODUCT', product_id: '', service_id: '', quantity: 1, unit_rate: 0, unit_of_measure: 'PCS', discount_percentage: 0, tax_rate: 18, hsn_sac_code: '' }
                                      ]
                                    }));
                                    setActiveSalesRowIdx(nextIdx);
                                    setTimeout(() => salesItemInputRefs.current[nextIdx]?.focus(), 20);
                                  }
                                }}
                                className="w-full h-9 px-2 bg-white border border-[#dbe6f3] rounded-lg text-right tabular-nums text-[12.5px] text-[#0f2544] focus:border-[#1d6ce0] focus:outline-none"
                              />
                            </td>
                            <td className="p-2 text-right font-semibold tabular-nums text-[#0f2544] whitespace-nowrap">
                              {formatINR(lineTotal)}
                            </td>
                            <td className="p-2 text-center">
                              {salesForm.items.length > 1 && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setSalesForm({
                                      ...salesForm,
                                      items: salesForm.items.filter((_, i) => i !== idx)
                                    })
                                  }
                                  className="p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-lg transition"
                                  title="Remove item row"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                <div className="px-3 py-2 bg-[#f8fbff] border-t border-[#edf3fa] flex flex-wrap items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      const nextIdx = salesForm.items.length;
                      setSalesForm({
                        ...salesForm,
                        items: [
                          ...salesForm.items,
                          { item_type: 'PRODUCT', product_id: '', service_id: '', quantity: 1, unit_rate: 0, unit_of_measure: 'PCS', discount_percentage: 0, tax_rate: 18, hsn_sac_code: '' }
                        ]
                      });
                      setActiveSalesRowIdx(nextIdx);
                      setTimeout(() => salesItemInputRefs.current[nextIdx]?.focus(), 20);
                    }}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-white border border-[#d6e2f0] hover:border-[#1d6ce0] text-[12px] font-semibold text-[#0b5ed7] transition"
                  >
                    <Plus className="w-3.5 h-3.5" /> Add item row
                  </button>
                  <span className="text-[11px] text-slate-500">
                    GST is posted separately to Duties &amp; Taxes Liability
                  </span>
                </div>
              </div>

              {/* Additional Supported Sales Fields: Due Date, Freight, Other, Immediate Collection, Narration */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-1">
                <div>
                  <label className="block text-[11.5px] font-semibold text-[#334e6f] mb-1">Due date</label>
                  <input
                    type="date"
                    value={salesForm.due_date}
                    onChange={(e) => setSalesForm({ ...salesForm, due_date: e.target.value })}
                    className="w-full h-9 px-2.5 bg-[#f8fbff] border border-[#d6e2f0] rounded-lg text-xs text-[#0f2544] focus:bg-white focus:border-[#1d6ce0] focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-[11.5px] font-semibold text-[#334e6f] mb-1">Freight charges (₹)</label>
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    value={salesForm.freight_charges}
                    onChange={(e) => setSalesForm({ ...salesForm, freight_charges: e.target.value })}
                    className="w-full h-9 px-2.5 bg-[#f8fbff] border border-[#d6e2f0] rounded-lg text-xs text-right tabular-nums text-[#0f2544] focus:bg-white focus:border-[#1d6ce0] focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-[11.5px] font-semibold text-[#334e6f] mb-1">Other charges (₹)</label>
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    value={salesForm.other_charges}
                    onChange={(e) => setSalesForm({ ...salesForm, other_charges: e.target.value })}
                    className="w-full h-9 px-2.5 bg-[#f8fbff] border border-[#d6e2f0] rounded-lg text-xs text-right tabular-nums text-[#0f2544] focus:bg-white focus:border-[#1d6ce0] focus:outline-none"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-center">
                <div className="sm:col-span-7">
                  <label className="block text-[11.5px] font-semibold text-[#334e6f] mb-1">Narration</label>
                  <input
                    type="text"
                    value={salesForm.narration || ''}
                    onChange={(e) => setSalesForm({ ...salesForm, narration: e.target.value })}
                    placeholder="Being goods / services sold to customer..."
                    className="w-full h-9 px-3 bg-[#f8fbff] border border-[#d6e2f0] rounded-lg text-xs text-[#0f2544] focus:bg-white focus:border-[#1d6ce0] focus:outline-none"
                  />
                </div>
                <div className="sm:col-span-5 sm:pt-5">
                  <label className="flex items-center gap-2 bg-[#f0f7ff] border border-[#bfd7f2] px-3 h-9 rounded-lg text-xs font-semibold text-[#0b5ed7] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={salesForm.collect_immediately}
                      onChange={(e) => setSalesForm({ ...salesForm, collect_immediately: e.target.checked })}
                      className="rounded accent-[#1d6ce0]"
                    />
                    <span className="truncate">Collect payment immediately</span>
                  </label>
                </div>
              </div>

              {salesForm.collect_immediately && (
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 p-3.5 bg-[#f0f7ff] border border-[#bfd7f2] rounded-xl">
                  <div>
                    <label className="block text-[11.5px] font-semibold text-[#334e6f] mb-1">Deposit Mode</label>
                    <select
                      value={salesForm.payment_mode}
                      onChange={(e) =>
                        setSalesForm({
                          ...salesForm,
                          payment_mode: e.target.value,
                          instrument_type: e.target.value === 'CASH' ? 'CASH' : 'NEFT'
                        })
                      }
                      className="w-full h-9 px-2.5 bg-white border border-[#cfddef] rounded-lg text-xs"
                    >
                      <option value="BANK">Bank Account</option>
                      <option value="CASH">Cash in Hand</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-[11.5px] font-semibold text-[#334e6f] mb-1">
                      {salesForm.payment_mode === 'BANK' ? 'Bank Account *' : 'Cash Ledger *'}
                    </label>
                    {salesForm.payment_mode === 'BANK' ? (
                      <select
                        value={salesForm.bank_account_id}
                        onChange={(e) => setSalesForm({ ...salesForm, bank_account_id: e.target.value })}
                        className="w-full h-9 px-2.5 bg-white border border-[#cfddef] rounded-lg text-xs"
                      >
                        {bankAccounts.map((b) => (
                          <option key={b.bank_account_id} value={b.bank_account_id}>
                            {b.bank_name} - {b.account_number}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <select
                        value={salesForm.payment_ledger_id}
                        onChange={(e) => setSalesForm({ ...salesForm, payment_ledger_id: e.target.value })}
                        className="w-full h-9 px-2.5 bg-white border border-[#cfddef] rounded-lg text-xs"
                      >
                        {cashLedgers.map((c) => (
                          <option key={c.ledger_id} value={c.ledger_id}>
                            {c.ledger_name}
                          </option>
                        ))}
                      </select>
                    )}
                  </div>
                  <div>
                    <label className="block text-[11.5px] font-semibold text-[#334e6f] mb-1">Ref / UTR Number</label>
                    <input
                      type="text"
                      value={salesForm.instrument_reference_number}
                      onChange={(e) => setSalesForm({ ...salesForm, instrument_reference_number: e.target.value })}
                      placeholder="Optional"
                      className="w-full h-9 px-2.5 bg-white border border-[#cfddef] rounded-lg text-xs font-mono"
                    />
                  </div>
                </div>
              )}

              {/* Bottom Controls + Keyboard Hints */}
              <div className="pt-3 border-t border-[#edf3fa] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-3 text-[12px] text-slate-500">
                  <span className="inline-flex items-center gap-1.5">
                    <kbd className="px-1.5 py-0.5 rounded bg-[#f8fbff] border border-[#d6e2f0] text-[#0f2544] font-mono text-[11px] font-semibold">Tab</kbd>
                    Next field
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <kbd className="px-1.5 py-0.5 rounded bg-[#f8fbff] border border-[#d6e2f0] text-[#0f2544] font-mono text-[11px] font-semibold">Enter</kbd>
                    Pick item / Next
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <kbd className="px-1.5 py-0.5 rounded bg-[#f8fbff] border border-[#d6e2f0] text-[#0f2544] font-mono text-[11px] font-semibold">Esc</kbd>
                    Close picker
                  </span>
                </div>

                <div className="flex items-center gap-2.5 justify-end">
                  <button
                    type="button"
                    onClick={handleDiscardSales}
                    disabled={submitting}
                    className="h-9 px-4 bg-white border border-[#cfddef] hover:bg-[#f4f9ff] text-[#0f2544] rounded-lg text-[13px] font-semibold transition disabled:opacity-50"
                  >
                    Discard
                  </button>
                  <button
                    type="submit"
                    disabled={submitting}
                    className="h-9 px-4 bg-[#1d6ce0] hover:bg-[#1458c2] text-white rounded-lg text-[13px] font-semibold inline-flex items-center gap-2 shadow-xs transition disabled:opacity-50"
                  >
                    <span>
                      {submitting
                        ? 'Saving voucher…'
                        : salesForm.collect_immediately
                        ? 'Save & collect'
                        : 'Save voucher'}
                    </span>
                    <kbd className="px-1.5 py-0.5 rounded bg-white/20 text-white font-mono text-[11px] font-semibold">
                      Ctrl S
                    </kbd>
                  </button>
                </div>
              </div>
            </div>

            {/* Right Column: Voucher Summary */}
            <div className="lg:col-span-4 bg-white border border-[#d6e2f0] rounded-xl shadow-[0_2px_10px_rgba(15,37,68,0.03)] p-5 space-y-4">
              <h2 className="text-[16px] font-bold text-[#0f2544]">Voucher summary</h2>

              <div className="space-y-2.5 text-[13px] pb-3.5 border-b border-[#edf3fa]">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[#5e7491]">Voucher type</span>
                  <span className="font-medium text-[#0f2544]">Sales voucher</span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[#5e7491]">Branch</span>
                  <span className="font-medium text-[#0f2544] truncate max-w-[180px]">{activeBranchLabel}</span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[#5e7491]">Party ledger</span>
                  <span className="font-medium text-[#0f2544] truncate max-w-[180px]">
                    {selectedSalesPartyName || '—'}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[#5e7491]">Date</span>
                  <span className="font-medium text-[#0f2544] tabular-nums">
                    {formatDisplayDate(salesForm.invoice_date)}
                  </span>
                </div>
              </div>

              <div className="space-y-2 text-[13px]">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[#5e7491]">Subtotal (Ex-tax)</span>
                  <span className="font-medium text-[#0f2544] tabular-nums">
                    {formatINR(salesTotals.taxable)}
                  </span>
                </div>
                {(salesTotals.freight > 0 || salesTotals.other > 0) && (
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[#5e7491]">Freight &amp; other</span>
                    <span className="font-medium text-[#0f2544] tabular-nums">
                      {formatINR(round2(salesTotals.freight + salesTotals.other))}
                    </span>
                  </div>
                )}
                {salesTotals.isIntra ? (
                  <>
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[#5e7491]">CGST</span>
                      <span className="font-medium text-[#0f2544] tabular-nums">{formatINR(salesTotals.cgst)}</span>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[#5e7491]">SGST</span>
                      <span className="font-medium text-[#0f2544] tabular-nums">{formatINR(salesTotals.sgst)}</span>
                    </div>
                  </>
                ) : (
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[#5e7491]">IGST</span>
                    <span className="font-medium text-[#0f2544] tabular-nums">{formatINR(salesTotals.igst)}</span>
                  </div>
                )}
                {Math.abs(salesTotals.roundOff) >= 0.005 && (
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[#5e7491]">Round off</span>
                    <span className="font-medium text-[#0f2544] tabular-nums">{formatINR(salesTotals.roundOff)}</span>
                  </div>
                )}
              </div>

              <div className="bg-[#dfeeff] rounded-lg px-3.5 py-2.5 flex items-center justify-between">
                <span className="text-[14px] font-bold text-[#0f2544]">Total</span>
                <span className="text-[16px] font-bold text-[#0f2544] tabular-nums">
                  {formatINR(salesTotals.net)}
                </span>
              </div>
            </div>
          </form>
        )}

        {/* --------------------------------------------------------------- */}
        {/* F6: RECEIPT (MONEY COLLECTION)                                  */}
        {/* --------------------------------------------------------------- */}
        {activeMode === 'RECEIPT' && (
          <form ref={activeFormRef} data-tally-primary="true" onSubmit={handleSubmitReceipt} className="p-6 space-y-5">
            <div className="border-b border-slate-100 pb-4">
              <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
                <DollarSign className="w-5 h-5 text-emerald-600" />
                Receipt Voucher — Customer Collection (F6)
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Collect customer payments. Automatically splits ex-tax Sales Income (Profit) from Output GST Tax Liability.
              </p>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
              <div className="space-y-4">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Customer *</label>
                  <select
                    required
                    value={receiptForm.customer_id}
                    onChange={(e) => setReceiptForm({ ...receiptForm, customer_id: e.target.value, selected_invoice_id: '' })}
                    className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs"
                  >
                    <option value="">Select Customer...</option>
                    {customerParties.map(c => (
                      <option key={c.customer_id} value={c.customer_id}>{c.party_name || c.trade_name}</option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Amount Collected (₹) *</label>
                  <input
                    type="number" min="0.01" step="0.01" required
                    value={receiptForm.amount}
                    onChange={(e) => setReceiptForm({ ...receiptForm, amount: e.target.value })}
                    placeholder="0.00"
                    className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-sm font-bold font-mono"
                  />
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <button type="button" onClick={() => setReceiptForm({ ...receiptForm, payment_mode: 'BANK', instrument_type: 'NEFT' })} className={`py-2 rounded-xl text-xs font-semibold border ${receiptForm.payment_mode === 'BANK' ? 'bg-indigo-50 border-indigo-300 text-indigo-700' : 'bg-slate-50 border-slate-200 text-slate-600'}`}>
                    Bank Account
                  </button>
                  <button type="button" onClick={() => setReceiptForm({ ...receiptForm, payment_mode: 'CASH', instrument_type: 'CASH' })} className={`py-2 rounded-xl text-xs font-semibold border ${receiptForm.payment_mode === 'CASH' ? 'bg-emerald-50 border-emerald-300 text-emerald-700' : 'bg-slate-50 border-slate-200 text-slate-600'}`}>
                    Cash in Hand
                  </button>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    {receiptForm.payment_mode === 'BANK' ? 'Deposit Bank Account *' : 'Cash Ledger *'}
                  </label>
                  {receiptForm.payment_mode === 'BANK' ? (
                    <select value={receiptForm.bank_account_id} onChange={(e) => setReceiptForm({ ...receiptForm, bank_account_id: e.target.value })} className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs">
                      {bankAccounts.map(b => <option key={b.bank_account_id} value={b.bank_account_id}>{b.bank_name} - {b.account_number}</option>)}
                    </select>
                  ) : (
                    <select value={receiptForm.payment_ledger_id} onChange={(e) => setReceiptForm({ ...receiptForm, payment_ledger_id: e.target.value })} className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs">
                      {cashLedgers.map(c => <option key={c.ledger_id} value={c.ledger_id}>{c.ledger_name}</option>)}
                    </select>
                  )}
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">Date</label>
                    <input type="date" value={receiptForm.settlement_date} onChange={(e) => setReceiptForm({ ...receiptForm, settlement_date: e.target.value })} className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs" />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">Ref / UTR</label>
                    <input type="text" value={receiptForm.instrument_reference_number} onChange={(e) => setReceiptForm({ ...receiptForm, instrument_reference_number: e.target.value })} placeholder="UTR / Chq" className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-mono" />
                  </div>
                </div>
                <NarrationField
                  value={receiptForm.narration}
                  onChange={(val) => setReceiptForm({ ...receiptForm, narration: val })}
                  placeholder="Being payment received from customer..."
                />
              </div>

              <div className="lg:col-span-2 space-y-4">
                <div className="border border-slate-200 rounded-xl overflow-hidden">
                  <div className="bg-slate-50 px-4 py-2.5 border-b border-slate-200 text-xs font-bold text-slate-700">
                    Pending Invoices (Select Bill to Settle)
                  </div>
                  {unpaidSalesInvoices.length === 0 ? (
                    <div className="p-8 text-center text-xs text-slate-400">
                      {receiptForm.customer_id ? 'No pending unpaid invoices for this customer.' : 'Select a customer to view pending invoices.'}
                    </div>
                  ) : (
                    <table className="w-full text-xs text-left">
                      <thead className="bg-slate-50/70 text-slate-500 border-b border-slate-200">
                        <tr>
                          <th className="p-2.5 w-8">Pay</th>
                          <th className="p-2.5">Invoice #</th>
                          <th className="p-2.5 text-right">Taxable</th>
                          <th className="p-2.5 text-right">Total</th>
                          <th className="p-2.5 text-right">Due</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {unpaidSalesInvoices.map(inv => {
                          const isSel = String(receiptForm.selected_invoice_id) === String(inv.sales_invoice_id);
                          return (
                            <tr key={inv.sales_invoice_id} className={isSel ? 'bg-emerald-50/50' : ''}>
                              <td className="p-2.5">
                                <input
                                  type="radio"
                                  name="tally-receipt-inv"
                                  checked={isSel}
                                  onChange={() => setReceiptForm({
                                    ...receiptForm,
                                    selected_invoice_id: String(inv.sales_invoice_id),
                                    amount: receiptForm.amount || String(parseFloat(inv.outstanding_amount || 0))
                                  })}
                                  className="accent-emerald-600"
                                />
                              </td>
                              <td className="p-2.5 font-mono font-bold text-slate-800">{inv.invoice_number}</td>
                              <td className="p-2.5 text-right font-mono">₹{parseFloat(inv.total_taxable_amount || 0).toFixed(2)}</td>
                              <td className="p-2.5 text-right font-mono">₹{parseFloat(inv.net_total_amount || 0).toFixed(2)}</td>
                              <td className="p-2.5 text-right font-mono font-bold text-amber-600">₹{parseFloat(inv.outstanding_amount || 0).toFixed(2)}</td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  )}
                </div>

                <div className="bg-indigo-50/60 p-4 rounded-xl border border-indigo-100 text-xs font-mono space-y-1">
                  <div className="font-bold text-indigo-900">Double-Entry Preview (Tax Excluded from Profit):</div>
                  <div>DR Bank/Cash: ₹{receiptPreview.total.toFixed(2)}</div>
                  <div className="text-emerald-700 font-bold">CR General Sales Account (Ex-Tax Income/Profit): ₹{receiptPreview.salesRevenue.toFixed(2)}</div>
                  {receiptPreview.totalTax > 0 && (
                    <div className="text-amber-700 font-semibold">
                      CR Output GST Liability (Excluded from Profit): ₹{receiptPreview.totalTax.toFixed(2)}
                      {' '}(CGST ₹{receiptPreview.cgst.toFixed(2)} + SGST ₹{receiptPreview.sgst.toFixed(2)} + IGST ₹{receiptPreview.igst.toFixed(2)})
                    </div>
                  )}
                </div>

                <div className="flex justify-end">
                  <button type="submit" disabled={submitting} className="px-6 py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold shadow-sm disabled:opacity-50">
                    {submitting ? 'Posting Receipt...' : 'Post Receipt Voucher'}
                  </button>
                </div>
              </div>
            </div>
          </form>
        )}

        {/* --------------------------------------------------------------- */}
        {/* F5: PAYMENT (TectumSME Reference 2-Column Layout)               */}
        {/* --------------------------------------------------------------- */}
        {activeMode === 'PAYMENT' && (
          <div className="space-y-4">
            <form
              ref={activeFormRef}
              data-tally-primary="true"
              onSubmit={handleSubmitPayment}
              className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start"
            >
              {/* Left Main Editor Card */}
              <div className="lg:col-span-8 bg-white border border-[#d6e2f0] rounded-xl shadow-[0_2px_10px_rgba(15,37,68,0.03)] p-5 space-y-4">
                {/* Payment Account & Date */}
                <div className="grid grid-cols-1 sm:grid-cols-12 gap-4">
                  <div className="sm:col-span-7">
                    <label className="block text-[12.5px] font-semibold text-[#0f2544] mb-1.5">
                      Payment account <span className="text-rose-500">*</span>
                    </label>
                    <select
                      value={
                        paymentForm.payment_mode === 'BANK'
                          ? `BANK:${paymentForm.bank_account_id}`
                          : `CASH:${paymentForm.payment_ledger_id}`
                      }
                      onChange={(e) => {
                        const [modePart, idPart] = String(e.target.value).split(':');
                        if (modePart === 'CASH') {
                          setPaymentForm({
                            ...paymentForm,
                            payment_mode: 'CASH',
                            instrument_type: 'CASH',
                            payment_ledger_id: idPart || ''
                          });
                        } else {
                          setPaymentForm({
                            ...paymentForm,
                            payment_mode: 'BANK',
                            instrument_type: paymentForm.instrument_type === 'CASH' ? 'NEFT' : paymentForm.instrument_type,
                            bank_account_id: idPart || ''
                          });
                        }
                      }}
                      className="w-full h-10 px-3 bg-white border border-[#cfddef] rounded-lg text-[13px] font-medium text-[#0f2544] focus:border-[#1d6ce0] focus:outline-none"
                    >
                      {bankAccounts.length > 0 ? (
                        <optgroup label="Bank Accounts">
                          {bankAccounts.map((b) => (
                            <option key={`bank-${b.bank_account_id}`} value={`BANK:${b.bank_account_id}`}>
                              {b.bank_name}{b.account_number ? ` · ${b.account_number}` : ''} (Bal: {formatINR(b.current_balance || 0)})
                            </option>
                          ))}
                        </optgroup>
                      ) : (
                        <option value="BANK:">Bank Account</option>
                      )}
                      {cashLedgers.length > 0 ? (
                        <optgroup label="Cash in Hand">
                          {cashLedgers.map((c) => (
                            <option key={`cash-${c.ledger_id}`} value={`CASH:${c.ledger_id}`}>
                              {c.ledger_name} (Bal: {formatINR(c.current_balance || 0)})
                            </option>
                          ))}
                        </optgroup>
                      ) : (
                        <option value="CASH:">Cash in Hand</option>
                      )}
                    </select>
                  </div>

                  <div className="sm:col-span-5">
                    <label className="block text-[12.5px] font-semibold text-[#0f2544] mb-1.5">
                      Date <span className="text-rose-500">*</span>
                    </label>
                    <div className="relative flex items-center">
                      <Calendar className="w-4 h-4 text-slate-400 absolute left-3 pointer-events-none" />
                      <input
                        type="date"
                        required
                        value={paymentForm.payment_date}
                        onChange={(e) => setPaymentForm({ ...paymentForm, payment_date: e.target.value })}
                        className="w-full h-10 pl-9 pr-3 bg-white border border-[#cfddef] rounded-lg text-[13px] font-medium text-[#0f2544] focus:border-[#1d6ce0] focus:outline-none"
                      />
                    </div>
                  </div>
                </div>

                {/* Particulars Debit / Credit Table */}
                <div className="border border-[#dce7f4] rounded-xl overflow-hidden">
                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse">
                      <thead>
                        <tr className="bg-[#eaf2fc] border-b border-[#d6e4f5] text-[12px] font-semibold text-[#233b5b]">
                          <th className="py-2.5 px-3.5">Particulars</th>
                          <th className="py-2.5 px-3.5 w-36 text-right">Debit ₹</th>
                          <th className="py-2.5 px-3.5 w-36 text-right">Credit ₹</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#edf3fa] text-[13px]">
                        {/* Row 1: Supplier Debit Ledger */}
                        <tr
                          onClick={() => setActivePaymentRowIdx(0)}
                          className={activePaymentRowIdx === 0 ? 'tectum-row-selected' : 'bg-white'}
                        >
                          <td className="p-2.5 pl-3.5">
                            <select
                              required
                              value={paymentForm.vendor_id}
                              onFocus={() => setActivePaymentRowIdx(0)}
                              onChange={(e) =>
                                setPaymentForm({
                                  ...paymentForm,
                                  vendor_id: e.target.value,
                                  selected_bill_id: ''
                                })
                              }
                              className="w-full h-9 px-2.5 bg-white/90 border border-[#cfddef] rounded-lg text-[13px] font-medium text-[#0f2544] focus:border-[#1d6ce0] focus:outline-none"
                            >
                              <option value="">Select Supplier / Party ledger...</option>
                              {supplierParties.map((s) => (
                                <option
                                  key={s.party_id}
                                  value={s.vendor_profile_id || s.existing_vendor_id || s.party_id}
                                >
                                  {s.party_name}
                                </option>
                              ))}
                            </select>
                          </td>
                          <td className="p-2.5">
                            <input
                              type="number"
                              min="0.01"
                              step="0.01"
                              required
                              value={paymentForm.amount}
                              onFocus={() => setActivePaymentRowIdx(0)}
                              onChange={(e) => setPaymentForm({ ...paymentForm, amount: e.target.value })}
                              placeholder="0.00"
                              className="w-full h-9 px-2.5 bg-white border border-[#cfddef] rounded-lg text-right tabular-nums text-[13px] font-semibold text-[#0f2544] focus:border-[#1d6ce0] focus:outline-none"
                            />
                          </td>
                          <td className="p-2.5 pr-3.5 text-right text-slate-400 tabular-nums">—</td>
                        </tr>

                        {/* Row 2: Derived Balancing Bank / Cash Credit Entry */}
                        <tr
                          onClick={() => setActivePaymentRowIdx(1)}
                          className={activePaymentRowIdx === 1 ? 'tectum-row-selected' : 'bg-white'}
                        >
                          <td className="py-3 px-3.5">
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-medium text-[#0f2544]">{selectedPaymentAccountLabel}</span>
                              <span className="px-2 py-0.5 rounded bg-[#f0f7ff] border border-[#bfd7f2] text-[#0b5ed7] text-[10.5px] font-semibold shrink-0">
                                Auto-derived
                              </span>
                            </div>
                          </td>
                          <td className="py-3 px-3.5 text-right text-slate-400 tabular-nums">—</td>
                          <td className="py-3 px-3.5 text-right font-medium text-[#0f2544] tabular-nums">
                            {formatAmount(paymentAmountNum, { dashIfZero: true })}
                          </td>
                        </tr>
                      </tbody>
                      <tfoot>
                        <tr className="bg-[#f4f8fd] border-t border-[#d6e4f5] font-bold text-[#0f2544] text-[13px]">
                          <td className="py-2.5 px-3.5">Total</td>
                          <td className="py-2.5 px-3.5 text-right tabular-nums">
                            {formatAmount(paymentAmountNum)}
                          </td>
                          <td className="py-2.5 px-3.5 text-right tabular-nums">
                            {formatAmount(paymentAmountNum)}
                          </td>
                        </tr>
                      </tfoot>
                    </table>
                  </div>
                </div>

                {/* Instrument Type & UTR Reference + Optional Pending Bill Allocation */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[11.5px] font-semibold text-[#334e6f] mb-1">
                      Instrument / Mode
                    </label>
                    <select
                      value={paymentForm.instrument_type}
                      onChange={(e) => setPaymentForm({ ...paymentForm, instrument_type: e.target.value })}
                      className="w-full h-9 px-2.5 bg-[#f8fbff] border border-[#d6e2f0] rounded-lg text-xs font-medium text-[#0f2544]"
                    >
                      {paymentForm.payment_mode === 'CASH' ? (
                        <option value="CASH">CASH</option>
                      ) : (
                        <>
                          <option value="NEFT">NEFT</option>
                          <option value="RTGS">RTGS</option>
                          <option value="IMPS">IMPS</option>
                          <option value="UPI">UPI</option>
                          <option value="CHEQUE">CHEQUE</option>
                        </>
                      )}
                    </select>
                  </div>
                  <div>
                    <label className="block text-[11.5px] font-semibold text-[#334e6f] mb-1">
                      UTR / Reference #
                    </label>
                    <input
                      type="text"
                      value={paymentForm.instrument_reference_number}
                      onChange={(e) =>
                        setPaymentForm({ ...paymentForm, instrument_reference_number: e.target.value })
                      }
                      placeholder="UTR / Cheque / Ref #"
                      className="w-full h-9 px-2.5 bg-[#f8fbff] border border-[#d6e2f0] rounded-lg text-xs font-mono text-[#0f2544] focus:bg-white focus:border-[#1d6ce0] focus:outline-none"
                    />
                  </div>
                </div>

                {unpaidPurchaseBills.length > 0 && (
                  <div className="border border-[#dce7f4] rounded-xl overflow-hidden">
                    <div className="bg-[#f4f8fd] px-3.5 py-2 border-b border-[#dce7f4] flex items-center justify-between text-xs font-semibold text-[#233b5b]">
                      <span>Settle Outstanding Supplier Bills (Auto FIFO if none selected)</span>
                      {paymentForm.selected_bill_id && (
                        <button
                          type="button"
                          onClick={() => setPaymentForm({ ...paymentForm, selected_bill_id: '' })}
                          className="text-[11px] text-[#0b5ed7] hover:underline"
                        >
                          Clear bill pick
                        </button>
                      )}
                    </div>
                    <div className="max-h-40 overflow-y-auto">
                      <table className="w-full text-xs text-left">
                        <thead className="bg-[#f8fbff] text-slate-500 border-b border-[#edf3fa]">
                          <tr>
                            <th className="py-2 px-3 w-8">Pick</th>
                            <th className="py-2 px-3">Bill #</th>
                            <th className="py-2 px-3 text-right">Bill Total</th>
                            <th className="py-2 px-3 text-right">Due</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[#edf3fa]">
                          {unpaidPurchaseBills.map((b) => {
                            const isSel = String(paymentForm.selected_bill_id) === String(b.purchase_invoice_id);
                            return (
                              <tr key={b.purchase_invoice_id} className={isSel ? 'bg-[#e8f2ff]' : 'bg-white'}>
                                <td className="py-2 px-3">
                                  <input
                                    type="radio"
                                    name="tally-pay-bill"
                                    checked={isSel}
                                    onChange={() =>
                                      setPaymentForm({
                                        ...paymentForm,
                                        selected_bill_id: String(b.purchase_invoice_id),
                                        amount: paymentForm.amount || String(parseFloat(b.outstanding_amount || 0))
                                      })
                                    }
                                    className="accent-[#1d6ce0]"
                                  />
                                </td>
                                <td className="py-2 px-3 font-mono font-semibold text-[#0f2544]">
                                  {b.supplier_invoice_number}
                                </td>
                                <td className="py-2 px-3 text-right tabular-nums">
                                  {formatINR(b.net_total_amount || 0)}
                                </td>
                                <td className="py-2 px-3 text-right tabular-nums font-semibold text-rose-600">
                                  {formatINR(b.outstanding_amount || 0)}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}

                {/* Narration */}
                <div>
                  <label className="block text-[12.5px] font-semibold text-[#0f2544] mb-1.5">Narration</label>
                  <textarea
                    rows={2}
                    value={paymentForm.narration}
                    onChange={(e) => setPaymentForm({ ...paymentForm, narration: e.target.value })}
                    placeholder="Being payment made against supplier bill..."
                    className="w-full px-3 py-2 bg-white border border-[#cfddef] rounded-lg text-[13px] text-[#0f2544] focus:border-[#1d6ce0] focus:outline-none resize-none"
                  />
                </div>

                {/* Bottom Controls + Keyboard Hints */}
                <div className="pt-3 border-t border-[#edf3fa] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-3 text-[12px] text-slate-500">
                    <span className="inline-flex items-center gap-1.5">
                      <kbd className="px-1.5 py-0.5 rounded bg-[#f8fbff] border border-[#d6e2f0] text-[#0f2544] font-mono text-[11px] font-semibold">Tab</kbd>
                      Next field
                    </span>
                    <span className="inline-flex items-center gap-1.5">
                      <kbd className="px-1.5 py-0.5 rounded bg-[#f8fbff] border border-[#d6e2f0] text-[#0f2544] font-mono text-[11px] font-semibold">Enter</kbd>
                      Next / Pick
                    </span>
                    <span className="inline-flex items-center gap-1.5">
                      <kbd className="px-1.5 py-0.5 rounded bg-[#f8fbff] border border-[#d6e2f0] text-[#0f2544] font-mono text-[11px] font-semibold">Esc</kbd>
                      Clear / Back
                    </span>
                  </div>

                  <div className="flex items-center gap-2.5 justify-end">
                    <button
                      type="button"
                      onClick={handleDiscardPayment}
                      disabled={submitting}
                      className="h-9 px-4 bg-white border border-[#cfddef] hover:bg-[#f4f9ff] text-[#0f2544] rounded-lg text-[13px] font-semibold transition disabled:opacity-50"
                    >
                      Discard
                    </button>
                    <button
                      type="submit"
                      disabled={submitting}
                      className="h-9 px-4 bg-[#1d6ce0] hover:bg-[#1458c2] text-white rounded-lg text-[13px] font-semibold inline-flex items-center gap-2 shadow-xs transition disabled:opacity-50"
                    >
                      <span>{submitting ? 'Saving voucher…' : 'Save voucher'}</span>
                      <kbd className="px-1.5 py-0.5 rounded bg-white/20 text-white font-mono text-[11px] font-semibold">
                        Ctrl S
                      </kbd>
                    </button>
                  </div>
                </div>
              </div>

              {/* Right Column: Voucher Summary */}
              <div className="lg:col-span-4 bg-white border border-[#d6e2f0] rounded-xl shadow-[0_2px_10px_rgba(15,37,68,0.03)] p-5 space-y-4">
                <h2 className="text-[16px] font-bold text-[#0f2544]">Voucher summary</h2>

                <div className="space-y-2.5 text-[13px] pb-3.5 border-b border-[#edf3fa]">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[#5e7491]">
                      {paymentForm.payment_mode === 'CASH' ? 'Cash payment' : 'Bank payment'}
                    </span>
                    <span className="font-semibold text-[#0f2544] tabular-nums">
                      {formatINR(paymentAmountNum)}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[#5e7491]">Payment account</span>
                    <span className="font-medium text-[#0f2544] truncate max-w-[180px]">
                      {selectedPaymentAccountLabel}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[#5e7491]">Supplier ledger</span>
                    <span className="font-medium text-[#0f2544] truncate max-w-[180px]">
                      {selectedPaymentVendorName || '—'}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[#5e7491]">Date</span>
                    <span className="font-medium text-[#0f2544] tabular-nums">
                      {formatDisplayDate(paymentForm.payment_date)}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[#5e7491]">Debit total</span>
                    <span className="font-medium text-[#0f2544] tabular-nums">
                      {formatINR(paymentAmountNum)}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[#5e7491]">Credit total</span>
                    <span className="font-medium text-[#0f2544] tabular-nums">
                      {formatINR(paymentAmountNum)}
                    </span>
                  </div>
                </div>

                <div className="bg-[#dfeeff] rounded-lg px-3.5 py-2.5 flex items-center justify-between">
                  <span className="text-[14px] font-bold text-[#0f2544]">Difference</span>
                  <span className="text-[16px] font-bold text-[#0f2544] tabular-nums">
                    {formatINR(0)}
                  </span>
                </div>
              </div>
            </form>

            <TectumFooter
              hints={[
                { keys: ['Ctrl+S'], label: 'Save voucher' },
                { keys: ['F8'], label: 'Sales' },
                { keys: ['F9'], label: 'Purchase' },
                { keys: ['Esc'], label: 'Back to Gateway' }
              ]}
              rightContent={
                <button
                  type="button"
                  onClick={() => navigate(homePath)}
                  className="text-xs font-semibold text-[#0b5ed7] hover:underline"
                >
                  Back to Gateway
                </button>
              }
            />
          </div>
        )}

        {/* --------------------------------------------------------------- */}
        {/* Alt+F7: STOCK INWARD / OUTWARD & MANUFACTURING JOURNAL         */}
        {/* --------------------------------------------------------------- */}
        {activeMode === 'STOCK_MOVEMENT' && (
          <form ref={activeFormRef} data-tally-primary="true" onSubmit={handleSubmitStock} className="p-6 space-y-5">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-100 pb-4">
              <div>
                <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
                  <Boxes className="w-5 h-5 text-purple-600" />
                  Stock Inward / Outward &amp; Manufacturing Journal (Alt+F7)
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Move stock in or out of warehouse bins, or convert Raw Materials into Finished Goods.
                </p>
              </div>
              <div className="flex p-1 bg-slate-100 rounded-xl border border-slate-200 text-xs">
                <button type="button" onClick={() => setStockSubMode('STOCK_IN')} className={`px-3 py-1.5 rounded-lg font-semibold ${stockSubMode === 'STOCK_IN' ? 'bg-white text-emerald-700 shadow-xs' : 'text-slate-600'}`}>
                  Stock Inward
                </button>
                <button type="button" onClick={() => setStockSubMode('STOCK_OUT')} className={`px-3 py-1.5 rounded-lg font-semibold ${stockSubMode === 'STOCK_OUT' ? 'bg-white text-rose-700 shadow-xs' : 'text-slate-600'}`}>
                  Stock Outward / Issue
                </button>
                <button type="button" onClick={() => setStockSubMode('MFG_JOURNAL')} className={`px-3 py-1.5 rounded-lg font-semibold ${stockSubMode === 'MFG_JOURNAL' ? 'bg-white text-purple-700 shadow-xs' : 'text-slate-600'}`}>
                  Mfg Stock Conversion
                </button>
              </div>
            </div>

            {stockSubMode === 'MFG_JOURNAL' ? (
              <div className="space-y-4">
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                  <div className="border border-slate-200 rounded-xl p-4 space-y-3">
                    <div className="text-xs font-bold text-rose-700 uppercase">Source / Consumption (Outward Raw Materials)</div>
                    {mfgJournalForm.source_items.map((it, idx) => (
                      <div key={idx} className="grid grid-cols-3 gap-2">
                        <select
                          value={it.raw_material_id}
                          onChange={(e) => {
                            const mat = rawMaterialsList.find(m => String(m.material_id) === String(e.target.value));
                            const next = [...mfgJournalForm.source_items];
                            next[idx] = { ...next[idx], raw_material_id: e.target.value, unit_cost: parseFloat(mat?.unit_price || 0) };
                            setMfgJournalForm({ ...mfgJournalForm, source_items: next });
                          }}
                          className="col-span-1 px-2 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-xs"
                        >
                          <option value="">Material...</option>
                          {rawMaterialsList.map(m => <option key={m.material_id} value={m.material_id}>{m.material_name}</option>)}
                        </select>
                        <input type="number" min="0.01" step="0.01" placeholder="Qty" value={it.quantity} onChange={(e) => { const n = [...mfgJournalForm.source_items]; n[idx].quantity = e.target.value; setMfgJournalForm({ ...mfgJournalForm, source_items: n }); }} className="px-2 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-xs font-mono text-right" />
                        <input type="number" min="0" step="0.01" placeholder="Unit Cost" value={it.unit_cost} onChange={(e) => { const n = [...mfgJournalForm.source_items]; n[idx].unit_cost = e.target.value; setMfgJournalForm({ ...mfgJournalForm, source_items: n }); }} className="px-2 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-xs font-mono text-right" />
                      </div>
                    ))}
                  </div>
                  <div className="border border-slate-200 rounded-xl p-4 space-y-3">
                    <div className="text-xs font-bold text-emerald-700 uppercase">Destination / Production (Inward Finished Goods)</div>
                    {mfgJournalForm.destination_items.map((it, idx) => (
                      <div key={idx} className="grid grid-cols-3 gap-2">
                        <select
                          value={it.product_id}
                          onChange={(e) => {
                            const prod = productsList.find(p => String(p.product_id) === String(e.target.value));
                            const next = [...mfgJournalForm.destination_items];
                            next[idx] = { ...next[idx], product_id: e.target.value, unit_cost: parseFloat(prod?.cost_price || 0) };
                            setMfgJournalForm({ ...mfgJournalForm, destination_items: next });
                          }}
                          className="col-span-1 px-2 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-xs"
                        >
                          <option value="">Product...</option>
                          {productsList.map(p => <option key={p.product_id} value={p.product_id}>{p.product_name}</option>)}
                        </select>
                        <input type="number" min="0.01" step="0.01" placeholder="Qty" value={it.quantity} onChange={(e) => { const n = [...mfgJournalForm.destination_items]; n[idx].quantity = e.target.value; setMfgJournalForm({ ...mfgJournalForm, destination_items: n }); }} className="px-2 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-xs font-mono text-right" />
                        <input type="number" min="0" step="0.01" placeholder="Unit Cost" value={it.unit_cost} onChange={(e) => { const n = [...mfgJournalForm.destination_items]; n[idx].unit_cost = e.target.value; setMfgJournalForm({ ...mfgJournalForm, destination_items: n }); }} className="px-2 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-xs font-mono text-right" />
                      </div>
                    ))}
                  </div>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-end">
                  <NarrationField
                    value={mfgJournalForm.narration}
                    onChange={(val) => setMfgJournalForm({ ...mfgJournalForm, narration: val })}
                    placeholder="Being raw materials consumed for production..."
                  />
                  <div className="flex justify-end">
                    <button type="submit" disabled={submitting} className="px-6 py-2.5 bg-purple-600 hover:bg-purple-700 text-white rounded-xl text-xs font-bold shadow-sm disabled:opacity-50">
                      {submitting ? 'Posting...' : 'Post Stock Conversion Journal'}
                    </button>
                  </div>
                </div>
              </div>
            ) : (
              <div className="space-y-4">
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">Raw Material *</label>
                    <select
                      required
                      value={stockMovementForm.material_id}
                      onChange={(e) => {
                        const mat = rawMaterialsList.find(m => String(m.material_id) === String(e.target.value));
                        setStockMovementForm({ ...stockMovementForm, material_id: e.target.value, unit_cost: mat ? String(mat.unit_price || 0) : stockMovementForm.unit_cost });
                      }}
                      className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs"
                    >
                      <option value="">Select Material...</option>
                      {rawMaterialsList.map(m => <option key={m.material_id} value={m.material_id}>{m.material_name} ({m.material_code})</option>)}
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">Quantity *</label>
                    <input type="number" min="0.01" step="0.01" required value={stockMovementForm.quantity} onChange={(e) => setStockMovementForm({ ...stockMovementForm, quantity: e.target.value })} className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-mono" />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">Unit Cost (₹)</label>
                    <input type="number" min="0" step="0.01" value={stockMovementForm.unit_cost} onChange={(e) => setStockMovementForm({ ...stockMovementForm, unit_cost: e.target.value })} className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-mono" />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">Warehouse / Rack</label>
                    <input type="text" value={stockMovementForm.warehouse_location} onChange={(e) => setStockMovementForm({ ...stockMovementForm, warehouse_location: e.target.value })} className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs" />
                  </div>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-end">
                  <NarrationField
                    label="Narration / Notes"
                    value={stockMovementForm.notes}
                    onChange={(val) => setStockMovementForm({ ...stockMovementForm, notes: val })}
                    placeholder={stockSubMode === 'STOCK_IN' ? 'Being raw material stock inward...' : 'Being raw material issued to production...'}
                  />
                  <div className="flex justify-end">
                    <button type="submit" disabled={submitting} className={`px-6 py-2.5 text-white rounded-xl text-xs font-bold shadow-sm disabled:opacity-50 ${stockSubMode === 'STOCK_IN' ? 'bg-emerald-600 hover:bg-emerald-700' : 'bg-rose-600 hover:bg-rose-700'}`}>
                      {submitting ? 'Recording...' : (stockSubMode === 'STOCK_IN' ? 'Post Stock Inward' : 'Post Stock Outward / Issue')}
                    </button>
                  </div>
                </div>
              </div>
            )}
          </form>
        )}

        {/* --------------------------------------------------------------- */}
        {/* F7 / F4: ACCOUNTING DOUBLE-ENTRY JOURNAL / CONTRA               */}
        {/* --------------------------------------------------------------- */}
        {activeMode === 'ACCOUNTING_VOUCHER' && (
          <form ref={activeFormRef} data-tally-primary="true" onSubmit={handleSubmitAccountingVoucher} className="p-6 space-y-5">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-100 pb-4">
              <div>
                <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
                  <ArrowRightLeft className="w-5 h-5 text-slate-700" />
                  Double-Entry Accounting Voucher (F7 Journal / F4 Contra)
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Post manual Contra (Cash/Bank transfer), Journal Adjustments, Credit Notes, or Debit Notes.
                </p>
              </div>
              <div className="flex gap-1.5 flex-wrap text-xs">
                {['JOURNAL', 'CONTRA', 'PAYMENT', 'RECEIPT', 'DEBIT_NOTE', 'CREDIT_NOTE'].map(vt => (
                  <button
                    key={vt}
                    type="button"
                    onClick={() => setAcctVoucherForm({ ...acctVoucherForm, voucher_type_code: vt })}
                    className={`px-3 py-1.5 rounded-md font-semibold border transition ${
                      acctVoucherForm.voucher_type_code === vt ? 'bg-[#0284c7] text-white border-[#0284c7]' : 'bg-white text-slate-600 border-slate-200 hover:bg-[#f0f7ff]'
                    }`}
                  >
                    {vt.replace('_', ' ')}
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Voucher Date *</label>
                <input type="date" required value={acctVoucherForm.voucher_date} onChange={(e) => setAcctVoucherForm({ ...acctVoucherForm, voucher_date: e.target.value })} className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs" />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Reference #</label>
                <input type="text" value={acctVoucherForm.reference_number} onChange={(e) => setAcctVoucherForm({ ...acctVoucherForm, reference_number: e.target.value })} placeholder="Optional ref" className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-mono" />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Narration</label>
                <input type="text" value={acctVoucherForm.narration} onChange={(e) => setAcctVoucherForm({ ...acctVoucherForm, narration: e.target.value })} placeholder="Entry description" className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs" />
              </div>
            </div>

            <div className="border border-slate-200 rounded-xl overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 font-semibold">
                  <tr>
                    <th className="p-2.5">Account Ledger *</th>
                    <th className="p-2.5 w-36 text-right">Debit (₹)</th>
                    <th className="p-2.5 w-36 text-right">Credit (₹)</th>
                    <th className="p-2.5">Line Narration</th>
                    <th className="p-2.5 w-10"></th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {acctVoucherForm.lines.map((l, idx) => (
                    <tr key={idx}>
                      <td className="p-2">
                        <select
                          value={l.ledger_id}
                          onChange={(e) => {
                            const next = [...acctVoucherForm.lines];
                            next[idx].ledger_id = e.target.value;
                            setAcctVoucherForm({ ...acctVoucherForm, lines: next });
                          }}
                          className="w-full px-2.5 py-1.5 bg-slate-50 border border-slate-200 rounded-lg"
                        >
                          <option value="">Select Ledger...</option>
                          {eligibleAcctLedgers.map(led => (
                            <option key={led.ledger_id} value={led.ledger_id}>
                              {led.ledger_name} ({led.hierarchy_path || led.group_name})
                            </option>
                          ))}
                        </select>
                      </td>
                      <td className="p-2">
                        <input
                          type="number" min="0" step="0.01"
                          value={l.debit_amount}
                          onChange={(e) => {
                            const next = [...acctVoucherForm.lines];
                            next[idx].debit_amount = e.target.value;
                            if (parseFloat(e.target.value) > 0) next[idx].credit_amount = '';
                            setAcctVoucherForm({ ...acctVoucherForm, lines: next });
                          }}
                          placeholder="0.00"
                          className="w-full px-2 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-right font-mono"
                        />
                      </td>
                      <td className="p-2">
                        <input
                          type="number" min="0" step="0.01"
                          value={l.credit_amount}
                          onChange={(e) => {
                            const next = [...acctVoucherForm.lines];
                            next[idx].credit_amount = e.target.value;
                            if (parseFloat(e.target.value) > 0) next[idx].debit_amount = '';
                            setAcctVoucherForm({ ...acctVoucherForm, lines: next });
                          }}
                          placeholder="0.00"
                          className="w-full px-2 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-right font-mono"
                        />
                      </td>
                      <td className="p-2">
                        <input type="text" value={l.narration} onChange={(e) => { const n = [...acctVoucherForm.lines]; n[idx].narration = e.target.value; setAcctVoucherForm({ ...acctVoucherForm, lines: n }); }} className="w-full px-2 py-1.5 bg-slate-50 border border-slate-200 rounded-lg" />
                      </td>
                      <td className="p-2 text-center">
                        {acctVoucherForm.lines.length > 2 && (
                          <button type="button" onClick={() => setAcctVoucherForm({ ...acctVoucherForm, lines: acctVoucherForm.lines.filter((_, i) => i !== idx) })} className="p-1 text-rose-500 hover:bg-rose-50 rounded">
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="flex flex-col sm:flex-row justify-between items-center gap-3">
              <button
                type="button"
                onClick={() => setAcctVoucherForm({ ...acctVoucherForm, lines: [...acctVoucherForm.lines, { ledger_id: '', debit_amount: '', credit_amount: '', narration: '' }] })}
                className="px-3 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-lg text-xs font-semibold inline-flex items-center gap-1"
              >
                <Plus className="w-3.5 h-3.5" /> Add Voucher Line
              </button>

              <div className="flex items-center gap-4 text-xs font-mono">
                <span>Total Dr: <strong>₹{acctTotals.dr.toFixed(2)}</strong></span>
                <span>Total Cr: <strong>₹{acctTotals.cr.toFixed(2)}</strong></span>
                <span className={`px-2 py-0.5 rounded-full font-bold ${acctTotals.balanced ? 'bg-emerald-100 text-emerald-700' : 'bg-amber-100 text-amber-700'}`}>
                  {acctTotals.balanced ? 'Balanced' : 'Unbalanced'}
                </span>
                <button type="submit" disabled={submitting || !acctTotals.balanced} className="btn-primary py-2 px-5 font-sans disabled:opacity-50">
                  {submitting ? 'Posting...' : `Post ${acctVoucherForm.voucher_type_code}`}
                </button>
              </div>
            </div>
          </form>
        )}
      </div>

      {/* ================================================================= */}
      {/* UNIFIED ALL-IN-ONE VOUCHER & MOVEMENT REGISTER                    */}
      {/* ================================================================= */}
      <div className="bg-white rounded-2xl border border-slate-200/80 shadow-sm overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-slate-50/70">
          <h3 className="text-sm font-bold text-slate-900">Unified Voucher &amp; Stock Register</h3>
          <div className="flex gap-1.5 flex-wrap text-xs">
            {[
              { id: 'vouchers', label: `Accounting Vouchers (${dayBookVouchers.length})` },
              { id: 'grn', label: `GRN Inwards (${recentGrns.length})` },
              { id: 'sales', label: `Sales Outward (${recentSales.length})` },
              { id: 'purchases', label: `Purchase Bills (${recentPurchases.length})` },
              { id: 'stock', label: `Stock Movements (${recentStockMovements.length})` }
            ].map(tab => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setRegisterTab(tab.id)}
                className={`px-3 py-1.5 rounded-lg font-semibold transition ${
                  registerTab === tab.id ? 'bg-indigo-600 text-white shadow-xs' : 'bg-white border border-slate-200 text-slate-600 hover:bg-slate-100'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>

        <div className="overflow-x-auto">
          {registerTab === 'vouchers' && (
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-500 font-semibold">
                <tr>
                  <th className="p-3">Date</th>
                  <th className="p-3">Voucher #</th>
                  <th className="p-3">Type</th>
                  <th className="p-3">Particulars / Narration</th>
                  <th className="p-3 text-right">Amount (₹)</th>
                  <th className="p-3 text-center">Details</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {dayBookVouchers.length === 0 ? (
                  <tr><td colSpan={6} className="p-8 text-center text-slate-400">No vouchers posted yet.</td></tr>
                ) : dayBookVouchers.slice(0, 20).map(v => (
                  <tr key={v.voucher_id} className="hover:bg-slate-50/50">
                    <td className="p-3 text-slate-500">{new Date(v.voucher_date).toLocaleDateString()}</td>
                    <td className="p-3 font-mono font-bold text-slate-900">{v.voucher_number}</td>
                    <td className="p-3"><span className="px-2 py-0.5 rounded bg-indigo-50 text-indigo-700 font-semibold">{v.base_category}</span></td>
                    <td className="p-3 text-slate-600 max-w-md truncate">{v.particulars} — {v.narration}</td>
                    <td className="p-3 text-right font-mono font-bold">₹{parseFloat(v.total_debit || 0).toFixed(2)}</td>
                    <td className="p-3 text-center">
                      <button
                        type="button"
                        onClick={async () => {
                          const res = await accountingApi.getVoucherById(v.voucher_id);
                          setInspectVoucher(res.data?.data);
                        }}
                        className="p-1 text-indigo-600 hover:bg-indigo-50 rounded"
                      >
                        <Eye className="w-4 h-4" />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}

          {registerTab === 'grn' && (
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-500 font-semibold">
                <tr>
                  <th className="p-3">GRN #</th>
                  <th className="p-3">Vendor</th>
                  <th className="p-3">Invoice #</th>
                  <th className="p-3">Received Date</th>
                  <th className="p-3">Narration</th>
                  <th className="p-3 text-right">Value (₹)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {recentGrns.length === 0 ? (
                  <tr><td colSpan={6} className="p-8 text-center text-slate-400">No GRNs recorded yet.</td></tr>
                ) : recentGrns.slice(0, 20).map(g => (
                  <tr key={g.id} className="hover:bg-slate-50/50">
                    <td className="p-3 font-mono font-bold text-blue-700">{g.grn_number}</td>
                    <td className="p-3 font-medium text-slate-800">{g.vendor_name}</td>
                    <td className="p-3 font-mono text-slate-500">{g.invoice_number || '—'}</td>
                    <td className="p-3 text-slate-500">{g.received_date ? new Date(g.received_date).toLocaleDateString() : '—'}</td>
                    <td className="p-3 text-slate-500 max-w-xs truncate">{g.remarks || '—'}</td>
                    <td className="p-3 text-right font-mono font-bold">₹{parseFloat(g.total_value || 0).toFixed(2)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}

          {registerTab === 'sales' && (
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-500 font-semibold">
                <tr>
                  <th className="p-3">Invoice #</th>
                  <th className="p-3">Customer</th>
                  <th className="p-3">Narration</th>
                  <th className="p-3 text-right">Taxable</th>
                  <th className="p-3 text-right">Net Total</th>
                  <th className="p-3 text-right">Due</th>
                  <th className="p-3">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {recentSales.length === 0 ? (
                  <tr><td colSpan={7} className="p-8 text-center text-slate-400">No sales invoices recorded yet.</td></tr>
                ) : recentSales.slice(0, 20).map(s => (
                  <tr key={s.sales_invoice_id} className="hover:bg-slate-50/50">
                    <td className="p-3 font-mono font-bold text-indigo-700">{s.invoice_number}</td>
                    <td className="p-3 font-medium text-slate-800">{s.customer_name}</td>
                    <td className="p-3 text-slate-500 max-w-xs truncate">{s.narration || '—'}</td>
                    <td className="p-3 text-right font-mono">₹{parseFloat(s.total_taxable_amount || 0).toFixed(2)}</td>
                    <td className="p-3 text-right font-mono font-bold">₹{parseFloat(s.net_total_amount || 0).toFixed(2)}</td>
                    <td className="p-3 text-right font-mono text-amber-600">₹{parseFloat(s.outstanding_amount || 0).toFixed(2)}</td>
                    <td className="p-3"><span className="px-2 py-0.5 rounded bg-slate-100 font-semibold">{s.payment_status}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}

          {registerTab === 'purchases' && (
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-500 font-semibold">
                <tr>
                  <th className="p-3">Entry #</th>
                  <th className="p-3">Supplier</th>
                  <th className="p-3">Bill #</th>
                  <th className="p-3">Narration</th>
                  <th className="p-3 text-right">Net Total</th>
                  <th className="p-3 text-right">Due</th>
                  <th className="p-3">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {recentPurchases.length === 0 ? (
                  <tr><td colSpan={7} className="p-8 text-center text-slate-400">No purchase bills recorded yet.</td></tr>
                ) : recentPurchases.slice(0, 20).map(p => (
                  <tr key={p.purchase_invoice_id} className="hover:bg-slate-50/50">
                    <td className="p-3 font-mono font-bold text-blue-700">{p.internal_entry_number}</td>
                    <td className="p-3 font-medium text-slate-800">{p.vendor_trade_name}</td>
                    <td className="p-3 font-mono text-slate-500">{p.supplier_invoice_number}</td>
                    <td className="p-3 text-slate-500 max-w-xs truncate">{p.narration || '—'}</td>
                    <td className="p-3 text-right font-mono font-bold">₹{parseFloat(p.net_total_amount || 0).toFixed(2)}</td>
                    <td className="p-3 text-right font-mono text-rose-600">₹{parseFloat(p.outstanding_amount || 0).toFixed(2)}</td>
                    <td className="p-3"><span className="px-2 py-0.5 rounded bg-slate-100 font-semibold">{p.payment_status}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}

          {registerTab === 'stock' && (
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-500 font-semibold">
                <tr>
                  <th className="p-3">Type</th>
                  <th className="p-3">Material / Item</th>
                  <th className="p-3">Batch / Ref</th>
                  <th className="p-3">Narration / Notes</th>
                  <th className="p-3 text-right">Qty</th>
                  <th className="p-3 text-right">Total Cost (₹)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {recentStockMovements.length === 0 ? (
                  <tr><td colSpan={6} className="p-8 text-center text-slate-400">No stock movements recorded yet.</td></tr>
                ) : recentStockMovements.slice(0, 20).map(m => (
                  <tr key={m.movement_id} className="hover:bg-slate-50/50">
                    <td className="p-3"><span className="px-2 py-0.5 rounded bg-purple-50 text-purple-700 font-semibold">{m.movement_type}</span></td>
                    <td className="p-3 font-medium text-slate-800">{m.material_name || m.asset_name || m.item_type}</td>
                    <td className="p-3 font-mono text-slate-500">{m.batch_no || m.reference_no || '—'}</td>
                    <td className="p-3 text-slate-500 max-w-xs truncate">{m.notes || '—'}</td>
                    <td className="p-3 text-right font-mono">{parseFloat(m.quantity || 0)}</td>
                    <td className="p-3 text-right font-mono font-bold">₹{parseFloat(m.total_cost || 0).toFixed(2)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>

      {/* Inspect Voucher Lines Modal */}
      {inspectVoucher && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/35 backdrop-blur-xs">
          <div className="bg-white rounded-lg shadow-xl w-full max-w-2xl overflow-hidden border border-slate-300">
            <div className="flex items-center justify-between px-5 py-3 border-b border-[#bae6fd] bg-linear-to-r from-[#f0f7ff] to-[#f8fbff]">
              <h3 className="text-sm font-bold text-slate-900 font-mono">{inspectVoucher.voucher_number} · Double-Entry Lines</h3>
              <button onClick={() => setInspectVoucher(null)} className="p-1 text-slate-400 hover:text-slate-700 hover:bg-blue-100/60 rounded-md">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-6 space-y-4">
              <div className="text-xs text-slate-600">{inspectVoucher.narration}</div>
              <table className="w-full text-xs text-left border border-slate-200 rounded-xl overflow-hidden">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                  <tr>
                    <th className="p-2.5">Ledger</th>
                    <th className="p-2.5">Narration</th>
                    <th className="p-2.5 text-right">Debit (₹)</th>
                    <th className="p-2.5 text-right">Credit (₹)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {inspectVoucher.lines?.map(l => (
                    <tr key={l.line_id}>
                      <td className="p-2.5 font-semibold text-slate-800">{l.ledger_name}</td>
                      <td className="p-2.5 text-slate-500">{l.narration}</td>
                      <td className="p-2.5 text-right font-mono text-emerald-700">{parseFloat(l.debit_amount) > 0 ? parseFloat(l.debit_amount).toFixed(2) : '—'}</td>
                      <td className="p-2.5 text-right font-mono text-indigo-700">{parseFloat(l.credit_amount) > 0 ? parseFloat(l.credit_amount).toFixed(2) : '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default VoucherEntry;
