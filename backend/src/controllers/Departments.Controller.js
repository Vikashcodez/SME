import pool from '../config/database.js';
import { resolveBranchId } from '../services/ForeignKeyResolver.js';
import { getTenantScope, enforceScopedBranchParam } from '../utils/tenantScope.js';

// Create a new department (strictly within caller's company & branch)
export const createDepartment = async (req, res) => {
    try {
        const { companyId: company_id, branchId: scopedBranchId } = getTenantScope(req);
        const { department_name, department_description, is_active } = req.body;
        const branch_id = scopedBranchId || req.body?.branch_id;

        // Validate required fields
        if (!company_id || !branch_id || !department_name) {
            return res.status(400).json({
                success: false,
                message: 'company_id, branch_id, and department_name are required fields'
            });
        }

        const query = `
            INSERT INTO departments (company_id, branch_id, department_name, department_description, is_active)
            VALUES ($1, $2, $3, $4, $5)
            RETURNING *
        `;

        const values = [
            company_id,
            branch_id,
            department_name,
            department_description || null,
            is_active !== undefined ? is_active : true
        ];

        const result = await pool.query(query, values);

        res.status(201).json({
            success: true,
            message: 'Department created successfully',
            data: result.rows[0]
        });
    } catch (error) {
        console.error('Error creating department:', error);
        res.status(500).json({
            success: false,
            message: 'Internal server error',
            error: error.message
        });
    }
};

// Edit/Update a department (strictly within caller's company & branch)
export const updateDepartment = async (req, res) => {
    try {
        const { department_id } = req.params;
        const { companyId: company_id, branchId: scopedBranchId } = getTenantScope(req);
        const { department_name, department_description, is_active } = req.body;

        const checkParams = [department_id, company_id];
        let checkQuery = `SELECT * FROM departments WHERE department_id = $1 AND company_id = $2 AND is_active = true`;
        if (scopedBranchId) {
            checkParams.push(scopedBranchId);
            checkQuery += ` AND branch_id = $${checkParams.length}`;
        }
        const checkResult = await pool.query(checkQuery, checkParams);

        if (checkResult.rows.length === 0) {
            return res.status(404).json({
                success: false,
                message: 'Department not found or has been deleted'
            });
        }

        let updateFields = [];
        let values = [];
        let paramCounter = 1;

        if (department_name !== undefined) {
            updateFields.push(`department_name = $${paramCounter++}`);
            values.push(department_name);
        }
        if (department_description !== undefined) {
            updateFields.push(`department_description = $${paramCounter}`);
            values.push(department_description);
            paramCounter++;
        }
        if (is_active !== undefined) {
            updateFields.push(`is_active = $${paramCounter}`);
            values.push(is_active);
            paramCounter++;
        }

        if (updateFields.length === 0) {
            return res.status(400).json({
                success: false,
                message: 'No fields to update'
            });
        }

        values.push(department_id, company_id);
        let whereClause = `WHERE department_id = $${paramCounter++} AND company_id = $${paramCounter++}`;
        if (scopedBranchId) {
            values.push(scopedBranchId);
            whereClause += ` AND branch_id = $${paramCounter++}`;
        }
        const query = `
            UPDATE departments
            SET ${updateFields.join(', ')}
            ${whereClause}
            RETURNING *
        `;

        const result = await pool.query(query, values);

        res.status(200).json({
            success: true,
            message: 'Department updated successfully',
            data: result.rows[0]
        });
    } catch (error) {
        console.error('Error updating department:', error);
        res.status(500).json({
            success: false,
            message: 'Internal server error',
            error: error.message
        });
    }
};

// Display departments by branch_id (enforces caller's authorized company & branch)
export const getDepartmentsByBranch = async (req, res) => {
    try {
        const { allowed, effectiveBranchId } = enforceScopedBranchParam(req, res, req.params.branch_id);
        if (!allowed) return;
        const { companyId: scopedCompanyId } = getTenantScope(req);
        const branch_id = effectiveBranchId || req.params.branch_id;
        const { is_active, department_name } = req.query;

        if (!branch_id || !scopedCompanyId) {
            return res.status(400).json({
                success: false,
                message: 'company_id and branch_id are required'
            });
        }

        let query = `
            SELECT
                d.department_id,
                d.company_id,
                d.branch_id,
                d.department_name,
                d.department_description,
                d.is_active,
                d.created_at,
                c.company_name,
                b.branch_name
            FROM departments d
            LEFT JOIN companies c ON d.company_id = c.company_id
            LEFT JOIN branches b ON d.branch_id = b.branch_id
            WHERE d.branch_id = $1 AND d.company_id = $2
        `;

        let values = [branch_id, scopedCompanyId];
        let paramCounter = 3;

        if (is_active !== undefined) {
            query += ` AND d.is_active = $${paramCounter++}`;
            values.push(is_active === 'true' || is_active === true);
        }

        if (department_name) {
            query += ` AND d.department_name ILIKE $${paramCounter}`;
            values.push(`%${department_name}%`);
            paramCounter++;
        }

        // Order by created_at descending
        query += ` ORDER BY d.created_at DESC`;

        const result = await pool.query(query, values);

        res.status(200).json({
            success: true,
            message: result.rows.length === 0 ? 'No departments found for this branch' : 'Departments retrieved successfully',
            count: result.rows.length,
            data: result.rows
        });
    } catch (error) {
        console.error('Error fetching departments:', error);
        res.status(500).json({
            success: false,
            message: 'Internal server error',
            error: error.message
        });
    }
};

