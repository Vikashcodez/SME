/**
 * Shared Indian currency, number, and date formatters for TectumSME.
 */

export const formatINR = (val, { decimals = 2, showZeroDecimals = true } = {}) => {
  const num = Number(val || 0);
  const abs = Math.abs(num);
  const formatted = abs.toLocaleString('en-IN', {
    minimumFractionDigits: showZeroDecimals ? decimals : 0,
    maximumFractionDigits: decimals
  });
  return `${num < 0 ? '-' : ''}₹${formatted}`;
};

export const formatAmount = (val, { decimals = 2, dashIfZero = false } = {}) => {
  const num = Number(val || 0);
  if (dashIfZero && Math.abs(num) < 0.005) return '—';
  const abs = Math.abs(num);
  const formatted = abs.toLocaleString('en-IN', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals
  });
  return `${num < 0 ? '-' : ''}${formatted}`;
};

export const formatDisplayDate = (dateStr) => {
  if (!dateStr) return '—';
  const normalized = String(dateStr).split('T')[0];
  const d = new Date(`${normalized}T00:00:00`);
  if (Number.isNaN(d.getTime())) return String(dateStr);
  return d.toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric'
  });
};

export const formatPeriodRange = (fromDate, toDate) => {
  if (!fromDate && !toDate) return '—';
  return `${formatDisplayDate(fromDate)} – ${formatDisplayDate(toDate)}`;
};

export const downloadCsv = (filename, headers, rows) => {
  const escapeCell = (cell) => {
    const str = cell === null || cell === undefined ? '' : String(cell);
    if (/[",\n\r]/.test(str)) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  };
  const lines = [
    headers.map(escapeCell).join(','),
    ...rows.map((r) => r.map(escapeCell).join(','))
  ];
  const blob = new Blob(['\uFEFF' + lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
};
