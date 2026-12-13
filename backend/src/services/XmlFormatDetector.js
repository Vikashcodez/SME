/**
 * XmlFormatDetector.js
 * Dynamic XML structure analyzer, format identifier, unmapped financial field detector,
 * and configurable schema adapter for custom / third-party accounting XML formats.
 */

import {
    getChildren,
    getChildText,
    getValueByPath,
    parseUniversalDate,
    parseDecimalAmount,
    createXmlError
} from './XmlParserCore.js';

export const RECOGNIZED_FORMATS = {
    TALLY_PRIME: 'TALLY_PRIME',
    TALLY_ERP9: 'TALLY_ERP9',
    TALLY_COMPATIBLE: 'TALLY_COMPATIBLE',
    TECTUM_INTERCHANGE: 'TECTUM_INTERCHANGE',
    CUSTOM_MAPPED: 'CUSTOM_MAPPED',
    UNKNOWN_ACCOUNTING_XML: 'UNKNOWN_ACCOUNTING_XML',
    UNSUPPORTED_XML: 'UNSUPPORTED_XML'
};

export const TALLY_ENTITY_TAGS = new Set([
    'HEADER', 'DESC', 'STATICVARIABLES', 'REQUESTDESC', 'COMPANY',
    'GROUP', 'LEDGER', 'STOCKITEM', 'STOCKGROUP', 'STOCKCATEGORY',
    'UNIT', 'GODOWN', 'COSTCATEGORY', 'COSTCENTRE', 'VOUCHERTYPE', 'CURRENCY',
    'VOUCHER'
]);

const ACCOUNTING_TAG_KEYWORDS = [
    'ACCOUNT', 'LEDGER', 'GROUP', 'VOUCHER', 'JOURNAL', 'ENTRY', 'ENTRIES',
    'TRANSACTION', 'INVOICE', 'BILL', 'PAYMENT', 'RECEIPT', 'DEBIT', 'CREDIT',
    'AMOUNT', 'BALANCE', 'OPENING', 'CLOSING', 'VALUATION', 'STOCK', 'INVENTORY',
    'ITEM', 'TAX', 'GST', 'DATE', 'PARTY', 'CUSTOMER', 'VENDOR', 'SUPPLIER',
    'CHART', 'TRIAL', 'PROFIT', 'LOSS', 'ASSET', 'LIABILITY', 'EQUITY', 'REVENUE', 'EXPENSE'
];

const FINANCIAL_FIELD_KEYWORDS = [
    'AMOUNT', 'BALANCE', 'OPENING', 'CLOSING', 'DEBIT', 'CREDIT', 'RATE', 'PRICE',
    'QTY', 'QUANTITY', 'VALUE', 'TOTAL', 'TAX', 'GST', 'CGST', 'SGST', 'IGST',
    'TDS', 'TCS', 'CESS', 'DISCOUNT', 'FREIGHT', 'ROUND', 'COST', 'VALUATION',
    'ALLOCATION', 'BILL', 'BANK', 'CURRENCY', 'EXCHANGERATE'
];

/**
 * Known Tally tags that are either mapped or explicitly non-financial metadata.
 */