// Get a single department by ID (strictly within caller's company & branch)
export const getDepartmentById = async (req, res) => {
    try {
        const { department_id } = req.params;
        const { companyId: scopedCompanyId, branchId: scopedBranchId } = getTenantScope(req);
        const params = [department_id, scopedCompanyId];

        let query = `
            SELECT
                d.department_id,
                d.company_id,
                d.branch_id,
                d.department_name,
                d.department_description,
                d.is_active,
                d.created_at,
                c.company_name,
                b.branch_name
            FROM departments d
            LEFT JOIN companies c ON d.company_id = c.company_id
            LEFT JOIN branches b ON d.branch_id = b.branch_id
            WHERE d.department_id = $1 AND d.company_id = $2 AND d.is_active = true
        `;
        if (scopedBranchId) {
            params.push(scopedBranchId);
            query += ` AND d.branch_id = $${params.length}`;
        }

        const result = await pool.query(query, params);

        if (result.rows.length === 0) {
            return res.status(404).json({
                success: false,
                message: 'Department not found or has been deleted'
            });
        }

        res.status(200).json({
            success: true,
            data: result.rows[0]
        });
    } catch (error) {
        console.error('Error fetching department:', error);
        res.status(500).json({
            success: false,
            message: 'Internal server error',
            error: error.message
        });
    }
};

// Soft delete a department (strictly within caller's company & branch)
export const softDeleteDepartment = async (req, res) => {
    try {
        const { department_id } = req.params;
        const { companyId: scopedCompanyId, branchId: scopedBranchId } = getTenantScope(req);
        const params = [department_id, scopedCompanyId];
        let scopeSql = `WHERE department_id = $1 AND company_id = $2 AND is_active = true`;
        if (scopedBranchId) {
            params.push(scopedBranchId);
            scopeSql += ` AND branch_id = $${params.length}`;
        }

        const result = await pool.query(
            `UPDATE departments SET is_active = false ${scopeSql} RETURNING *`,
            params
        );

        if (result.rows.length === 0) {
            return res.status(404).json({
                success: false,
                message: 'Department not found or already deleted'
            });
        }

        res.status(200).json({
            success: true,
            message: 'Department soft deleted successfully',
            data: result.rows[0]
        });
    } catch (error) {
        console.error('Error soft deleting department:', error);
        res.status(500).json({
            success: false,
            message: 'Internal server error',
            error: error.message
        });
    }
};

// Restore a soft deleted department (strictly within caller's company & branch)
export const restoreDepartment = async (req, res) => {
    try {
        const { department_id } = req.params;
        const { companyId: scopedCompanyId, branchId: scopedBranchId } = getTenantScope(req);
        const params = [department_id, scopedCompanyId];
        let scopeSql = `WHERE department_id = $1 AND company_id = $2 AND is_active = false`;
        if (scopedBranchId) {
            params.push(scopedBranchId);
            scopeSql += ` AND branch_id = $${params.length}`;
        }

        const result = await pool.query(
            `UPDATE departments SET is_active = true ${scopeSql} RETURNING *`,
            params
        );

        if (result.rows.length === 0) {
            return res.status(404).json({
                success: false,
                message: 'Department not found or already active'
            });
        }

        res.status(200).json({
            success: true,
            message: 'Department restored successfully',
            data: result.rows[0]
        });
    } catch (error) {
        console.error('Error restoring department:', error);
        res.status(500).json({
            success: false,
            message: 'Internal server error',
            error: error.message
        });
    }
};

