import pool from '../config/database.js';
import bcrypt from 'bcrypt';
import { ensurePredefinedTallyGroups } from '../services/AccountGroupService.js';
import { ensurePredefinedSystemLedgers } from '../services/LedgerService.js';

export const createBranch = async (req, res) => {
    const client = await pool.connect();
    
    try {
        if (req.user?.branch_id) {
            return res.status(403).json({
                success: false,
                message: 'Branch users cannot create branches.'
            });
        }

        const company_id = req.scopeCompanyId || req.body?.company_id;
        const {
            branch_name,
            branch_code,
            address,
            phone_number,
            email_id,
            password
        } = req.body;

        // Validate required fields
        if (!company_id || !branch_name || !branch_code || !phone_number || !email_id || !password) {
            return res.status(400).json({
                success: false,
                message: 'Missing required fields: company_id, branch_name, branch_code, phone_number, email_id, password'
            });
        }

        // Start transaction
        await client.query('BEGIN');

        // 1. Insert branch
        const branchQuery = `
            INSERT INTO branches (
                company_id,
                branch_name,
                branch_code,
                address,
                phone_number,
                email_id
            ) VALUES ($1, $2, $3, $4, $5, $6)
            RETURNING *
        `;

        const branchValues = [company_id, branch_name, branch_code, address, phone_number, email_id];
        const branchResult = await client.query(branchQuery, branchValues);
        const newBranch = branchResult.rows[0];

        // 2. Hash password
        const saltRounds = 10;
        const hashedPassword = await bcrypt.hash(password, saltRounds);

        // 3. Create employee (branch admin)
        const employeeQuery = `
            INSERT INTO employees (
                company_id,
                branch_id,
                first_name,
                last_name,
                employee_code,
                email,
                phone_number,
                department,
                role,
                date_of_joining,
                address,
                password,
                is_company_admin,
                is_baranch_admin
            ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
            RETURNING *
        `;

        const employeeCode = `EMP-${newBranch.branch_code}-001`;
        
        const employeeValues = [
            company_id,
            newBranch.branch_id,
            branch_name, // first_name = branch_name
            'Admin', // last_name = 'Admin'
            employeeCode,
            email_id, // email = branch email
            phone_number, // phone = branch phone
            'Administration',
            'Branch Admin',
            new Date(),
            address,
            hashedPassword,
            false,
            true // is_baranch_admin = true
        ];

        const employeeResult = await client.query(employeeQuery, employeeValues);

        // 4. Initialize strict branch-isolated zero-balance system ledgers (Cash & Profit & Loss A/c)
        const groupInit = await ensurePredefinedTallyGroups(client, company_id);
        await ensurePredefinedSystemLedgers(client, company_id, groupInit?.groups_by_code || null, newBranch.branch_id);

        // Commit transaction
        await client.query('COMMIT');

        res.status(201).json({
            success: true,
            message: 'Branch and Branch Admin created successfully',
            data: {
                branch: newBranch,
                employee: employeeResult.rows[0]
            }
        });

    } catch (error) {
        // Rollback on error
        await client.query('ROLLBACK');
        
        if (error.code === '23505') {
            return res.status(409).json({
                success: false,
                message: 'Branch or employee with this unique field already exists',
                error: error.detail
            });
        }
        
        res.status(500).json({
            success: false,
            message: 'Error creating branch and employee',
            error: error.message
        });
    } finally {
        client.release();
    }
};

// Get all branches (strictly scoped by company and branch for non-super-admins)
export const getBranches = async (req, res) => {
    try {
        const isSuper = Boolean(req.user?.is_super_admin || req.user?.role === 'super_admin');
        const companyId = isSuper ? (req.query.company_id || null) : (req.scopeCompanyId || req.user?.company_id);
        const branchId = isSuper ? (req.query.branch_id || null) : (req.scopeBranchId || req.user?.branch_id || null);

        let query = `
            SELECT 
                b.*,
                c.company_name
            FROM branches b
            LEFT JOIN companies c ON b.company_id = c.company_id
        `;
        
        const conditions = [];
        const values = [];
        
        if (companyId) {
            values.push(companyId);
            conditions.push(`b.company_id = $${values.length}`);
        }
        if (branchId) {
            values.push(branchId);
            conditions.push(`b.branch_id = $${values.length}`);
        }
        if (conditions.length > 0) {
            query += ` WHERE ${conditions.join(' AND ')}`;
        }
        
        query += ` ORDER BY b.created_at DESC`;

        const result = await pool.query(query, values);

        res.status(200).json({
            success: true,
            count: result.rows.length,
            data: result.rows
        });

    } catch (error) {
        res.status(500).json({
            success: false,
            message: 'Error fetching branches',
            error: error.message
        });
    }
};

