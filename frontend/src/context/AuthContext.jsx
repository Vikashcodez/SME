import React, { createContext, useState, useContext, useEffect, useCallback } from 'react';
import { auth } from '../services/api';
import toast from 'react-hot-toast';

const AuthContext = createContext();

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within AuthProvider');
  }
  return context;
};

const clearTenantStorage = () => {
  Object.keys(localStorage).forEach((k) => {
    if (
      k === 'token' ||
      k === 'user' ||
      k === 'active_fy_id' ||
      k.startsWith('active_branch_id_') ||
      k.startsWith('active_fy_id_')
    ) {
      localStorage.removeItem(k);
    }
  });
  sessionStorage.clear();
};

const normalizeUserFlags = (raw) => {
  if (!raw || typeof raw !== 'object') return null;
  const canonical =
    raw.canonical_role ||
    (raw.is_super_admin || raw.role === 'super_admin'
      ? 'SUPER_ADMIN'
      : raw.is_company_admin || raw.role === 'company_admin' || raw.role === 'Company Admin'
      ? 'COMPANY_ADMIN'
      : raw.is_branch_admin || raw.is_baranch_admin || raw.role === 'branch_admin' || raw.role === 'Branch Admin'
      ? 'BRANCH_ADMIN'
      : 'EMPLOYEE');

  const isSuperAdmin = canonical === 'SUPER_ADMIN';
  const isCompanyAdmin = canonical === 'COMPANY_ADMIN';
  const isBranchAdmin = canonical === 'BRANCH_ADMIN';
  const isEmployee = canonical === 'EMPLOYEE';

  return {
    ...raw,
    canonical_role: canonical,
    is_super_admin: isSuperAdmin,
    is_company_admin: isCompanyAdmin,
    is_branch_admin: isBranchAdmin,
    is_baranch_admin: isBranchAdmin,
    is_employee: isEmployee,
    role: isSuperAdmin ? 'super_admin' : isCompanyAdmin ? 'company_admin' : isBranchAdmin ? 'branch_admin' : 'employee'
  };
};

export const AuthProvider = ({ children }) => {
  const [user, setUser] = useState(null);
  const [token, setToken] = useState(() => localStorage.getItem('token'));
  const [loading, setLoading] = useState(true);
  const [role, setRole] = useState(null);

  const performLocalClear = useCallback(() => {
    setToken(null);
    setUser(null);
    setRole(null);
    clearTenantStorage();
  }, []);

  const logout = useCallback(async ({ silent = false } = {}) => {
    try {
      if (localStorage.getItem('token')) {
        await auth.logout();
      }
    } catch {
      // Ignore server revocation errors if session already expired
    }
    performLocalClear();
    if (!silent) {
      toast.success('Logged out successfully');
    }
  }, [performLocalClear]);

  const verifyToken = useCallback(async () => {
    try {
      const response = await auth.verify();
      if (response.data?.success && response.data?.data?.user) {
        const userData = normalizeUserFlags(response.data.data.user);
        setUser(userData);
        setRole(userData.role);
        localStorage.setItem('user', JSON.stringify(userData));
      } else {
        performLocalClear();
      }
    } catch (error) {
      console.error('Token verification failed:', error);
      performLocalClear();
    } finally {
      setLoading(false);
    }
  }, [performLocalClear]);

  useEffect(() => {
    if (token) {
      const storedUser = localStorage.getItem('user');
      if (storedUser) {
        try {
          const userData = normalizeUserFlags(JSON.parse(storedUser));
          setUser(userData);
          setRole(userData?.role || null);
        } catch {
          performLocalClear();
        }
      }
      verifyToken();
    } else {
      setLoading(false);
    }
  }, [token, verifyToken, performLocalClear]);

  const login = async (email, password) => {
    try {
      clearTenantStorage();
      const response = await auth.login({ email, password });
      if (response.data.success) {
        const { token: nextToken, user: rawUser } = response.data.data;
        const userData = normalizeUserFlags(rawUser);

        setToken(nextToken);
        setUser(userData);
        setRole(userData.role);
        localStorage.setItem('token', nextToken);
        localStorage.setItem('user', JSON.stringify(userData));
        toast.success('Login successful!');
        return { success: true, user: userData };
      }
      return { success: false, message: response.data?.message || 'Login failed' };
    } catch (error) {
      const message = error.response?.data?.message || 'Login failed';
      toast.error(message);
      return { success: false, message };
    }
  };

  const canonicalRole = user?.canonical_role || null;
  const isSuperAdmin = canonicalRole === 'SUPER_ADMIN';
  const isCompanyAdmin = canonicalRole === 'COMPANY_ADMIN';
  const isBranchAdmin = canonicalRole === 'BRANCH_ADMIN';
  const isEmployee = canonicalRole === 'EMPLOYEE';

  const value = {
    user,
    token,
    role,
    canonicalRole,
    loading,
    login,
    logout,
    isAuthenticated: !!token && !!user,
    isSuperAdmin,
    isCompanyAdmin,
    isBranchAdmin,
    isEmployee,
  };

  return (
    <AuthContext.Provider value={value}>
      {children}
    </AuthContext.Provider>
  );
};
