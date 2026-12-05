import React, { useEffect } from 'react';
import { ArrowLeft, X } from 'lucide-react';

const SIZE_CLASSES = {
  sm: 'max-w-3xl',
  md: 'max-w-4xl',
  lg: 'max-w-5xl',
  xl: 'max-w-6xl',
  '2xl': 'max-w-7xl'
};

/**
 * Universal Tally-style Page Container (replaces cramped floating popup modals).
 * Renders inside the main workspace pane cleanly with breadcrumb bar, sticky header,
 * full-form/table surface, and bottom Tally keyboard hints (Esc: Back, Ctrl+A: Save).
 */
const CrmModal = ({
  isOpen,
  onClose,
  title,
  subtitle,
  badge,
  icon: Icon,
  size = 'lg',
  slideOver = false,
  footer = null,
  children
}) => {
  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose?.();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const widthClass = SIZE_CLASSES[size] || SIZE_CLASSES.lg;

  return (
    <div
      className={`crm-modal-backdrop ${slideOver ? 'crm-modal-drawer' : ''}`}
      data-tally-page-modal="true"
      role="region"
      aria-label={title || 'Workspace Form'}
    >
      <div
        className={`crm-modal-dialog ${widthClass} ${slideOver ? 'crm-modal-drawer-panel' : ''}`}
        onMouseDown={(e) => e.stopPropagation()}
      >
        {/* Tally Top Screen Bar */}
        <div className="crm-modal-header">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={onClose}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-white border border-[#bae6fd] text-[#0369a1] hover:bg-[#e0f2fe] text-[11px] font-bold transition shrink-0"
              title="Back / Quit Screen (Esc)"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>Esc: Back</span>
            </button>

            {Icon && (
              <div className="w-8 h-8 rounded-md bg-[#e0f2fe] text-[#0284c7] border border-[#bae6fd] flex items-center justify-center shrink-0">
                <Icon className="w-4 h-4" />
              </div>
            )}

            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h2 className="text-sm sm:text-base font-bold text-slate-900 tracking-tight truncate">
                  {title}
                </h2>
                {badge && (
                  <span className="px-2 py-0.5 rounded bg-[#e0f2fe] text-[#0369a1] border border-[#bae6fd] text-[10px] font-bold uppercase tracking-wider shrink-0">
                    {badge}
                  </span>
                )}
              </div>
              {subtitle && (
                <p className="text-[11.5px] text-slate-500 truncate mt-0.5">{subtitle}</p>
              )}
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="w-7 h-7 rounded-md flex items-center justify-center text-slate-400 hover:text-slate-700 hover:bg-blue-100/60 transition shrink-0"
            aria-label="Close Screen"
            title="Quit (Esc)"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Full Workspace Form / Content Body */}
        <div className="crm-modal-body">{children}</div>

        {/* Persistent Action + Keyboard Hint Footer */}
        <div className="crm-modal-footer">
          <div className="hidden sm:flex items-center gap-3 text-[10.5px] text-slate-500 font-medium">
            <span><kbd className="px-1 py-0.5 bg-white border border-slate-300 rounded font-mono text-[10px]">Enter</kbd> Next Field</span>
            <span><kbd className="px-1 py-0.5 bg-white border border-slate-300 rounded font-mono text-[10px]">Backspace</kbd> Prev Field</span>
            <span><kbd className="px-1 py-0.5 bg-white border border-slate-300 rounded font-mono text-[10px]">Ctrl+A</kbd> Save</span>
            <span><kbd className="px-1 py-0.5 bg-white border border-slate-300 rounded font-mono text-[10px]">Esc</kbd> Back</span>
          </div>
          {footer && <div className="flex items-center gap-2 ml-auto">{footer}</div>}
        </div>
      </div>
    </div>
  );
};

export default CrmModal;