// Get departments with employee count (strictly within caller's authorized company & branch)
export const getDepartmentsWithEmployeeCount = async (req, res) => {
    try {
        const { allowed, effectiveBranchId } = enforceScopedBranchParam(req, res, req.params.branch_id);
        if (!allowed) return;
        const { companyId: scopedCompanyId } = getTenantScope(req);
        const branch_id = effectiveBranchId || req.params.branch_id;
        const { is_active } = req.query;

        if (!branch_id || !scopedCompanyId) {
            return res.status(400).json({
                success: false,
                message: 'company_id and branch_id are required'
            });
        }

        let query = `
            SELECT
                d.department_id,
                d.department_name,
                d.department_description,
                d.is_active,
                d.created_at,
                COUNT(e.employee_id) as employee_count
            FROM departments d
            LEFT JOIN employees e ON d.department_id = e.department_id AND COALESCE(e.is_active, TRUE) = TRUE
            WHERE d.branch_id = $1 AND d.company_id = $2
        `;

        let values = [branch_id, scopedCompanyId];
        let paramCounter = 3;

        if (is_active !== undefined) {
            query += ` AND d.is_active = $${paramCounter}`;
            values.push(is_active === 'true' || is_active === true);
            paramCounter++;
        }

        query += ` GROUP BY d.department_id, d.department_name, d.department_description, d.is_active, d.created_at
                   ORDER BY d.created_at DESC`;

        const result = await pool.query(query, values);

        res.status(200).json({
            success: true,
            count: result.rows.length,
            data: result.rows
        });
    } catch (error) {
        console.error('Error fetching departments with employee count:', error);
        res.status(500).json({
            success: false,
            message: 'Internal server error',
            error: error.message
        });
    }
};

// Bulk soft delete departments (strictly within caller's company & branch)
export const bulkSoftDeleteDepartments = async (req, res) => {
    try {
        const { department_ids } = req.body;
        const { companyId: scopedCompanyId, branchId: scopedBranchId } = getTenantScope(req);

        if (!department_ids || !Array.isArray(department_ids) || department_ids.length === 0) {
            return res.status(400).json({
                success: false,
                message: 'department_ids array is required'
            });
        }

        const params = [department_ids, scopedCompanyId];
        let scopeSql = `WHERE department_id = ANY($1::bigint[]) AND company_id = $2 AND is_active = true`;
        if (scopedBranchId) {
            params.push(scopedBranchId);
            scopeSql += ` AND branch_id = $${params.length}`;
        }

        const result = await pool.query(
            `UPDATE departments SET is_active = false ${scopeSql} RETURNING *`,
            params
        );

        if (result.rows.length === 0) {
            return res.status(404).json({
                success: false,
                message: 'No active departments found to delete'
            });
        }

        res.status(200).json({
            success: true,
            message: `${result.rows.length} department(s) soft deleted successfully`,
            data: result.rows
        });
    } catch (error) {
        console.error('Error bulk soft deleting departments:', error);
        res.status(500).json({
            success: false,
            message: 'Internal server error',
            error: error.message
        });
    }
};

// Bulk Import Departments from Excel / CSV
export const bulkImportDepartments = async (req, res) => {
    const client = await pool.connect();
    try {
        const { items } = req.body;
        const { companyId: effectiveCompanyId, branchId: defaultBranchId } = getTenantScope(req);

        if (!effectiveCompanyId) {
            return res.status(400).json({ success: false, message: 'Company ID is required.' });
        }

        if (!Array.isArray(items) || items.length === 0) {
            return res.status(400).json({ success: false, message: 'No department items provided for import.' });
        }

        await client.query('BEGIN');

        let insertedCount = 0;
        let updatedCount = 0;
        const errors = [];

        for (let i = 0; i < items.length; i++) {
            const row = items[i];
            const rowNum = i + 1;

            const deptName = (row.department_name || row.name || '').trim();
            if (!deptName) {
                errors.push(`Row ${rowNum}: Department Name is required.`);
                continue;
            }

            const deptDesc = (row.department_description || row.description || '').trim() || null;
            const isActive = row.is_active !== undefined ? Boolean(row.is_active) : true;

            const resolvedBranchId = await resolveBranchId(client, effectiveCompanyId, row.branch || row.branch_id || defaultBranchId) || defaultBranchId;
            if (!resolvedBranchId) {
                errors.push(`Row ${rowNum}: Valid Branch could not be resolved.`);
                continue;
            }

            const existing = await client.query(
                `SELECT department_id FROM departments WHERE company_id = $1 AND branch_id = $2 AND department_name ILIKE $3`,
                [effectiveCompanyId, resolvedBranchId, deptName]
            );

            if (existing.rows.length > 0) {
                await client.query(`
                    UPDATE departments SET
                        department_description = COALESCE($1, department_description),
                        is_active = $2, updated_at = CURRENT_TIMESTAMP
                    WHERE department_id = $3
                `, [deptDesc, isActive, existing.rows[0].department_id]);
                updatedCount++;
            } else {
                await client.query(`
                    INSERT INTO departments (company_id, branch_id, department_name, department_description, is_active)
                    VALUES ($1, $2, $3, $4, $5)
                `, [effectiveCompanyId, resolvedBranchId, deptName, deptDesc, isActive]);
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
            message: `Successfully processed ${insertedCount + updatedCount} departments (${insertedCount} added, ${updatedCount} updated).`,
            insertedCount,
            updatedCount,
            errors
        });
    } catch (error) {
        await client.query('ROLLBACK');
        console.error('Error in bulkImportDepartments:', error);
        return res.status(500).json({ success: false, message: 'Internal server error', error: error.message });
    } finally {
        client.release();
    }
};