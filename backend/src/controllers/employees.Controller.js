import pool from '../config/database.js';
import bcrypt from 'bcryptjs';
import { resolveBranchId, resolveDepartmentId, resolveRoleId } from '../services/ForeignKeyResolver.js';
import { getTenantScope } from '../utils/tenantScope.js';

// Default password for new employees
const DEFAULT_PASSWORD = 'welcome';

// Create a new employee (strictly bound to caller's company & branch)
export const createEmployee = async (req, res) => {
    try {
        const { companyId: company_id, branchId: scopedBranchId } = getTenantScope(req);
        const {
            first_name,
            last_name,
            employee_code,
            email,
            phone_number,
            dob,
            gender,
            department,
            role,
            date_of_joining,
            address
        } = req.body;
        const branch_id = scopedBranchId || req.body?.branch_id;

        // Validate required fields
        if (!company_id || !branch_id || !first_name || !employee_code || !email || !phone_number) {
            return res.status(400).json({
                success: false,
                message: 'company_id, branch_id, first_name, employee_code, email, and phone_number are required fields'
            });
        }

        // Check for duplicate employee_code, email, or phone_number
        const duplicateCheck = await pool.query(
            `SELECT employee_id, employee_code, email, phone_number 
             FROM employees 
             WHERE employee_code = $1 OR email = $2 OR phone_number = $3`,
            [employee_code, email, phone_number]
        );

        if (duplicateCheck.rows.length > 0) {
            const duplicate = duplicateCheck.rows[0];
            let field = '';
            if (duplicate.employee_code === employee_code) field = 'employee_code';
            else if (duplicate.email === email) field = 'email';
            else if (duplicate.phone_number === phone_number) field = 'phone_number';

            return res.status(409).json({
                success: false,
                message: `Employee with this ${field} already exists`
            });
        }

        // Hash the default password
        const hashedPassword = await bcrypt.hash(DEFAULT_PASSWORD, 10);

        const query = `
            INSERT INTO employees (
                company_id, branch_id, first_name, last_name, employee_code,
                email, phone_number, dob, gender, department, role,
                date_of_joining, address, password
            )
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
            RETURNING employee_id, company_id, branch_id, first_name, last_name,
                      employee_code, email, phone_number, dob, gender, department,
                      role, date_of_joining, address, created_at
        `;

        const values = [
            company_id,
            branch_id,
            first_name,
            last_name || null,
            employee_code,
            email,
            phone_number,
            dob || null,
            gender || null,
            department || null,
            role || null,
            date_of_joining || null,
            address || null,
            hashedPassword
        ];

        const result = await pool.query(query, values);

        res.status(201).json({
            success: true,
            message: 'Employee created successfully with default password "welcome"',
            data: result.rows[0]
        });
    } catch (error) {
        console.error('Error creating employee:', error);
        res.status(500).json({
            success: false,
            message: 'Internal server error',
            error: error.message
        });
    }
};

