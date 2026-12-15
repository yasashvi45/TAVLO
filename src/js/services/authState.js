const TAB_TOKEN_KEY = 'tavlo_tab_session_token';
const DEMO_TOKEN_KEY = 'tavlo_demo_session_token';

function readStoredTabToken() {
  try {
    return window.sessionStorage.getItem(TAB_TOKEN_KEY) || null;
  } catch {
    return null;
  }
}

function writeStoredTabToken(token) {
  try {
    if (token) {
      window.sessionStorage.setItem(TAB_TOKEN_KEY, token);
    } else {
      window.sessionStorage.removeItem(TAB_TOKEN_KEY);
    }
  } catch {
    // ignore storage limits
  }
}

function readStoredDemoToken() {
  try {
    return window.sessionStorage.getItem(DEMO_TOKEN_KEY) || null;
  } catch {
    return null;
  }
}

function writeStoredDemoToken(token) {
  try {
    if (token) {
      window.sessionStorage.setItem(DEMO_TOKEN_KEY, token);
    } else {
      window.sessionStorage.removeItem(DEMO_TOKEN_KEY);
    }
  } catch {
    // ignore storage limits
  }
}

const state = {
  accessToken: readStoredTabToken(),
  user: null,
  business: null,
  demoToken: readStoredDemoToken(),
  demoSession: null,
  backendStatus: {
    checked: false,
    configured: false,
    connected: false,
    schemaReady: false,
    missingTableCount: 8,
  },
};

const listeners = new Set();

export function getAppState() {
  return {
    accessToken: state.accessToken,
    user: state.user ? {...state.user} : null,
    business: state.business ? {...state.business} : null,
    demoToken: state.demoToken,
    demoSession: state.demoSession ? {...state.demoSession} : null,
    backendStatus: {...state.backendStatus},
  };
}

export function setBackendStatus(status) {
  state.backendStatus = {
    checked: true,
    configured: Boolean(status?.configured),
    connected: Boolean(status?.connected),
    schemaReady: Boolean(status?.schemaReady),
    missingTableCount: Number(status?.missingTableCount ?? 0),
  };
  notify();
}

export function setSession({token, user, business = null}) {
  if (token !== undefined) {
    state.accessToken = token || null;
    writeStoredTabToken(state.accessToken);
  }
  state.user = user || null;
  state.business = business || null;
  state.demoToken = null;
  state.demoSession = null;
  writeStoredDemoToken(null);
  notify();
}

export function updateBusinessSummary(business) {
  state.business = business ? {...business} : null;
  notify();
}

export function clearSession() {
  state.accessToken = null;
  writeStoredTabToken(null);
  state.user = null;
  state.business = null;
  notify();
}

export function setDemoSession({demoToken, demoSession}) {
  if (demoToken !== undefined) {
    state.demoToken = demoToken || null;
    writeStoredDemoToken(state.demoToken);
  }
  state.demoSession = demoSession ? {...demoSession} : null;
  state.accessToken = null;
  writeStoredTabToken(null);
  state.user = null;
  state.business = null;
  notify();
}

export function updateDemoSessionProfile(patch) {
  if (!state.demoSession) return;
  state.demoSession = {
    ...state.demoSession,
    ...patch,
    business:
      patch?.business !== undefined
        ? patch.business
          ? {...(state.demoSession.business || {}), ...patch.business}
          : null
        : state.demoSession.business,
  };
  notify();
}

export function clearDemoSession() {
  state.demoToken = null;
  writeStoredDemoToken(null);
  state.demoSession = null;
  notify();
}

export function subscribeAppState(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function notify() {
  const snapshot = getAppState();
  listeners.forEach((listener) => listener(snapshot));
}
