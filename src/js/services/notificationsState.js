import {apiDelete, apiGet, apiPatch, apiPost, apiPut} from './apiClient.js';
import {getAppState} from './authState.js';
import {showToast} from '../components/toast.js';

let state = {
  unreadCount: 0,
  unreadCountError: false,
  items: [],
  announcements: [],
  pagination: {page: 1, totalPages: 1, total: 0, limit: 25},
  loading: false,
  error: null,
  lastFilter: 'ALL',
  lastCategory: 'ALL',
  streamConnected: false,
};

let pollTimer = null;
let eventSource = null;
let reconnectTimer = null;
let sseRetryCount = 0;
let sseModeKnown = null; // 'sse' | 'polling' | null
let probeInFlight = false;
let visibilityBound = false;
let inFlightFetchKey = null;
let inFlightFetchPromise = null;
const listeners = new Set();

function handleVisibilityChange() {
  if (document.visibilityState !== 'visible') return;
  const {user, demoSession} = getAppState();
  if (user || demoSession?.isDemo) {
    refreshUnreadCount();
  }
}

function bindVisibilityListener() {
  if (visibilityBound || typeof document === 'undefined') return;
  document.addEventListener('visibilitychange', handleVisibilityChange);
  visibilityBound = true;
}

function unbindVisibilityListener() {
  if (!visibilityBound || typeof document === 'undefined') return;
  document.removeEventListener('visibilitychange', handleVisibilityChange);
  visibilityBound = false;
}

function notify() {
  const snapshot = getNotificationsState();
  for (const listener of listeners) {
    try {
      listener(snapshot);
    } catch {
      // keep notifying remaining subscribers
    }
  }
}

