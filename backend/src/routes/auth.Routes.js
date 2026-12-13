import express from 'express';
import { login, logout, verifyToken, getCurrentUser } from '../controllers/auth.Controller.js';
import { authenticate } from '../middleware/auth.js';

const router = express.Router();

// Public route
router.post('/login', login);

// Protected routes (live DB session & status validated via authenticate)
router.post('/logout', authenticate, logout);
router.get('/verify', authenticate, verifyToken);
router.get('/me', authenticate, getCurrentUser);

export default router;
