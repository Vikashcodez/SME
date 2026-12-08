import { useEffect } from 'react';
import { X, ArrowUpRight } from 'lucide-react';
import { formatAmount, formatDisplayDate, formatINR } from '../utils/formatters';

const LedgerStatementModal = ({
  ledger,
  statementData,
  loading,
  onClose,
  onOpenDayBookVoucher
}) => {
  useEffect(() => {
    if (!ledger) return;
    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose?.();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [ledger, onClose]);

  if (!ledger) return null;

  const entries = statementData?.entries || [];
  const totalDr = entries.reduce((sum, ent) => sum + (parseFloat(ent.debit_amount) || 0), 0);
  const totalCr = entries.reduce((sum, ent) => sum + (parseFloat(ent.credit_amount) || 0), 0);

  return (
    <div
      data-tectum-open-overlay="true"
      className="fixed inset-0 z-50 bg-slate-900/35 backdrop-blur-xs flex items-center justify-center p-4"
      onMouseDown={onClose}
    >
      <div
        className="bg-white w-full max-w-4xl max-h-[86vh] rounded-xl border border-[#d6e2f0] shadow-xl overflow-hidden flex flex-col"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-3.5 border-b border-[#dbe7f5] bg-[#f4f9ff] flex items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="text-[11px] font-bold uppercase tracking-wider text-[#0b5ed7]">
              Tally Ledger Vouchers
            </p>
            <h3 className="text-base font-bold text-[#0f2544] truncate">{ledger.ledger_name}</h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 text-slate-400 hover:text-slate-700 rounded-lg shrink-0"
            aria-label="Close ledger statement"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 overflow-y-auto flex-1 space-y-3">
          {loading ? (
            <div className="py-12 text-center text-xs text-slate-400">
              Loading ledger voucher entries…
            </div>
          ) : entries.length === 0 ? (
            <div className="py-12 text-center text-xs text-slate-400">
              No posted voucher lines found for this ledger.
            </div>
          ) : (
            <div className="border border-[#dce7f4] rounded-xl overflow-hidden">
              <table className="w-full text-left text-xs border-collapse">
                <thead className="bg-[#eaf2fc] border-b border-[#d6e4f5] text-[#0f2544] font-semibold">
                  <tr>
                    <th className="py-2.5 px-3">Date</th>
                    <th className="py-2.5 px-3">Voucher #</th>
                    <th className="py-2.5 px-3">Narration</th>
                    <th className="py-2.5 px-3 text-right">Debit ₹</th>
                    <th className="py-2.5 px-3 text-right">Credit ₹</th>
                    {onOpenDayBookVoucher && <th className="py-2.5 px-3 w-12 text-center">Day Book</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#edf3fa]">
                  {entries.map((ent, idx) => (
                    <tr
                      key={`${ent.voucher_id || ent.voucher_number}-${idx}`}
                      className="hover:bg-[#f6faff] transition"
                    >
                      <td className="py-2.5 px-3 whitespace-nowrap text-[#334e6f]">
                        {formatDisplayDate(ent.voucher_date)}
                      </td>
                      <td className="py-2.5 px-3 font-mono font-semibold text-[#0b5ed7]">
                        {ent.voucher_number}
                      </td>
                      <td className="py-2.5 px-3 text-[#475d79]">{ent.narration || '—'}</td>
                      <td className="py-2.5 px-3 text-right tabular-nums text-[#0f2544] font-medium">
                        {formatAmount(ent.debit_amount, { dashIfZero: true })}
                      </td>
                      <td className="py-2.5 px-3 text-right tabular-nums text-[#0f2544] font-medium">
                        {formatAmount(ent.credit_amount, { dashIfZero: true })}
                      </td>
                      {onOpenDayBookVoucher && (
                        <td className="py-2.5 px-3 text-center">
                          {ent.voucher_date && (
                            <button
                              type="button"
                              onClick={() => onOpenDayBookVoucher(ent)}
                              className="inline-flex items-center justify-center p-1 rounded hover:bg-[#dfeeff] text-[#0b5ed7]"
                              title="Open in Day Book"
                            >
                              <ArrowUpRight className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr className="bg-[#e6f0fc] border-t border-[#cde0f5] font-bold text-[#0f2544]">
                    <td colSpan={3} className="py-2.5 px-3">
                      Period Total ({entries.length} {entries.length === 1 ? 'entry' : 'entries'})
                    </td>
                    <td className="py-2.5 px-3 text-right tabular-nums">{formatINR(totalDr)}</td>
                    <td className="py-2.5 px-3 text-right tabular-nums">{formatINR(totalCr)}</td>
                    {onOpenDayBookVoucher && <td />}
                  </tr>
                </tfoot>
              </table>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default LedgerStatementModal;