// Edit/Update an employee (strictly within caller's company & branch; cannot elevate privilege or cross-assign tenant)
export const updateEmployee = async (req, res) => {
    try {
        const { employee_id } = req.params;
        const { companyId: scopedCompanyId, branchId: scopedBranchId } = getTenantScope(req);
        const {
            first_name,
            last_name,
            employee_code,
            email,
            phone_number,
            dob,
            gender,
            department,
            role,
            date_of_joining,
            address,
            password,
            is_active
        } = req.body;

        const checkParams = [employee_id, scopedCompanyId];
        let checkQuery = `SELECT * FROM employees WHERE employee_id = $1 AND company_id = $2 AND COALESCE(is_company_admin, FALSE) = FALSE`;
        if (scopedBranchId) {
            checkParams.push(scopedBranchId);
            checkQuery += ` AND branch_id = $${checkParams.length}`;
        }
        const checkResult = await pool.query(checkQuery, checkParams);

        if (checkResult.rows.length === 0) {
            return res.status(404).json({
                success: false,
                message: 'Employee not found'
            });
        }

        // Check for duplicate employee_code, email, or phone_number (excluding current employee)
        if (employee_code || email || phone_number) {
            const duplicateCheck = await pool.query(
                `SELECT employee_id, employee_code, email, phone_number 
                 FROM employees 
                 WHERE employee_id != $1 
                 AND (employee_code = $2 OR email = $3 OR phone_number = $4)`,
                [employee_id, employee_code || null, email || null, phone_number || null]
            );

            if (duplicateCheck.rows.length > 0) {
                return res.status(409).json({
                    success: false,
                    message: 'Employee with this employee_code, email, or phone_number already exists'
                });
            }
        }

        // Build dynamic update query (never alter company_id / branch_id / admin flags from branch handler)
        let updateFields = [];
        let values = [];
        let paramCounter = 1;

        if (first_name !== undefined) {
            updateFields.push(`first_name = $${paramCounter++}`);
            values.push(first_name);
        }
        if (last_name !== undefined) {
            updateFields.push(`last_name = $${paramCounter}`);
            values.push(last_name);
            paramCounter++;
        }
        if (employee_code !== undefined) {
            updateFields.push(`employee_code = $${paramCounter}`);
            values.push(employee_code);
            paramCounter++;
        }
        if (email !== undefined) {
            updateFields.push(`email = $${paramCounter}`);
            values.push(email);
            paramCounter++;
        }
        if (phone_number !== undefined) {
            updateFields.push(`phone_number = $${paramCounter}`);
            values.push(phone_number);
            paramCounter++;
        }
        if (dob !== undefined) {
            updateFields.push(`dob = $${paramCounter}`);
            values.push(dob);
            paramCounter++;
        }
        if (gender !== undefined) {
            updateFields.push(`gender = $${paramCounter}`);
            values.push(gender);
            paramCounter++;
        }
        if (department !== undefined) {
            updateFields.push(`department = $${paramCounter}`);
            values.push(department);
            paramCounter++;
        }
        if (role !== undefined) {
            updateFields.push(`role = $${paramCounter}`);
            values.push(role);
            paramCounter++;
        }
        if (date_of_joining !== undefined) {
            updateFields.push(`date_of_joining = $${paramCounter}`);
            values.push(date_of_joining);
            paramCounter++;
        }
        if (address !== undefined) {
            updateFields.push(`address = $${paramCounter}`);
            values.push(address);
            paramCounter++;
        }
        if (password !== undefined) {
            const hashedPassword = await bcrypt.hash(password, 10);
            updateFields.push(`password = $${paramCounter++}`);
            values.push(hashedPassword);
            updateFields.push(`token_version = COALESCE(token_version, 1) + 1`);
        }
        if (typeof is_active === 'boolean') {
            updateFields.push(`is_active = $${paramCounter++}`);
            values.push(is_active);
            updateFields.push(`token_version = COALESCE(token_version, 1) + 1`);
        }

        if (updateFields.length === 0) {
            return res.status(400).json({
                success: false,
                message: 'No fields to update'
            });
        }

        values.push(employee_id, scopedCompanyId);
        let whereClause = `WHERE employee_id = $${paramCounter++} AND company_id = $${paramCounter++}`;
        if (scopedBranchId) {
            values.push(scopedBranchId);
            whereClause += ` AND branch_id = $${paramCounter++}`;
        }
        const query = `
            UPDATE employees
            SET ${updateFields.join(', ')}, updated_at = CURRENT_TIMESTAMP
            ${whereClause}
            RETURNING employee_id, company_id, branch_id, first_name, last_name,
                      employee_code, email, phone_number, dob, gender, department,
                      role, date_of_joining, address, COALESCE(is_active, TRUE) AS is_active, created_at
        `;

        const result = await pool.query(query, values);

        if (is_active === false || password !== undefined) {
            await pool.query(
                `UPDATE user_sessions SET is_revoked = TRUE, revoked_at = CURRENT_TIMESTAMP, revoked_reason = 'ACCOUNT_UPDATED'
                 WHERE employee_id = $1 AND is_revoked = FALSE`,
                [employee_id]
            );
        }

        res.status(200).json({
            success: true,
            message: 'Employee updated successfully',
            data: result.rows[0]
        });
    } catch (error) {
        console.error('Error updating employee:', error);
        res.status(500).json({
            success: false,
            message: 'Internal server error',
            error: error.message
        });
    }
};

