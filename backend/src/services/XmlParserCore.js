/**
 * XmlParserCore.js
 * Secure, encoding-aware, namespace-normalized, memory-efficient XML parser
 * with XXE protection, resource limits, malformed XML rejection, and exact decimal/date parsing.
 */

export const XML_SECURITY_LIMITS = {
    MAX_BYTES: 1024 * 1024 * 1024,    // 1 GB max XML payload
    MAX_DEPTH: 128,                   // Max XML nesting depth
    MAX_ELEMENTS: 2_500_000,          // Max elements per file
    MAX_ATTRS_PER_TAG: 100            // Max attributes per element
};

export const createXmlError = (message, statusCode = 400, details = null) => {
    const err = new Error(message);
    err.statusCode = statusCode;
    if (details) err.details = details;
    return err;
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
 * Decode Buffer or String XML safely across UTF-8, UTF-8-BOM, UTF-16LE, UTF-16BE,
 * and ISO-8859-1/Windows-1252 declarations while rejecting binary/corrupt payloads.
 */
export const decodeXmlBuffer = (input, maxBytes = XML_SECURITY_LIMITS.MAX_BYTES) => {
    let text = '';
    let encoding = 'UTF-8';
    let declaredEncoding = null;

    if (Buffer.isBuffer(input)) {
        if (input.length === 0) {
            throw createXmlError('Uploaded XML file is empty.', 400);
        }
        if (input.length > maxBytes) {
            throw createXmlError(`XML file exceeds maximum allowed size of ${Math.round(maxBytes / (1024 * 1024))} MB.`, 413);
        }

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
            // Probe for un-BOM'd UTF-16LE or UTF-16BE
            let oddNulls = 0;
            let evenNulls = 0;
            const probeLen = Math.min(input.length, 256);
            for (let i = 0; i < probeLen; i++) {
                if (input[i] === 0) {
                    if (i % 2 === 1) oddNulls++;
                    else evenNulls++;
                }
            }
            if (probeLen > 10 && oddNulls > probeLen / 4 && evenNulls < oddNulls / 4) {
                encoding = 'UTF-16LE';
                text = input.toString('utf16le');
            } else if (probeLen > 10 && evenNulls > probeLen / 4 && oddNulls < evenNulls / 4) {
                encoding = 'UTF-16BE';
                const swapped = Buffer.allocUnsafe(input.length);
                for (let i = 0; i + 1 < input.length; i += 2) {
                    swapped[i] = input[i + 1];
                    swapped[i + 1] = input[i];
                }
                text = swapped.toString('utf16le');
            } else {
                // Check XML declaration encoding hint on ASCII-compatible header
                const asciiHead = input.subarray(0, Math.min(input.length, 256)).toString('latin1');
                const declMatch = asciiHead.match(/<\?xml[^>]*encoding\s*=\s*["']([^"']+)["']/i);
                declaredEncoding = declMatch ? declMatch[1].trim().toUpperCase() : null;

                if (declaredEncoding && (declaredEncoding === 'ISO-8859-1' || declaredEncoding === 'LATIN1' || declaredEncoding === 'WINDOWS-1252')) {
                    encoding = declaredEncoding;
                    text = input.toString('latin1');
                } else {
                    encoding = 'UTF-8';
                    text = input.toString('utf8');
                }
            }
        }
    } else {
        text = String(input || '');
        if (Buffer.byteLength(text, 'utf8') > maxBytes) {
            throw createXmlError(`XML payload exceeds maximum allowed size of ${Math.round(maxBytes / (1024 * 1024))} MB.`, 413);
        }
    }

    // Check XML declaration encoding on decoded text
    const declMatch = text.slice(0, 300).match(/<\?xml[^>]*encoding\s*=\s*["']([^"']+)["']/i);
    if (declMatch) {
        declaredEncoding = declMatch[1].trim().toUpperCase();
        // Validate encoding compatibility if UTF-8 bytes had massive replacement errors
        if (encoding === 'UTF-8' && text.slice(0, 2000).includes('\uFFFD')) {
            const badCount = (text.slice(0, 4000).match(/\uFFFD/g) || []).length;
            if (badCount > 10) {
                throw createXmlError(
                    `Invalid character encoding detected. File appears corrupted or incompatible with declared encoding (${declaredEncoding}).`,
                    400
                );
            }
        }
    }

    // Reject binary / non-text payloads with many replacement chars
    if (text.slice(0, 4000).includes('\uFFFD')) {
        const badCount = (text.slice(0, 4000).match(/\uFFFD/g) || []).length;
        if (badCount > 25) {
            throw createXmlError('Invalid XML encoding: binary or corrupted character stream detected.', 400);
        }
    }

    // Strip Tally's control character &#4; / \u0004 (used before "Primary") & NULL bytes without altering valid financial characters
    const sanitized = text
        .replace(/\u0000/g, '')
        .replace(/&#0*4;|&#x0*4;/gi, '')
        .replace(/\u0004/g, '')
        .trim();

    if (!sanitized) {
        throw createXmlError('XML document is empty after decoding.', 400);
    }

    return { text: sanitized, encoding, declaredEncoding };
};

export const decodeXmlEntities = (str = '') => {
    if (!str || typeof str !== 'string') return '';
    if (!str.includes('&')) return str;
    return str
        .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => {
            const cp = parseInt(hex, 16);
            if (!Number.isFinite(cp) || cp === 0 || cp === 4 || cp > 0x10ffff) return '';
            try { return String.fromCodePoint(cp); } catch { return ''; }
        })
        .replace(/&#(\d+);/g, (_, dec) => {
            const cp = parseInt(dec, 10);
            if (!Number.isFinite(cp) || cp === 0 || cp === 4 || cp > 0x10ffff) return '';
            try { return String.fromCodePoint(cp); } catch { return ''; }
        })
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&apos;/g, "'")
        .replace(/&amp;/g, '&');
};

