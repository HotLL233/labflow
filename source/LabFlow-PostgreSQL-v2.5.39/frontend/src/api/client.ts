import { client } from './http';
export { ApiBusinessError, requireApiSuccess, downloadFile } from './http';
export * from './masterData';
export * from './workload';
export * from './workloadPreview';
export * from './rd';
export * from './sampleInfo';
export * from './system';
export * from './help';
export * from './personnelChange';
export * from './admin';

import type { ApiResponse } from '../types';

export interface MaterialsSsoConfig {
  enabled: boolean;
  portal_url: string;
  has_secret: boolean;
  secret_source: 'database' | 'config' | 'none';
  effective_ready: boolean;
}

export const getMaterialsSsoConfig = async () => {
  const response = await client.get<ApiResponse<MaterialsSsoConfig>>('/sso/materials-config');
  return response.data;
};

export const updateMaterialsSsoConfig = async (payload: { enabled: boolean; portal_url: string; sso_secret?: string }) => {
  const response = await client.put<ApiResponse<MaterialsSsoConfig>>('/sso/materials-config', payload);
  return response.data;
};

export const launchMaterialsSso = async () => {
  const response = await client.post<ApiResponse<{ ticket: string; redirect_url: string; expires_in: number }>>('/sso/materials-ticket');
  return response.data;
};

export default client;
