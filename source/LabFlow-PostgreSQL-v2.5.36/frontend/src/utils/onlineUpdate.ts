import type { User } from '../types';

export interface OnlineUpdateJob {
  id: string;
  version: string;
  phase: 'queued' | 'preparing' | 'verifying' | 'stopping' | 'backing_up' | 'installing' | 'restarting' | 'succeeded' | 'failed' | 'needs_attention';
  updated_at: number;
  reason: string | null;
}

export interface OnlineUpdateStatus {
  current_version: string;
  availability: 'unsupported' | 'disabled' | 'invalid_source' | 'worker_unavailable' | 'restore_pending' | 'ready';
  source: 'local_first' | 'local_only' | 'github_only' | null;
  job: OnlineUpdateJob | null;
}

export interface OnlineUpdateCandidate {
  package: { version: string; sha256: string; size: number };
  local_verified: boolean;
}

export const canManageOnlineUpdates = (user: Pick<User, 'is_admin' | 'is_system_admin' | 'is_public_account' | 'is_rd_public_account' | 'is_analysis_public_account'> | null) =>
  Boolean(user && (user.is_system_admin ?? user.is_admin) && !user.is_public_account && !user.is_rd_public_account && !user.is_analysis_public_account);

export const updateIsRunning = (job?: OnlineUpdateJob | null) =>
  Boolean(job && !['succeeded', 'failed', 'needs_attention'].includes(job.phase));

export const canInstallOnlineUpdate = (status: OnlineUpdateStatus | null, candidate: OnlineUpdateCandidate | null | undefined) =>
  status?.availability === 'ready' && !updateIsRunning(status.job) && status.job?.phase !== 'needs_attention'
  && Boolean(candidate && candidate.package.version !== status.current_version);
