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
        });
    } finally {
        await pool.end();
    }
});
