import {ROUTE_DEFINITIONS} from '../config/routes.js';

function compilePattern(pattern) {
  const paramNames = [];
  const regexSource = pattern
    .split('/')
    .map((segment) => {
      if (segment.startsWith(':')) {
        paramNames.push(segment.slice(1));
        return '([^/]+)';
      }
      return segment.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    })
    .join('/');

  return {
    regex: new RegExp(`^${regexSource}$`),
    paramNames,
  };
}

const compiledRoutes = ROUTE_DEFINITIONS.map((route) => ({
  ...route,
  ...compilePattern(route.path),
}));

export function matchRoute(pathname) {
  const normalized = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;

  for (const route of compiledRoutes) {
    const match = normalized.match(route.regex);
    if (match) {
      const params = {};
      route.paramNames.forEach((name, idx) => {
        params[name] = decodeURIComponent(match[idx + 1] || '');
      });
      return {route, params};
    }
  }

  return {route: null, params: {}};
}

let activeNavigate = (to) => {
  if (to) window.location.assign(to);
};

export function navigate(to, options) {
  return activeNavigate(to, options);
}

export function createRouter({onRouteChange}) {
  function renderCurrent() {
    const {pathname, search} = window.location;
    const matched = matchRoute(pathname);
    if (matched.route) {
      document.title = matched.route.title;
    } else {
      document.title = 'Page Not Found — TAVLO';
    }
    onRouteChange({
      pathname,
      searchParams: new URLSearchParams(search),
      route: matched.route,
      params: matched.params,
    });
  }

  function scrollToHashOrTop(hash) {
    if (hash && hash.length > 1) {
      const targetId = hash.slice(1);
      const prefersReduced =
        typeof window !== 'undefined' &&
        window.matchMedia &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      window.requestAnimationFrame(() => {
        const el = document.getElementById(targetId);
        if (el) {
          el.scrollIntoView({behavior: prefersReduced ? 'auto' : 'smooth', block: 'start'});
        }
      });
      return;
    }
    window.scrollTo({top: 0, behavior: 'auto'});
  }

  function navigateInternal(to, {replace = false} = {}) {
    if (!to || typeof to !== 'string') return;
    const targetUrl = new URL(to, window.location.origin);
    if (targetUrl.origin !== window.location.origin) return;

    const sameDocument =
      targetUrl.pathname === window.location.pathname &&
      targetUrl.search === window.location.search;

    const currentFull = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    const nextFull = `${targetUrl.pathname}${targetUrl.search}${targetUrl.hash}`;

    if (currentFull !== nextFull) {
      if (replace) {
        window.history.replaceState({}, '', nextFull);
      } else {
        window.history.pushState({}, '', nextFull);
      }
    }

    if (sameDocument && targetUrl.hash) {
      scrollToHashOrTop(targetUrl.hash);
      return;
    }

    renderCurrent();
    scrollToHashOrTop(targetUrl.hash);
  }

  activeNavigate = navigateInternal;

  function handleDocumentClick(event) {
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    ) {
      return;
    }

    const anchor = event.target instanceof Element ? event.target.closest('a[data-link]') : null;
    if (!anchor) return;

    const href = anchor.getAttribute('href');
    if (!href || href.startsWith('#')) return;

    event.preventDefault();
    navigateInternal(href);
  }

  function start() {
    document.addEventListener('click', handleDocumentClick);
    window.addEventListener('popstate', renderCurrent);
    renderCurrent();
  }

  return {
    start,
    navigate: navigateInternal,
  };
}
