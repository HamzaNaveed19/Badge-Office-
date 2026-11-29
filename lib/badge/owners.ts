import { ownerOf, type Catalog } from '../catalog/schema';
import type { DecisionRights, Grant, Person } from './schema';

/** Decision rights resolved from the company directory. Code only: no name is ever invented. */

function person(catalog: Catalog, role: string | undefined): Person | undefined {
  const name = role ? ownerOf(catalog, role) : undefined;
  return role && name ? { name, role } : undefined;
}

export function systemsOf(grants: readonly Grant[]): string[] {
  const count = new Map<string, number>();
  for (const g of grants) {
    const system = g.op.split('.')[0];
    count.set(system, (count.get(system) ?? 0) + 1);
  }
  return [...count].sort((a, b) => b[1] - a[1]).map(([s]) => s);
}

export function modelOwnerRoleOf(catalog: Catalog): string | undefined {
  return catalog.directory.find((d) => /\b(AI|model|machine learning|ML)\b/i.test(d.role))?.role ?? catalog.directory.find((d) => /platform|engineering|technology|IT\b/i.test(d.role))?.role;
}

/** Decision rights from the directory alone. Also the Registrar's code fallback. */
export function assembleOwners(catalog: Catalog, grants: readonly Grant[], choice: { processOwnerRole?: string; modelOwnerRole?: string; gaps?: string[] }): DecisionRights {
  const systems = systemsOf(grants);
  const gaps: string[] = [];
  const mainSystem = catalog.systems.find((s) => s.id === systems[0]);
  const processOwner = person(catalog, choice.processOwnerRole) ?? person(catalog, mainSystem?.ownerRole);
  const modelOwner = person(catalog, choice.modelOwnerRole) ?? person(catalog, modelOwnerRoleOf(catalog));
  if (!processOwner) gaps.push('No process owner is on record for this agent');
  if (!modelOwner) gaps.push('No model owner is on record: nobody is named for the AI platform');

  const dataOwners: DecisionRights['dataOwners'] = [];
  for (const id of systems) {
    const system = catalog.systems.find((s) => s.id === id);
    const owner = person(catalog, system?.dataOwnerRole);
    if (owner) dataOwners.push({ system: id, owner });
    else gaps.push(`No data owner is on record for ${system?.name ?? id}`);
  }

  const reviewerRoles = [...new Set(grants.filter((g) => g.lane === 'review').map((g) => g.reviewerRole).filter((r): r is string => !!r))];
  const reviewers = reviewerRoles.map((role) => {
    const name = ownerOf(catalog, role);
    if (!name) gaps.push(`Reviewer role ${role} has no person in the directory`);
    return { role, ...(name ? { name } : {}) };
  });

  return {
    processOwner: processOwner ?? { name: 'Unassigned', role: choice.processOwnerRole ?? '' },
    modelOwner: modelOwner ?? { name: 'Unassigned', role: choice.modelOwnerRole ?? '' },
    dataOwners,
    reviewers,
    riskOwner: null,
    gaps: [...new Set([...gaps, ...(choice.gaps ?? [])])].slice(0, 10),
  };
}