const KNOWN_TALLY_NON_FINANCIAL_TAGS = new Set([
    'OLDAUDITENTRYIDS.LIST', 'OLDAUDITENTRYIDS', 'ALTERID', 'MASTERID', 'GUID', 'REMOTEID',
    'ISUPDATINGTARGETID', 'ISDELETED', 'ISSECURITYONWHENENTERED', 'ASORIGINAL',
    'SORTPOSITION', 'LANGUAGEID', 'LANGUAGENAME.LIST', 'NAME.LIST', 'NAME',
    'USEFORGAINLOSS', 'USEFORCOMPOUND', 'ISCOMMONPARTY', 'PERSISTEDVIEW', 'OBJVIEW',
    'VCHENTRYMODE', 'NUMBERINGSTYLE', 'NUMBERINGMETHOD', 'AUDITED', 'ISSYSTEM',
    'ISFETCHEDONLY', 'TALLYCONTENTUSER.LIST', 'STAT.LIST', 'REMOTECMPINFO.LIST',
    'REMOTECMPNAME', 'REMOTECMPSTATE', 'ALTEREDBY', 'ENTEREDBY', 'PARENT', 'ALIAS',
    'STARTINGFROM', 'EFFECTIVEDATE', 'DATE', 'VCHSTATUSDATE', 'NARRATION', 'REFERENCE',
    'REFERENCEDATE', 'VOUCHERTYPENAME', 'VOUCHERNUMBER', 'PARTYLEDGERNAME',
    'BASICBUYERNAME', 'ISCANCELLED', 'ISOPTIONAL', 'ISDEEMEDPOSITIVE', 'LEDGERNAME',
    'AMOUNT', 'OPENINGBALANCE', 'CLOSINGBALANCE', 'LEDGERCLOSINGVALUES.LIST',
    'ALLLEDGERENTRIES.LIST', 'LEDGERENTRIES.LIST', 'BILLALLOCATIONS.LIST',
    'BANKALLOCATIONS.LIST', 'COSTCENTREALLOCATIONS.LIST', 'CATEGORYALLOCATIONS.LIST',
    'ALLINVENTORYENTRIES.LIST', 'INVENTORYENTRIES.LIST', 'ACCOUNTINGALLOCATIONS.LIST',
    'BATCHALLOCATIONS.LIST', 'ADDRESS.LIST', 'ADDRESS', 'PARTYGSTIN', 'GSTIN',
    'INCOMETAXNUMBER', 'PAN', 'LEDGERPHONE', 'LEDGERMOBILE', 'EMAIL', 'LEDSTATENAME',
    'STATENAME', 'PINCODE', 'GSTDUTYHEAD', 'TAXTYPE', 'BANKDETAILS', 'ACCOUNTNUMBER',
    'IFSCODE', 'IFSC', 'BANKBRANCHNAME', 'BANKNAME', 'ISBILLWISEON', 'ISCOSTCENTRESON',
    'ISSUBLEDGER', 'AFFECTSGROSSPROFIT', 'NETTBALANCES', 'NETBALANCEREPORTING',
    'NATURE', 'ISREVENUE', 'ISADDABLE', 'BASEUNITS', 'ADDITIONALUNITS', 'HSNCODE',
    'GSTRATE', 'OPENINGRATE', 'STANDARDCOST', 'STANDARDPRICE', 'GSTDETAILS.LIST',
    'RATEDETAILS.LIST', 'STATEWISEDETAILS.LIST', 'TAXUNIT', 'CURRENCYNAME',
    'EXPANDEDSYMBOL', 'ORIGINALNAME', 'MAILINGNAME', 'DECIMALSYMBOL', 'DECIMALPLACES',
    'STOCKITEMNAME', 'ACTUALQTY', 'BILLEDQTY', 'RATE', 'GODOWNNAME', 'BATCHNAME',
    'DSPACCNAME', 'DSPDISPNAME', 'DSPACCINFO', 'DSPCLDRAMT', 'DSPCLDRAMTA',
    'DSPCLCRAMT', 'DSPCLCRAMTA', 'BSNAME', 'BSAMT', 'BSSUBAMT', 'BSMAINAMT',
    'PLNAME', 'PLAMT', 'PLSUBAMT', 'PLMAINAMT', 'CATEGORY', 'COSTCENTRENAME',
    'BILLTYPE', 'TRANSFERMODE', 'TRANSACTIONTYPE', 'INSTRUMENTDATE', 'INSTRUMENTNUMBER',
    'UNIQUEREFERENCENUMBER', 'PAYMENTFAVOURING', 'CMPGSTIN', 'PARTYGSTIN'
]);

/**
 * Build a deterministic structural fingerprint for an XML document so custom
 * mapping profiles can automatically match future uploads of the same schema.
 */
