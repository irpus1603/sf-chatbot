import { AppError } from '@/server/types';
import { json } from '../guard';

/** Store and Salesforce errors as responses; anything unknown is a 500. */
export function errorResponse(e: unknown) {
  if (e instanceof AppError) {
    if (e.code === 'SESSION_EXPIRED') return json({ code: e.code }, 401);
    return json({ code: e.code }, 502);
  }
  const code = e instanceof Error ? e.message : '';
  if (code === 'BAD_ID') return json({ code: 'BAD_REQUEST' }, 400);
  if (code === 'LIMIT') return json({ code }, 400);
  if (code === 'NOT_ADDED') return json({ code: 'NOT_FOUND' }, 404);
  return json({ code: 'INTERNAL' }, 500);
}
