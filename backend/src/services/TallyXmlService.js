import {
    validateAndPrepareGroupInput,
    getCompanyGroupsHierarchy,
    recordAccountingAudit,
    TALLY_28_PREDEFINED_GROUPS
} from './AccountGroupService.js';
import {
    validateAndPrepareLedgerInput
} from './LedgerService.js';
import {
    resolveFinancialYearForDate
} from './AccountingPosting.js';
import {
    getRecursiveGroupBalances,
    recalculateLedgerBalanceCentral
} from './AccountingBalanceService.js';

const createServiceError = (message, statusCode = 400, details = null) => {
    const err = new Error(message);
    err.statusCode = statusCode;
    if (details) err.details = details;
    return err;
};

const VALID_MODULES = new Set([
    'AUTO_DETECT',
    'MASTER_DATA',
    'DAY_BOOK',
    'TRIAL_BALANCE',
    'BALANCE_SHEET',
    'PROFIT_AND_LOSS'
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

const PREDEFINED_BY_CODE = new Map(TALLY_28_PREDEFINED_GROUPS.map((g) => [g.system_group_code, g]));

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
 * Decode UTF-16LE/BE (default Windows TallyPrime export encoding) or UTF-8 XML cleanly.
 */
export const decodeTallyXmlBuffer = (input) => {
    let text = '';
    let encoding = 'UTF-8';

    if (Buffer.isBuffer(input)) {
        if (input.length >= 2 && input[0] === 0xff && input[1] === 0xfe) {
            encoding = 'UTF-16LE';
            text = input.subarray(2).toString('utf16le');
        } else if (input.length >= 2 && input[0] === 0xfe && input[1] === 0xff) {
            encoding = 'UTF-16BE';
            const swapped = Buffer.allocUnsafe(input.length - 2);
            for (let i = 2; i + 1 < input.length; i += 2) {
                swapped[i - 2] = input[i + 1];
                swapped[i - 1] = input[i];
            }
            text = swapped.toString('utf16le');
        } else if (input.length >= 3 && input[0] === 0xef && input[1] === 0xbb && input[2] === 0xbf) {
            encoding = 'UTF-8-BOM';
            text = input.subarray(3).toString('utf8');
        } else {
            // Detect un-BOM'd UTF-16LE where every second byte in header is 0x00
            let nullCount = 0;
            const probeLen = Math.min(input.length, 200);
            for (let i = 1; i < probeLen; i += 2) {
                if (input[i] === 0) nullCount++;
            }
            if (probeLen > 10 && nullCount > probeLen / 4) {
                encoding = 'UTF-16LE';
                text = input.toString('utf16le');
            } else {
                text = input.toString('utf8');
            }
        }
    } else {
        text = String(input || '');
    }

    // Strip Tally's control character  / &#4; (used before "Primary") & NULL bytes
    const sanitized = text
        .replace(/\u0000/g, '')
        .replace(/&#0*4;|&#x0*4;/gi, '')
        .replace(/\u0004/g, '')
        .trim();

    return { text: sanitized, encoding };
};

const decodeXmlEntities = (str = '') => {
    if (!str || typeof str !== 'string') return '';
    return str
        .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => {
            const cp = parseInt(hex, 16);
            return cp === 4 || cp === 0 ? '' : String.fromCodePoint(cp);
        })
        .replace(/&#(\d+);/g, (_, dec) => {
            const cp = parseInt(dec, 10);
            return cp === 4 || cp === 0 ? '' : String.fromCodePoint(cp);
        })
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&apos;/g, "'")
        .replace(/&amp;/g, '&');
};

