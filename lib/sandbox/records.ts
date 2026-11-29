/**
 * Records of a workspace: plain rows grouped into named collections.
 * Every record comes from the workspace file a person uploaded; nothing here
 * invents data.
 */

export type Scalar = string | number | boolean | null;
export type Rec = { id: string } & Record<string, Scalar>;
export type Collections = Record<string, Rec[]>;

/** One record to add to a collection, or to merge into the record with the same id. */
export interface RecordOverlay {
  collection: string;
  record: Rec;
}

/** Short stable prefix for ids of records created at run time. */
export function idPrefix(collection: string): string {
  return collection.replace(/[^a-z]/gi, '').slice(0, 3).toUpperCase() || 'REC';
}

export function cloneCollections(records: Collections): Collections {
  const out: Collections = {};
  for (const [name, list] of Object.entries(records)) out[name] = list.map((r) => ({ ...r }));
  return out;
}

export function applyOverlays(collections: Collections, overlays: readonly RecordOverlay[]): Collections {
  for (const { collection, record } of overlays) {
    const list = (collections[collection] ??= []);
    const at = list.findIndex((r) => r.id === record.id);
    if (at >= 0) list[at] = { ...list[at], ...record };
    else list.push({ ...record });
  }
  return collections;
}

export function toOverlays(records: Collections | undefined): RecordOverlay[] {
  return Object.entries(records ?? {}).flatMap(([collection, list]) => list.map((record) => ({ collection, record })));
}

export function countRecords(records: Collections | undefined): number {
  return Object.values(records ?? {}).reduce((n, list) => n + list.length, 0);
}
