import { useState } from 'react';
import { formatINR } from '../../utils/formatters';
import { Download, Scale, TrendingUp, Landmark, ArrowRight, Filter } from 'lucide-react';

const CHANGE_BADGE = {
  NEW: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  UPDATED: 'bg-blue-50 text-blue-700 border-blue-200',
  UNCHANGED: 'bg-slate-50 text-slate-500 border-slate-200'
};

const DeltaCell = ({ value }) => {
  const num = parseFloat(value || 0);
  if (Math.abs(num) < 0.005) {
    return <span className="text-slate-400 font-mono">0.00</span>;
  }
  const sign = num > 0 ? '+' : '-';
  return (
    <span className={`font-mono font-semibold ${num > 0 ? 'text-emerald-700' : 'text-rose-700'}`}>
      {sign}{formatINR(Math.abs(num))}
    </span>
  );
};

export const ImportFinancialImpactBanner = ({ impact, onSelectTab }) => {
  if (!impact) return null;
  const ov = impact.overview;
  const cd = impact.counts_delta;

  const handleDownloadImpactReport = () => {
    const blob = new Blob([JSON.stringify(impact, null, 2)], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `tectumsme_import_financial_impact_${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="border border-[#bfd7f2] bg-[#f4f8fe] rounded-xl p-4 space-y-3">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
        <div>
          <div className="text-xs font-bold text-[#0f2544] flex items-center gap-1.5">
            Financial Impact Forecast — Present DB + Imported XML Additions = Projected Totals
          </div>
          <div className="text-[11px] text-slate-600">
            Period: <span className="font-semibold text-[#0f2544]">{impact.period_context?.financial_year_label}</span>
            {impact.period_context?.from_date && impact.period_context?.to_date && (
              <span> ({impact.period_context.from_date} → {impact.period_context.to_date})</span>
            )}{' '}
            • Branch: <span className="font-semibold text-[#0f2544]">{impact.period_context?.branch_name}</span>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => onSelectTab('trial_balance')}
            className="px-2.5 py-1 rounded border border-[#bfd7f2] bg-white hover:bg-[#e8f1fd] text-[11px] font-semibold text-[#1d6ce0] flex items-center gap-1"
          >
            <Scale size={12} /> Trial Balance
          </button>
          <button
            type="button"
            onClick={() => onSelectTab('profit_loss')}
            className="px-2.5 py-1 rounded border border-[#bfd7f2] bg-white hover:bg-[#e8f1fd] text-[11px] font-semibold text-[#1d6ce0] flex items-center gap-1"
          >
            <TrendingUp size={12} /> Profit &amp; Loss
          </button>
          <button
            type="button"
            onClick={() => onSelectTab('balance_sheet')}
            className="px-2.5 py-1 rounded border border-[#bfd7f2] bg-white hover:bg-[#e8f1fd] text-[11px] font-semibold text-[#1d6ce0] flex items-center gap-1"
          >
            <Landmark size={12} /> Balance Sheet
          </button>
          <button
            type="button"
            onClick={handleDownloadImpactReport}
            className="px-2.5 py-1 rounded bg-[#0f2544] hover:bg-[#183868] text-white text-[11px] font-semibold flex items-center gap-1"
            title="Export detailed Present vs Added vs Projected forecast report"
          >
            <Download size={12} /> Export Impact
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5 text-xs">
        <div className="bg-white border border-[#dce6f2] rounded-lg p-3 space-y-1">
          <div className="text-[10px] font-semibold uppercase text-slate-500">Trial Balance Closing (Dr)</div>
          <div className="flex items-center justify-between text-[11px]">
            <span className="text-slate-500">Present:</span>
            <span className="font-mono">{formatINR(ov.closing_debit.present)}</span>
          </div>
          <div className="flex items-center justify-between text-[11px]">
            <span className="text-slate-500">+ XML Added:</span>
            <DeltaCell value={ov.closing_debit.added} />
          </div>
          <div className="flex items-center justify-between pt-1 border-t border-[#ebf1f8] font-bold text-[#0f2544]">
            <span>Projected:</span>
            <span className="font-mono">{formatINR(ov.closing_debit.projected)}</span>
          </div>
        </div>

        <div className="bg-white border border-[#dce6f2] rounded-lg p-3 space-y-1">
          <div className="text-[10px] font-semibold uppercase text-slate-500">Sales / Purchases</div>
          <div className="flex items-center justify-between text-[11px]">
            <span className="text-slate-500">Sales ({formatINR(ov.sales.present)}):</span>
            <DeltaCell value={ov.sales.added} />
          </div>
          <div className="flex items-center justify-between text-[11px]">
            <span className="text-slate-500">Purch ({formatINR(ov.purchases.present)}):</span>
            <DeltaCell value={ov.purchases.added} />
          </div>
          <div className="flex items-center justify-between pt-1 border-t border-[#ebf1f8] font-bold text-[#0f2544]">
            <span>Proj. Sales:</span>
            <span className="font-mono">{formatINR(ov.sales.projected)}</span>
          </div>
        </div>

        <div className="bg-white border border-[#dce6f2] rounded-lg p-3 space-y-1">
          <div className="text-[10px] font-semibold uppercase text-slate-500">Net Profit / Loss</div>
          <div className="flex items-center justify-between text-[11px]">
            <span className="text-slate-500">Present:</span>
            <span className="font-mono">{formatINR(ov.net_profit.present)}</span>
          </div>
          <div className="flex items-center justify-between text-[11px]">
            <span className="text-slate-500">+ XML Impact:</span>
            <DeltaCell value={ov.net_profit.added} />
          </div>
          <div className="flex items-center justify-between pt-1 border-t border-[#ebf1f8] font-bold text-[#0f2544]">
            <span>Projected P&amp;L:</span>
            <span className="font-mono">{formatINR(ov.net_profit.projected)}</span>
          </div>
        </div>

        <div className="bg-white border border-[#dce6f2] rounded-lg p-3 space-y-1">
          <div className="text-[10px] font-semibold uppercase text-slate-500">Balance Sheet Assets</div>
          <div className="flex items-center justify-between text-[11px]">
            <span className="text-slate-500">Present:</span>
            <span className="font-mono">{formatINR(ov.total_assets.present)}</span>
          </div>
          <div className="flex items-center justify-between text-[11px]">
            <span className="text-slate-500">+ XML Impact:</span>
            <DeltaCell value={ov.total_assets.added} />
          </div>
          <div className="flex items-center justify-between pt-1 border-t border-[#ebf1f8] font-bold text-[#0f2544]">
            <span>Projected Assets:</span>
            <span className="font-mono">{formatINR(ov.total_assets.projected)}</span>
          </div>
        </div>
      </div>

      <div className="pt-2 border-t border-[#dce6f2] space-y-1.5 text-[11px] text-slate-600">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <span>
            <strong className="text-[#0f2544]">Applied on Import:</strong> <strong>{cd.groups_added}</strong> group(s),{' '}
            <strong>{cd.ledgers_created}</strong> new / <strong>{cd.ledgers_updated}</strong> updated ledger(s),{' '}
            <strong>{cd.closing_valuations_applied}</strong> closing stock valuation(s)
          </span>
          <span>
            <strong>{impact.summary_breakdown?.accepted?.vouchers_total ?? cd.vouchers_applied}</strong> accepted voucher(s) (
            {impact.summary_breakdown?.accepted?.entries_count ?? '—'} entries) adding{' '}
            <strong className="font-mono text-[#0f2544]">
              Dr {formatINR(impact.summary_breakdown?.accepted?.debit_total ?? cd.voucher_debit_added)} / Cr{' '}
              {formatINR(impact.summary_breakdown?.accepted?.credit_total ?? cd.voucher_credit_added)}
            </strong>
          </span>
          {impact.pre_import_reconciliation && (
            <span
              className={`px-2 py-0.5 rounded border font-semibold ${
                impact.pre_import_reconciliation.is_reconciled
                  ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                  : 'bg-rose-50 text-rose-700 border-rose-200'
              }`}
            >
              {impact.pre_import_reconciliation.is_reconciled
                ? 'Pre-Import Reconciled'
                : `Reconciliation Error (${impact.pre_import_reconciliation.error_count})`}
            </span>
          )}
        </div>

        {impact.summary_breakdown && (
          <div className="flex flex-wrap gap-x-4 gap-y-1 text-[10px] text-slate-500">
            <span>
              Source XML: {impact.summary_breakdown.source.vouchers_count} voucher(s) (Dr{' '}
              {formatINR(impact.summary_breakdown.source.debit_total)} / Cr{' '}
              {formatINR(impact.summary_breakdown.source.credit_total)})
            </span>
            {(impact.summary_breakdown.skipped_and_rejected.duplicate_skipped_count > 0 ||
              impact.summary_breakdown.skipped_and_rejected.invalid_rejected_count > 0 ||
              impact.summary_breakdown.skipped_and_rejected.conflict_count > 0) && (
              <span>
                Skipped / Rejected: {impact.summary_breakdown.skipped_and_rejected.duplicate_skipped_count} duplicate(s),{' '}
                {impact.summary_breakdown.skipped_and_rejected.invalid_rejected_count} invalid,{' '}
                {impact.summary_breakdown.skipped_and_rejected.conflict_count} conflict(s) (Dr{' '}
                {formatINR(impact.summary_breakdown.skipped_and_rejected.skipped_debit_total)} skipped)
              </span>
            )}
          </div>
        )}
      </div>
    </div>
  );
};

export const ImportFinancialImpactTabs = ({ impact, activeTab }) => {
  const [showOnlyChanged, setShowOnlyChanged] = useState(true);
  const [tbMode, setTbMode] = useState('ledgers'); // 'ledgers' | 'groups'

  if (!impact) {
    return (
      <div className="p-6 text-center text-xs text-slate-500">
        Financial comparison preview is not available for unmapped XML schemas. Map fields first and re-run preview.
      </div>
    );
  }

  if (activeTab === 'trial_balance') {
    const tb = impact.trial_balance;
    const ledRows = showOnlyChanged
      ? tb.ledgers.filter((l) => l.change_status !== 'UNCHANGED')
      : tb.ledgers;
    const grpRows = showOnlyChanged
      ? tb.groups.filter((g) => g.is_changed)
      : tb.groups;

    return (
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setTbMode('ledgers')}
              className={`px-2.5 py-1 rounded border font-semibold ${tbMode === 'ledgers' ? 'bg-[#1d6ce0] text-white border-[#1d6ce0]' : 'bg-white text-slate-600 border-[#dce6f2]'}`}
            >
              Ledger-Wise Comparison ({ledRows.length})
            </button>
            <button
              type="button"
              onClick={() => setTbMode('groups')}
              className={`px-2.5 py-1 rounded border font-semibold ${tbMode === 'groups' ? 'bg-[#1d6ce0] text-white border-[#1d6ce0]' : 'bg-white text-slate-600 border-[#dce6f2]'}`}
            >
              Group Rollup Comparison ({grpRows.length})
            </button>
          </div>
          <label className="inline-flex items-center gap-1.5 text-slate-600 cursor-pointer">
            <input type="checkbox" checked={showOnlyChanged} onChange={(e) => setShowOnlyChanged(e.target.checked)} />
            <Filter size={12} /> Show only accounts affected by XML import
          </label>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5 text-xs bg-[#f8fbff] border border-[#dce6f2] rounded-lg p-3">
          <div>
            <div className="text-[10px] text-slate-500 uppercase">Present Trial Balance</div>
            <div className="font-mono font-bold text-[#0f2544]">
              Dr {formatINR(tb.totals.closing_debit.present)} | Cr {formatINR(tb.totals.closing_credit.present)}
            </div>
            <div className="text-[10px] text-slate-500">Diff: {formatINR(tb.totals.difference.present)}</div>
          </div>
          <div>
            <div className="text-[10px] text-slate-500 uppercase">+ Added by XML (Tx / Openings)</div>
            <div className="font-mono font-bold text-[#1d6ce0]">
              Dr {formatINR(tb.totals.closing_debit.added)} | Cr {formatINR(tb.totals.closing_credit.added)}
            </div>
            <div className="text-[10px] text-slate-500">
              Vouchers Added: Dr {formatINR(impact.counts_delta.voucher_debit_added)} / Cr {formatINR(impact.counts_delta.voucher_credit_added)}
            </div>
          </div>
          <div>
            <div className="text-[10px] text-slate-500 uppercase">Projected Trial Balance (After Import)</div>
            <div className="font-mono font-bold text-emerald-700">
              Dr {formatINR(tb.totals.closing_debit.projected)} | Cr {formatINR(tb.totals.closing_credit.projected)}
            </div>
            <div className="text-[10px] text-slate-500">Diff: {formatINR(tb.totals.difference.projected)}</div>
          </div>
        </div>

        <div className="overflow-x-auto border border-[#dce6f2] rounded-lg max-h-[420px]">
          {tbMode === 'ledgers' ? (
            <table className="w-full text-xs">
              <thead className="sticky top-0 bg-[#f0f6fe] text-[#0f2544] border-b border-[#dce6f2]">
                <tr>
                  <th className="py-2 px-3 text-left">Ledger / Group</th>
                  <th className="py-2 px-3 text-left">Impact</th>
                  <th className="py-2 px-3 text-right">Present Closing (Dr/Cr)</th>
                  <th className="py-2 px-3 text-right">+ XML Op Added (Dr/Cr)</th>
                  <th className="py-2 px-3 text-right">+ XML Tx Added (Dr/Cr)</th>
                  <th className="py-2 px-3 text-right">Projected Closing (Dr/Cr)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#ebf1f8]">
                {ledRows.map((l) => (
                  <tr key={l.ledger_id} className="hover:bg-[#f9fbff]">
                    <td className="py-1.5 px-3">
                      <div className="font-semibold text-[#0f2544]">{l.ledger_name}</div>
                      <div className="text-[10px] text-slate-400">{l.group_name}</div>
                    </td>
                    <td className="py-1.5 px-3">
                      <span className={`px-1.5 py-0.5 rounded border text-[10px] font-semibold ${CHANGE_BADGE[l.change_status] || ''}`}>
                        {l.change_status}
                      </span>
                    </td>
                    <td className="py-1.5 px-3 text-right font-mono text-slate-600">
                      {parseFloat(l.present_closing_debit) > 0
                        ? `${formatINR(l.present_closing_debit)} DR`
                        : parseFloat(l.present_closing_credit) > 0
                          ? `${formatINR(l.present_closing_credit)} CR`
                          : '0.00'}
                    </td>
                    <td className="py-1.5 px-3 text-right font-mono text-blue-700">
                      {parseFloat(l.added_opening_debit) > 0
                        ? `+${formatINR(l.added_opening_debit)} DR`
                        : parseFloat(l.added_opening_credit) > 0
                          ? `+${formatINR(l.added_opening_credit)} CR`
                          : '—'}
                    </td>
                    <td className="py-1.5 px-3 text-right font-mono text-indigo-700">
                      {(parseFloat(l.added_debit) > 0 || parseFloat(l.added_credit) > 0)
                        ? `Dr ${formatINR(l.added_debit)} / Cr ${formatINR(l.added_credit)}`
                        : '—'}
                    </td>
                    <td className="py-1.5 px-3 text-right font-mono font-bold text-[#0f2544]">
                      {parseFloat(l.projected_closing_debit) > 0
                        ? `${formatINR(l.projected_closing_debit)} DR`
                        : parseFloat(l.projected_closing_credit) > 0
                          ? `${formatINR(l.projected_closing_credit)} CR`
                          : '0.00'}
                    </td>
                  </tr>
                ))}
                {ledRows.length === 0 && (
                  <tr>
                    <td colSpan={6} className="py-6 text-center text-slate-400">
                      No account balances changed by this XML import (all records existing/skipped).
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          ) : (
            <table className="w-full text-xs">
              <thead className="sticky top-0 bg-[#f0f6fe] text-[#0f2544] border-b border-[#dce6f2]">
                <tr>
                  <th className="py-2 px-3 text-left">Group Hierarchy</th>
                  <th className="py-2 px-3 text-right">Present Closing</th>
                  <th className="py-2 px-3 text-right">+ XML Movement (Dr / Cr)</th>
                  <th className="py-2 px-3 text-right">Projected Closing</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#ebf1f8]">
                {grpRows.map((g) => (
                  <tr key={g.group_id} className="hover:bg-[#f9fbff]">
                    <td className="py-1.5 px-3 font-medium text-[#0f2544]">{g.hierarchy_path || g.group_name}</td>
                    <td className="py-1.5 px-3 text-right font-mono">
                      Dr {formatINR(g.present_closing_debit)} | Cr {formatINR(g.present_closing_credit)}
                    </td>
                    <td className="py-1.5 px-3 text-right font-mono text-blue-700">
                      Dr {formatINR(g.added_debit)} | Cr {formatINR(g.added_credit)}
                    </td>
                    <td className="py-1.5 px-3 text-right font-mono font-bold text-[#0f2544]">
                      Dr {formatINR(g.projected_closing_debit)} | Cr {formatINR(g.projected_closing_credit)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>
    );
  }

  if (activeTab === 'profit_loss') {
    const pl = impact.profit_and_loss;
    const rows = [
      { label: 'Sales Accounts', item: pl.sales_accounts },
      { label: 'Direct Incomes', item: pl.direct_incomes },
      { label: 'Opening Stock', item: pl.opening_stock },
      { label: 'Purchase Accounts', item: pl.purchase_accounts },
      { label: 'Direct Expenses', item: pl.direct_expenses },
      { label: 'Closing Stock (Dated / Inventory)', item: pl.closing_stock, highlight: 'text-indigo-700' },
      { label: 'Cost of Goods Sold (COGS)', item: pl.cost_of_goods_sold, bold: true },
      { label: 'Gross Profit / Loss', item: pl.gross_profit, bold: true, topBorder: true },
      { label: 'Indirect Incomes', item: pl.indirect_incomes },
      { label: 'Indirect Expenses', item: pl.indirect_expenses },
      { label: 'Net Profit / Loss', item: pl.net_profit, bold: true, topBorder: true }
    ];

    return (
      <div className="border border-[#dce6f2] rounded-lg overflow-hidden">
        <div className="px-4 py-2.5 bg-[#f4f8fe] border-b border-[#dce6f2] text-xs font-bold text-[#0f2544]">
          Profit &amp; Loss Statement — Present vs + Added by XML vs Projected Total
        </div>
        <table className="w-full text-xs">
          <thead className="bg-[#f8fbff] text-slate-600 border-b border-[#dce6f2]">
            <tr>
              <th className="py-2 px-4 text-left">Particulars</th>
              <th className="py-2 px-4 text-right">Present DB</th>
              <th className="py-2 px-4 text-right">+ Added by XML</th>
              <th className="py-2 px-4 text-right">Projected (After Import)</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#ebf1f8]">
            {rows.map((r) => (
              <tr key={r.label} className={`${r.topBorder ? 'border-t-2 border-[#bfd7f2] bg-[#f9fbff]' : ''} hover:bg-[#fbfdff]`}>
                <td className={`py-2 px-4 ${r.bold ? 'font-bold text-[#0f2544]' : ''} ${r.highlight || ''}`}>{r.label}</td>
                <td className="py-2 px-4 text-right font-mono">{formatINR(r.item.present)}</td>
                <td className="py-2 px-4 text-right"><DeltaCell value={r.item.added} /></td>
                <td className={`py-2 px-4 text-right font-mono ${r.bold ? 'font-bold text-[#0f2544]' : 'font-semibold'}`}>
                  {formatINR(r.item.projected)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  }

  if (activeTab === 'balance_sheet') {
    const bs = impact.balance_sheet;
    const renderTable = (title, items) => (
      <div className="border border-[#dce6f2] rounded-lg overflow-hidden">
        <div className="px-4 py-2 bg-[#f4f8fe] border-b border-[#dce6f2] text-xs font-bold text-[#0f2544]">{title}</div>
        <table className="w-full text-xs">
          <thead className="bg-[#f8fbff] text-[11px] text-slate-600 border-b border-[#dce6f2]">
            <tr>
              <th className="py-1.5 px-3 text-left">Schedule</th>
              <th className="py-1.5 px-3 text-right">Present</th>
              <th className="py-1.5 px-3 text-right">+ XML Added</th>
              <th className="py-1.5 px-3 text-right">Projected</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#ebf1f8]">
            {items.map((it) => (
              <tr key={it.label} className={it.total ? 'bg-[#f8fbff] font-bold border-t-2 border-[#bfd7f2]' : 'hover:bg-[#fbfdff]'}>
                <td className="py-1.5 px-3 text-[#0f2544]">{it.label}</td>
                <td className="py-1.5 px-3 text-right font-mono">{formatINR(it.data.present)}</td>
                <td className="py-1.5 px-3 text-right"><DeltaCell value={it.data.added} /></td>
                <td className="py-1.5 px-3 text-right font-mono text-[#0f2544]">{formatINR(it.data.projected)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );

    return (
      <div className="space-y-3">
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {renderTable('Equity & Liabilities (Before / Added / After)', [
            { label: 'Capital & Reserves', data: bs.equity_and_liabilities.capital_and_reserves },
            { label: 'Current Period Profit / Loss', data: bs.equity_and_liabilities.current_year_profit_loss },
            { label: 'Loans & Borrowings', data: bs.equity_and_liabilities.loans_and_borrowings },
            { label: 'Sundry Creditors', data: bs.equity_and_liabilities.sundry_creditors },
            { label: 'Duties & Taxes', data: bs.equity_and_liabilities.duties_and_taxes },
            { label: 'Other Liabilities', data: bs.equity_and_liabilities.other_liabilities },
            { label: 'Total Equity & Liabilities', data: bs.equity_and_liabilities.total_equity_and_liabilities, total: true }
          ])}
          {renderTable('Assets (Before / Added / After)', [
            { label: 'Fixed Assets', data: bs.assets.fixed_assets },
            { label: 'Inventory / Closing Stock', data: bs.assets.inventory },
            { label: 'Investments', data: bs.assets.investments },
            { label: 'Sundry Debtors', data: bs.assets.sundry_debtors },
            { label: 'Bank & Cash', data: bs.assets.bank_and_cash },
            { label: 'Other Current Assets', data: bs.assets.other_current_assets },
            { label: 'Total Assets', data: bs.assets.total_assets, total: true }
          ])}
        </div>
        <div className="p-2.5 rounded-lg bg-[#f8fbff] border border-[#dce6f2] text-xs flex flex-wrap justify-between items-center text-slate-600">
          <span className="flex items-center gap-1.5">
            Balance Sheet Difference (Assets − Eq &amp; Liab): Present <strong className="font-mono text-[#0f2544]">{formatINR(bs.difference.present)}</strong> <ArrowRight size={12} /> Projected <strong className="font-mono text-[#0f2544]">{formatINR(bs.difference.projected)}</strong>
          </span>
        </div>
      </div>
    );
  }

  return null;
};

export default ImportFinancialImpactTabs;
