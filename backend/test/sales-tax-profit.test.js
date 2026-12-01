import { test } from 'node:test';
import assert from 'node:assert/strict';
import pool from '../src/config/database.js';
import {
    createSalesInvoice,
    recordReceiptSettlement,
    splitReceiptAllocationByTax
} from '../src/controllers/Sales.Controller.js';
import {
    getProfitAndLoss,
    getTrialBalance,
    getBalanceSheet
} from '../src/controllers/Accounting.Controller.js';

const mockRes = () => {
    const out = { statusCode: 200, body: null };
    const res = {
        status: (code) => {
            out.statusCode = code;
            return res;
        },
        json: (payload) => {
            out.body = payload;
            return res;
        }
    };
    return { out, res };
};

test('splitReceiptAllocationByTax keeps ₹36 GST (18%) out of ₹200 profit on ₹236 full collection', () => {
    const invoice = {
        net_total_amount: '236.00',
        paid_amount: '0.00',
        total_taxable_amount: '200.00',
        total_cgst_amount: '18.00',
        total_sgst_amount: '18.00',
        total_igst_amount: '0.00',
        round_off_amount: '0.00'
    };

    const split = splitReceiptAllocationByTax(invoice, 236);
    assert.equal(split.salesRevenue, 200);
    assert.equal(split.cgst, 18);
    assert.equal(split.sgst, 18);
    assert.equal(split.igst, 0);
    assert.equal(split.totalTax, 36);
    assert.equal(split.salesRevenue + split.totalTax, 236);
});

test('splitReceiptAllocationByTax splits partial collections without rounding drift', () => {
    const invoice = {
        net_total_amount: '236.00',
        paid_amount: '0.00',
        total_taxable_amount: '200.00',
        total_cgst_amount: '18.00',
        total_sgst_amount: '18.00',
        total_igst_amount: '0.00',
        round_off_amount: '0.00'
    };

    const first = splitReceiptAllocationByTax(invoice, 100);
    const second = splitReceiptAllocationByTax({ ...invoice, paid_amount: '100.00' }, 136);

    assert.equal(+(first.salesRevenue + first.totalTax + first.roundOff).toFixed(2), 100);
    assert.equal(+(second.salesRevenue + second.totalTax + second.roundOff).toFixed(2), 136);
    assert.equal(+(first.salesRevenue + second.salesRevenue).toFixed(2), 200);
    assert.equal(+(first.cgst + second.cgst).toFixed(2), 18);
    assert.equal(+(first.sgst + second.sgst).toFixed(2), 18);
});

