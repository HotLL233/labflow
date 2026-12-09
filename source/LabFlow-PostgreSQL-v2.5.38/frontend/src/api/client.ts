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

export const launchMaterialsSso = async () => {
  const response = await client.post<ApiResponse<{ ticket: string; redirect_url: string; expires_in: number }>>('/sso/materials-ticket');
  return response.data;
};

export default client;
