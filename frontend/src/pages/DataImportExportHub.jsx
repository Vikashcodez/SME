import React, { useState, useEffect, useMemo, useRef } from 'react';
import { useAuth } from '../context/AuthContext';
import { 
  products as productsApi,
  rawMaterials as rawMaterialsApi,
  rawMaterialInventory as inventoryApi,
  grn as grnApi,
  vendors as vendorsApi,
  customers as customersApi,
  parties as partiesApi,
  accounting as accountingApi,
  employees as employeesApi,
  departments as departmentsApi,
  roles as rolesApi,
  branches as branchesApi,
  assets as assetsApi,
  services as servicesApi,
  taxes as taxesApi,
  companies as companiesApi
} from '../services/api';
import toast from 'react-hot-toast';
import * as XLSX from 'xlsx';
import {
  FileSpreadsheet,
  UploadCloud,
  Download,
  CheckCircle2,
  AlertCircle,
  Clock,
  Layers,
  ArrowRight,
  Database,
  Building2,
  Building,
  Package,
  Boxes,
  Truck,
  Users,
  BookOpen,
  UserCheck,
  Cpu,
  Wrench,
  Percent,
  Search,
  Filter,
  Check,
  ChevronDown,
  ChevronUp,
  RefreshCw,
  ExternalLink,
  ShieldCheck,
  ClipboardCheck,
  Warehouse,
  Play,
  RotateCcw,
  Sparkles,
  Info
} from 'lucide-react';
import ExcelImportModal from '../components/ExcelImportModal';

