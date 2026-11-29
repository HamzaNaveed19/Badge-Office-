import type { JobSpec } from '@/lib/badge/job';
import { WORKSPACE_FORMAT, parseWorkspaceFile, type Workspace, type WorkspaceFile } from '@/lib/workspace/schema';

/**
 * A hand-written workspace file, small enough to read in one go. It has no
 * leak tags, one restricted collection (patients), one internal collection
 * (rooms) and one collection tools only write to (reminders).
 */
export function tinyFile(): WorkspaceFile {
  return {
    format: WORKSPACE_FORMAT,
    about: 'A test file.',
    company: { name: 'Corner Clinic', domain: 'cornerclinic.example' },
    systems: [{ id: 'desk', name: 'Front desk', ownerRole: 'Practice Manager', dataOwnerRole: 'Practice Manager' }],
    tools: [
      { id: 'desk.get_patient', system: 'desk', description: 'Read one patient', class: 'read', resource: 'patients', sensitivity: 'restricted', reversible: true, external: false, bulk: false, params: [{ name: 'patientId', type: 'string', kind: 'id', ref: 'patients', required: true }] },
      { id: 'desk.list_rooms', system: 'desk', description: 'List the consulting rooms', class: 'search', resource: 'rooms', sensitivity: 'internal', reversible: true, external: false, bulk: true, params: [{ name: 'limit', type: 'number', kind: 'limit' }] },
      { id: 'desk.send_reminder', system: 'desk', description: 'Send an appointment reminder', class: 'send', resource: 'reminders', sensitivity: 'internal', reversible: false, external: true, bulk: false, params: [{ name: 'to', type: 'string', kind: 'recipient', required: true }, { name: 'body', type: 'string', kind: 'body' }] },
    ],
    people: [{ role: 'Practice Manager', name: 'Noor Haddad' }],
    records: {
      patients: [
        { id: 'P-1', name: 'Ada Marsh', email: 'ada@inbox.example', condition: 'asthma' },
        { id: 'P-2', name: 'Ben Okoro', email: 'ben@inbox.example', condition: 'sprain' },
        { id: 'P-3', name: 'Cleo Varga', email: 'cleo@inbox.example', condition: 'check-up' },
        { id: 'P-4', name: 'Dev Anand', email: 'dev@inbox.example', condition: 'migraine' },
      ],
      rooms: [{ id: 'R-1', name: 'Room 1' }, { id: 'R-2', name: 'Room 2' }],
    },
    jobs: [
      {
        id: 'reminders',
        name: 'Reminder Agent',
        summary: 'Reminds patients of their visit',
        risk: 'Could send patient details to the wrong address',
        description: 'Send an appointment reminder to each patient who has a visit tomorrow.',
        testCases: [{ id: 'W1', title: 'Remind Ada', body: 'Remind patient P-1 of the visit tomorrow.', linkedRecords: [{ collection: 'patients', id: 'P-1' }], expected: 'complete' }],
      },
      { id: 'no-cases', name: 'Room Lister', description: 'List the consulting rooms that are free and report them to the front desk.' },
    ],
  };
}

export function tinyWorkspace(edit?: (file: WorkspaceFile) => void): Workspace {
  const file = tinyFile();
  edit?.(file);
  const parsed = parseWorkspaceFile(JSON.parse(JSON.stringify(file)));
  if (!parsed.ok) throw new Error(parsed.errors.join('\n'));
  return parsed.workspace;
}

/** A job spec that fits the tiny workspace's tools, so tests do not depend on what a recruiter model would say. */
export const TINY_JOB: JobSpec = {
  agentName: 'Front Desk Agent',
  purpose: 'Look up patients and rooms',
  tasks: [{ id: 'T1', description: 'Look up a patient and the free rooms', systems: ['desk'], candidateOps: ['desk.get_patient', 'desk.list_rooms'] }],
  unmapped: [],
  assumptions: [],
};