const escapeXml = (val = '') =>
    String(val ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&apos;');

/**
 * Lightweight zero-dependency stack XML parser preserving child order & attributes.
 */
export const parseXmlToTree = (xmlText) => {
    const cleaned = String(xmlText || '').trim();
    if (!cleaned || !cleaned.includes('<')) {
        throw createServiceError('Invalid or empty XML file. Expected Tally XML starting with <ENVELOPE>.', 400);
    }

    const root = { tag: '__ROOT__', attrs: {}, children: [], text: '' };
    const stack = [root];
    let i = 0;
    const len = cleaned.length;

    const parseAttributes = (attrStr) => {
        const attrs = {};
        if (!attrStr) return attrs;
        const attrRegex = /([A-Za-z_][\w.:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
        let match;
        while ((match = attrRegex.exec(attrStr)) !== null) {
            attrs[match[1].toUpperCase()] = decodeXmlEntities(match[2] ?? match[3] ?? '').trim();
        }
        return attrs;
    };

    while (i < len) {
        const lt = cleaned.indexOf('<', i);
        if (lt === -1) {
            const tail = decodeXmlEntities(cleaned.slice(i));
            if (tail.trim()) stack[stack.length - 1].text += tail;
            break;
        }

        if (lt > i) {
            const chunk = decodeXmlEntities(cleaned.slice(i, lt));
            if (chunk) stack[stack.length - 1].text += chunk;
        }

        // Processing instruction <?...?>
        if (cleaned.startsWith('<?', lt)) {
            const endPi = cleaned.indexOf('?>', lt + 2);
            i = endPi === -1 ? len : endPi + 2;
            continue;
        }

        // Comment <!--...-->
        if (cleaned.startsWith('<!--', lt)) {
            const endComment = cleaned.indexOf('-->', lt + 4);
            i = endComment === -1 ? len : endComment + 3;
            continue;
        }

        // CDATA <![CDATA[...]]>
        if (cleaned.startsWith('<![CDATA[', lt)) {
            const endCdata = cleaned.indexOf(']]>', lt + 9);
            const cdataText = endCdata === -1 ? cleaned.slice(lt + 9) : cleaned.slice(lt + 9, endCdata);
            stack[stack.length - 1].text += cdataText;
            i = endCdata === -1 ? len : endCdata + 3;
            continue;
        }

        // DOCTYPE / <!...>
        if (cleaned.startsWith('<!', lt)) {
            const endBang = cleaned.indexOf('>', lt + 2);
            i = endBang === -1 ? len : endBang + 1;
            continue;
        }

        const gt = cleaned.indexOf('>', lt + 1);
        if (gt === -1) break;

        const tagInner = cleaned.slice(lt + 1, gt).trim();
        i = gt + 1;

        if (!tagInner) continue;

        if (tagInner.startsWith('/')) {
            const closeName = tagInner.slice(1).trim().toUpperCase();
            // Unwind defensively to matching open tag
            for (let k = stack.length - 1; k >= 1; k--) {
                if (stack[k].tag === closeName) {
                    stack.length = k;
                    break;
                }
            }
            continue;
        }

        const selfClosing = tagInner.endsWith('/');
        const body = selfClosing ? tagInner.slice(0, -1).trim() : tagInner;
        const spaceIdx = body.search(/\s/);
        const tagName = (spaceIdx === -1 ? body : body.slice(0, spaceIdx)).toUpperCase();
        const attrPart = spaceIdx === -1 ? '' : body.slice(spaceIdx + 1);

        const node = {
            tag: tagName,
            attrs: parseAttributes(attrPart),
            children: [],
            text: ''
        };
        stack[stack.length - 1].children.push(node);
        if (!selfClosing) {
            stack.push(node);
        }
    }

    return root;
};

const getChildren = (node, tagName = null) => {
    if (!node?.children) return [];
    if (!tagName) return node.children;
    const upper = tagName.toUpperCase();
    return node.children.filter((c) => c.tag === upper);
};

const findNodes = (node, tagName, out = []) => {
    if (!node?.children) return out;
    const upper = tagName.toUpperCase();
    for (const child of node.children) {
        if (child.tag === upper) out.push(child);
        findNodes(child, upper, out);
    }
    return out;
};

const getChildText = (node, ...candidateTags) => {
    if (!node) return '';
    for (const tag of candidateTags) {
        const parts = tag.split('.');
        let curr = node;
        let ok = true;
        for (let idx = 0; idx < parts.length; idx++) {
            const match = getChildren(curr, parts[idx])[0];
            if (!match) {
                ok = false;
                break;
            }
            curr = match;
        }
        if (ok && curr) {
            const txt = String(curr.text || '').trim();
            if (txt) return txt;
        }
    }
    return '';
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

/**
 * Parse Tally date strings safely to canonical YYYY-MM-DD (without timezone day-shift).
 */
export const parseTallyDate = (raw) => {
    const val = String(raw || '').trim();
    if (!val) return null;

    // 1. YYYYMMDD (Tally standard e.g. 20260315)
    if (/^\d{8}$/.test(val)) {
        return `${val.slice(0, 4)}-${val.slice(4, 6)}-${val.slice(6, 8)}`;
    }
    // 2. YYYY-MM-DD
    if (/^\d{4}-\d{2}-\d{2}/.test(val)) {
        return val.slice(0, 10);
    }
    // 3. DD-MMM-YYYY or D-MMM-YY (e.g. 15-Mar-2026 or 1-Mar-26)
    const mmmMatch = val.match(/^(\d{1,2})[-/\s]([A-Za-z]{3,9})[-/\s](\d{2,4})$/);
    if (mmmMatch) {
        const day = mmmMatch[1].padStart(2, '0');
        const mon = MONTHS_MAP[mmmMatch[2].toLowerCase()];
        let yr = mmmMatch[3];
        if (yr.length === 2) yr = `20${yr}`;
        if (mon) return `${yr}-${mon}-${day}`;
    }
    // 4. DD/MM/YYYY or DD-MM-YYYY
    const dmyMatch = val.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/);
    if (dmyMatch) {
        return `${dmyMatch[3]}-${dmyMatch[2].padStart(2, '0')}-${dmyMatch[1].padStart(2, '0')}`;
    }
    return null;
};

/**
 * Parse Tally signed / formatted amount.
 * Tally XML convention: negative amount = DEBIT (DR), positive amount = CREDIT (CR).
 */
export const parseTallyAmount = (raw, isDeemedPositive = null, defaultNegativeIsDebit = true) => {
    const str = String(raw || '').trim();
    if (!str) return { amount: 0, side: 'DR', signedDebit: 0 };

    const upper = str.toUpperCase();
    const hasDrSuffix = /\bDR\b/.test(upper);
    const hasCrSuffix = /\bCR\b/.test(upper);
    const cleanNumStr = str.replace(/[,₹$\s]/g, '').replace(/(DR|CR|\(|\))/gi, '');
    const parsed = parseFloat(cleanNumStr);
    if (!Number.isFinite(parsed) || parsed === 0) {
        return { amount: 0, side: 'DR', signedDebit: 0 };
    }

    const absAmt = +Math.abs(parsed).toFixed(2);
    let side;
    if (hasDrSuffix) {
        side = 'DR';
    } else if (hasCrSuffix) {
        side = 'CR';
    } else if (isDeemedPositive === true || String(isDeemedPositive).toLowerCase() === 'yes') {
        side = 'DR';
    } else if (isDeemedPositive === false || String(isDeemedPositive).toLowerCase() === 'no') {
        side = 'CR';
    } else if (str.startsWith('(') || parsed < 0) {
        side = defaultNegativeIsDebit ? 'DR' : 'CR';
    } else {
        side = defaultNegativeIsDebit ? 'CR' : 'DR';
    }

    return {
        amount: absAmt,
        side,
        signedDebit: side === 'DR' ? absAmt : -absAmt
    };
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

const inferGroupNatureAndGp = (tallyGroupName = '', tallyNatureHint = '') => {
    const hint = String(tallyNatureHint || '').trim().toUpperCase();
    const lower = String(tallyGroupName || '').toLowerCase();
    if (hint.includes('ASSET')) return { nature: 'ASSET', affects_gross_profit: false };
    if (hint.includes('LIAB')) return { nature: 'LIABILITY', affects_gross_profit: false };
    if (hint.includes('INC')) {
        return { nature: 'INCOME', affects_gross_profit: lower.includes('direct') && !lower.includes('indirect') || lower.includes('sales') };
    }
    if (hint.includes('EXP')) {
        return { nature: 'EXPENSE', affects_gross_profit: lower.includes('direct') && !lower.includes('indirect') || lower.includes('purchase') };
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
    if (lower.includes('sales') || vUpper.includes('SALES') && !isParty && !isDr) {
        return 'SALES_ACCOUNTS';
    }
    if (lower.includes('purchase') || vUpper.includes('PURCHASE') && !isParty && isDr) {
        return 'PURCHASE_ACCOUNTS';
    }
    if (isParty || vUpper.includes('SALES') && isDr || vUpper.includes('RECEIPT') && !isDr) {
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

/**
 * Inspect live PostgreSQL table structure, constraints, row counts, and Tally XML mappings.
 */
export const getTallyImportSchemaInfo = async (db, companyId) => {
    if (!companyId) throw createServiceError('Company ID is required.', 400);

    const moduleSpecs = [
        {
            module_type: 'MASTER_DATA',
            label: 'Master Data (Groups, Ledgers, Parties & Stock Items)',
            description: 'Tally <GROUP>, <LEDGER>, and <STOCKITEM> interchange into Chart of Accounts, Ledgers, and Inventory Masters.',
            tables: [
                {
                    table_name: 'account_groups',
                    purpose: 'Primary & Nested Tally Accounting Groups (<GROUP>)',
                    xml_tags: 'NAME, PARENT, NATURE, ISSUBLEDGER, ISADDABLE, AFFECTSGROSSPROFIT'
                },
                {
                    table_name: 'ledgers',
                    purpose: 'Party, Bank, Cash, Tax, Revenue & Expense Ledgers (<LEDGER>)',
                    xml_tags: 'NAME, PARENT, OPENINGBALANCE, PARTYGSTIN, INCOMETAXNUMBER, ADDRESS.LIST, PINCODE, STATENAME'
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
            description: 'Tally <VOUCHER> export (Sales, Purchase, Receipt, Payment, Contra, Journal, Credit/Debit Notes) with double-entry ledger lines.',
            tables: [
                {
                    table_name: 'vouchers',
                    purpose: 'Voucher Headers & Period Posting Status (<VOUCHER>)',
                    xml_tags: 'DATE, VCHTYPE / VOUCHERTYPENAME, VOUCHERNUMBER, NARRATION, REFERENCE, GUID, ISOPTIONAL'
                },
                {
                    table_name: 'voucher_lines',
                    purpose: 'Double-Entry Debit & Credit Ledger Lines (<ALLLEDGERENTRIES.LIST>)',
                    xml_tags: 'LEDGERNAME, AMOUNT, ISDEEMEDPOSITIVE, BILLALLOCATIONS.LIST'
                },
                {
                    table_name: 'voucher_types',
                    purpose: 'Tally Voucher Type Resolution (Sales, Purchase, Receipt, Payment, Contra, Journal)',
                    xml_tags: 'VOUCHERTYPENAME'
                }
            ]
        },
        {
            module_type: 'TRIAL_BALANCE',
            label: 'Trial Balance Interchange',
            description: 'Tally Trial Balance Report (<DSPACCNAME> + <DSPACCINFO>) or Master Balances for reconciliation and opening balance setup.',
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
            description: 'Tally Balance Sheet Report (<BSNAME> + <BSAMT>) covering Equity, Liabilities, Fixed/Current Assets, and Balance Snapshot.',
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
                    purpose: 'Stored Balance Sheet XML Snapshot (Assets vs Liabilities & P&L)',
                    xml_tags: 'BSNAME, BSMAINAMT, BSSUBAMT'
                }
            ]
        },
        {
            module_type: 'PROFIT_AND_LOSS',
            label: 'Profit & Loss Interchange',
            description: 'Tally Profit & Loss Account (<PLNAME> + <PLAMT>) covering Trading & Indirect Income/Expenses.',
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
                    purpose: 'Stored Profit & Loss XML Snapshot (Gross & Net Profit/Loss)',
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

    // Live company row counts per table
    const countQueries = {
        account_groups: `SELECT COUNT(*)::INT AS cnt FROM account_groups WHERE company_id = $1`,
        ledgers: `SELECT COUNT(*)::INT AS cnt FROM ledgers WHERE company_id = $1`,
        products: `SELECT COUNT(*)::INT AS cnt FROM products WHERE company_id = $1`,
        raw_materials: `SELECT COUNT(*)::INT AS cnt FROM raw_materials WHERE company_id = $1`,
        vouchers: `SELECT COUNT(*)::INT AS cnt FROM vouchers WHERE company_id = $1`,
        voucher_lines: `SELECT COUNT(*)::INT AS cnt FROM voucher_lines vl JOIN vouchers v ON v.voucher_id = vl.voucher_id WHERE v.company_id = $1`,
        voucher_types: `SELECT COUNT(*)::INT AS cnt FROM voucher_types WHERE company_id = $1`,
        tally_xml_imports: `SELECT COUNT(*)::INT AS cnt FROM tally_xml_imports WHERE company_id = $1`
    };

    const rowCounts = {};
    for (const [tbl, sql] of Object.entries(countQueries)) {
        try {
            const res = await db.query(sql, [companyId]);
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
 */
const sortGroupsParentFirst = (groups) => {
    const byName = new Map(groups.map((g) => [g.group_name.toLowerCase(), g]));
    const visited = new Set();
    const visiting = new Set();
    const ordered = [];

    const visit = (g) => {
        const key = g.group_name.toLowerCase();
        if (visited.has(key) || visiting.has(key)) return;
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
    return ordered;
};

/**
 * Parse Tally XML into structured collections across Masters, Vouchers, and Reports.
 */
export const parseTallyXmlEntities = (xmlTextOrBuffer, options = {}) => {
    const {
        monthFilter = null, // e.g. '2026-03' or '03'
        fromDate = null,
        toDate = null
    } = options;

    const { text, encoding } = decodeTallyXmlBuffer(xmlTextOrBuffer);
    const tree = parseXmlToTree(text);

    const headerNode = findNodes(tree, 'HEADER')[0];
    const descNode = findNodes(tree, 'BODY')[0]?.children?.find((c) => c.tag === 'DESC');
    const staticVars = descNode ? findNodes(descNode, 'STATICVARIABLES')[0] : findNodes(tree, 'STATICVARIABLES')[0];

    const headerInfo = {
        tally_request: getChildText(headerNode, 'TALLYREQUEST') || null,
        request_type: getChildText(headerNode, 'TYPE') || null,
        report_id: getChildText(headerNode, 'ID') || null,
        company_name: getChildText(staticVars, 'SVCURRENTCOMPANY') || null,
        period_from: parseTallyDate(getChildText(staticVars, 'SVFROMDATE')),
        period_to: parseTallyDate(getChildText(staticVars, 'SVTODATE')),
        encoding
    };

    // 1. Groups (<GROUP>)
    const rawGroupNodes = findNodes(tree, 'GROUP');
    const seenGroupNames = new Set();
    const groupsRaw = [];
    for (const gNode of rawGroupNodes) {
        const groupName = getNameFromTallyNode(gNode);
        if (!groupName || groupName.toLowerCase() === 'primary') continue;
        if (seenGroupNames.has(groupName.toLowerCase())) continue;
        seenGroupNames.add(groupName.toLowerCase());

        const rawParent = getChildText(gNode, 'PARENT') || 'Primary';
        const parentClean = rawParent.replace(/\u0004/g, '').trim() || 'Primary';
        const tallyNatureHint = getChildText(gNode, 'BASICGROUPISDEEMEDPOS', 'NATURE') || '';
        const affectsGp = ['yes', 'true', '1'].includes(getChildText(gNode, 'ISDEEMEDPOSITIVE', 'AFFECTSGROSSPROFIT').toLowerCase());
        const isSubledger = ['yes', 'true', '1'].includes(getChildText(gNode, 'ISSUBLEDGER').toLowerCase());
        const netBalance = ['yes', 'true', '1'].includes(getChildText(gNode, 'NETTBALANCES', 'NETBALANCEREPORTING').toLowerCase());

        groupsRaw.push({
            group_name: groupName,
            alias: getAliasFromTallyNode(gNode) || null,
            parent_name: parentClean,
            canonical_code: resolveCanonicalGroupCode(groupName),
            parent_canonical_code: resolveCanonicalGroupCode(parentClean),
            tally_nature_hint: tallyNatureHint,
            affects_gross_profit: affectsGp,
            is_sub_ledger: isSubledger,
            net_balance_reporting: netBalance
        });
    }
    const groups = sortGroupsParentFirst(groupsRaw);

    // 2. Ledgers (<LEDGER>)
    const rawLedgerNodes = findNodes(tree, 'LEDGER');
    const seenLedgerNames = new Set();
    const ledgers = [];
    for (const lNode of rawLedgerNodes) {
        const ledgerName = getNameFromTallyNode(lNode);
        if (!ledgerName) continue;
        if (seenLedgerNames.has(ledgerName.toLowerCase())) continue;
        seenLedgerNames.add(ledgerName.toLowerCase());

        const parentGroup = (getChildText(lNode, 'PARENT') || 'Suspense A/c').replace(/\u0004/g, '').trim();
        const opParsed = parseTallyAmount(getChildText(lNode, 'OPENINGBALANCE'), null, true);
        const clParsed = parseTallyAmount(getChildText(lNode, 'CLOSINGBALANCE'), null, true);

        const addrNode = getChildren(lNode, 'ADDRESS.LIST')[0];
        const addressLines = addrNode
            ? getChildren(addrNode, 'ADDRESS').map((a) => a.text.trim()).filter(Boolean)
            : [];
        const gstin = getChildText(lNode, 'PARTYGSTIN', 'GSTIN') || null;
        const pan = getChildText(lNode, 'INCOMETAXNUMBER', 'PAN') || null;
        const phone = getChildText(lNode, 'LEDGERPHONE', 'LEDGERMOBILE') || null;
        const email = getChildText(lNode, 'EMAIL') || null;
        const stateName = getChildText(lNode, 'LEDSTATENAME', 'STATENAME') || null;
        const pincode = getChildText(lNode, 'PINCODE') || null;
        const gstHead = getChildText(lNode, 'GSTDUTYHEAD', 'TAXTYPE') || null;
        const bankAcc = getChildText(lNode, 'BANKDETAILS', 'ACCOUNTNUMBER') || null;
        const ifsc = getChildText(lNode, 'IFSCODE', 'IFSC') || null;
        const bankName = getChildText(lNode, 'BANKBRANCHNAME', 'BANKNAME') || null;
        const billByBill = ['yes', 'true', '1'].includes(getChildText(lNode, 'ISBILLWISEON').toLowerCase());
        const costCentre = ['yes', 'true', '1'].includes(getChildText(lNode, 'ISCOSTCENTRESON').toLowerCase());

        ledgers.push({
            ledger_name: ledgerName,
            alias: getAliasFromTallyNode(lNode) || null,
            parent_group_name: parentGroup || 'Suspense A/c',
            parent_canonical_code: resolveCanonicalGroupCode(parentGroup),
            opening_balance: opParsed.amount,
            opening_balance_type: opParsed.side,
            closing_balance_xml: clParsed.amount,
            closing_balance_type_xml: clParsed.side,
            maintain_bill_by_bill: billByBill,
            is_cost_centres_applicable: costCentre,
            tax_type: gstHead ? gstHead.toUpperCase().slice(0, 20) : null,
            gstin,
            pan,
            mailing_details: (addressLines.length || stateName || pincode || phone || email)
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
    const rawStockNodes = findNodes(tree, 'STOCKITEM');
    const seenItems = new Set();
    const stockItems = [];
    for (const sNode of rawStockNodes) {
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
        const rateParsed = parseTallyAmount(getChildText(sNode, 'OPENINGRATE', 'STANDARDCOST', 'STANDARDPRICE'), null, false);
        const qtyStr = getChildText(sNode, 'OPENINGBALANCE');
        const qtyNum = parseFloat(String(qtyStr || '').replace(/[^\d.-]/g, '')) || 0;

        stockItems.push({
            item_name: itemName,
            category: category === 'Primary' ? 'General' : category,
            unit_of_measure: uom.slice(0, 30),
            hsn_code: hsn.slice(0, 20),
            gst_rate: normalizeGstRate(gstRateRaw || 18),
            unit_rate: rateParsed.amount,
            opening_qty: Math.abs(qtyNum)
        });
    }

    // 4. Vouchers (<VOUCHER>)
    const rawVoucherNodes = findNodes(tree, 'VOUCHER');
    const allVouchers = [];
    for (let idx = 0; idx < rawVoucherNodes.length; idx++) {
        const vNode = rawVoucherNodes[idx];
        const vTypeRaw = getChildText(vNode, 'VOUCHERTYPENAME') || vNode.attrs?.VCHTYPE || 'Journal';
        const vDateRaw = getChildText(vNode, 'DATE', 'EFFECTIVEDATE') || vNode.attrs?.DATE || '';
        const vDate = parseTallyDate(vDateRaw);
        const vNumber = getChildText(vNode, 'VOUCHERNUMBER') || `TALLY-${vDate || 'NODATE'}-${idx + 1}`;
        const narration = getChildText(vNode, 'NARRATION') || null;
        const reference = getChildText(vNode, 'REFERENCE') || null;
        const refDate = parseTallyDate(getChildText(vNode, 'REFERENCEDATE'));
        const guid = getChildText(vNode, 'GUID') || null;
        const partyLedgerName = getChildText(vNode, 'PARTYLEDGERNAME', 'BASICBUYERNAME') || null;
        const isCancelled = ['yes', 'true', '1'].includes(getChildText(vNode, 'ISCANCELLED').toLowerCase());
        const isOptional = ['yes', 'true', '1'].includes(getChildText(vNode, 'ISOPTIONAL').toLowerCase());

        // Gather ledger entries from both <ALLLEDGERENTRIES.LIST> / <LEDGERENTRIES.LIST>
        const entryNodes = [
            ...getChildren(vNode, 'ALLLEDGERENTRIES.LIST'),
            ...getChildren(vNode, 'LEDGERENTRIES.LIST')
        ];

        const parsedLines = [];
        for (const eNode of entryNodes) {
            const lName = getChildText(eNode, 'LEDGERNAME');
            if (!lName) continue;
            const deemedRaw = getChildText(eNode, 'ISDEEMEDPOSITIVE');
            const isDeemed = deemedRaw ? deemedRaw.toLowerCase() === 'yes' : null;
            const amtInfo = parseTallyAmount(getChildText(eNode, 'AMOUNT'), isDeemed, true);
            if (amtInfo.amount <= 0) continue;

            const billAllocs = getChildren(eNode, 'BILLALLOCATIONS.LIST').map((bNode) => {
                const bAmt = parseTallyAmount(getChildText(bNode, 'AMOUNT'), isDeemed, true);
                return {
                    bill_reference_no: getChildText(bNode, 'NAME') || vNumber,
                    reference_type: (getChildText(bNode, 'BILLTYPE') || '').toUpperCase().includes('AGST') ? 'AGST_REF' : 'NEW_REF',
                    amount: bAmt.amount || amtInfo.amount,
                    dr_cr: amtInfo.side
                };
            });

            parsedLines.push({
                ledger_name: lName,
                debit_amount: amtInfo.side === 'DR' ? amtInfo.amount : 0,
                credit_amount: amtInfo.side === 'CR' ? amtInfo.amount : 0,
                bill_allocations: billAllocs
            });
        }

        // Also inspect <ALLINVENTORYENTRIES.LIST><ACCOUNTINGALLOCATIONS.LIST> (Invoice-mode Sales/Purchase XML)
        const invNodes = [
            ...getChildren(vNode, 'ALLINVENTORYENTRIES.LIST'),
            ...getChildren(vNode, 'INVENTORYENTRIES.LIST')
        ];
        for (const invNode of invNodes) {
            const acctAllocs = getChildren(invNode, 'ACCOUNTINGALLOCATIONS.LIST');
            for (const aNode of acctAllocs) {
                const lName = getChildText(aNode, 'LEDGERNAME');
                if (!lName) continue;
                const deemedRaw = getChildText(aNode, 'ISDEEMEDPOSITIVE');
                const isDeemed = deemedRaw ? deemedRaw.toLowerCase() === 'yes' : null;
                const amtInfo = parseTallyAmount(getChildText(aNode, 'AMOUNT'), isDeemed, true);
                if (amtInfo.amount <= 0) continue;

                parsedLines.push({
                    ledger_name: lName,
                    debit_amount: amtInfo.side === 'DR' ? amtInfo.amount : 0,
                    credit_amount: amtInfo.side === 'CR' ? amtInfo.amount : 0,
                    bill_allocations: []
                });
            }
        }

        // Merge duplicate same-ledger same-side lines from multi-item inventory allocations cleanly
        const mergedMap = new Map();
        for (const line of parsedLines) {
            const sideKey = line.debit_amount > 0 ? 'DR' : 'CR';
            const k = `${line.ledger_name.toLowerCase()}::${sideKey}`;
            if (mergedMap.has(k)) {
                const prev = mergedMap.get(k);
                prev.debit_amount = +(prev.debit_amount + line.debit_amount).toFixed(2);
                prev.credit_amount = +(prev.credit_amount + line.credit_amount).toFixed(2);
                prev.bill_allocations.push(...line.bill_allocations);
            } else {
                mergedMap.set(k, { ...line, bill_allocations: [...line.bill_allocations] });
            }
        }
        const finalLines = Array.from(mergedMap.values());
        const totalDebit = +finalLines.reduce((s, l) => s + l.debit_amount, 0).toFixed(2);
        const totalCredit = +finalLines.reduce((s, l) => s + l.credit_amount, 0).toFixed(2);

        allVouchers.push({
            voucher_type_raw: vTypeRaw,
            voucher_type_code: normalizeVoucherTypeCode(vTypeRaw),
            voucher_number: vNumber,
            voucher_date: vDate,
            narration,
            reference_number: reference,
            reference_date: refDate,
            guid,
            party_ledger_name: partyLedgerName,
            is_cancelled: isCancelled,
            is_optional: isOptional,
            total_debit: totalDebit,
            total_credit: totalCredit,
            is_balanced: totalDebit > 0 && Math.abs(totalDebit - totalCredit) < 0.01,
            lines: finalLines
        });
    }

    // Apply Month / Date filter to Vouchers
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

    // 5. Report Lines: Trial Balance (<DSPACCNAME> + <DSPACCINFO>), Balance Sheet (<BSNAME> + <BSAMT>), Profit & Loss (<PLNAME> + <PLAMT>)
    const trialBalanceRows = [];
    const balanceSheetRows = [];
    const profitLossRows = [];

    const walkReportPairs = (node) => {
        const ch = node?.children || [];
        for (let i = 0; i < ch.length; i++) {
            const cur = ch[i];
            const next = ch[i + 1];

            if (cur.tag === 'DSPACCNAME' && next?.tag === 'DSPACCINFO') {
                const name = getChildText(cur, 'DSPDISPNAME', 'NAME');
                const drInfo = parseTallyAmount(getChildText(next, 'DSPCLDRAMT.DSPCLDRAMTA', 'DSPCLDRAMT'), true, true);
                const crInfo = parseTallyAmount(getChildText(next, 'DSPCLCRAMT.DSPCLCRAMTA', 'DSPCLCRAMT'), false, false);
                if (name) {
                    trialBalanceRows.push({
                        account_name: name,
                        closing_debit: drInfo.amount,
                        closing_credit: crInfo.amount
                    });
                }
                i++;
                continue;
            }

            if (cur.tag === 'BSNAME' && next?.tag === 'BSAMT') {
                const name = getChildText(cur, 'DSPACCNAME.DSPDISPNAME', 'NAME');
                const subAmt = parseTallyAmount(getChildText(next, 'BSSUBAMT'), null, true);
                const mainAmt = parseTallyAmount(getChildText(next, 'BSMAINAMT'), null, true);
                const amt = mainAmt.amount > 0 ? mainAmt : subAmt;
                if (name) {
                    balanceSheetRows.push({
                        particulars: name,
                        amount: amt.amount,
                        side: amt.side,
                        is_total_or_group: mainAmt.amount > 0 && subAmt.amount === 0
                    });
                }
                i++;
                continue;
            }

            if (cur.tag === 'PLNAME' && next?.tag === 'PLAMT') {
                const name = getChildText(cur, 'DSPACCNAME.DSPDISPNAME', 'NAME');
                const subAmt = parseTallyAmount(getChildText(next, 'PLSUBAMT'), null, true);
                const mainAmt = parseTallyAmount(getChildText(next, 'BSMAINAMT', 'PLMAINAMT'), null, true);
                const amt = mainAmt.amount > 0 ? mainAmt : subAmt;
                if (name) {
                    profitLossRows.push({
                        particulars: name,
                        amount: amt.amount,
                        side: amt.side,
                        is_total_or_group: mainAmt.amount > 0 && subAmt.amount === 0
                    });
                }
                i++;
                continue;
            }

            walkReportPairs(cur);
        }
    };
    walkReportPairs(tree);

    // Derive detected month buckets across vouchers for smart UI filtering
    const detectedMonths = Array.from(
        new Set(allVouchers.map((v) => (v.voucher_date ? v.voucher_date.slice(0, 7) : null)).filter(Boolean))
    ).sort();

    return {
        header: headerInfo,
        groups,
        ledgers,
        stockItems,
        vouchers,
        total_vouchers_in_xml: allVouchers.length,
        filtered_out_vouchers_count: allVouchers.length - vouchers.length,
        detected_months: detectedMonths,
        trialBalanceRows,
        balanceSheetRows,
        profitLossRows
    };
};

const detectBestModule = (parsed, requestedModule = 'AUTO_DETECT') => {
    if (requestedModule && requestedModule !== 'AUTO_DETECT' && VALID_MODULES.has(requestedModule)) {
        return requestedModule;
    }
    if (parsed.trialBalanceRows.length > 0) return 'TRIAL_BALANCE';
    if (parsed.balanceSheetRows.length > 0) return 'BALANCE_SHEET';
    if (parsed.profitLossRows.length > 0) return 'PROFIT_AND_LOSS';
    if (parsed.vouchers.length > 0 && parsed.groups.length === 0 && parsed.ledgers.length === 0) return 'DAY_BOOK';
    if (parsed.vouchers.length > 0) return 'AUTO_DETECT';
    return 'MASTER_DATA';
};

/**
 * Dry-run preview against live company DB showing exact module & destination tables before committing.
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
        stockTargetTable = 'products'
    } = opts;

    if (!xmlContent) throw createServiceError('Tally XML content or file is required.', 400);
    if (!VALID_MODULES.has(moduleType)) throw createServiceError(`Unsupported module type: ${moduleType}`, 400);

    const parsed = parseTallyXmlEntities(xmlContent, { monthFilter, fromDate, toDate });
    const resolvedModule = detectBestModule(parsed, moduleType);

    // Load current company masters for accurate match/diff preview
    const [existingGroups, ledgersRes, vouchersRes, branchesRes, productsRes, rmRes, fyRes] = await Promise.all([
        getCompanyGroupsHierarchy(db, companyId, { includeInactive: true }),
        db.query(`SELECT ledger_id, ledger_name, ledger_code, group_id, opening_balance, opening_balance_type FROM ledgers WHERE company_id = $1`, [companyId]),
        db.query(`
            SELECT v.voucher_id, v.voucher_number, v.idempotency_key, TO_CHAR(v.voucher_date, 'YYYY-MM-DD') AS voucher_date, vt.base_category, vt.voucher_type_code
            FROM vouchers v
            JOIN voucher_types vt ON vt.voucher_type_id = v.voucher_type_id
            WHERE v.company_id = $1
        `, [companyId]),
        db.query(`SELECT branch_id, branch_name FROM branches WHERE company_id = $1 ORDER BY branch_id ASC`, [companyId]),
        db.query(`SELECT product_id, product_name, product_code FROM products WHERE company_id = $1`, [companyId]),
        db.query(`SELECT material_id, material_name, material_code FROM raw_materials WHERE company_id = $1`, [companyId]),
        db.query(`
            SELECT financial_year_id, year_label, TO_CHAR(start_date, 'YYYY-MM-DD') AS start_date, TO_CHAR(end_date, 'YYYY-MM-DD') AS end_date, is_closed
            FROM financial_years WHERE company_id = $1
        `, [companyId])
    ]);

    const groupByName = new Map(existingGroups.map((g) => [g.group_name.trim().toLowerCase(), g]));
    const groupByCanonical = new Map(existingGroups.filter((g) => g.system_group_code).map((g) => [g.system_group_code, g]));
    const incomingGroupSet = new Set(parsed.groups.map((g) => g.group_name.trim().toLowerCase()));

    const ledgerByName = new Map(ledgersRes.rows.map((l) => [l.ledger_name.trim().toLowerCase(), l]));
    const incomingLedgerMap = new Map(parsed.ledgers.map((l) => [l.ledger_name.trim().toLowerCase(), l]));

    const existingVoucherKeys = new Set();
    const existingIdempKeys = new Set();
    for (const v of vouchersRes.rows) {
        const cat = String(v.base_category || v.voucher_type_code || '').toUpperCase();
        existingVoucherKeys.add(`${cat}::${String(v.voucher_number || '').trim().toLowerCase()}`);
        if (v.idempotency_key) existingIdempKeys.add(v.idempotency_key);
    }

    const existingProdNames = new Set(productsRes.rows.map((p) => p.product_name.trim().toLowerCase()));
    const existingRmNames = new Set(rmRes.rows.map((r) => r.material_name.trim().toLowerCase()));

    // 1. Groups preview -> table: account_groups
    const groupPreview = parsed.groups.map((g) => {
        const canonicalSelf = g.canonical_code ? groupByCanonical.get(g.canonical_code) : null;
        const nameMatch = groupByName.get(g.group_name.trim().toLowerCase());
        const matched = canonicalSelf || nameMatch;
        const parentCanonical = g.parent_canonical_code ? groupByCanonical.get(g.parent_canonical_code) : null;
        const parentExisting = parentCanonical || groupByName.get(g.parent_name.trim().toLowerCase());
        const parentIncoming = incomingGroupSet.has(g.parent_name.trim().toLowerCase());
        const inferred = inferGroupNatureAndGp(g.group_name, g.tally_nature_hint);

        let action = 'CREATE';
        let reason = 'New accounting group will be created.';
        if (matched?.is_system_group) {
            action = 'SKIP_PREDEFINED';
            reason = `Matches predefined Tally group "${matched.group_name}".`;
        } else if (matched) {
            action = 'EXISTS';
            reason = `Already exists as "${matched.group_name}".`;
        } else if (g.parent_name.toLowerCase() !== 'primary' && !parentExisting && !parentIncoming) {
            action = 'CREATE_UNDER_FALLBACK';
            reason = `Parent "${g.parent_name}" missing; will create as primary group under inferred ${inferred.nature}.`;
        }

        return {
            ...g,
            target_table: 'account_groups',
            matched_group_id: matched?.group_id || null,
            resolved_parent_name: parentExisting?.group_name || (parentIncoming ? g.parent_name : 'Primary'),
            inferred_nature: parentExisting?.effective_nature || inferred.nature,
            action,
            reason
        };
    });

    // 2. Ledgers preview -> table: ledgers
    const ledgerPreview = parsed.ledgers.map((l) => {
        const existing = ledgerByName.get(l.ledger_name.trim().toLowerCase());
        const canonicalParent = l.parent_canonical_code ? groupByCanonical.get(l.parent_canonical_code) : null;
        const existingParent = canonicalParent || groupByName.get(l.parent_group_name.trim().toLowerCase());
        const incomingParent = incomingGroupSet.has(l.parent_group_name.trim().toLowerCase());

        let action = 'CREATE';
        let reason = `New ledger under "${existingParent?.group_name || (incomingParent ? l.parent_group_name : 'Suspense A/c')}".`;
        if (existing) {
            const prevOp = parseFloat(existing.opening_balance || 0);
            const differs = Math.abs(prevOp - l.opening_balance) > 0.01 || existing.opening_balance_type !== l.opening_balance_type;
            action = differs ? 'EXISTS_OPENING_DIFF' : 'EXISTS';
            reason = differs
                ? `Exists with ${prevOp.toFixed(2)} ${existing.opening_balance_type}; XML has ${l.opening_balance.toFixed(2)} ${l.opening_balance_type}.`
                : 'Already exists with identical opening balance.';
        }

        return {
            ...l,
            target_table: 'ledgers',
            matched_ledger_id: existing?.ledger_id || null,
            resolved_group_name: existingParent?.group_name || (incomingParent ? l.parent_group_name : 'Suspense A/c'),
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

    // 4. Vouchers preview -> tables: vouchers + voucher_lines
    const voucherPreview = parsed.vouchers.map((v) => {
        const dupByNo = existingVoucherKeys.has(`${v.voucher_type_code}::${v.voucher_number.trim().toLowerCase()}`);
        const idempCandidate = v.guid ? `tally-guid:${v.guid}` : `tally-vch:${v.voucher_type_code}:${v.voucher_date}:${v.voucher_number}`;
        const dupByIdemp = existingIdempKeys.has(idempCandidate);

        const enrichedLines = v.lines.map((line) => {
            const lKey = line.ledger_name.trim().toLowerCase();
            const existing = ledgerByName.get(lKey);
            const inXml = incomingLedgerMap.has(lKey);
            const fallbackGroupCode = guessTallyGroupForMissingLedger(
                line.ledger_name,
                v.voucher_type_raw,
                v.party_ledger_name && v.party_ledger_name.toLowerCase() === lKey,
                line.debit_amount > 0
            );
            return {
                ...line,
                matched_ledger_id: existing?.ledger_id || null,
                will_create_ledger: !existing && !inXml,
                inferred_group_code: inXml ? incomingLedgerMap.get(lKey).parent_group_name : fallbackGroupCode
            };
        });

        const matchingFy = fyRes.rows.find((fy) => v.voucher_date && v.voucher_date >= fy.start_date && v.voucher_date <= fy.end_date);
        const missingLedgerCount = enrichedLines.filter((x) => !x.matched_ledger_id && !incomingLedgerMap.has(x.ledger_name.trim().toLowerCase())).length;

        let action = 'CREATE';
        let reason = 'Ready to post balanced voucher into vouchers + voucher_lines.';
        if (v.is_cancelled) {
            action = 'SKIP_CANCELLED';
            reason = 'Marked cancelled in Tally XML; excluded from posting.';
        } else if (v.is_optional) {
            action = 'SKIP_OPTIONAL';
            reason = 'Marked Optional in Tally XML.';
        } else if (!v.voucher_date) {
            action = 'ERROR_DATE';
            reason = 'Missing or invalid voucher date.';
        } else if (!v.is_balanced) {
            action = 'ERROR_UNBALANCED';
            reason = `Unbalanced DR ₹${v.total_debit.toFixed(2)} vs CR ₹${v.total_credit.toFixed(2)}.`;
        } else if (dupByNo || dupByIdemp) {
            action = 'SKIP_EXISTING';
            reason = `Voucher ${v.voucher_number} (${v.voucher_type_code}) already exists in database.`;
        } else if (matchingFy?.is_closed) {
            action = 'ERROR_CLOSED_FY';
            reason = `Financial year ${matchingFy.year_label} covering ${v.voucher_date} is closed.`;
        } else if (missingLedgerCount > 0) {
            action = 'READY_AUTO_LEDGER';
            reason = `${missingLedgerCount} ledger(s) not in DB yet — will auto-create or link on import.`;
        }

        return {
            ...v,
            lines: enrichedLines,
            target_table: 'vouchers + voucher_lines',
            financial_year_label: matchingFy?.year_label || 'Auto / Current FY',
            missing_ledger_count: missingLedgerCount,
            action,
            reason
        };
    });

    // 5. Report Snapshots (Trial Balance / Balance Sheet / Profit & Loss) -> ledgers + tally_xml_imports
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

    // If user selected BALANCE_SHEET / PROFIT_AND_LOSS / TRIAL_BALANCE and uploaded a <GROUP>+<LEDGER> XML instead of report tags,
    // also compute statement summary from parsed ledgers/groups so user sees meaningful report rows!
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

    // Build explicit Module & Database Table Mapping table shown before user confirms insert
    const tableMappings = [];
    const includeMasters = ['AUTO_DETECT', 'MASTER_DATA', 'TRIAL_BALANCE', 'BALANCE_SHEET', 'PROFIT_AND_LOSS'].includes(resolvedModule);
    const includeDayBook = ['AUTO_DETECT', 'DAY_BOOK'].includes(resolvedModule);

    if (includeMasters && groupPreview.length > 0) {
        tableMappings.push({
            module: 'Master Data (Chart of Accounts)',
            target_table: 'account_groups',
            total_parsed: groupPreview.length,
            ready_to_insert: groupPreview.filter((x) => x.action === 'CREATE' || x.action === 'CREATE_UNDER_FALLBACK').length,
            existing_or_skipped: groupPreview.filter((x) => x.action === 'EXISTS' || x.action === 'SKIP_PREDEFINED').length,
            warnings: 0
        });
    }
    if (includeMasters && ledgerPreview.length > 0) {
        tableMappings.push({
            module: 'Master Data (Ledgers & Parties)',
            target_table: 'ledgers',
            total_parsed: ledgerPreview.length,
            ready_to_insert: ledgerPreview.filter((x) => x.action === 'CREATE').length,
            existing_or_skipped: ledgerPreview.filter((x) => x.action === 'EXISTS' || x.action === 'EXISTS_OPENING_DIFF').length,
            warnings: ledgerPreview.filter((x) => x.action === 'EXISTS_OPENING_DIFF').length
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
            ready_to_insert: voucherPreview.filter((x) => x.action === 'CREATE' || x.action === 'READY_AUTO_LEDGER').length,
            existing_or_skipped: voucherPreview.filter((x) => x.action.startsWith('SKIP_')).length,
            warnings: voucherPreview.filter((x) => x.action.startsWith('ERROR_')).length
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

    return {
        requested_module: moduleType,
        resolved_module: resolvedModule,
        header: parsed.header,
        filters_applied: {
            month_filter: monthFilter || null,
            from_date: fromDate || null,
            to_date: toDate || null,
            branch_id: branchId || branchesRes.rows[0]?.branch_id || null
        },
        available_branches: branchesRes.rows,
        detected_months: parsed.detected_months,
        total_vouchers_in_xml: parsed.total_vouchers_in_xml,
        filtered_out_vouchers_count: parsed.filtered_out_vouchers_count,
        table_mappings: tableMappings,
        preview: {
            groups: groupPreview,
            ledgers: ledgerPreview,
            stock_items: stockPreview,
            vouchers: voucherPreview,
            trial_balance_rows: effectiveTbRows,
            balance_sheet_rows: effectiveBsRows,
            profit_loss_rows: effectivePlRows
        },
        totals: {
            groups_count: groupPreview.length,
            ledgers_count: ledgerPreview.length,
            stock_items_count: stockPreview.length,
            vouchers_count: voucherPreview.length,
            vouchers_debit_total: +voucherPreview.reduce((s, v) => s + v.total_debit, 0).toFixed(2),
            vouchers_credit_total: +voucherPreview.reduce((s, v) => s + v.total_credit, 0).toFixed(2),
            trial_balance_debit_total: tbDebitTotal,
            trial_balance_credit_total: tbCreditTotal,
            trial_balance_difference: +Math.abs(tbDebitTotal - tbCreditTotal).toFixed(2)
        }
    };
};

const insertAccountGroupTx = async (client, companyId, payload, userId = null) => {
    const prepared = await validateAndPrepareGroupInput(client, companyId, payload);
    const result = await client.query(`
        INSERT INTO account_groups (
            company_id, parent_group_id, group_name, alias, group_code,
            nature, is_equity_classification, report_type, normal_balance,
            affects_gross_profit, is_sub_ledger, net_balance_reporting,
            used_for_calculation, purchase_allocation_method,
            is_system_group, is_system_protected, is_active, created_by
        ) VALUES (
            $1, $2, $3, $4, $5,
            $6, $7, $8, $9,
            $10, $11, $12,
            $13, $14,
            FALSE, FALSE, TRUE, $15
        ) RETURNING *
    `, [
        companyId,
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
        userId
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

const insertLedgerTx = async (client, companyId, payload, userId = null) => {
    const prepared = await validateAndPrepareLedgerInput(client, companyId, payload, null);
    const { sanitized } = prepared;
    const opDate = sanitized.opening_balance_date || new Date().toISOString().split('T')[0];

    const result = await client.query(`
        INSERT INTO ledgers (
            company_id, group_id, ledger_name, alias, ledger_code, currency_code,
            opening_balance, opening_balance_type, opening_balance_date, notes,
            current_balance, current_balance_type,
            maintain_bill_by_bill, default_credit_period_days, credit_limit,
            tax_type, is_cost_centres_applicable, is_reconciliation_enabled,
            mailing_details, banking_details, tax_details,
            created_by, updated_by, is_active, is_system_defined
        ) VALUES (
            $1, $2, $3, $4, $5, 'INR',
            $6, $7, $8, $9,
            $6, $7,
            $10, $11, $12,
            $13, $14, $15,
            $16, $17, $18,
            $19, $19, $20, FALSE
        ) RETURNING *
    `, [
        companyId,
        sanitized.group_id,
        sanitized.ledger_name,
        sanitized.alias,
        sanitized.ledger_code,
        sanitized.opening_balance,
        sanitized.opening_balance_type,
        opDate,
        sanitized.notes,
        sanitized.maintain_bill_by_bill,
        sanitized.default_credit_period_days,
        sanitized.credit_limit,
        sanitized.tax_type,
        sanitized.is_cost_centres_applicable,
        sanitized.is_reconciliation_enabled,
        sanitized.mailing_details ? JSON.stringify(sanitized.mailing_details) : null,
        sanitized.banking_details ? JSON.stringify(sanitized.banking_details) : null,
        sanitized.tax_details ? JSON.stringify(sanitized.tax_details) : null,
        userId,
        sanitized.is_active
    ]);
    const created = result.rows[0];
    await recordAccountingAudit(client, {
        companyId,
        entityName: 'ledgers',
        entityId: created.ledger_id,
        actionType: 'INSERT',
        postState: created,
        performedBy: userId
    });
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
        reason: payload.reason || 'Updated via Tally XML Interchange'
    });
    return updated.rows[0];
};

/**
 * Resolve or ensure target ledger inside an active transaction during Tally XML import.
 */
const ensureLedgerForImport = async (
    client,
    companyId,
    userId,
    ledgerName,
    inferredGroupCode,
    groupMaps,
    ledgerByName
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
    const codeExists = await client.query(
        `SELECT 1 FROM ledgers WHERE company_id = $1 AND ledger_code = $2`,
        [companyId, codeCandidate]
    );
    if (codeExists.rows.length > 0) {
        codeCandidate = `${codeCandidate.slice(0, 38)}-${Date.now().toString().slice(-5)}`;
    }

    const created = await insertLedgerTx(
        client,
        companyId,
        {
            group_id: targetGroup.group_id,
            ledger_name: ledgerName.trim(),
            ledger_code: codeCandidate,
            opening_balance: 0,
            opening_balance_type: targetGroup.normal_balance || 'DR',
            is_active: true,
            notes: 'Auto-created via Tally XML Interchange'
        },
        userId
    );
    ledgerByName.set(key, created);
    return created;
};

/**
 * Transactional Tally XML Import Execution -> inserts into real SME tables & logs in tally_xml_imports.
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
        importStockItems = true,
        importVouchers = true,
        updateExistingLedgerOpening = false,
        autoCreateMissingLedgers = true,
        syncReportOpeningBalances = false,
        allowClosedFy = false
    } = opts;

    const previewBundle = await previewTallyXmlImport(db, companyId, {
        xmlContent,
        moduleType,
        monthFilter,
        fromDate,
        toDate,
        branchId,
        stockTargetTable
    });

    const resolvedModule = previewBundle.resolved_module;
    const ownsClient = typeof db.release !== 'function';
    const client = ownsClient ? await db.connect() : db;

    const summary = {
        groups_created: 0,
        groups_skipped: 0,
        ledgers_created: 0,
        ledgers_updated: 0,
        ledgers_skipped: 0,
        stock_items_created: 0,
        stock_items_skipped: 0,
        vouchers_created: 0,
        vouchers_skipped: 0,
        vouchers_failed: 0,
        report_rows_stored: 0,
        warnings: [],
        errors: []
    };
    const touchedTables = new Set();

    try {
        await client.query('BEGIN');

        // Resolve target branch (default Head Office or first branch)
        let resolvedBranchId = branchId ? Number(branchId) : null;
        if (!resolvedBranchId) {
            const bRes = await client.query(
                `SELECT branch_id FROM branches WHERE company_id = $1 ORDER BY branch_id ASC LIMIT 1`,
                [companyId]
            );
            resolvedBranchId = bRes.rows[0]?.branch_id || null;
        }

        // Load fresh group & ledger maps inside transaction
        const reloadGroupMaps = async () => {
            const allGroups = await getCompanyGroupsHierarchy(client, companyId, { includeInactive: true });
            return {
                allGroups,
                groupByName: new Map(allGroups.map((g) => [g.group_name.trim().toLowerCase(), g])),
                groupByCanonical: new Map(allGroups.filter((g) => g.system_group_code).map((g) => [g.system_group_code, g]))
            };
        };

        let groupMaps = await reloadGroupMaps();
        const ledRes = await client.query(
            `SELECT * FROM ledgers WHERE company_id = $1`,
            [companyId]
        );
        const ledgerByName = new Map(ledRes.rows.map((l) => [l.ledger_name.trim().toLowerCase(), l]));

        // 1. Insert Accounting Groups
        if (importGroups && previewBundle.preview.groups.length > 0 && resolvedModule !== 'DAY_BOOK') {
            for (const g of previewBundle.preview.groups) {
                const nameKey = g.group_name.trim().toLowerCase();
                if (g.action === 'SKIP_PREDEFINED' || g.action === 'EXISTS' || groupMaps.groupByName.has(nameKey)) {
                    summary.groups_skipped++;
                    continue;
                }

                const parentCanon = g.parent_canonical_code ? groupMaps.groupByCanonical.get(g.parent_canonical_code) : null;
                const parentMatch = parentCanon || groupMaps.groupByName.get(g.parent_name.trim().toLowerCase());
                const inferred = inferGroupNatureAndGp(g.group_name, g.tally_nature_hint);

                await insertAccountGroupTx(
                    client,
                    companyId,
                    {
                        group_name: g.group_name.trim(),
                        alias: g.alias,
                        parent_group_id: parentMatch ? parentMatch.group_id : null,
                        nature: parentMatch ? undefined : inferred.nature,
                        affects_gross_profit: parentMatch ? undefined : inferred.affects_gross_profit,
                        is_sub_ledger: g.is_sub_ledger,
                        net_balance_reporting: g.net_balance_reporting
                    },
                    userId
                );
                summary.groups_created++;
                touchedTables.add('account_groups');
                groupMaps = await reloadGroupMaps();
            }
        }

        // 2. Insert / Update Ledgers
        const touchedLedgerIds = new Set();
        if (importLedgers && previewBundle.preview.ledgers.length > 0 && resolvedModule !== 'DAY_BOOK') {
            for (const l of previewBundle.preview.ledgers) {
                const key = l.ledger_name.trim().toLowerCase();
                const existing = ledgerByName.get(key);

                if (existing) {
                    if (updateExistingLedgerOpening && !existing.is_reserved_system_account) {
                        const prevOp = parseFloat(existing.opening_balance || 0);
                        const differs = Math.abs(prevOp - l.opening_balance) > 0.01 || existing.opening_balance_type !== l.opening_balance_type;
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
                                    mailing_details: l.mailing_details || existing.mailing_details,
                                    banking_details: l.banking_details || existing.banking_details,
                                    tax_details: l.tax_details || existing.tax_details,
                                    reason: 'Updated via Tally XML Interchange'
                                },
                                userId
                            );
                            summary.ledgers_updated++;
                            touchedLedgerIds.add(existing.ledger_id);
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
                    groupMaps.groupByName.get(l.parent_group_name.trim().toLowerCase()) ||
                    groupMaps.groupByCanonical.get(guessTallyGroupForMissingLedger(l.ledger_name)) ||
                    groupMaps.groupByCanonical.get('SUSPENSE_ACCOUNT');

                let ledgerCode = normalizeCodeFromName(l.ledger_name, 'LED');
                const codeCheck = await client.query(
                    `SELECT 1 FROM ledgers WHERE company_id = $1 AND ledger_code = $2`,
                    [companyId, ledgerCode]
                );
                if (codeCheck.rows.length > 0) {
                    ledgerCode = `${ledgerCode.slice(0, 38)}-${Date.now().toString().slice(-4)}`;
                }

                const created = await insertLedgerTx(
                    client,
                    companyId,
                    {
                        group_id: parentGroup.group_id,
                        ledger_name: l.ledger_name.trim(),
                        alias: l.alias,
                        ledger_code: ledgerCode,
                        opening_balance: l.opening_balance,
                        opening_balance_type: l.opening_balance_type,
                        maintain_bill_by_bill: l.maintain_bill_by_bill,
                        is_cost_centres_applicable: l.is_cost_centres_applicable,
                        tax_type: ['CGST', 'SGST', 'IGST', 'CESS', 'TDS', 'TCS', 'GST'].includes(l.tax_type) ? l.tax_type : 'NONE',
                        mailing_details: l.mailing_details,
                        banking_details: l.banking_details,
                        tax_details: l.tax_details,
                        is_active: true,
                        notes: `Imported from Tally XML (${fileName})`
                    },
                    userId
                );
                ledgerByName.set(key, created);
                summary.ledgers_created++;
                touchedLedgerIds.add(created.ledger_id);
                touchedTables.add('ledgers');
            }
        }

        // 3. Insert Stock Items (if Master Data)
        if (importStockItems && previewBundle.preview.stock_items.length > 0 && ['AUTO_DETECT', 'MASTER_DATA'].includes(resolvedModule)) {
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
                            unit_of_measure, hsn_code, gst_rate, unit_price, status, is_active, created_by
                        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'Active', TRUE, $10)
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
                        userId
                    ]);
                } else {
                    let prodCode = normalizeCodeFromName(s.item_name, 'PRD');
                    const chk = await client.query(`SELECT 1 FROM products WHERE company_id = $1 AND product_code = $2`, [companyId, prodCode]);
                    if (chk.rows.length > 0) prodCode = `${prodCode.slice(0, 38)}-${Math.floor(Math.random() * 900 + 100)}`;
                    await client.query(`
                        INSERT INTO products (
                            company_id, branch_id, product_code, product_name, category,
                            unit_of_measure, selling_price, cost_price, hsn_code, gst_rate, status, is_active, created_by
                        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $7, $8, $9, 'Active', TRUE, $10)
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
                        userId
                    ]);
                }
                summary.stock_items_created++;
                touchedTables.add(targetTbl);
            }
        }

        // 4. Insert Double-Entry Vouchers (Day Book / Auto-Detect)
        if (importVouchers && previewBundle.preview.vouchers.length > 0 && ['AUTO_DETECT', 'DAY_BOOK'].includes(resolvedModule)) {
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

            for (const v of previewBundle.preview.vouchers) {
                if (['SKIP_EXISTING', 'SKIP_CANCELLED', 'SKIP_OPTIONAL'].includes(v.action)) {
                    summary.vouchers_skipped++;
                    continue;
                }
                if (v.action === 'ERROR_UNBALANCED' || v.action === 'ERROR_DATE') {
                    summary.vouchers_failed++;
                    summary.errors.push(`Voucher ${v.voucher_number}: ${v.reason}`);
                    continue;
                }

                const vtId = vtMap.get(v.voucher_type_code) || vtMap.get('JOURNAL');
                if (!vtId) {
                    summary.vouchers_failed++;
                    summary.errors.push(`Voucher ${v.voucher_number}: Voucher type ${v.voucher_type_code} not configured.`);
                    continue;
                }

                const fyContext = await resolveFinancialYearForDate(client, companyId, v.voucher_date, { enforceOpen: !allowClosedFy });

                // Resolve all line ledgers
                const resolvedLinePayloads = [];
                let missingLedgerAbort = false;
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
                            userId,
                            line.ledger_name,
                            line.inferred_group_code,
                            groupMaps,
                            ledgerByName
                        );
                        summary.ledgers_created++;
                        touchedTables.add('ledgers');
                    }

                    // Ensure reserved system Profit & Loss A/c is never posted by Tally import
                    if (targetLedger.is_reserved_system_account || targetLedger.system_role === 'PROFIT_AND_LOSS') {
                        missingLedgerAbort = true;
                        summary.vouchers_failed++;
                        summary.errors.push(`Voucher ${v.voucher_number}: Routine posting to reserved Profit & Loss A/c is not permitted.`);
                        break;
                    }

                    resolvedLinePayloads.push({
                        ...line,
                        ledger_id: targetLedger.ledger_id
                    });
                }
                if (missingLedgerAbort) continue;

                const sourceModule = ['SALES', 'PURCHASE', 'RECEIPT', 'PAYMENT', 'CREDIT_NOTE', 'DEBIT_NOTE'].includes(v.voucher_type_code)
                    ? (v.voucher_type_code === 'SALES' ? 'SALES_INVOICE' : v.voucher_type_code === 'PURCHASE' ? 'PURCHASE_INVOICE' : v.voucher_type_code)
                    : 'MANUAL';

                const idempKey = v.guid
                    ? `tally-guid:${v.guid}`
                    : `tally-vch:${v.voucher_type_code}:${v.voucher_date}:${v.voucher_number}`;

                const vIns = await client.query(`
                    INSERT INTO vouchers (
                        company_id, branch_id, financial_year_id, voucher_type_id,
                        voucher_number, voucher_date, narration, reference_number, reference_date,
                        source_module, is_posted, idempotency_key, created_by, posted_by, posted_at
                    ) VALUES (
                        $1, $2, $3, $4,
                        $5, $6, $7, $8, $9,
                        $10, TRUE, $11, $12, $12, CURRENT_TIMESTAMP
                    ) RETURNING voucher_id
                `, [
                    companyId,
                    resolvedBranchId,
                    fyContext.financial_year_id,
                    vtId,
                    v.voucher_number.slice(0, 100),
                    v.voucher_date,
                    v.narration,
                    v.reference_number ? v.reference_number.slice(0, 100) : null,
                    v.reference_date || null,
                    sourceModule,
                    idempKey.slice(0, 120),
                    userId
                ]);
                const voucherId = vIns.rows[0].voucher_id;

                for (let idx = 0; idx < resolvedLinePayloads.length; idx++) {
                    const line = resolvedLinePayloads[idx];
                    const lIns = await client.query(`
                        INSERT INTO voucher_lines (
                            voucher_id, line_number, ledger_id, debit_amount, credit_amount, narration
                        ) VALUES ($1, $2, $3, $4, $5, $6)
                        RETURNING line_id
                    `, [
                        voucherId,
                        idx + 1,
                        line.ledger_id,
                        line.debit_amount,
                        line.credit_amount,
                        v.narration
                    ]);

                    for (const alloc of line.bill_allocations || []) {
                        if (alloc.amount > 0) {
                            await client.query(`
                                INSERT INTO bill_allocations (
                                    voucher_line_id, ledger_id, reference_type, bill_reference_no, amount, dr_cr
                                ) VALUES ($1, $2, $3, $4, $5, $6)
                            `, [
                                lIns.rows[0].line_id,
                                line.ledger_id,
                                alloc.reference_type,
                                String(alloc.bill_reference_no || v.voucher_number).slice(0, 100),
                                alloc.amount,
                                alloc.dr_cr
                            ]);
                            touchedTables.add('bill_allocations');
                        }
                    }
                    touchedLedgerIds.add(line.ledger_id);
                }

                summary.vouchers_created++;
                touchedTables.add('vouchers');
                touchedTables.add('voucher_lines');
            }
        }

        // 5. Optional Opening Balance sync when importing Trial Balance / BS / P&L Reports
        let snapshotPayload = null;
        if (['TRIAL_BALANCE', 'BALANCE_SHEET', 'PROFIT_AND_LOSS'].includes(resolvedModule)) {
            if (resolvedModule === 'TRIAL_BALANCE') {
                const tbRows = previewBundle.preview.trial_balance_rows;
                summary.report_rows_stored = tbRows.length;
                if (syncReportOpeningBalances) {
                    for (const r of tbRows) {
                        if (!r.matched_ledger_id && r.match_type === 'NEW_LEDGER' && autoCreateMissingLedgers) {
                            const created = await ensureLedgerForImport(
                                client, companyId, userId, r.account_name,
                                guessTallyGroupForMissingLedger(r.account_name, '', false, r.closing_debit >= r.closing_credit),
                                groupMaps, ledgerByName
                            );
                            await client.query(
                                `UPDATE ledgers SET opening_balance = $1, opening_balance_type = $2 WHERE ledger_id = $3`,
                                [r.net_balance, r.net_side, created.ledger_id]
                            );
                            touchedLedgerIds.add(created.ledger_id);
                            summary.ledgers_created++;
                            touchedTables.add('ledgers');
                        } else if (r.matched_ledger_id && updateExistingLedgerOpening) {
                            const net = Math.abs((r.closing_debit || 0) - (r.closing_credit || 0));
                            const side = (r.closing_debit || 0) >= (r.closing_credit || 0) ? 'DR' : 'CR';
                            await client.query(
                                `UPDATE ledgers SET opening_balance = $1, opening_balance_type = $2 WHERE ledger_id = $3 AND COALESCE(is_reserved_system_account, FALSE) = FALSE`,
                                [+net.toFixed(2), side, r.matched_ledger_id]
                            );
                            touchedLedgerIds.add(r.matched_ledger_id);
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

        // Recalculate running current_balance for every touched ledger
        for (const lId of touchedLedgerIds) {
            await recalculateLedgerBalanceCentral(client, lId, companyId);
        }

        touchedTables.add('tally_xml_imports');

        const periodFromToSave = fromDate || previewBundle.header.period_from || null;
        const periodToToSave = toDate || previewBundle.header.period_to || null;
        const importStatus = summary.errors.length > 0
            ? ((summary.vouchers_created + summary.ledgers_created + summary.groups_created + summary.report_rows_stored) > 0 ? 'PARTIAL' : 'FAILED')
            : 'COMPLETED';

        const logRes = await client.query(`
            INSERT INTO tally_xml_imports (
                company_id, branch_id, module_type, file_name,
                period_month, from_date, to_date,
                target_tables, summary_counts, snapshot_payload,
                status, imported_by
            ) VALUES (
                $1, $2, $3, $4,
                $5, $6, $7,
                $8::jsonb, $9::jsonb, $10::jsonb,
                $11, $12
            ) RETURNING import_id, module_type, file_name, period_month, status, target_tables, summary_counts, created_at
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
            importStatus,
            userId
        ]);

        await client.query('COMMIT');

        return {
            import_record: logRes.rows[0],
            resolved_module: resolvedModule,
            target_tables: Array.from(touchedTables),
            summary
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
 * Generate genuine TallyPrime XML (<ENVELOPE>) for exporting Masters, Day Book, TB, BS, or P&L.
 */
export const exportTallyXml = async (db, companyId, { moduleType = 'MASTER_DATA', fromDate = null, toDate = null } = {}) => {
    if (!companyId) throw createServiceError('Company ID is required.', 400);

    const compRes = await db.query(`SELECT company_name FROM companies WHERE company_id = $1 LIMIT 1`, [companyId]);
    const companyName = compRes.rows[0]?.company_name || 'TectumSME Company';

    const tallyMessages = [];

    if (['MASTER_DATA', 'AUTO_DETECT'].includes(moduleType)) {
        const [groupsRes, ledgersRes, productsRes] = await Promise.all([
            db.query(`
                SELECT ag.group_name, pg.group_name AS parent_name, ag.is_sub_ledger, ag.affects_gross_profit
                FROM account_groups ag
                LEFT JOIN account_groups pg ON pg.group_id = ag.parent_group_id
                WHERE ag.company_id = $1 AND ag.is_active = TRUE
                ORDER BY ag.parent_group_id NULLS FIRST, ag.group_name ASC
            `, [companyId]),
            db.query(`
                SELECT l.ledger_name, ag.group_name AS parent_name, l.opening_balance, l.opening_balance_type,
                       l.maintain_bill_by_bill, l.tax_type, l.mailing_details
                FROM ledgers l
                LEFT JOIN account_groups ag ON ag.group_id = l.group_id
                WHERE l.company_id = $1 AND l.is_active = TRUE AND COALESCE(l.is_reserved_system_account, FALSE) = FALSE
                ORDER BY l.ledger_name ASC
            `, [companyId]),
            db.query(`
                SELECT product_name, category, unit_of_measure, hsn_code, gst_rate, selling_price
                FROM products WHERE company_id = $1 AND is_active = TRUE ORDER BY product_name ASC
            `, [companyId])
        ]);

        for (const g of groupsRes.rows) {
            const parentTag = g.parent_name || '&#4; Primary';
            tallyMessages.push(`
    <TALLYMESSAGE xmlns:UDF="TallyUDF">
      <GROUP NAME="${escapeXml(g.group_name)}" ACTION="Create">
        <NAME>${escapeXml(g.group_name)}</NAME>
        <PARENT>${g.parent_name ? escapeXml(parentTag) : '&#4; Primary'}</PARENT>
        <ISSUBLEDGER>${g.is_sub_ledger ? 'Yes' : 'No'}</ISSUBLEDGER>
        <AFFECTSGROSSPROFIT>${g.affects_gross_profit ? 'Yes' : 'No'}</AFFECTSGROSSPROFIT>
      </GROUP>
    </TALLYMESSAGE>`);
        }

        for (const l of ledgersRes.rows) {
            const opVal = parseFloat(l.opening_balance || 0);
            const signedTallyOp = opVal === 0 ? 0 : (l.opening_balance_type === 'DR' ? -opVal : opVal);
            tallyMessages.push(`
    <TALLYMESSAGE xmlns:UDF="TallyUDF">
      <LEDGER NAME="${escapeXml(l.ledger_name)}" ACTION="Create">
        <NAME>${escapeXml(l.ledger_name)}</NAME>
        <PARENT>${escapeXml(l.parent_name || 'Suspense A/c')}</PARENT>
        <ISBILLWISEON>${l.maintain_bill_by_bill ? 'Yes' : 'No'}</ISBILLWISEON>
        <OPENINGBALANCE>${signedTallyOp.toFixed(2)}</OPENINGBALANCE>
      </LEDGER>
    </TALLYMESSAGE>`);
        }

        for (const p of productsRes.rows) {
            tallyMessages.push(`
    <TALLYMESSAGE xmlns:UDF="TallyUDF">
      <STOCKITEM NAME="${escapeXml(p.product_name)}" ACTION="Create">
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

    if (['DAY_BOOK', 'AUTO_DETECT'].includes(moduleType)) {
        const vParams = [companyId];
        let dateFilter = '';
        if (fromDate) {
            vParams.push(fromDate);
            dateFilter += ` AND v.voucher_date >= $${vParams.length}::DATE`;
        }
        if (toDate) {
            vParams.push(toDate);
            dateFilter += ` AND v.voucher_date <= $${vParams.length}::DATE`;
        }

        const vRes = await db.query(`
            SELECT
                v.voucher_id, v.voucher_number, TO_CHAR(v.voucher_date, 'YYYYMMDD') AS tally_date,
                v.narration, v.reference_number, vt.voucher_type_name,
                json_agg(
                    json_build_object(
                        'ledger_name', l.ledger_name,
                        'debit_amount', vl.debit_amount,
                        'credit_amount', vl.credit_amount
                    ) ORDER BY vl.line_number ASC
                ) AS lines
            FROM vouchers v
            JOIN voucher_types vt ON vt.voucher_type_id = v.voucher_type_id
            JOIN voucher_lines vl ON vl.voucher_id = v.voucher_id
            JOIN ledgers l ON l.ledger_id = vl.ledger_id
            WHERE v.company_id = $1 AND v.is_posted = TRUE AND COALESCE(v.is_cancelled, FALSE) = FALSE
              ${dateFilter}
            GROUP BY v.voucher_id, vt.voucher_type_name
            ORDER BY v.voucher_date ASC, v.voucher_id ASC
        `, vParams);

        for (const v of vRes.rows) {
            const entriesXml = (v.lines || []).map((line) => {
                const isDr = parseFloat(line.debit_amount || 0) > 0;
                const amt = isDr ? -parseFloat(line.debit_amount) : parseFloat(line.credit_amount);
                return `
        <ALLLEDGERENTRIES.LIST>
          <LEDGERNAME>${escapeXml(line.ledger_name)}</LEDGERNAME>
          <ISDEEMEDPOSITIVE>${isDr ? 'Yes' : 'No'}</ISDEEMEDPOSITIVE>
          <AMOUNT>${amt.toFixed(2)}</AMOUNT>
        </ALLLEDGERENTRIES.LIST>`;
            }).join('');

            tallyMessages.push(`
    <TALLYMESSAGE xmlns:UDF="TallyUDF">
      <VOUCHER VCHTYPE="${escapeXml(v.voucher_type_name)}" ACTION="Create">
        <DATE>${v.tally_date}</DATE>
        <VOUCHERTYPENAME>${escapeXml(v.voucher_type_name)}</VOUCHERTYPENAME>
        <VOUCHERNUMBER>${escapeXml(v.voucher_number)}</VOUCHERNUMBER>
        <NARRATION>${escapeXml(v.narration || '')}</NARRATION>
        ${v.reference_number ? `<REFERENCE>${escapeXml(v.reference_number)}</REFERENCE>` : ''}${entriesXml}
      </VOUCHER>
    </TALLYMESSAGE>`);
        }
    }

    if (moduleType === 'TRIAL_BALANCE') {
        const ledRes = await db.query(`
            SELECT ledger_name, current_balance, current_balance_type
            FROM ledgers
            WHERE company_id = $1 AND is_active = TRUE AND COALESCE(is_reserved_system_account, FALSE) = FALSE
              AND current_balance <> 0
            ORDER BY ledger_name ASC
        `, [companyId]);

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

        return `<ENVELOPE>
  <HEADER><TALLYREQUEST>Export Data</TALLYREQUEST><TYPE>Report</TYPE><ID>Trial Balance</ID></HEADER>
  <BODY>
    <DESC><STATICVARIABLES><SVCURRENTCOMPANY>${escapeXml(companyName)}</SVCURRENTCOMPANY></STATICVARIABLES></DESC>${rowsXml}
  </BODY>
</ENVELOPE>`;
    }

    if (moduleType === 'BALANCE_SHEET' || moduleType === 'PROFIT_AND_LOSS') {
        const grpBundle = await getRecursiveGroupBalances(db, companyId, { fromDate, toDate });
        const primaries = (grpBundle.groups || []).filter((g) => g.parent_group_id === null);
        const filtered = moduleType === 'BALANCE_SHEET'
            ? primaries.filter((g) => ['ASSET', 'LIABILITY'].includes(g.effective_nature))
            : primaries.filter((g) => ['INCOME', 'EXPENSE'].includes(g.effective_nature));

        const rowsXml = filtered.map((g) => {
            const signedDr = +(Number(g.closing_debit || 0) - Number(g.closing_credit || 0)).toFixed(2);
            const amt = (-signedDr).toFixed(2);
            if (moduleType === 'BALANCE_SHEET') {
                return `
    <BSNAME><DSPACCNAME><DSPDISPNAME>${escapeXml(g.group_name)}</DSPDISPNAME></DSPACCNAME></BSNAME>
    <BSAMT><BSMAINAMT>${amt}</BSMAINAMT><BSSUBAMT></BSSUBAMT></BSAMT>`;
            }
            return `
    <PLNAME><DSPACCNAME><DSPDISPNAME>${escapeXml(g.group_name)}</DSPDISPNAME></DSPACCNAME></PLNAME>
    <PLAMT><PLSUBAMT>${amt}</PLSUBAMT><BSMAINAMT>${amt}</BSMAINAMT></PLAMT>`;
        }).join('');

        return `<ENVELOPE>
  <HEADER><TALLYREQUEST>Export Data</TALLYREQUEST><TYPE>Report</TYPE><ID>${moduleType === 'BALANCE_SHEET' ? 'Balance Sheet' : 'Profit &amp; Loss'}</ID></HEADER>
  <BODY>
    <DESC><STATICVARIABLES><SVCURRENTCOMPANY>${escapeXml(companyName)}</SVCURRENTCOMPANY></STATICVARIABLES></DESC>${rowsXml}
  </BODY>
</ENVELOPE>`;
    }

    const reportId = moduleType === 'DAY_BOOK' ? 'All Vouchers' : 'All Masters';
    return `<ENVELOPE>
  <HEADER>
    <TALLYREQUEST>Import Data</TALLYREQUEST>
  </HEADER>
  <BODY>
    <IMPORTDATA>
      <REQUESTDESC>
        <REPORTNAME>${reportId}</REPORTNAME>
        <STATICVARIABLES>
          <SVCURRENTCOMPANY>${escapeXml(companyName)}</SVCURRENTCOMPANY>
        </STATICVARIABLES>
      </REQUESTDESC>
      <REQUESTDATA>${tallyMessages.join('')}
      </REQUESTDATA>
    </IMPORTDATA>
  </BODY>
</ENVELOPE>`;
};