export const buildStructureSignature = (scanResult) => {
    const root = scanResult.rootTag || 'UNKNOWN';
    const topPaths = (scanResult.structureSummary || [])
        .filter((s) => s.count >= 1 && s.path.split('/').length <= 4)
        .sort((a, b) => b.count - a.count)
        .slice(0, 10)
        .map((s) => s.path);
    return `${root}::${topPaths.join('|')}`.slice(0, 250);
};

/**
 * Detect candidate repeating record paths and their available child/attribute field paths
 * for unknown / custom accounting XML formats.
 */
export const discoverCandidateCollections = (scanResult) => {
    const paths = scanResult.structureSummary || [];
    const byPath = new Map(paths.map((p) => [p.path, p]));
    const candidates = [];

    for (const entry of paths) {
        const depth = entry.path.split('/').length;
        if (depth < 2 || depth > 6) continue;
        // Candidate collection record has child tags or attributes and appears >= 1 time
        const hasFields = entry.child_tags.length > 0 || entry.attributes.length > 0;
        if (!hasFields) continue;

        // Gather direct fields (child paths + attributes)
        const fields = [];
        for (const attr of entry.attributes) {
            fields.push({ path: `@${attr}`, label: `@${attr}`, samples: [] });
        }
        for (const childTag of entry.child_tags) {
            const childStat = byPath.get(`${entry.path}/${childTag}`);
            fields.push({
                path: childTag,
                label: childTag,
                samples: childStat?.samples || [],
                nested_children: childStat?.child_tags || []
            });
            // Also expose 2nd-level nested scalar fields for convenience
            for (const subTag of (childStat?.child_tags || []).slice(0, 15)) {
                const subStat = byPath.get(`${entry.path}/${childTag}/${subTag}`);
                if (subStat && subStat.samples.length > 0) {
                    fields.push({
                        path: `${childTag}/${subTag}`,
                        label: `${childTag}/${subTag}`,
                        samples: subStat.samples
                    });
                }
            }
        }

        // Heuristic accounting relevance score
        const allNames = [entry.path, ...fields.map((f) => f.path)].join(' ').toUpperCase();
        const accountingScore = ACCOUNTING_TAG_KEYWORDS.reduce(
            (score, kw) => (allNames.includes(kw) ? score + 1 : score),
            0
        );

        if (fields.length > 0) {
            candidates.push({
                record_path: entry.path,
                tag_name: entry.path.split('/').pop(),
                record_count: entry.count,
                accounting_score: accountingScore,
                fields
            });
        }
    }

    return candidates.sort((a, b) => (b.accounting_score - a.accounting_score) || (b.record_count - a.record_count));
};

/**
 * Identify source XML format strictly from structural content (never filename or REPORTNAME alone).
 */