test('End-to-End Sale + Receipt Collection excludes 18% GST from P&L Profit (Rolled Back - Zero Dummy Data)', async () => {
    const client = await pool.connect();
    await client.query('BEGIN');

    // Run all controller writes inside the single rolled-back client transaction
    const originalConnect = pool.connect.bind(pool);
    const originalQuery = pool.query.bind(pool);

    const txClientProxy = {
        query: (sql, params) => client.query(sql, params),
        release: () => {}
    };
    pool.connect = async () => txClientProxy;
    pool.query = (sql, params) => client.query(sql, params);

    // Override BEGIN/COMMIT inside controllers with SAVEPOINT so outer transaction stays intact for ROLLBACK
    let spCounter = 0;
    const origClientQuery = client.query.bind(client);
    const spStack = [];
    const wrappedClientQuery = async (sql, params) => {
        if (typeof sql === 'string') {
            const cmd = sql.trim().toUpperCase();
            if (cmd === 'BEGIN') {
                const name = `sp_${++spCounter}`;
                spStack.push(name);
                return origClientQuery(`SAVEPOINT ${name}`);
            }
            if (cmd === 'COMMIT') {
                const name = spStack.pop();
                return name ? origClientQuery(`RELEASE SAVEPOINT ${name}`) : { rows: [] };
            }
            if (cmd === 'ROLLBACK') {
                const name = spStack.pop();
                return name ? origClientQuery(`ROLLBACK TO SAVEPOINT ${name}`) : { rows: [] };
            }
        }
        return origClientQuery(sql, params);
    };
    txClientProxy.query = wrappedClientQuery;
    pool.query = wrappedClientQuery;

    try {
        // Baseline P&L, TB, and Balance Sheet BEFORE the ₹236 sale/collection
        const today = new Date().toISOString().split('T')[0];
        const baselinePlCall = mockRes();
        await getProfitAndLoss({ query: { company_id: 1, from_date: '2026-04-01', to_date: '2026-12-31' }, user: { company_id: 1 } }, baselinePlCall.res);
        const baselineSales = parseFloat(baselinePlCall.out.body.data.trading_account.credit.sales.total);
        const baselineNetProfit = parseFloat(baselinePlCall.out.body.data.profit_and_loss.net_profit);

        // Ensure an 18% GST test product or temporary product exists in this rolled-back tx
        const prodInsert = await wrappedClientQuery(
            `INSERT INTO products (company_id, product_name, product_code, unit_of_measure, selling_price, cost_price, gst_rate, is_active)
             VALUES (1, 'TX Test Valve 200', 'PRD-TX-200', 'PCS', 200, 0, 18, TRUE)
             RETURNING product_id`
        );
        const productId = prodInsert.rows[0].product_id;

        // 1. Create Unpaid Sales Invoice for ₹200 + 18% GST = ₹236
        const invCall = mockRes();
        await createSalesInvoice({
            user: { company_id: 1, branch_id: 1, employee_id: 1 },
            body: {
                company_id: 1,
                branch_id: 1,
                customer_id: 2,
                invoice_date: today,
                items: [{ product_id: productId, quantity: 1, unit_rate: 200, tax_rate: 18 }]
            }
        }, invCall.res);

        assert.equal(invCall.out.statusCode, 201, `Expected 201 creating invoice, got ${JSON.stringify(invCall.out.body)}`);
        const createdInvoice = invCall.out.body.data;
        assert.equal(parseFloat(createdInvoice.total_taxable_amount), 200);
        assert.equal(parseFloat(createdInvoice.total_cgst_amount), 18);
        assert.equal(parseFloat(createdInvoice.total_sgst_amount), 18);
        assert.equal(parseFloat(createdInvoice.net_total_amount), 236);

        // 2. Collect full ₹236 payment via Cash
        const rctCall = mockRes();
        await recordReceiptSettlement({
            user: { company_id: 1, branch_id: 1, employee_id: 1 },
            body: {
                company_id: 1,
                branch_id: 1,
                customer_id: 2,
                amount: 236,
                payment_mode: 'CASH',
                settlement_date: today,
                allocations: [{ invoice_id: createdInvoice.sales_invoice_id, allocated_amount: 236 }]
            }
        }, rctCall.res);

        assert.equal(rctCall.out.statusCode, 201, `Expected 201 collecting receipt, got ${JSON.stringify(rctCall.out.body)}`);
        assert.equal(rctCall.out.body.data.breakdown.total_collected, 236);
        assert.equal(rctCall.out.body.data.breakdown.sales_revenue, 200);
        assert.equal(rctCall.out.body.data.breakdown.cgst, 18);
        assert.equal(rctCall.out.body.data.breakdown.sgst, 18);
        assert.equal(rctCall.out.body.data.breakdown.total_tax, 36);

        // 3. Verify Profit & Loss increased Sales & Net Profit ONLY by ₹200 (NOT ₹236!)
        const afterPlCall = mockRes();
        await getProfitAndLoss({ query: { company_id: 1, from_date: '2026-04-01', to_date: '2026-12-31' }, user: { company_id: 1 } }, afterPlCall.res);
        const afterSales = parseFloat(afterPlCall.out.body.data.trading_account.credit.sales.total);
        const afterNetProfit = parseFloat(afterPlCall.out.body.data.profit_and_loss.net_profit);

        assert.equal(+(afterSales - baselineSales).toFixed(2), 200, 'Sales Revenue in P&L must increase by ₹200, not ₹236');
        assert.equal(+(afterNetProfit - baselineNetProfit).toFixed(2), 200, 'Net Profit in P&L must increase by ₹200, excluding ₹36 GST tax');

        // 4. Verify Trial Balance & Balance Sheet stay strictly balanced and Duties & Taxes holds ₹36 more
        const tbCall = mockRes();
        await getTrialBalance({ query: { company_id: 1, as_on_date: '2026-12-31' }, user: { company_id: 1 } }, tbCall.res);
        assert.equal(tbCall.out.body.data.totals.is_balanced, true, 'Trial Balance must stay strictly balanced');

        const bsCall = mockRes();
        await getBalanceSheet({ query: { company_id: 1, as_on_date: '2026-12-31' }, user: { company_id: 1 } }, bsCall.res);
        assert.equal(bsCall.out.body.data.summary.is_balanced, true, 'Balance Sheet must stay strictly balanced');
        assert.ok(parseFloat(afterPlCall.out.body.data.tax_summary.output_gst_collected) >= 36, 'Tax summary must track Output GST separately');
    } finally {
        pool.connect = originalConnect;
        pool.query = originalQuery;
        await origClientQuery('ROLLBACK');
        client.release();
    }
});

test('Teardown database pool for sales-tax-profit suite', async () => {
    await pool.end();
});
