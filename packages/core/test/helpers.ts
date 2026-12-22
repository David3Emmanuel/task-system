import { format as formatDoc, parse } from '../src/index.js';
import type { TaskDocument } from '../src/index.js';

/** The date tests pass in as today. */
export const TODAY = '2026-12-23';

export const format = (doc: TaskDocument, today = TODAY): string => formatDoc(doc, { today });

/** Format text once. */
export const rt = (src: string, today = TODAY): string => format(parse(src), today);
