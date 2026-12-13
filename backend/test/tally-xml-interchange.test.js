import test from 'node:test';
import assert from 'node:assert/strict';
import pool from '../src/config/database.js';
import { initAccountingSchema, seedStandardAccountingMasters } from '../src/config/accounting_schema.js';
import {
    decodeTallyXmlBuffer,
    parseTallyDate,
    parseTallyAmount,
    getTallyImportSchemaInfo,
    previewTallyXmlImport,
    executeTallyXmlImport,
    exportTallyXml
} from '../src/services/TallyXmlService.js';

const withIsolatedTransaction = async (runFn) => {
    const client = await pool.connect();
    const origConnect = pool.connect.bind(pool);
    const origQuery = pool.query.bind(pool);

    await client.query('BEGIN');
    pool.connect = async () => ({
        query: (...args) => client.query(...args),
        release: () => {}
    });
    pool.query = (...args) => client.query(...args);

    const origClientQuery = client.query.bind(client);
    let savepointIdx = 0;
    client.query = async (sql, params) => {
        if (typeof sql === 'string') {
            const cmd = sql.trim().toUpperCase();
            if (cmd === 'BEGIN') return origClientQuery(`SAVEPOINT sp_t_${++savepointIdx}`);
            if (cmd === 'COMMIT') return origClientQuery(`RELEASE SAVEPOINT sp_t_${savepointIdx--}`);
            if (cmd === 'ROLLBACK') {
                if (savepointIdx > 0) return origClientQuery(`ROLLBACK TO SAVEPOINT sp_t_${savepointIdx--}`);
                return { rows: [] };
            }
        }
        return origClientQuery(sql, params);
    };

    try {
        return await runFn(client);
    } finally {
        pool.connect = origConnect;
        pool.query = origQuery;
        await origClientQuery('ROLLBACK');
        client.release();
    }
};

