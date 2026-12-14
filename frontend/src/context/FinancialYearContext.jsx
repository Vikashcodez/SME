import React, { createContext, useContext, useState, useEffect, useCallback, useMemo } from 'react';
import { useAuth } from './AuthContext';
import { accounting as accountingApi } from '../services/api';
import toast from 'react-hot-toast';

const FinancialYearContext = createContext(null);

export const useFinancialYear = () => {
  const ctx = useContext(FinancialYearContext);
  if (!ctx) {
    throw new Error('useFinancialYear must be used within FinancialYearProvider');
  }
  return ctx;
};

export const FinancialYearProvider = ({ children }) => {
  const { user, isAuthenticated, isBranchAdmin } = useAuth();
  const companyId = user?.company_id;

  const [financialYears, setFinancialYears] = useState([]);
  const [selectedFyId, setSelectedFyId] = useState(() => localStorage.getItem('active_fy_id') || '');
  const [loadingFY, setLoadingFY] = useState(false);

  const refreshFinancialYears = useCallback(async () => {
    if (!isAuthenticated || !companyId || !isBranchAdmin) {
      setFinancialYears([]);
      return [];
    }
    try {
      setLoadingFY(true);
      const res = await accountingApi.getFinancialYears({ company_id: companyId });
      const list = res.data?.data || [];
      setFinancialYears(list);

      const serverCurrent = list.find(fy => fy.is_current);
      const storedMatch = list.find(fy => String(fy.financial_year_id) === String(localStorage.getItem(`active_fy_id_${companyId}`)));
      const preferred = serverCurrent || storedMatch || list[0];
      if (preferred) {
        const nextId = String(preferred.financial_year_id);
        setSelectedFyId(nextId);
        localStorage.setItem(`active_fy_id_${companyId}`, nextId);
      }
      return list;
    } catch (err) {
      console.error('Failed to load financial years:', err);
      return [];
    } finally {
      setLoadingFY(false);
    }
  }, [isAuthenticated, companyId]);

  useEffect(() => {
    refreshFinancialYears();
  }, [refreshFinancialYears]);

  const activeFY = useMemo(() => {
    if (financialYears.length === 0) return null;
    return (
      financialYears.find(fy => String(fy.financial_year_id) === String(selectedFyId)) ||
      financialYears.find(fy => fy.is_current) ||
      financialYears[0]
    );
  }, [financialYears, selectedFyId]);

  const switchFinancialYear = useCallback(async (financialYearId, persistToServer = true) => {
    const idStr = String(financialYearId);
    setSelectedFyId(idStr);
    if (companyId) {
      localStorage.setItem(`active_fy_id_${companyId}`, idStr);
    }

    if (persistToServer && financialYearId) {
      try {
        const res = await accountingApi.setCurrentFinancialYear(financialYearId, { company_id: companyId });
        if (res.data?.success) {
          toast.success(res.data.message || 'Active Financial Year switched');
          await refreshFinancialYears();
        }
      } catch (err) {
        console.error('Failed to switch financial year on server:', err);
      }
    }
  }, [companyId, refreshFinancialYears]);

  const getDefaultRangeForFY = useCallback((fy = activeFY) => {
    const today = new Date().toISOString().split('T')[0];
    if (!fy) {
      const yr = new Date().getFullYear();
      const startYr = new Date().getMonth() >= 3 ? yr : yr - 1;
      return { fromDate: `${startYr}-04-01`, toDate: today, asOnDate: today };
    }
    const start = fy.start_date;
    const end = fy.end_date;
    const insideFY = today >= start && today <= end;
    return {
      fromDate: start,
      toDate: insideFY ? today : end,
      asOnDate: insideFY ? today : end
    };
  }, [activeFY]);

  const clampDateToFY = useCallback((dateStr, fy = activeFY) => {
    if (!fy?.start_date || !fy?.end_date) return dateStr || getDefaultRangeForFY(fy).asOnDate;
    const start = String(fy.start_date).slice(0, 10);
    const end = String(fy.end_date).slice(0, 10);
    const clean = dateStr ? String(dateStr).slice(0, 10) : '';
    if (!clean || clean < start || clean > end) {
      return getDefaultRangeForFY(fy).asOnDate;
    }
    return clean;
  }, [activeFY, getDefaultRangeForFY]);

  const value = {
    financialYears,
    activeFY,
    loadingFY,
    refreshFinancialYears,
    switchFinancialYear,
    getDefaultRangeForFY,
    clampDateToFY
  };

  return (
    <FinancialYearContext.Provider value={value}>
      {children}
    </FinancialYearContext.Provider>
  );
};

export default FinancialYearContext;