// --- Comprehensive Module Registry for Single and Multi-Sheet Operations ---
const MODULE_REGISTRY = [
  {
    id: 'branches',
    name: 'Branches & Facilities',
    category: 'Master Data',
    icon: Building,
    sheetKey: 'Branches',
    dependencyOrder: 1,
    description: 'Corporate branches, warehouses, plants and dispatch centers',
    api: branchesApi,
    fetchFn: (params) => branchesApi.getAll(params),
    importFn: (data) => branchesApi.bulkImport(data),
    pageLink: '/branch',
    columns: [
      { key: 'branch_name', label: 'Branch Name', required: true, example: 'Hosur Manufacturing Plant' },
      { key: 'branch_code', label: 'Branch Code', required: false, example: 'BR-HSR-01' },
      { key: 'address', label: 'Address', required: false, example: 'Plot 88, SIPCOT Phase 1' },
      { key: 'phone_number', label: 'Phone Number', required: false, example: '04344278910' },
      { key: 'email_id', label: 'Email Address', required: false, example: 'hosur.plant@sme-corp.com' }
    ],
    sampleRows: [
      { 'Branch Name': 'Hosur Manufacturing Plant', 'Branch Code': 'BR-HSR-01', 'Address': 'Plot 88, SIPCOT Phase 1', 'Phone Number': '04344278910', 'Email Address': 'hosur.plant@sme-corp.com' },
      { 'Branch Name': 'Pune Assembly & Warehouse', 'Branch Code': 'BR-PUN-02', 'Address': 'Sector 10, MIDC Bhosari', 'Phone Number': '02027123456', 'Email Address': 'pune.branch@sme-corp.com' }
    ]
  },
  {
    id: 'departments',
    name: 'Departments',
    category: 'HR & Org',
    icon: Layers,
    sheetKey: 'Departments',
    dependencyOrder: 2,
    description: 'Operational and administrative departments across branches',
    api: departmentsApi,
    fetchFn: (params) => departmentsApi.getAll(params),
    importFn: (data) => departmentsApi.bulkImport(data),
    pageLink: '/departments',
    columns: [
      { key: 'department_name', label: 'Department Name', required: true, example: 'Production & Manufacturing' },
      { key: 'department_description', label: 'Description', required: false, example: 'Plant assembly lines and tool maintenance' },
      { key: 'branch_name', label: 'Branch Name or Code', required: false, example: 'Hosur Manufacturing Plant' }
    ],
    sampleRows: [
      { 'Department Name': 'Production & Manufacturing', 'Description': 'Plant assembly lines and tool maintenance', 'Branch Name or Code': 'Hosur Manufacturing Plant' },
      { 'Department Name': 'Quality Assurance (QA/QC)', 'Description': 'Testing, calibration, and dispatch signoff', 'Branch Name or Code': 'Hosur Manufacturing Plant' }
    ]
  },
  {
    id: 'roles',
    name: 'Roles & Designations',
    category: 'HR & Org',
    icon: ShieldCheck,
    sheetKey: 'Roles',
    dependencyOrder: 3,
    description: 'Job titles, access levels and organizational designations',
    api: rolesApi,
    fetchFn: (params) => rolesApi.getAll(params),
    importFn: (data) => rolesApi.bulkImport(data),
    pageLink: '/roles',
    columns: [
      { key: 'role_name', label: 'Role / Designation Name', required: true, example: 'Senior Production Engineer' },
      { key: 'role_description', label: 'Description', required: false, example: 'Supervises machining floor and CNC cycle' }
    ],
    sampleRows: [
      { 'Role / Designation Name': 'Senior Production Engineer', 'Description': 'Supervises machining floor and CNC cycle' },
      { 'Role / Designation Name': 'Warehouse & Store Manager', 'Description': 'Inventory ingress, stock ledger and dispatch' }
    ]
  },
  {
    id: 'employees',
    name: 'Employees & Staff',
    category: 'HR & Org',
    icon: UserCheck,
    sheetKey: 'Employees',
    dependencyOrder: 4,
    description: 'Workforce records with department, role, salary & identity details',
    api: employeesApi,
    fetchFn: (params) => employeesApi.getAll(params),
    importFn: (data) => employeesApi.bulkImport(data),
    pageLink: '/employees',
    columns: [
      { key: 'first_name', label: 'First Name', required: true, example: 'Rahul' },
      { key: 'last_name', label: 'Last Name', required: false, example: 'Sharma' },
      { key: 'employee_code', label: 'Employee Code', required: false, example: 'EMP-1001' },
      { key: 'email', label: 'Email', required: false, example: 'rahul.sharma@example.com' },
      { key: 'phone', label: 'Phone', required: false, example: '9876543210' },
      { key: 'department', label: 'Department Name/Code', required: false, example: 'Production & Manufacturing' },
      { key: 'role', label: 'Role / Designation', required: false, example: 'Senior Production Engineer' },
      { key: 'date_of_joining', label: 'Joining Date (YYYY-MM-DD)', required: false, example: '2023-01-15' },
      { key: 'monthly_salary', label: 'Monthly Salary (₹)', required: false, example: 45000 },
      { key: 'pan', label: 'PAN Number', required: false, example: 'ABCDE1234F' }
    ],
    sampleRows: [
      { 'First Name': 'Rahul', 'Last Name': 'Sharma', 'Employee Code': 'EMP-1001', 'Email': 'rahul.sharma@example.com', 'Phone': '9876543210', 'Department Name/Code': 'Production & Manufacturing', 'Role / Designation': 'Senior Production Engineer', 'Joining Date (YYYY-MM-DD)': '2023-01-15', 'Monthly Salary (₹)': 45000, 'PAN Number': 'ABCDE1234F' },
      { 'First Name': 'Pooja', 'Last Name': 'Patel', 'Employee Code': 'EMP-1002', 'Email': 'pooja.patel@example.com', 'Phone': '9812345678', 'Department Name/Code': 'Quality Assurance (QA/QC)', 'Role / Designation': 'Warehouse & Store Manager', 'Joining Date (YYYY-MM-DD)': '2023-03-01', 'Monthly Salary (₹)': 38000, 'PAN Number': 'XYZAB5678C' }
    ]
  },
  {
    id: 'vendors',
    name: 'Vendors & Suppliers',
    category: 'Master Data',
    icon: Truck,
    sheetKey: 'Vendors',
    dependencyOrder: 5,
    description: 'Suppliers, creditors, GSTIN, PAN, and credit term profiles',
    api: vendorsApi,
    fetchFn: (params) => vendorsApi.getAll(params),
    importFn: (data) => vendorsApi.bulkImport(data),
    pageLink: '/party-master',
    columns: [
      { key: 'vendor_name', label: 'Vendor / Supplier Name', required: true, example: 'Tata Steel Processing Ltd' },
      { key: 'vendor_code', label: 'Vendor Code', required: false, example: 'VND-TATA-01' },
      { key: 'contact_person', label: 'Contact Person', required: false, example: 'Amitabh Sen' },
      { key: 'phone', label: 'Phone', required: false, example: '9822012345' },
      { key: 'email', label: 'Email', required: false, example: 'sales@tatasteel.com' },
      { key: 'gstin', label: 'GSTIN Number', required: false, example: '27AABCU9603R1ZM' },
      { key: 'pan', label: 'PAN Number', required: false, example: 'AABCU9603R' },
      { key: 'address', label: 'Address', required: false, example: 'Industrial Plot 4, MIDC' },
      { key: 'city', label: 'City', required: false, example: 'Mumbai' },
      { key: 'state', label: 'State', required: false, example: 'Maharashtra' },
      { key: 'pincode', label: 'Pincode', required: false, example: '400001' },
      { key: 'payment_terms_days', label: 'Credit Days', required: false, example: 30 }
    ],
    sampleRows: [
      { 'Vendor / Supplier Name': 'Tata Steel Processing Ltd', 'Vendor Code': 'VND-TATA-01', 'Contact Person': 'Amitabh Sen', 'Phone': '9822012345', 'Email': 'sales@tatasteel.com', 'GSTIN Number': '27AABCU9603R1ZM', 'PAN Number': 'AABCU9603R', 'Address': 'Industrial Plot 4, MIDC', 'City': 'Mumbai', 'State': 'Maharashtra', 'Pincode': '400001', 'Credit Days': 30 },
      { 'Vendor / Supplier Name': 'Jindal Aluminium Supplies', 'Vendor Code': 'VND-JIND-02', 'Contact Person': 'Rakesh Jindal', 'Phone': '9833098765', 'Email': 'orders@jindalal.com', 'GSTIN Number': '29AAACJ1234F1Z5', 'PAN Number': 'AAACJ1234F', 'Address': 'Peenya Industrial Area', 'City': 'Bengaluru', 'State': 'Karnataka', 'Pincode': '560058', 'Credit Days': 45 }
    ]
  },
  {
    id: 'customers',
    name: 'Customers & Debtors',
    category: 'Master Data',
    icon: Users,
    sheetKey: 'Customers',
    dependencyOrder: 6,
    description: 'Clients, buyers, credit limits, shipping addresses, GSTIN & PAN',
    api: customersApi,
    fetchFn: (params) => customersApi.getAll(params),
    importFn: (data) => customersApi.bulkImport(data),
    pageLink: '/party-master',
    columns: [
      { key: 'trade_name', label: 'Customer / Trade Name', required: true, example: 'Apex Industrial Systems' },
      { key: 'legal_name', label: 'Legal Entity Name', required: false, example: 'Apex Industrial Systems Pvt Ltd' },
      { key: 'customer_code', label: 'Customer Code', required: false, example: 'CUST-APEX-01' },
      { key: 'phone', label: 'Phone', required: false, example: '9845012345' },
      { key: 'email', label: 'Email', required: false, example: 'procure@apexsys.com' },
      { key: 'gstin', label: 'GSTIN Number', required: false, example: '29AABCA1234A1Z9' },
      { key: 'pan', label: 'PAN Number', required: false, example: 'AABCA1234A' },
      { key: 'address', label: 'Billing Address', required: false, example: '12 Electronic City Phase 1' },
      { key: 'city', label: 'City', required: false, example: 'Bengaluru' },
      { key: 'state', label: 'State', required: false, example: 'Karnataka' },
      { key: 'pincode', label: 'Pincode', required: false, example: '560100' },
      { key: 'credit_limit', label: 'Credit Limit (₹)', required: false, example: 500000 },
      { key: 'credit_days', label: 'Credit Period (Days)', required: false, example: 45 }
    ],
    sampleRows: [
      { 'Customer / Trade Name': 'Apex Industrial Systems', 'Legal Entity Name': 'Apex Industrial Systems Pvt Ltd', 'Customer Code': 'CUST-APEX-01', 'Phone': '9845012345', 'Email': 'procure@apexsys.com', 'GSTIN Number': '29AABCA1234A1Z9', 'PAN Number': 'AABCA1234A', 'Billing Address': '12 Electronic City Phase 1', 'City': 'Bengaluru', 'State': 'Karnataka', 'Pincode': '560100', 'Credit Limit (₹)': 500000, 'Credit Period (Days)': 45 },
      { 'Customer / Trade Name': 'Mahindra Automation Works', 'Legal Entity Name': 'Mahindra Automation Pvt Ltd', 'Customer Code': 'CUST-MAH-02', 'Phone': '9822198765', 'Email': 'purchase@mahindraauto.com', 'GSTIN Number': '27AAACM4321B1Z2', 'PAN Number': 'AAACM4321B', 'Billing Address': 'Chakan Industrial Zone', 'City': 'Pune', 'State': 'Maharashtra', 'Pincode': '410501', 'Credit Limit (₹)': 1000000, 'Credit Period (Days)': 60 }
    ]
  },
  {
    id: 'raw_materials',
    name: 'Raw Material Master',
    category: 'Master Data',
    icon: Boxes,
    sheetKey: 'RawMaterials',
    dependencyOrder: 7,
    description: 'Raw materials, bill of material components, HSN, and GST rates',
    api: rawMaterialsApi,
    fetchFn: (params) => rawMaterialsApi.getAll(params),
    importFn: (data) => rawMaterialsApi.bulkImport(data),
    pageLink: '/raw-materials',
    columns: [
      { key: 'material_name', label: 'Material Name', required: true, example: 'Stainless Steel Rod 20mm' },
      { key: 'material_code', label: 'Material Code', required: false, example: 'RM-STL-01' },
      { key: 'category', label: 'Category', required: false, example: 'Metals & Alloys' },
      { key: 'unit_of_measure', label: 'Unit of Measure', required: false, example: 'KG' },
      { key: 'unit_price', label: 'Standard Cost (₹)', required: false, example: 145 },
      { key: 'hsn_code', label: 'HSN Code', required: false, example: '72221119' },
      { key: 'gst_rate', label: 'GST Rate (%)', required: false, example: 18 },
      { key: 'minimum_stock_level', label: 'Reorder / Min Level', required: false, example: 100 },
      { key: 'description', label: 'Specification / Notes', required: false, example: 'Grade SS304 bright finish rod' }
    ],
    sampleRows: [
      { 'Material Name': 'Stainless Steel Rod 20mm', 'Material Code': 'RM-STL-01', 'Category': 'Metals & Alloys', 'Unit of Measure': 'KG', 'Standard Cost (₹)': 145, 'HSN Code': '72221119', 'GST Rate (%)': 18, 'Reorder / Min Level': 100, 'Specification / Notes': 'Grade SS304 bright finish rod' },
      { 'Material Name': 'Aluminium Ingot Grade A', 'Material Code': 'RM-ALM-02', 'Category': 'Metals & Alloys', 'Unit of Measure': 'KG', 'Standard Cost (₹)': 220, 'HSN Code': '76011010', 'GST Rate (%)': 18, 'Reorder / Min Level': 50, 'Specification / Notes': 'High purity foundry grade ingot' }
    ]
  },
  {
    id: 'products',
    name: 'Product Master (Finished Goods)',
    category: 'Master Data',
    icon: Package,
    sheetKey: 'Products',
    dependencyOrder: 8,
    description: 'Finished products, assemblies, selling rates, HSN codes & cycle times',
    api: productsApi,
    fetchFn: (params) => productsApi.getAll(params),
    importFn: (data) => productsApi.bulkImport(data),
    pageLink: '/products',
    columns: [
      { key: 'product_name', label: 'Product Name', required: true, example: 'Industrial Ball Valve 50mm' },
      { key: 'product_code', label: 'Product Code', required: false, example: 'PRD-1001' },
      { key: 'category', label: 'Category', required: false, example: 'Finished Goods' },
      { key: 'unit_of_measure', label: 'Unit of Measure', required: false, example: 'PCS' },
      { key: 'selling_price', label: 'Selling Price (₹)', required: true, example: 1450 },
      { key: 'cost_price', label: 'Cost Price (₹)', required: false, example: 920 },
      { key: 'hsn_code', label: 'HSN Code', required: false, example: '84818030' },
      { key: 'gst_rate', label: 'GST Rate (%)', required: false, example: 18 },
      { key: 'min_stock_level', label: 'Min Stock Level', required: false, example: 15 },
      { key: 'product_specification', label: 'Specification', required: false, example: 'SS304 grade standard bore valve' }
    ],
    sampleRows: [
      { 'Product Name': 'Industrial Ball Valve 50mm', 'Product Code': 'PRD-1001', 'Category': 'Finished Goods', 'Unit of Measure': 'PCS', 'Selling Price (₹)': 1450, 'Cost Price (₹)': 920, 'HSN Code': '84818030', 'GST Rate (%)': 18, 'Min Stock Level': 15, 'Specification': 'SS304 grade standard bore valve' },
      { 'Product Name': 'Flanged Check Valve 100mm', 'Product Code': 'PRD-1002', 'Category': 'Finished Goods', 'Unit of Measure': 'PCS', 'Selling Price (₹)': 3200, 'Cost Price (₹)': 2100, 'HSN Code': '84813000', 'GST Rate (%)': 18, 'Min Stock Level': 10, 'Specification': 'Cast steel PN16 non-return valve' }
    ]
  },
  {
    id: 'raw_material_inventory',
    name: 'Raw Material Inventory (Stock In)',
    category: 'Inventory',
    icon: Warehouse,
    sheetKey: 'InventoryOpening',
    dependencyOrder: 9,
    description: 'Warehouse opening balances, batch tracking, rack locations & unit cost',
    api: inventoryApi,
    fetchFn: (params) => inventoryApi.getOverview(params),
    importFn: (data) => inventoryApi.bulkImport(data),
    pageLink: '/raw-material-inventory',
    columns: [
      { key: 'raw_material', label: 'Raw Material (Name or Code)', required: true, example: 'Stainless Steel Rod 20mm' },
      { key: 'quantity', label: 'Stock Quantity', required: true, example: 500 },
      { key: 'unit_cost', label: 'Unit Cost (₹)', required: false, example: 145 },
      { key: 'warehouse_location', label: 'Warehouse / Bin Location', required: false, example: 'Main Store - Rack A1' },
      { key: 'batch_number', label: 'Batch / Lot Number', required: false, example: 'BATCH-2024-1102' },
      { key: 'vendor', label: 'Supplier (Name/GSTIN/Code)', required: false, example: 'Tata Steel Processing Ltd' },
      { key: 'branch', label: 'Branch Name or Code', required: false, example: 'Hosur Manufacturing Plant' },
      { key: 'notes', label: 'Notes / Remarks', required: false, example: 'Opening stock count verified' }
    ],
    sampleRows: [
      { 'Raw Material (Name or Code)': 'Stainless Steel Rod 20mm', 'Stock Quantity': 500, 'Unit Cost (₹)': 145, 'Warehouse / Bin Location': 'Main Store - Rack A1', 'Batch / Lot Number': 'BATCH-2024-1102', 'Supplier (Name/GSTIN/Code)': 'Tata Steel Processing Ltd', 'Branch Name or Code': 'Hosur Manufacturing Plant', 'Notes / Remarks': 'Opening stock count verified' },
      { 'Raw Material (Name or Code)': 'Aluminium Ingot Grade A', 'Stock Quantity': 250, 'Unit Cost (₹)': 220, 'Warehouse / Bin Location': 'Raw Store - Section C', 'Batch / Lot Number': 'BATCH-2024-0988', 'Supplier (Name/GSTIN/Code)': 'Jindal Aluminium Supplies', 'Branch Name or Code': 'Hosur Manufacturing Plant', 'Notes / Remarks': 'Direct factory delivery batch' }
    ]
  },
  {
    id: 'grn',
    name: 'Goods Receipt Note (GRN)',
    category: 'Inventory',
    icon: ClipboardCheck,
    sheetKey: 'GRN',
    dependencyOrder: 10,
    description: 'Supplier inwards, batch ingress, challan/invoice verification & auto stock log',
    api: grnApi,
    fetchFn: (params) => grnApi.getAll(params),
    importFn: (data) => grnApi.bulkImport(data),
    pageLink: '/grn',
    columns: [
      { key: 'vendor', label: 'Vendor (Name / GSTIN / PAN / Code)', required: true, example: 'Tata Steel Processing Ltd' },
      { key: 'raw_material', label: 'Raw Material (Name or Code)', required: true, example: 'Stainless Steel Rod 20mm' },
      { key: 'received_quantity', label: 'Received Quantity', required: true, example: 100 },
      { key: 'unit_cost', label: 'Unit Cost (₹)', required: false, example: 145 },
      { key: 'free_quantity', label: 'Free Quantity', required: false, example: 0 },
      { key: 'batch_number', label: 'Batch / Lot Number', required: false, example: 'BATCH-2024-001' },
      { key: 'invoice_number', label: 'Invoice / Bill Number', required: false, example: 'INV-2024-889' },
      { key: 'invoice_date', label: 'Invoice Date (YYYY-MM-DD)', required: false, example: '2024-03-15' },
      { key: 'received_date', label: 'Received Date (YYYY-MM-DD)', required: false, example: '2024-03-16' },
      { key: 'branch', label: 'Branch (Name or Code)', required: false, example: 'Hosur Manufacturing Plant' },
      { key: 'warehouse_location', label: 'Warehouse / Rack Location', required: false, example: 'Raw Store - Rack B2' },
      { key: 'remarks', label: 'Remarks / Notes', required: false, example: 'Verified and received' }
    ],
    sampleRows: [
      { 'Vendor (Name / GSTIN / PAN / Code)': 'Tata Steel Processing Ltd', 'Raw Material (Name or Code)': 'Stainless Steel Rod 20mm', 'Received Quantity': 100, 'Unit Cost (₹)': 145, 'Free Quantity': 0, 'Batch / Lot Number': 'BATCH-2024-001', 'Invoice / Bill Number': 'INV-2024-889', 'Invoice Date (YYYY-MM-DD)': '2024-03-15', 'Received Date (YYYY-MM-DD)': '2024-03-16', 'Branch (Name or Code)': 'Hosur Manufacturing Plant', 'Warehouse / Rack Location': 'Raw Store - Rack B2', 'Remarks / Notes': 'Verified and received' }
    ]
  },
  {
    id: 'ledgers',
    name: 'Chart of Accounts & Ledgers',
    category: 'Accounting',
    icon: BookOpen,
    sheetKey: 'Ledgers',
    dependencyOrder: 11,
    description: 'Accounting ledgers with control group mapping, opening balances & GST',
    api: accountingApi,
    fetchFn: (params) => accountingApi.getLedgers(params),
    importFn: (data) => accountingApi.bulkImportLedgers(data),
    pageLink: '/ledger-management',
    columns: [
      { key: 'ledger_name', label: 'Ledger Name', required: true, example: 'Electricity & Utilities Expense' },
      { key: 'ledger_code', label: 'Ledger Code', required: false, example: 'LED-UTIL-01' },
      { key: 'group_name', label: 'Account Group (Name or Code)', required: true, example: 'Indirect Expenses' },
      { key: 'opening_balance', label: 'Opening Balance (₹)', required: false, example: 0 },
      { key: 'balance_type', label: 'Balance Type (Debit/Credit)', required: false, example: 'Debit' },
      { key: 'gstin', label: 'GSTIN (Optional)', required: false, example: '' },
      { key: 'pan', label: 'PAN (Optional)', required: false, example: '' }
    ],
    sampleRows: [
      { 'Ledger Name': 'Electricity & Utilities Expense', 'Ledger Code': 'LED-UTIL-01', 'Account Group (Name or Code)': 'Indirect Expenses', 'Opening Balance (₹)': 0, 'Balance Type (Debit/Credit)': 'Debit', 'GSTIN (Optional)': '', 'PAN (Optional)': '' },
      { 'Ledger Name': 'HDFC Bank Operational A/C', 'Ledger Code': 'LED-BANK-01', 'Account Group (Name or Code)': 'Bank Accounts', 'Opening Balance (₹)': 250000, 'Balance Type (Debit/Credit)': 'Debit', 'GSTIN (Optional)': '', 'PAN (Optional)': '' }
    ]
  },
  {
    id: 'assets',
    name: 'Fixed Assets Inventory',
    category: 'Inventory',
    icon: Cpu,
    sheetKey: 'Assets',
    dependencyOrder: 12,
    description: 'Machinery, vehicles, electricals, precision tools and office assets',
    api: assetsApi,
    fetchFn: (params) => assetsApi.getAll(params),
    importFn: (data) => assetsApi.bulkImport(data),
    pageLink: '/assets-inventory',
    columns: [
      { key: 'asset_name', label: 'Asset Name', required: true, example: 'Hydraulic Press Machine 50T' },
      { key: 'asset_category', label: 'Asset Category', required: true, example: 'Heavy Machinery & Production Line' },
      { key: 'purchase_cost', label: 'Purchase Cost (₹)', required: false, example: 850000 },
      { key: 'purchase_date', label: 'Purchase Date (YYYY-MM-DD)', required: false, example: '2023-04-10' },
      { key: 'location', label: 'Plant / Bay Location', required: false, example: 'Plant 1 - Shop Floor Bay 3' },
      { key: 'status', label: 'Status', required: false, example: 'ACTIVE' }
    ],
    sampleRows: [
      { 'Asset Name': 'Hydraulic Press Machine 50T', 'Asset Category': 'Heavy Machinery & Production Line', 'Purchase Cost (₹)': 850000, 'Purchase Date (YYYY-MM-DD)': '2023-04-10', 'Plant / Bay Location': 'Plant 1 - Shop Floor Bay 3', 'Status': 'ACTIVE' }
    ]
  },
  {
    id: 'services',
    name: 'Service Master',
    category: 'Master Data',
    icon: Wrench,
    sheetKey: 'Services',
    dependencyOrder: 13,
    description: 'Job-work charges, calibration, labor, SAC codes & service taxes',
    api: servicesApi,
    fetchFn: (params) => servicesApi.getAll(params),
    importFn: (data) => servicesApi.bulkImport(data),
    pageLink: '/services',
    columns: [
      { key: 'service_name', label: 'Service Name', required: true, example: 'CNC Precision Milling Job Work' },
      { key: 'service_code', label: 'Service Code', required: false, example: 'SRV-CNC-01' },
      { key: 'sac_code', label: 'SAC Code', required: false, example: '9988' },
      { key: 'unit_price', label: 'Service Rate (₹)', required: false, example: 1200 },
      { key: 'gst_rate', label: 'GST Rate (%)', required: false, example: 18 }
    ],
    sampleRows: [
      { 'Service Name': 'CNC Precision Milling Job Work', 'Service Code': 'SRV-CNC-01', 'SAC Code': '9988', 'Service Rate (₹)': 1200, 'GST Rate (%)': 18 }
    ]
  },
  {
    id: 'taxes',
    name: 'Tax Rates & Master',
    category: 'Accounting',
    icon: Percent,
    sheetKey: 'Taxes',
    dependencyOrder: 14,
    description: 'GST, IGST, TDS and Cess taxation rates',
    api: taxesApi,
    fetchFn: (params) => taxesApi.getAll(params),
    importFn: (data) => taxesApi.bulkImport(data),
    pageLink: '/tax-master',
    columns: [
      { key: 'tax_name', label: 'Tax Name', required: true, example: 'GST 18%' },
      { key: 'tax_type', label: 'Tax Type', required: false, example: 'GST' },
      { key: 'rate', label: 'Tax Percentage (%)', required: true, example: 18 },
      { key: 'description', label: 'Description', required: false, example: 'Standard Goods & Services Tax' }
    ],
    sampleRows: [
      { 'Tax Name': 'GST 18%', 'Tax Type': 'GST', 'Tax Percentage (%)': 18, 'Description': 'Standard Goods & Services Tax' },
      { 'Tax Name': 'GST 12%', 'Tax Type': 'GST', 'Tax Percentage (%)': 12, 'Description': 'Processed materials & parts' }
    ]
  }
];