// Get single branch by ID (enforces company & branch isolation)
export const getBranchById = async (req, res) => {
    try {
        const { id } = req.params;
        const isSuper = Boolean(req.user?.is_super_admin || req.user?.role === 'super_admin');
        const scopeCompany = isSuper ? null : (req.scopeCompanyId || req.user?.company_id);
        const scopeBranch = isSuper ? null : (req.scopeBranchId || req.user?.branch_id || null);

        if (scopeBranch && String(scopeBranch) !== String(id)) {
            return res.status(403).json({ success: false, message: 'Access denied: cannot view another branch.' });
        }

        const params = [id];
        let query = `
            SELECT 
                b.*,
                c.company_name
            FROM branches b
            LEFT JOIN companies c ON b.company_id = c.company_id
            WHERE b.branch_id = $1
        `;
        if (scopeCompany) {
            params.push(scopeCompany);
            query += ` AND b.company_id = $${params.length}`;
        }

        const result = await pool.query(query, params);

        if (result.rows.length === 0) {
            return res.status(404).json({
                success: false,
                message: 'Branch not found'
            });
        }

        res.status(200).json({
            success: true,
            data: result.rows[0]
        });

    } catch (error) {
        res.status(500).json({
            success: false,
            message: 'Error fetching branch',
            error: error.message
        });
    }
};

// Update branch by ID
export const updateBranch = async (req, res) => {
    try {
        if (req.user?.branch_id) {
            return res.status(403).json({ success: false, message: 'Branch users cannot modify branch settings.' });
        }
        const { id } = req.params;
        const isSuper = Boolean(req.user?.is_super_admin || req.user?.role === 'super_admin');
        const scopeCompany = isSuper ? null : (req.scopeCompanyId || req.user?.company_id);
        const {
            company_id,
            branch_name,
            branch_code,
            address,
            phone_number,
            email_id
        } = req.body;

        // Check if branch exists within tenant scope
        const checkQuery = scopeCompany
            ? 'SELECT * FROM branches WHERE branch_id = $1 AND company_id = $2'
            : 'SELECT * FROM branches WHERE branch_id = $1';
        const checkResult = await pool.query(checkQuery, scopeCompany ? [id, scopeCompany] : [id]);
        
        if (checkResult.rows.length === 0) {
            return res.status(404).json({
                success: false,
                message: 'Branch not found'
            });
        }

        // Build dynamic update query
        const updates = [];
        const values = [];
        let paramCounter = 1;

        if (company_id !== undefined) {
            updates.push(`company_id = $${paramCounter}`);
            values.push(company_id);
            paramCounter++;
        }
        if (branch_name !== undefined) {
            updates.push(`branch_name = $${paramCounter}`);
            values.push(branch_name);
            paramCounter++;
        }
        if (branch_code !== undefined) {
            updates.push(`branch_code = $${paramCounter}`);
            values.push(branch_code);
            paramCounter++;
        }
        if (address !== undefined) {
            updates.push(`address = $${paramCounter}`);
            values.push(address);
            paramCounter++;
        }
        if (phone_number !== undefined) {
            updates.push(`phone_number = $${paramCounter}`);
            values.push(phone_number);
            paramCounter++;
        }
        if (email_id !== undefined) {
            updates.push(`email_id = $${paramCounter}`);
            values.push(email_id);
            paramCounter++;
        }

        if (updates.length === 0) {
            return res.status(400).json({
                success: false,
                message: 'No fields provided for update'
            });
        }

        values.push(id);
        const query = `
            UPDATE branches 
            SET ${updates.join(', ')} 
            WHERE branch_id = $${paramCounter}
            RETURNING *
        `;

        const result = await pool.query(query, values);

        res.status(200).json({
            success: true,
            message: 'Branch updated successfully',
            data: result.rows[0]
        });

    } catch (error) {
        if (error.code === '23505') {
            return res.status(409).json({
                success: false,
                message: 'Branch with this branch_code, phone_number, or email_id already exists',
                error: error.detail
            });
        }
        
        res.status(500).json({
            success: false,
            message: 'Error updating branch',
            error: error.message
        });
    }
};

// Delete branch by ID
export const deleteBranch = async (req, res) => {
    try {
        if (req.user?.branch_id) {
            return res.status(403).json({ success: false, message: 'Branch users cannot delete branches.' });
        }
        const { id } = req.params;
        const isSuper = Boolean(req.user?.is_super_admin || req.user?.role === 'super_admin');
        const scopeCompany = isSuper ? null : (req.scopeCompanyId || req.user?.company_id);

        // Check if branch exists within tenant scope
        const checkQuery = scopeCompany
            ? 'SELECT * FROM branches WHERE branch_id = $1 AND company_id = $2'
            : 'SELECT * FROM branches WHERE branch_id = $1';
        const checkResult = await pool.query(checkQuery, scopeCompany ? [id, scopeCompany] : [id]);
        
        if (checkResult.rows.length === 0) {
            return res.status(404).json({
                success: false,
                message: 'Branch not found'
            });
        }

        const query = 'DELETE FROM branches WHERE branch_id = $1 RETURNING *';
        const result = await pool.query(query, [id]);

        res.status(200).json({
            success: true,
            message: 'Branch deleted successfully',
            data: result.rows[0]
        });

    } catch (error) {
        res.status(500).json({
            success: false,
            message: 'Error deleting branch',
            error: error.message
        });
    }
};