export const escapeXml = (val = '') =>
    String(val ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&apos;');

const stripNsPrefix = (name = '') => {
    const colon = name.indexOf(':');
    return colon === -1 ? name : name.slice(colon + 1);
};

const parseAttributesSecure = (attrStr, maxAttrs = XML_SECURITY_LIMITS.MAX_ATTRS_PER_TAG) => {
    const attrs = {};
    if (!attrStr) return attrs;
    const attrRegex = /([A-Za-z_][\w.:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
    let match;
    let count = 0;
    while ((match = attrRegex.exec(attrStr)) !== null) {
        count++;
        if (count > maxAttrs) {
            throw createXmlError(`XML element exceeds maximum attribute limit (${maxAttrs}).`, 400);
        }
        const rawKey = match[1].toUpperCase();
        const localKey = stripNsPrefix(rawKey);
        const val = decodeXmlEntities(match[2] ?? match[3] ?? '').trim();
        attrs[rawKey] = val;
        if (localKey !== rawKey && attrs[localKey] === undefined) {
            attrs[localKey] = val;
        }
    }
    return attrs;
};

/**
 * Validate DTD/XXE safety on `<!...>` declarations.
 */
const validateBangConstruct = (cleaned, lt) => {
    // Reject <!ENTITY, <!ELEMENT, <!ATTLIST, <!NOTATION (XXE & Billion Laughs defense)
    const upperHead = cleaned.slice(lt, lt + 24).toUpperCase();
    if (/^<!(?:ENTITY|ELEMENT|ATTLIST|NOTATION)\b/.test(upperHead)) {
        throw createXmlError('XML DTD entity/schema declarations (XXE) are prohibited for security reasons.', 400);
    }
    if (/^<!DOCTYPE\b/.test(upperHead)) {
        const endGt = cleaned.indexOf('>', lt + 9);
        if (endGt === -1) {
            throw createXmlError('Malformed XML: unclosed <!DOCTYPE> declaration.', 400);
        }
        const doctypeBody = cleaned.slice(lt, endGt + 1);
        if (/\b(?:SYSTEM|PUBLIC)\b/i.test(doctypeBody) || doctypeBody.includes('[') || /<!ENTITY/i.test(doctypeBody)) {
            throw createXmlError('External DTD / DOCTYPE subsets (XXE) are prohibited for security reasons.', 400);
        }
        return endGt + 1;
    }
    const endBang = cleaned.indexOf('>', lt + 2);
    if (endBang === -1) {
        throw createXmlError('Malformed XML: unclosed <! declaration.', 400);
    }
    return endBang + 1;
};

/**
 * Single-pass secure XML scanner & selective subtree builder.
 * - Validates full XML structure (XXE, depth limits, element limits, single root, matched tags).
 * - Only builds full child node subtrees inside `captureTags` (or full tree if `captureTags` is null),
 *   making 35MB+ Tally XML parsing fast and memory-efficient.
 * - Collects structure metadata (root tag, namespaces, tag paths, attributes, sample values).
 */
export const scanXmlDocument = (xmlTextOrBuffer, options = {}) => {
    const {
        captureTags = null,        // Set<string> of uppercase local tag names to retain full subtrees for, or null for full tree
        captureAdjacentPairs = false, // Capture report pairs like DSPACCNAME+DSPACCINFO, BSNAME+BSAMT, PLNAME+PLAMT
        collectStructure = true,
        maxDepth = XML_SECURITY_LIMITS.MAX_DEPTH,
        maxElements = XML_SECURITY_LIMITS.MAX_ELEMENTS,
        onCapturedNode = null      // Optional streaming callback(localTag, node, path)
    } = options;

    const { text: cleaned, encoding, declaredEncoding } = decodeXmlBuffer(xmlTextOrBuffer);
    if (!cleaned.includes('<')) {
        throw createXmlError('Invalid XML file: no XML markup tags found.', 400);
    }

    const len = cleaned.length;
    let i = 0;
    let elementCount = 0;
    let rootTag = null;
    let rootCount = 0;
    const namespaces = {};

    // Stack items: { tag, localTag, attrs, text, children, capturing, depth, path }
    const rootWrapper = { tag: '__ROOT__', localTag: '__ROOT__', attrs: {}, children: [], text: '', capturing: captureTags === null, path: '' };
    const stack = [rootWrapper];

    // Structure fingerprint & path histogram (for universal format detection & custom mapping UI)
    const pathStats = new Map(); // path -> { count, attrs: Set, children: Set, samples: [] }
    const capturedByTag = new Map();
    const reportPairs = {
        trialBalanceRows: [],
        balanceSheetRows: [],
        profitLossRows: []
    };
    let pendingPair = null; // { kind: 'TB'|'BS'|'PL', nameNode }
    const STAT_CAP = 1500;
    const ATTR_NAME_RE = /^[A-Z_][\w.:-]*$/;
    const SPACE_RE = /\s/;

    const recordPathStat = (pathStr, attrs, textVal, childLocalTag = null, hasAttrs = false) => {
        if (!collectStructure) return;
        let stat = pathStats.get(pathStr);
        if (!stat) {
            if (pathStats.size > STAT_CAP) return; // cap metadata footprint on pathological XML
            stat = { count: 0, attrs: new Set(), childTags: new Set(), samples: [] };
            pathStats.set(pathStr, stat);
        }
        if (childLocalTag) {
            stat.childTags.add(childLocalTag);
            return;
        }
        stat.count++;
        if (hasAttrs && stat.attrs.size < 30) {
            for (const k of Object.keys(attrs)) {
                if (!k.includes(':') && stat.attrs.size < 30) stat.attrs.add(k);
            }
        }
        if (textVal && stat.samples.length < 3) {
            const trimmed = textVal.trim();
            if (trimmed && trimmed.length <= 120) {
                stat.samples.push(trimmed);
            }
        }
    };

    const PAIR_FIRST_TAGS = new Set(['DSPACCNAME', 'BSNAME', 'PLNAME']);
    const PAIR_SECOND_TAGS = new Set(['DSPACCINFO', 'BSAMT', 'PLAMT']);

    let captureDepth = 0;

    while (i < len) {
        const lt = cleaned.indexOf('<', i);
        if (lt === -1) {
            const tail = cleaned.slice(i).trim();
            if (tail) {
                if (stack.length === 1) {
                    throw createXmlError('Malformed XML: unexpected trailing text outside root element.', 400);
                }
                stack[stack.length - 1].text += decodeXmlEntities(tail);
            }
            break;
        }

        if (lt > i) {
            const rawChunk = cleaned.slice(i, lt);
            if (stack.length === 1) {
                if (rawChunk.trim()) {
                    throw createXmlError('Malformed XML: unexpected character data outside root element.', 400);
                }
            } else {
                const topNode = stack[stack.length - 1];
                if (captureDepth > 0 || topNode.capturing) {
                    const decoded = rawChunk.includes('&') ? decodeXmlEntities(rawChunk) : rawChunk;
                    if (decoded) topNode.text += decoded;
                } else if (collectStructure && rawChunk.trim()) {
                    const existingStat = pathStats.get(topNode.path);
                    if (!existingStat || existingStat.samples.length < 3) {
                        const decoded = rawChunk.includes('&') ? decodeXmlEntities(rawChunk) : rawChunk;
                        if (decoded) topNode.text += decoded;
                    }
                }
            }
        }

        // Processing Instruction <?...?>
        if (cleaned.startsWith('<?', lt)) {
            const endPi = cleaned.indexOf('?>', lt + 2);
            if (endPi === -1) {
                throw createXmlError('Malformed XML: unclosed processing instruction <?.', 400);
            }
            i = endPi + 2;
            continue;
        }

        // Comment <!--...-->
        if (cleaned.startsWith('<!--', lt)) {
            const endComment = cleaned.indexOf('-->', lt + 4);
            if (endComment === -1) {
                throw createXmlError('Malformed XML: unclosed XML comment <!--.', 400);
            }
            i = endComment + 3;
            continue;
        }

        // CDATA <![CDATA[...]]>
        if (cleaned.startsWith('<![CDATA[', lt)) {
            const endCdata = cleaned.indexOf(']]>', lt + 9);
            if (endCdata === -1) {
                throw createXmlError('Malformed XML: unclosed <![CDATA[ section.', 400);
            }
            if (stack.length > 1) {
                stack[stack.length - 1].text += cleaned.slice(lt + 9, endCdata);
            }
            i = endCdata + 3;
            continue;
        }

        // DOCTYPE / ENTITY / Bang construct
        if (cleaned.startsWith('<!', lt)) {
            i = validateBangConstruct(cleaned, lt);
            continue;
        }

        const gt = cleaned.indexOf('>', lt + 1);
        if (gt === -1) {
            throw createXmlError('Malformed XML: unclosed "<" tag delimiter.', 400);
        }

        const tagInner = cleaned.slice(lt + 1, gt).trim();
        i = gt + 1;

        if (!tagInner) {
            throw createXmlError('Malformed XML: empty "<>" tag encountered.', 400);
        }

        // Closing tag </...>
        if (tagInner.startsWith('/')) {
            const rawClose = tagInner.slice(1).trim().toUpperCase();
            const closeLocal = stripNsPrefix(rawClose);
            const top = stack[stack.length - 1];
            if (stack.length <= 1 || (top.tag !== rawClose && top.localTag !== closeLocal)) {
                throw createXmlError(
                    `Malformed XML: unexpected closing tag </${rawClose}>${stack.length > 1 ? ` while <${top.tag}> is open` : ''}.`,
                    400
                );
            }

            const closedNode = stack.pop();
            const parentNode = stack[stack.length - 1];
            const pathAfterPop = parentNode.path;
            const fullNodePath = closedNode.path;

            if (collectStructure) {
                recordPathStat(fullNodePath, closedNode.attrs, closedNode.text, null, closedNode.hasAttrs);
                if (pathAfterPop) recordPathStat(pathAfterPop, null, '', closedNode.localTag, false);
            }

            if (closedNode.startedCapture) {
                captureDepth--;
                const cleanNode = {
                    tag: closedNode.localTag,
                    rawTag: closedNode.tag,
                    attrs: closedNode.attrs,
                    children: closedNode.children,
                    text: closedNode.text
                };
                if (onCapturedNode) {
                    onCapturedNode(closedNode.localTag, cleanNode, fullNodePath);
                } else {
                    if (!capturedByTag.has(closedNode.localTag)) capturedByTag.set(closedNode.localTag, []);
                    capturedByTag.get(closedNode.localTag).push(cleanNode);
                }

                if (captureAdjacentPairs) {
                    if (PAIR_FIRST_TAGS.has(closedNode.localTag)) {
                        pendingPair = { tag: closedNode.localTag, node: cleanNode };
                    } else if (PAIR_SECOND_TAGS.has(closedNode.localTag) && pendingPair) {
                        if (pendingPair.tag === 'DSPACCNAME' && closedNode.localTag === 'DSPACCINFO') {
                            reportPairs.trialBalanceRows.push([pendingPair.node, cleanNode]);
                        } else if (pendingPair.tag === 'BSNAME' && closedNode.localTag === 'BSAMT') {
                            reportPairs.balanceSheetRows.push([pendingPair.node, cleanNode]);
                        } else if (pendingPair.tag === 'PLNAME' && closedNode.localTag === 'PLAMT') {
                            reportPairs.profitLossRows.push([pendingPair.node, cleanNode]);
                        }
                        pendingPair = null;
                    } else {
                        pendingPair = null;
                    }
                }
            } else if (captureTags === null && stack.length > 0) {
                // Full tree mode
                parentNode.children.push({
                    tag: closedNode.localTag,
                    rawTag: closedNode.tag,
                    attrs: closedNode.attrs,
                    children: closedNode.children,
                    text: closedNode.text
                });
            }
            continue;
        }

        // Opening or self-closing tag
        const selfClosing = tagInner.endsWith('/');
        const body = selfClosing ? tagInner.slice(0, -1).trim() : tagInner;
        const spaceIdx = body.search(SPACE_RE);
        const rawTag = (spaceIdx === -1 ? body : body.slice(0, spaceIdx)).toUpperCase();
        if (!ATTR_NAME_RE.test(rawTag)) {
            throw createXmlError(`Malformed XML: invalid element name "${rawTag}".`, 400);
        }

        elementCount++;
        if (elementCount > maxElements) {
            throw createXmlError(`XML exceeds maximum element limit (${maxElements}).`, 400);
        }

        const localTag = stripNsPrefix(rawTag);
        const attrPart = spaceIdx === -1 ? '' : body.slice(spaceIdx + 1);
        const hasAttrs = Boolean(attrPart);
        const attrs = hasAttrs ? parseAttributesSecure(attrPart) : {};

        // Extract namespace declarations only when attributes exist
        if (hasAttrs && (attrPart.includes('xmlns') || attrPart.includes('XMLNS'))) {
            for (const [ak, av] of Object.entries(attrs)) {
                if (ak === 'XMLNS') namespaces['default'] = av;
                else if (ak.startsWith('XMLNS:')) namespaces[ak.slice(6)] = av;
            }
        }

        if (stack.length === 1) {
            rootCount++;
            if (rootCount > 1) {
                throw createXmlError('Malformed XML: multiple root elements are not allowed.', 400);
            }
            rootTag = localTag;
        }

        const depth = stack.length;
        if (depth > maxDepth) {
            throw createXmlError(`XML nesting depth exceeds maximum limit (${maxDepth}).`, 400);
        }

        const parentNode = stack[stack.length - 1];
        const nodePath = parentNode.path ? `${parentNode.path}/${localTag}` : localTag;

        const isPairCaptureTag = captureAdjacentPairs && (PAIR_FIRST_TAGS.has(localTag) || PAIR_SECOND_TAGS.has(localTag));
        const shouldStartCapture = captureTags !== null && captureDepth === 0 && (captureTags.has(localTag) || isPairCaptureTag);

        if (selfClosing) {
            if (collectStructure) {
                recordPathStat(nodePath, attrs, '', null, hasAttrs);
                if (parentNode.path) recordPathStat(parentNode.path, null, '', localTag, false);
            }

            if (captureDepth > 0 || captureTags === null) {
                parentNode.children.push({
                    tag: localTag,
                    rawTag,
                    attrs,
                    children: [],
                    text: ''
                });
            } else if (shouldStartCapture) {
                const cleanNode = { tag: localTag, rawTag, attrs, children: [], text: '' };
                if (onCapturedNode) onCapturedNode(localTag, cleanNode, nodePath);
                else {
                    if (!capturedByTag.has(localTag)) capturedByTag.set(localTag, []);
                    capturedByTag.get(localTag).push(cleanNode);
                }
            }
        } else {
            const node = {
                tag: rawTag,
                localTag,
                attrs,
                hasAttrs,
                children: [],
                text: '',
                capturing: captureTags === null || captureDepth > 0 || shouldStartCapture,
                startedCapture: shouldStartCapture,
                path: nodePath
            };
            if (captureDepth > 0) {
                parentNode.children.push(node);
            }
            if (shouldStartCapture) captureDepth++;
            stack.push(node);
        }
    }

    if (stack.length > 1) {
        const unclosed = stack[stack.length - 1];
        throw createXmlError(`Malformed XML: unclosed element <${unclosed.tag}> reached end of document.`, 400);
    }
    if (!rootTag) {
        throw createXmlError('Invalid XML document: missing root element.', 400);
    }

    // Normalize pathStats for easy inspection
    const structureSummary = Array.from(pathStats.entries()).map(([path, st]) => ({
        path,
        count: st.count,
        attributes: Array.from(st.attrs),
        child_tags: Array.from(st.childTags),
        samples: st.samples
    }));

    return {
        encoding,
        declaredEncoding,
        rootTag,
        namespaces,
        elementCount,
        tree: captureTags === null ? rootWrapper : null,
        capturedByTag,
        reportPairs,
        structureSummary
    };
};

/**
 * Backward-compatible DOM tree parser with full XXE, depth, and malformedness security.
 */
export const parseXmlToTree = (xmlTextOrBuffer) => {
    const scan = scanXmlDocument(xmlTextOrBuffer, {
        captureTags: null,
        collectStructure: false
    });
    return scan.tree;
};

/**
 * Node navigation helpers (namespace-normalized)
 */
export const getChildren = (node, tagName = null) => {
    if (!node?.children) return [];
    if (!tagName) return node.children;
    const upper = stripNsPrefix(tagName.toUpperCase());
    return node.children.filter((c) => (c.localTag || c.tag) === upper);
};

export const findNodes = (node, tagName, out = []) => {
    if (!node?.children) return out;
    const upper = stripNsPrefix(tagName.toUpperCase());
    for (const child of node.children) {
        if ((child.localTag || child.tag) === upper) out.push(child);
        findNodes(child, upper, out);
    }
    return out;
};

export const getChildText = (node, ...candidateTags) => {
    if (!node) return '';
    for (const tag of candidateTags) {
        if (!tag) continue;
        if (tag.startsWith('@')) {
            const attrKey = stripNsPrefix(tag.slice(1).toUpperCase());
            const v = node.attrs?.[attrKey];
            if (v !== undefined && String(v).trim() !== '') return String(v).trim();
            continue;
        }
        const parts = tag.split('.');
        let curr = node;
        let ok = true;
        for (let idx = 0; idx < parts.length; idx++) {
            const part = parts[idx];
            if (part.startsWith('@')) {
                const attrKey = stripNsPrefix(part.slice(1).toUpperCase());
                const v = curr?.attrs?.[attrKey];
                return v !== undefined ? String(v).trim() : '';
            }
            const match = getChildren(curr, part)[0];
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

/**
 * Extract value from a node using a flexible path spec:
 * e.g. "NAME", "@NAME", "LANGUAGENAME.LIST/NAME.LIST/NAME", "LANGUAGENAME.LIST.NAME.LIST.NAME", or "." for self text.
 */
export const getValueByPath = (node, pathSpec) => {
    if (!node || !pathSpec) return '';
    const spec = String(pathSpec).trim();
    if (!spec) return '';
    if (spec === '.') return String(node.text || '').trim();
    if (spec.startsWith('@')) {
        const attrKey = stripNsPrefix(spec.slice(1).toUpperCase());
        return String(node.attrs?.[attrKey] ?? '').trim();
    }
    const separator = spec.includes('/') ? '/' : '.';
    const parts = spec.split(separator).filter(Boolean);
    let curr = node;
    for (let idx = 0; idx < parts.length; idx++) {
        const part = parts[idx];
        if (part.startsWith('@')) {
            const attrKey = stripNsPrefix(part.slice(1).toUpperCase());
            return String(curr?.attrs?.[attrKey] ?? '').trim();
        }
        const match = getChildren(curr, part)[0];
        if (!match) return '';
        curr = match;
    }
    return String(curr?.text || '').trim();
};

/**
 * Validate calendar date and return canonical YYYY-MM-DD without timezone drift.
 */
const isValidYmd = (yearStr, monthStr, dayStr) => {
    const y = Number(yearStr);
    const m = Number(monthStr);
    const d = Number(dayStr);
    if (!Number.isInteger(y) || !Number.isInteger(m) || !Number.isInteger(d)) return false;
    if (y < 1900 || y > 2199 || m < 1 || m > 12 || d < 1 || d > 31) return false;
    const dt = new Date(Date.UTC(y, m - 1, d));
    return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
};

export const parseUniversalDate = (raw, preferredFormat = null) => {
    const val = String(raw || '').trim();
    if (!val) return null;

    // 1. YYYYMMDD (Tally standard e.g. 20250331)
    if (/^\d{8}$/.test(val)) {
        const y = val.slice(0, 4);
        const m = val.slice(4, 6);
        const d = val.slice(6, 8);
        return isValidYmd(y, m, d) ? `${y}-${m}-${d}` : null;
    }
    // 2. YYYY-MM-DD or YYYY/MM/DD (with optional ISO time)
    const ymdMatch = val.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[T\s].*)?$/);
    if (ymdMatch) {
        const y = ymdMatch[1];
        const m = ymdMatch[2].padStart(2, '0');
        const d = ymdMatch[3].padStart(2, '0');
        return isValidYmd(y, m, d) ? `${y}-${m}-${d}` : null;
    }
    // 3. DD-MMM-YYYY or D-MMM-YY
    const mmmMatch = val.match(/^(\d{1,2})[-/\s]([A-Za-z]{3,9})[-/\s](\d{2,4})$/);
    if (mmmMatch) {
        const day = mmmMatch[1].padStart(2, '0');
        const mon = MONTHS_MAP[mmmMatch[2].toLowerCase()];
        let yr = mmmMatch[3];
        if (yr.length === 2) yr = Number(yr) >= 70 ? `19${yr}` : `20${yr}`;
        if (mon && isValidYmd(yr, mon, day)) return `${yr}-${mon}-${day}`;
        return null;
    }
    // 4. DD/MM/YYYY, DD-MM-YYYY or MM/DD/YYYY
    const dmyMatch = val.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/);
    if (dmyMatch) {
        const p1 = dmyMatch[1].padStart(2, '0');
        const p2 = dmyMatch[2].padStart(2, '0');
        const y = dmyMatch[3];
        if (preferredFormat === 'MM/DD/YYYY' || Number(p2) > 12) {
            return isValidYmd(y, p1, p2) ? `${y}-${p1}-${p2}` : null;
        }
        return isValidYmd(y, p2, p1) ? `${y}-${p2}-${p1}` : null;
    }
    return null;
};

/**
 * Exact 4-decimal scaled amount parser preserving precision (no IEEE-754 drift).
 * Distinguishes blank/missing vs explicit zero vs positive vs negative.
 */
export const parseDecimalAmount = (raw, isDeemedPositive = null, defaultNegativeIsDebit = true) => {
    const str = String(raw ?? '').trim();
    if (!str) {
        return {
            amount: 0,
            amount4: 0,
            side: defaultNegativeIsDebit ? 'DR' : 'CR',
            signedDebit: 0,
            signedDebit4: 0,
            isMissing: true,
            isExplicitZero: false
        };
    }

    const upper = str.toUpperCase();
    const hasDrSuffix = /\bDR\.?\b/.test(upper);
    const hasCrSuffix = /\bCR\.?\b/.test(upper);
    const isParenNeg = /^\(.*\)$/.test(str);

    // Remove currency symbols/codes (₹, $, €, £, INR, USD) and DR/CR indicators before stripping whitespace
    const cleanNumStr = str
        .replace(/\b(INR|USD|EUR|GBP|RS\.?|DR\.?|CR\.?)\b/gi, ' ')
        .replace(/(INR|USD|EUR|GBP|RS\.?|DR\.?|CR\.?)$/gi, '')
        .replace(/^(INR|USD|EUR|GBP|RS\.?)/gi, '')
        .replace(/[₹$€£,\s]/g, '')
        .replace(/[()]/g, '');

    if (!/^[+-]?\d+(?:\.\d+)?$/.test(cleanNumStr)) {
        return {
            amount: 0,
            amount4: 0,
            side: 'DR',
            signedDebit: 0,
            signedDebit4: 0,
            isMissing: true,
            isExplicitZero: false,
            parseError: `Invalid numeric amount "${str}"`
        };
    }

    const isNegative = isParenNeg || cleanNumStr.startsWith('-');
    const unsigned = cleanNumStr.replace(/^[+-]/, '');
    const [intPart, fracPart = ''] = unsigned.split('.');
    const paddedFrac = (fracPart + '0000').slice(0, 4);
    const roundDigit = fracPart.length > 4 ? Number(fracPart[4]) : 0;

    let scaled4 = BigInt(intPart) * 10000n + BigInt(paddedFrac);
    if (roundDigit >= 5) scaled4 += 1n;

    if (scaled4 === 0n) {
        let zeroSide = defaultNegativeIsDebit ? 'DR' : 'CR';
        if (hasDrSuffix) zeroSide = 'DR';
        else if (hasCrSuffix) zeroSide = 'CR';
        else if (isDeemedPositive === true || String(isDeemedPositive).toLowerCase() === 'yes') zeroSide = 'DR';
        else if (isDeemedPositive === false || String(isDeemedPositive).toLowerCase() === 'no') zeroSide = 'CR';
        return {
            amount: 0,
            amount4: 0,
            side: zeroSide,
            signedDebit: 0,
            signedDebit4: 0,
            isMissing: false,
            isExplicitZero: true
        };
    }

    let side;
    if (hasDrSuffix) {
        side = 'DR';
    } else if (hasCrSuffix) {
        side = 'CR';
    } else if (isDeemedPositive === true || String(isDeemedPositive).toLowerCase() === 'yes') {
        side = 'DR';
    } else if (isDeemedPositive === false || String(isDeemedPositive).toLowerCase() === 'no') {
        side = 'CR';
    } else if (isNegative) {
        side = defaultNegativeIsDebit ? 'DR' : 'CR';
    } else {
        side = defaultNegativeIsDebit ? 'CR' : 'DR';
    }

    const amount4 = Number(scaled4) / 10000;
    const amount2 = Math.round(Number(scaled4 / 10n)) / 1000;
    const amountRounded2 = +amount4.toFixed(2);
    const signed4 = side === 'DR' ? amount4 : -amount4;

    return {
        amount: +amount4.toFixed(4) === amountRounded2 ? amountRounded2 : amount4,
        amount2: +amount2.toFixed(2),
        amount4,
        side,
        signedDebit: side === 'DR' ? amount4 : -amount4,
        signedDebit4: signed4,
        isMissing: false,
        isExplicitZero: false
    };
};

export default {
    XML_SECURITY_LIMITS,
    createXmlError,
    decodeXmlBuffer,
    decodeXmlEntities,
    escapeXml,
    scanXmlDocument,
    parseXmlToTree,
    getChildren,
    findNodes,
    getChildText,
    getValueByPath,
    parseUniversalDate,
    parseDecimalAmount
};
