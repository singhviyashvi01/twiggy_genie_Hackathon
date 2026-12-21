import type { ErrorRequestHandler, RequestHandler } from 'express';
import mongoose from 'mongoose';
import { ZodError } from 'zod';
import { AppError } from '../errors/AppError';

export const notFound: RequestHandler = (_req, res) => {
  res.status(404).json({ error: 'NotFound', message: 'Route not found' });
};

export const errorHandler: ErrorRequestHandler = (error, _req, res, _next) => {
  if (error instanceof AppError) {
    res.status(error.statusCode).json({ error: error.code, message: error.message });
    return;
  }
  if (error instanceof ZodError) {
    res.status(400).json({
      error: 'ValidationError',
      message: 'Request validation failed',
      details: error.issues.map((issue) => ({ path: issue.path, message: issue.message })),
    });
    return;
  }
  if (error instanceof mongoose.Error.ValidationError) {
    res.status(400).json({ error: 'ValidationError', message: 'Document validation failed' });
    return;
  }
  if ((error as { code?: number }).code === 11000) {
    res.status(409).json({ error: 'Conflict', message: 'A record with that value already exists' });
    return;
  }
  console.error('Unhandled request error', error instanceof Error ? error.message : error);
  res.status(500).json({ error: 'InternalServerError', message: 'An unexpected error occurred' });
};