export const detectXmlSourceFormat = (scanResult, { mappingProfile = null, customMapping = null } = {}) => {
    const rootTag = scanResult.rootTag || '';
    const captured = scanResult.capturedByTag || new Map();
    const pairs = scanResult.reportPairs || { trialBalanceRows: [], balanceSheetRows: [], profitLossRows: [] };
    const paths = scanResult.structureSummary || [];
    const pathSet = new Set(paths.map((p) => p.path));

    const hasTallyEnvelope = rootTag === 'ENVELOPE' || pathSet.has('ENVELOPE/BODY') || pathSet.has('ENVELOPE/HEADER');
    const hasTallyMessage = paths.some((p) => p.path.includes('TALLYMESSAGE'));
    const hasTallyObjects =
        (captured.get('GROUP')?.length || 0) > 0 ||
        (captured.get('LEDGER')?.length || 0) > 0 ||
        (captured.get('VOUCHER')?.length || 0) > 0 ||
        (captured.get('STOCKITEM')?.length || 0) > 0 ||
        (captured.get('STOCKGROUP')?.length || 0) > 0 ||
        (captured.get('COSTCENTRE')?.length || 0) > 0 ||
        (captured.get('VOUCHERTYPE')?.length || 0) > 0 ||
        (captured.get('UNIT')?.length || 0) > 0 ||
        (captured.get('GODOWN')?.length || 0) > 0 ||
        (captured.get('CURRENCY')?.length || 0) > 0;
    const hasTallyReports =
        pairs.trialBalanceRows.length > 0 ||
        pairs.balanceSheetRows.length > 0 ||
        pairs.profitLossRows.length > 0;

    // 1. User-supplied or saved custom mapping explicitly provided
    if (customMapping || mappingProfile) {
        const activeMapping = customMapping || mappingProfile.field_mappings;
        return {
            source_format: RECOGNIZED_FORMATS.CUSTOM_MAPPED,
            format_label: mappingProfile ? `Custom Mapping: ${mappingProfile.profile_name}` : 'Custom XML Mapping',
            confidence: 'EXPLICIT_MAPPING',
            is_recognized: true,
            requires_mapping: false,
            signature: buildStructureSignature(scanResult),
            mapping_profile: mappingProfile || null,
            active_mapping: activeMapping,
            candidates: discoverCandidateCollections(scanResult)
        };
    }

    // 2. TectumSME Interchange XML
    if (rootTag === 'TECTUM_INTERCHANGE' || paths.some((p) => p.samples.some((s) => /TectumSME/i.test(s)))) {
        const isTallyEnvelope = hasTallyEnvelope && (hasTallyObjects || hasTallyReports);
        return {
            source_format: isTallyEnvelope ? RECOGNIZED_FORMATS.TECTUM_INTERCHANGE : RECOGNIZED_FORMATS.TECTUM_INTERCHANGE,
            format_label: 'TectumSME Interchange XML',
            confidence: 'HIGH',
            is_recognized: true,
            requires_mapping: false,
            signature: buildStructureSignature(scanResult),
            candidates: []
        };
    }

    // 3. TallyPrime / Tally.ERP 9 / Tally-compatible XML
    if (hasTallyObjects || hasTallyReports || (hasTallyEnvelope && hasTallyMessage)) {
        // Distinguish TallyPrime vs Tally.ERP 9 markers (TallyPrime often emits VCHSTATUSDATE, GSTREGISTRATION, TEMPGSTRATEDETAILS)
        const allPathText = paths.map((p) => p.path).join(' ');
        const isPrimeMarker = allPathText.includes('VCHSTATUSDATE') || allPathText.includes('GSTREGISTRATION') || allPathText.includes('OBJVIEW');
        const isErp9Marker = !isPrimeMarker && (allPathText.includes('PERSISTEDVIEW') || hasTallyMessage);
        const fmt = isPrimeMarker
            ? RECOGNIZED_FORMATS.TALLY_PRIME
            : (isErp9Marker ? RECOGNIZED_FORMATS.TALLY_ERP9 : RECOGNIZED_FORMATS.TALLY_COMPATIBLE);

        return {
            source_format: fmt,
            format_label: fmt === RECOGNIZED_FORMATS.TALLY_PRIME
                ? 'TallyPrime XML'
                : (fmt === RECOGNIZED_FORMATS.TALLY_ERP9 ? 'Tally.ERP 9 / Tally XML' : 'Tally-Compatible XML'),
            confidence: 'HIGH',
            is_recognized: true,
            requires_mapping: false,
            signature: buildStructureSignature(scanResult),
            candidates: []
        };
    }

    // 4. Unknown XML: inspect candidate collections & accounting relevance
    const candidates = discoverCandidateCollections(scanResult);
    const hasAccountingCandidates = candidates.some((c) => c.accounting_score >= 2);
    const hasRelevantRecords = candidates.some((c) => c.accounting_score >= 1 && c.record_count >= 1);

    if (hasAccountingCandidates || hasRelevantRecords) {
        return {
            source_format: RECOGNIZED_FORMATS.UNKNOWN_ACCOUNTING_XML,
            format_label: 'Unrecognized Accounting XML (Custom Mapping Required)',
            confidence: hasAccountingCandidates ? 'MEDIUM' : 'LOW',
            is_recognized: false,
            requires_mapping: true,
            signature: buildStructureSignature(scanResult),
            candidates: candidates.slice(0, 25)
        };
    }

    // 5. Completely unsupported / non-accounting / empty XML
    return {
        source_format: RECOGNIZED_FORMATS.UNSUPPORTED_XML,
        format_label: 'Unsupported XML Format',
        confidence: 'NONE',
        is_recognized: false,
        requires_mapping: false,
        signature: buildStructureSignature(scanResult),
        candidates: []
    };
};