// Display employees strictly scoped to caller's authorized company and branch
export const getEmployees = async (req, res) => {
    try {
        const { companyId: company_id, branchId: scopedBranchId } = getTenantScope(req);
        const { department, role, gender, search } = req.query;
        const branch_id = scopedBranchId || req.query?.branch_id || null;

        if (!company_id) {
            return res.status(403).json({
                success: false,
                message: 'Company scope is required'
            });
        }

        // Build query with filters
        let query = `
            SELECT 
                e.employee_id,
                e.company_id,
                e.branch_id,
                e.first_name,
                e.last_name,
                e.employee_code,
                e.email,
                e.phone_number,
                e.dob,
                e.gender,
                e.department,
                e.role,
                e.date_of_joining,
                e.address,
                e.created_at,
                c.company_name,
                b.branch_name
            FROM employees e
            LEFT JOIN companies c ON e.company_id = c.company_id
            LEFT JOIN branches b ON e.branch_id = b.branch_id
            WHERE 1=1
        `;

        let values = [];
        let paramCounter = 1;

        // Filter by company_id (query param)
        if (company_id) {
            query += ` AND e.company_id = $${paramCounter}`;
            values.push(company_id);
            paramCounter++;
        }

        // Filter by branch_id (query param)
        if (branch_id) {
            query += ` AND e.branch_id = $${paramCounter}`;
            values.push(branch_id);
            paramCounter++;
        }

        // Optional additional filters
        if (department) {
            query += ` AND e.department = $${paramCounter}`;
            values.push(department);
            paramCounter++;
        }

        if (role) {
            query += ` AND e.role = $${paramCounter}`;
            values.push(role);
            paramCounter++;
        }

        if (gender) {
            query += ` AND e.gender = $${paramCounter}`;
            values.push(gender);
            paramCounter++;
        }

        // Search by name, email, employee_code, or phone
        if (search) {
            query += ` AND (
                e.first_name ILIKE $${paramCounter} OR
                e.last_name ILIKE $${paramCounter} OR
                e.email ILIKE $${paramCounter} OR
                e.employee_code ILIKE $${paramCounter} OR
                e.phone_number ILIKE $${paramCounter}
            )`;
            values.push(`%${search}%`);
            paramCounter++;
        }

        query += ` ORDER BY e.created_at DESC`;

        const result = await pool.query(query, values);

        if (result.rows.length === 0) {
            return res.status(404).json({
                success: false,
                message: 'No employees found'
            });
        }

        res.status(200).json({
            success: true,
            message: 'Employees retrieved successfully',
            count: result.rows.length,
            data: result.rows
        });
    } catch (error) {
        console.error('Error fetching employees:', error);
        res.status(500).json({
            success: false,
            message: 'Internal server error',
            error: error.message
        });
    }
};

// Get a single employee by ID (strictly within caller's company & branch)
export const getEmployeeById = async (req, res) => {
    try {
        const { employee_id } = req.params;
        const { companyId: scopedCompanyId, branchId: scopedBranchId } = getTenantScope(req);
        const params = [employee_id, scopedCompanyId];

        let query = `
            SELECT
                e.employee_id,
                e.company_id,
                e.branch_id,
                e.first_name,
                e.last_name,
                e.employee_code,
                e.email,
                e.phone_number,
                e.dob,
                e.gender,
                e.department,
                e.role,
                e.date_of_joining,
                e.address,
                COALESCE(e.is_active, TRUE) AS is_active,
                e.created_at,
                c.company_name,
                b.branch_name
            FROM employees e
            LEFT JOIN companies c ON e.company_id = c.company_id
            LEFT JOIN branches b ON e.branch_id = b.branch_id
            WHERE e.employee_id = $1 AND e.company_id = $2
        `;
        if (scopedBranchId) {
            params.push(scopedBranchId);
            query += ` AND e.branch_id = $${params.length}`;
        }

        const result = await pool.query(query, params);

        if (result.rows.length === 0) {
            return res.status(404).json({
                success: false,
                message: 'Employee not found'
            });
        }

        res.status(200).json({
            success: true,
            data: result.rows[0]
        });
    } catch (error) {
        console.error('Error fetching employee:', error);
        res.status(500).json({
            success: false,
            message: 'Internal server error',
            error: error.message
        });
    }
};

