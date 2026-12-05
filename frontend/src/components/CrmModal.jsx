import React, { useEffect } from 'react';
import { X } from 'lucide-react';

const SIZE_CLASSES = {
  sm: 'max-w-md',
  md: 'max-w-lg',
  lg: 'max-w-2xl',
  xl: 'max-w-4xl',
  '2xl': 'max-w-6xl'
};

/**
 * Reusable LeadSquared-style enterprise popup modal & slide-over quick view.
 * Supports ESC key dismissal, backdrop click dismissal, sticky light-blue header,
 * internally scrolling body, and optional sticky footer actions.
 */
const CrmModal = ({
  isOpen,
  onClose,
  title,
  subtitle,
  badge,
  icon: Icon,
  size = 'md',
  slideOver = false,
  footer = null,
  children
}) => {
  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e) => {
      if (e.key === 'Escape') onClose?.();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const widthClass = SIZE_CLASSES[size] || SIZE_CLASSES.md;

  return (
    <div
      className={`crm-modal-backdrop ${slideOver ? 'crm-modal-drawer' : ''}`}
      onMouseDown={() => onClose?.()}
      role="dialog"
      aria-modal="true"
    >
      <div
        className={`crm-modal-dialog ${widthClass} ${slideOver ? 'crm-modal-drawer-panel' : ''}`}
        onMouseDown={(e) => e.stopPropagation()}
      >
        {/* Light-blue LeadSquared modal header */}
        <div className="crm-modal-header">
          <div className="flex items-center gap-2.5 min-w-0">
            {Icon && (
              <div className="w-8 h-8 rounded-lg bg-[#e0f2fe] text-[#0284c7] border border-[#bae6fd] flex items-center justify-center shrink-0">
                <Icon className="w-4 h-4" />
              </div>
            )}
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h3 className="text-sm font-bold text-slate-900 tracking-tight truncate">
                  {title}
                </h3>
                {badge && (
                  <span className="px-2 py-0.5 rounded-full bg-[#e0f2fe] text-[#0369a1] border border-[#bae6fd] text-[10px] font-bold uppercase tracking-wider shrink-0">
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
            aria-label="Close modal"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Scrollable Content */}
        <div className="crm-modal-body">{children}</div>

        {/* Optional Sticky Footer */}
        {footer && <div className="crm-modal-footer">{footer}</div>}
      </div>
    </div>
  );
};

export default CrmModal;