export function subscribeNotifications(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getNotificationsState() {
  return {
    ...state,
    items: [...state.items],
    announcements: [...state.announcements],
    pagination: {...state.pagination},
  };
}

function closeStream() {
  if (eventSource) {
    try {
      eventSource.close();
    } catch {
      // ignore close errors
    }
    eventSource = null;
  }
  if (reconnectTimer) {
    window.clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  state = {...state, streamConnected: false};
}

export function resetNotificationsState() {
  if (pollTimer) {
    window.clearInterval(pollTimer);
    pollTimer = null;
  }
  unbindVisibilityListener();
  sseRetryCount = 0;
  sseModeKnown = null;
  probeInFlight = false;
  inFlightFetchKey = null;
  inFlightFetchPromise = null;
  closeStream();
  state = {
    unreadCount: 0,
    unreadCountError: false,
    items: [],
    announcements: [],
    pagination: {page: 1, totalPages: 1, total: 0, limit: 25},
    loading: false,
    error: null,
    lastFilter: 'ALL',
    lastCategory: 'ALL',
    streamConnected: false,
  };
  notify();
}

export async function refreshUnreadCount() {
  const {user, demoSession} = getAppState();
  if (!user && !demoSession?.isDemo) {
    resetNotificationsState();
    return 0;
  }
  try {
    const res = await apiGet('/api/notifications/unread-count', {skipAuthClear: true});
    state = {
      ...state,
      unreadCount: Number(res?.unreadCount || 0),
      unreadCountError: false,
    };
    notify();
  } catch {
    state = {...state, unreadCountError: true};
    notify();
  }
  return state.unreadCount;
}

function startPollingLoop(intervalMs) {
  if (pollTimer) window.clearInterval(pollTimer);
  pollTimer = window.setInterval(() => {
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
    const {user: curUser, demoSession: curDemo} = getAppState();
    if (curUser || curDemo?.isDemo) refreshUnreadCount();
  }, intervalMs);
}

function openSseStream() {
  if (typeof window.EventSource !== 'function' || eventSource || sseRetryCount >= 3) return;

  try {
    const es = new window.EventSource('/api/notifications/stream', {withCredentials: true});
    eventSource = es;

    es.addEventListener('ready', (ev) => {
      sseRetryCount = 0;
      try {
        const data = JSON.parse(ev.data || '{}');
        state = {
          ...state,
          streamConnected: true,
          unreadCountError: false,
          unreadCount:
            data.unreadCount !== undefined ? Number(data.unreadCount || 0) : state.unreadCount,
        };
        notify();
      } catch {
        state = {...state, streamConnected: true};
        notify();
      }
    });

    es.addEventListener('notification', (ev) => {
      try {
        const payload = JSON.parse(ev.data || '{}');
        const incoming = payload?.notification || payload;
        if (!incoming?.id) return;
        const alreadyInList = state.items.some((item) => item.id === incoming.id);
        const nextItems = alreadyInList ? state.items : [incoming, ...state.items].slice(0, 30);

        state = {
          ...state,
          unreadCount: alreadyInList ? state.unreadCount : state.unreadCount + 1,
          items: nextItems,
        };
        notify();
        if (incoming.title) {
          showToast(incoming.title, 'success');
        }
      } catch {
        refreshUnreadCount();
      }
    });

    es.onerror = () => {
      closeStream();
      sseRetryCount += 1;
      const {user: cur} = getAppState();
      if (cur && !reconnectTimer && sseRetryCount < 3) {
        reconnectTimer = window.setTimeout(() => {
          reconnectTimer = null;
          openSseStream();
        }, 12000);
      }
    };
  } catch {
    // Fallback cleanly to interval polling
  }
}

export function startNotificationStream() {
  const {user, demoSession} = getAppState();
  const isDemo = Boolean(demoSession?.isDemo);
  if (!user && !isDemo) {
    resetNotificationsState();
    return;
  }

  bindVisibilityListener();
  refreshUnreadCount();

  if (isDemo) {
    closeStream();
    startPollingLoop(25000);
    return;
  }

  // Polling interval scales down when SSE is unavailable (e.g., serverless deployments)
  startPollingLoop(sseModeKnown === 'polling' ? 30000 : 60000);

  if (sseModeKnown === 'polling') {
    closeStream();
    return;
  }
  if (sseModeKnown === 'sse') {
    openSseStream();
    return;
  }
  if (probeInFlight || typeof window.EventSource !== 'function') return;

  probeInFlight = true;
  apiGet('/api/notifications/stream?check=1', {skipAuthClear: true})
    .then((res) => {
      const {user: curUser, demoSession: curDemo} = getAppState();
      if (!curUser || curDemo?.isDemo) return;
      if (res && res.streamingSupported === false) {
        sseModeKnown = 'polling';
        closeStream();
        startPollingLoop(30000);
        if (typeof res.unreadCount === 'number') {
          state = {...state, unreadCount: res.unreadCount, unreadCountError: false};
          notify();
        }
      } else {
        sseModeKnown = 'sse';
        openSseStream();
      }
    })
    .catch(() => {
      sseModeKnown = 'polling';
      closeStream();
      startPollingLoop(30000);
    })
    .finally(() => {
      probeInFlight = false;
    });
}

export function startNotificationPolling() {
  startNotificationStream();
}

export async function fetchNotifications({filter = 'ALL', category = 'ALL', page = 1, limit = 25} = {}) {
  const {user, demoSession} = getAppState();
  if (!user && !demoSession?.isDemo) {
    return {
      items: [],
      unreadCount: 0,
      announcements: [],
      pagination: {page: 1, totalPages: 1, total: 0, limit},
    };
  }

  const normalizedFilter = String(filter || 'ALL').toUpperCase();
  const normalizedCategory = String(category || 'ALL').toUpperCase();
  const params = new URLSearchParams({
    filter: normalizedFilter,
    category: normalizedCategory,
    page: String(page),
    limit: String(limit),
  });
  const requestKey = params.toString();

  if (inFlightFetchPromise && inFlightFetchKey === requestKey) {
    return inFlightFetchPromise;
  }

  state = {
    ...state,
    loading: true,
    error: null,
    lastFilter: normalizedFilter,
    lastCategory: normalizedCategory,
  };
  notify();

  inFlightFetchKey = requestKey;
  inFlightFetchPromise = apiGet(`/api/notifications?${requestKey}`, {skipAuthClear: true})
    .then((res) => {
      state = {
        ...state,
        unreadCount: Number(res?.unreadCount ?? state.unreadCount ?? 0),
        unreadCountError: false,
        items: Array.isArray(res?.items) ? res.items : [],
        announcements: Array.isArray(res?.announcements) ? res.announcements : [],
        pagination: res?.pagination || {page, limit, total: 0, totalPages: 1},
        loading: false,
        error: null,
      };
      notify();
      return res;
    })
    .catch((err) => {
      state = {
        ...state,
        loading: false,
        error: err?.message || 'Unable to load notifications right now.',
      };
      notify();
      throw err;
    })
    .finally(() => {
      if (inFlightFetchKey === requestKey) {
        inFlightFetchKey = null;
        inFlightFetchPromise = null;
      }
    });

  return inFlightFetchPromise;
}

export async function markNotificationRead(id) {
  const res = await apiPatch(`/api/notifications/${encodeURIComponent(id)}/read`, {});
  const target = state.items.find((i) => i.id === id);
  const wasUnread = target && !target.isRead;
  const nextUnread =
    res && typeof res.unreadCount === 'number'
      ? Math.max(0, res.unreadCount)
      : wasUnread
        ? Math.max(0, state.unreadCount - 1)
        : state.unreadCount;

  state = {
    ...state,
    unreadCount: nextUnread,
    unreadCountError: false,
    items: state.items.map((i) =>
      i.id === id ? {...i, isRead: true, readAt: res?.notification?.readAt || new Date().toISOString()} : i,
    ),
  };
  notify();
  return res;
}

export async function markAllNotificationsRead() {
  const res = await apiPost('/api/notifications/read-all', {});
  state = {
    ...state,
    unreadCount: typeof res?.unreadCount === 'number' ? Math.max(0, res.unreadCount) : 0,
    unreadCountError: false,
    items: state.items.map((i) => ({...i, isRead: true, readAt: i.readAt || new Date().toISOString()})),
  };
  notify();
  return res;
}

export async function archiveNotification(id) {
  const res = await apiPatch(`/api/notifications/${encodeURIComponent(id)}/archive`, {});
  const nextUnread =
    typeof res?.unreadCount === 'number' ? Math.max(0, res.unreadCount) : state.unreadCount;
  state = {
    ...state,
    unreadCount: nextUnread,
    items: state.items.filter((i) => i.id !== id),
  };
  notify();
  return res;
}

export async function deleteNotification(id) {
  const res = await apiDelete(`/api/notifications/${encodeURIComponent(id)}`);
  const nextUnread =
    typeof res?.unreadCount === 'number' ? Math.max(0, res.unreadCount) : state.unreadCount;
  state = {
    ...state,
    unreadCount: nextUnread,
    items: state.items.filter((i) => i.id !== id),
  };
  notify();
  return res;
}

export async function fetchNotificationPreferences() {
  return apiGet('/api/notifications/preferences');
}

export async function saveNotificationPreferences(prefs) {
  return apiPut('/api/notifications/preferences', prefs);
}
