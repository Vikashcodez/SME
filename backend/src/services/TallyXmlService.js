import crypto from 'crypto';
import {
    validateAndPrepareGroupInput,
    getCompanyGroupsHierarchy,
    resolveGroupClassification,
    recordAccountingAudit,
    TALLY_28_PREDEFINED_GROUPS
} from './AccountGroupService.js';
import {
    validateAndPrepareLedgerInput,
    ensurePredefinedSystemLedgers,
    buildLedgerCapabilities
} from './LedgerService.js';
import {
    resolveFinancialYearForDate
} from './AccountingPosting.js';
import {
    getRecursiveGroupBalances,
    recalculateLedgerBalanceCentral,
    recalculateLedgerBalancesBatchCentral
} from './AccountingBalanceService.js';
import {
    extractTallyExportDataset,
    previewTallyXmlExport,
    buildImportFinancialImpact,
    summarizeVoucherPostings
} from './TallyExportPreviewService.js';
import {
    decodeXmlBuffer,
    escapeXml,
    scanXmlDocument,
    parseXmlToTree,
    getChildren,
    findNodes,
    getChildText,
    parseUniversalDate,
    parseDecimalAmount,
    createXmlError
} from './XmlParserCore.js';
import {
    RECOGNIZED_FORMATS,
    TALLY_ENTITY_TAGS,
    buildStructureSignature,
    detectXmlSourceFormat,
    detectUnmappedFinancialFields,
    extractWithCustomMapping
} from './XmlFormatDetector.js';

const createServiceError = createXmlError;

const VALID_MODULES = new Set([
    'AUTO_DETECT',
    'MASTER_DATA',
    'DAY_BOOK',
    'TRIAL_BALANCE',
    'BALANCE_SHEET',
    'PROFIT_AND_LOSS',
    'UNIVERSAL_XML',
    'COMBINED',
    'OPENING_BALANCES',
    'CLOSING_VALUATIONS',
    'INVENTORY',
    'CUSTOM_XML'
]);

const TALLY_GROUP_ALIASES = {
    'PRIMARY': 'PRIMARY',
    'BRANCH / DIVISIONS': 'BRANCH_DIVISIONS',
    'BRANCH/DIVISIONS': 'BRANCH_DIVISIONS',
    'CAPITAL ACCOUNT': 'CAPITAL_ACCOUNT',
    'RESERVES & SURPLUS': 'RESERVES_SURPLUS',
    'RESERVES AND SURPLUS': 'RESERVES_SURPLUS',
    'CURRENT ASSETS': 'CURRENT_ASSETS',
    'BANK ACCOUNTS': 'BANK_ACCOUNTS',
    'CASH-IN-HAND': 'CASH_IN_HAND',
    'CASH IN HAND': 'CASH_IN_HAND',
    'DEPOSITS (ASSET)': 'DEPOSITS_ASSET',
    'LOANS & ADVANCES (ASSET)': 'LOANS_ADVANCES_ASSET',
    'LOANS AND ADVANCES (ASSET)': 'LOANS_ADVANCES_ASSET',
    'STOCK-IN-HAND': 'STOCK_IN_HAND',
    'STOCK IN HAND': 'STOCK_IN_HAND',
    'SUNDRY DEBTORS': 'SUNDRY_DEBTORS',
    'CURRENT LIABILITIES': 'CURRENT_LIABILITIES',
    'DUTIES & TAXES': 'DUTIES_TAXES',
    'DUTIES AND TAXES': 'DUTIES_TAXES',
    'PROVISIONS': 'PROVISIONS',
    'SUNDRY CREDITORS': 'SUNDRY_CREDITORS',
    'FIXED ASSETS': 'FIXED_ASSETS',
    'INVESTMENTS': 'INVESTMENTS',
    'LOANS (LIABILITY)': 'LOANS_LIABILITY',
    'LOANS & ADVANCES (LIABILITY)': 'LOANS_LIABILITY',
    'LOANS AND ADVANCES (LIABILITY)': 'LOANS_LIABILITY',
    'BANK OD A/C': 'BANK_OD',
    'BANK OCC A/C': 'BANK_OD',
    'BANK OD': 'BANK_OD',
    'SECURED LOANS': 'SECURED_LOANS',
    'UNSECURED LOANS': 'UNSECURED_LOANS',
    'MISC. EXPENSES (ASSET)': 'MISC_EXPENSES_ASSET',
    'MISC EXPENSES (ASSET)': 'MISC_EXPENSES_ASSET',
    'SUSPENSE A/C': 'SUSPENSE_ACCOUNT',
    'SUSPENSE ACCOUNT': 'SUSPENSE_ACCOUNT',
    'SALES ACCOUNTS': 'SALES_ACCOUNTS',
    'PURCHASE ACCOUNTS': 'PURCHASE_ACCOUNTS',
    'DIRECT INCOMES': 'DIRECT_INCOMES',
    'INCOME (DIRECT)': 'DIRECT_INCOMES',
    'INDIRECT INCOMES': 'INDIRECT_INCOMES',
    'INCOME (INDIRECT)': 'INDIRECT_INCOMES',
    'DIRECT EXPENSES': 'DIRECT_EXPENSES',
    'EXPENSES (DIRECT)': 'DIRECT_EXPENSES',
    'INDIRECT EXPENSES': 'INDIRECT_EXPENSES',
    'EXPENSES (INDIRECT)': 'INDIRECT_EXPENSES'
};

const MONTHS_MAP = {
    jan: '01', january: '01',
    feb: '02', february: '02',
    mar: '03', march: '03',
    apr: '04', april: '04',
    may: '05',
    jun: '06', june: '06',
    jul: '07', july: '07',
    aug: '08', august: '08',
    sep: '09', sept: '09', september: '09',
    oct: '10', october: '10',
    nov: '11', november: '11',
    dec: '12', december: '12'
};

/**
 * Re-exported core decoding, parsing, date and exact decimal helpers.
 */
export const decodeTallyXmlBuffer = (input) => {
    const { text, encoding, declaredEncoding } = decodeXmlBuffer(input);
    return { text, encoding, declaredEncoding };
};

export { parseXmlToTree, parseDecimalAmount };

export const parseTallyDate = (raw, preferredFormat = null) => parseUniversalDate(raw, preferredFormat);

export const parseTallyAmount = (raw, isDeemedPositive = null, defaultNegativeIsDebit = true) => {
    const p = parseDecimalAmount(raw, isDeemedPositive, defaultNegativeIsDebit);
    return {
        amount: p.amount,
        side: p.side,
        signedDebit: p.signedDebit
    };
};

const getNameFromTallyNode = (node) => {
    const attrName = node?.attrs?.NAME?.trim();
    if (attrName) return attrName;
    const directName = getChildText(node, 'NAME');
    if (directName) return directName;
    const langNode = getChildren(node, 'LANGUAGENAME.LIST')[0];
    if (langNode) {
        const nameList = getChildren(langNode, 'NAME.LIST')[0];
        if (nameList) {
            const first = getChildText(nameList, 'NAME');
            if (first) return first;
        }
    }
    return '';
};

const getAliasFromTallyNode = (node) => {
    const langNode = getChildren(node, 'LANGUAGENAME.LIST')[0];
    if (langNode) {
        const nameList = getChildren(langNode, 'NAME.LIST')[0];
        if (nameList) {
            const names = getChildren(nameList, 'NAME').map((n) => n.text.trim()).filter(Boolean);
            if (names.length > 1) return names[1];
        }
    }
    return '';
};

