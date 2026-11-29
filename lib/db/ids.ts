/** Row ids of workspaces and badges are UUIDs. Anything else cannot be a row, so it is never sent to the database. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const isUuid = (value: unknown): value is string => typeof value === 'string' && UUID.test(value);

/** Run ids are made by the server (run_ followed by random characters). Only the shape is checked here. */
export const isRunId = (value: unknown): value is string => typeof value === 'string' && /^[a-z0-9][a-z0-9_-]{3,59}$/i.test(value);

/** Badge ids are made by the orchestrator: bdg_ followed by a slug. */
export const isBadgeId = (value: unknown): value is string => typeof value === 'string' && /^[a-z0-9][a-z0-9_-]{0,79}$/i.test(value);
