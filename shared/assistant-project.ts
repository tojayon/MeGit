import { z } from 'zod';
import type { LocalServiceTarget } from './local-service.js';
import type { ErrorInfo } from './messages.js';

export const projectGrantSchema = z.strictObject({ id: z.uuid(), conversationId: z.uuid() });
export type ProjectGrant = z.infer<typeof projectGrantSchema>;

export interface ProjectPlan {
  id: string;
  summary: string;
  read: string[];
  directories: string[];
  files: { path: string; before: string | null; content: string }[];
  service?: LocalServiceTarget;
  serviceAvailable?: boolean;
  replacesService?: boolean;
  build?: Omit<LocalServiceTarget, 'port'>;
  buildAvailable?: boolean;
  replacesBuild?: boolean;
}

export interface ProjectResult {
  written: string[];
  createdDirectories: string[];
  configured: boolean;
  configuredBuild?: boolean;
  error?: ErrorInfo;
}