// Delete an employee (hard delete, strictly scoped, never Company Admin, never exposes password)
export const deleteEmployee = async (req, res) => {
    try {
        const { employee_id } = req.params;
        const { companyId: scopedCompanyId, branchId: scopedBranchId } = getTenantScope(req);
        if (String(req.user?.employee_id || '') === String(employee_id)) {
            return res.status(400).json({ success: false, message: 'Cannot delete your own active admin account.' });
        }

        const params = [employee_id, scopedCompanyId];
        let scopeSql = `WHERE employee_id = $1 AND company_id = $2 AND COALESCE(is_company_admin, FALSE) = FALSE AND COALESCE(is_baranch_admin, FALSE) = FALSE`;
        if (scopedBranchId) {
            params.push(scopedBranchId);
            scopeSql += ` AND branch_id = $${params.length}`;
        }

        const result = await pool.query(
            `DELETE FROM employees ${scopeSql}
             RETURNING employee_id, company_id, branch_id, first_name, last_name, employee_code, email, role`,
            params
        );

        if (result.rows.length === 0) {
            return res.status(404).json({
                success: false,
                message: 'Employee not found'
            });
        }

        res.status(200).json({
            success: true,
            message: 'Employee deleted successfully',
            data: result.rows[0]
        });
    } catch (error) {
        console.error('Error deleting employee:', error);
        res.status(500).json({
            success: false,
            message: 'Internal server error',
            error: error.message
        });
    }
};

// Reset employee password (strictly within caller's company & branch)
export const resetEmployeePassword = async (req, res) => {
    try {
        const { employee_id } = req.params;
        const { companyId: scopedCompanyId, branchId: scopedBranchId } = getTenantScope(req);
        const params = [employee_id, scopedCompanyId];
        let checkQuery = `SELECT employee_id FROM employees WHERE employee_id = $1 AND company_id = $2 AND COALESCE(is_company_admin, FALSE) = FALSE`;
        if (scopedBranchId) {
            params.push(scopedBranchId);
            checkQuery += ` AND branch_id = $${params.length}`;
        }
        const checkResult = await pool.query(checkQuery, params);

        if (checkResult.rows.length === 0) {
            return res.status(404).json({
                success: false,
                message: 'Employee not found'
            });
        }

        const hashedPassword = await bcrypt.hash(DEFAULT_PASSWORD, 10);

        const result = await pool.query(
            `UPDATE employees
             SET password = $1, token_version = COALESCE(token_version, 1) + 1, updated_at = CURRENT_TIMESTAMP
             WHERE employee_id = $2 AND company_id = $3
             RETURNING employee_id, first_name, last_name, email`,
            [hashedPassword, employee_id, scopedCompanyId]
        );
        await pool.query(
            `UPDATE user_sessions SET is_revoked = TRUE, revoked_at = CURRENT_TIMESTAMP, revoked_reason = 'PASSWORD_RESET'
             WHERE employee_id = $1 AND is_revoked = FALSE`,
            [employee_id]
        );

        res.status(200).json({
            success: true,
            message: `Password reset to default "${DEFAULT_PASSWORD}" successfully`,
            data: result.rows[0]
        });
    } catch (error) {
        console.error('Error resetting employee password:', error);
        res.status(500).json({
            success: false,
            message: 'Internal server error',
            error: error.message
        });
    }
};

// Change employee password (strictly within caller's company & branch)
export const changeEmployeePassword = async (req, res) => {
    try {
        const { employee_id } = req.params;
        const { companyId: scopedCompanyId, branchId: scopedBranchId } = getTenantScope(req);
        const { old_password, new_password } = req.body;

        if (!old_password || !new_password) {
            return res.status(400).json({
                success: false,
                message: 'old_password and new_password are required'
            });
        }

        const params = [employee_id, scopedCompanyId];
        let checkQuery = `SELECT * FROM employees WHERE employee_id = $1 AND company_id = $2`;
        if (scopedBranchId) {
            params.push(scopedBranchId);
            checkQuery += ` AND branch_id = $${params.length}`;
        }
        const checkResult = await pool.query(checkQuery, params);

        if (checkResult.rows.length === 0) {
            return res.status(404).json({
                success: false,
                message: 'Employee not found'
            });
        }

        const employee = checkResult.rows[0];

        // Verify old password
        const isMatch = await bcrypt.compare(old_password, employee.password);
        if (!isMatch) {
            return res.status(401).json({
                success: false,
                message: 'Old password is incorrect'
            });
        }

        // Hash and save new password
        const hashedPassword = await bcrypt.hash(new_password, 10);

        await pool.query(
            `UPDATE employees SET password = $1, token_version = COALESCE(token_version, 1) + 1, updated_at = CURRENT_TIMESTAMP
             WHERE employee_id = $2 AND company_id = $3`,
            [hashedPassword, employee_id, scopedCompanyId]
        );
        await pool.query(
            `UPDATE user_sessions SET is_revoked = TRUE, revoked_at = CURRENT_TIMESTAMP, revoked_reason = 'PASSWORD_CHANGED'
             WHERE employee_id = $1 AND is_revoked = FALSE`,
            [employee_id]
        );

        res.status(200).json({
            success: true,
            message: 'Password changed successfully'
        });
    } catch (error) {
        console.error('Error changing employee password:', error);
        res.status(500).json({
            success: false,
            message: 'Internal server error',
            error: error.message
        });
    }
};

