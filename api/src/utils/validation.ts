import { Providers } from '@manverse/core';
import { z } from 'zod';

export class ValidationError extends Error {
  issues: z.ZodIssue[];

  constructor(issues: z.ZodIssue[]) {
    super('Request validation failed');
    this.name = 'ValidationError';
    this.issues = issues;
  }
}

/**
 * Strict boolean query parameter parser.
 * Avoids z.coerce.boolean() where Boolean("false") === true!
 */
export const booleanQuerySchema = z
  .enum(['true', '1', 'false', '0'])
  .transform((value) => value === 'true' || value === '1');

export const positiveIntParamSchema = z.coerce.number().int().positive();

export const providerEnumSchema = z.enum([
  Providers.AsuraScans,
  Providers.Toonily,
  Providers.MangaGG,
  Providers.MangaFire,
]);