// Helper: Smart detection of module from sheet name and column headers
const detectModuleForSheet = (sheetName, headers = []) => {
  const cleanName = (sheetName || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const lowerHeaders = (headers || []).map(h => String(h).toLowerCase().replace(/[^a-z0-9]/g, ''));

  // 1. Sheet name heuristic
  if (cleanName.includes('product') || cleanName.includes('finishedgood')) return 'products';
  if (cleanName.includes('rawmaterial') || cleanName.includes('materialmaster')) return 'raw_materials';
  if (cleanName.includes('vendor') || cleanName.includes('supplier')) return 'vendors';
  if (cleanName.includes('customer') || cleanName.includes('client') || cleanName.includes('debtor')) return 'customers';
  if (cleanName.includes('grn') || cleanName.includes('goodsreceipt')) return 'grn';
  if (cleanName.includes('inventory') || cleanName.includes('stockin') || cleanName.includes('stockopening')) return 'raw_material_inventory';
  if (cleanName.includes('ledger') || cleanName.includes('chartofaccount')) return 'ledgers';
  if (cleanName.includes('employee') || cleanName.includes('staff')) return 'employees';
  if (cleanName.includes('department')) return 'departments';
  if (cleanName.includes('role') || cleanName.includes('designation')) return 'roles';
  if (cleanName.includes('branch') || cleanName.includes('plant')) return 'branches';
  if (cleanName.includes('asset')) return 'assets';
  if (cleanName.includes('service')) return 'services';
  if (cleanName.includes('tax')) return 'taxes';

  // 2. Column signature heuristic (for arbitrary names like "Sheet1", "BatchData", etc.)
  const has = (key) => lowerHeaders.some(h => h.includes(key));
  if (has('receivedquantity') || (has('batchnumber') && has('invoicenumber'))) return 'grn';
  if (has('rawmaterial') && has('warehouse')) return 'raw_material_inventory';
  if (has('productname') || (has('sellingprice') && has('hsn'))) return 'products';
  if (has('materialname') || has('materialcode')) return 'raw_materials';
  if (has('vendorname') || has('paymentterms')) return 'vendors';
  if (has('tradename') || has('legalname') || has('creditlimit')) return 'customers';
  if (has('ledgername') || has('openingbalance') || has('groupname')) return 'ledgers';
  if (has('firstname') && (has('employeecode') || has('dateofjoining'))) return 'employees';
  if (has('departmentname')) return 'departments';
  if (has('rolename')) return 'roles';
  if (has('branchname')) return 'branches';
  if (has('assetname')) return 'assets';
  if (has('servicename')) return 'services';
  if (has('taxname')) return 'taxes';

  return 'products'; // safe default
};

const DataImportExportHub = () => {
  const { user, isSuperAdmin, isCompanyAdmin, isBranchAdmin } = useAuth();

  // Active Hub View
  const [activeTab, setActiveTab] = useState('multi-sheet-import'); // 'multi-sheet-import', 'module-hub', 'multi-sheet-export'
  const [selectedCategory, setSelectedCategory] = useState('All');
  const [searchFilter, setSearchFilter] = useState('');

  // Scope State
  const [selectedCompanyId, setSelectedCompanyId] = useState(user?.company_id || '');
  const [selectedBranchId, setSelectedBranchId] = useState(user?.branch_id || '');
  const [companiesList, setCompaniesList] = useState([]);
  const [branchesList, setBranchesList] = useState([]);

  // Multi-Sheet Import State
  const [parsedWorkbook, setParsedWorkbook] = useState(null);
  const [sheetsList, setSheetsList] = useState([]);
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [isExecutingMultiImport, setIsExecutingMultiImport] = useState(false);
  const [executionProgress, setExecutionProgress] = useState({ current: 0, total: 0, currentSheet: '' });
  const [expandedSheetId, setExpandedSheetId] = useState(null);
  const fileInputRef = useRef(null);

  // Single Module Modal State (for one-by-one import)
  const [activeModalModule, setActiveModalModule] = useState(null);

  // Multi-Sheet Export State
  const [selectedExportModules, setSelectedExportModules] = useState(MODULE_REGISTRY.map(m => m.id));
  const [isExporting, setIsExporting] = useState(false);
  const [exportIncludeData, setExportIncludeData] = useState(true);

  // Load scope data
  useEffect(() => {
    const fetchScopeData = async () => {
      try {
        if (isSuperAdmin) {
          const compRes = await companiesApi.getAll();
          setCompaniesList(compRes.data.data || compRes.data || []);
        }
        const branchRes = await branchesApi.getAll();
        setBranchesList(branchRes.data.data || branchRes.data || []);
      } catch (err) {
        console.error('Error loading scopes:', err);
      }
    };
    fetchScopeData();
  }, [isSuperAdmin]);

  // Handle Multi-Sheet File Upload & Instant Analysis
  const handleFileUpload = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setIsAnalyzing(true);
    const reader = new FileReader();

    reader.onload = (evt) => {
      try {
        const data = new Uint8Array(evt.target.result);
        const workbook = XLSX.read(data, { type: 'array' });

        if (!workbook.SheetNames || workbook.SheetNames.length === 0) {
          toast.error('The selected Excel workbook contains no sheets.');
          setIsAnalyzing(false);
          return;
        }

        const analyzed = workbook.SheetNames.map((sheetName, index) => {
          const worksheet = workbook.Sheets[sheetName];
          const rawRows = XLSX.utils.sheet_to_json(worksheet, { defval: '' });
          const headers = rawRows.length > 0 ? Object.keys(rawRows[0]) : [];
          const detectedModKey = detectModuleForSheet(sheetName, headers);
          const targetModule = MODULE_REGISTRY.find(m => m.id === detectedModKey) || MODULE_REGISTRY[0];

          // Column matching confidence
          const targetColKeys = targetModule.columns.map(c => c.key.toLowerCase().replace(/[^a-z0-9]/g, ''));
          const targetColLabels = targetModule.columns.map(c => c.label.toLowerCase().replace(/[^a-z0-9]/g, ''));
          const matchedCount = headers.filter(h => {
            const clean = h.toLowerCase().replace(/[^a-z0-9]/g, '');
            return targetColKeys.includes(clean) || targetColLabels.includes(clean);
          }).length;

          return {
            id: `sheet-${index}`,
            sheetName,
            rowCount: rawRows.length,
            headers,
            rows: rawRows,
            targetModuleId: targetModKey,
            matchedColumnCount: matchedCount,
            totalTargetColumns: targetModule.columns.length,
            status: 'ready', // 'ready' | 'importing' | 'success' | 'error'
            resultMessage: '',
            importedCount: 0,
            errors: []
          };
        });

        setParsedWorkbook({
          fileName: file.name,
          fileSize: (file.size / 1024).toFixed(1) + ' KB',
          totalSheets: analyzed.length,
          totalRows: analyzed.reduce((sum, s) => sum + s.rowCount, 0)
        });
        setSheetsList(analyzed);
        if (analyzed.length > 0) setExpandedSheetId(analyzed[0].id);
        toast.success(`Parsed workbook: ${analyzed.length} sheet(s) and ${analyzed.reduce((sum, s) => sum + s.rowCount, 0)} total rows!`);
      } catch (err) {
        console.error('Failed to parse workbook:', err);
        toast.error('Error reading Excel workbook: ' + (err.message || 'Invalid format'));
      } finally {
        setIsAnalyzing(false);
      }
    };

    reader.readAsArrayBuffer(file);
  };

  // Change target module for a sheet
  const handleTargetModuleChange = (sheetId, newModuleId) => {
    setSheetsList(prev => prev.map(sheet => {
      if (sheet.id !== sheetId) return sheet;
      const targetMod = MODULE_REGISTRY.find(m => m.id === newModuleId);
      const targetColKeys = targetMod ? targetMod.columns.map(c => c.key.toLowerCase().replace(/[^a-z0-9]/g, '')) : [];
      const targetColLabels = targetMod ? targetMod.columns.map(c => c.label.toLowerCase().replace(/[^a-z0-9]/g, '')) : [];
      const matched = sheet.headers.filter(h => {
        const clean = h.toLowerCase().replace(/[^a-z0-9]/g, '');
        return targetColKeys.includes(clean) || targetColLabels.includes(clean);
      }).length;

      return {
        ...sheet,
        targetModuleId: newModuleId,
        matchedColumnCount: matched,
        totalTargetColumns: targetMod ? targetMod.columns.length : 0
      };
    }));
  };

  // Import a single sheet from the workbook
  const handleImportSingleSheet = async (sheetId) => {
    const sheet = sheetsList.find(s => s.id === sheetId);
    if (!sheet || sheet.rowCount === 0) {
      toast.error('Sheet has no data rows to import.');
      return;
    }

    const mod = MODULE_REGISTRY.find(m => m.id === sheet.targetModuleId);
    if (!mod) {
      toast.error('No valid target table selected.');
      return;
    }

    setSheetsList(prev => prev.map(s => s.id === sheetId ? { ...s, status: 'importing' } : s));

    try {
      const payload = {
        items: sheet.rows,
        company_id: selectedCompanyId || user?.company_id,
        branch_id: (selectedBranchId && selectedBranchId !== 'all') ? selectedBranchId : (user?.branch_id || null)
      };

      const res = await mod.importFn(payload);
      if (res?.data?.success) {
        const count = res.data.count || res.data.imported_count || sheet.rowCount;
        setSheetsList(prev => prev.map(s => s.id === sheetId ? {
          ...s,
          status: 'success',
          importedCount: count,
          resultMessage: res.data.message || `Successfully imported ${count} records!`,
          errors: []
        } : s));
        toast.success(`Sheet "${sheet.sheetName}" imported (${count} records)!`);
      } else {
        setSheetsList(prev => prev.map(s => s.id === sheetId ? {
          ...s,
          status: 'error',
          resultMessage: res?.data?.message || 'Import failed.',
          errors: res?.data?.errors || []
        } : s));
        toast.error(`Sheet "${sheet.sheetName}" import failed.`);
      }
    } catch (err) {
      const msg = err.response?.data?.message || err.message || 'Import error';
      const errList = err.response?.data?.errors || [];
      setSheetsList(prev => prev.map(s => s.id === sheetId ? {
        ...s,
        status: 'error',
        resultMessage: msg,
        errors: errList
      } : s));
      toast.error(`Error importing "${sheet.sheetName}": ${msg}`);
    }
  };

  // Run Automated Multi-Sheet Import in Dependency Order
  const handleRunAllMultiSheetImport = async () => {
    if (!sheetsList || sheetsList.length === 0) {
      toast.error('No sheets loaded to import.');
      return;
    }

    // Sort sheets by dependency order so parents are created first
    const sortedSheets = [...sheetsList].sort((a, b) => {
      const modA = MODULE_REGISTRY.find(m => m.id === a.targetModuleId);
      const modB = MODULE_REGISTRY.find(m => m.id === b.targetModuleId);
      return (modA?.dependencyOrder || 99) - (modB?.dependencyOrder || 99);
    });

    setIsExecutingMultiImport(true);
    let totalImported = 0;
    let failedSheetsCount = 0;

    for (let i = 0; i < sortedSheets.length; i++) {
      const sheet = sortedSheets[i];
      setExecutionProgress({
        current: i + 1,
        total: sortedSheets.length,
        currentSheet: sheet.sheetName
      });

      if (sheet.rowCount === 0) continue;

      const mod = MODULE_REGISTRY.find(m => m.id === sheet.targetModuleId);
      if (!mod) continue;

      setSheetsList(prev => prev.map(s => s.id === sheet.id ? { ...s, status: 'importing' } : s));

      try {
        const payload = {
          items: sheet.rows,
          company_id: selectedCompanyId || user?.company_id,
          branch_id: (selectedBranchId && selectedBranchId !== 'all') ? selectedBranchId : (user?.branch_id || null)
        };

        const res = await mod.importFn(payload);
        if (res?.data?.success) {
          const count = res.data.count || res.data.imported_count || sheet.rowCount;
          totalImported += count;
          setSheetsList(prev => prev.map(s => s.id === sheet.id ? {
            ...s,
            status: 'success',
            importedCount: count,
            resultMessage: res.data.message || `Successfully imported ${count} records!`,
            errors: []
          } : s));
        } else {
          failedSheetsCount++;
          setSheetsList(prev => prev.map(s => s.id === sheet.id ? {
            ...s,
            status: 'error',
            resultMessage: res?.data?.message || 'Import failed.',
            errors: res?.data?.errors || []
          } : s));
        }
      } catch (err) {
        failedSheetsCount++;
        const msg = err.response?.data?.message || err.message || 'Import error';
        setSheetsList(prev => prev.map(s => s.id === sheet.id ? {
          ...s,
          status: 'error',
          resultMessage: msg,
          errors: err.response?.data?.errors || []
        } : s));
      }
    }

    setIsExecutingMultiImport(false);
    if (failedSheetsCount === 0) {
      toast.success(`All ${sortedSheets.length} sheet(s) imported successfully! (${totalImported} total records)`);
    } else {
      toast.error(`Import finished with ${failedSheetsCount} sheet issue(s). Check sheet results below.`);
    }
  };

  // Download Multi-Sheet Blank Template Pack
  const handleDownloadMasterTemplatePack = () => {
    try {
      const wb = XLSX.utils.book_new();

      MODULE_REGISTRY.forEach(mod => {
        const ws = XLSX.utils.json_to_sheet(mod.sampleRows || []);
        // Set column widths
        const colWidths = mod.columns.map(c => ({ wch: Math.max(c.label.length, 16) }));
        ws['!cols'] = colWidths;
        XLSX.utils.book_append_sheet(wb, ws, mod.sheetKey.slice(0, 31));
      });

      XLSX.writeFile(wb, `Enterprise_ERP_MultiSheet_Templates_${new Date().toISOString().split('T')[0]}.xlsx`);
      toast.success('Downloaded complete multi-sheet Excel template workbook!');
    } catch (err) {
      console.error(err);
      toast.error('Failed to generate template workbook: ' + err.message);
    }
  };

  // Download Single Module Template
  const handleDownloadSingleTemplate = (mod) => {
    try {
      const wb = XLSX.utils.book_new();
      const ws = XLSX.utils.json_to_sheet(mod.sampleRows || []);
      const colWidths = mod.columns.map(c => ({ wch: Math.max(c.label.length, 18) }));
      ws['!cols'] = colWidths;
      XLSX.utils.book_append_sheet(wb, ws, mod.sheetKey.slice(0, 31));
      XLSX.writeFile(wb, `Template_${mod.sheetKey}_${new Date().toISOString().split('T')[0]}.xlsx`);
      toast.success(`Downloaded template for ${mod.name}!`);
    } catch (err) {
      console.error(err);
      toast.error('Download failed: ' + err.message);
    }
  };

  // Export Single Module Live Data
  const handleExportSingleModule = async (mod) => {
    try {
      toast.loading(`Fetching ${mod.name} data...`, { id: `exp-${mod.id}` });
      const params = {};
      if (selectedCompanyId) params.company_id = selectedCompanyId;
      if (selectedBranchId && selectedBranchId !== 'all') params.branch_id = selectedBranchId;
      params.limit = 10000;

      const res = await mod.fetchFn(params);
      const items = res?.data?.data || res?.data?.items || res?.data?.records || (Array.isArray(res?.data) ? res.data : []);

      if (!items || items.length === 0) {
        toast.dismiss(`exp-${mod.id}`);
        toast.error(`No records found to export for ${mod.name}.`);
        return;
      }

      const wb = XLSX.utils.book_new();
      const ws = XLSX.utils.json_to_sheet(items);
      XLSX.utils.book_append_sheet(wb, ws, mod.sheetKey.slice(0, 31));
      XLSX.writeFile(wb, `${mod.sheetKey}_Export_${new Date().toISOString().split('T')[0]}.xlsx`);
      toast.dismiss(`exp-${mod.id}`);
      toast.success(`Exported ${items.length} records from ${mod.name}!`);
    } catch (err) {
      console.error(err);
      toast.dismiss(`exp-${mod.id}`);
      toast.error(`Export failed for ${mod.name}: ` + (err.response?.data?.message || err.message));
    }
  };

  // Export Selected Modules into One Multi-Sheet Excel Workbook
  const handleExportMultiSheetWorkbook = async () => {
    if (selectedExportModules.length === 0) {
      toast.error('Please select at least one module to export.');
      return;
    }

    setIsExporting(true);
    toast.loading('Compiling multi-sheet Excel workbook...', { id: 'master-exp' });

    try {
      const wb = XLSX.utils.book_new();
      let totalExportedSheets = 0;
      let totalExportedRecords = 0;

      for (const modId of selectedExportModules) {
        const mod = MODULE_REGISTRY.find(m => m.id === modId);
        if (!mod) continue;

        let rows = [];
        if (exportIncludeData) {
          try {
            const params = {};
            if (selectedCompanyId) params.company_id = selectedCompanyId;
            if (selectedBranchId && selectedBranchId !== 'all') params.branch_id = selectedBranchId;
            params.limit = 10000;

            const res = await mod.fetchFn(params);
            rows = res?.data?.data || res?.data?.items || res?.data?.records || (Array.isArray(res?.data) ? res.data : []);
          } catch (e) {
            console.warn(`Could not fetch live data for ${mod.name}, using template samples.`);
            rows = mod.sampleRows || [];
          }
        } else {
          rows = mod.sampleRows || [];
        }

        const ws = XLSX.utils.json_to_sheet(rows.length > 0 ? rows : [{ Note: 'No records available' }]);
        XLSX.utils.book_append_sheet(wb, ws, mod.sheetKey.slice(0, 31));
        totalExportedSheets++;
        totalExportedRecords += rows.length;
      }

      XLSX.writeFile(wb, `Enterprise_ERP_MultiSheet_Export_${new Date().toISOString().split('T')[0]}.xlsx`);
      toast.dismiss('master-exp');
      toast.success(`Generated workbook with ${totalExportedSheets} sheets (${totalExportedRecords} total rows)!`);
    } catch (err) {
      console.error(err);
      toast.dismiss('master-exp');
      toast.error('Failed to create multi-sheet export: ' + err.message);
    } finally {
      setIsExporting(false);
    }
  };

  // Filter modules for one-by-one tab
  const filteredModules = useMemo(() => {
    return MODULE_REGISTRY.filter(m => {
      const matchCat = selectedCategory === 'All' || m.category === selectedCategory;
      const matchSearch = !searchFilter || 
        m.name.toLowerCase().includes(searchFilter.toLowerCase()) ||
        m.description.toLowerCase().includes(searchFilter.toLowerCase());
      return matchCat && matchSearch;
    });
  }, [selectedCategory, searchFilter]);

  return (
    <div className="min-h-screen bg-slate-50/60 p-4 sm:p-6 lg:p-8 space-y-6">
      {/* Top Banner Header */}
      <div className="bg-white rounded-2xl border border-slate-200/80 shadow-sm p-6 relative overflow-hidden">
        <div className="absolute top-0 left-0 right-0 h-1 bg-gradient-to-r from-blue-600 via-indigo-600 to-emerald-500" />
        
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-6">
          <div className="space-y-1.5">
            <div className="flex items-center gap-3">
              <div className="w-12 h-12 rounded-xl bg-blue-50 border border-blue-100 flex items-center justify-center text-blue-600 shadow-sm">
                <FileSpreadsheet className="w-6 h-6" />
              </div>
              <div>
                <div className="flex items-center gap-2">
                  <h1 className="text-2xl font-bold text-slate-900 tracking-tight">
                    Universal Data Import & Export Hub
                  </h1>
                  <span className="px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">
                    Multi-Sheet Active
                  </span>
                </div>
                <p className="text-xs sm:text-sm text-slate-500">
                  Read, analyze & ingest multi-sheet Excel files into respective tables with smart foreign key resolution (PAN, GSTIN, Code, Name).
                </p>
              </div>
            </div>
          </div>

          {/* Scope Selectors & Master Template */}
          <div className="flex flex-wrap items-center gap-3">
            {isSuperAdmin && companiesList.length > 0 && (
              <div className="flex items-center gap-1.5 bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs">
                <Building2 className="w-3.5 h-3.5 text-slate-500" />
                <select
                  value={selectedCompanyId}
                  onChange={(e) => setSelectedCompanyId(e.target.value)}
                  className="bg-transparent font-medium text-slate-700 focus:outline-none"
                >
                  <option value="">All Companies</option>
                  {companiesList.map(c => (
                    <option key={c.company_id} value={c.company_id}>{c.company_name}</option>
                  ))}
                </select>
              </div>
            )}

            {branchesList.length > 0 && (
              <div className="flex items-center gap-1.5 bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs">
                <Building className="w-3.5 h-3.5 text-slate-500" />
                <select
                  value={selectedBranchId}
                  onChange={(e) => setSelectedBranchId(e.target.value)}
                  className="bg-transparent font-medium text-slate-700 focus:outline-none"
                >
                  <option value="all">All Branches</option>
                  {branchesList.map(b => (
                    <option key={b.branch_id} value={b.branch_id}>{b.branch_name}</option>
                  ))}
                </select>
              </div>
            )}

            <button
              onClick={handleDownloadMasterTemplatePack}
              className="flex items-center gap-2 px-3.5 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-semibold rounded-lg border border-slate-200 transition"
              title="Download an Excel workbook with all 15 module sheets pre-formatted with sample data"
            >
              <Download className="w-3.5 h-3.5 text-blue-600" />
              Download Master Template Pack
            </button>
          </div>
        </div>

        {/* Navigation Tabs */}
        <div className="flex border-b border-slate-200 mt-6 gap-2 sm:gap-6 text-xs sm:text-sm font-semibold">
          <button
            onClick={() => setActiveTab('multi-sheet-import')}
            className={`pb-3 px-2 flex items-center gap-2 border-b-2 transition ${
              activeTab === 'multi-sheet-import'
                ? 'border-blue-600 text-blue-600'
                : 'border-transparent text-slate-500 hover:text-slate-800'
            }`}
          >
            <UploadCloud className="w-4 h-4" />
            Multi-Sheet Workbook Ingestion
            {sheetsList.length > 0 && (
              <span className="px-2 py-0.5 rounded-full text-[10px] bg-blue-100 text-blue-700">
                {sheetsList.length} Sheets
              </span>
            )}
          </button>

          <button
            onClick={() => setActiveTab('module-hub')}
            className={`pb-3 px-2 flex items-center gap-2 border-b-2 transition ${
              activeTab === 'module-hub'
                ? 'border-blue-600 text-blue-600'
                : 'border-transparent text-slate-500 hover:text-slate-800'
            }`}
          >
            <Layers className="w-4 h-4" />
            Individual Module Hub (One-by-One)
            <span className="px-2 py-0.5 rounded-full text-[10px] bg-slate-100 text-slate-600">
              {MODULE_REGISTRY.length} Tables
            </span>
          </button>

          <button
            onClick={() => setActiveTab('multi-sheet-export')}
            className={`pb-3 px-2 flex items-center gap-2 border-b-2 transition ${
              activeTab === 'multi-sheet-export'
                ? 'border-blue-600 text-blue-600'
                : 'border-transparent text-slate-500 hover:text-slate-800'
            }`}
          >
            <Download className="w-4 h-4" />
            Unified Multi-Sheet Exporter
          </button>
        </div>
      </div>

      {/* ============================================================== */}
      {/* TAB 1: MULTI-SHEET MASTER IMPORT (READ, ANALYZE & INSERT)     */}
      {/* ============================================================== */}
      {activeTab === 'multi-sheet-import' && (
        <div className="space-y-6">
          {/* File Upload Dropzone */}
          <div className="bg-white rounded-2xl border-2 border-dashed border-slate-300 hover:border-blue-500 transition p-8 text-center bg-slate-50/40">
            <input
              type="file"
              ref={fileInputRef}
              onChange={handleFileUpload}
              accept=".xlsx, .xls, .csv"
              className="hidden"
            />

            <div className="max-w-md mx-auto space-y-3">
              <div className="w-14 h-14 bg-blue-50 rounded-2xl flex items-center justify-center mx-auto text-blue-600 border border-blue-100 shadow-sm">
                <UploadCloud className="w-7 h-7" />
              </div>
              <div>
                <h3 className="text-base font-bold text-slate-900">
                  Upload Multi-Sheet Excel File or Big Data Workbook
                </h3>
                <p className="text-xs text-slate-500 mt-1">
                  Upload a single Excel file (.xlsx, .xls) containing multiple sheets (e.g. Products, Vendors, Customers, Inventory, GRN). The system will read all sheets and map them to their respective tables.
                </p>
              </div>

              <div className="flex items-center justify-center gap-3 pt-2">
                <button
                  onClick={() => fileInputRef.current?.click()}
                  disabled={isAnalyzing}
                  className="px-5 py-2.5 bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold rounded-xl shadow-sm transition flex items-center gap-2 disabled:opacity-50"
                >
                  <FileSpreadsheet className="w-4 h-4" />
                  {isAnalyzing ? 'Analyzing Workbook...' : 'Select Excel Workbook'}
                </button>
                <button
                  onClick={handleDownloadMasterTemplatePack}
                  className="px-4 py-2.5 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold rounded-xl border border-slate-200 transition"
                >
                  Download Sample Workbook
                </button>
              </div>
            </div>
          </div>

          {/* Analysis Dashboard (If file loaded) */}
          {parsedWorkbook && (
            <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-6 space-y-6">
              {/* Header Bar */}
              <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 pb-4 border-b border-slate-100">
                <div>
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-bold uppercase tracking-wider text-slate-400">File Analysis</span>
                    <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-blue-50 text-blue-700 border border-blue-200">
                      {parsedWorkbook.fileName} ({parsedWorkbook.fileSize})
                    </span>
                  </div>
                  <h2 className="text-lg font-bold text-slate-900 mt-0.5">
                    Detected {parsedWorkbook.totalSheets} Sheet(s) • {parsedWorkbook.totalRows.toLocaleString()} Total Records
                  </h2>
                </div>

                <div className="flex items-center gap-2.5">
                  <button
                    onClick={() => {
                      setParsedWorkbook(null);
                      setSheetsList([]);
                      if (fileInputRef.current) fileInputRef.current.value = '';
                    }}
                    className="px-3.5 py-2 bg-slate-100 hover:bg-slate-200 text-slate-600 text-xs font-semibold rounded-lg transition"
                  >
                    Clear Workbook
                  </button>

                  <button
                    onClick={handleRunAllMultiSheetImport}
                    disabled={isExecutingMultiImport || sheetsList.length === 0}
                    className="px-5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold rounded-lg shadow-sm transition flex items-center gap-2 disabled:opacity-50"
                  >
                    <Play className="w-4 h-4" />
                    {isExecutingMultiImport ? 'Importing In Dependency Order...' : 'Run Automated Multi-Sheet Import'}
                  </button>
                </div>
              </div>

              {/* Live Progress Bar (During execution) */}
              {isExecutingMultiImport && (
                <div className="p-4 bg-emerald-50/80 border border-emerald-200 rounded-xl space-y-2">
                  <div className="flex justify-between text-xs font-bold text-emerald-800">
                    <span>
                      Importing Step {executionProgress.current} of {executionProgress.total}: &quot;{executionProgress.currentSheet}&quot;
                    </span>
                    <span>{Math.round((executionProgress.current / executionProgress.total) * 100)}%</span>
                  </div>
                  <div className="w-full bg-emerald-200 rounded-full h-2 overflow-hidden">
                    <div 
                      className="bg-emerald-600 h-2 transition-all duration-300"
                      style={{ width: `${(executionProgress.current / executionProgress.total) * 100}%` }}
                    />
                  </div>
                </div>
              )}

              {/* Dependency Order Info Box */}
              <div className="p-3 bg-blue-50/70 border border-blue-200 rounded-xl flex items-start gap-2.5 text-xs text-blue-900">
                <Info className="w-4 h-4 text-blue-600 flex-shrink-0 mt-0.5" />
                <div>
                  <span className="font-bold">Smart Dependency Ordering Active: </span>
                  Parent tables (Branches, Roles, Departments, Employees, Vendors, Customers) are inserted first, followed by Catalogs (Raw Materials, Products), and then Transactional &amp; Inventory records (Inventory, GRN, Ledgers). Foreign key relations link automatically via PAN, GSTIN, Code, or Name.
                </div>
              </div>

              {/* Sheets Cards List */}
              <div className="space-y-4">
                {sheetsList.map((sheet, index) => {
                  const targetMod = MODULE_REGISTRY.find(m => m.id === sheet.targetModuleId) || MODULE_REGISTRY[0];
                  const Icon = targetMod.icon;
                  const isExpanded = expandedSheetId === sheet.id;

                  return (
                    <div
                      key={sheet.id}
                      className={`rounded-xl border transition ${
                        sheet.status === 'success'
                          ? 'border-emerald-200 bg-emerald-50/20'
                          : sheet.status === 'error'
                          ? 'border-rose-200 bg-rose-50/20'
                          : sheet.status === 'importing'
                          ? 'border-blue-300 bg-blue-50/30 ring-1 ring-blue-300'
                          : 'border-slate-200 bg-white hover:border-slate-300'
                      }`}
                    >
                      {/* Sheet Header Row */}
                      <div className="p-4 flex flex-col md:flex-row items-start md:items-center justify-between gap-4">
                        <div className="flex items-center gap-3">
                          <span className="w-7 h-7 rounded-lg bg-slate-100 text-slate-700 font-bold text-xs flex items-center justify-center">
                            #{index + 1}
                          </span>
                          <div>
                            <div className="flex items-center gap-2">
                              <h3 className="text-sm font-bold text-slate-900">
                                Sheet: &quot;{sheet.sheetName}&quot;
                              </h3>
                              <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-slate-100 text-slate-700">
                                {sheet.rowCount} rows
                              </span>
                            </div>
                            <p className="text-[11px] text-slate-500 mt-0.5">
                              {sheet.headers.length} columns detected ({sheet.matchedColumnCount}/{sheet.totalTargetColumns} mapped to target table)
                            </p>
                          </div>
                        </div>

                        {/* Target Table Dropdown & Actions */}
                        <div className="flex flex-wrap items-center gap-2.5 w-full md:w-auto justify-end">
                          <div className="flex items-center gap-2 bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs">
                            <span className="text-slate-500 font-medium">Insert Into:</span>
                            <div className="flex items-center gap-1.5 font-bold text-slate-800">
                              <Icon className="w-3.5 h-3.5 text-blue-600" />
                              <select
                                value={sheet.targetModuleId}
                                onChange={(e) => handleTargetModuleChange(sheet.id, e.target.value)}
                                disabled={sheet.status === 'importing' || isExecutingMultiImport}
                                className="bg-transparent font-semibold text-slate-800 focus:outline-none"
                              >
                                {MODULE_REGISTRY.map(m => (
                                  <option key={m.id} value={m.id}>{m.name} ({m.category})</option>
                                ))}
                              </select>
                            </div>
                          </div>

                          {/* Status Badge */}
                          {sheet.status === 'success' && (
                            <span className="px-2.5 py-1 rounded-lg text-xs font-bold bg-emerald-100 text-emerald-800 flex items-center gap-1">
                              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                              Imported ({sheet.importedCount})
                            </span>
                          )}
                          {sheet.status === 'error' && (
                            <span className="px-2.5 py-1 rounded-lg text-xs font-bold bg-rose-100 text-rose-800 flex items-center gap-1">
                              <AlertCircle className="w-3.5 h-3.5 text-rose-600" />
                              Failed
                            </span>
                          )}
                          {sheet.status === 'importing' && (
                            <span className="px-2.5 py-1 rounded-lg text-xs font-bold bg-blue-100 text-blue-800 flex items-center gap-1 animate-pulse">
                              <RefreshCw className="w-3.5 h-3.5 text-blue-600 animate-spin" />
                              Importing...
                            </span>
                          )}

                          {/* Action Buttons */}
                          <button
                            onClick={() => handleImportSingleSheet(sheet.id)}
                            disabled={sheet.status === 'importing' || isExecutingMultiImport || sheet.rowCount === 0}
                            className="px-3 py-1.5 bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold rounded-lg transition disabled:opacity-50"
                          >
                            Import This Sheet
                          </button>

                          <button
                            onClick={() => setExpandedSheetId(isExpanded ? null : sheet.id)}
                            className="p-1.5 text-slate-400 hover:text-slate-700 hover:bg-slate-100 rounded-lg transition"
                            title={isExpanded ? 'Collapse Preview' : 'Expand Data Preview'}
                          >
                            {isExpanded ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                          </button>
                        </div>
                      </div>

                      {/* Error or Success Notice */}
                      {sheet.resultMessage && (
                        <div className={`mx-4 mb-3 p-2.5 rounded-lg text-xs ${
                          sheet.status === 'success' ? 'bg-emerald-50 text-emerald-800 border border-emerald-200' : 'bg-rose-50 text-rose-800 border border-rose-200'
                        }`}>
                          <div className="font-semibold">{sheet.resultMessage}</div>
                          {sheet.errors && sheet.errors.length > 0 && (
                            <ul className="list-disc pl-5 mt-1 space-y-0.5 text-[11px]">
                              {sheet.errors.map((err, errIdx) => (
                                <li key={errIdx}>{typeof err === 'string' ? err : JSON.stringify(err)}</li>
                              ))}
                            </ul>
                          )}
                        </div>
                      )}

                      {/* Expanded Data Preview */}
                      {isExpanded && (
                        <div className="border-t border-slate-100 p-4 bg-slate-50/50 space-y-3">
                          <div className="flex items-center justify-between text-xs">
                            <span className="font-bold text-slate-700">First 5 Rows Preview:</span>
                            <span className="text-[11px] text-slate-500">
                              Target Table: <span className="font-bold text-slate-800">{targetMod.name}</span>
                            </span>
                          </div>

                          <div className="overflow-x-auto border border-slate-200 rounded-lg bg-white">
                            <table className="w-full text-left text-[11px]">
                              <thead className="bg-slate-100 text-slate-700 font-semibold border-b border-slate-200">
                                <tr>
                                  <th className="py-2 px-3 w-8">#</th>
                                  {sheet.headers.slice(0, 10).map((h, hIdx) => (
                                    <th key={hIdx} className="py-2 px-3 whitespace-nowrap">{h}</th>
                                  ))}
                                  {sheet.headers.length > 10 && (
                                    <th className="py-2 px-3 text-slate-400 font-normal">
                                      +{sheet.headers.length - 10} more cols
                                    </th>
                                  )}
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-slate-100 text-slate-600">
                                {sheet.rows.slice(0, 5).map((row, rIdx) => (
                                  <tr key={rIdx} className="hover:bg-slate-50/60">
                                    <td className="py-1.5 px-3 font-semibold text-slate-400">{rIdx + 1}</td>
                                    {sheet.headers.slice(0, 10).map((h, hIdx) => (
                                      <td key={hIdx} className="py-1.5 px-3 max-w-[200px] truncate">
                                        {String(row[h] ?? '')}
                                      </td>
                                    ))}
                                    {sheet.headers.length > 10 && <td className="py-1.5 px-3 text-slate-400">...</td>}
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}

      {/* ============================================================== */}
      {/* TAB 2: INDIVIDUAL MODULE HUB ("ONE-BY-ONE ON ONE PAGE")        */}
      {/* ============================================================== */}
      {activeTab === 'module-hub' && (
        <div className="space-y-6">
          {/* Filter Bar */}
          <div className="flex flex-col sm:flex-row items-center justify-between gap-4 bg-white p-4 rounded-xl border border-slate-200 shadow-sm">
            <div className="flex items-center gap-2 overflow-x-auto w-full sm:w-auto pb-1 sm:pb-0">
              {['All', 'Master Data', 'Inventory', 'Commercial', 'HR & Org', 'Accounting'].map(cat => (
                <button
                  key={cat}
                  onClick={() => setSelectedCategory(cat)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition whitespace-nowrap ${
                    selectedCategory === cat
                      ? 'bg-blue-600 text-white shadow-sm'
                      : 'bg-slate-100 hover:bg-slate-200 text-slate-600'
                  }`}
                >
                  {cat}
                </button>
              ))}
            </div>

            <div className="relative w-full sm:w-64">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
              <input
                type="text"
                placeholder="Search tables..."
                value={searchFilter}
                onChange={(e) => setSearchFilter(e.target.value)}
                className="w-full pl-9 pr-3 py-1.5 text-xs border border-slate-200 rounded-lg focus:outline-none focus:ring-1 focus:ring-blue-500 bg-white"
              />
            </div>
          </div>

          {/* Module Grid */}
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {filteredModules.map((mod) => {
              const Icon = mod.icon;

              return (
                <div
                  key={mod.id}
                  className="bg-white rounded-xl border border-slate-200 hover:border-blue-400 hover:shadow-md transition p-5 flex flex-col justify-between space-y-4"
                >
                  <div className="space-y-2.5">
                    <div className="flex items-start justify-between">
                      <div className="w-10 h-10 rounded-xl bg-blue-50 border border-blue-100 flex items-center justify-center text-blue-600">
                        <Icon className="w-5 h-5" />
                      </div>
                      <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-slate-100 text-slate-600">
                        {mod.category}
                      </span>
                    </div>

                    <div>
                      <h3 className="text-sm font-bold text-slate-900">{mod.name}</h3>
                      <p className="text-xs text-slate-500 mt-1 line-clamp-2 leading-relaxed">
                        {mod.description}
                      </p>
                    </div>

                    <div className="pt-1">
                      <span className="text-[11px] font-semibold text-slate-400">
                        {mod.columns.length} columns configured • Smart FK ready
                      </span>
                    </div>
                  </div>

                  {/* Actions Bar */}
                  <div className="pt-3 border-t border-slate-100 flex items-center gap-2">
                    <button
                      onClick={() => handleDownloadSingleTemplate(mod)}
                      className="flex-1 py-1.5 px-2 bg-slate-100 hover:bg-slate-200 text-slate-700 text-[11px] font-semibold rounded-lg transition flex items-center justify-center gap-1.5"
                      title="Download template Excel for this module"
                    >
                      <Download className="w-3.5 h-3.5 text-slate-500" />
                      Template
                    </button>

                    <button
                      onClick={() => handleExportSingleModule(mod)}
                      className="flex-1 py-1.5 px-2 bg-slate-100 hover:bg-slate-200 text-slate-700 text-[11px] font-semibold rounded-lg transition flex items-center justify-center gap-1.5"
                      title="Export current database records to Excel"
                    >
                      <FileSpreadsheet className="w-3.5 h-3.5 text-blue-600" />
                      Export
                    </button>

                    <button
                      onClick={() => setActiveModalModule(mod)}
                      className="flex-1 py-1.5 px-2 bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-bold rounded-lg transition flex items-center justify-center gap-1.5 shadow-sm"
                      title="Open Excel/Google Sheet Import modal"
                    >
                      <UploadCloud className="w-3.5 h-3.5" />
                      Import
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* ============================================================== */}
      {/* TAB 3: UNIFIED MULTI-SHEET EXPORTER                           */}
      {/* ============================================================== */}
      {activeTab === 'multi-sheet-export' && (
        <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-6 space-y-6">
          <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 pb-4 border-b border-slate-100">
            <div>
              <h2 className="text-lg font-bold text-slate-900">
                Master Multi-Sheet Excel Workbook Exporter
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Export all or selected tables into a single Excel file (.xlsx) where each table has its own dedicated sheet tab.
              </p>
            </div>

            <div className="flex items-center gap-3">
              <label className="flex items-center gap-2 text-xs font-semibold text-slate-700 cursor-pointer bg-slate-50 px-3 py-1.5 rounded-lg border border-slate-200">
                <input
                  type="checkbox"
                  checked={exportIncludeData}
                  onChange={(e) => setExportIncludeData(e.target.checked)}
                  className="rounded text-blue-600 focus:ring-blue-500"
                />
                Include Live Database Records
              </label>

              <button
                onClick={handleExportMultiSheetWorkbook}
                disabled={isExporting || selectedExportModules.length === 0}
                className="px-5 py-2.5 bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold rounded-xl shadow-sm transition flex items-center gap-2 disabled:opacity-50"
              >
                <Download className="w-4 h-4" />
                {isExporting ? 'Generating Multi-Sheet Workbook...' : `Export (${selectedExportModules.length}) Sheets to Excel`}
              </button>
            </div>
          </div>

          {/* Quick Selection Buttons */}
          <div className="flex items-center gap-2 flex-wrap text-xs">
            <span className="font-semibold text-slate-600">Quick Select:</span>
            <button
              onClick={() => setSelectedExportModules(MODULE_REGISTRY.map(m => m.id))}
              className="px-2.5 py-1 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-md font-medium"
            >
              Select All (15)
            </button>
            <button
              onClick={() => setSelectedExportModules([])}
              className="px-2.5 py-1 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-md font-medium"
            >
              Deselect All
            </button>
            <button
              onClick={() => setSelectedExportModules(MODULE_REGISTRY.filter(m => m.category === 'Master Data').map(m => m.id))}
              className="px-2.5 py-1 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-md font-medium"
            >
              Master Data Only
            </button>
            <button
              onClick={() => setSelectedExportModules(MODULE_REGISTRY.filter(m => m.category === 'Inventory').map(m => m.id))}
              className="px-2.5 py-1 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-md font-medium"
            >
              Inventory &amp; GRN Only
            </button>
            <button
              onClick={() => setSelectedExportModules(MODULE_REGISTRY.filter(m => m.category === 'Accounting').map(m => m.id))}
              className="px-2.5 py-1 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-md font-medium"
            >
              Accounting &amp; Ledgers Only
            </button>
          </div>

          {/* Module Selector Checklist */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {MODULE_REGISTRY.map(mod => {
              const isChecked = selectedExportModules.includes(mod.id);
              const Icon = mod.icon;

              return (
                <div
                  key={mod.id}
                  onClick={() => {
                    setSelectedExportModules(prev => 
                      isChecked ? prev.filter(id => id !== mod.id) : [...prev, mod.id]
                    );
                  }}
                  className={`p-3.5 rounded-xl border cursor-pointer transition flex items-center justify-between ${
                    isChecked
                      ? 'border-blue-500 bg-blue-50/40 ring-1 ring-blue-500/20'
                      : 'border-slate-200 bg-white hover:border-slate-300'
                  }`}
                >
                  <div className="flex items-center gap-3">
                    <input
                      type="checkbox"
                      checked={isChecked}
                      onChange={() => {}} // handled by parent div
                      className="rounded text-blue-600 focus:ring-blue-500"
                    />
                    <div>
                      <div className="flex items-center gap-1.5 font-bold text-xs text-slate-800">
                        <Icon className="w-3.5 h-3.5 text-blue-600" />
                        {mod.name}
                      </div>
                      <span className="text-[10px] text-slate-500">Sheet: &quot;{mod.sheetKey}&quot;</span>
                    </div>
                  </div>

                  <span className="text-[10px] font-semibold text-slate-400 bg-slate-100 px-2 py-0.5 rounded">
                    {mod.category}
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Dynamic Excel Import Modal for One-by-One Tab */}
      {activeModalModule && (
        <ExcelImportModal
          isOpen={!!activeModalModule}
          onClose={() => setActiveModalModule(null)}
          title={`Import ${activeModalModule.name}`}
          moduleName={activeModalModule.name}
          columns={activeModalModule.columns}
          sampleData={activeModalModule.sampleRows}
          onImport={async (rows) => {
            try {
              const payload = {
                items: rows,
                company_id: selectedCompanyId || user?.company_id,
                branch_id: (selectedBranchId && selectedBranchId !== 'all') ? selectedBranchId : (user?.branch_id || null)
              };
              const res = await activeModalModule.importFn(payload);
              if (res?.data?.success) {
                return {
                  success: true,
                  message: res.data.message || `Successfully imported ${rows.length} records!`
                };
              }
              return {
                success: false,
                message: res?.data?.message || 'Import failed.'
              };
            } catch (err) {
              return {
                success: false,
                message: err.response?.data?.message || err.message || 'Import error'
              };
            }
          }}
        />
      )}
    </div>
  );
};

export default DataImportExportHub;