const BOOLEAN_LIKE_RE = /^(yes|no|true|false|0|1|not applicable|none)$/i;
const NUMERIC_MONEY_RE = /^[₹$€£+\-()\s,\d]*\d[\d,.\s]*(?:cr|dr|%)?$/i;

/**
 * Inspect Tally XML nodes dynamically for unmapped fields and classify each into:
 * FINANCIALLY_SIGNIFICANT | ACCOUNTING_CONFIG | OPTIONAL_METADATA | UNSUPPORTED
 */
export const detectUnmappedFinancialFields = (scanResult, sourceFormat) => {
    const paths = scanResult.structureSummary || [];
    const unmapped = [];

    if ([RECOGNIZED_FORMATS.TALLY_PRIME, RECOGNIZED_FORMATS.TALLY_ERP9, RECOGNIZED_FORMATS.TALLY_COMPATIBLE, RECOGNIZED_FORMATS.TECTUM_INTERCHANGE].includes(sourceFormat)) {
        for (const p of paths) {
            const segments = p.path.split('/').filter(Boolean);
            const leaf = segments[segments.length - 1];
            if (!leaf || KNOWN_TALLY_NON_FINANCIAL_TAGS.has(leaf)) continue;
            if (!p.samples || p.samples.length === 0) continue; // empty boilerplate tag

            const samples = p.samples.slice(0, 3).map((s) => String(s ?? '').trim()).filter(Boolean);
            if (samples.length === 0) continue;

            const objectType = segments.find((seg) => TALLY_ENTITY_TAGS.has(seg)) || segments[segments.length - 2] || 'DOCUMENT';
            const upperLeaf = leaf.toUpperCase();
            const hasFinancialKeyword = FINANCIAL_FIELD_KEYWORDS.some((kw) => upperLeaf.includes(kw));
            const allBooleanLike = samples.every((s) => BOOLEAN_LIKE_RE.test(s));
            const hasNumericValue = samples.some((s) => NUMERIC_MONEY_RE.test(s) && !/^(0|1)$/.test(s));
            const looksConfigTag = /(GST|TAX|TDS|TCS|STATE|REGISTRATION|CLASS|UNIT|TYPE|STATUS|APPLICABLE|NATURE|MODE|METHOD)/i.test(upperLeaf);

            let classification = 'UNSUPPORTED';
            let isFinancial = false;
            if (hasFinancialKeyword && hasNumericValue && !allBooleanLike) {
                classification = 'FINANCIALLY_SIGNIFICANT';
                isFinancial = true;
            } else if (allBooleanLike) {
                classification = 'OPTIONAL_METADATA';
            } else if (looksConfigTag || hasFinancialKeyword) {
                classification = 'ACCOUNTING_CONFIG';
            }

            if (hasFinancialKeyword || classification === 'FINANCIALLY_SIGNIFICANT' || classification === 'ACCOUNTING_CONFIG') {
                unmapped.push({
                    xml_path: p.path,
                    tag_name: leaf,
                    object_type: objectType,
                    classification,
                    is_financial: isFinancial,
                    occurrences: p.count,
                    sample_values: samples.slice(0, 2)
                });
            }
        }
    }

    const order = { FINANCIALLY_SIGNIFICANT: 0, ACCOUNTING_CONFIG: 1, UNSUPPORTED: 2, OPTIONAL_METADATA: 3 };
    unmapped.sort((a, b) => (order[a.classification] ?? 9) - (order[b.classification] ?? 9) || b.occurrences - a.occurrences);
    return unmapped;
};

