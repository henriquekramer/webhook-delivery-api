import { buildApp, type BuildAppOptions } from '../src/app.ts';
import { db } from './db.ts';

/** A API com o banco dos testes. */
export function buildTestApp(options: Omit<BuildAppOptions, 'db'> = {}) {
  return buildApp({ db, ...options });
}
