import React from 'react';

const TectumFooter = ({ leftText, hints = [], rightContent = null }) => {
  return (
    <footer className="mt-4 bg-white/90 border border-[#dbe7f5] rounded-lg px-4 py-2 flex flex-wrap items-center justify-between gap-3 text-[12px] text-slate-600">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
        {leftText && (
          <>
            <span className="font-semibold text-[#0f2544]">{leftText}</span>
            {hints.length > 0 && <span className="text-slate-300">|</span>}
          </>
        )}
        {hints.map((hint, idx) => (
          <React.Fragment key={`${hint.label}-${idx}`}>
            {idx > 0 && <span className="text-slate-300 hidden sm:inline">|</span>}
            <span className="inline-flex items-center gap-1.5">
              <span className="inline-flex items-center gap-1">
                {(hint.keys || []).map((k, kIdx) => (
                  <kbd
                    key={`${k}-${kIdx}`}
                    className="min-w-[22px] px-1.5 py-0.5 text-center rounded bg-[#f8fbff] border border-[#d6e2f0] text-[#0f2544] font-mono text-[11px] font-semibold leading-tight"
                  >
                    {k}
                  </kbd>
                ))}
              </span>
              <span className="text-slate-600">{hint.label}</span>
            </span>
          </React.Fragment>
        ))}
      </div>
      {rightContent && <div className="flex items-center gap-2 shrink-0">{rightContent}</div>}
    </footer>
  );
};

export default TectumFooter;
