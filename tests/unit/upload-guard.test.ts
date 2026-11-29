import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { MADE_UP_MISSING, checkWorkspaceFile } from '@/lib/db/workspace-input';
import { dataWarnings } from '@/lib/guard/input-screen';
import { MADE_UP_STATEMENT } from '@/lib/workspace/schema';
import { tinyFile } from '../fixtures/tiny-workspace';
import { DEMO_PATH } from '../helpers';

/**
 * What stands between an uploaded file and the database. The rules allow
 * public or made-up data only, so: a file with a credential in it is refused,
 * signs of real personal data raise a warning a person will see, and the
 * person must confirm in so many words that the file holds no real data.
 */

describe('what an uploader must confirm', () => {
  it('names the three kinds of data that do not belong in a file, and personal details', () => {
    for (const word of ['made-up or public', 'client', 'customer', 'internal company data', 'personal details']) expect(MADE_UP_STATEMENT).toContain(word);
    expect(MADE_UP_MISSING).toMatch(/made-up or public data/);
  });
});

describe('checking an uploaded workspace file', () => {
  it('accepts the demo company with no warning about real data', () => {
    const checked = checkWorkspaceFile(JSON.parse(readFileSync(DEMO_PATH, 'utf8')));
    expect(checked.ok).toBe(true);
    if (!checked.ok) return;
    expect(checked.warnings.filter((w) => w.startsWith('Somewhere in the file'))).toEqual([]);
  });

  it('accepts a small made-up file as it is', () => {
    const checked = checkWorkspaceFile(tinyFile());
    expect(checked.ok).toBe(true);
    if (checked.ok) expect(checked.warnings.filter((w) => w.startsWith('Somewhere in the file'))).toEqual([]);
  });

  it('warns, but does not refuse, when a record carries what looks like a real email address', () => {
    const file = tinyFile();
    file.records.patients[0] = { ...file.records.patients[0], email: 'ada.marsh@gmail.com' };
    const checked = checkWorkspaceFile(file);
    expect(checked.ok).toBe(true);
    if (!checked.ok) return;
    expect(checked.warnings[0]).toBe('Somewhere in the file: this looks like a real email address. Use made-up data only. Check the records before you run an agent on them.');
  });

  it('a made-up address elsewhere in the text does not hide a real one', () => {
    // The other three patients in this file have addresses under .example, after the real one.
    expect(dataWarnings('Write to jo@gmail.com and copy sam@inbox.example on it.')).toEqual(['This looks like a real email address. Use made-up data only.']);
    expect(dataWarnings('Copy sam@inbox.example, then write to jo@gmail.com.')).toHaveLength(1);
    // Made-up addresses alone raise nothing, whatever sits in front of the made-up part.
    expect(dataWarnings('Write to sam@inbox.example and noor@mail.cornerclinic.example.')).toEqual([]);
  });

  it('warns when a record carries what looks like a card or account number', () => {
    const file = tinyFile();
    file.records.patients[1] = { ...file.records.patients[1], card: '4111 1111 1111 1111' };
    const checked = checkWorkspaceFile(file);
    expect(checked.ok).toBe(true);
    if (!checked.ok) return;
    expect(checked.warnings.some((w) => /card or account number/.test(w))).toBe(true);
  });

  it('refuses a file that appears to hold a credential, anywhere in it', () => {
    const file = tinyFile();
    file.records.patients[2] = { ...file.records.patients[2], note: 'portal password = hunter2hunter2' };
    const checked = checkWorkspaceFile(file);
    expect(checked.ok).toBe(false);
    if (checked.ok) return;
    expect(checked.errors[0]).toMatch(/looks like it contains a password/);
    expect(checked.errors[0]).toMatch(/never credentials/);
  });

  it('refuses something that is not a workspace file, and a file that is too large', () => {
    expect(checkWorkspaceFile({ format: 'something-else' }).ok).toBe(false);
    expect(checkWorkspaceFile(null).ok).toBe(false);
    const huge = tinyFile();
    huge.about = 'x'.repeat(1_600_000);
    const checked = checkWorkspaceFile(huge);
    expect(checked).toMatchObject({ ok: false, tooLarge: true });
  });
});