// Bulk Import Employees from Excel / CSV
export const bulkImportEmployees = async (req, res) => {
    const client = await pool.connect();
    try {
        const { items } = req.body;
        const { companyId: effectiveCompanyId, branchId: defaultBranchId } = getTenantScope(req);

        if (!effectiveCompanyId) {
            return res.status(400).json({ success: false, message: 'Company ID is required.' });
        }

        if (!Array.isArray(items) || items.length === 0) {
            return res.status(400).json({ success: false, message: 'No employee items provided for import.' });
        }

        await client.query('BEGIN');

        const hashedPassword = await bcrypt.hash(DEFAULT_PASSWORD, 10);
        let insertedCount = 0;
        let updatedCount = 0;
        const errors = [];

        for (let i = 0; i < items.length; i++) {
            const row = items[i];
            const rowNum = i + 1;

            const firstName = (row.first_name || '').trim();
            const lastName = (row.last_name || '').trim();
            const email = (row.email || '').trim().toLowerCase();
            const phone = (row.phone_number || row.phone || '').trim();
            let empCode = (row.employee_code || '').trim();

            if (!firstName || !email || !phone) {
                errors.push(`Row ${rowNum}: First Name, Email, and Phone Number are required.`);
                continue;
            }

            if (!empCode) {
                empCode = `EMP-${effectiveCompanyId}-${Math.floor(1000 + Math.random() * 9000)}`;
            }

            // Smart foreign key resolution
            const resolvedBranchId = await resolveBranchId(client, effectiveCompanyId, row.branch || row.branch_id || defaultBranchId) || defaultBranchId;
            if (!resolvedBranchId) {
                errors.push(`Row ${rowNum}: Valid Branch could not be resolved.`);
                continue;
            }

            // Ensure Department exists and get name/id
            let deptName = (row.department || '').trim() || null;
            if (deptName) {
                await resolveDepartmentId(client, effectiveCompanyId, deptName);
            }

            // Ensure Role exists and get name/id
            let roleName = (row.role || '').trim() || null;
            if (roleName) {
                await resolveRoleId(client, effectiveCompanyId, roleName);
            }

            // Check if existing by employee_code or email
            const existing = await client.query(
                `SELECT employee_id FROM employees WHERE (employee_code = $1 OR email = $2) AND company_id = $3`,
                [empCode, email, effectiveCompanyId]
            );

            if (existing.rows.length > 0) {
                await client.query(`
                    UPDATE employees SET
                        branch_id = $1, first_name = $2, last_name = $3, phone_number = $4,
                        dob = $5, gender = $6, department = $7, role = $8,
                        date_of_joining = $9, address = $10
                    WHERE employee_id = $11
                `, [
                    resolvedBranchId, firstName, lastName || null, phone,
                    row.dob || null, row.gender || null, deptName, roleName,
                    row.date_of_joining || null, row.address || null,
                    existing.rows[0].employee_id
                ]);
                updatedCount++;
            } else {
                await client.query(`
                    INSERT INTO employees (
                        company_id, branch_id, first_name, last_name, employee_code,
                        email, phone_number, dob, gender, department, role,
                        date_of_joining, address, password
                    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
                `, [
                    effectiveCompanyId, resolvedBranchId, firstName, lastName || null, empCode,
                    email, phone, row.dob || null, row.gender || null, deptName, roleName,
                    row.date_of_joining || null, row.address || null, hashedPassword
                ]);
                insertedCount++;
            }
        }

        if (errors.length > 0 && insertedCount === 0 && updatedCount === 0) {
            await client.query('ROLLBACK');
            return res.status(400).json({ success: false, message: 'Import failed.', errors });
        }

        await client.query('COMMIT');
        return res.status(200).json({
            success: true,
            message: `Successfully processed ${insertedCount + updatedCount} employees (${insertedCount} added, ${updatedCount} updated).`,
            insertedCount,
            updatedCount,
            errors
        });
    } catch (error) {
        await client.query('ROLLBACK');
        console.error('Error in bulkImportEmployees:', error);
        return res.status(500).json({ success: false, message: 'Internal server error', error: error.message });
    } finally {
        client.release();
    }
};