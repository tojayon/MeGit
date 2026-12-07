import { z } from 'zod';
import { repositoryTextPathSchema } from './repository-files.js';
import type { RelationMergeView } from './types.js';

export const conflictTextLimit = 512 * 1024;
export const conflictRevisionSchema = z.string().regex(/^[0-9a-f]{64}$/);
export const conflictReadSchema = z.strictObject({
  session: z.uuid(),
  path: repositoryTextPathSchema,
});
export const conflictSaveSchema = conflictReadSchema.extend({
  revision: conflictRevisionSchema,
  value: z.string().max(conflictTextLimit),
});
export type ConflictRead = z.infer<typeof conflictReadSchema>;
export type ConflictSave = z.infer<typeof conflictSaveSchema>;
export type ConflictSnapshot = {
  path: string;
  revision: string;
  base: string | null;
  target: string;
  source: string;
  value: string;
};
export type PendingMerge = Extract<RelationMergeView, { phase: 'pending' }>;
export type ConflictBatchResult = {
  pending: PendingMerge;
  resolved: string[];
  paused: { path: string; reason: 'unsupported' | 'model' | 'changed'; detail?: string }[];
};

export function containsConflictMarkers(value: string) {
  return /^(?:<{4,}|>{4,})(?:[ \t].*)?\r?$/m.test(value);
}
