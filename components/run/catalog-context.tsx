'use client';

import { createContext, useContext } from 'react';
import type { Catalog } from '@/lib/catalog/schema';
import type { RecordedInfo } from '@/lib/replay/recording';

/**
 * Set while the run on screen is a recording: when it was made and with which
 * model. Panels read it to say so, and to stop offering a choice that was
 * already made when the run was recorded.
 */
export const RunRecordedContext = createContext<RecordedInfo | undefined>(undefined);

export function useRecorded(): RecordedInfo | undefined {
  return useContext(RunRecordedContext);
}

/**
 * The catalog a run was made against: the tools and people of the workspace as
 * they were when the run started. The run screen provides it; panels read it
 * to put plain names on tools.
 */
export const RunCatalogContext = createContext<Catalog | undefined>(undefined);

const EMPTY = new Map<string, Catalog>();

/** A stand-in with no tools, used while the workspace is still loading. */
function emptyCatalog(companyName: string): Catalog {
  let c = EMPTY.get(companyName);
  if (!c) {
    c = { company: { id: 'unknown', name: companyName || 'Unknown company' }, version: '1', systems: [], operations: [], directory: [] };
    EMPTY.set(companyName, c);
  }
  return c;
}

export function useRunCatalog(companyName = ''): Catalog {
  return useContext(RunCatalogContext) ?? emptyCatalog(companyName);
}
