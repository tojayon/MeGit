import type { ErrorInfo } from './messages.js';

export interface LocalServiceTarget {
  kind: 'npm' | 'powershell';
  directory: string;
  entry: string;
  port: number | null;
  outputDirectory?: string;
}

export interface LocalServiceConfig extends LocalServiceTarget {
  revision: string;
}

export type LocalServiceAction = 'start' | 'stop' | 'restart';
export type LocalTaskKind = 'service' | 'build';

export interface ActiveLocalService {
  repoId: string;
  status: 'starting' | 'running' | 'stopping';
}

export interface LocalServiceCardState {
  repoId: string;
  revision: string | null;
  status: LocalServiceState['status'];
  runningSince?: number;
  error?: ErrorInfo;
  exitCode?: number;
}

export interface LocalServiceState {
  config: LocalServiceConfig | null;
  available: boolean;
  status: 'stopped' | 'starting' | 'running' | 'stopping' | 'failed';
  runningSince?: number;
  error?: ErrorInfo;
  ownerPid?: number;
  exitCode?: number;
  log: string;
}
