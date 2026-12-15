import {clearDemoSession, clearSession, getAppState} from './authState.js';

export function resolveApiEndpoint(endpoint) {
  if (typeof endpoint !== 'string') return endpoint;
  const {demoToken, demoSession} = getAppState();
  const inDemo = Boolean(demoSession?.isDemo || demoToken);
  if (
    inDemo &&
    endpoint.startsWith('/api/') &&
    !endpoint.startsWith('/api/auth/') &&
    !endpoint.startsWith('/api/demo/') &&
    !endpoint.startsWith('/api/health')
  ) {
    return `/api/demo/proxy/${endpoint.slice('/api/'.length)}`;
  }
  return endpoint;
}

export class ApiClientError extends Error {
  constructor(message, status, code, details = null) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

let sessionCheckPromise = null;

async function verifySessionBeforeClearing() {
  if (sessionCheckPromise) return sessionCheckPromise;

  sessionCheckPromise = (async () => {
    try {
      const {accessToken} = getAppState();
      const headers = new Headers({'X-Requested-With': 'TAVLO-SPA'});
      if (accessToken) {
        headers.set('Authorization', `Bearer ${accessToken}`);
      }
      const res = await fetch('/api/auth/me', {
        method: 'GET',
        credentials: 'same-origin',
        headers,
      });
      if (res.status === 401) {
        clearSession();
        return false;
      }
      if (res.ok) {
        const data = await res.json().catch(() => null);
        if (!data?.user) {
          clearSession();
          return false;
        }
        return true;
      }
      // Transient 5xx/network responses must NOT log the user out
      return true;
    } catch {
      return true;
    } finally {
      sessionCheckPromise = null;
    }
  })();

  return sessionCheckPromise;
}

export async function apiRequest(endpoint, options = {}) {
  const {accessToken, user, demoToken, demoSession} = getAppState();
  const resolvedEndpoint = resolveApiEndpoint(endpoint);
  const isDemoEndpoint = typeof resolvedEndpoint === 'string' && resolvedEndpoint.startsWith('/api/demo/');
  const isDemoProxy = typeof resolvedEndpoint === 'string' && resolvedEndpoint.startsWith('/api/demo/proxy/');
  const headers = new Headers(options.headers || {});

  if (!headers.has('Content-Type') && options.body && !(options.body instanceof FormData)) {
    headers.set('Content-Type', 'application/json');
  }

  if (!headers.has('X-Requested-With')) {
    headers.set('X-Requested-With', 'TAVLO-SPA');
  }

  if (isDemoEndpoint) {
    if (demoToken && !headers.has('X-Tavlo-Demo-Token')) {
      headers.set('X-Tavlo-Demo-Token', demoToken);
    }
  } else if (accessToken && !demoSession?.isDemo && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${accessToken}`);
  }

  const response = await fetch(resolvedEndpoint, {
    ...options,
    credentials: options.credentials || 'same-origin',
    headers,
  });

  let payload = null;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }

  if (!response.ok) {
    if (isDemoProxy && response.status === 401 && !options.skipAuthClear) {
      clearDemoSession();
    } else if (!isDemoEndpoint && response.status === 401 && (accessToken || user) && !options.skipAuthClear) {
      if (resolvedEndpoint.includes('/api/auth/me')) {
        clearSession();
      } else {
        await verifySessionBeforeClearing();
      }
    }
    const code = payload?.code || 'REQUEST_FAILED';
    if (
      response.status === 429 ||
      code === 'MAPS_QUOTA_OR_RESTRICTED' ||
      code === 'RESOURCE_EXHAUSTED'
    ) {
      window.dispatchEvent(new CustomEvent('gmp-quota-exceeded', {detail: {endpoint: resolvedEndpoint, code}}));
    }
    const message = payload?.error || `Request failed with status ${response.status}`;
    throw new ApiClientError(message, response.status, code, payload?.details || null);
  }

  return payload;
}

export function apiGet(endpoint, options = {}) {
  return apiRequest(endpoint, {...options, method: 'GET'});
}

export function apiPost(endpoint, body, options = {}) {
  return apiRequest(endpoint, {
    ...options,
    method: 'POST',
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}

export function apiPut(endpoint, body, options = {}) {
  return apiRequest(endpoint, {
    ...options,
    method: 'PUT',
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}

export function apiPatch(endpoint, body, options = {}) {
  return apiRequest(endpoint, {
    ...options,
    method: 'PATCH',
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}

export function apiDelete(endpoint, options = {}) {
  return apiRequest(endpoint, {...options, method: 'DELETE'});
}

export async function apiFetchBlob(endpoint, options = {}) {
  const {accessToken, user, demoToken, demoSession} = getAppState();
  const resolvedEndpoint = resolveApiEndpoint(endpoint);
  const isDemoEndpoint = typeof resolvedEndpoint === 'string' && resolvedEndpoint.startsWith('/api/demo/');
  const isDemoProxy = typeof resolvedEndpoint === 'string' && resolvedEndpoint.startsWith('/api/demo/proxy/');
  const headers = new Headers({'X-Requested-With': 'TAVLO-SPA'});

  if (isDemoEndpoint) {
    if (demoToken) {
      headers.set('X-Tavlo-Demo-Token', demoToken);
    }
  } else if (accessToken && !demoSession?.isDemo) {
    headers.set('Authorization', `Bearer ${accessToken}`);
  }

  const response = await fetch(resolvedEndpoint, {
    method: 'GET',
    credentials: 'same-origin',
    headers,
  });

  if (!response.ok) {
    if (isDemoProxy && response.status === 401 && !options.skipAuthClear) {
      clearDemoSession();
    } else if (!isDemoEndpoint && response.status === 401 && (accessToken || user) && !options.skipAuthClear) {
      await verifySessionBeforeClearing();
    }
    let message = `Download failed (${response.status})`;
    try {
      const errJson = await response.json();
      if (errJson?.error) message = errJson.error;
    } catch {
      // ignore non-json error
    }
    throw new ApiClientError(message, response.status, 'DOWNLOAD_FAILED');
  }

  const contentType = response.headers.get('content-type') || 'application/octet-stream';
  const disposition = response.headers.get('content-disposition') || '';
  const blob = await response.blob();
  return {blob, contentType, disposition};
}

export async function fetchBackendHealth() {
  return apiRequest('/api/health', {method: 'GET', skipAuthClear: true});
}

export async function startDemoSessionApi(role) {
  return apiPost('/api/demo/session', {role}, {skipAuthClear: true});
}

export async function exitDemoSessionApi() {
  return apiPost('/api/demo/exit', {}, {skipAuthClear: true});
}

export async function resetDemoSandboxApi() {
  return apiPost('/api/demo/reset', {}, {skipAuthClear: true});
}
