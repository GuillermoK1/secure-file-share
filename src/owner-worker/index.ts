import { Refusal, respond } from '../shared/http';
import { UUID_PATTERN } from '../shared/schemas';
import { createVerifier } from './access';
import { runCleanupJob } from './cleanup-job';
import * as routes from './routes';

const REQUEST_PATH = new RegExp(`^/api/owner/requests/(${UUID_PATTERN})$`);
const CLOSE_PATH = new RegExp(`^/api/owner/requests/(${UUID_PATTERN})/close$`);
const FILE_PATH = new RegExp(`^/api/owner/files/(${UUID_PATTERN})$`);

const isAuthorized = createVerifier({ fetch: (url, init) => fetch(url, init), now: () => Date.now() });

async function route(request: Request, env: routes.Env): Promise<Response> {
  // Both checks run before any routing.
  if (!(await isAuthorized(request, env))) throw new Refusal('sign-in-required');
  const { pathname, origin } = new URL(request.url);
  const { method } = request;
  if (
    request.headers.get('X-Requested-With') !== 'XMLHttpRequest' ||
    (method !== 'GET' && request.headers.get('Origin') !== origin)
  ) {
    throw new Refusal('request-blocked');
  }

  if (pathname === '/api/owner/key') {
    if (method === 'GET') return routes.getKey(env);
    if (method === 'POST') return routes.saveKey(request, env);
  }
  if (pathname === '/api/owner/requests') {
    if (method === 'GET') return routes.listRequests(env);
    if (method === 'POST') return routes.createRequest(request, env);
  }
  const closeId = CLOSE_PATH.exec(pathname)?.[1];
  if (closeId && method === 'POST') return routes.closeRequest(env, closeId);
  const requestId = REQUEST_PATH.exec(pathname)?.[1];
  if (requestId && method === 'DELETE') return routes.removeRequest(env, requestId);
  const fileId = FILE_PATH.exec(pathname)?.[1];
  if (fileId && method === 'GET') return routes.downloadFile(env, fileId);
  throw new Refusal('not-found');
}

export default {
  fetch: (request, env) => respond(() => route(request, env)),
  scheduled: (controller, env) => runCleanupJob(env, controller.scheduledTime),
} satisfies ExportedHandler<routes.Env>;
