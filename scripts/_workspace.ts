import { readFileSync } from 'node:fs';
import { parseWorkspaceFile, type Workspace } from '@/lib/workspace/schema';

/** The demo workspace file the app offers for download. Scripts and tests use the same file a visitor would upload. */
export const DEMO_FILE = 'public/demo/badge-office-demo-workspace.json';

/** Read and check a workspace file from disk, exactly as an upload would be checked. */
export function loadWorkspaceFile(path: string = DEMO_FILE): Workspace {
  const parsed = parseWorkspaceFile(JSON.parse(readFileSync(path, 'utf8')));
  if (!parsed.ok) throw new Error(`${path} is not a valid workspace file:\n${parsed.errors.join('\n')}`);
  return parsed.workspace;
}