const normalizeCodeFromName = (name, prefix) => {
    const slug = String(name || '')
        .toUpperCase()
        .replace(/[^A-Z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 32);
    return `${prefix}-${slug || 'ITEM'}`;
};

const resolveCanonicalGroupCode = (tallyParentName = '') => {
    const cleaned = String(tallyParentName || '')
        .replace(/\u0004/g, '')
        .trim()
        .toUpperCase();
    return TALLY_GROUP_ALIASES[cleaned] || null;
};

const inferGroupNatureAndGp = (tallyGroupName = '', tallyNatureHint = '', isRevenueHint = null) => {
    const hint = String(tallyNatureHint || '').trim().toUpperCase();
    const lower = String(tallyGroupName || '').toLowerCase();
    if (hint.includes('ASSET')) return { nature: 'ASSET', affects_gross_profit: false };
    if (hint.includes('LIAB')) return { nature: 'LIABILITY', affects_gross_profit: false };
    if (hint.includes('INC')) {
        return { nature: 'INCOME', affects_gross_profit: (lower.includes('direct') && !lower.includes('indirect')) || lower.includes('sales') };
    }
    if (hint.includes('EXP')) {
        return { nature: 'EXPENSE', affects_gross_profit: (lower.includes('direct') && !lower.includes('indirect')) || lower.includes('purchase') };
    }
    if (isRevenueHint === true) {
        if (lower.includes('sales') || lower.includes('income') || lower.includes('revenue')) {
            return { nature: 'INCOME', affects_gross_profit: !lower.includes('indirect') };
        }
        return { nature: 'EXPENSE', affects_gross_profit: lower.includes('purchase') || (lower.includes('direct') && !lower.includes('indirect')) };
    }
    if (lower.includes('sales')) return { nature: 'INCOME', affects_gross_profit: true };
    if (lower.includes('purchase')) return { nature: 'EXPENSE', affects_gross_profit: true };
    if (lower.includes('indirect income') || lower.includes('other income')) return { nature: 'INCOME', affects_gross_profit: false };
    if (lower.includes('income') || lower.includes('revenue')) return { nature: 'INCOME', affects_gross_profit: true };
    if (lower.includes('direct expense') || lower.includes('cogs')) return { nature: 'EXPENSE', affects_gross_profit: true };
    if (lower.includes('expense') || lower.includes('salary') || lower.includes('rent')) return { nature: 'EXPENSE', affects_gross_profit: false };
    if (lower.includes('capital') || lower.includes('reserve') || lower.includes('liab') || lower.includes('loan') || lower.includes('creditor') || lower.includes('tax') || lower.includes('provision')) {
        return { nature: 'LIABILITY', affects_gross_profit: false };
    }
    return { nature: 'ASSET', affects_gross_profit: false };
};

const guessTallyGroupForMissingLedger = (ledgerName = '', voucherTypeName = '', isParty = false, isDr = true) => {
    const lower = ledgerName.toLowerCase();
    const vUpper = voucherTypeName.toUpperCase();
    if (lower.includes('cgst') || lower.includes('sgst') || lower.includes('igst') || lower.includes('cess') || lower.includes('gst') || lower.includes('tds') || lower.includes('tcs') || lower.includes('tax')) {
        return 'DUTIES_TAXES';
    }
    if (lower === 'cash' || lower.includes('cash in hand') || lower.includes('cash-in-hand') || lower.includes('petty cash')) {
        return 'CASH_IN_HAND';
    }
    if (lower.includes('bank') || lower.includes('hdfc') || lower.includes('icici') || lower.includes('sbi') || lower.includes('axis') || lower.includes('kotak')) {
        return 'BANK_ACCOUNTS';
    }
    if (lower.includes('sales') || (vUpper.includes('SALES') && !isParty && !isDr)) {
        return 'SALES_ACCOUNTS';
    }
    if (lower.includes('purchase') || (vUpper.includes('PURCHASE') && !isParty && isDr)) {
        return 'PURCHASE_ACCOUNTS';
    }
    if (isParty || (vUpper.includes('SALES') && isDr) || (vUpper.includes('RECEIPT') && !isDr)) {
        if (vUpper.includes('PURCHASE') || vUpper.includes('PAYMENT')) return 'SUNDRY_CREDITORS';
        return 'SUNDRY_DEBTORS';
    }
    if (isDr) return 'INDIRECT_EXPENSES';
    return 'INDIRECT_INCOMES';
};

const normalizeVoucherTypeCode = (tallyVchType = '') => {
    const upper = String(tallyVchType || '').trim().toUpperCase();
    if (upper.includes('CREDIT NOTE')) return 'CREDIT_NOTE';
    if (upper.includes('DEBIT NOTE')) return 'DEBIT_NOTE';
    if (upper.includes('CONTRA')) return 'CONTRA';
    if (upper.includes('PAYMENT')) return 'PAYMENT';
    if (upper.includes('RECEIPT')) return 'RECEIPT';
    if (upper.includes('SALES')) return 'SALES';
    if (upper.includes('PURCHASE')) return 'PURCHASE';
    return 'JOURNAL';
};

const normalizeGstRate = (val) => {
    const num = parseFloat(val);
    if (!Number.isFinite(num) || num < 0) return 0;
    return +num.toFixed(2);
};

const computeFyLabelForDate = (dateStr) => {
    if (!dateStr || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return null;
    const [yStr, mStr] = dateStr.split('-');
    const yr = Number(yStr);
    const mo = Number(mStr);
    const sYr = mo >= 4 ? yr : yr - 1;
    return `FY ${sYr}-${sYr + 1}`;
};

const computeVoucherCompositeHash = (v) => {
    const linesKey = (v.lines || [])
        .map((l) => `${String(l.ledger_name || '').trim().toLowerCase()}:${Number(l.debit_amount || 0).toFixed(4)}:${Number(l.credit_amount || 0).toFixed(4)}`)
        .sort()
        .join('|');
    const raw = `${v.voucher_type_code}::${v.voucher_date || ''}::${String(v.voucher_number || '').trim().toLowerCase()}::${linesKey}`;
    return crypto.createHash('sha256').update(raw).digest('hex');
};

/**
 * Inspect live PostgreSQL table structure, constraints, row counts, and XML mappings.
 */
export const getTallyImportSchemaInfo = async (db, companyId, branchId = null) => {
    if (!companyId) throw createServiceError('Company ID is required.', 400);
    const resolvedBranchId = branchId ? Number(branchId) : null;

    const moduleSpecs = [
        {
            module_type: 'MASTER_DATA',
            label: 'Master Data (Groups, Ledgers, Valuations, Cost Centres & Stock Items)',
            description: 'Universal XML <GROUP>, <LEDGER>, <LEDGERCLOSINGVALUES.LIST>, <COSTCENTRE>, and <STOCKITEM> interchange.',
            tables: [
                {
                    table_name: 'account_groups',
                    purpose: 'Primary & Nested Accounting Groups (<GROUP>)',
                    xml_tags: 'NAME, PARENT, NATURE, ISSUBLEDGER, ISADDABLE, AFFECTSGROSSPROFIT, NETTBALANCES, GUID'
                },
                {
                    table_name: 'ledgers',
                    purpose: 'Party, Bank, Cash, Tax, Revenue, Stock & Expense Ledgers (<LEDGER>)',
                    xml_tags: 'NAME, PARENT, STARTINGFROM, OPENINGBALANCE, PARTYGSTIN, INCOMETAXNUMBER, ADDRESS.LIST, PINCODE, STATENAME, GUID'
                },
                {
                    table_name: 'ledger_closing_valuations',
                    purpose: 'Dated Stock & Ledger Closing Valuations (<LEDGERCLOSINGVALUES.LIST>)',
                    xml_tags: 'DATE, AMOUNT, LEDGERNAME, VALUATION_TYPE'
                },
                {
                    table_name: 'ledger_opening_balances',
                    purpose: 'Financial-Year-Isolated Opening & Carry-Forward Balances',
                    xml_tags: 'STARTINGFROM, OPENINGBALANCE, FINANCIAL_YEAR'
                },
                {
                    table_name: 'products',
                    purpose: 'Finished Goods / Trading Stock Items (<STOCKITEM>)',
                    xml_tags: 'NAME, PARENT, BASEUNITS, HSNCODE, GSTAPPLICABLE, STANDARDPRICELIST, OPENINGBALANCE'
                },
                {
                    table_name: 'raw_materials',
                    purpose: 'Raw Material Stock Items (<STOCKITEM>)',
                    xml_tags: 'NAME, PARENT, BASEUNITS, HSNCODE, OPENINGRATE, OPENINGBALANCE'
                }
            ]
        },
        {
            module_type: 'DAY_BOOK',
            label: 'Day Book & Accounting Vouchers',
            description: 'Accounting <VOUCHER> exports (Sales, Purchase, Receipt, Payment, Contra, Journal, Notes) with allocations & GUIDs.',
            tables: [
                {
                    table_name: 'vouchers',
                    purpose: 'Voucher Headers, Effective Dates, External IDs & Posting Status (<VOUCHER>)',
                    xml_tags: 'DATE, EFFECTIVEDATE, VCHTYPE / VOUCHERTYPENAME, VOUCHERNUMBER, NARRATION, REFERENCE, GUID, MASTERID, REMOTEID, ISOPTIONAL, ISCANCELLED'
                },
                {
                    table_name: 'voucher_lines',
                    purpose: 'Double-Entry Ledger Lines & Allocations (<ALLLEDGERENTRIES.LIST> / <LEDGERENTRIES.LIST>)',
                    xml_tags: 'LEDGERNAME, AMOUNT, ISDEEMEDPOSITIVE, BILLALLOCATIONS.LIST, BANKALLOCATIONS.LIST, COSTCENTREALLOCATIONS.LIST'
                },
                {
                    table_name: 'bill_allocations',
                    purpose: 'Bill-by-Bill References (<BILLALLOCATIONS.LIST>)',
                    xml_tags: 'NAME, BILLTYPE, AMOUNT'
                },
                {
                    table_name: 'voucher_types',
                    purpose: 'Voucher Type Resolution',
                    xml_tags: 'VOUCHERTYPENAME, BASE_CATEGORY'
                }
            ]
        },
        {
            module_type: 'TRIAL_BALANCE',
            label: 'Trial Balance Interchange',
            description: 'Trial Balance Report (<DSPACCNAME> + <DSPACCINFO>) or Master Balances for reconciliation.',
            tables: [
                {
                    table_name: 'ledgers',
                    purpose: 'Ledger Opening/Closing Debit & Credit Balances',
                    xml_tags: 'DSPDISPNAME, DSPCLDRAMT, DSPCLCRAMT, OPENINGBALANCE'
                },
                {
                    table_name: 'account_groups',
                    purpose: 'Recursive Primary & Subgroup Classification',
                    xml_tags: 'GROUP NAME, PARENT'
                },
                {
                    table_name: 'tally_xml_imports',
                    purpose: 'Stored Reconciled Trial Balance XML Snapshot & Audit Log',
                    xml_tags: 'ENVELOPE, HEADER, TALLYREQUEST, PERIOD'
                }
            ]
        },
        {
            module_type: 'BALANCE_SHEET',
            label: 'Balance Sheet Interchange',
            description: 'Balance Sheet Report (<BSNAME> + <BSAMT>) covering Equity, Liabilities, Assets & Stock Valuation.',
            tables: [
                {
                    table_name: 'account_groups',
                    purpose: 'Balance Sheet Liability & Asset Groups',
                    xml_tags: 'BSNAME, PARENT, NATURE'
                },
                {
                    table_name: 'ledgers',
                    purpose: 'Capital, Loans, Debtors, Creditors, Bank, Cash & Tax Ledgers',
                    xml_tags: 'LEDGER NAME, OPENINGBALANCE, CLOSINGBALANCE'
                },
                {
                    table_name: 'tally_xml_imports',
                    purpose: 'Stored Balance Sheet XML Snapshot',
                    xml_tags: 'BSNAME, BSMAINAMT, BSSUBAMT'
                }
            ]
        },
        {
            module_type: 'PROFIT_AND_LOSS',
            label: 'Profit & Loss Interchange',
            description: 'Profit & Loss Account (<PLNAME> + <PLAMT>) covering Trading & Indirect Income/Expenses.',
            tables: [
                {
                    table_name: 'account_groups',
                    purpose: 'Sales, Purchase, Direct & Indirect Income/Expense Groups',
                    xml_tags: 'PLNAME, AFFECTSGROSSPROFIT'
                },
                {
                    table_name: 'ledgers',
                    purpose: 'Revenue & Expense Ledgers',
                    xml_tags: 'LEDGER NAME, OPENINGBALANCE'
                },
                {
                    table_name: 'tally_xml_imports',
                    purpose: 'Stored Profit & Loss XML Snapshot',
                    xml_tags: 'PLNAME, PLSUBAMT, BSMAINAMT'
                }
            ]
        }
    ];

    const allTableNames = Array.from(
        new Set(moduleSpecs.flatMap((m) => m.tables.map((t) => t.table_name)))
    );

    const colsRes = await db.query(`
        SELECT
            c.table_name,
            c.column_name,
            c.data_type,
            c.udt_name,
            c.character_maximum_length,
            c.is_nullable,
            c.column_default,
            c.ordinal_position
        FROM information_schema.columns c
        WHERE c.table_schema = 'public'
          AND c.table_name = ANY($1::text[])
        ORDER BY c.table_name ASC, c.ordinal_position ASC
    `, [allTableNames]);

    const colsByTable = new Map();
    for (const col of colsRes.rows) {
        if (!colsByTable.has(col.table_name)) colsByTable.set(col.table_name, []);
        colsByTable.get(col.table_name).push({
            column_name: col.column_name,
            data_type: col.character_maximum_length
                ? `${col.data_type}(${col.character_maximum_length})`
                : col.data_type,
            is_nullable: col.is_nullable === 'YES',
            has_default: Boolean(col.column_default)
        });
    }

    const countQueries = {
        account_groups: resolvedBranchId
            ? [`SELECT COUNT(*)::INT AS cnt FROM account_groups WHERE company_id = $1 AND (branch_id IS NULL OR branch_id = $2::BIGINT)`, [companyId, resolvedBranchId]]
            : [`SELECT COUNT(*)::INT AS cnt FROM account_groups WHERE company_id = $1`, [companyId]],
        ledgers: resolvedBranchId
            ? [`SELECT COUNT(*)::INT AS cnt FROM ledgers WHERE company_id = $1 AND branch_id = $2::BIGINT`, [companyId, resolvedBranchId]]
            : [`SELECT COUNT(*)::INT AS cnt FROM ledgers WHERE company_id = $1`, [companyId]],
        ledger_closing_valuations: resolvedBranchId
            ? [`SELECT COUNT(*)::INT AS cnt FROM ledger_closing_valuations WHERE company_id = $1 AND ($2::BIGINT IS NULL OR branch_id IS NULL OR branch_id = $2::BIGINT)`, [companyId, resolvedBranchId]]
            : [`SELECT COUNT(*)::INT AS cnt FROM ledger_closing_valuations WHERE company_id = $1`, [companyId]],
        ledger_opening_balances: resolvedBranchId
            ? [`SELECT COUNT(*)::INT AS cnt FROM ledger_opening_balances WHERE company_id = $1 AND ($2::BIGINT IS NULL OR branch_id IS NULL OR branch_id = $2::BIGINT)`, [companyId, resolvedBranchId]]
            : [`SELECT COUNT(*)::INT AS cnt FROM ledger_opening_balances WHERE company_id = $1`, [companyId]],
        products: resolvedBranchId
            ? [`SELECT COUNT(*)::INT AS cnt FROM products WHERE company_id = $1 AND ($2::BIGINT IS NULL OR branch_id IS NULL OR branch_id = $2::BIGINT)`, [companyId, resolvedBranchId]]
            : [`SELECT COUNT(*)::INT AS cnt FROM products WHERE company_id = $1`, [companyId]],
        raw_materials: resolvedBranchId
            ? [`SELECT COUNT(*)::INT AS cnt FROM raw_materials WHERE company_id = $1 AND ($2::BIGINT IS NULL OR branch_id IS NULL OR branch_id = $2::BIGINT)`, [companyId, resolvedBranchId]]
            : [`SELECT COUNT(*)::INT AS cnt FROM raw_materials WHERE company_id = $1`, [companyId]],
        vouchers: resolvedBranchId
            ? [`SELECT COUNT(*)::INT AS cnt FROM vouchers WHERE company_id = $1 AND branch_id = $2::BIGINT`, [companyId, resolvedBranchId]]
            : [`SELECT COUNT(*)::INT AS cnt FROM vouchers WHERE company_id = $1`, [companyId]],
        voucher_lines: resolvedBranchId
            ? [`SELECT COUNT(*)::INT AS cnt FROM voucher_lines vl JOIN vouchers v ON v.voucher_id = vl.voucher_id WHERE v.company_id = $1 AND v.branch_id = $2::BIGINT`, [companyId, resolvedBranchId]]
            : [`SELECT COUNT(*)::INT AS cnt FROM voucher_lines vl JOIN vouchers v ON v.voucher_id = vl.voucher_id WHERE v.company_id = $1`, [companyId]],
        bill_allocations: resolvedBranchId
            ? [`SELECT COUNT(*)::INT AS cnt FROM bill_allocations ba JOIN voucher_lines vl ON vl.line_id = ba.voucher_line_id JOIN vouchers v ON v.voucher_id = vl.voucher_id WHERE v.company_id = $1 AND v.branch_id = $2::BIGINT`, [companyId, resolvedBranchId]]
            : [`SELECT COUNT(*)::INT AS cnt FROM bill_allocations ba JOIN voucher_lines vl ON vl.line_id = ba.voucher_line_id JOIN vouchers v ON v.voucher_id = vl.voucher_id WHERE v.company_id = $1`, [companyId]],
        voucher_types: [`SELECT COUNT(*)::INT AS cnt FROM voucher_types WHERE company_id = $1`, [companyId]],
        tally_xml_imports: resolvedBranchId
            ? [`SELECT COUNT(*)::INT AS cnt FROM tally_xml_imports WHERE company_id = $1 AND branch_id = $2::BIGINT`, [companyId, resolvedBranchId]]
            : [`SELECT COUNT(*)::INT AS cnt FROM tally_xml_imports WHERE company_id = $1`, [companyId]]
    };

    const rowCounts = {};
    for (const [tbl, [sql, sqlParams]] of Object.entries(countQueries)) {
        try {
            const res = await db.query(sql, sqlParams);
            rowCounts[tbl] = res.rows[0]?.cnt ?? 0;
        } catch {
            rowCounts[tbl] = 0;
        }
    }

    return {
        modules: moduleSpecs.map((mod) => ({
            ...mod,
            tables: mod.tables.map((t) => ({
                ...t,
                current_row_count: rowCounts[t.table_name] ?? 0,
                columns: colsByTable.get(t.table_name) || []
            }))
        })),
        row_counts: rowCounts
    };
};

/**
 * Topologically order groups so parents always precede child subgroups.
 * Detects and flags circular parent references inside the XML itself.
 */
const sortGroupsParentFirst = (groups) => {
    const byName = new Map(groups.map((g) => [g.group_name.toLowerCase(), g]));
    const visited = new Set();
    const visiting = new Set();
    const ordered = [];
    const circularErrors = [];

    const visit = (g) => {
        const key = g.group_name.toLowerCase();
        if (visited.has(key)) return;
        if (visiting.has(key)) {
            circularErrors.push(`Circular group hierarchy detected involving "${g.group_name}".`);
            return;
        }
        visiting.add(key);
        const parentKey = (g.parent_name || '').toLowerCase();
        if (parentKey && parentKey !== 'primary' && byName.has(parentKey)) {
            visit(byName.get(parentKey));
        }
        visiting.delete(key);
        visited.add(key);
        ordered.push(g);
    };

    for (const g of groups) visit(g);
    return { ordered, circularErrors };
};

/**
 * Parse Tally / Universal Accounting XML into normalized structured collections.
 * Uses streaming single-pass scanXmlDocument for recognized Tally XML (low RAM & fast)
 * and dynamic format detection / custom mapping adapter for unfamiliar XML formats.
 */
export const parseTallyXmlEntities = (xmlTextOrBuffer, options = {}) => {
    const {
        monthFilter = null,
        fromDate = null,
        toDate = null,
        customMapping = null,
        mappingProfile = null
    } = options;

    // 1. Single-pass secure scan
    const scan = scanXmlDocument(xmlTextOrBuffer, {
        captureTags: (customMapping || mappingProfile) ? null : TALLY_ENTITY_TAGS,
        captureAdjacentPairs: !(customMapping || mappingProfile),
        collectStructure: true
    });

    const formatInfo = detectXmlSourceFormat(scan, { mappingProfile, customMapping });

    const captured = scan.capturedByTag || new Map();
    const headerNode = (captured.get('HEADER') || [])[0];
    const staticVars = (captured.get('STATICVARIABLES') || [])[0];
    const companyNode = (captured.get('COMPANY') || [])[0];

    const companyNameFromNode = companyNode
        ? (getChildText(companyNode, 'REMOTECMPINFO.LIST.REMOTECMPNAME', 'NAME', 'COMPANYNAME') || getNameFromTallyNode(companyNode))
        : null;

    const headerInfo = {
        tally_request: getChildText(headerNode, 'TALLYREQUEST') || null,
        request_type: getChildText(headerNode, 'TYPE') || null,
        report_id: getChildText(headerNode, 'ID') || null,
        company_name: getChildText(staticVars, 'SVCURRENTCOMPANY') || companyNameFromNode || null,
        company_state: getChildText(companyNode, 'REMOTECMPINFO.LIST.REMOTECMPSTATE', 'STATENAME') || null,
        period_from: parseUniversalDate(getChildText(staticVars, 'SVFROMDATE') || getChildText(companyNode, 'STARTINGFROM', 'BOOKSFROM')),
        period_to: parseUniversalDate(getChildText(staticVars, 'SVTODATE')),
        encoding: scan.encoding,
        declared_encoding: scan.declaredEncoding,
        root_tag: scan.rootTag,
        namespaces: scan.namespaces
    };

    // If format is UNKNOWN_ACCOUNTING_XML or UNSUPPORTED_XML without custom mapping, return discovery payload
    if (formatInfo.source_format === RECOGNIZED_FORMATS.UNSUPPORTED_XML) {
        throw createServiceError(
            `Unsupported XML format (root <${scan.rootTag}>). The uploaded file does not contain recognizable accounting structures or repeating data records.`,
            400,
            { format_info: formatInfo }
        );
    }

    let groupsRaw = [];
    let ledgers = [];
    let stockItems = [];
    let allVouchers = [];
    let currencies = [];
    let units = [];
    let godowns = [];
    let stockGroups = [];
    let stockCategories = [];
    let costCategories = [];
    let costCentres = [];
    let voucherTypes = [];
    let circularGroupErrors = [];
    const closingValuations = [];

    if (formatInfo.source_format === RECOGNIZED_FORMATS.UNKNOWN_ACCOUNTING_XML) {
        return {
            header: headerInfo,
            format_info: formatInfo,
            groups: [],
            ledgers: [],
            stockItems: [],
            vouchers: [],
            closingValuations: [],
            currencies: [],
            units: [],
            godowns: [],
            stockGroups: [],
            stockCategories: [],
            costCategories: [],
            costCentres: [],
            voucherTypes: [],
            circular_group_errors: [],
            unmapped_financial_fields: [],
            total_vouchers_in_xml: 0,
            filtered_out_vouchers_count: 0,
            detected_months: [],
            trialBalanceRows: [],
            balanceSheetRows: [],
            profitLossRows: []
        };
    }

    if (formatInfo.source_format === RECOGNIZED_FORMATS.CUSTOM_MAPPED) {
        const activeMapping = formatInfo.active_mapping;
        const treeToWalk = scan.tree || parseXmlToTree(xmlTextOrBuffer);
        const extracted = extractWithCustomMapping(treeToWalk, activeMapping);

        groupsRaw = extracted.groups.map((g) => ({
            ...g,
            canonical_code: resolveCanonicalGroupCode(g.group_name),
            parent_canonical_code: resolveCanonicalGroupCode(g.parent_name)
        }));
        ledgers = extracted.ledgers.map((l) => {
            for (const cv of l.closing_valuations || []) {
                closingValuations.push({
                    ledger_name: l.ledger_name,
                    ledger_guid: l.guid || null,
                    ...cv
                });
            }
            return {
                ...l,
                reserved_name: null,
                is_reserved_pnl: l.ledger_name.toLowerCase() === 'profit & loss a/c' && (!l.parent_group_name || l.parent_group_name.toLowerCase() === 'primary'),
                parent_canonical_code: l.parent_group_name ? resolveCanonicalGroupCode(l.parent_group_name) : null,
                closing_balance_xml: 0,
                closing_balance_type_xml: 'DR',
                tax_type: null,
                mailing_details: null,
                banking_details: null,
                tax_details: null
            };
        });
        stockItems = extracted.stockItems;
        allVouchers = extracted.vouchers.map((v) => ({
            ...v,
            voucher_type_code: normalizeVoucherTypeCode(v.voucher_type_raw),
            reference_date: null,
            party_ledger_name: null,
            composite_hash: computeVoucherCompositeHash({ ...v, voucher_type_code: normalizeVoucherTypeCode(v.voucher_type_raw) })
        }));
    } else {
        // Recognized Tally / Tectum Interchange XML
        // 0. Currencies, Units, Godowns, StockGroups, StockCategories, CostCategories, CostCentres, VoucherTypes
        for (const cNode of captured.get('CURRENCY') || []) {
            const name = getNameFromTallyNode(cNode);
            if (name) {
                currencies.push({
                    symbol: name,
                    mailing_name: getChildText(cNode, 'MAILINGNAME', 'EXPANDEDSYMBOL') || name,
                    decimal_places: parseInt(getChildText(cNode, 'DECIMALPLACES'), 10) || 2,
                    guid: getChildText(cNode, 'GUID') || null
                });
            }
        }
        for (const uNode of captured.get('UNIT') || []) {
            const name = getNameFromTallyNode(uNode);
            if (name) {
                units.push({
                    symbol: name,
                    formal_name: getChildText(uNode, 'FORMALNAME') || name,
                    decimal_places: parseInt(getChildText(uNode, 'DECIMALPLACES'), 10) || 0,
                    guid: getChildText(uNode, 'GUID') || null
                });
            }
        }
        for (const gdNode of captured.get('GODOWN') || []) {
            const name = getNameFromTallyNode(gdNode);
            if (name) {
                godowns.push({
                    godown_name: name,
                    parent_name: getChildText(gdNode, 'PARENT') || 'Primary',
                    guid: getChildText(gdNode, 'GUID') || null
                });
            }
        }
        for (const sgNode of captured.get('STOCKGROUP') || []) {
            const name = getNameFromTallyNode(sgNode);
            if (name) {
                stockGroups.push({
                    stock_group_name: name,
                    parent_name: getChildText(sgNode, 'PARENT') || 'Primary',
                    guid: getChildText(sgNode, 'GUID') || null
                });
            }
        }
        for (const scNode of captured.get('STOCKCATEGORY') || []) {
            const name = getNameFromTallyNode(scNode);
            if (name) {
                stockCategories.push({
                    stock_category_name: name,
                    parent_name: getChildText(scNode, 'PARENT') || 'Primary',
                    guid: getChildText(scNode, 'GUID') || null
                });
            }
        }
        for (const ccCatNode of captured.get('COSTCATEGORY') || []) {
            const name = getNameFromTallyNode(ccCatNode);
            if (name) {
                costCategories.push({
                    category_name: name,
                    allocate_revenue: ['yes', 'true', '1'].includes(getChildText(ccCatNode, 'ALLOCATEREVENUE').toLowerCase()),
                    allocate_non_revenue: ['yes', 'true', '1'].includes(getChildText(ccCatNode, 'ALLOCATENONREVENUE').toLowerCase()),
                    guid: getChildText(ccCatNode, 'GUID') || null
                });
            }
        }
        for (const ccNode of captured.get('COSTCENTRE') || []) {
            const name = getNameFromTallyNode(ccNode);
            if (name) {
                costCentres.push({
                    cost_centre_name: name,
                    category_name: getChildText(ccNode, 'CATEGORY') || 'Primary Cost Category',
                    parent_name: getChildText(ccNode, 'PARENT') || 'Primary',
                    guid: getChildText(ccNode, 'GUID') || null
                });
            }
        }
        for (const vtNode of captured.get('VOUCHERTYPE') || []) {
            const name = getNameFromTallyNode(vtNode);
            if (name) {
                const parent = getChildText(vtNode, 'PARENT') || name;
                voucherTypes.push({
                    voucher_type_name: name,
                    parent_name: parent,
                    base_category: normalizeVoucherTypeCode(parent),
                    numbering_method: getChildText(vtNode, 'NUMBERINGMETHOD') || 'Automatic',
                    guid: getChildText(vtNode, 'GUID') || null
                });
            }
        }

        // 1. Groups (<GROUP>)
        const seenGroupNames = new Set();
        for (const gNode of captured.get('GROUP') || []) {
            const groupName = getNameFromTallyNode(gNode);
            if (!groupName || groupName.toLowerCase() === 'primary') continue;
            if (seenGroupNames.has(groupName.toLowerCase())) continue;
            seenGroupNames.add(groupName.toLowerCase());

            const rawParent = getChildText(gNode, 'PARENT') || 'Primary';
            const parentClean = rawParent.replace(/\u0004/g, '').trim() || 'Primary';
            const guid = getChildText(gNode, 'GUID') || gNode.attrs?.REMOTEID || null;
            const masterId = getChildText(gNode, 'MASTERID') || null;
            const remoteId = gNode.attrs?.REMOTEID || null;
            const tallyNatureHint = getChildText(gNode, 'BASICGROUPISDEEMEDPOS', 'NATURE') || '';
            const isRevRaw = getChildText(gNode, 'ISREVENUE').toLowerCase();
            const isRevenue = isRevRaw ? ['yes', 'true', '1'].includes(isRevRaw) : null;
            // IMPORTANT FIX: Read AFFECTSGROSSPROFIT strictly, NOT ISDEEMEDPOSITIVE (which indicates Debit normal balance in Tally)
            const affectsGp = ['yes', 'true', '1'].includes(getChildText(gNode, 'AFFECTSGROSSPROFIT').toLowerCase());
            const isSubledger = ['yes', 'true', '1'].includes(getChildText(gNode, 'ISSUBLEDGER').toLowerCase());
            const netFlag = getChildText(gNode, 'NETTBALANCES', 'NETBALANCEREPORTING').trim().toLowerCase();
            const netBalance = ['yes', 'true', '1'].includes(netFlag);

            groupsRaw.push({
                group_name: groupName,
                alias: getAliasFromTallyNode(gNode) || null,
                guid,
                master_id: masterId,
                remote_id: remoteId,
                parent_name: parentClean,
                canonical_code: resolveCanonicalGroupCode(groupName),
                parent_canonical_code: resolveCanonicalGroupCode(parentClean),
                tally_nature_hint: tallyNatureHint,
                is_revenue: isRevenue,
                affects_gross_profit: affectsGp,
                is_sub_ledger: isSubledger,
                net_balance_reporting: netBalance,
                has_net_balance_setting: netBalance || ['no', 'false', '0'].includes(netFlag)
            });
        }

        // 2. Ledgers (<LEDGER>) including <LEDGERCLOSINGVALUES.LIST>
        const seenLedgerNames = new Set();
        for (const lNode of captured.get('LEDGER') || []) {
            const ledgerName = getNameFromTallyNode(lNode);
            if (!ledgerName) continue;
            if (seenLedgerNames.has(ledgerName.toLowerCase())) continue;
            seenLedgerNames.add(ledgerName.toLowerCase());

            const rawParentGroup = getChildText(lNode, 'PARENT').replace(/\u0004/g, '').trim();
            const guid = getChildText(lNode, 'GUID') || lNode.attrs?.REMOTEID || null;
            const masterId = getChildText(lNode, 'MASTERID') || null;
            const remoteId = lNode.attrs?.REMOTEID || null;
            const reservedName = lNode.attrs?.RESERVEDNAME || null;
            const isReservedPnl = Boolean(
                (reservedName && reservedName.toLowerCase() === 'profit & loss a/c') ||
                (ledgerName.toLowerCase() === 'profit & loss a/c' && (!rawParentGroup || rawParentGroup.toLowerCase() === 'primary'))
            );
            const parentGroup = isReservedPnl ? 'Primary' : rawParentGroup;
            const startingFrom = parseUniversalDate(getChildText(lNode, 'STARTINGFROM', 'OPENINGBALANCEDATE'));
            const opParsed = parseDecimalAmount(getChildText(lNode, 'OPENINGBALANCE'), null, true);
            const clParsed = parseDecimalAmount(getChildText(lNode, 'CLOSINGBALANCE'), null, true);

            // Extract ALL dated <LEDGERCLOSINGVALUES.LIST> (generic for any ledger, e.g. Stock-in-hand)
            const ledgerClosingList = [];
            for (const clNode of getChildren(lNode, 'LEDGERCLOSINGVALUES.LIST')) {
                const rawDate = getChildText(clNode, 'DATE', 'VALUATIONDATE');
                const rawAmt = getChildText(clNode, 'AMOUNT', 'VALUE');
                const valDate = parseUniversalDate(rawDate);
                const valParsed = parseDecimalAmount(rawAmt, null, true);
                // Preserve explicit 0 valuations as well as positive/negative valuations when DATE & AMOUNT are present
                if (valDate && !valParsed.isMissing) {
                    const entry = {
                        ledger_name: ledgerName,
                        ledger_guid: guid,
                        parent_group_name: parentGroup,
                        valuation_date: valDate,
                        amount: valParsed.amount,
                        balance_type: valParsed.side,
                        is_explicit_zero: valParsed.isExplicitZero,
                        valuation_type: 'CLOSING_STOCK'
                    };
                    ledgerClosingList.push(entry);
                    closingValuations.push(entry);
                }
            }

            const addrNode = getChildren(lNode, 'ADDRESS.LIST')[0];
            const addressLines = addrNode
                ? getChildren(addrNode, 'ADDRESS').map((a) => a.text.trim()).filter(Boolean)
                : [];
            const gstin = getChildText(lNode, 'PARTYGSTIN', 'GSTIN', 'LEDGSTADDRESS.LIST.GSTIN') || null;
            const pan = getChildText(lNode, 'INCOMETAXNUMBER', 'PAN') || null;
            const phone = getChildText(lNode, 'LEDGERPHONE', 'LEDGERMOBILE') || null;
            const email = getChildText(lNode, 'EMAIL') || null;
            const stateName = getChildText(lNode, 'LEDSTATENAME', 'STATENAME') || null;
            const pincode = getChildText(lNode, 'PINCODE') || null;
            const gstHead = getChildText(lNode, 'GSTDUTYHEAD', 'TAXTYPE') || null;
            const bankDetailsNode = getChildren(lNode, 'BANKDETAILS.LIST')[0];
            const bankAcc = getChildText(lNode, 'BANKDETAILS', 'ACCOUNTNUMBER') || getChildText(bankDetailsNode, 'ACCOUNTNUMBER') || null;
            const ifsc = getChildText(lNode, 'IFSCODE', 'IFSC') || getChildText(bankDetailsNode, 'IFSCODE') || null;
            const bankName = getChildText(lNode, 'BANKBRANCHNAME', 'BANKNAME') || getChildText(bankDetailsNode, 'BANKNAME') || null;
            const billByBill = ['yes', 'true', '1'].includes(getChildText(lNode, 'ISBILLWISEON').toLowerCase());
            const costCentre = ['yes', 'true', '1'].includes(getChildText(lNode, 'ISCOSTCENTRESON').toLowerCase());
            const currencyCode = getChildText(lNode, 'CURRENCYNAME') || 'INR';

            const mappedTaxType = (() => {
                const upper = String(gstHead || '').trim().toUpperCase();
                if (['CGST', 'SGST', 'IGST', 'CESS', 'TDS', 'TCS', 'GST'].includes(upper)) return upper;
                if (upper.includes('CGST')) return 'CGST';
                if (upper.includes('SGST')) return 'SGST';
                if (upper.includes('IGST')) return 'IGST';
                if (upper.includes('TDS')) return 'TDS';
                if (upper.includes('TCS')) return 'TCS';
                if (upper.includes('CESS')) return 'CESS';
                return null;
            })();

            ledgers.push({
                ledger_name: ledgerName,
                alias: getAliasFromTallyNode(lNode) || null,
                guid,
                master_id: masterId,
                remote_id: remoteId,
                reserved_name: reservedName,
                is_reserved_pnl: isReservedPnl,
                parent_group_name: parentGroup,
                parent_canonical_code: parentGroup ? resolveCanonicalGroupCode(parentGroup) : null,
                starting_from: startingFrom,
                currency_code: currencyCode === '₹' ? 'INR' : currencyCode.slice(0, 10),
                opening_balance: opParsed.amount,
                opening_balance_type: opParsed.side,
                opening_is_missing: opParsed.isMissing,
                closing_balance_xml: clParsed.amount,
                closing_balance_type_xml: clParsed.side,
                closing_valuations: ledgerClosingList,
                maintain_bill_by_bill: billByBill,
                is_cost_centres_applicable: costCentre,
                tax_type: mappedTaxType,
                tax_head_raw: gstHead,
                gstin,
                pan,
                mailing_details: (addressLines.length || stateName || pincode || phone || email || gstin || pan)
                    ? { address: addressLines.join(', '), state: stateName, pincode, phone, email, gstin, pan }
                    : null,
                banking_details: (bankAcc || ifsc || bankName)
                    ? { account_number: bankAcc, ifsc, bank_name: bankName }
                    : null,
                tax_details: (gstin || gstHead || pan)
                    ? { gstin, tax_head: gstHead, pan }
                    : null
            });
        }

        // 3. Stock Items (<STOCKITEM>)
        const seenItems = new Set();
        for (const sNode of captured.get('STOCKITEM') || []) {
            const itemName = getNameFromTallyNode(sNode);
            if (!itemName || seenItems.has(itemName.toLowerCase())) continue;
            seenItems.add(itemName.toLowerCase());

            const category = (getChildText(sNode, 'PARENT', 'CATEGORY') || 'Finished Goods').replace(/\u0004/g, '').trim();
            const uom = getChildText(sNode, 'BASEUNITS', 'ADDITIONALUNITS') || 'PCS';
            const hsn = getChildText(sNode, 'HSNCODE', 'GSTDETAILS.LIST.HSNCODE') || '';
            const gstNode = getChildren(sNode, 'GSTDETAILS.LIST')[0];
            const gstRateRaw = gstNode
                ? getChildText(gstNode, 'STATEWISEDETAILS.LIST.RATEDETAILS.LIST.GSTRATE', 'RATEDETAILS.LIST.GSTRATE')
                : getChildText(sNode, 'GSTRATE');
            const rateParsed = parseDecimalAmount(getChildText(sNode, 'OPENINGRATE', 'STANDARDCOST', 'STANDARDPRICE'), null, false);
            const qtyStr = getChildText(sNode, 'OPENINGBALANCE');
            const qtyNum = parseFloat(String(qtyStr || '').replace(/[^\d.-]/g, '')) || 0;
            const opValueParsed = parseDecimalAmount(getChildText(sNode, 'OPENINGVALUE'), null, true);
            const guid = getChildText(sNode, 'GUID') || sNode.attrs?.REMOTEID || null;

            const batches = getChildren(sNode, 'BATCHALLOCATIONS.LIST').map((bNode) => ({
                batch_name: getChildText(bNode, 'BATCHNAME') || null,
                godown_name: getChildText(bNode, 'GODOWNNAME') || null,
                opening_qty: parseFloat(String(getChildText(bNode, 'OPENINGBALANCE') || '').replace(/[^\d.-]/g, '')) || 0,
                opening_rate: parseDecimalAmount(getChildText(bNode, 'OPENINGRATE'), null, false).amount,
                opening_value: parseDecimalAmount(getChildText(bNode, 'OPENINGVALUE'), null, true).amount
            })).filter((b) => b.batch_name || b.godown_name || b.opening_qty !== 0);

            stockItems.push({
                item_name: itemName,
                guid,
                category: category === 'Primary' ? 'General' : category,
                unit_of_measure: uom.slice(0, 30),
                hsn_code: hsn.slice(0, 20),
                gst_rate: normalizeGstRate(gstRateRaw || 18),
                unit_rate: rateParsed.amount,
                opening_qty: Math.abs(qtyNum),
                opening_value: opValueParsed.amount,
                batches
            });
        }

        // 4. Vouchers (<VOUCHER>)
        const rawVoucherNodes = captured.get('VOUCHER') || [];
        for (let idx = 0; idx < rawVoucherNodes.length; idx++) {
            const vNode = rawVoucherNodes[idx];
            const vTypeRaw = getChildText(vNode, 'VOUCHERTYPENAME') || vNode.attrs?.VCHTYPE || 'Journal';
            const vDateRaw = getChildText(vNode, 'DATE', 'EFFECTIVEDATE') || vNode.attrs?.DATE || '';
            const vDate = parseUniversalDate(vDateRaw);
            const effDate = parseUniversalDate(getChildText(vNode, 'EFFECTIVEDATE')) || vDate;
            const vNumber = getChildText(vNode, 'VOUCHERNUMBER') || `TALLY-${vDate || 'NODATE'}-${idx + 1}`;
            const narration = getChildText(vNode, 'NARRATION') || null;
            const reference = getChildText(vNode, 'REFERENCE') || null;
            const refDate = parseUniversalDate(getChildText(vNode, 'REFERENCEDATE'));
            const guid = getChildText(vNode, 'GUID') || vNode.attrs?.REMOTEID || vNode.attrs?.VCHKEY || null;
            const remoteId = vNode.attrs?.REMOTEID || null;
            const masterId = getChildText(vNode, 'MASTERID') || null;
            const alterId = getChildText(vNode, 'ALTERID') || null;
            const partyLedgerName = getChildText(vNode, 'PARTYLEDGERNAME', 'BASICBUYERNAME') || null;
            const isCancelled = ['yes', 'true', '1'].includes(getChildText(vNode, 'ISCANCELLED').toLowerCase());
            const isDeleted = ['yes', 'true', '1'].includes(getChildText(vNode, 'ISDELETED').toLowerCase());
            const isOptional = ['yes', 'true', '1'].includes(getChildText(vNode, 'ISOPTIONAL').toLowerCase());

            const entryNodes = [
                ...getChildren(vNode, 'ALLLEDGERENTRIES.LIST'),
                ...getChildren(vNode, 'LEDGERENTRIES.LIST')
            ];

            const parsedPrimaryLines = [];
            for (const eNode of entryNodes) {
                const lName = getChildText(eNode, 'LEDGERNAME');
                if (!lName) continue;
                const deemedRaw = getChildText(eNode, 'ISDEEMEDPOSITIVE');
                const isDeemed = deemedRaw ? deemedRaw.toLowerCase() === 'yes' : null;
                const amtInfo = parseDecimalAmount(getChildText(eNode, 'AMOUNT'), isDeemed, true);
                if (amtInfo.amount <= 0) continue;

                const billAllocs = getChildren(eNode, 'BILLALLOCATIONS.LIST').map((bNode) => {
                    const bAmt = parseDecimalAmount(getChildText(bNode, 'AMOUNT'), isDeemed, true);
                    const bTypeRaw = (getChildText(bNode, 'BILLTYPE') || '').toUpperCase();
                    const refType = bTypeRaw.includes('AGST') ? 'AGST_REF' : (bTypeRaw.includes('ADV') ? 'ADVANCE' : (bTypeRaw.includes('ON') ? 'ON_ACCOUNT' : 'NEW_REF'));
                    return {
                        bill_reference_no: getChildText(bNode, 'NAME') || vNumber,
                        reference_type: refType,
                        amount: bAmt.amount || amtInfo.amount,
                        dr_cr: amtInfo.side
                    };
                }).filter((b) => b.bill_reference_no && b.amount > 0);

                const bankAllocs = getChildren(eNode, 'BANKALLOCATIONS.LIST').map((bkNode) => {
                    const bkAmt = parseDecimalAmount(getChildText(bkNode, 'AMOUNT'), isDeemed, true);
                    return {
                        instrument_date: parseUniversalDate(getChildText(bkNode, 'INSTRUMENTDATE', 'DATE')),
                        transaction_type: getChildText(bkNode, 'TRANSACTIONTYPE') || null,
                        transfer_mode: getChildText(bkNode, 'TRANSFERMODE') || null,
                        payment_favouring: getChildText(bkNode, 'PAYMENTFAVOURING') || null,
                        instrument_number: getChildText(bkNode, 'INSTRUMENTNUMBER', 'UNIQUEREFERENCENUMBER') || null,
                        amount: bkAmt.amount || amtInfo.amount
                    };
                }).filter((bk) => bk.transaction_type || bk.transfer_mode || bk.instrument_number || bk.amount > 0);

                const costAllocs = [];
                for (const catNode of getChildren(eNode, 'CATEGORYALLOCATIONS.LIST')) {
                    const catName = getChildText(catNode, 'CATEGORY') || 'Primary Cost Category';
                    for (const ccNode of getChildren(catNode, 'COSTCENTREALLOCATIONS.LIST')) {
                        const ccName = getChildText(ccNode, 'NAME', 'COSTCENTRENAME');
                        const ccAmt = parseDecimalAmount(getChildText(ccNode, 'AMOUNT'), isDeemed, true);
                        if (ccName && ccAmt.amount > 0) {
                            costAllocs.push({ category: catName, cost_centre_name: ccName, amount: ccAmt.amount });
                        }
                    }
                }
                for (const ccNode of getChildren(eNode, 'COSTCENTREALLOCATIONS.LIST')) {
                    const ccName = getChildText(ccNode, 'NAME', 'COSTCENTRENAME');
                    const ccAmt = parseDecimalAmount(getChildText(ccNode, 'AMOUNT'), isDeemed, true);
                    if (ccName && ccAmt.amount > 0) {
                        costAllocs.push({ category: 'Primary Cost Category', cost_centre_name: ccName, amount: ccAmt.amount });
                    }
                }

                parsedPrimaryLines.push({
                    ledger_name: lName,
                    debit_amount: amtInfo.side === 'DR' ? amtInfo.amount : 0,
                    credit_amount: amtInfo.side === 'CR' ? amtInfo.amount : 0,
                    bill_allocations: billAllocs,
                    bank_allocations: bankAllocs,
                    cost_centre_allocations: costAllocs,
                    inventory_allocations: []
                });
            }

            // Inspect Inventory entries & Accounting Allocations carefully WITHOUT double counting!
            const invNodes = [
                ...getChildren(vNode, 'ALLINVENTORYENTRIES.LIST'),
                ...getChildren(vNode, 'INVENTORYENTRIES.LIST')
            ];
            const invAcctLines = [];
            const invItemSnapshots = [];
            for (const invNode of invNodes) {
                const stockItemName = getChildText(invNode, 'STOCKITEMNAME');
                const qtyRaw = getChildText(invNode, 'BILLEDQTY', 'ACTUALQTY');
                const rateRaw = getChildText(invNode, 'RATE');
                const invAmt = parseDecimalAmount(getChildText(invNode, 'AMOUNT'), null, true);
                if (stockItemName) {
                    invItemSnapshots.push({
                        stock_item_name: stockItemName,
                        quantity: parseFloat(String(qtyRaw || '').replace(/[^\d.-]/g, '')) || 0,
                        rate: parseDecimalAmount(rateRaw, null, false).amount,
                        amount: invAmt.amount,
                        godown_name: getChildText(invNode, 'GODOWNNAME', 'BATCHALLOCATIONS.LIST.GODOWNNAME') || null,
                        batch_name: getChildText(invNode, 'BATCHALLOCATIONS.LIST.BATCHNAME') || null
                    });
                }

                for (const aNode of getChildren(invNode, 'ACCOUNTINGALLOCATIONS.LIST')) {
                    const lName = getChildText(aNode, 'LEDGERNAME');
                    if (!lName) continue;
                    const deemedRaw = getChildText(aNode, 'ISDEEMEDPOSITIVE');
                    const isDeemed = deemedRaw ? deemedRaw.toLowerCase() === 'yes' : null;
                    const amtInfo = parseDecimalAmount(getChildText(aNode, 'AMOUNT'), isDeemed, true);
                    if (amtInfo.amount <= 0) continue;

                    invAcctLines.push({
                        ledger_name: lName,
                        debit_amount: amtInfo.side === 'DR' ? amtInfo.amount : 0,
                        credit_amount: amtInfo.side === 'CR' ? amtInfo.amount : 0,
                        bill_allocations: [],
                        bank_allocations: [],
                        cost_centre_allocations: [],
                        inventory_allocations: invItemSnapshots
                    });
                }
            }

            // Guard against nested allocation double counting:
            // Only incorporate invAcctLines if primary ALLLEDGERENTRIES.LIST doesn't already balance on its own.
            const primDr = +parsedPrimaryLines.reduce((s, l) => s + l.debit_amount, 0).toFixed(4);
            const primCr = +parsedPrimaryLines.reduce((s, l) => s + l.credit_amount, 0).toFixed(4);
            const primaryAlreadyBalanced = primDr > 0 && Math.abs(primDr - primCr) < 0.005;

            let parsedLines = parsedPrimaryLines;
            if (!primaryAlreadyBalanced && invAcctLines.length > 0) {
                parsedLines = [...parsedPrimaryLines, ...invAcctLines];
            } else if (invItemSnapshots.length > 0 && parsedPrimaryLines.length > 0) {
                parsedPrimaryLines[0].inventory_allocations = invItemSnapshots;
            }

            // Merge duplicate same-ledger same-side lines cleanly while preserving all allocations
            const mergedMap = new Map();
            for (const line of parsedLines) {
                const sideKey = line.debit_amount > 0 ? 'DR' : 'CR';
                const k = `${line.ledger_name.toLowerCase()}::${sideKey}`;
                if (mergedMap.has(k)) {
                    const prev = mergedMap.get(k);
                    prev.debit_amount = +(prev.debit_amount + line.debit_amount).toFixed(4);
                    prev.credit_amount = +(prev.credit_amount + line.credit_amount).toFixed(4);
                    prev.bill_allocations.push(...(line.bill_allocations || []));
                    prev.bank_allocations.push(...(line.bank_allocations || []));
                    prev.cost_centre_allocations.push(...(line.cost_centre_allocations || []));
                    prev.inventory_allocations.push(...(line.inventory_allocations || []));
                } else {
                    mergedMap.set(k, {
                        ...line,
                        bill_allocations: [...(line.bill_allocations || [])],
                        bank_allocations: [...(line.bank_allocations || [])],
                        cost_centre_allocations: [...(line.cost_centre_allocations || [])],
                        inventory_allocations: [...(line.inventory_allocations || [])]
                    });
                }
            }

            const finalLines = Array.from(mergedMap.values());
            const totalDebit = +finalLines.reduce((s, l) => s + l.debit_amount, 0).toFixed(4);
            const totalCredit = +finalLines.reduce((s, l) => s + l.credit_amount, 0).toFixed(4);

            const vObj = {
                voucher_type_raw: vTypeRaw,
                voucher_type_code: normalizeVoucherTypeCode(vTypeRaw),
                voucher_number: vNumber,
                voucher_date: vDate,
                effective_date: effDate,
                narration,
                reference_number: reference,
                reference_date: refDate,
                guid,
                remote_id: remoteId,
                master_id: masterId,
                alter_id: alterId,
                party_ledger_name: partyLedgerName,
                is_cancelled: isCancelled || isDeleted,
                is_optional: isOptional,
                total_debit: +totalDebit.toFixed(2),
                total_credit: +totalCredit.toFixed(2),
                total_debit_exact: totalDebit,
                total_credit_exact: totalCredit,
                is_balanced: totalDebit > 0 && Math.abs(totalDebit - totalCredit) < 0.005,
                lines: finalLines
            };
            vObj.composite_hash = computeVoucherCompositeHash(vObj);
            allVouchers.push(vObj);
        }
    }

    const sortedGrpResult = sortGroupsParentFirst(groupsRaw);
    const groups = sortedGrpResult.ordered;
    circularGroupErrors = sortedGrpResult.circularErrors;

    // Month / Date filter for Vouchers
    const cleanMonthFilter = String(monthFilter || '').trim().toLowerCase();
    let targetYearMonth = null;
    let targetMonthOnly = null;
    if (cleanMonthFilter) {
        if (/^\d{4}-\d{2}$/.test(cleanMonthFilter)) {
            targetYearMonth = cleanMonthFilter;
        } else if (/^\d{1,2}$/.test(cleanMonthFilter)) {
            targetMonthOnly = cleanMonthFilter.padStart(2, '0');
        } else if (MONTHS_MAP[cleanMonthFilter]) {
            targetMonthOnly = MONTHS_MAP[cleanMonthFilter];
        }
    }

    const vouchers = allVouchers.filter((v) => {
        if (!v.voucher_date) return !targetYearMonth && !targetMonthOnly && !fromDate && !toDate;
        if (targetYearMonth && v.voucher_date.slice(0, 7) !== targetYearMonth) return false;
        if (targetMonthOnly && v.voucher_date.slice(5, 7) !== targetMonthOnly) return false;
        if (fromDate && v.voucher_date < fromDate) return false;
        if (toDate && v.voucher_date > toDate) return false;
        return true;
    });

    // 5. Report pairs (TB, BS, P&L)
    const trialBalanceRows = [];
    const balanceSheetRows = [];
    const profitLossRows = [];

    for (const [nameNode, infoNode] of scan.reportPairs?.trialBalanceRows || []) {
        const name = getChildText(nameNode, 'DSPDISPNAME', 'NAME');
        const drInfo = parseDecimalAmount(getChildText(infoNode, 'DSPCLDRAMT.DSPCLDRAMTA', 'DSPCLDRAMT'), true, true);
        const crInfo = parseDecimalAmount(getChildText(infoNode, 'DSPCLCRAMT.DSPCLCRAMTA', 'DSPCLCRAMT'), false, false);
        if (name) {
            trialBalanceRows.push({
                account_name: name,
                closing_debit: drInfo.amount,
                closing_credit: crInfo.amount
            });
        }
    }

    for (const [nameNode, amtNode] of scan.reportPairs?.balanceSheetRows || []) {
        const name = getChildText(nameNode, 'DSPACCNAME.DSPDISPNAME', 'NAME');
        const subAmt = parseDecimalAmount(getChildText(amtNode, 'BSSUBAMT'), null, true);
        const mainAmt = parseDecimalAmount(getChildText(amtNode, 'BSMAINAMT'), null, true);
        const amt = mainAmt.amount > 0 ? mainAmt : subAmt;
        if (name) {
            balanceSheetRows.push({
                particulars: name,
                amount: amt.amount,
                side: amt.side,
                is_total_or_group: mainAmt.amount > 0 && subAmt.amount === 0
            });
        }
    }

    for (const [nameNode, amtNode] of scan.reportPairs?.profitLossRows || []) {
        const name = getChildText(nameNode, 'DSPACCNAME.DSPDISPNAME', 'NAME');
        const subAmt = parseDecimalAmount(getChildText(amtNode, 'PLSUBAMT'), null, true);
        const mainAmt = parseDecimalAmount(getChildText(amtNode, 'BSMAINAMT', 'PLMAINAMT'), null, true);
        const amt = mainAmt.amount > 0 ? mainAmt : subAmt;
        if (name) {
            profitLossRows.push({
                particulars: name,
                amount: amt.amount,
                side: amt.side,
                is_total_or_group: mainAmt.amount > 0 && subAmt.amount === 0
            });
        }
    }

    const detectedMonths = Array.from(
        new Set(allVouchers.map((v) => (v.voucher_date ? v.voucher_date.slice(0, 7) : null)).filter(Boolean))
    ).sort();

    const unmappedFinancialFields = detectUnmappedFinancialFields(scan, formatInfo.source_format);

    return {
        header: headerInfo,
        format_info: formatInfo,
        groups,
        ledgers,
        stockItems,
        vouchers,
        closingValuations,
        currencies,
        units,
        godowns,
        stockGroups,
        stockCategories,
        costCategories,
        costCentres,
        voucherTypes,
        circular_group_errors: circularGroupErrors,
        unmapped_financial_fields: unmappedFinancialFields,
        total_vouchers_in_xml: allVouchers.length,
        filtered_out_vouchers_count: allVouchers.length - vouchers.length,
        detected_months: detectedMonths,
        trialBalanceRows,
        balanceSheetRows,
        profitLossRows
    };
};

const detectBestModule = (parsed, requestedModule = 'AUTO_DETECT') => {
    if (requestedModule && !['AUTO_DETECT', 'UNIVERSAL_XML', 'COMBINED'].includes(requestedModule) && VALID_MODULES.has(requestedModule)) {
        return requestedModule;
    }
    if (parsed.format_info?.source_format === RECOGNIZED_FORMATS.UNKNOWN_ACCOUNTING_XML) return 'CUSTOM_XML';
    if (parsed.trialBalanceRows.length > 0) return 'TRIAL_BALANCE';
    if (parsed.balanceSheetRows.length > 0) return 'BALANCE_SHEET';
    if (parsed.profitLossRows.length > 0) return 'PROFIT_AND_LOSS';
    if (parsed.vouchers.length > 0 && parsed.groups.length === 0 && parsed.ledgers.length === 0) return 'DAY_BOOK';
    if (parsed.vouchers.length > 0 && (parsed.groups.length > 0 || parsed.ledgers.length > 0)) return 'AUTO_DETECT';
    if (parsed.vouchers.length > 0) return 'DAY_BOOK';
    return 'MASTER_DATA';
};

/**
 * Dry-run preview against live company DB showing detected source format, target tables,
 * validations, FY carry-forward checks, closing valuations, and conflicts before committing.
 */
export const previewTallyXmlImport = async (db, companyId, opts = {}) => {
    if (!companyId) throw createServiceError('Company ID is required.', 400);

    const {
        xmlContent,
        moduleType = 'AUTO_DETECT',
        monthFilter = null,
        fromDate = null,
        toDate = null,
        branchId = null,
        stockTargetTable = 'products',
        importGroups = true,
        importLedgers = true,
        importClosingValuations = true,
        importVouchers = true,
        updateExistingLedgerOpening = false,
        autoCreateMissingLedgers = false,
        allowClosedFy = false,
        includeFinancialImpact = true,
        customMapping = null,
        mappingProfileId = null
    } = opts;

    if (!xmlContent) throw createServiceError('XML content or file is required.', 400);
    if (!VALID_MODULES.has(moduleType)) throw createServiceError(`Unsupported module type: ${moduleType}`, 400);

    // Load saved mapping profile if requested, or auto-match signature for custom XML
    let mappingProfile = null;
    if (mappingProfileId) {
        const mpRes = await db.query(
            `SELECT * FROM xml_mapping_profiles WHERE company_id = $1 AND profile_id = $2 AND is_active = TRUE LIMIT 1`,
            [companyId, Number(mappingProfileId)]
        );
        mappingProfile = mpRes.rows[0] || null;
        if (!mappingProfile) throw createServiceError(`Mapping profile ${mappingProfileId} not found.`, 404);
    }

    let parsed = parseTallyXmlEntities(xmlContent, {
        monthFilter,
        fromDate,
        toDate,
        customMapping,
        mappingProfile
    });

    // If format is UNKNOWN_ACCOUNTING_XML and no explicit mapping was provided, check saved profiles matching root_signature
    if (parsed.format_info?.source_format === RECOGNIZED_FORMATS.UNKNOWN_ACCOUNTING_XML && !customMapping && !mappingProfile) {
        const sig = parsed.format_info.signature;
        const savedRes = await db.query(
            `SELECT * FROM xml_mapping_profiles WHERE company_id = $1 AND root_signature = $2 AND is_active = TRUE ORDER BY updated_at DESC LIMIT 1`,
            [companyId, sig]
        );
        if (savedRes.rows.length > 0) {
            mappingProfile = savedRes.rows[0];
            parsed = parseTallyXmlEntities(xmlContent, {
                monthFilter,
                fromDate,
                toDate,
                mappingProfile
            });
        }
    }

    const resolvedModule = detectBestModule(parsed, moduleType);
    const targetBranchId = branchId ? Number(branchId) : null;

    // Load live company/branch masters for matching and conflict checks
    // Note: include company-wide (branch_id IS NULL) reserved system ledgers so Profit & Loss A/c always matches in preview!
    // Skip heavy voucher scan when incoming XML has no vouchers (e.g. Master-only import).
    const hasIncomingVouchers = parsed.vouchers.length > 0;
    const loadTasks = [
        () => getCompanyGroupsHierarchy(db, companyId, { includeInactive: true, branchId: targetBranchId }),
        () => db.query(
            `SELECT ledger_id, branch_id, ledger_name, ledger_code, group_id, tally_guid, remote_id, master_id,
                    is_reserved_system_account, system_role, opening_balance, opening_balance_type
             FROM ledgers
             WHERE company_id = $1
               AND ($2::BIGINT IS NULL OR branch_id = $2::BIGINT OR (is_reserved_system_account = TRUE AND branch_id IS NULL))`,
            [companyId, targetBranchId]
        ),
        () => hasIncomingVouchers
            ? db.query(`
                WITH vtot AS MATERIALIZED (
                    SELECT vl.voucher_id, SUM(vl.debit_amount) AS total_debit
                    FROM voucher_lines vl
                    INNER JOIN vouchers v2 ON v2.voucher_id = vl.voucher_id
                    WHERE v2.company_id = $1
                      AND ($2::BIGINT IS NULL OR v2.branch_id = $2::BIGINT)
                    GROUP BY vl.voucher_id
                )
                SELECT v.voucher_id, v.voucher_number, v.idempotency_key, v.tally_guid, v.remote_id, v.financial_year_id,
                       TO_CHAR(v.voucher_date, 'YYYY-MM-DD') AS voucher_date, vt.base_category, vt.voucher_type_code,
                       COALESCE(v.is_cancelled, FALSE) AS is_cancelled,
                       COALESCE(vtot.total_debit, 0) AS total_debit
                FROM vouchers v
                JOIN voucher_types vt ON vt.voucher_type_id = v.voucher_type_id
                LEFT JOIN vtot ON vtot.voucher_id = v.voucher_id
                WHERE v.company_id = $1
                  AND ($2::BIGINT IS NULL OR v.branch_id = $2::BIGINT)
            `, [companyId, targetBranchId])
            : Promise.resolve({ rows: [] }),
        () => db.query(`SELECT branch_id, branch_name FROM branches WHERE company_id = $1 AND ($2::BIGINT IS NULL OR branch_id = $2::BIGINT) ORDER BY branch_id ASC`, [companyId, targetBranchId]),
        () => db.query(`SELECT product_id, product_name, product_code FROM products WHERE company_id = $1 AND ($2::BIGINT IS NULL OR branch_id IS NULL OR branch_id = $2::BIGINT)`, [companyId, targetBranchId]),
        () => db.query(`SELECT material_id, material_name, material_code FROM raw_materials WHERE company_id = $1 AND ($2::BIGINT IS NULL OR branch_id IS NULL OR branch_id = $2::BIGINT)`, [companyId, targetBranchId]),
        () => db.query(`
            SELECT financial_year_id, year_label, TO_CHAR(start_date, 'YYYY-MM-DD') AS start_date, TO_CHAR(end_date, 'YYYY-MM-DD') AS end_date, is_closed, is_current
            FROM financial_years WHERE company_id = $1 ORDER BY start_date DESC
        `, [companyId]),
        () => db.query(`
            SELECT valuation_id, ledger_id, valuation_type, TO_CHAR(valuation_date, 'YYYY-MM-DD') AS valuation_date, amount, balance_type
            FROM ledger_closing_valuations
            WHERE company_id = $1 AND ($2::BIGINT IS NULL OR branch_id IS NULL OR branch_id = $2::BIGINT)
        `, [companyId, targetBranchId]),
        () => db.query(`
            SELECT financial_year_id, ledger_id, opening_balance, opening_balance_type
            FROM ledger_opening_balances
            WHERE company_id = $1 AND ($2::BIGINT IS NULL OR branch_id IS NULL OR branch_id = $2::BIGINT)
        `, [companyId, targetBranchId])
    ];
    const isSingleClient = typeof db.release === 'function';
    const [existingGroups, ledgersRes, vouchersRes, branchesRes, productsRes, rmRes, fyRes, valuationsRes, openingBalRes] = isSingleClient
        ? await (async () => { const out = []; for (const fn of loadTasks) out.push(await fn()); return out; })()
        : await Promise.all(loadTasks.map((fn) => fn()));

    const groupByName = new Map(existingGroups.map((g) => [g.group_name.trim().toLowerCase(), g]));
    const groupByGuid = new Map(existingGroups.filter((g) => g.tally_guid).map((g) => [g.tally_guid, g]));
    const groupByCanonical = new Map(existingGroups.filter((g) => g.system_group_code).map((g) => [g.system_group_code, g]));
    const incomingGroupSet = new Set(parsed.groups.map((g) => g.group_name.trim().toLowerCase()));

    const ledgerByName = new Map(ledgersRes.rows.map((l) => [l.ledger_name.trim().toLowerCase(), l]));
    const ledgerByGuid = new Map(ledgersRes.rows.filter((l) => l.tally_guid).map((l) => [l.tally_guid, l]));
    const cashSystemLedger = ledgersRes.rows.find((l) => l.system_role === 'CASH') || null;
    if (cashSystemLedger && !ledgerByName.has('cash')) {
        ledgerByName.set('cash', cashSystemLedger);
    }
    const reservedPnlLedger = ledgersRes.rows.find((l) => l.system_role === 'PROFIT_AND_LOSS' || l.is_reserved_system_account) || null;
    const incomingLedgerMap = new Map(parsed.ledgers.map((l) => [l.ledger_name.trim().toLowerCase(), l]));

    const existingVoucherByFyNum = new Map();
    const existingIdempKeys = new Set();
    const existingVoucherGuids = new Map();
    for (const v of vouchersRes.rows) {
        const cat = String(v.base_category || v.voucher_type_code || '').toUpperCase();
        const fyKey = v.financial_year_id ? String(v.financial_year_id) : 'NOFY';
        existingVoucherByFyNum.set(`${fyKey}::${cat}::${String(v.voucher_number || '').trim().toLowerCase()}`, v);
        if (v.idempotency_key) existingIdempKeys.add(v.idempotency_key);
        if (v.tally_guid) existingVoucherGuids.set(v.tally_guid, v);
    }

    const existingProdNames = new Set(productsRes.rows.map((p) => p.product_name.trim().toLowerCase()));
    const existingRmNames = new Set(rmRes.rows.map((r) => r.material_name.trim().toLowerCase()));
    const existingValMap = new Map(
        valuationsRes.rows.map((val) => [`${val.ledger_id}::${val.valuation_type}::${val.valuation_date}`, val])
    );

    const detectedFyMap = new Map();
    const registerDetectedFy = (dateStr) => {
        if (!dateStr) return null;
        const matchingFy = fyRes.rows.find((fy) => dateStr >= fy.start_date && dateStr <= fy.end_date);
        const label = matchingFy?.year_label || computeFyLabelForDate(dateStr);
        if (label) {
            detectedFyMap.set(label, {
                year_label: label,
                exists_in_db: Boolean(matchingFy),
                financial_year_id: matchingFy?.financial_year_id || null,
                is_closed: Boolean(matchingFy?.is_closed),
                is_current: Boolean(matchingFy?.is_current)
            });
        }
        return { matchingFy, label };
    };

    // Detect FY from header / ledger starting_from / closing valuation dates
    if (parsed.header.period_from) registerDetectedFy(parsed.header.period_from);
    if (parsed.header.period_to) registerDetectedFy(parsed.header.period_to);
    for (const cv of parsed.closingValuations) registerDetectedFy(cv.valuation_date);
    for (const l of parsed.ledgers) {
        if (l.starting_from) registerDetectedFy(l.starting_from);
    }

    // 1. Groups preview -> table: account_groups
    const circularSet = new Set();
    for (const ce of parsed.circular_group_errors || []) {
        const m = ce.match(/"([^"]+)"/);
        if (m) circularSet.add(m[1].toLowerCase());
    }
    const groupPreview = parsed.groups.map((g) => {
        const guidMatch = g.guid ? groupByGuid.get(g.guid) : null;
        const canonicalSelf = g.canonical_code ? groupByCanonical.get(g.canonical_code) : null;
        const nameMatch = groupByName.get(g.group_name.trim().toLowerCase());
        const matched = guidMatch || canonicalSelf || nameMatch;
        const parentCanonical = g.parent_canonical_code ? groupByCanonical.get(g.parent_canonical_code) : null;
        const parentExisting = parentCanonical || groupByName.get(g.parent_name.trim().toLowerCase());
        const parentIncoming = incomingGroupSet.has(g.parent_name.trim().toLowerCase());
        const inferred = inferGroupNatureAndGp(g.group_name, g.tally_nature_hint, g.is_revenue);

        let action = 'CREATE';
        let reason = 'New accounting group will be created.';
        if (circularSet.has(g.group_name.toLowerCase())) {
            action = 'ERROR_CIRCULAR_GROUP';
            reason = `Circular group parent relationship detected for "${g.group_name}".`;
        } else if (matched && g.has_net_balance_setting && importGroups && resolvedModule !== 'DAY_BOOK'
            && String(matched.company_id) === String(companyId)
            && String(matched.branch_id ?? '') === String(targetBranchId ?? '')
            && Boolean(matched.net_balance_reporting) !== g.net_balance_reporting) {
            action = 'UPDATE_REPORTING';
            reason = 'Apply the explicit XML net balance setting within the selected scope.';
        } else if (matched?.is_system_group) {
            action = 'SKIP_PREDEFINED';
            reason = `Matches predefined Tally group "${matched.group_name}"${guidMatch ? ' (by GUID)' : ''}.`;
        } else if (matched) {
            action = 'EXISTS';
            reason = `Already exists as "${matched.group_name}"${guidMatch ? ' (by GUID)' : ''}.`;
        } else if (g.parent_name.toLowerCase() !== 'primary' && !parentExisting && !parentIncoming) {
            action = 'ERROR_MISSING_PARENT';
            reason = `Missing parent group "${g.parent_name}" — import parent groups first instead of flattening.`;
        }

        return {
            ...g,
            target_table: 'account_groups',
            matched_group_id: matched?.group_id || null,
            resolved_parent_name: parentExisting?.group_name || (parentIncoming ? g.parent_name : (g.parent_name.toLowerCase() === 'primary' ? 'Primary' : `MISSING: ${g.parent_name}`)),
            inferred_nature: parentExisting?.effective_nature || inferred.nature,
            action,
            reason
        };
    });

    // Determine whether target company already has posted vouchers in an earlier FY (overlap risk guard)
    const hasPostedVouchersInDb = vouchersRes.rows.some((v) => !v.is_cancelled);

    // 2. Ledgers preview -> table: ledgers + ledger_opening_balances
    let totalOpeningDr = 0;
    let totalOpeningCr = 0;
    const ledgerPreview = parsed.ledgers.map((l) => {
        if (l.opening_balance > 0) {
            if (l.opening_balance_type === 'DR') totalOpeningDr += l.opening_balance;
            else totalOpeningCr += l.opening_balance;
        }
        const guidMatch = l.guid ? ledgerByGuid.get(l.guid) : null;
        const existing = guidMatch || (l.is_reserved_pnl ? reservedPnlLedger : null) || ledgerByName.get(l.ledger_name.trim().toLowerCase());
        const canonicalParent = l.parent_canonical_code ? groupByCanonical.get(l.parent_canonical_code) : null;
        const existingParent = canonicalParent || (l.parent_group_name ? groupByName.get(l.parent_group_name.trim().toLowerCase()) : null);
        const incomingParent = l.parent_group_name ? incomingGroupSet.has(l.parent_group_name.trim().toLowerCase()) : false;

        let action = 'CREATE';
        let resolvedGroupName = existingParent?.group_name || (incomingParent ? l.parent_group_name : '');
        let reason = `New ledger under "${resolvedGroupName}".`;

        if (l.is_reserved_pnl) {
            action = 'SKIP_RESERVED';
            resolvedGroupName = 'Primary';
            reason = 'Matches reserved system ledger "Profit & Loss A/c".';
        } else if (existing) {
            const prevOp = parseFloat(existing.opening_balance || 0);
            const differs = Math.abs(prevOp - l.opening_balance) > 0.005 || existing.opening_balance_type !== l.opening_balance_type;
            action = differs ? 'EXISTS_OPENING_DIFF' : 'EXISTS';
            resolvedGroupName = resolvedGroupName || existingGroups.find((g) => g.group_id === existing.group_id)?.group_name || 'Primary';
            reason = differs
                ? `Exists${guidMatch ? ' (by GUID)' : ''} with ${prevOp.toFixed(2)} ${existing.opening_balance_type}; XML has ${l.opening_balance.toFixed(2)} ${l.opening_balance_type}.`
                : `Already exists${guidMatch ? ' (by GUID)' : ''} with identical opening balance.`;
        } else if (!l.parent_group_name || (!existingParent && !incomingParent)) {
            action = 'ERROR_MISSING_GROUP';
            resolvedGroupName = l.parent_group_name ? `MISSING: ${l.parent_group_name}` : 'MISSING (<PARENT/>)';
            reason = l.parent_group_name
                ? `Missing parent group "${l.parent_group_name}" in database or XML.`
                : 'Ledger has no <PARENT> group specified in XML.';
        }

        const effectiveDate = l.starting_from || parsed.header.period_from || null;
        const fyMeta = effectiveDate ? registerDetectedFy(effectiveDate) : null;

        return {
            ...l,
            target_table: 'ledgers',
            matched_ledger_id: existing?.ledger_id || null,
            resolved_group_name: resolvedGroupName || 'MISSING',
            effective_fy_label: fyMeta?.label || null,
            action,
            reason
        };
    });

    // 2b. Closing Valuations preview -> table: ledger_closing_valuations
    const closingValuationPreview = parsed.closingValuations.map((cv) => {
        const lKey = cv.ledger_name.trim().toLowerCase();
        const existingLed = (cv.ledger_guid && ledgerByGuid.get(cv.ledger_guid)) || ledgerByName.get(lKey);
        const inXmlLed = incomingLedgerMap.get(lKey);
        const existingVal = existingLed
            ? existingValMap.get(`${existingLed.ledger_id}::${cv.valuation_type}::${cv.valuation_date}`)
            : null;
        const fyMeta = registerDetectedFy(cv.valuation_date);

        let action = 'CREATE';
        let reason = `Dated valuation (${cv.valuation_date}) for "${cv.ledger_name}" will be stored in ledger_closing_valuations.`;
        if (!existingLed && !inXmlLed) {
            action = 'ERROR_MISSING_LEDGER';
            reason = `Ledger "${cv.ledger_name}" not found for closing valuation.`;
        } else if (existingVal) {
            const differs = Math.abs(Number(existingVal.amount) - cv.amount) > 0.005 || existingVal.balance_type !== cv.balance_type;
            action = differs ? 'UPDATE' : 'EXISTS';
            reason = differs
                ? `Existing valuation (${Number(existingVal.amount).toFixed(2)} ${existingVal.balance_type}) differs from XML (${cv.amount.toFixed(2)} ${cv.balance_type}) — will update.`
                : `Dated valuation already matches (${cv.amount.toFixed(2)} ${cv.balance_type}).`;
        }

        return {
            ...cv,
            target_table: 'ledger_closing_valuations',
            matched_ledger_id: existingLed?.ledger_id || null,
            financial_year_label: fyMeta?.label || 'Auto FY',
            action,
            reason
        };
    });

    // 3. Stock items preview -> table: products / raw_materials
    const targetStockTbl = stockTargetTable === 'raw_materials' ? 'raw_materials' : 'products';
    const stockPreview = parsed.stockItems.map((s) => {
        const exists = targetStockTbl === 'raw_materials'
            ? existingRmNames.has(s.item_name.trim().toLowerCase())
            : existingProdNames.has(s.item_name.trim().toLowerCase());
        return {
            ...s,
            target_table: targetStockTbl,
            action: exists ? 'EXISTS' : 'CREATE',
            reason: exists ? `Already exists in ${targetStockTbl}.` : `Ready to insert into ${targetStockTbl}.`
        };
    });

    // 4. Vouchers preview -> tables: vouchers + voucher_lines + bill_allocations
    const voucherPreview = parsed.vouchers
        .slice()
        .sort((a, b) => String(a.voucher_date || '').localeCompare(String(b.voucher_date || '')))
        .map((v) => {
            const fyMeta = v.voucher_date ? registerDetectedFy(v.voucher_date) : null;
            const matchingFy = fyMeta?.matchingFy || null;
            const expectedFyLabel = fyMeta?.label || null;
            const fyKey = matchingFy ? String(matchingFy.financial_year_id) : 'NOFY';

            const guidMatch = v.guid ? existingVoucherGuids.get(v.guid) : null;
            const fyNumMatch = existingVoucherByFyNum.get(`${fyKey}::${v.voucher_type_code}::${v.voucher_number.trim().toLowerCase()}`);
            const idempCandidate = v.guid
                ? `tally-guid:${v.guid}`
                : `tally-vch:${v.voucher_type_code}:${v.voucher_date}:${v.voucher_number}:${v.composite_hash.slice(0, 12)}`;
            const dupByIdemp = existingIdempKeys.has(idempCandidate);
            const matchedExistingVoucher = guidMatch || fyNumMatch;

            const enrichedLines = v.lines.map((line) => {
                const lKey = line.ledger_name.trim().toLowerCase();
                const existing = ledgerByName.get(lKey);
                const inXml = incomingLedgerMap.has(lKey);
                const isReservedLedger = Boolean(
                    existing?.is_reserved_system_account ||
                    existing?.system_role === 'PROFIT_AND_LOSS' ||
                    (inXml && incomingLedgerMap.get(lKey)?.is_reserved_pnl) ||
                    (reservedPnlLedger && lKey === String(reservedPnlLedger.ledger_name || '').trim().toLowerCase())
                );
                const fallbackGroupCode = guessTallyGroupForMissingLedger(
                    line.ledger_name,
                    v.voucher_type_raw,
                    v.party_ledger_name && v.party_ledger_name.toLowerCase() === lKey,
                    line.debit_amount > 0
                );
                return {
                    ...line,
                    matched_ledger_id: existing?.ledger_id || null,
                    matched_group_id: existing?.group_id || null,
                    is_reserved_ledger: isReservedLedger,
                    will_create_ledger: !existing && !inXml,
                    inferred_group_code: inXml ? incomingLedgerMap.get(lKey).parent_group_name : fallbackGroupCode
                };
            });

            const missingLedgerCount = enrichedLines.filter((x) => !x.matched_ledger_id && !incomingLedgerMap.has(x.ledger_name.trim().toLowerCase())).length;
            const hasReservedNonJournal = v.voucher_type_code !== 'JOURNAL' && enrichedLines.some((x) => x.is_reserved_ledger);

            let action = 'CREATE';
            let reason = 'Matched with Master Data ledgers. Ready to post date-wise.';
            if (v.is_cancelled) {
                if (matchedExistingVoucher && !matchedExistingVoucher.is_cancelled) {
                    action = 'CANCEL_EXISTING';
                    reason = 'Marked cancelled in XML and exists as posted — will mark cancelled with audit trail.';
                } else {
                    action = 'SKIP_CANCELLED';
                    reason = 'Marked cancelled/deleted in XML; excluded from posting.';
                }
            } else if (v.is_optional) {
                action = 'SKIP_OPTIONAL';
                reason = 'Marked Optional in XML; excluded from accounting posting.';
            } else if (!v.voucher_date) {
                action = 'ERROR_DATE';
                reason = 'Missing or invalid voucher date.';
            } else if (!v.is_balanced) {
                action = 'ERROR_UNBALANCED';
                reason = `Unbalanced DR ₹${v.total_debit.toFixed(2)} vs CR ₹${v.total_credit.toFixed(2)}. Artificial balancing entries are prohibited.`;
            } else if (hasReservedNonJournal) {
                action = 'ERROR_RESERVED_LEDGER_NON_JOURNAL';
                reason = `Voucher ${v.voucher_number} (${v.voucher_type_code}) cannot post to reserved system ledger outside Journal vouchers.`;
            } else if (matchedExistingVoucher || dupByIdemp) {
                const existingAmt = Number(matchedExistingVoucher?.total_debit || 0);
                if (matchedExistingVoucher && Math.abs(existingAmt - v.total_debit) > 0.05) {
                    action = 'CONFLICT_VOUCHER';
                    reason = `Voucher ${v.voucher_number} (${expectedFyLabel || v.voucher_date}) already exists with ₹${existingAmt.toFixed(2)} vs XML ₹${v.total_debit.toFixed(2)}.`;
                } else {
                    action = 'SKIP_EXISTING';
                    reason = `Voucher ${v.voucher_number} (${v.voucher_type_code}) already exists in ${expectedFyLabel || 'database'}.`;
                }
            } else if (matchingFy?.is_closed) {
                action = 'ERROR_CLOSED_FY';
                reason = `Financial year ${matchingFy.year_label} covering ${v.voucher_date} is closed.`;
            } else if (missingLedgerCount > 0) {
                if (autoCreateMissingLedgers) {
                    action = 'READY_AUTO_LEDGER';
                    reason = `${missingLedgerCount} ledger(s) not in Master Data — will auto-create during import.`;
                } else {
                    action = 'ERROR_MISSING_LEDGER';
                    reason = `${missingLedgerCount} ledger(s) not found in Master Data — import Master Data XML first.`;
                }
            }

            return {
                ...v,
                lines: enrichedLines,
                target_table: 'vouchers + voucher_lines',
                financial_year_label: expectedFyLabel || 'Auto FY',
                will_auto_create_fy: Boolean(expectedFyLabel && !matchingFy),
                missing_ledger_count: missingLedgerCount,
                matched_voucher_id: matchedExistingVoucher?.voucher_id || null,
                action,
                reason
            };
        });

    // 5. Report Snapshots
    const trialBalancePreview = parsed.trialBalanceRows.map((row) => {
        const lMatch = ledgerByName.get(row.account_name.trim().toLowerCase());
        const gMatch = groupByName.get(row.account_name.trim().toLowerCase());
        return {
            ...row,
            target_table: 'ledgers / tally_xml_imports',
            matched_ledger_id: lMatch?.ledger_id || null,
            matched_group_id: gMatch?.group_id || null,
            match_type: lMatch ? 'LEDGER' : (gMatch ? 'GROUP' : 'NEW_LEDGER'),
            net_balance: +(Math.abs(row.closing_debit - row.closing_credit)).toFixed(2),
            net_side: row.closing_debit >= row.closing_credit ? 'DR' : 'CR'
        };
    });

    const balanceSheetPreview = parsed.balanceSheetRows.map((row) => {
        const gCanonical = resolveCanonicalGroupCode(row.particulars);
        const gMatch = (gCanonical && groupByCanonical.get(gCanonical)) || groupByName.get(row.particulars.trim().toLowerCase());
        const lMatch = ledgerByName.get(row.particulars.trim().toLowerCase());
        const guessedNature = gMatch?.effective_nature || inferGroupNatureAndGp(row.particulars).nature;
        return {
            ...row,
            target_table: 'tally_xml_imports + ledgers',
            matched_group_id: gMatch?.group_id || null,
            matched_ledger_id: lMatch?.ledger_id || null,
            section_nature: guessedNature
        };
    });

    const profitLossPreview = parsed.profitLossRows.map((row) => {
        const gCanonical = resolveCanonicalGroupCode(row.particulars);
        const gMatch = (gCanonical && groupByCanonical.get(gCanonical)) || groupByName.get(row.particulars.trim().toLowerCase());
        const lMatch = ledgerByName.get(row.particulars.trim().toLowerCase());
        const guessed = inferGroupNatureAndGp(row.particulars);
        return {
            ...row,
            target_table: 'tally_xml_imports + ledgers',
            matched_group_id: gMatch?.group_id || null,
            matched_ledger_id: lMatch?.ledger_id || null,
            section_nature: gMatch?.effective_nature || guessed.nature
        };
    });

    const fallbackReportRows = [];
    const fallbackBsRows = [];
    const fallbackPlRows = [];
    if (resolvedModule === 'TRIAL_BALANCE' && trialBalancePreview.length === 0 && ledgerPreview.length > 0) {
        for (const l of ledgerPreview) {
            const amt = l.closing_balance_xml > 0 ? l.closing_balance_xml : l.opening_balance;
            const side = l.closing_balance_xml > 0 ? l.closing_balance_type_xml : l.opening_balance_type;
            fallbackReportRows.push({
                account_name: l.ledger_name,
                parent_group: l.parent_group_name,
                closing_debit: side === 'DR' ? amt : 0,
                closing_credit: side === 'CR' ? amt : 0,
                matched_ledger_id: l.matched_ledger_id,
                match_type: l.matched_ledger_id ? 'LEDGER' : 'NEW_LEDGER',
                target_table: 'ledgers / tally_xml_imports'
            });
        }
    }
    if (resolvedModule === 'BALANCE_SHEET' && balanceSheetPreview.length === 0 && ledgerPreview.length > 0) {
        for (const l of ledgerPreview) {
            const nat = inferGroupNatureAndGp(l.parent_group_name).nature;
            if (!['ASSET', 'LIABILITY'].includes(nat)) continue;
            const amt = l.closing_balance_xml > 0 ? l.closing_balance_xml : l.opening_balance;
            const side = l.closing_balance_xml > 0 ? l.closing_balance_type_xml : l.opening_balance_type;
            fallbackBsRows.push({
                particulars: l.ledger_name,
                parent_group: l.parent_group_name,
                amount: amt,
                side,
                section_nature: nat,
                matched_ledger_id: l.matched_ledger_id,
                target_table: 'tally_xml_imports + ledgers'
            });
        }
    }
    if (resolvedModule === 'PROFIT_AND_LOSS' && profitLossPreview.length === 0 && ledgerPreview.length > 0) {
        for (const l of ledgerPreview) {
            const nat = inferGroupNatureAndGp(l.parent_group_name).nature;
            if (!['INCOME', 'EXPENSE'].includes(nat)) continue;
            const amt = l.closing_balance_xml > 0 ? l.closing_balance_xml : l.opening_balance;
            const side = l.closing_balance_xml > 0 ? l.closing_balance_type_xml : l.opening_balance_type;
            fallbackPlRows.push({
                particulars: l.ledger_name,
                parent_group: l.parent_group_name,
                amount: amt,
                side,
                section_nature: nat,
                matched_ledger_id: l.matched_ledger_id,
                target_table: 'tally_xml_imports + ledgers'
            });
        }
    }

    const effectiveTbRows = trialBalancePreview.length > 0 ? trialBalancePreview : fallbackReportRows;
    const effectiveBsRows = balanceSheetPreview.length > 0 ? balanceSheetPreview : fallbackBsRows;
    const effectivePlRows = profitLossPreview.length > 0 ? profitLossPreview : fallbackPlRows;
    const tbDebitTotal = +effectiveTbRows.reduce((s, r) => s + Number(r.closing_debit || 0), 0).toFixed(2);
    const tbCreditTotal = +effectiveTbRows.reduce((s, r) => s + Number(r.closing_credit || 0), 0).toFixed(2);

    const tableMappings = [];
    const includeMasters = ['AUTO_DETECT', 'UNIVERSAL_XML', 'COMBINED', 'MASTER_DATA', 'TRIAL_BALANCE', 'BALANCE_SHEET', 'PROFIT_AND_LOSS', 'CUSTOM_XML', 'OPENING_BALANCES', 'CLOSING_VALUATIONS', 'INVENTORY'].includes(resolvedModule);
    const includeDayBook = ['AUTO_DETECT', 'UNIVERSAL_XML', 'COMBINED', 'DAY_BOOK', 'CUSTOM_XML'].includes(resolvedModule);

    if (includeMasters && groupPreview.length > 0) {
        tableMappings.push({
            module: 'Master Data (Chart of Accounts)',
            target_table: 'account_groups',
            total_parsed: groupPreview.length,
            ready_to_insert: groupPreview.filter((x) => ['CREATE', 'UPDATE_REPORTING'].includes(x.action)).length,
            existing_or_skipped: groupPreview.filter((x) => x.action === 'EXISTS' || x.action === 'SKIP_PREDEFINED').length,
            warnings: groupPreview.filter((x) => x.action.startsWith('ERROR_')).length
        });
    }
    if (includeMasters && ledgerPreview.length > 0) {
        tableMappings.push({
            module: 'Master Data (Ledgers & Parties)',
            target_table: 'ledgers',
            total_parsed: ledgerPreview.length,
            ready_to_insert: ledgerPreview.filter((x) => x.action === 'CREATE').length,
            existing_or_skipped: ledgerPreview.filter((x) => x.action === 'EXISTS' || x.action === 'EXISTS_OPENING_DIFF' || x.action === 'SKIP_RESERVED').length,
            warnings: ledgerPreview.filter((x) => x.action === 'EXISTS_OPENING_DIFF' || x.action.startsWith('ERROR_')).length
        });
    }
    if (includeMasters && closingValuationPreview.length > 0) {
        tableMappings.push({
            module: 'Dated Closing Stock Valuations',
            target_table: 'ledger_closing_valuations',
            total_parsed: closingValuationPreview.length,
            ready_to_insert: closingValuationPreview.filter((x) => x.action === 'CREATE' || x.action === 'UPDATE').length,
            existing_or_skipped: closingValuationPreview.filter((x) => x.action === 'EXISTS').length,
            warnings: closingValuationPreview.filter((x) => x.action.startsWith('ERROR_')).length
        });
    }
    if (includeMasters && stockPreview.length > 0) {
        tableMappings.push({
            module: 'Master Data (Stock Items)',
            target_table: targetStockTbl,
            total_parsed: stockPreview.length,
            ready_to_insert: stockPreview.filter((x) => x.action === 'CREATE').length,
            existing_or_skipped: stockPreview.filter((x) => x.action === 'EXISTS').length,
            warnings: 0
        });
    }
    if (includeDayBook && voucherPreview.length > 0) {
        tableMappings.push({
            module: 'Day Book / Accounting Vouchers',
            target_table: 'vouchers + voucher_lines',
            total_parsed: voucherPreview.length,
            ready_to_insert: voucherPreview.filter((x) => ['CREATE', 'READY_AUTO_LEDGER', 'CANCEL_EXISTING'].includes(x.action)).length,
            existing_or_skipped: voucherPreview.filter((x) => x.action.startsWith('SKIP_')).length,
            warnings: voucherPreview.filter((x) => x.action.startsWith('ERROR_') || x.action === 'CONFLICT_VOUCHER').length
        });
    }
    if (resolvedModule === 'TRIAL_BALANCE' && effectiveTbRows.length > 0) {
        tableMappings.push({
            module: 'Trial Balance Interchange',
            target_table: 'tally_xml_imports + ledgers',
            total_parsed: effectiveTbRows.length,
            ready_to_insert: effectiveTbRows.length,
            existing_or_skipped: 0,
            warnings: Math.abs(tbDebitTotal - tbCreditTotal) > 0.05 ? 1 : 0
        });
    }
    if (resolvedModule === 'BALANCE_SHEET' && (balanceSheetPreview.length > 0 || ledgerPreview.length > 0)) {
        tableMappings.push({
            module: 'Balance Sheet Interchange',
            target_table: 'tally_xml_imports + account_groups + ledgers',
            total_parsed: balanceSheetPreview.length || ledgerPreview.length,
            ready_to_insert: balanceSheetPreview.length || ledgerPreview.length,
            existing_or_skipped: 0,
            warnings: 0
        });
    }
    if (resolvedModule === 'PROFIT_AND_LOSS' && (profitLossPreview.length > 0 || ledgerPreview.length > 0)) {
        tableMappings.push({
            module: 'Profit & Loss Interchange',
            target_table: 'tally_xml_imports + account_groups + ledgers',
            total_parsed: profitLossPreview.length || ledgerPreview.length,
            ready_to_insert: profitLossPreview.length || ledgerPreview.length,
            existing_or_skipped: 0,
            warnings: 0
        });
    }

    const detectedObjectTypes = [];
    if (groupPreview.length > 0) detectedObjectTypes.push('GROUPS');
    if (ledgerPreview.length > 0) detectedObjectTypes.push('LEDGERS');
    if (closingValuationPreview.length > 0) detectedObjectTypes.push('CLOSING_VALUATIONS');
    if (stockPreview.length > 0) detectedObjectTypes.push('STOCK_ITEMS');
    if (voucherPreview.length > 0) detectedObjectTypes.push('VOUCHERS');
    if (trialBalancePreview.length > 0) detectedObjectTypes.push('TRIAL_BALANCE');
    if (balanceSheetPreview.length > 0) detectedObjectTypes.push('BALANCE_SHEET');
    if (profitLossPreview.length > 0) detectedObjectTypes.push('PROFIT_AND_LOSS');

    const warningsList = [];
    if (hasPostedVouchersInDb && (totalOpeningDr > 0 || totalOpeningCr > 0)) {
        warningsList.push('Existing posted vouchers exist in database; FY-isolated opening balances will be recorded in ledger_opening_balances without duplicating historical transactions.');
    }
    if (Math.abs(totalOpeningDr - totalOpeningCr) > 0.05) {
        warningsList.push(`Imported Ledger Opening Balances have DR ₹${totalOpeningDr.toFixed(2)} vs CR ₹${totalOpeningCr.toFixed(2)} (Diff: ₹${Math.abs(totalOpeningDr - totalOpeningCr).toFixed(2)}).`);
    }

    const missingLedgerNames = Array.from(new Set(
        voucherPreview
            .flatMap((v) => v.lines)
            .filter((ln) => !ln.matched_ledger_id && !incomingLedgerMap.has(ln.ledger_name.trim().toLowerCase()))
            .map((ln) => ln.ledger_name)
    ));

    const invalidVouchers = voucherPreview.filter((v) => v.action.startsWith('ERROR_'));
    const conflictVouchers = voucherPreview.filter((v) => v.action === 'CONFLICT_VOUCHER');
    const duplicateRecordsCount =
        groupPreview.filter((g) => g.action === 'EXISTS' || g.action === 'SKIP_PREDEFINED').length +
        ledgerPreview.filter((l) => l.action === 'EXISTS' || l.action === 'SKIP_RESERVED').length +
        closingValuationPreview.filter((c) => c.action === 'EXISTS').length +
        voucherPreview.filter((v) => v.action === 'SKIP_EXISTING').length;

    let financialImpact = null;
    if (includeFinancialImpact && !parsed.format_info.requires_mapping) {
        financialImpact = await buildImportFinancialImpact(db, companyId, {
            branchId: targetBranchId,
            fromDate,
            toDate,
            groupPreview,
            ledgerPreview,
            closingValuationPreview,
            voucherPreview,
            importGroups,
            importLedgers,
            importClosingValuations,
            importVouchers,
            updateExistingLedgerOpening,
            autoCreateMissingLedgers,
            allowClosedFy
        });
    }

    const sourceVoucherSummary = summarizeVoucherPostings(voucherPreview);
    const unmappedFields = parsed.unmapped_financial_fields || [];
    const unmappedFieldsSummary = {
        total_count: unmappedFields.length,
        financially_significant_count: unmappedFields.filter((f) => f.classification === 'FINANCIALLY_SIGNIFICANT').length,
        accounting_config_count: unmappedFields.filter((f) => f.classification === 'ACCOUNTING_CONFIG').length,
        optional_metadata_count: unmappedFields.filter((f) => f.classification === 'OPTIONAL_METADATA').length,
        unsupported_count: unmappedFields.filter((f) => f.classification === 'UNSUPPORTED').length
    };

    return {
        requested_module: moduleType,
        resolved_module: resolvedModule,
        source_format: parsed.format_info.source_format,
        source_format_label: parsed.format_info.format_label,
        requires_mapping: Boolean(parsed.format_info.requires_mapping),
        structure_signature: parsed.format_info.signature,
        mapping_candidates: parsed.format_info.candidates || [],
        matched_mapping_profile: parsed.format_info.mapping_profile
            ? { profile_id: parsed.format_info.mapping_profile.profile_id, profile_name: parsed.format_info.mapping_profile.profile_name }
            : null,
        detected_object_types: detectedObjectTypes,
        header: parsed.header,
        filters_applied: {
            month_filter: monthFilter || null,
            from_date: fromDate || null,
            to_date: toDate || null,
            branch_id: branchId || branchesRes.rows[0]?.branch_id || null
        },
        available_branches: branchesRes.rows,
        detected_months: parsed.detected_months,
        detected_financial_years: Array.from(detectedFyMap.values()),
        total_vouchers_in_xml: parsed.total_vouchers_in_xml,
        filtered_out_vouchers_count: parsed.filtered_out_vouchers_count,
        table_mappings: tableMappings,
        validation: {
            warnings: warningsList,
            missing_ledger_references: missingLedgerNames,
            duplicate_records_count: duplicateRecordsCount,
            unsupported_or_unmapped_fields: unmappedFields,
            unmapped_fields_summary: unmappedFieldsSummary,
            invalid_transactions_count: invalidVouchers.length,
            invalid_transactions: invalidVouchers.slice(0, 25).map((v) => ({
                voucher_number: v.voucher_number,
                voucher_date: v.voucher_date,
                action: v.action,
                reason: v.reason
            })),
            conflicts_count: conflictVouchers.length,
            conflicts: conflictVouchers.slice(0, 25).map((v) => ({
                voucher_number: v.voucher_number,
                voucher_date: v.voucher_date,
                reason: v.reason
            }))
        },
        preview: {
            groups: groupPreview,
            ledgers: ledgerPreview,
            closing_valuations: closingValuationPreview,
            stock_items: stockPreview,
            vouchers: voucherPreview,
            trial_balance_rows: effectiveTbRows,
            balance_sheet_rows: effectiveBsRows,
            profit_loss_rows: effectivePlRows
        },
        totals: {
            groups_count: groupPreview.length,
            ledgers_count: ledgerPreview.length,
            opening_debit_total: +totalOpeningDr.toFixed(2),
            opening_credit_total: +totalOpeningCr.toFixed(2),
            closing_valuations_count: closingValuationPreview.length,
            closing_valuations_total: +closingValuationPreview.reduce((s, c) => s + Number(c.amount || 0), 0).toFixed(2),
            vouchers_count: voucherPreview.length,
            vouchers_debit_total: Number(sourceVoucherSummary.debit_total),
            vouchers_credit_total: Number(sourceVoucherSummary.credit_total),
            trial_balance_debit_total: tbDebitTotal,
            trial_balance_credit_total: tbCreditTotal,
            trial_balance_difference: +Math.abs(tbDebitTotal - tbCreditTotal).toFixed(2)
        },
        financial_impact: financialImpact,
        pre_import_reconciliation: financialImpact?.pre_import_reconciliation || null
    };
};

const insertAccountGroupTx = async (client, companyId, payload, userId = null) => {
    const prepared = await validateAndPrepareGroupInput(client, companyId, payload);
    const result = await client.query(`
        INSERT INTO account_groups (
            company_id, branch_id, parent_group_id, group_name, alias, group_code,
            nature, is_equity_classification, report_type, normal_balance,
            affects_gross_profit, is_sub_ledger, net_balance_reporting,
            used_for_calculation, purchase_allocation_method,
            is_system_group, is_system_protected, is_active, created_by, tally_guid,
            master_id, remote_id
        ) VALUES (
            $1, $2, $3, $4, $5, $6,
            $7, $8, $9, $10,
            $11, $12, $13,
            $14, $15,
            FALSE, FALSE, TRUE, $16, $17,
            $18, $19
        ) RETURNING *
    `, [
        companyId,
        prepared.branch_id ?? null,
        prepared.parent_group_id,
        prepared.group_name,
        prepared.alias,
        prepared.group_code,
        prepared.nature,
        prepared.is_equity_classification,
        prepared.report_type,
        prepared.normal_balance,
        prepared.affects_gross_profit,
        prepared.is_sub_ledger,
        prepared.net_balance_reporting,
        prepared.used_for_calculation,
        prepared.purchase_allocation_method,
        userId,
        payload.tally_guid || null,
        payload.master_id || null,
        payload.remote_id || null
    ]);
    const created = result.rows[0];
    await recordAccountingAudit(client, {
        companyId,
        entityName: 'account_groups',
        entityId: created.group_id,
        actionType: 'INSERT',
        postState: created,
        performedBy: userId
    });
    return created;
};

/**
 * Fast cached ledger validator/inserter for high-volume XML imports (eliminates O(N) recursive CTE per ledger).
 */
const fastInsertLedgerTx = async (client, companyId, payload, parentGroupInfo, userId = null, skipAudit = false) => {
    const ledgerName = String(payload.ledger_name || '').trim();
    if (!ledgerName) throw createServiceError('Ledger Name is required.', 400);

    const caps = parentGroupInfo.capabilities || buildLedgerCapabilities(parentGroupInfo, false);
    const opBal = Math.max(0, Number(payload.opening_balance || 0));
    const opType = payload.opening_balance_type === 'CR' ? 'CR' : 'DR';
    const opDate = payload.opening_balance_date || payload.starting_from || new Date().toISOString().split('T')[0];
    const taxType = caps.supports_tax_details && ['CGST', 'SGST', 'IGST', 'CESS', 'TDS', 'TCS', 'GST'].includes(String(payload.tax_type || '').toUpperCase())
        ? String(payload.tax_type).toUpperCase()
        : 'NONE';

    const maintainBillByBill = caps.supports_bill_by_bill ? Boolean(payload.maintain_bill_by_bill) : false;
    const isCostCentres = caps.supports_cost_centres ? Boolean(payload.is_cost_centres_applicable) : false;
    const isReconcil = caps.supports_reconciliation ? Boolean(payload.is_reconciliation_enabled) : false;
    const mailingDetails = caps.supports_mailing_details && payload.mailing_details ? JSON.stringify(payload.mailing_details) : null;
    const bankingDetails = caps.supports_banking_details && payload.banking_details ? JSON.stringify(payload.banking_details) : null;
    const taxDetails = caps.supports_tax_details && payload.tax_details ? JSON.stringify(payload.tax_details) : null;

    const result = await client.query(`
        INSERT INTO ledgers (
            company_id, branch_id, group_id, ledger_name, alias, ledger_code, currency_code,
            opening_balance, opening_balance_type, opening_balance_date, starting_from, notes,
            current_balance, current_balance_type,
            maintain_bill_by_bill, default_credit_period_days, credit_limit,
            tax_type, is_cost_centres_applicable, is_reconciliation_enabled,
            mailing_details, banking_details, tax_details,
            created_by, updated_by, is_active, is_system_defined, tally_guid, master_id, remote_id
        ) VALUES (
            $1, $2, $3, $4, $5, $6, $7,
            $8, $9, $10, $11, $12,
            $8, $9,
            $13, 0, 0,
            $14, $15, $16,
            $17, $18, $19,
            $20, $20, TRUE, FALSE, $21, $22, $23
        ) RETURNING *
    `, [
        companyId,
        payload.branch_id ?? null,
        parentGroupInfo.group_id,
        ledgerName,
        payload.alias || null,
        payload.ledger_code,
        (payload.currency_code || 'INR').slice(0, 3),
        opBal,
        opType,
        opDate,
        payload.starting_from || null,
        payload.notes || null,
        maintainBillByBill,
        taxType,
        isCostCentres,
        isReconcil,
        mailingDetails,
        bankingDetails,
        taxDetails,
        userId,
        payload.tally_guid || null,
        payload.master_id || null,
        payload.remote_id || null
    ]);

    const created = result.rows[0];
    if (!skipAudit) {
        await recordAccountingAudit(client, {
            companyId,
            entityName: 'ledgers',
            entityId: created.ledger_id,
            actionType: 'INSERT',
            postState: created,
            performedBy: userId
        });
    }
    return created;
};

const updateLedgerTx = async (client, companyId, existingLedger, payload, userId = null) => {
    const prepared = await validateAndPrepareLedgerInput(client, companyId, payload, existingLedger);
    const { sanitized } = prepared;
    const opDate = sanitized.opening_balance_date || existingLedger.opening_balance_date || new Date().toISOString().split('T')[0];

    const updated = await client.query(`
        UPDATE ledgers SET
            opening_balance = $1,
            opening_balance_type = $2,
            opening_balance_date = $3,
            mailing_details = COALESCE($4, mailing_details),
            banking_details = COALESCE($5, banking_details),
            tax_details = COALESCE($6, tax_details),
            updated_by = $7,
            updated_at = CURRENT_TIMESTAMP
        WHERE ledger_id = $8 AND company_id = $9
        RETURNING *
    `, [
        sanitized.opening_balance,
        sanitized.opening_balance_type,
        opDate,
        sanitized.mailing_details ? JSON.stringify(sanitized.mailing_details) : null,
        sanitized.banking_details ? JSON.stringify(sanitized.banking_details) : null,
        sanitized.tax_details ? JSON.stringify(sanitized.tax_details) : null,
        userId,
        existingLedger.ledger_id,
        companyId
    ]);
    await recordAccountingAudit(client, {
        companyId,
        entityName: 'ledgers',
        entityId: existingLedger.ledger_id,
        actionType: 'UPDATE',
        preState: existingLedger,
        postState: updated.rows[0],
        performedBy: userId,
        reason: payload.reason || 'Updated via Universal XML Interchange'
    });
    return updated.rows[0];
};

const ensureLedgerForImport = async (
    client,
    companyId,
    userId,
    ledgerName,
    inferredGroupCode,
    groupMaps,
    ledgerByName,
    usedLedgerCodes,
    branchId = null
) => {
    const key = ledgerName.trim().toLowerCase();
    if (ledgerByName.has(key)) {
        return ledgerByName.get(key);
    }

    const { groupByName, groupByCanonical } = groupMaps;
    const targetGroup =
        groupByCanonical.get(inferredGroupCode) ||
        groupByName.get(String(inferredGroupCode || '').trim().toLowerCase()) ||
        groupByCanonical.get('SUSPENSE_ACCOUNT');

    if (!targetGroup) {
        throw createServiceError(`Cannot resolve accounting group for ledger "${ledgerName}".`, 400);
    }

    let codeCandidate = normalizeCodeFromName(ledgerName, 'TLY');
    if (usedLedgerCodes.has(codeCandidate.toUpperCase())) {
        codeCandidate = `${codeCandidate.slice(0, 36)}-${usedLedgerCodes.size + 1}`;
    }
    usedLedgerCodes.add(codeCandidate.toUpperCase());

    const created = await fastInsertLedgerTx(
        client,
        companyId,
        {
            branch_id: branchId,
            ledger_name: ledgerName.trim(),
            ledger_code: codeCandidate,
            opening_balance: 0,
            opening_balance_type: targetGroup.normal_balance || 'DR',
            notes: 'Auto-created via Universal XML Interchange'
        },
        targetGroup,
        userId,
        false
    );
    ledgerByName.set(key, created);
    return created;
};

const upsertExternalIdTx = async (client, { companyId, branchId, entityType, internalId, sourceSystem, guid, masterId, remoteId, compositeHash, importId }) => {
    if (!guid && !masterId && !remoteId && !compositeHash) return;
    await client.query(`
        INSERT INTO xml_external_identifiers (
            company_id, branch_id, entity_type, internal_id, source_system,
            external_guid, external_master_id, external_remote_id, composite_hash, last_import_id
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
        ON CONFLICT (company_id, (COALESCE(branch_id, 0::BIGINT)), entity_type, internal_id, source_system)
        DO UPDATE SET
            external_guid = COALESCE(EXCLUDED.external_guid, xml_external_identifiers.external_guid),
            external_master_id = COALESCE(EXCLUDED.external_master_id, xml_external_identifiers.external_master_id),
            external_remote_id = COALESCE(EXCLUDED.external_remote_id, xml_external_identifiers.external_remote_id),
            composite_hash = COALESCE(EXCLUDED.composite_hash, xml_external_identifiers.composite_hash),
            last_import_id = EXCLUDED.last_import_id,
            updated_at = CURRENT_TIMESTAMP
    `, [companyId, branchId ?? null, entityType, internalId, sourceSystem || 'TALLY', guid || null, masterId || null, remoteId || null, compositeHash || null, importId || null]);
};

/**
 * Transactional Universal XML Import Execution -> inserts into real SME tables with full
 * FY isolation, dated closing valuations, duplicate prevention, and reconciliation.
 */
export const executeTallyXmlImport = async (db, companyId, userId = null, opts = {}) => {
    if (!companyId) throw createServiceError('Company ID is required.', 400);

    const {
        xmlContent,
        fileName = 'tally-export.xml',
        moduleType = 'AUTO_DETECT',
        monthFilter = null,
        fromDate = null,
        toDate = null,
        branchId = null,
        stockTargetTable = 'products',
        importGroups = true,
        importLedgers = true,
        importClosingValuations = true,
        importStockItems = true,
        importVouchers = true,
        updateExistingLedgerOpening = false,
        autoCreateMissingLedgers = false,
        syncReportOpeningBalances = false,
        allowClosedFy = false,
        customMapping = null,
        mappingProfileId = null,
        saveMappingProfileName = null
    } = opts;

    const previewBundle = await previewTallyXmlImport(db, companyId, {
        xmlContent,
        moduleType,
        monthFilter,
        fromDate,
        toDate,
        branchId,
        stockTargetTable,
        autoCreateMissingLedgers,
        includeFinancialImpact: false,
        customMapping,
        mappingProfileId
    });

    if (previewBundle.requires_mapping) {
        throw createServiceError(
            'Unrecognized XML accounting schema: please configure or select a field mapping profile before importing.',
            400,
            {
                requires_mapping: true,
                structure_signature: previewBundle.structure_signature,
                mapping_candidates: previewBundle.mapping_candidates
            }
        );
    }

    const resolvedModule = previewBundle.resolved_module;
    const ownsClient = typeof db.release !== 'function';
    const client = ownsClient ? await db.connect() : db;

    const summary = {
        groups_created: 0,
        groups_skipped: 0,
        groups_updated: 0,
        ledgers_created: 0,
        ledgers_updated: 0,
        ledgers_skipped: 0,
        closing_valuations_created: 0,
        closing_valuations_updated: 0,
        closing_valuations_skipped: 0,
        stock_items_created: 0,
        stock_items_skipped: 0,
        vouchers_created: 0,
        vouchers_skipped: 0,
        vouchers_cancelled: 0,
        vouchers_failed: 0,
        report_rows_stored: 0,
        auto_created_financial_years: [],
        financial_years_touched: [],
        warnings: [...(previewBundle.validation?.warnings || [])],
        errors: []
    };
    const autoCreatedFySet = new Set();
    const touchedFyMap = new Map();
    const touchedTables = new Set();

    const fileHash = Buffer.isBuffer(xmlContent)
        ? crypto.createHash('sha256').update(xmlContent).digest('hex')
        : crypto.createHash('sha256').update(String(xmlContent)).digest('hex');

    try {
        await client.query('BEGIN');

        // Validate userId exists if passed
        let validUserId = userId || null;
        if (validUserId) {
            const uChk = await client.query(`SELECT employee_id FROM employees WHERE employee_id = $1 LIMIT 1`, [validUserId]);
            if (uChk.rows.length === 0) validUserId = null;
        }

        const explicitBranchId = branchId ? Number(branchId) : null;
        let resolvedBranchId = explicitBranchId;
        if (!resolvedBranchId) {
            const bRes = await client.query(
                `SELECT branch_id FROM branches WHERE company_id = $1 ORDER BY branch_id ASC LIMIT 1`,
                [companyId]
            );
            resolvedBranchId = bRes.rows[0]?.branch_id || null;
        }
        const masterBranchId = explicitBranchId;

        if (masterBranchId) {
            await ensurePredefinedSystemLedgers(client, companyId, null, masterBranchId);
        }

        // Save reusable custom mapping profile if requested
        let savedProfileId = mappingProfileId || previewBundle.matched_mapping_profile?.profile_id || null;
        if (saveMappingProfileName && customMapping) {
            const mpRes = await client.query(`
                INSERT INTO xml_mapping_profiles (
                    company_id, profile_name, source_format, root_signature, field_mappings, created_by
                ) VALUES ($1, $2, 'CUSTOM_XML', $3, $4::jsonb, $5)
                ON CONFLICT (company_id, (LOWER(TRIM(profile_name))))
                DO UPDATE SET
                    root_signature = EXCLUDED.root_signature,
                    field_mappings = EXCLUDED.field_mappings,
                    is_active = TRUE,
                    updated_at = CURRENT_TIMESTAMP
                RETURNING profile_id
            `, [companyId, String(saveMappingProfileName).trim(), previewBundle.structure_signature, JSON.stringify(customMapping), validUserId]);
            savedProfileId = mpRes.rows[0]?.profile_id || savedProfileId;
            touchedTables.add('xml_mapping_profiles');
        }

        const reloadGroupMaps = async () => {
            const allGroups = await getCompanyGroupsHierarchy(client, companyId, { includeInactive: true, branchId: masterBranchId });
            return {
                allGroups,
                groupByName: new Map(allGroups.map((g) => [g.group_name.trim().toLowerCase(), g])),
                groupByGuid: new Map(allGroups.filter((g) => g.tally_guid).map((g) => [g.tally_guid, g])),
                groupByCanonical: new Map(allGroups.filter((g) => g.system_group_code).map((g) => [g.system_group_code, g]))
            };
        };

        let groupMaps = await reloadGroupMaps();
        const ledRes = await client.query(
            `SELECT * FROM ledgers
             WHERE company_id = $1
               AND ($2::BIGINT IS NULL OR branch_id = $2::BIGINT OR (is_reserved_system_account = TRUE AND branch_id IS NULL))`,
            [companyId, masterBranchId]
        );
        const ledgerByName = new Map(ledRes.rows.map((l) => [l.ledger_name.trim().toLowerCase(), l]));
        const ledgerByGuid = new Map(ledRes.rows.filter((l) => l.tally_guid).map((l) => [l.tally_guid, l]));
        const usedLedgerCodes = new Set(ledRes.rows.map((l) => String(l.ledger_code || '').toUpperCase()));
        const cashSystemLed = ledRes.rows.find((l) => l.system_role === 'CASH') || null;
        if (cashSystemLed && !ledgerByName.has('cash')) {
            ledgerByName.set('cash', cashSystemLed);
        }

        // Check existing voucher counts per FY so we can enforce Stage 8 FY opening balance safety
        const existingFyVchRes = await client.query(`
            SELECT financial_year_id, COUNT(*)::INT AS cnt
            FROM vouchers
            WHERE company_id = $1 AND is_posted = TRUE AND COALESCE(is_cancelled, FALSE) = FALSE
            GROUP BY financial_year_id
        `, [companyId]);
        const voucherCountByFy = new Map(existingFyVchRes.rows.map((r) => [String(r.financial_year_id), r.cnt]));
        const existingFyListRes = await client.query(
            `SELECT financial_year_id, year_label, TO_CHAR(start_date, 'YYYY-MM-DD') AS start_date, TO_CHAR(end_date, 'YYYY-MM-DD') AS end_date, is_current, is_closed
             FROM financial_years WHERE company_id = $1 ORDER BY start_date ASC`,
            [companyId]
        );

        // 1. Insert Accounting Groups (parent-first, with in-memory map updates to avoid repeated CTE queries!)
        let groupsCreatedInTx = 0;
        if (importGroups && previewBundle.preview.groups.length > 0 && resolvedModule !== 'DAY_BOOK') {
            for (const g of previewBundle.preview.groups) {
                const nameKey = g.group_name.trim().toLowerCase();
                const existingGrp = (g.guid && groupMaps.groupByGuid.get(g.guid))
                    || (g.canonical_code && groupMaps.groupByCanonical.get(g.canonical_code))
                    || groupMaps.groupByName.get(nameKey);
                if (g.action === 'UPDATE_REPORTING') {
                    const updated = await client.query(
                        `UPDATE account_groups SET net_balance_reporting = $1
                         WHERE company_id = $2 AND group_id = $3 AND branch_id IS NOT DISTINCT FROM $4::BIGINT`,
                        [g.net_balance_reporting, companyId, g.matched_group_id, masterBranchId]
                    );
                    if (updated.rowCount !== 1) throw new Error('Group reporting scope changed during import.');
                    summary.groups_updated++;
                    touchedTables.add('account_groups');
                    continue;
                }
                if (g.action === 'ERROR_CIRCULAR_GROUP') {
                    summary.errors.push(g.reason);
                    continue;
                }
                if (g.action === 'SKIP_PREDEFINED' || g.action === 'EXISTS' || existingGrp) {
                    if (existingGrp && g.guid && !existingGrp.tally_guid) {
                        await client.query(`UPDATE account_groups SET tally_guid = $1 WHERE group_id = $2 AND tally_guid IS NULL`, [g.guid, existingGrp.group_id]);
                    }
                    summary.groups_skipped++;
                    continue;
                }

                const isRootPrimary = g.parent_name.trim().toLowerCase() === 'primary';
                const parentCanon = g.parent_canonical_code ? groupMaps.groupByCanonical.get(g.parent_canonical_code) : null;
                const parentMatch = parentCanon || groupMaps.groupByName.get(g.parent_name.trim().toLowerCase());

                if (!isRootPrimary && !parentMatch) {
                    summary.errors.push(`Group "${g.group_name}": Missing parent group "${g.parent_name}". Skipped instead of flattening under Primary.`);
                    continue;
                }

                const inferred = inferGroupNatureAndGp(g.group_name, g.tally_nature_hint, g.is_revenue);

                const createdGrp = await insertAccountGroupTx(
                    client,
                    companyId,
                    {
                        branch_id: masterBranchId,
                        group_name: g.group_name.trim(),
                        alias: g.alias,
                        tally_guid: g.guid || null,
                        master_id: g.master_id || null,
                        remote_id: g.remote_id || null,
                        parent_group_id: isRootPrimary ? null : parentMatch.group_id,
                        nature: isRootPrimary ? inferred.nature : undefined,
                        affects_gross_profit: isRootPrimary ? inferred.affects_gross_profit : undefined,
                        is_sub_ledger: g.is_sub_ledger,
                        net_balance_reporting: g.net_balance_reporting
                    },
                    validUserId
                );

                // Immediately register in in-memory groupMaps (no expensive CTE query inside loop!)
                const parentCaps = parentMatch?.capabilities || {};
                const effNature = isRootPrimary ? createdGrp.nature : (parentMatch.effective_nature || parentMatch.nature);
                const enrichedCreated = {
                    ...createdGrp,
                    effective_nature: effNature,
                    effective_affects_gross_profit: Boolean(createdGrp.affects_gross_profit),
                    capabilities: isRootPrimary ? {} : parentCaps
                };
                groupMaps.groupByName.set(nameKey, enrichedCreated);
                if (createdGrp.tally_guid) groupMaps.groupByGuid.set(createdGrp.tally_guid, enrichedCreated);

                summary.groups_created++;
                groupsCreatedInTx++;
                touchedTables.add('account_groups');
            }
            if (groupsCreatedInTx > 0) {
                groupMaps = await reloadGroupMaps();
            }
        }

        // Resolve target FY for ledger opening balances if header/ledger starting_from specifies a date
        const openingRefDate = previewBundle.header.period_from ||
            previewBundle.preview.ledgers.find((l) => l.starting_from)?.starting_from ||
            null;
        let openingFyContext = null;
        if (openingRefDate) {
            openingFyContext = await resolveFinancialYearForDate(client, companyId, openingRefDate, {
                enforceOpen: false,
                autoCreateMissingYear: true
            });
            if (openingFyContext.auto_created) {
                autoCreatedFySet.add(openingFyContext.year_label);
                touchedTables.add('financial_years');
            }
        } else if (existingFyListRes.rows.length > 0) {
            const curr = existingFyListRes.rows.find((f) => f.is_current) || existingFyListRes.rows[0];
            openingFyContext = { financial_year_id: curr.financial_year_id, year_label: curr.year_label, financialYear: curr };
        }

        // Check if openingFyContext is strictly AFTER another FY that already has vouchers
        const hasEarlierFyWithVouchers = Boolean(
            openingFyContext &&
            existingFyListRes.rows.some((f) =>
                String(f.financial_year_id) !== String(openingFyContext.financial_year_id) &&
                f.start_date < (openingFyContext.financialYear?.start_date || '9999-12-31') &&
                (voucherCountByFy.get(String(f.financial_year_id)) || 0) > 0
            )
        );

        // 2. Insert / Update Ledgers (batched UNNEST inserts & FY-isolated opening balances)
        const touchedLedgerIdsNeedingRecalc = new Set();
        const ledgerVoucherCountMap = new Map();
        if (importLedgers && previewBundle.preview.ledgers.length > 0 && resolvedModule !== 'DAY_BOOK') {
            const vCntRes = await client.query(
                `SELECT vl.ledger_id, COUNT(*)::INT AS cnt
                 FROM voucher_lines vl JOIN vouchers v ON v.voucher_id = vl.voucher_id
                 WHERE v.company_id = $1 AND v.is_posted = TRUE AND COALESCE(v.is_cancelled, FALSE) = FALSE
                 GROUP BY vl.ledger_id`,
                [companyId]
            );
            for (const r of vCntRes.rows) ledgerVoucherCountMap.set(String(r.ledger_id), r.cnt);

            const useBulkFastAudit = previewBundle.preview.ledgers.length > 50;
            const guidUpdates = []; // { ledger_id, guid }
            const lobUpsertMap = new Map(); // conflictKey -> row
            const queueLobUpsert = (row) => {
                const cKey = `${masterBranchId ?? 0}::${row.fy_id}::${row.ledger_id}`;
                lobUpsertMap.set(cKey, row);
            };
            const pendingNewLedgers = [];

            for (const l of previewBundle.preview.ledgers) {
                if (l.action === 'SKIP_RESERVED' || l.is_reserved_pnl) {
                    const existingRes = ledgerByName.get(l.ledger_name.trim().toLowerCase()) || ledRes.rows.find((x) => x.system_role === 'PROFIT_AND_LOSS');
                    if (existingRes && l.guid && !existingRes.tally_guid) {
                        guidUpdates.push({ ledger_id: existingRes.ledger_id, guid: l.guid });
                    }
                    if (existingRes && openingFyContext && !l.opening_is_missing && Number(l.opening_balance || 0) > 0) {
                        queueLobUpsert({
                            branch_id: existingRes.branch_id ?? masterBranchId ?? null,
                            fy_id: openingFyContext.financial_year_id,
                            ledger_id: existingRes.ledger_id,
                            opening_balance: l.opening_balance,
                            opening_balance_type: l.opening_balance_type,
                            effective_date: l.starting_from || openingRefDate || null,
                            overwrite: Boolean(updateExistingLedgerOpening)
                        });
                    }
                    summary.ledgers_skipped++;
                    continue;
                }

                const key = l.ledger_name.trim().toLowerCase();
                const existing = (l.guid && ledgerByGuid.get(l.guid)) || ledgerByName.get(key);

                if (existing) {
                    if (l.guid && !existing.tally_guid) {
                        guidUpdates.push({ ledger_id: existing.ledger_id, guid: l.guid });
                    }

                    if (openingFyContext && !l.opening_is_missing) {
                        queueLobUpsert({
                            branch_id: masterBranchId ?? null,
                            fy_id: openingFyContext.financial_year_id,
                            ledger_id: existing.ledger_id,
                            opening_balance: l.opening_balance,
                            opening_balance_type: l.opening_balance_type,
                            effective_date: l.starting_from || openingRefDate || null,
                            overwrite: Boolean(updateExistingLedgerOpening)
                        });
                    }

                    if (updateExistingLedgerOpening && !existing.is_reserved_system_account && !hasEarlierFyWithVouchers) {
                        const prevOp = parseFloat(existing.opening_balance || 0);
                        const differs = Math.abs(prevOp - l.opening_balance) > 0.005 || existing.opening_balance_type !== l.opening_balance_type;
                        if (differs) {
                            await updateLedgerTx(
                                client,
                                companyId,
                                existing,
                                {
                                    group_id: existing.group_id,
                                    ledger_name: existing.ledger_name,
                                    opening_balance: l.opening_balance,
                                    opening_balance_type: l.opening_balance_type,
                                    opening_balance_date: l.starting_from || existing.opening_balance_date,
                                    mailing_details: l.mailing_details || existing.mailing_details,
                                    banking_details: l.banking_details || existing.banking_details,
                                    tax_details: l.tax_details || existing.tax_details,
                                    reason: 'Updated via Universal XML Interchange'
                                },
                                validUserId
                            );
                            summary.ledgers_updated++;
                            if ((ledgerVoucherCountMap.get(String(existing.ledger_id)) || 0) > 0) {
                                touchedLedgerIdsNeedingRecalc.add(existing.ledger_id);
                            } else {
                                await client.query(
                                    `UPDATE ledgers SET current_balance = $1, current_balance_type = $2 WHERE ledger_id = $3`,
                                    [l.opening_balance, l.opening_balance_type, existing.ledger_id]
                                );
                            }
                            touchedTables.add('ledgers');
                        } else {
                            summary.ledgers_skipped++;
                        }
                    } else {
                        summary.ledgers_skipped++;
                    }
                    continue;
                }

                const canonParent = l.parent_canonical_code ? groupMaps.groupByCanonical.get(l.parent_canonical_code) : null;
                const parentGroup =
                    canonParent ||
                    (l.parent_group_name ? groupMaps.groupByName.get(l.parent_group_name.trim().toLowerCase()) : null);

                if (!parentGroup) {
                    summary.errors.push(`Ledger "${l.ledger_name}": Missing accounting group "${l.parent_group_name || '(none)'}". Skipped instead of assigning a dummy group.`);
                    continue;
                }

                let ledgerCode = normalizeCodeFromName(l.ledger_name, 'LED');
                if (usedLedgerCodes.has(ledgerCode.toUpperCase())) {
                    ledgerCode = `${ledgerCode.slice(0, 36)}-${usedLedgerCodes.size + 1}`;
                }
                usedLedgerCodes.add(ledgerCode.toUpperCase());

                const caps = parentGroup.capabilities || buildLedgerCapabilities(parentGroup, false);
                const opBal = Math.max(0, Number((hasEarlierFyWithVouchers ? 0 : l.opening_balance) || 0));
                const opType = l.opening_balance_type === 'CR' ? 'CR' : 'DR';
                const opDate = l.starting_from || openingRefDate || new Date().toISOString().split('T')[0];
                const taxType = caps.supports_tax_details && ['CGST', 'SGST', 'IGST', 'CESS', 'TDS', 'TCS', 'GST'].includes(String(l.tax_type || '').toUpperCase())
                    ? String(l.tax_type).toUpperCase()
                    : 'NONE';

                pendingNewLedgers.push({
                    key,
                    sourceLedger: l,
                    branch_id: masterBranchId ?? null,
                    group_id: parentGroup.group_id,
                    ledger_name: l.ledger_name.trim(),
                    alias: l.alias || null,
                    ledger_code: ledgerCode,
                    currency_code: (l.currency_code || 'INR').slice(0, 3),
                    opening_balance: opBal,
                    opening_balance_type: opType,
                    opening_balance_date: opDate,
                    starting_from: l.starting_from || null,
                    notes: `Imported from XML (${fileName})`,
                    maintain_bill_by_bill: caps.supports_bill_by_bill ? Boolean(l.maintain_bill_by_bill) : false,
                    tax_type: taxType,
                    is_cost_centres_applicable: caps.supports_cost_centres ? Boolean(l.is_cost_centres_applicable) : false,
                    is_reconciliation_enabled: caps.supports_reconciliation ? Boolean(l.is_reconciliation_enabled) : false,
                    mailing_details: caps.supports_mailing_details && l.mailing_details ? JSON.stringify(l.mailing_details) : null,
                    banking_details: caps.supports_banking_details && l.banking_details ? JSON.stringify(l.banking_details) : null,
                    tax_details: caps.supports_tax_details && l.tax_details ? JSON.stringify(l.tax_details) : null,
                    tally_guid: l.guid || null,
                    master_id: l.master_id || null,
                    remote_id: l.remote_id || null
                });
            }

            if (guidUpdates.length > 0) {
                await client.query(`
                    UPDATE ledgers AS l
                    SET tally_guid = u.guid
                    FROM UNNEST($1::BIGINT[], $2::VARCHAR[]) AS u(ledger_id, guid)
                    WHERE l.ledger_id = u.ledger_id AND l.tally_guid IS NULL
                `, [guidUpdates.map((x) => x.ledger_id), guidUpdates.map((x) => x.guid)]);
            }

            if (pendingNewLedgers.length > 0) {
                const pendingByCode = new Map(pendingNewLedgers.map((item) => [item.ledger_code.toUpperCase(), item]));
                const LED_CHUNK = 500;
                for (let off = 0; off < pendingNewLedgers.length; off += LED_CHUNK) {
                    const chunk = pendingNewLedgers.slice(off, off + LED_CHUNK);
                    const insRes = await client.query(`
                        INSERT INTO ledgers (
                            company_id, branch_id, group_id, ledger_name, alias, ledger_code, currency_code,
                            opening_balance, opening_balance_type, opening_balance_date, starting_from, notes,
                            current_balance, current_balance_type,
                            maintain_bill_by_bill, default_credit_period_days, credit_limit,
                            tax_type, is_cost_centres_applicable, is_reconciliation_enabled,
                            mailing_details, banking_details, tax_details,
                            created_by, updated_by, is_active, is_system_defined, tally_guid, master_id, remote_id
                        )
                        SELECT
                            $1::BIGINT, u.branch_id, u.group_id, u.ledger_name, u.alias, u.ledger_code, u.currency_code,
                            u.opening_balance, u.opening_balance_type, u.opening_balance_date, u.starting_from, u.notes,
                            u.opening_balance, u.opening_balance_type,
                            u.maintain_bill_by_bill, 0, 0,
                            u.tax_type, u.is_cost_centres_applicable, u.is_reconciliation_enabled,
                            u.mailing_details, u.banking_details, u.tax_details,
                            $2::BIGINT, $2::BIGINT, TRUE, FALSE, u.tally_guid, u.master_id, u.remote_id
                        FROM UNNEST(
                            $3::BIGINT[], $4::BIGINT[], $5::VARCHAR[], $6::VARCHAR[], $7::VARCHAR[], $8::VARCHAR[],
                            $9::NUMERIC[], $10::VARCHAR[], $11::DATE[], $12::DATE[], $13::TEXT[],
                            $14::BOOLEAN[], $15::VARCHAR[], $16::BOOLEAN[], $17::BOOLEAN[],
                            $18::JSONB[], $19::JSONB[], $20::JSONB[],
                            $21::VARCHAR[], $22::VARCHAR[], $23::VARCHAR[]
                        ) AS u(
                            branch_id, group_id, ledger_name, alias, ledger_code, currency_code,
                            opening_balance, opening_balance_type, opening_balance_date, starting_from, notes,
                            maintain_bill_by_bill, tax_type, is_cost_centres_applicable, is_reconciliation_enabled,
                            mailing_details, banking_details, tax_details,
                            tally_guid, master_id, remote_id
                        )
                        RETURNING *
                    `, [
                        companyId,
                        validUserId,
                        chunk.map((c) => c.branch_id),
                        chunk.map((c) => c.group_id),
                        chunk.map((c) => c.ledger_name),
                        chunk.map((c) => c.alias),
                        chunk.map((c) => c.ledger_code),
                        chunk.map((c) => c.currency_code),
                        chunk.map((c) => c.opening_balance),
                        chunk.map((c) => c.opening_balance_type),
                        chunk.map((c) => c.opening_balance_date),
                        chunk.map((c) => c.starting_from),
                        chunk.map((c) => c.notes),
                        chunk.map((c) => c.maintain_bill_by_bill),
                        chunk.map((c) => c.tax_type),
                        chunk.map((c) => c.is_cost_centres_applicable),
                        chunk.map((c) => c.is_reconciliation_enabled),
                        chunk.map((c) => c.mailing_details),
                        chunk.map((c) => c.banking_details),
                        chunk.map((c) => c.tax_details),
                        chunk.map((c) => c.tally_guid),
                        chunk.map((c) => c.master_id),
                        chunk.map((c) => c.remote_id)
                    ]);

                    for (const created of insRes.rows) {
                        const meta = pendingByCode.get(String(created.ledger_code || '').toUpperCase());
                        if (meta) {
                            ledgerByName.set(meta.key, created);
                            if (created.tally_guid) ledgerByGuid.set(created.tally_guid, created);
                            if (openingFyContext && !meta.sourceLedger.opening_is_missing) {
                                queueLobUpsert({
                                    branch_id: masterBranchId ?? null,
                                    fy_id: openingFyContext.financial_year_id,
                                    ledger_id: created.ledger_id,
                                    opening_balance: meta.sourceLedger.opening_balance,
                                    opening_balance_type: meta.sourceLedger.opening_balance_type,
                                    effective_date: meta.sourceLedger.starting_from || openingRefDate || null,
                                    overwrite: false
                                });
                            }
                        }
                        if (!useBulkFastAudit) {
                            await recordAccountingAudit(client, {
                                companyId,
                                entityName: 'ledgers',
                                entityId: created.ledger_id,
                                actionType: 'INSERT',
                                postState: created,
                                performedBy: validUserId
                            });
                        }
                        summary.ledgers_created++;
                    }
                }
                touchedTables.add('ledgers');
            }

            const lobRows = Array.from(lobUpsertMap.values());
            if (lobRows.length > 0) {
                const lobOverwrite = lobRows.filter((r) => r.overwrite);
                const lobKeep = lobRows.filter((r) => !r.overwrite);
                if (lobOverwrite.length > 0) {
                    await client.query(`
                        INSERT INTO ledger_opening_balances (
                            company_id, branch_id, financial_year_id, ledger_id,
                            opening_balance, opening_balance_type, effective_date, source_type
                        )
                        SELECT
                            $1::BIGINT, u.branch_id, u.financial_year_id, u.ledger_id,
                            u.opening_balance, u.opening_balance_type, u.effective_date, 'MIGRATION'
                        FROM UNNEST(
                            $2::BIGINT[], $3::BIGINT[], $4::BIGINT[],
                            $5::NUMERIC[], $6::VARCHAR[], $7::DATE[]
                        ) AS u(branch_id, financial_year_id, ledger_id, opening_balance, opening_balance_type, effective_date)
                        ON CONFLICT (company_id, (COALESCE(branch_id, 0::BIGINT)), financial_year_id, ledger_id)
                        DO UPDATE SET
                            opening_balance = EXCLUDED.opening_balance,
                            opening_balance_type = EXCLUDED.opening_balance_type,
                            updated_at = CURRENT_TIMESTAMP
                    `, [
                        companyId,
                        lobOverwrite.map((r) => r.branch_id),
                        lobOverwrite.map((r) => r.fy_id),
                        lobOverwrite.map((r) => r.ledger_id),
                        lobOverwrite.map((r) => r.opening_balance),
                        lobOverwrite.map((r) => r.opening_balance_type),
                        lobOverwrite.map((r) => r.effective_date)
                    ]);
                }
                if (lobKeep.length > 0) {
                    await client.query(`
                        INSERT INTO ledger_opening_balances (
                            company_id, branch_id, financial_year_id, ledger_id,
                            opening_balance, opening_balance_type, effective_date, source_type
                        )
                        SELECT
                            $1::BIGINT, u.branch_id, u.financial_year_id, u.ledger_id,
                            u.opening_balance, u.opening_balance_type, u.effective_date, 'MIGRATION'
                        FROM UNNEST(
                            $2::BIGINT[], $3::BIGINT[], $4::BIGINT[],
                            $5::NUMERIC[], $6::VARCHAR[], $7::DATE[]
                        ) AS u(branch_id, financial_year_id, ledger_id, opening_balance, opening_balance_type, effective_date)
                        ON CONFLICT (company_id, (COALESCE(branch_id, 0::BIGINT)), financial_year_id, ledger_id)
                        DO NOTHING
                    `, [
                        companyId,
                        lobKeep.map((r) => r.branch_id),
                        lobKeep.map((r) => r.fy_id),
                        lobKeep.map((r) => r.ledger_id),
                        lobKeep.map((r) => r.opening_balance),
                        lobKeep.map((r) => r.opening_balance_type),
                        lobKeep.map((r) => r.effective_date)
                    ]);
                }
                touchedTables.add('ledger_opening_balances');
            }
        }

        // 2b. Dated Closing Stock / Ledger Valuations (<LEDGERCLOSINGVALUES.LIST>)
        if (importClosingValuations && previewBundle.preview.closing_valuations.length > 0) {
            const valUpsertMap = new Map();
            const cvFyCache = new Map();
            for (const cv of previewBundle.preview.closing_valuations) {
                const lKey = cv.ledger_name.trim().toLowerCase();
                const targetLedger = (cv.ledger_guid && ledgerByGuid.get(cv.ledger_guid)) || ledgerByName.get(lKey);
                if (!targetLedger) {
                    summary.errors.push(`Closing valuation (${cv.valuation_date}) for "${cv.ledger_name}": Ledger not found.`);
                    continue;
                }

                let fyCtx = cvFyCache.get(cv.valuation_date);
                if (!fyCtx) {
                    fyCtx = await resolveFinancialYearForDate(client, companyId, cv.valuation_date, {
                        enforceOpen: false,
                        autoCreateMissingYear: true
                    });
                    cvFyCache.set(cv.valuation_date, fyCtx);
                }
                if (fyCtx.auto_created) {
                    autoCreatedFySet.add(fyCtx.year_label);
                    touchedTables.add('financial_years');
                }
                touchedFyMap.set(String(fyCtx.financial_year_id), {
                    financial_year_id: fyCtx.financial_year_id,
                    year_label: fyCtx.year_label
                });

                if (cv.action === 'EXISTS') {
                    summary.closing_valuations_skipped++;
                    continue;
                }

                const vType = cv.valuation_type || 'CLOSING_STOCK';
                const cKey = `${masterBranchId ?? 0}::${targetLedger.ledger_id}::${vType}::${cv.valuation_date}`;
                valUpsertMap.set(cKey, {
                    branch_id: masterBranchId ?? null,
                    financial_year_id: fyCtx.financial_year_id,
                    ledger_id: targetLedger.ledger_id,
                    valuation_type: vType,
                    valuation_date: cv.valuation_date,
                    amount: cv.amount,
                    balance_type: cv.balance_type || 'DR',
                    source_format: previewBundle.source_format,
                    source_guid: cv.ledger_guid || null
                });
            }

            const valRows = Array.from(valUpsertMap.values());
            if (valRows.length > 0) {
                const valRes = await client.query(`
                    INSERT INTO ledger_closing_valuations (
                        company_id, branch_id, financial_year_id, ledger_id,
                        valuation_type, valuation_date, amount, balance_type,
                        source_format, source_guid
                    )
                    SELECT
                        $1::BIGINT, u.branch_id, u.financial_year_id, u.ledger_id,
                        u.valuation_type, u.valuation_date, u.amount, u.balance_type,
                        u.source_format, u.source_guid
                    FROM UNNEST(
                        $2::BIGINT[], $3::BIGINT[], $4::BIGINT[],
                        $5::VARCHAR[], $6::DATE[], $7::NUMERIC[], $8::VARCHAR[],
                        $9::VARCHAR[], $10::VARCHAR[]
                    ) AS u(branch_id, financial_year_id, ledger_id, valuation_type, valuation_date, amount, balance_type, source_format, source_guid)
                    ON CONFLICT (company_id, (COALESCE(branch_id, 0::BIGINT)), ledger_id, valuation_type, valuation_date)
                    DO UPDATE SET
                        financial_year_id = EXCLUDED.financial_year_id,
                        amount = EXCLUDED.amount,
                        balance_type = EXCLUDED.balance_type,
                        source_format = EXCLUDED.source_format,
                        source_guid = COALESCE(EXCLUDED.source_guid, ledger_closing_valuations.source_guid),
                        is_active = TRUE,
                        updated_at = CURRENT_TIMESTAMP
                    RETURNING (xmax = 0) AS inserted
                `, [
                    companyId,
                    valRows.map((v) => v.branch_id),
                    valRows.map((v) => v.financial_year_id),
                    valRows.map((v) => v.ledger_id),
                    valRows.map((v) => v.valuation_type),
                    valRows.map((v) => v.valuation_date),
                    valRows.map((v) => v.amount),
                    valRows.map((v) => v.balance_type),
                    valRows.map((v) => v.source_format),
                    valRows.map((v) => v.source_guid)
                ]);
                for (const vr of valRes.rows) {
                    if (vr.inserted) summary.closing_valuations_created++;
                    else summary.closing_valuations_updated++;
                }
                touchedTables.add('ledger_closing_valuations');
            }
        }

        // 3. Insert Stock Items
        if (importStockItems && previewBundle.preview.stock_items.length > 0 && ['AUTO_DETECT', 'UNIVERSAL_XML', 'COMBINED', 'MASTER_DATA', 'INVENTORY', 'CUSTOM_XML'].includes(resolvedModule)) {
            const targetTbl = stockTargetTable === 'raw_materials' ? 'raw_materials' : 'products';
            for (const s of previewBundle.preview.stock_items) {
                if (s.action === 'EXISTS') {
                    summary.stock_items_skipped++;
                    continue;
                }
                if (targetTbl === 'raw_materials') {
                    let matCode = normalizeCodeFromName(s.item_name, 'RM');
                    const chk = await client.query(`SELECT 1 FROM raw_materials WHERE company_id = $1 AND material_code = $2`, [companyId, matCode]);
                    if (chk.rows.length > 0) matCode = `${matCode.slice(0, 38)}-${Math.floor(Math.random() * 900 + 100)}`;
                    await client.query(`
                        INSERT INTO raw_materials (
                            company_id, branch_id, material_code, material_name, category,
                            unit_of_measure, hsn_code, gst_rate, unit_price, status, is_active, created_by, tally_guid
                        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'Active', TRUE, $10, $11)
                    `, [
                        companyId,
                        resolvedBranchId,
                        matCode,
                        s.item_name,
                        s.category,
                        s.unit_of_measure || 'KG',
                        s.hsn_code || '0000',
                        s.gst_rate,
                        s.unit_rate,
                        validUserId,
                        s.guid || null
                    ]);
                } else {
                    let prodCode = normalizeCodeFromName(s.item_name, 'PRD');
                    const chk = await client.query(`SELECT 1 FROM products WHERE company_id = $1 AND product_code = $2`, [companyId, prodCode]);
                    if (chk.rows.length > 0) prodCode = `${prodCode.slice(0, 38)}-${Math.floor(Math.random() * 900 + 100)}`;
                    await client.query(`
                        INSERT INTO products (
                            company_id, branch_id, product_code, product_name, category,
                            unit_of_measure, selling_price, cost_price, hsn_code, gst_rate, status, is_active, created_by, tally_guid
                        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $7, $8, $9, 'Active', TRUE, $10, $11)
                    `, [
                        companyId,
                        resolvedBranchId,
                        prodCode,
                        s.item_name,
                        s.category,
                        s.unit_of_measure || 'PCS',
                        s.unit_rate,
                        s.hsn_code || '0000',
                        s.gst_rate,
                        validUserId,
                        s.guid || null
                    ]);
                }
                summary.stock_items_created++;
                touchedTables.add(targetTbl);
            }
        }

        // 4. Insert Double-Entry Vouchers
        const insertedVoucherIds = [];
        const executedAcceptedVouchers = [];

        if (importVouchers && previewBundle.preview.vouchers.length > 0 && ['AUTO_DETECT', 'UNIVERSAL_XML', 'COMBINED', 'DAY_BOOK', 'CUSTOM_XML'].includes(resolvedModule)) {
            const vtRes = await client.query(
                `SELECT voucher_type_id, base_category, voucher_type_code FROM voucher_types WHERE company_id = $1 OR company_id IS NULL ORDER BY (company_id = $1) DESC`,
                [companyId]
            );
            const vtMap = new Map();
            for (const row of vtRes.rows) {
                const catKey = String(row.base_category || '').toUpperCase();
                const codeKey = String(row.voucher_type_code || '').toUpperCase();
                if (catKey && !vtMap.has(catKey)) vtMap.set(catKey, row.voucher_type_id);
                if (codeKey && !vtMap.has(codeKey)) vtMap.set(codeKey, row.voucher_type_id);
            }

            const sortedVouchers = previewBundle.preview.vouchers
                .slice()
                .sort((a, b) => String(a.voucher_date || '').localeCompare(String(b.voucher_date || '')));

            const fyCache = new Map();
            const vchGuidBackfills = [];
            const preparedVouchers = [];

            for (const v of sortedVouchers) {
                if (v.action === 'CANCEL_EXISTING' && (v.matched_voucher_id || v.guid)) {
                    const cancelUpd = v.guid
                        ? await client.query(`
                            UPDATE vouchers
                            SET is_cancelled = TRUE, cancelled_at = CURRENT_TIMESTAMP, cancellation_reason = 'Cancelled via XML sync'
                            WHERE company_id = $1 AND tally_guid = $2 AND COALESCE(is_cancelled, FALSE) = FALSE
                            RETURNING voucher_id
                        `, [companyId, v.guid])
                        : await client.query(`
                            UPDATE vouchers
                            SET is_cancelled = TRUE, cancelled_at = CURRENT_TIMESTAMP, cancellation_reason = 'Cancelled via XML sync'
                            WHERE company_id = $1 AND voucher_id = $2 AND ($3::BIGINT IS NULL OR branch_id = $3::BIGINT) AND COALESCE(is_cancelled, FALSE) = FALSE
                            RETURNING voucher_id
                        `, [companyId, v.matched_voucher_id, resolvedBranchId]);
                    if (cancelUpd.rows.length > 0) {
                        const lineLids = await client.query(`SELECT DISTINCT ledger_id FROM voucher_lines WHERE voucher_id = $1`, [cancelUpd.rows[0].voucher_id]);
                        for (const lr of lineLids.rows) touchedLedgerIdsNeedingRecalc.add(lr.ledger_id);
                        summary.vouchers_cancelled++;
                        touchedTables.add('vouchers');
                    } else {
                        summary.vouchers_skipped++;
                    }
                    continue;
                }

                if (['SKIP_EXISTING', 'SKIP_CANCELLED', 'SKIP_OPTIONAL'].includes(v.action)) {
                    if (v.action === 'SKIP_EXISTING' && v.guid && v.voucher_date) {
                        vchGuidBackfills.push({
                            guid: v.guid,
                            voucher_number: v.voucher_number.slice(0, 100),
                            voucher_date: v.voucher_date
                        });
                    }
                    summary.vouchers_skipped++;
                    continue;
                }

                if (['ERROR_UNBALANCED', 'ERROR_DATE', 'ERROR_CLOSED_FY', 'ERROR_RESERVED_LEDGER_NON_JOURNAL', 'CONFLICT_VOUCHER'].includes(v.action)) {
                    summary.vouchers_failed++;
                    summary.errors.push(`Voucher ${v.voucher_number}: ${v.reason}`);
                    if (v.action === 'ERROR_CLOSED_FY' && allowClosedFy) {
                        // Fall through only when user explicitly enabled allowClosedFy
                    } else {
                        continue;
                    }
                }

                const vtId = vtMap.get(v.voucher_type_code) || vtMap.get('JOURNAL');
                if (!vtId) {
                    summary.vouchers_failed++;
                    summary.errors.push(`Voucher ${v.voucher_number}: Voucher type ${v.voucher_type_code} not configured.`);
                    continue;
                }

                const fyCacheKey = `${v.voucher_date}::${allowClosedFy}`;
                let fyContext = fyCache.get(fyCacheKey);
                if (!fyContext) {
                    fyContext = await resolveFinancialYearForDate(client, companyId, v.voucher_date, {
                        enforceOpen: !allowClosedFy,
                        autoCreateMissingYear: true
                    });
                    fyCache.set(fyCacheKey, fyContext);
                }
                if (fyContext.auto_created) {
                    autoCreatedFySet.add(fyContext.year_label);
                    touchedTables.add('financial_years');
                }
                touchedFyMap.set(String(fyContext.financial_year_id), {
                    financial_year_id: fyContext.financial_year_id,
                    year_label: fyContext.year_label
                });

                const resolvedLinePayloads = [];
                let missingLedgerAbort = false;
                let hasClosingPnlJournal = false;
                for (const line of v.lines) {
                    let targetLedger = ledgerByName.get(line.ledger_name.trim().toLowerCase());
                    if (!targetLedger) {
                        if (!autoCreateMissingLedgers) {
                            missingLedgerAbort = true;
                            summary.vouchers_failed++;
                            summary.errors.push(`Voucher ${v.voucher_number}: Missing ledger "${line.ledger_name}". Enable Auto-Create Ledgers or import Master Data first.`);
                            break;
                        }
                        targetLedger = await ensureLedgerForImport(
                            client,
                            companyId,
                            validUserId,
                            line.ledger_name,
                            line.inferred_group_code,
                            groupMaps,
                            ledgerByName,
                            usedLedgerCodes,
                            masterBranchId
                        );
                        summary.ledgers_created++;
                        touchedTables.add('ledgers');
                    }

                    if (targetLedger.is_reserved_system_account || targetLedger.system_role === 'PROFIT_AND_LOSS') {
                        if (v.voucher_type_code === 'JOURNAL') {
                            hasClosingPnlJournal = true;
                        } else {
                            missingLedgerAbort = true;
                            summary.vouchers_failed++;
                            summary.errors.push(`Voucher ${v.voucher_number}: Routine non-journal posting to reserved Profit & Loss A/c is not permitted.`);
                            break;
                        }
                    }

                    resolvedLinePayloads.push({
                        ...line,
                        ledger_id: targetLedger.ledger_id
                    });
                }
                if (missingLedgerAbort) continue;

                const sourceModule = hasClosingPnlJournal
                    ? 'YEAR_END_CLOSING'
                    : ['SALES', 'PURCHASE', 'RECEIPT', 'PAYMENT', 'CREDIT_NOTE', 'DEBIT_NOTE'].includes(v.voucher_type_code)
                        ? (v.voucher_type_code === 'SALES' ? 'SALES_INVOICE' : v.voucher_type_code === 'PURCHASE' ? 'PURCHASE_INVOICE' : v.voucher_type_code)
                        : 'MANUAL';

                const idempKey = (v.guid
                    ? `tally-guid:${v.guid}`
                    : `tally-vch:${v.voucher_type_code}:${v.voucher_date}:${v.voucher_number}:${(v.composite_hash || '').slice(0, 12)}`
                ).slice(0, 120);

                preparedVouchers.push({
                    v,
                    vtId,
                    fyId: fyContext.financial_year_id,
                    sourceModule,
                    idempKey,
                    resolvedLinePayloads
                });
            }

            if (vchGuidBackfills.length > 0) {
                await client.query(`
                    UPDATE vouchers AS v
                    SET tally_guid = u.guid
                    FROM UNNEST($1::VARCHAR[], $2::VARCHAR[], $3::DATE[]) AS u(guid, voucher_number, voucher_date)
                    WHERE v.company_id = $4
                      AND v.voucher_number = u.voucher_number
                      AND v.voucher_date = u.voucher_date
                      AND ($5::BIGINT IS NULL OR v.branch_id = $5::BIGINT)
                      AND v.tally_guid IS NULL
                `, [
                    vchGuidBackfills.map((b) => b.guid),
                    vchGuidBackfills.map((b) => b.voucher_number),
                    vchGuidBackfills.map((b) => b.voucher_date),
                    companyId,
                    resolvedBranchId
                ]);
            }

            // Batched multi-row UNNEST insertion for Vouchers -> Lines -> Bill Allocations -> External IDs
            const VCH_CHUNK = 400;
            for (let off = 0; off < preparedVouchers.length; off += VCH_CHUNK) {
                const chunk = preparedVouchers.slice(off, off + VCH_CHUNK);
                const vIns = await client.query(`
                    INSERT INTO vouchers (
                        company_id, branch_id, financial_year_id, voucher_type_id,
                        voucher_number, voucher_date, effective_date, narration, reference_number, reference_date,
                        source_module, is_posted, idempotency_key, tally_guid, master_id, alter_id, remote_id, source_format,
                        created_by, posted_by, posted_at
                    )
                    SELECT
                        $1::BIGINT, $2::BIGINT, u.financial_year_id, u.voucher_type_id,
                        u.voucher_number, u.voucher_date, u.effective_date, u.narration, u.reference_number, u.reference_date,
                        u.source_module, TRUE, u.idempotency_key, u.tally_guid, u.master_id, u.alter_id, u.remote_id, $3::VARCHAR,
                        $4::BIGINT, $4::BIGINT, CURRENT_TIMESTAMP
                    FROM UNNEST(
                        $5::BIGINT[], $6::BIGINT[],
                        $7::VARCHAR[], $8::DATE[], $9::DATE[], $10::TEXT[], $11::VARCHAR[], $12::DATE[],
                        $13::VARCHAR[], $14::VARCHAR[], $15::VARCHAR[], $16::VARCHAR[], $17::VARCHAR[], $18::VARCHAR[]
                    ) AS u(
                        financial_year_id, voucher_type_id,
                        voucher_number, voucher_date, effective_date, narration, reference_number, reference_date,
                        source_module, idempotency_key, tally_guid, master_id, alter_id, remote_id
                    )
                    RETURNING voucher_id, idempotency_key
                `, [
                    companyId,
                    resolvedBranchId,
                    previewBundle.source_format,
                    validUserId,
                    chunk.map((c) => c.fyId),
                    chunk.map((c) => c.vtId),
                    chunk.map((c) => c.v.voucher_number.slice(0, 100)),
                    chunk.map((c) => c.v.voucher_date),
                    chunk.map((c) => c.v.effective_date || c.v.voucher_date),
                    chunk.map((c) => c.v.narration || null),
                    chunk.map((c) => c.v.reference_number ? c.v.reference_number.slice(0, 100) : null),
                    chunk.map((c) => c.v.reference_date || null),
                    chunk.map((c) => c.sourceModule),
                    chunk.map((c) => c.idempKey),
                    chunk.map((c) => c.v.guid ? String(c.v.guid).slice(0, 120) : null),
                    chunk.map((c) => c.v.master_id ? String(c.v.master_id).slice(0, 100) : null),
                    chunk.map((c) => c.v.alter_id ? String(c.v.alter_id).slice(0, 100) : null),
                    chunk.map((c) => c.v.remote_id ? String(c.v.remote_id).slice(0, 160) : null)
                ]);

                const idByKey = new Map(vIns.rows.map((r) => [r.idempotency_key, r.voucher_id]));
                const lineBatch = [];
                const extBatchMap = new Map();

                for (const item of chunk) {
                    const voucherId = idByKey.get(item.idempKey);
                    if (!voucherId) continue;
                    const { v, resolvedLinePayloads } = item;

                    for (let idx = 0; idx < resolvedLinePayloads.length; idx++) {
                        const line = resolvedLinePayloads[idx];
                        lineBatch.push({
                            voucher_id: voucherId,
                            line_number: idx + 1,
                            ledger_id: line.ledger_id,
                            debit_amount: line.debit_amount,
                            credit_amount: line.credit_amount,
                            narration: v.narration || null,
                            effective_date: v.effective_date || v.voucher_date,
                            cost_centre_allocations: line.cost_centre_allocations?.length ? JSON.stringify(line.cost_centre_allocations) : null,
                            bank_allocations: line.bank_allocations?.length ? JSON.stringify(line.bank_allocations) : null,
                            inventory_allocations: line.inventory_allocations?.length ? JSON.stringify(line.inventory_allocations) : null,
                            bill_allocations: line.bill_allocations || [],
                            voucher_number: v.voucher_number
                        });
                        touchedLedgerIdsNeedingRecalc.add(line.ledger_id);
                    }

                    if (v.guid || v.master_id || v.remote_id || v.composite_hash) {
                        extBatchMap.set(String(voucherId), {
                            internal_id: voucherId,
                            guid: v.guid || null,
                            master_id: v.master_id || null,
                            remote_id: v.remote_id || null,
                            composite_hash: v.composite_hash || null
                        });
                    }

                    insertedVoucherIds.push(voucherId);
                    executedAcceptedVouchers.push({ voucher_number: v.voucher_number, voucher_date: v.voucher_date, lines: resolvedLinePayloads });
                    summary.vouchers_created++;
                }

                // Batch insert all voucher_lines across this voucher chunk
                const LINE_CHUNK = 2000;
                const billBatch = [];
                for (let lOff = 0; lOff < lineBatch.length; lOff += LINE_CHUNK) {
                    const lSlice = lineBatch.slice(lOff, lOff + LINE_CHUNK);
                    const lIns = await client.query(`
                        INSERT INTO voucher_lines (
                            voucher_id, line_number, ledger_id, debit_amount, credit_amount, narration,
                            effective_date, cost_centre_allocations, bank_allocations, inventory_allocations
                        )
                        SELECT
                            u.voucher_id, u.line_number, u.ledger_id, u.debit_amount, u.credit_amount, u.narration,
                            u.effective_date, u.cost_centre_allocations, u.bank_allocations, u.inventory_allocations
                        FROM UNNEST(
                            $1::BIGINT[], $2::INT[], $3::BIGINT[], $4::NUMERIC[], $5::NUMERIC[],
                            $6::TEXT[], $7::DATE[], $8::JSONB[], $9::JSONB[], $10::JSONB[]
                        ) AS u(
                            voucher_id, line_number, ledger_id, debit_amount, credit_amount,
                            narration, effective_date, cost_centre_allocations, bank_allocations, inventory_allocations
                        )
                        RETURNING line_id, voucher_id, line_number
                    `, [
                        lSlice.map((l) => l.voucher_id),
                        lSlice.map((l) => l.line_number),
                        lSlice.map((l) => l.ledger_id),
                        lSlice.map((l) => l.debit_amount),
                        lSlice.map((l) => l.credit_amount),
                        lSlice.map((l) => l.narration),
                        lSlice.map((l) => l.effective_date),
                        lSlice.map((l) => l.cost_centre_allocations),
                        lSlice.map((l) => l.bank_allocations),
                        lSlice.map((l) => l.inventory_allocations)
                    ]);

                    const lineIdMap = new Map(lIns.rows.map((r) => [`${r.voucher_id}:${r.line_number}`, r.line_id]));
                    for (const l of lSlice) {
                        const lineId = lineIdMap.get(`${l.voucher_id}:${l.line_number}`);
                        if (!lineId || !l.bill_allocations.length) continue;
                        for (const alloc of l.bill_allocations) {
                            if (alloc.amount > 0) {
                                billBatch.push({
                                    voucher_line_id: lineId,
                                    ledger_id: l.ledger_id,
                                    reference_type: alloc.reference_type,
                                    bill_reference_no: String(alloc.bill_reference_no || l.voucher_number).slice(0, 100),
                                    amount: alloc.amount,
                                    dr_cr: alloc.dr_cr
                                });
                            }
                        }
                    }
                }

                if (billBatch.length > 0) {
                    await client.query(`
                        INSERT INTO bill_allocations (
                            voucher_line_id, ledger_id, reference_type, bill_reference_no, amount, dr_cr
                        )
                        SELECT * FROM UNNEST(
                            $1::BIGINT[], $2::BIGINT[], $3::VARCHAR[], $4::VARCHAR[], $5::NUMERIC[], $6::VARCHAR[]
                        )
                    `, [
                        billBatch.map((b) => b.voucher_line_id),
                        billBatch.map((b) => b.ledger_id),
                        billBatch.map((b) => b.reference_type),
                        billBatch.map((b) => b.bill_reference_no),
                        billBatch.map((b) => b.amount),
                        billBatch.map((b) => b.dr_cr)
                    ]);
                    touchedTables.add('bill_allocations');
                }

                const extRows = Array.from(extBatchMap.values());
                if (extRows.length > 0) {
                    await client.query(`
                        INSERT INTO xml_external_identifiers (
                            company_id, branch_id, entity_type, internal_id, source_system,
                            external_guid, external_master_id, external_remote_id, composite_hash, last_import_id
                        )
                        SELECT
                            $1::BIGINT, $2::BIGINT, 'VOUCHER', u.internal_id, $3::VARCHAR,
                            u.external_guid, u.external_master_id, u.external_remote_id, u.composite_hash, NULL::BIGINT
                        FROM UNNEST(
                            $4::BIGINT[], $5::VARCHAR[], $6::VARCHAR[], $7::VARCHAR[], $8::VARCHAR[]
                        ) AS u(internal_id, external_guid, external_master_id, external_remote_id, composite_hash)
                        ON CONFLICT (company_id, (COALESCE(branch_id, 0::BIGINT)), entity_type, internal_id, source_system)
                        DO UPDATE SET
                            external_guid = COALESCE(EXCLUDED.external_guid, xml_external_identifiers.external_guid),
                            external_master_id = COALESCE(EXCLUDED.external_master_id, xml_external_identifiers.external_master_id),
                            external_remote_id = COALESCE(EXCLUDED.external_remote_id, xml_external_identifiers.external_remote_id),
                            composite_hash = COALESCE(EXCLUDED.composite_hash, xml_external_identifiers.composite_hash),
                            last_import_id = EXCLUDED.last_import_id,
                            updated_at = CURRENT_TIMESTAMP
                    `, [
                        companyId,
                        resolvedBranchId ?? null,
                        previewBundle.source_format || 'TALLY',
                        extRows.map((e) => e.internal_id),
                        extRows.map((e) => e.guid),
                        extRows.map((e) => e.master_id),
                        extRows.map((e) => e.remote_id),
                        extRows.map((e) => e.composite_hash)
                    ]);
                }

                if (chunk.length > 0) {
                    touchedTables.add('vouchers');
                    touchedTables.add('voucher_lines');
                }
            }
        }

        // 5. Optional Report Snapshots (TB / BS / P&L)
        let snapshotPayload = null;
        if (['TRIAL_BALANCE', 'BALANCE_SHEET', 'PROFIT_AND_LOSS'].includes(resolvedModule)) {
            if (resolvedModule === 'TRIAL_BALANCE') {
                const tbRows = previewBundle.preview.trial_balance_rows;
                summary.report_rows_stored = tbRows.length;
                if (syncReportOpeningBalances) {
                    for (const r of tbRows) {
                        if (!r.matched_ledger_id && r.match_type === 'NEW_LEDGER' && autoCreateMissingLedgers) {
                            const created = await ensureLedgerForImport(
                                client, companyId, validUserId, r.account_name,
                                guessTallyGroupForMissingLedger(r.account_name, '', false, r.closing_debit >= r.closing_credit),
                                groupMaps, ledgerByName, usedLedgerCodes, masterBranchId
                            );
                            await client.query(
                                `UPDATE ledgers SET opening_balance = $1, opening_balance_type = $2, current_balance = $1, current_balance_type = $2 WHERE ledger_id = $3`,
                                [r.net_balance, r.net_side, created.ledger_id]
                            );
                            summary.ledgers_created++;
                            touchedTables.add('ledgers');
                        } else if (r.matched_ledger_id && updateExistingLedgerOpening) {
                            const net = Math.abs((r.closing_debit || 0) - (r.closing_credit || 0));
                            const side = (r.closing_debit || 0) >= (r.closing_credit || 0) ? 'DR' : 'CR';
                            await client.query(
                                `UPDATE ledgers SET opening_balance = $1, opening_balance_type = $2 WHERE ledger_id = $3 AND COALESCE(is_reserved_system_account, FALSE) = FALSE`,
                                [+net.toFixed(2), side, r.matched_ledger_id]
                            );
                            touchedLedgerIdsNeedingRecalc.add(r.matched_ledger_id);
                            summary.ledgers_updated++;
                            touchedTables.add('ledgers');
                        }
                    }
                }
                snapshotPayload = {
                    header: previewBundle.header,
                    rows: tbRows,
                    totals: {
                        debit_total: previewBundle.totals.trial_balance_debit_total,
                        credit_total: previewBundle.totals.trial_balance_credit_total,
                        difference: previewBundle.totals.trial_balance_difference
                    }
                };
            } else if (resolvedModule === 'BALANCE_SHEET') {
                const bsRows = previewBundle.preview.balance_sheet_rows;
                summary.report_rows_stored = bsRows.length || previewBundle.preview.ledgers.length;
                snapshotPayload = {
                    header: previewBundle.header,
                    rows: bsRows,
                    ledgers_count: previewBundle.preview.ledgers.length
                };
            } else if (resolvedModule === 'PROFIT_AND_LOSS') {
                const plRows = previewBundle.preview.profit_loss_rows;
                summary.report_rows_stored = plRows.length || previewBundle.preview.ledgers.length;
                snapshotPayload = {
                    header: previewBundle.header,
                    rows: plRows,
                    ledgers_count: previewBundle.preview.ledgers.length
                };
            }
        }

        // Recalculate running current_balance in a single batched update for all touched ledgers
        if (touchedLedgerIdsNeedingRecalc.size > 0) {
            await recalculateLedgerBalancesBatchCentral(client, Array.from(touchedLedgerIdsNeedingRecalc), companyId);
        }

        // Stage 9 Post-Import Reconciliation Guard (verify actual persisted DB postings before commit)
        const expectedExecTotals = summarizeVoucherPostings(executedAcceptedVouchers);
        let actualDbVouchers = 0;
        let actualDbDebit = 0;
        let actualDbCredit = 0;
        if (insertedVoucherIds.length > 0) {
            const postVerifyRes = await client.query(`
                SELECT COUNT(DISTINCT v.voucher_id)::INT AS v_cnt,
                       COALESCE(SUM(vl.debit_amount), 0)::NUMERIC(18,2) AS dr_total,
                       COALESCE(SUM(vl.credit_amount), 0)::NUMERIC(18,2) AS cr_total
                FROM vouchers v
                JOIN voucher_lines vl ON vl.voucher_id = v.voucher_id
                WHERE v.company_id = $1 AND v.voucher_id = ANY($2::BIGINT[])
            `, [companyId, insertedVoucherIds]);
            actualDbVouchers = Number(postVerifyRes.rows[0]?.v_cnt || 0);
            actualDbDebit = Number(postVerifyRes.rows[0]?.dr_total || 0);
            actualDbCredit = Number(postVerifyRes.rows[0]?.cr_total || 0);

            const dbDiff = Math.abs(actualDbDebit - actualDbCredit);
            if (dbDiff > 0.01) {
                throw createServiceError(
                    `Post-import DB reconciliation failed: persisted debit (₹${actualDbDebit.toFixed(2)}) != credit (₹${actualDbCredit.toFixed(2)}). Transaction rolled back.`,
                    422
                );
            }
        }

        const reconciliationSummary = {
            expected_vouchers_count: executedAcceptedVouchers.length,
            actual_vouchers_inserted: actualDbVouchers,
            expected_debit_total: expectedExecTotals.debit_total,
            actual_debit_total: actualDbDebit.toFixed(2),
            expected_credit_total: expectedExecTotals.credit_total,
            actual_credit_total: actualDbCredit.toFixed(2),
            difference: Math.abs(actualDbDebit - actualDbCredit).toFixed(2),
            is_balanced: Math.abs(actualDbDebit - actualDbCredit) <= 0.01 &&
                Math.abs(actualDbDebit - Number(expectedExecTotals.debit_total)) <= 0.01 &&
                Math.abs(actualDbCredit - Number(expectedExecTotals.credit_total)) <= 0.01
        };

        summary.auto_created_financial_years = Array.from(autoCreatedFySet);
        summary.financial_years_touched = Array.from(touchedFyMap.values());
        summary.reconciliation_summary = reconciliationSummary;
        touchedTables.add('tally_xml_imports');

        const periodFromToSave = fromDate || previewBundle.header.period_from || null;
        const periodToToSave = toDate || previewBundle.header.period_to || null;
        const createdCount = summary.vouchers_created + summary.ledgers_created + summary.groups_created + summary.groups_updated +
            summary.closing_valuations_created + summary.closing_valuations_updated + summary.report_rows_stored;
        const importStatus = summary.errors.length > 0
            ? (createdCount > 0 ? 'PARTIAL' : 'FAILED')
            : 'COMPLETED';

        const logRes = await client.query(`
            INSERT INTO tally_xml_imports (
                company_id, branch_id, module_type, file_name,
                period_month, from_date, to_date,
                target_tables, summary_counts, snapshot_payload,
                source_format, mapping_profile_id, validation_summary, reconciliation_summary, file_hash,
                status, imported_by
            ) VALUES (
                $1, $2, $3, $4,
                $5, $6, $7,
                $8::jsonb, $9::jsonb, $10::jsonb,
                $11, $12, $13::jsonb, $14::jsonb, $15,
                $16, $17
            ) RETURNING import_id, module_type, file_name, period_month, source_format, status, target_tables, summary_counts, reconciliation_summary, created_at
        `, [
            companyId,
            resolvedBranchId,
            resolvedModule,
            String(fileName).slice(0, 255),
            monthFilter ? String(monthFilter).slice(0, 20) : null,
            periodFromToSave,
            periodToToSave,
            JSON.stringify(Array.from(touchedTables)),
            JSON.stringify(summary),
            snapshotPayload ? JSON.stringify(snapshotPayload) : null,
            previewBundle.source_format,
            savedProfileId,
            JSON.stringify(previewBundle.validation),
            JSON.stringify(reconciliationSummary),
            fileHash,
            importStatus,
            validUserId
        ]);

        await client.query('COMMIT');

        return {
            import_record: logRes.rows[0],
            resolved_module: resolvedModule,
            source_format: previewBundle.source_format,
            target_tables: Array.from(touchedTables),
            summary,
            reconciliation_summary: reconciliationSummary
        };
    } catch (error) {
        await client.query('ROLLBACK');
        throw error;
    } finally {
        if (ownsClient && typeof client.release === 'function') {
            client.release();
        }
    }
};

/**
 * Generate genuine TallyPrime-compatible XML (<ENVELOPE>) preserving full fidelity:
 * GUIDs, hierarchy, opening balances, dated closing stock valuations, mailing/banking/tax details,
 * and voucher lines with bill/bank/cost-centre allocations for lossless round-trip interchange.
 */
export const exportTallyXmlWithMeta = async (db, companyId, {
    moduleType = 'MASTER_DATA',
    financialYearId = null,
    fromDate = null,
    toDate = null,
    branchId = null,
    includeOpeningBalances = true,
    includeClosingValuations = true,
    expectedSnapshotHash = null,
    enforceValidation = false
} = {}) => {
    if (!companyId) throw createServiceError('Company ID is required.', 400);

    const dataset = await extractTallyExportDataset(db, companyId, {
        moduleType,
        financialYearId,
        fromDate,
        toDate,
        branchId,
        includeOpeningBalances,
        includeClosingValuations
    });

    if (expectedSnapshotHash && String(expectedSnapshotHash) !== String(dataset.snapshot_hash)) {
        throw createServiceError(
            'Export preview is stale because accounting data changed after preview generation. Please regenerate Export Preview before downloading.',
            409,
            { expected_snapshot_hash: expectedSnapshotHash, current_snapshot_hash: dataset.snapshot_hash }
        );
    }

    let previewReport = null;
    if (enforceValidation) {
        previewReport = await previewTallyXmlExport(db, companyId, {
            moduleType,
            financialYearId,
            fromDate,
            toDate,
            branchId,
            includeOpeningBalances,
            includeClosingValuations
        });
        if (!previewReport.validation.can_export) {
            const firstErr = previewReport.validation.errors?.[0];
            throw createServiceError(
                firstErr ? `Export blocked: ${firstErr.title} — ${firstErr.message}` : 'Export blocked due to validation failures.',
                422,
                { validation: previewReport.validation }
            );
        }
    }

    const companyName = dataset.company?.company_name || 'TectumSME Company';
    const resolvedBranchId = dataset.resolvedBranchId;

    if (dataset.moduleType === 'TRIAL_BALANCE') {
        const ledRes = await db.query(`
            SELECT ledger_name, current_balance, current_balance_type
            FROM ledgers
            WHERE company_id = $1 AND is_active = TRUE AND COALESCE(is_reserved_system_account, FALSE) = FALSE
              AND ($2::BIGINT IS NULL OR branch_id = $2::BIGINT)
              AND current_balance <> 0
            ORDER BY ledger_name ASC
        `, [companyId, resolvedBranchId]);

        const rowsXml = ledRes.rows.map((l) => {
            const bal = parseFloat(l.current_balance || 0);
            const dr = l.current_balance_type === 'DR' ? -bal : 0;
            const cr = l.current_balance_type === 'CR' ? bal : 0;
            return `
    <DSPACCNAME>
      <DSPDISPNAME>${escapeXml(l.ledger_name)}</DSPDISPNAME>
    </DSPACCNAME>
    <DSPACCINFO>
      <DSPCLDRAMT><DSPCLDRAMTA>${dr ? dr.toFixed(2) : ''}</DSPCLDRAMTA></DSPCLDRAMT>
      <DSPCLCRAMT><DSPCLCRAMTA>${cr ? cr.toFixed(2) : ''}</DSPCLCRAMTA></DSPCLCRAMT>
    </DSPACCINFO>`;
        }).join('');

        return {
            xml: `<ENVELOPE>
  <HEADER><TALLYREQUEST>Export Data</TALLYREQUEST><TYPE>Report</TYPE><ID>Trial Balance</ID></HEADER>
  <BODY>
    <DESC><STATICVARIABLES><SVCURRENTCOMPANY>${escapeXml(companyName)}</SVCURRENTCOMPANY></STATICVARIABLES></DESC>${rowsXml}
  </BODY>
</ENVELOPE>`,
            dataset,
            preview: previewReport
        };
    }

    if (dataset.moduleType === 'BALANCE_SHEET' || dataset.moduleType === 'PROFIT_AND_LOSS') {
        const grpBundle = await getRecursiveGroupBalances(db, companyId, {
            fromDate: dataset.fromDate,
            toDate: dataset.toDate,
            branchId: resolvedBranchId
        });
        const primaries = (grpBundle.groups || []).filter((g) => g.parent_group_id === null);
        const filtered = dataset.moduleType === 'BALANCE_SHEET'
            ? primaries.filter((g) => ['ASSET', 'LIABILITY'].includes(g.effective_nature))
            : primaries.filter((g) => ['INCOME', 'EXPENSE'].includes(g.effective_nature));

        const rowsXml = filtered.map((g) => {
            const signedDr = +(Number(g.closing_debit || 0) - Number(g.closing_credit || 0)).toFixed(2);
            const amt = (-signedDr).toFixed(2);
            if (dataset.moduleType === 'BALANCE_SHEET') {
                return `
    <BSNAME><DSPACCNAME><DSPDISPNAME>${escapeXml(g.group_name)}</DSPDISPNAME></DSPACCNAME></BSNAME>
    <BSAMT><BSMAINAMT>${amt}</BSMAINAMT><BSSUBAMT></BSSUBAMT></BSAMT>`;
            }
            return `
    <PLNAME><DSPACCNAME><DSPDISPNAME>${escapeXml(g.group_name)}</DSPDISPNAME></DSPACCNAME></PLNAME>
    <PLAMT><PLSUBAMT>${amt}</PLSUBAMT><BSMAINAMT>${amt}</BSMAINAMT></PLAMT>`;
        }).join('');

        return {
            xml: `<ENVELOPE>
  <HEADER><TALLYREQUEST>Export Data</TALLYREQUEST><TYPE>Report</TYPE><ID>${dataset.moduleType === 'BALANCE_SHEET' ? 'Balance Sheet' : 'Profit &amp; Loss'}</ID></HEADER>
  <BODY>
    <DESC><STATICVARIABLES><SVCURRENTCOMPANY>${escapeXml(companyName)}</SVCURRENTCOMPANY></STATICVARIABLES></DESC>${rowsXml}
  </BODY>
</ENVELOPE>`,
            dataset,
            preview: previewReport
        };
    }

    const tallyMessages = [];

    if (dataset.exportsMasters) {
        const valsByLedger = new Map();
        for (const v of dataset.exportValuations) {
            const lid = String(v.ledger_id);
            if (!valsByLedger.has(lid)) valsByLedger.set(lid, []);
            valsByLedger.get(lid).push(v);
        }

        for (const g of dataset.exportGroups) {
            const parentTag = g.parent_name ? escapeXml(g.parent_name) : '&#4; Primary';
            tallyMessages.push(`
    <TALLYMESSAGE xmlns:UDF="TallyUDF">
      <GROUP NAME="${escapeXml(g.group_name)}" ACTION="Create">
        ${g.tally_guid ? `<GUID>${escapeXml(g.tally_guid)}</GUID>` : ''}
        <NAME>${escapeXml(g.group_name)}</NAME>
        <PARENT>${parentTag}</PARENT>
        <ISSUBLEDGER>${g.is_sub_ledger ? 'Yes' : 'No'}</ISSUBLEDGER>
        <AFFECTSGROSSPROFIT>${g.affects_gross_profit ? 'Yes' : 'No'}</AFFECTSGROSSPROFIT>
        <NETTBALANCES>${g.net_balance_reporting ? 'Yes' : 'No'}</NETTBALANCES>
      </GROUP>
    </TALLYMESSAGE>`);
        }

        for (const l of dataset.exportLedgers) {
            const opVal = dataset.includeOpeningBalances ? parseFloat(l.effective_opening_balance || 0) : 0;
            const signedTallyOp = opVal === 0 ? 0 : (l.effective_opening_type === 'DR' ? -opVal : opVal);
            const mail = l.mailing_details || {};
            const bank = l.banking_details || {};
            const tax = l.tax_details || {};
            const startDateStr = l.tally_effective_date || '';

            const closingValsXml = (valsByLedger.get(String(l.ledger_id)) || []).map((cv) => {
                const cvAmt = parseFloat(cv.amount || 0);
                const signedCv = cvAmt === 0 ? 0 : (cv.balance_type === 'DR' ? -cvAmt : cvAmt);
                return `
        <LEDGERCLOSINGVALUES.LIST>
          <DATE>${cv.tally_date}</DATE>
          <AMOUNT>${signedCv.toFixed(2)}</AMOUNT>
        </LEDGERCLOSINGVALUES.LIST>`;
            }).join('');

            tallyMessages.push(`
    <TALLYMESSAGE xmlns:UDF="TallyUDF">
      <LEDGER NAME="${escapeXml(l.ledger_name)}" ACTION="Create">
        ${l.tally_guid ? `<GUID>${escapeXml(l.tally_guid)}</GUID>` : ''}
        ${startDateStr ? `<STARTINGFROM>${startDateStr}</STARTINGFROM>` : ''}
        <NAME>${escapeXml(l.ledger_name)}</NAME>
        <PARENT>${escapeXml(l.parent_name || 'Suspense A/c')}</PARENT>
        <ISBILLWISEON>${l.maintain_bill_by_bill ? 'Yes' : 'No'}</ISBILLWISEON>
        <ISCOSTCENTRESON>${l.is_cost_centres_applicable ? 'Yes' : 'No'}</ISCOSTCENTRESON>
        ${mail.gstin || tax.gstin ? `<PARTYGSTIN>${escapeXml(mail.gstin || tax.gstin)}</PARTYGSTIN>` : ''}
        ${mail.pan || tax.pan ? `<INCOMETAXNUMBER>${escapeXml(mail.pan || tax.pan)}</INCOMETAXNUMBER>` : ''}
        ${mail.state ? `<LEDSTATENAME>${escapeXml(mail.state)}</LEDSTATENAME>` : ''}
        ${mail.pincode ? `<PINCODE>${escapeXml(mail.pincode)}</PINCODE>` : ''}
        ${mail.phone ? `<LEDGERPHONE>${escapeXml(mail.phone)}</LEDGERPHONE>` : ''}
        ${mail.email ? `<EMAIL>${escapeXml(mail.email)}</EMAIL>` : ''}
        ${mail.address ? `<ADDRESS.LIST><ADDRESS>${escapeXml(mail.address)}</ADDRESS></ADDRESS.LIST>` : ''}
        ${bank.account_number ? `<ACCOUNTNUMBER>${escapeXml(bank.account_number)}</ACCOUNTNUMBER>` : ''}
        ${bank.ifsc ? `<IFSCODE>${escapeXml(bank.ifsc)}</IFSCODE>` : ''}
        ${bank.bank_name ? `<BANKNAME>${escapeXml(bank.bank_name)}</BANKNAME>` : ''}
        <OPENINGBALANCE>${signedTallyOp.toFixed(2)}</OPENINGBALANCE>${closingValsXml}
      </LEDGER>
    </TALLYMESSAGE>`);
        }

        for (const p of dataset.exportProducts) {
            tallyMessages.push(`
    <TALLYMESSAGE xmlns:UDF="TallyUDF">
      <STOCKITEM NAME="${escapeXml(p.product_name)}" ACTION="Create">
        ${p.tally_guid ? `<GUID>${escapeXml(p.tally_guid)}</GUID>` : ''}
        <NAME>${escapeXml(p.product_name)}</NAME>
        <PARENT>${escapeXml(p.category || 'Primary')}</PARENT>
        <BASEUNITS>${escapeXml(p.unit_of_measure || 'PCS')}</BASEUNITS>
        <HSNCODE>${escapeXml(p.hsn_code || '')}</HSNCODE>
        <GSTRATE>${Number(p.gst_rate || 0).toFixed(2)}</GSTRATE>
        <STANDARDPRICE>${Number(p.selling_price || 0).toFixed(2)}</STANDARDPRICE>
      </STOCKITEM>
    </TALLYMESSAGE>`);
        }
    }

    if (dataset.exportsTransactions) {
        for (const v of dataset.exportVouchers) {
            const entriesXml = (v.lines || []).map((line) => {
                const isDr = parseFloat(line.debit_amount || 0) > 0;
                const amt = isDr ? -parseFloat(line.debit_amount) : parseFloat(line.credit_amount);
                const bills = dataset.billsByLine.get(String(line.line_id)) || [];
                const billsXml = bills.map((b) => {
                    const bSigned = b.dr_cr === 'DR' ? -Number(b.amount) : Number(b.amount);
                    return `
          <BILLALLOCATIONS.LIST>
            <NAME>${escapeXml(b.bill_reference_no)}</NAME>
            <BILLTYPE>${b.reference_type === 'AGST_REF' ? 'Agst Ref' : 'New Ref'}</BILLTYPE>
            <AMOUNT>${bSigned.toFixed(2)}</AMOUNT>
          </BILLALLOCATIONS.LIST>`;
                }).join('');

                const banksXml = (line.bank_allocations || []).map((bk) => `
          <BANKALLOCATIONS.LIST>
            ${bk.instrument_date ? `<INSTRUMENTDATE>${String(bk.instrument_date).replace(/-/g, '')}</INSTRUMENTDATE>` : ''}
            ${bk.transaction_type ? `<TRANSACTIONTYPE>${escapeXml(bk.transaction_type)}</TRANSACTIONTYPE>` : ''}
            ${bk.transfer_mode ? `<TRANSFERMODE>${escapeXml(bk.transfer_mode)}</TRANSFERMODE>` : ''}
            ${bk.instrument_number ? `<UNIQUEREFERENCENUMBER>${escapeXml(bk.instrument_number)}</UNIQUEREFERENCENUMBER>` : ''}
            <AMOUNT>${(isDr ? -Number(bk.amount || 0) : Number(bk.amount || 0)).toFixed(2)}</AMOUNT>
          </BANKALLOCATIONS.LIST>`).join('');

                return `
        <ALLLEDGERENTRIES.LIST>
          <LEDGERNAME>${escapeXml(line.ledger_name)}</LEDGERNAME>
          <ISDEEMEDPOSITIVE>${isDr ? 'Yes' : 'No'}</ISDEEMEDPOSITIVE>
          <AMOUNT>${amt.toFixed(2)}</AMOUNT>${billsXml}${banksXml}
        </ALLLEDGERENTRIES.LIST>`;
            }).join('');

            tallyMessages.push(`
    <TALLYMESSAGE xmlns:UDF="TallyUDF">
      <VOUCHER VCHTYPE="${escapeXml(v.voucher_type_name)}" ACTION="Create">
        ${v.tally_guid ? `<GUID>${escapeXml(v.tally_guid)}</GUID>` : ''}
        <DATE>${v.tally_date}</DATE>
        <EFFECTIVEDATE>${v.tally_eff_date || v.tally_date}</EFFECTIVEDATE>
        <VOUCHERTYPENAME>${escapeXml(v.voucher_type_name)}</VOUCHERTYPENAME>
        <VOUCHERNUMBER>${escapeXml(v.voucher_number)}</VOUCHERNUMBER>
        <NARRATION>${escapeXml(v.narration || '')}</NARRATION>
        ${v.reference_number ? `<REFERENCE>${escapeXml(v.reference_number)}</REFERENCE>` : ''}
        ${v.tally_ref_date ? `<REFERENCEDATE>${v.tally_ref_date}</REFERENCEDATE>` : ''}${entriesXml}
      </VOUCHER>
    </TALLYMESSAGE>`);
        }
    }

    const reportId = dataset.moduleType === 'DAY_BOOK'
        ? 'All Vouchers'
        : (dataset.exportsTransactions ? 'All Masters and Vouchers' : 'All Masters');
    const svFrom = dataset.fromDate ? `<SVFROMDATE>${String(dataset.fromDate).replace(/-/g, '')}</SVFROMDATE>` : '';
    const svTo = dataset.toDate ? `<SVTODATE>${String(dataset.toDate).replace(/-/g, '')}</SVTODATE>` : '';

    return {
        xml: `<ENVELOPE>
  <HEADER>
    <TALLYREQUEST>Import Data</TALLYREQUEST>
  </HEADER>
  <BODY>
    <IMPORTDATA>
      <REQUESTDESC>
        <REPORTNAME>${reportId}</REPORTNAME>
        <STATICVARIABLES>
          <SVCURRENTCOMPANY>${escapeXml(companyName)}</SVCURRENTCOMPANY>${svFrom}${svTo}
        </STATICVARIABLES>
      </REQUESTDESC>
      <REQUESTDATA>${tallyMessages.join('')}
      </REQUESTDATA>
    </IMPORTDATA>
  </BODY>
</ENVELOPE>`,
        dataset,
        preview: previewReport
    };
};

export const exportTallyXml = async (db, companyId, options = {}) => {
    const result = await exportTallyXmlWithMeta(db, companyId, options);
    return result.xml;
};
