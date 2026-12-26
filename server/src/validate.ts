import type { z } from 'zod';
import { AppError } from './errors.js';

export function parse<T extends z.ZodTypeAny>(schema: T, data: unknown): z.output<T> {
  const result = schema.safeParse(data ?? {});
  if (result.success) return result.data;
  const issue = result.error.issues[0];
  const custom = issue && !/^(Required|Invalid|Expected|Unrecognized|String must|Number must)/.test(issue.message);
  const field = issue?.path.join('.');
  throw new AppError(400, custom ? issue.message : field ? `Please check "${field}".` : 'Please check the details and try again.');
}
