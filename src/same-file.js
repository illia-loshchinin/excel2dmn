// File identity check shared by the converter and the CLI.
import { statSync } from 'node:fs';
import { resolve } from 'node:path';

/** Whether two paths name the same file (also through links or a case-insensitive file system). */
export function sameFile(a, b) {
  if (resolve(a) === resolve(b)) return true;
  try {
    const s = statSync(a);
    const t = statSync(b);
    return s.dev === t.dev && s.ino === t.ino;
  } catch {
    return false;
  }
}
