import { useMemo, useState } from 'react';
import { AlertTriangle, FolderTree, Plus, Search, ShieldCheck } from 'lucide-react';
import { accounting as accountingApi } from '../../services/api';
import toast from 'react-hot-toast';

const NATURES = ['ASSET', 'LIABILITY', 'INCOME', 'EXPENSE'];

/**
 * Shared Tally-style group-aware ledger creation/alteration fields used by LedgerManagement and ChartOfAccounts.
 * Preserves existing modal styling while driving conditional fields from selected group's ancestry capabilities.
 */
export default function LedgerFormFields({
  form,
  setForm,
  groups = [],
  companyId,
  editingLedger = null,
  alterWarning = null,
  confirmImpact = false,
  onToggleConfirmImpact,
  onGroupCreated,
  unconstrained = false
}) {
  const [groupSearch, setGroupSearch] = useState('');
  const [inlineGroupOpen, setInlineGroupOpen] = useState(false);
  const [inlineSaving, setInlineSaving] = useState(false);
  const [inlineGroup, setInlineGroup] = useState({
    group_name: '',
    alias: '',
    parent_group_id: 'PRIMARY',
    nature: 'ASSET',
    affects_gross_profit: false
  });

  const isReserved = Boolean(editingLedger?.is_reserved_system_account) || editingLedger?.system_role === 'PROFIT_AND_LOSS';

  const selectedGroup = useMemo(() => {
    if (!form.group_id) return null;
    return groups.find((g) => String(g.group_id) === String(form.group_id)) || null;
  }, [groups, form.group_id]);

  const filteredGroups = useMemo(() => {
    const q = groupSearch.trim().toLowerCase();
    const activeGroups = groups.filter((g) => g.is_active !== false);
    if (!q) return activeGroups;
    return activeGroups.filter(
      (g) =>
        (g.group_name || '').toLowerCase().includes(q) ||
        (g.hierarchy_path || '').toLowerCase().includes(q) ||
        (g.alias || '').toLowerCase().includes(q)
    );
  }, [groups, groupSearch]);

  const caps = useMemo(() => {
    if (isReserved) return { is_reserved_system_account: true };
    return selectedGroup?.capabilities || {};
  }, [selectedGroup, isReserved]);

  const effectiveNature = selectedGroup?.effective_nature || selectedGroup?.nature || '';
  const showBillByBill = Boolean(caps.supports_bill_by_bill || caps.is_sundry_debtor || caps.is_sundry_creditor);
  const showBanking = Boolean(caps.is_bank);
  const showTax = Boolean(
    caps.supports_tax_details ||
      caps.is_duties_taxes ||
      caps.is_sundry_debtor ||
      caps.is_sundry_creditor ||
      caps.is_sales ||
      caps.is_purchase ||
      effectiveNature === 'INCOME' ||
      effectiveNature === 'EXPENSE'
  );
  const showMailing = Boolean(
    caps.is_sundry_debtor ||
      caps.is_sundry_creditor ||
      caps.is_capital ||
      caps.is_loans_liability ||
      caps.is_branch_divisions ||
      caps.is_loans_advances_asset
  );
  const showCostCentres = Boolean(caps.supports_cost_centres || effectiveNature === 'INCOME' || effectiveNature === 'EXPENSE');

  const handleGroupChange = (groupId) => {
    const nextGrp = groups.find((g) => String(g.group_id) === String(groupId));
    const nextNature = nextGrp?.effective_nature || nextGrp?.nature || '';
    const nextDefaultBalType = ['ASSET', 'EXPENSE'].includes(nextNature) && !nextGrp?.capabilities?.is_bank_od ? 'DR' : 'CR';

    setForm((prev) => ({
      ...prev,
      group_id: groupId,
      opening_balance_type: editingLedger ? prev.opening_balance_type : (groupId ? nextDefaultBalType : prev.opening_balance_type),
      is_reconciliation_enabled: nextGrp?.capabilities?.is_bank ? true : prev.is_reconciliation_enabled
    }));
  };

  const handleInlineCreateGroup = async () => {
    if (!inlineGroup.group_name.trim()) {
      toast.error('Group name is required');
      return;
    }
    try {
      setInlineSaving(true);
      const isPrimary = inlineGroup.parent_group_id === 'PRIMARY';
      const payload = {
        company_id: companyId,
        group_name: inlineGroup.group_name.trim(),
        alias: inlineGroup.alias.trim() || null,
        parent_group_id: isPrimary ? null : Number(inlineGroup.parent_group_id),
        ...(isPrimary
          ? {
              nature: inlineGroup.nature,
              affects_gross_profit: ['INCOME', 'EXPENSE'].includes(inlineGroup.nature)
                ? Boolean(inlineGroup.affects_gross_profit)
                : false
            }
          : {})
      };
      const res = await accountingApi.createGroup(payload);
      const created = res.data?.data;
      toast.success(`Group "${created?.group_name || inlineGroup.group_name}" created`);
      setInlineGroupOpen(false);
      setInlineGroup({ group_name: '', alias: '', parent_group_id: 'PRIMARY', nature: 'ASSET', affects_gross_profit: false });
      if (onGroupCreated && created) {
        await onGroupCreated(created);
      }
      if (created?.group_id) {
        setForm((prev) => ({ ...prev, group_id: String(created.group_id) }));
      }
    } catch (err) {
      toast.error(err.response?.data?.message || 'Unable to create group');
    } finally {
      setInlineSaving(false);
    }
  };

  const updateNested = (section, field, value) => {
    setForm((prev) => ({
      ...prev,
      [section]: {
        ...(prev[section] || {}),
        [field]: value
      }
    }));
  };

  return (
    <div className={unconstrained ? 'space-y-3 text-xs' : 'space-y-3 text-xs max-h-[68vh] overflow-y-auto pr-1'}>
      {isReserved && (
        <div className="p-2.5 rounded-xl bg-amber-50 border border-amber-200 text-amber-800 flex items-start gap-2">
          <ShieldCheck className="w-4 h-4 shrink-0 mt-0.5 text-amber-600" />
          <div>
            <p className="font-bold">Reserved System Ledger (Under Primary)</p>
            <p className="text-[11px] text-amber-700 mt-0.5">
              Profit &amp; Loss A/c sits directly under Primary and cannot be moved to another group or posted via routine vouchers.
            </p>
          </div>
        </div>
      )}

      {alterWarning && (
        <div className="p-3 rounded-xl bg-amber-50 border border-amber-300 text-amber-900 space-y-2">
          <div className="flex items-start gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-600" />
            <div className="space-y-1">
              <p className="font-bold">Material Accounting Reclassification Detected</p>
              <ul className="list-disc pl-4 space-y-0.5 text-[11px]">
                {(alterWarning.warnings || []).map((w, idx) => (
                  <li key={idx}>{w}</li>
                ))}
              </ul>
            </div>
          </div>
          {onToggleConfirmImpact && (
            <label className="flex items-center gap-2 font-semibold text-amber-950 cursor-pointer pt-1">
              <input
                type="checkbox"
                checked={confirmImpact}
                onChange={(e) => onToggleConfirmImpact(e.target.checked)}
                className="rounded border-amber-400 text-indigo-600"
              />
              Confirm reclassification across {alterWarning.voucher_count} existing voucher line(s)
            </label>
          )}
        </div>
      )}

      {/* Primary Details */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div className="sm:col-span-2">
          <label className="block font-semibold text-slate-700 mb-1">Ledger Name *</label>
          <input
            required
            disabled={isReserved}
            name="ledger_name"
            value={form.ledger_name}
            onChange={(e) => setForm((prev) => ({ ...prev, ledger_name: e.target.value }))}
            placeholder="e.g. Office Rent Expense, HDFC Bank, Acme Traders"
            className="w-full border border-slate-200 rounded-xl px-3 py-2 text-sm bg-white disabled:bg-slate-100 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
          />
        </div>

        <div>
          <label className="block font-semibold text-slate-700 mb-1">Alias (Optional)</label>
          <input
            name="alias"
            value={form.alias}
            onChange={(e) => setForm((prev) => ({ ...prev, alias: e.target.value }))}
            placeholder="Short name or search alias"
            className="w-full border border-slate-200 rounded-xl px-3 py-2 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
          />
        </div>

        <div>
          <label className="block font-semibold text-slate-700 mb-1">Ledger Code</label>
          <input
            disabled={isReserved}
            name="ledger_code"
            value={form.ledger_code}
            onChange={(e) => setForm((prev) => ({ ...prev, ledger_code: e.target.value.toUpperCase() }))}
            placeholder="Auto-generated if blank"
            className="w-full border border-slate-200 rounded-xl px-3 py-2 text-sm font-mono bg-white disabled:bg-slate-100 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
          />
        </div>

        {/* Under — Hierarchical Group Selector + Inline Create (Alt+C) */}
        <div
          className="sm:col-span-2"
          onKeyDown={(e) => {
            if (e.altKey && e.key.toLowerCase() === 'c' && !isReserved) {
              e.preventDefault();
              setInlineGroupOpen((v) => !v);
            }
          }}
        >
          <div className="flex items-center justify-between mb-1">
            <label className="font-semibold text-slate-700">Under (Accounting Group) *</label>
            {!isReserved && companyId && (
              <button
                type="button"
                onClick={() => setInlineGroupOpen((v) => !v)}
                className="text-[11px] font-semibold text-indigo-600 hover:text-indigo-800 inline-flex items-center gap-1"
                title="Create new accounting group inline (Alt+C)"
              >
                <Plus className="w-3 h-3" /> New Group (Alt+C)
              </button>
            )}
          </div>

          {isReserved ? (
            <div className="w-full border border-slate-200 rounded-xl px-3 py-2 text-sm bg-slate-100 text-slate-700 font-medium">
              Primary (Reserved System Ledger)
            </div>
          ) : (
            <div className="space-y-1.5">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-2.5" />
                <input
                  type="text"
                  value={groupSearch}
                  onChange={(e) => setGroupSearch(e.target.value)}
                  placeholder="Filter hierarchical groups..."
                  className="w-full pl-8 pr-3 py-1.5 border border-slate-200 rounded-lg text-xs bg-slate-50/70 focus:bg-white focus:outline-none focus:ring-1 focus:ring-indigo-500/30"
                />
              </div>
              <select
                required
                name="group_id"
                value={form.group_id}
                onChange={(e) => handleGroupChange(e.target.value)}
                className="w-full border border-slate-200 rounded-xl px-3 py-2 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
              >
                <option value="">Select Under Accounting Group...</option>
                {filteredGroups.map((g) => (
                  <option key={g.group_id} value={g.group_id}>
                    {`${'— '.repeat(Math.min(g.depth || 0, 6))}${g.group_name} (${g.hierarchy_path || g.group_name}) · ${g.effective_nature || g.nature}`}
                  </option>
                ))}
              </select>
            </div>
          )}

          {selectedGroup && !isReserved && (
            <div className="mt-1.5 px-2.5 py-2 rounded-lg bg-[#f0f7ff] border border-[#bae6fd] text-[11px] text-slate-700 space-y-1">
              <div className="flex flex-wrap items-center gap-1 font-semibold text-[#0369a1]">
                <FolderTree className="w-3 h-3 shrink-0" />
                {String(selectedGroup.hierarchy_path || selectedGroup.group_name)
                  .split('>')
                  .map((s) => s.trim())
                  .filter(Boolean)
                  .map((seg, idx, arr) => (
                    <span key={`${seg}-${idx}`} className="inline-flex items-center gap-1">
                      <span>{seg}</span>
                      {idx < arr.length - 1 && <span className="text-slate-400">→</span>}
                    </span>
                  ))}
              </div>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-slate-600">
                <span>Nature: <strong className="text-slate-900">{selectedGroup.effective_nature || selectedGroup.nature}</strong></span>
                <span>Report: <strong className="text-slate-900">{selectedGroup.report_type === 'PROFIT_AND_LOSS' ? 'Profit & Loss' : 'Balance Sheet'}</strong></span>
                {selectedGroup.primary_group_name && (
                  <span>Primary: <strong className="text-slate-900">{selectedGroup.primary_group_name}</strong></span>
                )}
              </div>
            </div>
          )}

          {/* Inline Group Quick-Create Box */}
          {inlineGroupOpen && !isReserved && (
            <div className="mt-2 p-3 rounded-xl bg-slate-50 border border-indigo-200 space-y-2">
              <p className="text-[11px] font-bold uppercase tracking-wider text-indigo-700">Quick Create Accounting Group</p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <input
                  type="text"
                  value={inlineGroup.group_name}
                  onChange={(e) => setInlineGroup((prev) => ({ ...prev, group_name: e.target.value }))}
                  placeholder="Subgroup / Primary Group Name *"
                  className="border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs bg-white"
                />
                <select
                  value={inlineGroup.parent_group_id}
                  onChange={(e) => setInlineGroup((prev) => ({ ...prev, parent_group_id: e.target.value }))}
                  className="border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs bg-white"
                >
                  <option value="PRIMARY">Primary (Root Group)</option>
                  {groups.filter((g) => g.is_active !== false).map((g) => (
                    <option key={g.group_id} value={g.group_id}>
                      {g.hierarchy_path || g.group_name}
                    </option>
                  ))}
                </select>
                {inlineGroup.parent_group_id === 'PRIMARY' && (
                  <>
                    <select
                      value={inlineGroup.nature}
                      onChange={(e) => setInlineGroup((prev) => ({ ...prev, nature: e.target.value }))}
                      className="border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs bg-white"
                    >
                      {NATURES.map((n) => (
                        <option key={n} value={n}>{n}</option>
                      ))}
                    </select>
                    {['INCOME', 'EXPENSE'].includes(inlineGroup.nature) && (
                      <label className="flex items-center gap-1.5 text-xs text-slate-700 px-1">
                        <input
                          type="checkbox"
                          checked={inlineGroup.affects_gross_profit}
                          onChange={(e) => setInlineGroup((prev) => ({ ...prev, affects_gross_profit: e.target.checked }))}
                        />
                        Affects Gross Profits?
                      </label>
                    )}
                  </>
                )}
              </div>
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setInlineGroupOpen(false)}
                  className="px-2.5 py-1 text-xs border border-slate-200 rounded-lg bg-white hover:bg-slate-100"
                >
                  Close
                </button>
                <button
                  type="button"
                  disabled={inlineSaving}
                  onClick={handleInlineCreateGroup}
                  className="px-3 py-1 text-xs bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg font-semibold disabled:opacity-50"
                >
                  {inlineSaving ? 'Creating...' : 'Save Group'}
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Opening Balance & Date */}
        <div>
          <label className="block font-semibold text-slate-700 mb-1">Opening Balance (₹)</label>
          <div className="flex">
            <input
              type="number"
              min="0"
              step="0.01"
              name="opening_balance"
              value={form.opening_balance}
              onChange={(e) => setForm((prev) => ({ ...prev, opening_balance: e.target.value }))}
              placeholder="0.00"
              className="w-full border border-slate-200 rounded-l-xl px-3 py-2 text-sm font-mono bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
            />
            <select
              name="opening_balance_type"
              value={form.opening_balance_type}
              onChange={(e) => setForm((prev) => ({ ...prev, opening_balance_type: e.target.value }))}
              className="border border-l-0 border-slate-200 rounded-r-xl px-3 text-sm font-bold bg-slate-50 focus:outline-none"
            >
              <option value="DR">DR</option>
              <option value="CR">CR</option>
            </select>
          </div>
        </div>

        <div>
          <label className="block font-semibold text-slate-700 mb-1">Opening Balance As On</label>
          <input
            type="date"
            name="opening_balance_date"
            value={form.opening_balance_date}
            onChange={(e) => setForm((prev) => ({ ...prev, opening_balance_date: e.target.value }))}
            className="w-full border border-slate-200 rounded-xl px-3 py-2 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
          />
        </div>
      </div>

      {/* Conditional Accounting Behaviour Details */}
      {showBillByBill && (
        <div className="p-3 rounded-xl border border-slate-200 bg-slate-50/70 space-y-2.5">
          <p className="text-[11px] font-bold uppercase tracking-wider text-slate-600">Bill-wise &amp; Credit Terms</p>
          <label className="flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer">
            <input
              type="checkbox"
              checked={form.maintain_bill_by_bill}
              onChange={(e) => setForm((prev) => ({ ...prev, maintain_bill_by_bill: e.target.checked }))}
              className="rounded border-slate-300 text-indigo-600"
            />
            Maintain balances bill-by-bill
          </label>
          <div className="grid grid-cols-2 gap-2.5">
            <div>
              <label className="block text-[11px] font-semibold text-slate-600 mb-1">Default Credit Period (Days)</label>
              <input
                type="number"
                min="0"
                value={form.default_credit_period_days}
                onChange={(e) => setForm((prev) => ({ ...prev, default_credit_period_days: e.target.value }))}
                className="w-full border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs bg-white"
              />
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-slate-600 mb-1">Credit Limit (₹)</label>
              <input
                type="number"
                min="0"
                step="0.01"
                value={form.credit_limit}
                onChange={(e) => setForm((prev) => ({ ...prev, credit_limit: e.target.value }))}
                className="w-full border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs bg-white"
              />
            </div>
          </div>
        </div>
      )}

      {showBanking && (
        <div className="p-3 rounded-xl border border-slate-200 bg-slate-50/70 space-y-2.5">
          <div className="flex items-center justify-between">
            <p className="text-[11px] font-bold uppercase tracking-wider text-slate-600">Banking Configuration</p>
            <label className="flex items-center gap-1.5 text-[11px] font-medium text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={form.is_reconciliation_enabled}
                onChange={(e) => setForm((prev) => ({ ...prev, is_reconciliation_enabled: e.target.checked }))}
                className="rounded border-slate-300 text-indigo-600"
              />
              Enable Bank Reconciliation
            </label>
          </div>
          <div className="grid grid-cols-2 gap-2.5">
            <input
              type="text"
              placeholder="Bank Name"
              value={form.banking_details?.bank_name || ''}
              onChange={(e) => updateNested('banking_details', 'bank_name', e.target.value)}
              className="border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs bg-white"
            />
            <input
              type="text"
              placeholder="Account Number"
              value={form.banking_details?.account_number || ''}
              onChange={(e) => updateNested('banking_details', 'account_number', e.target.value)}
              className="border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs font-mono bg-white"
            />
            <input
              type="text"
              placeholder="IFSC Code"
              value={form.banking_details?.ifsc_code || ''}
              onChange={(e) => updateNested('banking_details', 'ifsc_code', e.target.value.toUpperCase())}
              className="border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs font-mono bg-white"
            />
            <select
              value={form.banking_details?.account_type || (caps.is_bank_od ? 'OVERDRAFT' : 'CURRENT')}
              onChange={(e) => updateNested('banking_details', 'account_type', e.target.value)}
              className="border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs bg-white"
            >
              <option value="CURRENT">Current A/c</option>
              <option value="SAVINGS">Savings A/c</option>
              <option value="OVERDRAFT">Bank OD A/c</option>
              <option value="CASH_CREDIT">Cash Credit</option>
            </select>
          </div>
        </div>
      )}

      {showTax && (
        <div className="p-3 rounded-xl border border-slate-200 bg-slate-50/70 space-y-2.5">
          <p className="text-[11px] font-bold uppercase tracking-wider text-slate-600">Taxation &amp; Statutory Details</p>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            <select
              value={form.tax_type || 'NONE'}
              onChange={(e) => setForm((prev) => ({ ...prev, tax_type: e.target.value }))}
              className="border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs bg-white"
            >
              <option value="NONE">Tax Type: None / N/A</option>
              <option value="GST">GST (Composite/General)</option>
              <option value="CGST">CGST</option>
              <option value="SGST">SGST</option>
              <option value="IGST">IGST</option>
              <option value="CESS">CESS</option>
              <option value="TDS">TDS</option>
              <option value="TCS">TCS</option>
            </select>
            <input
              type="text"
              placeholder="GSTIN / UIN"
              value={form.tax_details?.gstin || ''}
              onChange={(e) => updateNested('tax_details', 'gstin', e.target.value.toUpperCase())}
              className="border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs font-mono bg-white"
            />
            <input
              type="text"
              placeholder="PAN / IT No."
              value={form.tax_details?.pan || ''}
              onChange={(e) => updateNested('tax_details', 'pan', e.target.value.toUpperCase())}
              className="border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs font-mono bg-white"
            />
          </div>
        </div>
      )}

      {showMailing && (
        <div className="p-3 rounded-xl border border-slate-200 bg-slate-50/70 space-y-2">
          <p className="text-[11px] font-bold uppercase tracking-wider text-slate-600">Mailing Details</p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <input
              type="text"
              placeholder="Contact Person"
              value={form.mailing_details?.contact_person || ''}
              onChange={(e) => updateNested('mailing_details', 'contact_person', e.target.value)}
              className="border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs bg-white"
            />
            <input
              type="text"
              placeholder="Phone / Mobile"
              value={form.mailing_details?.phone || ''}
              onChange={(e) => updateNested('mailing_details', 'phone', e.target.value)}
              className="border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs bg-white"
            />
            <input
              type="text"
              placeholder="Address"
              value={form.mailing_details?.address || ''}
              onChange={(e) => updateNested('mailing_details', 'address', e.target.value)}
              className="sm:col-span-2 border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs bg-white"
            />
            <input
              type="text"
              placeholder="State"
              value={form.mailing_details?.state || ''}
              onChange={(e) => updateNested('mailing_details', 'state', e.target.value)}
              className="border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs bg-white"
            />
            <input
              type="text"
              placeholder="Pincode"
              value={form.mailing_details?.pincode || ''}
              onChange={(e) => updateNested('mailing_details', 'pincode', e.target.value)}
              className="border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs bg-white"
            />
          </div>
        </div>
      )}

      {showCostCentres && (
        <label className="flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer px-1">
          <input
            type="checkbox"
            checked={form.is_cost_centres_applicable}
            onChange={(e) => setForm((prev) => ({ ...prev, is_cost_centres_applicable: e.target.checked }))}
            className="rounded border-slate-300 text-indigo-600"
          />
          Cost Centres are applicable
        </label>
      )}

      <div>
        <label className="block font-semibold text-slate-700 mb-1">Notes / Particulars</label>
        <textarea
          name="notes"
          rows={2}
          value={form.notes}
          onChange={(e) => setForm((prev) => ({ ...prev, notes: e.target.value }))}
          placeholder="Optional details or remarks..."
          className="w-full border border-slate-200 rounded-xl px-3 py-2 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
        />
      </div>
    </div>
  );
}
