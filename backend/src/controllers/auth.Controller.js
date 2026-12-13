import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import pool from '../config/database.js';
import { config } from '../config/env.js';
import { CANONICAL_ROLES, deriveCanonicalRole } from '../middleware/auth.js';

const SUPER_ADMIN = {
    email: config.superAdmin.email,
    password: config.superAdmin.password,
    role: config.superAdmin.role || 'super_admin'
};

const timingSafeStringCompare = (a, b) => {
    const hashA = crypto.createHash('sha256').update(String(a ?? ''), 'utf8').digest();
    const hashB = crypto.createHash('sha256').update(String(b ?? ''), 'utf8').digest();
    return crypto.timingSafeEqual(hashA, hashB);
};

const parseExpireMs = (expireStr) => {
    if (typeof expireStr === 'number') return expireStr * 1000;
    const raw = String(expireStr || '7d').trim();
    const match = raw.match(/^(\d+)([smhd])$/i);
    if (!match) return 7 * 24 * 60 * 60 * 1000;
    const num = Number(match[1]);
    const unit = match[2].toLowerCase();
    const mult = unit === 's' ? 1000 : unit === 'm' ? 60000 : unit === 'h' ? 3600000 : 86400000;
    return num * mult;
};

// Login - Authenticates Super Admin (.env), Company Admin, Branch Admin, or Employee
export const login = async (req, res) => {
    try {
        const rawEmail = String(req.body?.email || '').trim();
        const password = String(req.body?.password || '');

        if (!rawEmail || !password) {
            return res.status(400).json({
                success: false,
                message: 'Please provide email and password'
            });
        }

        const emailLower = rawEmail.toLowerCase();
        const superAdminEmailLower = String(SUPER_ADMIN.email || '').trim().toLowerCase();

        // 1. Check Platform Super Admin (.env credentials)
        if (superAdminEmailLower && emailLower === superAdminEmailLower) {
            if (!timingSafeStringCompare(password, SUPER_ADMIN.password)) {
                return res.status(401).json({
                    success: false,
                    message: 'Invalid credentials'
                });
            }

            const sessionId = crypto.randomUUID();
            const expiresAt = new Date(Date.now() + parseExpireMs(config.jwt.expire));

            await pool.query(
                `INSERT INTO user_sessions (session_id, user_type, employee_id, email, canonical_role, company_id, branch_id, expires_at)
                 VALUES ($1, 'SUPER_ADMIN', NULL, $2, $3, NULL, NULL, $4)`,
                [sessionId, SUPER_ADMIN.email, CANONICAL_ROLES.SUPER_ADMIN, expiresAt]
            );

            const tokenPayload = {
                session_id: sessionId,
                user_id: 'SUPER_ADMIN',
                email: SUPER_ADMIN.email,
                role: SUPER_ADMIN.role,
                canonical_role: CANONICAL_ROLES.SUPER_ADMIN,
                is_super_admin: true,
                is_company_admin: false,
                is_branch_admin: false,
                is_baranch_admin: false,
                is_employee: false,
                company_id: null,
                branch_id: null
            };

            const token = jwt.sign(tokenPayload, config.jwt.secret, { expiresIn: config.jwt.expire });

            return res.status(200).json({
                success: true,
                message: 'Login successful',
                data: {
                    token,
                    user: {
                        user_id: 'SUPER_ADMIN',
                        session_id: sessionId,
                        email: SUPER_ADMIN.email,
                        role: SUPER_ADMIN.role,
                        canonical_role: CANONICAL_ROLES.SUPER_ADMIN,
                        is_super_admin: true,
                        is_company_admin: false,
                        is_branch_admin: false,
                        is_baranch_admin: false,
                        is_employee: false,
                        company_id: null,
                        branch_id: null
                    }
                }
            });
        }

        // 2. Database lookup for Company Admin / Branch Admin / Employee
        const employeeResult = await pool.query(
            `SELECT
                e.employee_id,
                e.company_id,
                e.branch_id,
                e.first_name,
                e.last_name,
                e.employee_code,
                e.email,
                e.phone_number,
                e.password,
                e.is_company_admin,
                e.is_baranch_admin,
                e.is_active AS employee_active,
                e.token_version,
                e.role,
                e.department,
                c.company_name,
                c.company_code,
                c.company_type,
                c.logo_url,
                c.is_active AS company_active,
                b.branch_name,
                b.branch_code,
                b.is_active AS branch_active
             FROM employees e
             INNER JOIN companies c ON e.company_id = c.company_id
             LEFT JOIN branches b ON e.branch_id = b.branch_id
             WHERE LOWER(TRIM(e.email)) = $1
             LIMIT 1`,
            [emailLower]
        );

        const employee = employeeResult.rows[0];
        if (!employee) {
            return res.status(401).json({
                success: false,
                message: 'Invalid credentials'
            });
        }

        const isPasswordValid = await bcrypt.compare(password, employee.password);
        if (!isPasswordValid) {
            return res.status(401).json({
                success: false,
                message: 'Invalid credentials'
            });
        }

        if (employee.employee_active === false) {
            return res.status(403).json({
                success: false,
                message: 'Your account has been deactivated. Contact your administrator.'
            });
        }

        if (employee.company_active === false) {
            return res.status(403).json({
                success: false,
                message: 'Your company account is inactive. Contact platform support.'
            });
        }

        const canonicalRole = deriveCanonicalRole(employee);
        const isCompanyAdmin = canonicalRole === CANONICAL_ROLES.COMPANY_ADMIN;
        const isBranchAdmin = canonicalRole === CANONICAL_ROLES.BRANCH_ADMIN;
        const isEmployee = canonicalRole === CANONICAL_ROLES.EMPLOYEE;

        if ((isBranchAdmin || isEmployee) && !employee.branch_id) {
            return res.status(403).json({
                success: false,
                message: 'Your account is not assigned to an active branch.'
            });
        }

        if (employee.branch_id && (employee.branch_active === false || !employee.branch_name)) {
            return res.status(403).json({
                success: false,
                message: 'Your assigned branch is inactive. Contact your Company Admin.'
            });
        }

        const boundBranchId = isCompanyAdmin ? null : (employee.branch_id ? Number(employee.branch_id) : null);
        const sessionId = crypto.randomUUID();
        const expiresAt = new Date(Date.now() + parseExpireMs(config.jwt.expire));
        const tokenVersion = Number(employee.token_version || 1);

        await pool.query(
            `INSERT INTO user_sessions (session_id, user_type, employee_id, email, canonical_role, company_id, branch_id, expires_at)
             VALUES ($1, 'EMPLOYEE', $2, $3, $4, $5, $6, $7)`,
            [sessionId, employee.employee_id, employee.email, canonicalRole, employee.company_id, boundBranchId, expiresAt]
        );

        const effectiveRole = isCompanyAdmin ? 'company_admin' : isBranchAdmin ? 'branch_admin' : 'employee';

        const token = jwt.sign(
            {
                session_id: sessionId,
                user_id: Number(employee.employee_id),
                employee_id: Number(employee.employee_id),
                company_id: Number(employee.company_id),
                branch_id: boundBranchId,
                email: employee.email,
                role: effectiveRole,
                canonical_role: canonicalRole,
                token_version: tokenVersion,
                is_super_admin: false,
                is_company_admin: isCompanyAdmin,
                is_branch_admin: isBranchAdmin,
                is_baranch_admin: isBranchAdmin,
                is_employee: isEmployee
            },
            config.jwt.secret,
            { expiresIn: config.jwt.expire }
        );

        return res.status(200).json({
            success: true,
            message: 'Login successful',
            data: {
                token,
                user: {
                    session_id: sessionId,
                    user_id: Number(employee.employee_id),
                    employee_id: Number(employee.employee_id),
                    company_id: Number(employee.company_id),
                    branch_id: boundBranchId,
                    email: employee.email,
                    first_name: employee.first_name,
                    last_name: employee.last_name,
                    employee_code: employee.employee_code || null,
                    role: effectiveRole,
                    canonical_role: canonicalRole,
                    is_super_admin: false,
                    is_company_admin: isCompanyAdmin,
                    is_branch_admin: isBranchAdmin,
                    is_baranch_admin: isBranchAdmin,
                    is_employee: isEmployee,
                    branch_name: isCompanyAdmin ? null : (employee.branch_name || null),
                    branch_code: isCompanyAdmin ? null : (employee.branch_code || null),
                    company_name: employee.company_name,
                    company_code: employee.company_code,
                    company_type: employee.company_type,
                    logo_url: employee.logo_url,
                    department: employee.department || null
                }
            }
        });
    } catch (error) {
        console.error('Login error:', error);
        return res.status(500).json({
            success: false,
            message: 'Internal server error'
        });
    }
};

// Logout - Revoke current session server-side
export const logout = async (req, res) => {
    try {
        const sessionId = req.user?.session_id;
        if (sessionId) {
            await pool.query(
                `UPDATE user_sessions
                 SET is_revoked = TRUE, revoked_at = CURRENT_TIMESTAMP, revoked_reason = 'USER_LOGOUT'
                 WHERE session_id = $1`,
                [sessionId]
            );
        }
        return res.status(200).json({
            success: true,
            message: 'Logged out successfully'
        });
    } catch (error) {
        console.error('Logout error:', error);
        return res.status(500).json({
            success: false,
            message: 'Failed to revoke session'
        });
    }
};

// Verify token (req.user is live-validated by authenticate middleware)
export const verifyToken = async (req, res) => {
    return res.status(200).json({
        success: true,
        message: 'Token is valid',
        data: { user: req.user }
    });
};

// Get current user (req.user is live-validated by authenticate middleware)
export const getCurrentUser = async (req, res) => {
    return res.status(200).json({
        success: true,
        data: { user: req.user }
    });
};