test('Tally XML Interchange: UTF-16LE decode, March period filter, dry-run preview, execute import & export', async () => {
    await initAccountingSchema(pool);

    try {
        await withIsolatedTransaction(async (client) => {
            const suffix = Date.now();
            const compRes = await client.query(
                `INSERT INTO companies (company_name, company_code, phone_number, email_id, company_type)
                 VALUES ($1, $2, '9999912345', $3, 'both') RETURNING company_id`,
                [`XML Test Co ${suffix}`, `XML${String(suffix).slice(-6)}`, `xml_${suffix}@example.com`]
            );
            const companyId = compRes.rows[0].company_id;
            await client.query(
                `INSERT INTO branches (company_id, branch_name, branch_code, address, phone_number, email_id)
                 VALUES ($1, 'Head Office', $2, 'Test St', '9999912345', $3)`,
                [companyId, `XMLHQ${String(suffix).slice(-4)}`, `xml_${suffix}@example.com`]
            );
            await seedStandardAccountingMasters(client, companyId);

            // 1. Live schema inspection check
            const schema = await getTallyImportSchemaInfo(client, companyId);
            assert.equal(schema.modules.length, 5);
            const masterMod = schema.modules.find((m) => m.module_type === 'MASTER_DATA');
            assert.ok(masterMod.tables.some((t) => t.table_name === 'account_groups' && t.columns.length > 5));
            assert.ok(schema.row_counts.account_groups >= 28);

            // 2. Real Tally UTF-16LE XML with &#4; Primary, custom nested group, ledgers, stock item, and Feb + March vouchers
            const sampleTallyXml = `<?xml version="1.0" encoding="UTF-16"?>
<ENVELOPE>
  <HEADER><TALLYREQUEST>Import Data</TALLYREQUEST></HEADER>
  <BODY>
    <IMPORTDATA>
      <REQUESTDESC>
        <REPORTNAME>All Masters</REPORTNAME>
        <STATICVARIABLES>
          <SVCURRENTCOMPANY>XML Test Co</SVCURRENTCOMPANY>
          <SVFROMDATE>20260401</SVFROMDATE>
          <SVTODATE>20270331</SVTODATE>
        </STATICVARIABLES>
      </REQUESTDESC>
      <REQUESTDATA>
        <TALLYMESSAGE>
          <GROUP NAME="West Zone Customers" ACTION="Create">
            <NAME>West Zone Customers</NAME>
            <PARENT>Sundry Debtors</PARENT>
          </GROUP>
        </TALLYMESSAGE>
        <TALLYMESSAGE>
          <GROUP NAME="Mumbai Retailers" ACTION="Create">
            <NAME>Mumbai Retailers</NAME>
            <PARENT>West Zone Customers</PARENT>
          </GROUP>
        </TALLYMESSAGE>
        <TALLYMESSAGE>
          <GROUP NAME="&#4; Primary" ACTION="Create">
            <NAME>&#4; Primary</NAME>
          </GROUP>
        </TALLYMESSAGE>
        <TALLYMESSAGE>
          <LEDGER NAME="Sharma Hardware Pvt Ltd" ACTION="Create">
            <NAME>Sharma Hardware Pvt Ltd</NAME>
            <PARENT>Mumbai Retailers</PARENT>
            <ISBILLWISEON>Yes</ISBILLWISEON>
            <PARTYGSTIN>27AABCS1429B1Z5</PARTYGSTIN>
            <OPENINGBALANCE>-15000.00</OPENINGBALANCE>
          </LEDGER>
        </TALLYMESSAGE>
        <TALLYMESSAGE>
          <LEDGER NAME="Industrial Bolts 12mm" ACTION="Create">
            <NAME>Industrial Bolts 12mm</NAME>
            <PARENT>Sales Accounts</PARENT>
            <OPENINGBALANCE>0</OPENINGBALANCE>
          </LEDGER>
        </TALLYMESSAGE>
        <TALLYMESSAGE>
          <STOCKITEM NAME="Steel Flange 4 Inch" ACTION="Create">
            <NAME>Steel Flange 4 Inch</NAME>
            <PARENT>Finished Assemblies</PARENT>
            <BASEUNITS>PCS</BASEUNITS>
            <HSNCODE>7307</HSNCODE>
            <GSTRATE>18</GSTRATE>
            <STANDARDPRICE>450.00</STANDARDPRICE>
          </STOCKITEM>
        </TALLYMESSAGE>
        <TALLYMESSAGE>
          <VOUCHER VCHTYPE="Sales" ACTION="Create">
            <DATE>20270218</DATE>
            <VOUCHERTYPENAME>Sales</VOUCHERTYPENAME>
            <VOUCHERNUMBER>INV-FEB-01</VOUCHERNUMBER>
            <NARRATION>February invoice (should be excluded by March filter)</NARRATION>
            <ALLLEDGERENTRIES.LIST>
              <LEDGERNAME>Sharma Hardware Pvt Ltd</LEDGERNAME>
              <ISDEEMEDPOSITIVE>Yes</ISDEEMEDPOSITIVE>
              <AMOUNT>-5900.00</AMOUNT>
            </ALLLEDGERENTRIES.LIST>
            <ALLLEDGERENTRIES.LIST>
              <LEDGERNAME>General Sales Account</LEDGERNAME>
              <ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE>
              <AMOUNT>5000.00</AMOUNT>
            </ALLLEDGERENTRIES.LIST>
            <ALLLEDGERENTRIES.LIST>
              <LEDGERNAME>Output CGST</LEDGERNAME>
              <ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE>
              <AMOUNT>450.00</AMOUNT>
            </ALLLEDGERENTRIES.LIST>
            <ALLLEDGERENTRIES.LIST>
              <LEDGERNAME>Output SGST</LEDGERNAME>
              <ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE>
              <AMOUNT>450.00</AMOUNT>
            </ALLLEDGERENTRIES.LIST>
          </VOUCHER>
        </TALLYMESSAGE>
        <TALLYMESSAGE>
          <VOUCHER VCHTYPE="Sales" ACTION="Create">
            <DATE>20270315</DATE>
            <VOUCHERTYPENAME>Sales</VOUCHERTYPENAME>
            <VOUCHERNUMBER>INV-MAR-01</VOUCHERNUMBER>
            <GUID>tally-guid-mar-01-${suffix}</GUID>
            <NARRATION>March taxable supply to Sharma Hardware</NARRATION>
            <ALLLEDGERENTRIES.LIST>
              <LEDGERNAME>Sharma Hardware Pvt Ltd</LEDGERNAME>
              <ISDEEMEDPOSITIVE>Yes</ISDEEMEDPOSITIVE>
              <AMOUNT>-11800.00</AMOUNT>
            </ALLLEDGERENTRIES.LIST>
            <ALLLEDGERENTRIES.LIST>
              <LEDGERNAME>General Sales Account</LEDGERNAME>
              <ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE>
              <AMOUNT>10000.00</AMOUNT>
            </ALLLEDGERENTRIES.LIST>
            <ALLLEDGERENTRIES.LIST>
              <LEDGERNAME>Output CGST</LEDGERNAME>
              <ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE>
              <AMOUNT>900.00</AMOUNT>
            </ALLLEDGERENTRIES.LIST>
            <ALLLEDGERENTRIES.LIST>
              <LEDGERNAME>Output SGST</LEDGERNAME>
              <ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE>
              <AMOUNT>900.00</AMOUNT>
            </ALLLEDGERENTRIES.LIST>
          </VOUCHER>
        </TALLYMESSAGE>
      </REQUESTDATA>
    </IMPORTDATA>
  </BODY>
</ENVELOPE>`;

            // Encode with real Windows UTF-16LE BOM!
            const bom = Buffer.from([0xff, 0xfe]);
            const utf16Buf = Buffer.concat([bom, Buffer.from(sampleTallyXml, 'utf16le')]);
            const decoded = decodeTallyXmlBuffer(utf16Buf);
            assert.equal(decoded.encoding, 'UTF-16LE');
            assert.equal(parseTallyDate('20270315'), '2027-03-15');
            assert.deepEqual(parseTallyAmount('-15000.00'), { amount: 15000, side: 'DR', signedDebit: 15000 });

            // 3. Preview filtered strictly to March ('03') BEFORE inserting!
            const preview = await previewTallyXmlImport(client, companyId, {
                xmlContent: utf16Buf,
                moduleType: 'AUTO_DETECT',
                monthFilter: '03'
            });
            assert.equal(preview.header.encoding, 'UTF-16LE');
            assert.equal(preview.preview.groups.length, 2);
            assert.equal(preview.preview.ledgers.length, 2);
            assert.equal(preview.preview.stock_items.length, 1);
            assert.equal(preview.preview.vouchers.length, 1, 'March filter keeps only INV-MAR-01');
            assert.equal(preview.filtered_out_vouchers_count, 1);
            assert.equal(preview.preview.vouchers[0].voucher_number, 'INV-MAR-01');
            assert.equal(preview.preview.ledgers[0].opening_balance, 15000);
            assert.equal(preview.preview.ledgers[0].opening_balance_type, 'DR');
            assert.ok(preview.table_mappings.some((m) => m.target_table === 'account_groups'));
            assert.ok(preview.table_mappings.some((m) => m.target_table === 'ledgers'));
            assert.ok(preview.table_mappings.some((m) => m.target_table === 'vouchers + voucher_lines'));

            // 4. Execute Import transactionally
            const execRes = await executeTallyXmlImport(client, companyId, null, {
                xmlContent: utf16Buf,
                fileName: 'march_tally_export.xml',
                moduleType: 'AUTO_DETECT',
                monthFilter: '03'
            });
            assert.equal(execRes.summary.groups_created, 2);
            assert.equal(execRes.summary.ledgers_created, 2);
            assert.equal(execRes.summary.stock_items_created, 1);
            assert.equal(execRes.summary.vouchers_created, 1);
            assert.ok(execRes.target_tables.includes('account_groups'));
            assert.ok(execRes.target_tables.includes('ledgers'));
            assert.ok(execRes.target_tables.includes('vouchers'));
            assert.ok(execRes.target_tables.includes('tally_xml_imports'));

            // 5. Re-running same March import skips duplicate voucher & existing masters idempotently
            const dupRes = await executeTallyXmlImport(client, companyId, null, {
                xmlContent: utf16Buf,
                fileName: 'march_tally_export.xml',
                moduleType: 'AUTO_DETECT',
                monthFilter: '03'
            });
            assert.equal(dupRes.summary.groups_created, 0);
            assert.equal(dupRes.summary.ledgers_created, 0);
            assert.equal(dupRes.summary.vouchers_created, 0);
            assert.equal(dupRes.summary.vouchers_skipped, 1);

            // 6. Report Interchange Preview + Import (Trial Balance XML)
            const tbXml = `<ENVELOPE>
  <HEADER><TALLYREQUEST>Export Data</TALLYREQUEST><TYPE>Report</TYPE><ID>Trial Balance</ID></HEADER>
  <BODY>
    <DSPACCNAME><DSPDISPNAME>Sharma Hardware Pvt Ltd</DSPDISPNAME></DSPACCNAME>
    <DSPACCINFO><DSPCLDRAMT><DSPCLDRAMTA>-26800.00</DSPCLDRAMTA></DSPCLDRAMT><DSPCLCRAMT><DSPCLCRAMTA></DSPCLCRAMTA></DSPCLCRAMT></DSPACCINFO>
    <DSPACCNAME><DSPDISPNAME>Capital Account</DSPDISPNAME></DSPACCNAME>
    <DSPACCINFO><DSPCLDRAMT><DSPCLDRAMTA></DSPCLDRAMTA></DSPCLDRAMT><DSPCLCRAMT><DSPCLCRAMTA>26800.00</DSPCLCRAMTA></DSPCLCRAMT></DSPACCINFO>
  </BODY>
</ENVELOPE>`;
            const tbPreview = await previewTallyXmlImport(client, companyId, {
                xmlContent: tbXml,
                moduleType: 'TRIAL_BALANCE'
            });
            assert.equal(tbPreview.preview.trial_balance_rows.length, 2);
            assert.equal(tbPreview.totals.trial_balance_debit_total, 26800);
            assert.equal(tbPreview.totals.trial_balance_credit_total, 26800);
            assert.equal(tbPreview.totals.trial_balance_difference, 0);

            const tbExec = await executeTallyXmlImport(client, companyId, null, {
                xmlContent: tbXml,
                fileName: 'tb_march.xml',
                moduleType: 'TRIAL_BALANCE'
            });
            assert.equal(tbExec.summary.report_rows_stored, 2);

            // 7. Export back out to Tally XML
            const exportedMastersXml = await exportTallyXml(client, companyId, { moduleType: 'AUTO_DETECT' });
            assert.ok(exportedMastersXml.includes('Sharma Hardware Pvt Ltd'));
            assert.ok(exportedMastersXml.includes('INV-MAR-01'));

            // 8. Stage 8: Reserved P&L A/c, GUID preservation, & strict missing parent/ledger errors
            const guidStage8Xml = `<ENVELOPE>
  <HEADER><TALLYREQUEST>Import Data</TALLYREQUEST></HEADER>
  <BODY>
    <IMPORTDATA>
      <REQUESTDATA>
        <TALLYMESSAGE>
          <GROUP NAME="Employee Advances Guid" ACTION="Create">
            <GUID>guid-grp-emp-adv-001</GUID>
            <PARENT>Current Assets</PARENT>
          </GROUP>
          <GROUP NAME="Orphan Bad Group" ACTION="Create">
            <PARENT>Non Existent Parent Group 999</PARENT>
          </GROUP>
          <LEDGER NAME="Profit &amp; Loss A/c" RESERVEDNAME="Profit &amp; Loss A/c">
            <GUID>guid-reserved-pl-001</GUID>
            <PARENT/>
            <OPENINGBALANCE>5000.00</OPENINGBALANCE>
          </LEDGER>
          <LEDGER NAME="Guid Tracked Debtor" ACTION="Create">
            <GUID>guid-led-debtor-001</GUID>
            <PARENT>Employee Advances Guid</PARENT>
            <OPENINGBALANCE>-1200.00</OPENINGBALANCE>
          </LEDGER>
          <LEDGER NAME="Orphan Bad Ledger" ACTION="Create">
            <PARENT>Missing Parent Group 999</PARENT>
            <OPENINGBALANCE>100.00</OPENINGBALANCE>
          </LEDGER>
        </TALLYMESSAGE>
      </REQUESTDATA>
    </IMPORTDATA>
  </BODY>
</ENVELOPE>`;

            const s8Preview = await previewTallyXmlImport(client, companyId, {
                xmlContent: guidStage8Xml,
                moduleType: 'MASTER_DATA'
            });
            const plRow = s8Preview.preview.ledgers.find((l) => l.ledger_name === 'Profit & Loss A/c');
            assert.equal(plRow?.action, 'SKIP_RESERVED');
            const badGrp = s8Preview.preview.groups.find((g) => g.group_name === 'Orphan Bad Group');
            assert.equal(badGrp?.action, 'ERROR_MISSING_PARENT');
            const badLed = s8Preview.preview.ledgers.find((l) => l.ledger_name === 'Orphan Bad Ledger');
            assert.equal(badLed?.action, 'ERROR_MISSING_GROUP');

            const s8Exec = await executeTallyXmlImport(client, companyId, null, {
                xmlContent: guidStage8Xml,
                fileName: 'stage8_strict.xml',
                moduleType: 'MASTER_DATA'
            });
            assert.ok(s8Exec.summary.groups_created >= 1);
            assert.ok(s8Exec.summary.ledgers_created >= 1);
            assert.ok(s8Exec.summary.errors.some((e) => String(e).includes('Orphan Bad Group')));
            assert.ok(s8Exec.summary.errors.some((e) => String(e).includes('Orphan Bad Ledger')));

            const guidGrpRes = await client.query(
                `SELECT group_id, group_name, tally_guid FROM account_groups WHERE company_id = $1 AND tally_guid = 'guid-grp-emp-adv-001'`,
                [companyId]
            );
            assert.equal(guidGrpRes.rows.length, 1);
            const guidLedRes = await client.query(
                `SELECT ledger_id, ledger_name, tally_guid, group_id FROM ledgers WHERE company_id = $1 AND tally_guid = 'guid-led-debtor-001'`,
                [companyId]
            );
            assert.equal(guidLedRes.rows.length, 1);
            assert.equal(Number(guidLedRes.rows[0].group_id), Number(guidGrpRes.rows[0].group_id));

            // Voucher with missing ledger must error by default (no silent dummy ledger creation)
            const badVchXml = `<ENVELOPE>
  <BODY><IMPORTDATA><REQUESTDATA><TALLYMESSAGE>
    <VOUCHER VCHTYPE="Journal" ACTION="Create">
      <DATE>20270320</DATE>
      <VOUCHERNUMBER>JRN-MISSING-01</VOUCHERNUMBER>
      <ALLLEDGERENTRIES.LIST>
        <LEDGERNAME>Unmapped Missing Expense Ledger</LEDGERNAME>
        <AMOUNT>-500.00</AMOUNT>
      </ALLLEDGERENTRIES.LIST>
      <ALLLEDGERENTRIES.LIST>
        <LEDGERNAME>Cash</LEDGERNAME>
        <AMOUNT>500.00</AMOUNT>
      </ALLLEDGERENTRIES.LIST>
    </VOUCHER>
  </TALLYMESSAGE></REQUESTDATA></IMPORTDATA></BODY>
</ENVELOPE>`;
            const badVchExec = await executeTallyXmlImport(client, companyId, null, {
                xmlContent: badVchXml,
                fileName: 'missing_ledger_vch.xml',
                moduleType: 'DAY_BOOK'
            });
            assert.equal(badVchExec.summary.vouchers_created, 0);
            assert.ok(badVchExec.summary.errors.some((e) => String(e).includes('Unmapped Missing Expense Ledger')));

            // 9. Previous-year transaction XML auto-provisions historical FY (FY 2024-2025), stores vouchers.tally_guid,
            // compares against Master ledgers, and posts date-wise!
            const prevYearVchXml = `<ENVELOPE>
  <HEADER><TALLYREQUEST>Import Data</TALLYREQUEST></HEADER>
  <BODY>
    <IMPORTDATA>
      <REQUESTDATA>
        <TALLYMESSAGE>
          <VOUCHER REMOTEID="guid-vch-prevfy-20250312" VCHTYPE="Receipt" ACTION="Create">
            <DATE>20250312</DATE>
            <GUID>guid-vch-prevfy-20250312</GUID>
            <VOUCHERTYPENAME>Receipt</VOUCHERTYPENAME>
            <VOUCHERNUMBER>RCT-2425-099</VOUCHERNUMBER>
            <NARRATION>Previous FY collection against Master ledger</NARRATION>
            <ALLLEDGERENTRIES.LIST>
              <LEDGERNAME>Cash</LEDGERNAME>
              <ISDEEMEDPOSITIVE>Yes</ISDEEMEDPOSITIVE>
              <AMOUNT>-2500.00</AMOUNT>
            </ALLLEDGERENTRIES.LIST>
            <ALLLEDGERENTRIES.LIST>
              <LEDGERNAME>Guid Tracked Debtor</LEDGERNAME>
              <ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE>
              <AMOUNT>2500.00</AMOUNT>
            </ALLLEDGERENTRIES.LIST>
          </VOUCHER>
        </TALLYMESSAGE>
      </REQUESTDATA>
    </IMPORTDATA>
  </BODY>
</ENVELOPE>`;

            const prevFyPreview = await previewTallyXmlImport(client, companyId, {
                xmlContent: prevYearVchXml,
                moduleType: 'DAY_BOOK'
            });
            assert.equal(prevFyPreview.preview.vouchers.length, 1);
            assert.equal(prevFyPreview.preview.vouchers[0].guid, 'guid-vch-prevfy-20250312');
            assert.equal(prevFyPreview.preview.vouchers[0].financial_year_label, 'FY 2024-2025');
            assert.equal(prevFyPreview.preview.vouchers[0].action, 'CREATE');

            const prevFyExec = await executeTallyXmlImport(client, companyId, null, {
                xmlContent: prevYearVchXml,
                fileName: 'daybook_fy2425.xml',
                moduleType: 'DAY_BOOK'
            });
            assert.equal(prevFyExec.summary.vouchers_created, 1);
            assert.ok(prevFyExec.summary.auto_created_financial_years.includes('FY 2024-2025'));

            const vRowRes = await client.query(
                `SELECT v.voucher_id, v.tally_guid, TO_CHAR(v.voucher_date, 'YYYY-MM-DD') AS vdate, fy.year_label
                 FROM vouchers v
                 JOIN financial_years fy ON fy.financial_year_id = v.financial_year_id
                 WHERE v.company_id = $1 AND v.tally_guid = 'guid-vch-prevfy-20250312'`,
                [companyId]
            );
            assert.equal(vRowRes.rows.length, 1);
            assert.equal(vRowRes.rows[0].vdate, '2025-03-12');
            assert.equal(vRowRes.rows[0].year_label, 'FY 2024-2025');
        });
    } finally {
        await pool.end();
    }
});
