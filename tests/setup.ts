import crypto from 'node:crypto';

process.env.NODE_ENV = 'test';
process.env.SESSION_SECRET ??= crypto.randomBytes(32).toString('hex');