// DISPLAY FUNCTION: Get branches by company ID - company_id is REQUIRED
export const getBranchesByCompany = async (req, res) => {
    try {
        const isSuper = Boolean(req.user?.is_super_admin || req.user?.role === 'super_admin');
        const company_id = isSuper ? req.query.company_id : (req.scopeCompanyId || req.user?.company_id || req.query.company_id);
        const scopeBranch = isSuper ? null : (req.scopeBranchId || req.user?.branch_id || null);

        // COMPANY_ID IS REQUIRED - Validation
        if (!company_id) {
            return res.status(400).json({
                success: false,
                message: 'company_id is required as a query parameter'
            });
        }

        // Validate company_id is a number
        if (isNaN(company_id)) {
            return res.status(400).json({
                success: false,
                message: 'company_id must be a valid number'
            });
        }

        const params = [company_id];
        let query = `
            SELECT 
                branch_id,
                branch_name,
                branch_code,
                address,
                phone_number,
                email_id,
                created_at
            FROM branches
            WHERE company_id = $1
        `;
        if (scopeBranch) {
            params.push(scopeBranch);
            query += ` AND branch_id = $${params.length}`;
        }
        query += ` ORDER BY branch_name ASC`;

        const result = await pool.query(query, params);

        res.status(200).json({
            success: true,
            count: result.rows.length,
            company_id: parseInt(company_id),
            data: result.rows
        });

    } catch (error) {
        res.status(500).json({
            success: false,
            message: 'Error fetching branches by company',
            error: error.message
        });
    }
};

// Bulk Import Branches from Excel / CSV
export const bulkImportBranches = async (req, res) => {
    const client = await pool.connect();
    try {
        if (req.user?.branch_id) {
            return res.status(403).json({ success: false, message: 'Branch users cannot bulk import branches.' });
        }
        const companyId = req.scopeCompanyId || req.body.company_id || req.user?.company_id;
        if (!companyId) {
            return res.status(400).json({ success: false, message: 'Company ID is required.' });
        }

        const { items } = req.body;
        if (!Array.isArray(items) || items.length === 0) {
            return res.status(400).json({ success: false, message: 'No branch items provided for import.' });
        }

        await client.query('BEGIN');

        let insertedCount = 0;
        let updatedCount = 0;
        const errors = [];

        for (let i = 0; i < items.length; i++) {
            const row = items[i];
            const rowNum = i + 1;

            const branchName = (row.branch_name || row.name || '').trim();
            if (!branchName) {
                errors.push(`Row ${rowNum}: Branch Name is required.`);
                continue;
            }

            let branchCode = (row.branch_code || row.code || '').trim().toUpperCase();
            if (!branchCode) {
                branchCode = `BR-${Math.floor(1000 + Math.random() * 9000)}`;
            }

            const address = (row.address || '').trim() || null;
            const phone = (row.phone_number || row.phone || '').trim() || null;
            const email = (row.email_id || row.email || '').trim().toLowerCase() || null;

            const existing = await client.query(
                `SELECT branch_id FROM branches WHERE company_id = $1 AND (branch_code = $2 OR branch_name ILIKE $3)`,
                [companyId, branchCode, branchName]
            );

            if (existing.rows.length > 0) {
                await client.query(`
                    UPDATE branches SET
                        branch_name = $1, address = COALESCE($2, address),
                        phone_number = COALESCE($3, phone_number), email_id = COALESCE($4, email_id)
                    WHERE branch_id = $5
                `, [branchName, address, phone, email, existing.rows[0].branch_id]);
                updatedCount++;
            } else {
                const insertedBranch = await client.query(`
                    INSERT INTO branches (company_id, branch_name, branch_code, address, phone_number, email_id)
                    VALUES ($1, $2, $3, $4, $5, $6)
                    RETURNING branch_id
                `, [companyId, branchName, branchCode, address, phone, email]);
                await ensurePredefinedTallyGroups(client, companyId, req.user?.employee_id || null);
                await ensurePredefinedSystemLedgers(client, companyId, req.user?.employee_id || null, insertedBranch.rows[0].branch_id);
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
            message: `Successfully processed ${insertedCount + updatedCount} branches (${insertedCount} added, ${updatedCount} updated).`,
            insertedCount,
            updatedCount,
            errors
        });
    } catch (error) {
        await client.query('ROLLBACK');
        console.error('Error in bulkImportBranches:', error);
        return res.status(500).json({ success: false, message: 'Internal server error', error: error.message });
    } finally {
        client.release();
    }
};