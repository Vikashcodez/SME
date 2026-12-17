import test from 'node:test';
import assert from 'node:assert/strict';
import { balanceSheetSection, netGroupForDisplay } from '../src/services/AccountingBalanceService.js';

test('primary groups net independently of subgroup reporting preferences', () => {
    assert.equal(netGroupForDisplay({ parent_group_id: null, net_balance_reporting: false }), true);
    const child = { parent_group_id: 1, net_balance_reporting: false };
    assert.equal(netGroupForDisplay(child), false);
    assert.equal(netGroupForDisplay({ ...child, effective_net_balance_reporting: true }), true);
    assert.equal(netGroupForDisplay({ ...child, net_balance_reporting: true }), true);
});

test('contra balances stay in the original section regardless of sign', () => {
    for (const [role, section] of Object.entries({
        SUNDRY_CREDITORS: 'sundry_creditors', SUNDRY_DEBTORS: 'sundry_debtors',
        DUTIES_TAXES: 'duties_and_taxes', FIXED_ASSETS: 'fixed_assets',
        BANK_ACCOUNTS: 'bank_accounts', BANK_OD: 'loans_and_borrowings'
    })) {
        for (const signed_closing of [-1, 0, 1]) {
            assert.equal(balanceSheetSection({ predefined_ancestor_codes: [role], signed_closing }), section);
        }
    }
    assert.equal(balanceSheetSection({ effective_nature: 'ASSET' }), 'other_assets');
    assert.equal(balanceSheetSection({ effective_nature: 'LIABILITY' }), 'other_liabilities');
});

const { REPORT_COMPANY_ID, REPORT_BRANCH_ID, REPORT_FY_ID } = process.env;
test('read-only branch reports reconcile with the combined Tally preview', {
    skip: !(REPORT_COMPANY_ID && REPORT_BRANCH_ID && REPORT_FY_ID)
}, async t => {
    process.env.PGOPTIONS = '-c default_transaction_read_only=on';
    const { default: pool } = await import('../src/config/database.js');
    t.after(() => pool.end());
    const controller = await import('../src/controllers/Accounting.Controller.js');
    const { previewTallyXmlExport } = await import('../src/services/TallyExportPreviewService.js');
    assert.equal((await pool.query('SHOW transaction_read_only')).rows[0].transaction_read_only, 'on');
    const { rows: [fy] } = await pool.query(
        'SELECT start_date::text, end_date::text FROM financial_years WHERE company_id=$1 AND financial_year_id=$2',
        [REPORT_COMPANY_ID, REPORT_FY_ID]
    );
    assert.ok(fy);
    const req = { scopeCompanyId: REPORT_COMPANY_ID, scopeBranchId: REPORT_BRANCH_ID,
        query: { financial_year_id: REPORT_FY_ID, from_date: fy.start_date, to_date: fy.end_date, as_on_date: fy.end_date } };
    const run = async handler => {
        let result;
        await handler(req, { status() { return this; }, json(payload) { result = payload.data; } });
        assert.ok(result);
        return result;
    };
    const tb = await run(controller.getTrialBalance);
    const bs = await run(controller.getBalanceSheet);
    const pl = await run(controller.getProfitAndLoss);
    const { reports } = await previewTallyXmlExport(pool, REPORT_COMPANY_ID, {
        moduleType: 'COMBINED', branchId: REPORT_BRANCH_ID, financialYearId: REPORT_FY_ID,
        fromDate: fy.start_date, toDate: fy.end_date
    });
    const roots = tb.group_summary.filter(g => g.parent_group_id == null);
    const standalone = tb.rows.filter(l => l.is_reserved_system_account || !l.group_id || l.is_balancing_account);
    for (const side of ['debit', 'credit']) {
        const sum = [...roots, ...standalone].reduce((n, row) => n + Math.round(100 * Number(row['closing_' + side])), 0);
        assert.equal((sum / 100).toFixed(2), tb.totals['total_' + side]);
        assert.equal(tb.totals['total_' + side], reports.trial_balance.totals['total_' + side]);
    }
    assert.equal(bs.summary.total_assets, reports.balance_sheet.total_assets);
    assert.equal(bs.summary.total_liabilities, reports.balance_sheet.total_equity_and_liabilities);
    assert.equal(pl.profit_and_loss.net_profit, reports.profit_and_loss.net_profit);
});