/**
 * Extract structured accounting entities from any custom XML document using a validated field mapping config.
 * Mapping schema supports:
 *   groups: { record_tag, fields: { group_name, parent_name, nature, alias, guid, affects_gross_profit } }
 *   ledgers: { record_tag, fields: { ledger_name, parent_group_name, opening_balance, opening_balance_type, closing_valuation, closing_valuation_date, gstin, pan, guid, alias } }
 *   stock_items: { record_tag, fields: { item_name, category, unit_of_measure, hsn_code, gst_rate, opening_qty, unit_rate, opening_value, guid } }
 *   vouchers: {
 *     record_tag,
 *     date_format,
 *     amount_convention: 'SIGNED_TALLY' | 'POSITIVE_DEBIT' | 'SEPARATE_DR_CR',
 *     fields: { voucher_number, voucher_date, effective_date, voucher_type, narration, reference_number, guid, is_cancelled },
 *     line_record_tag, // optional child repeating tag; if omitted, voucher node itself holds single/debit-credit ledger fields
 *     line_fields: { ledger_name, debit_amount, credit_amount, amount, dr_cr, is_deemed_positive }
 *   }
 */
export const extractWithCustomMapping = (fullTree, mappingConfig = {}) => {
    if (!fullTree || !mappingConfig || typeof mappingConfig !== 'object') {
        throw createXmlError('A valid custom field mapping configuration is required.', 400);
    }

    const collectByTagOrPath = (tagOrPath) => {
        if (!tagOrPath) return [];
        const clean = String(tagOrPath).trim();
        const targetTag = clean.includes('/') ? clean.split('/').pop() : clean;
        const targetUpper = targetTag.toUpperCase();
        const results = [];
        const walk = (node, currPath) => {
            if (!node?.children) return;
            for (const ch of node.children) {
                const tag = (ch.localTag || ch.tag || '').toUpperCase();
                const nextPath = currPath ? `${currPath}/${tag}` : tag;
                if (clean.includes('/')) {
                    if (nextPath.toUpperCase() === clean.toUpperCase() || nextPath.toUpperCase().endsWith(`/${clean.toUpperCase()}`)) {
                        results.push(ch);
                    }
                } else if (tag === targetUpper) {
                    results.push(ch);
                }
                walk(ch, nextPath);
            }
        };
        walk(fullTree, '');
        return results;
    };

    const groups = [];
    const ledgers = [];
    const stockItems = [];
    const vouchers = [];
    const dateFmt = mappingConfig.date_format || null;

    // 1. Groups mapping
    if (mappingConfig.groups?.record_tag) {
        const f = mappingConfig.groups.fields || {};
        const nodes = collectByTagOrPath(mappingConfig.groups.record_tag);
        for (const node of nodes) {
            const groupName = getValueByPath(node, f.group_name || 'NAME');
            if (!groupName) continue;
            const parentName = getValueByPath(node, f.parent_name || 'PARENT') || 'Primary';
            groups.push({
                group_name: groupName,
                alias: getValueByPath(node, f.alias) || null,
                guid: getValueByPath(node, f.guid) || null,
                parent_name: parentName,
                tally_nature_hint: getValueByPath(node, f.nature) || '',
                affects_gross_profit: ['yes', 'true', '1'].includes(getValueByPath(node, f.affects_gross_profit).toLowerCase()),
                is_sub_ledger: false,
                net_balance_reporting: false
            });
        }
    }

    // 2. Ledgers mapping (including optional closing valuation)
    if (mappingConfig.ledgers?.record_tag) {
        const f = mappingConfig.ledgers.fields || {};
        const convention = mappingConfig.ledgers.amount_convention || mappingConfig.amount_convention || 'SEPARATE_DR_CR';
        const defaultNegIsDr = convention === 'SIGNED_TALLY';
        const nodes = collectByTagOrPath(mappingConfig.ledgers.record_tag);
        for (const node of nodes) {
            const ledgerName = getValueByPath(node, f.ledger_name || 'NAME');
            if (!ledgerName) continue;
            const parentGroup = getValueByPath(node, f.parent_group_name || 'PARENT');
            const rawOp = getValueByPath(node, f.opening_balance);
            const rawType = getValueByPath(node, f.opening_balance_type).toUpperCase();
            const isDeemed = rawType === 'DR' || rawType === 'DEBIT' ? true : (rawType === 'CR' || rawType === 'CREDIT' ? false : null);
            const opParsed = parseDecimalAmount(rawOp, isDeemed, defaultNegIsDr);

            const closingValuations = [];
            const rawClVal = getValueByPath(node, f.closing_valuation);
            const rawClDate = getValueByPath(node, f.closing_valuation_date);
            if (rawClVal !== '') {
                const clParsed = parseDecimalAmount(rawClVal, null, defaultNegIsDr);
                const valDate = parseUniversalDate(rawClDate, dateFmt) || null;
                if (!clParsed.isMissing && valDate) {
                    closingValuations.push({
                        valuation_date: valDate,
                        amount: clParsed.amount,
                        balance_type: clParsed.side,
                        valuation_type: 'CLOSING_STOCK'
                    });
                }
            }

            ledgers.push({
                ledger_name: ledgerName,
                alias: getValueByPath(node, f.alias) || null,
                guid: getValueByPath(node, f.guid) || null,
                parent_group_name: parentGroup,
                opening_balance: opParsed.amount,
                opening_balance_type: opParsed.side,
                maintain_bill_by_bill: ['yes', 'true', '1'].includes(getValueByPath(node, f.maintain_bill_by_bill).toLowerCase()),
                is_cost_centres_applicable: false,
                gstin: getValueByPath(node, f.gstin) || null,
                pan: getValueByPath(node, f.pan) || null,
                closing_valuations: closingValuations
            });
        }
    }

    // 3. Stock Items mapping
    if (mappingConfig.stock_items?.record_tag) {
        const f = mappingConfig.stock_items.fields || {};
        const nodes = collectByTagOrPath(mappingConfig.stock_items.record_tag);
        for (const node of nodes) {
            const itemName = getValueByPath(node, f.item_name || 'NAME');
            if (!itemName) continue;
            const rateParsed = parseDecimalAmount(getValueByPath(node, f.unit_rate), null, false);
            const qtyParsed = parseDecimalAmount(getValueByPath(node, f.opening_qty), null, false);
            stockItems.push({
                item_name: itemName,
                guid: getValueByPath(node, f.guid) || null,
                category: getValueByPath(node, f.category) || 'General',
                unit_of_measure: (getValueByPath(node, f.unit_of_measure) || 'PCS').slice(0, 30),
                hsn_code: (getValueByPath(node, f.hsn_code) || '').slice(0, 20),
                gst_rate: Number(getValueByPath(node, f.gst_rate) || 0) || 0,
                unit_rate: rateParsed.amount,
                opening_qty: qtyParsed.amount
            });
        }
    }

    // 4. Vouchers mapping
    if (mappingConfig.vouchers?.record_tag) {
        const vf = mappingConfig.vouchers.fields || {};
        const lf = mappingConfig.vouchers.line_fields || {};
        const lineTag = mappingConfig.vouchers.line_record_tag || null;
        const convention = mappingConfig.vouchers.amount_convention || mappingConfig.amount_convention || 'SEPARATE_DR_CR';
        const defaultNegIsDr = convention === 'SIGNED_TALLY';

        const nodes = collectByTagOrPath(mappingConfig.vouchers.record_tag);
        for (let idx = 0; idx < nodes.length; idx++) {
            const vNode = nodes[idx];
            const vDate = parseUniversalDate(getValueByPath(vNode, vf.voucher_date || 'DATE'), dateFmt);
            const effDate = parseUniversalDate(getValueByPath(vNode, vf.effective_date), dateFmt) || vDate;
            const vTypeRaw = getValueByPath(vNode, vf.voucher_type || 'VOUCHERTYPE') || 'Journal';
            const vNumber = getValueByPath(vNode, vf.voucher_number || 'VOUCHERNUMBER') || `XML-${vDate || 'NODATE'}-${idx + 1}`;
            const narration = getValueByPath(vNode, vf.narration) || null;
            const reference = getValueByPath(vNode, vf.reference_number) || null;
            const guid = getValueByPath(vNode, vf.guid) || null;
            const isCancelled = ['yes', 'true', '1', 'cancelled'].includes(getValueByPath(vNode, vf.is_cancelled).toLowerCase());

            const lineNodes = lineTag
                ? (lineTag.includes('/')
                    ? (() => {
                        const parts = lineTag.split('/').filter(Boolean);
                        let curr = [vNode];
                        for (const p of parts) curr = curr.flatMap((n) => getChildren(n, p));
                        return curr;
                    })()
                    : getChildren(vNode, lineTag))
                : [vNode];

            const lines = [];
            for (const ln of lineNodes) {
                const lName = getValueByPath(ln, lf.ledger_name || 'LEDGERNAME');
                if (!lName) continue;

                const drRaw = getValueByPath(ln, lf.debit_amount);
                const crRaw = getValueByPath(ln, lf.credit_amount);
                const amtRaw = getValueByPath(ln, lf.amount);
                const drCrFlag = getValueByPath(ln, lf.dr_cr).toUpperCase();
                const deemedFlag = getValueByPath(ln, lf.is_deemed_positive).toLowerCase();

                if (drRaw || crRaw) {
                    const drP = parseDecimalAmount(drRaw, true, false);
                    const crP = parseDecimalAmount(crRaw, false, false);
                    if (drP.amount > 0) {
                        lines.push({ ledger_name: lName, debit_amount: drP.amount, credit_amount: 0, bill_allocations: [] });
                    }
                    if (crP.amount > 0) {
                        lines.push({ ledger_name: lName, debit_amount: 0, credit_amount: crP.amount, bill_allocations: [] });
                    }
                } else if (amtRaw) {
                    let isDeemed = null;
                    if (deemedFlag === 'yes' || deemedFlag === 'true' || drCrFlag === 'DR' || drCrFlag === 'DEBIT') isDeemed = true;
                    else if (deemedFlag === 'no' || deemedFlag === 'false' || drCrFlag === 'CR' || drCrFlag === 'CREDIT') isDeemed = false;
                    const p = parseDecimalAmount(amtRaw, isDeemed, defaultNegIsDr);
                    if (p.amount > 0) {
                        lines.push({
                            ledger_name: lName,
                            debit_amount: p.side === 'DR' ? p.amount : 0,
                            credit_amount: p.side === 'CR' ? p.amount : 0,
                            bill_allocations: []
                        });
                    }
                }
            }

            const totalDebit = +(lines.reduce((s, l) => s + l.debit_amount, 0)).toFixed(4);
            const totalCredit = +(lines.reduce((s, l) => s + l.credit_amount, 0)).toFixed(4);

            vouchers.push({
                voucher_type_raw: vTypeRaw,
                voucher_number: vNumber,
                voucher_date: vDate,
                effective_date: effDate,
                narration,
                reference_number: reference,
                guid,
                is_cancelled: isCancelled,
                is_optional: false,
                total_debit: +totalDebit.toFixed(2),
                total_credit: +totalCredit.toFixed(2),
                is_balanced: totalDebit > 0 && Math.abs(totalDebit - totalCredit) < 0.005,
                lines
            });
        }
    }

    return {
        groups,
        ledgers,
        stockItems,
        vouchers
    };
};

export default {
    RECOGNIZED_FORMATS,
    buildStructureSignature,
    discoverCandidateCollections,
    detectXmlSourceFormat,
    detectUnmappedFinancialFields,
    extractWithCustomMapping
};
