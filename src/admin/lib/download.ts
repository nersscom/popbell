import { request } from './api.ts';
import { API } from './base.ts';

/**
 * Files are fetched by the browser itself, so that a large one never passes through this page. An error would end up
 * in the saved file, so ask first: `request` reports it here and brings up the login when the session is over.
 */
export async function download(path: string, check: string): Promise<unknown> {
  // The trial console has no files to give away and says so when it is asked for one.
  const answer = await request<unknown>('GET', API.startsWith('/try/') ? path : check);
  if ((answer as { problem?: unknown }).problem) return answer;
  const link = document.createElement('a');
  link.href = API + path;
  link.download = '';
  document.body.append(link);
  link.click();
  link.remove();
  return answer;
}
