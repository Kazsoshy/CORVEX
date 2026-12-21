import { useMemo, useState, useCallback, useEffect } from 'react';
import { Link, Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { CollectorPageBody } from './components/collector/CollectorPageBody';
import { SalesPageBody } from './components/sales/SalesPageBody';
import { WarehousePageBody } from './components/warehouse/WarehousePageBody';
import { OperatingManagerPageBody } from './components/operatingManager/OperatingManagerPageBody';
import { BranchManagerPageBody } from './components/branchManager/BranchManagerPageBody';
import { CustomerPageBody } from './components/customer/CustomerPageBody';
import { SuperAdminPageBody } from './components/superAdmin/SuperAdminPageBody';
import { Toast, useToast } from './components/shared/Toast';
import { getEntryPathForRole, logout, getCurrentUser, getUserAssignedLocation, refreshSessionPermissions } from './api/authService.js';
import { IdleSessionMonitor } from './components/IdleSessionMonitor.jsx';
import {
  canAccessSuperAdminPage,
  filterNavByPermissions,
  firstAllowedSuperAdminPath,
} from './utils/permissions.js';
import logo from './assets/corvex-logo.png';
import { LoginPage } from './components/auth/LoginPage';
import { PasswordResetPage } from './components/auth/PasswordResetPage';
import { LandingPage } from './components/landing/LandingPage';
import { PrivacyNoticePage } from './components/privacy/PrivacyNoticePage';
import { ActivatePortalPage } from './components/auth/ActivatePortalPage';
import { NavIcon } from './navIcons';
import { StatusBadge } from './components/StatusBadge';
import { StatsGrid } from './components/shared/StatsGrid';
import LeafletMap from './components/common/LeafletMap';
import { LogoutConfirmDialog } from './components/LogoutConfirmDialog';
import { ConfirmHost } from './components/shared/confirmAction.jsx';
import { collectorRole } from './rolePages/collector';
import { isCollectorNavActive, resolveCollectorPage } from './utils/collectorRoutes';
import { isSalesNavActive, resolveSalesPage } from './utils/salesRoutes';
import { getWarehouseLegacyRedirect, isWarehouseNavActive, resolveWarehousePage } from './utils/warehouseRoutes';
import { getPaymentHistoryLegacyRedirect } from './utils/paymentHistoryRoutes.js';
import { isOperatingManagerNavActive, resolveOperatingManagerPage } from './utils/operatingManagerRoutes';
import { isCustomerAuthPath, isCustomerNavActive, resolveCustomerPage } from './utils/customerRoutes';
import { salesRole } from './rolePages/sales';
import { warehouseRole } from './rolePages/warehouse';
import { operatingManagerRole } from './rolePages/operatingManager';
import { branchManagerRole } from './rolePages/branchManager';
import { customerRole } from './rolePages/customer';
import { superAdminRole } from './rolePages/superAdmin';
import { resolveSuperAdminPage, isSuperAdminNavActive } from './utils/superAdminRoutes';
import { isBranchManagerNavActive, resolveBranchManagerPage } from './utils/branchManagerRoutes';
import { SIDEBAR_EVENT, isSidebarCollapsedPref, setSidebarCollapsedPref } from './settings/preferences.js';
import { ShortcutDialog } from './components/shared/ShortcutDialog';
import { TopNavbar } from './components/shared/TopNavbar';
import { useMyAvatar } from './components/shared/ProfilePhoto.jsx';
import { fetchNotifications } from './api/notificationService.js';
import { useI18n } from './i18n/I18nProvider.jsx';

/** Roles that have a dedicated personal settings page (not system/ops settings). */
const PERSONAL_SETTINGS_PREFIXES = new Set([
  'sales',
  'warehouse',
  'collector',
  'branch-manager',
  'customer',
]);

const ROLES = [collectorRole, salesRole, warehouseRole, operatingManagerRole, branchManagerRole, customerRole, superAdminRole];
const ROLE_BY_KEY = Object.fromEntries(ROLES.map((role) => [role.key, role]));
const ROUTE_REGISTRY = Object.assign({}, ...ROLES.map((role) => role.routes));

/** Primary bottom-nav shortcuts per role (path prefixes; first 4 matched links win). */
const MOBILE_TAB_PATHS_BY_ROLE = {
  collector: [
    '/collector/dashboard',
    '/collector/route',
    '/collector/history',
    '/collector/accounts',
    '/collector/office-collection',
    '/collector/long-overdue',
  ],
  sales: ['/sales/dashboard', '/sales/schedule', '/sales/log-sale', '/sales/customers'],
  warehouse: ['/warehouse/dashboard', '/warehouse/transfers', '/warehouse/branch-stock', '/warehouse/products'],
  operatingManager: [
    '/operating-manager/dashboard',
    '/operating-manager/operations/approval-center',
    '/operating-manager/reports',
    '/operating-manager/admin/inventory',
  ],
  branchManager: [
    '/branch-manager/dashboard',
    '/branch-manager/approval-center',
    '/branch-manager/field-operations/collectors',
    '/branch-manager/customers',
  ],
  customer: [
    '/customer/dashboard',
    '/customer/payment-schedule',
    '/customer/payment-history',
    '/customer/receipts',
  ],
  superAdmin: [
    '/super-admin/dashboard',
    '/super-admin/users',
    '/super-admin/roles',
    '/super-admin/audit-logs',
  ],
};

function pathKey(to = '') {
  return String(to).split('?')[0].replace(/\/$/, '') || '/';
}

function pickMobileTabItems(role, flatLinks = []) {
  const priorities = MOBILE_TAB_PATHS_BY_ROLE[role?.key] || [];
  if (!priorities.length) return flatLinks.slice(0, 4);
  const picked = [];
  const seen = new Set();
  for (const priority of priorities) {
    const want = pathKey(priority);
    const match = flatLinks.find((link) => {
      const key = pathKey(link.to);
      return key === want || key.startsWith(`${want}/`);
    });
    if (!match) continue;
    const key = pathKey(match.to);
    if (seen.has(key)) continue;
    seen.add(key);
    picked.push(match);
    if (picked.length >= 4) return picked;
  }
  for (const link of flatLinks) {
    const key = pathKey(link.to);
    if (seen.has(key)) continue;
    seen.add(key);
    picked.push(link);
    if (picked.length >= 4) break;
  }
  return picked;
}

/** Customer sidebar links that are hidden but not removed; routes and pages stay intact. Delete a label to restore its link. */
const HIDDEN_CUSTOMER_SIDEBAR_LABELS = new Set(['Notifications', 'My Profile', 'Account Settings']);

/** Profile, Settings, and Notifications stay in the global top navbar, not the main sidebar navigation. */
function isSidebarUtilityNavLink(link, { keepNotifications = false } = {}) {
  if (!link) return false;
  const label = String(link.label || '').trim().toLowerCase();
  if (label === 'profile' || label === 'settings') return true;
  if (!keepNotifications && label === 'notifications') return true;
  const path = String(link.to || '');
  if (keepNotifications) return /\/profile\/?$/i.test(path);
  return /\/(profile|notifications)\/?$/i.test(path);
}

function withoutStandaloneProfileNav(links = [], options) {
  return links.filter((link) => !isSidebarUtilityNavLink(link, options));
}

function navPathKey(to) {
  return String(to || '').split('?')[0];
}

function dedupeNavItems(items = []) {
  const seen = new Set();
  return items.filter((link) => {
    const key = navPathKey(link.to);
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function sidebarSectionsWithoutProfile(sections = [], options) {
  return sections
    .map((section) => ({
      ...section,
      items: dedupeNavItems(withoutStandaloneProfileNav(section.items || [], options)),
    }))
    .filter((section) => section.items.length > 0);
}

function rolePathPrefix(role) {
  if (!role?.entryPath) return null;
  return String(role.entryPath).split('/').filter(Boolean)[0] || null;
}

function profilePathForRole(role) {
  if (role?.key === 'customer') return '/customer/my-profile';
  const prefix = rolePathPrefix(role);
  return prefix ? `/${prefix}/profile` : null;
}

function notificationsPathForRole(role) {
  const prefix = rolePathPrefix(role);
  return prefix ? `/${prefix}/notifications` : null;
}

function settingsPathForRole(role) {
  const prefix = rolePathPrefix(role);
  if (!prefix) return null;
  if (prefix === 'customer') return '/customer/account-settings?tab=settings';
  if (PERSONAL_SETTINGS_PREFIXES.has(prefix)) return `/${prefix}/settings`;
  return `/${prefix}/profile?tab=settings`;
}

function customerAccountMenuPath(itemId) {
  if (itemId === 'security') return '/customer/account-settings?tab=security';
  if (itemId === 'session') return '/customer/account-settings?tab=activity';
  if (itemId === 'settings') return '/customer/account-settings?tab=settings';
  return '/customer/my-profile';
}

function profileTabPath(profilePath, tab) {
  if (!profilePath) return null;
  if (!tab || tab === 'account') return profilePath;
  return `${profilePath}?tab=${encodeURIComponent(tab)}`;
}

function resolveAccountMenuActiveId(pathname, search, profilePath, settingsPath) {
  const params = new URLSearchParams(search || '');
  const tab = String(params.get('tab') || '').trim().toLowerCase();

  if (
    pathname === '/customer/my-profile'
    || pathname === '/customer/profile'
    || pathname === '/customer/account-details'
  ) {
    return 'account';
  }
  if (pathname === '/customer/account-settings' || pathname === '/customer/settings') {
    if (tab === 'security') return 'security';
    if (tab === 'session' || tab === 'activity') return 'session';
    if (tab === 'settings') return 'settings';
    return 'account';
  }

  if (settingsPath && !settingsPath.includes('?') && pathname === settingsPath) {
    return 'settings';
  }
  if (profilePath && pathname === profilePath) {
    if (tab === 'security') return 'security';
    if (tab === 'session' || tab === 'activity') return 'session';
    if (tab === 'settings') return 'settings';
    return 'account';
  }
  return null;
}

function App() {
  return (
    <>
    <ConfirmHost />
    <IdleSessionMonitor />
    <Routes>
      <Route path="/" element={<LandingPage />} />
      <Route path="/privacy" element={<PrivacyNoticePage />} />
      <Route path="/login" element={<LoginPage />} />
      <Route path="/activate-account" element={<ActivatePortalPage />} />
      <Route path="/collector" element={<Navigate to={collectorRole.entryPath} replace />} />
      <Route path="/sales" element={<Navigate to={salesRole.entryPath} replace />} />
      <Route path="/warehouse" element={<Navigate to={warehouseRole.entryPath} replace />} />
      <Route path="/branch-manager" element={<Navigate to={branchManagerRole.entryPath} replace />} />
      <Route path="/admin" element={<Navigate to="/operating-manager/dashboard" replace />} />
      <Route path="/operating-manager" element={<Navigate to={operatingManagerRole.entryPath} replace />} />
      <Route path="/customer" element={<Navigate to={customerRole.entryPath} replace />} />
      <Route path="/super-admin" element={<Navigate to={superAdminRole.entryPath} replace />} />
      <Route path="*" element={<PrototypeShell />} />
    </Routes>
    </>
  );
}

function PrototypeShell() {
  const location = useLocation();
  const navigate = useNavigate();
  const { t, tn } = useI18n();
  const currentRole = roleFromPath(location.pathname);
  const isCollector = currentRole?.key === 'collector';
  const isSales = currentRole?.key === 'sales';
  const isWarehouse = currentRole?.key === 'warehouse';
  const isOperatingManager = currentRole?.key === 'operatingManager';
  const isBranchManager = currentRole?.key === 'branchManager';
  const isCustomer = currentRole?.key === 'customer';
  const isSuperAdmin = currentRole?.key === 'superAdmin';
  const currentUser = getCurrentUser();
  const avatarSrc = useMyAvatar(Boolean(currentUser));
  const userAssignedLocation = getUserAssignedLocation(currentUser);
  const displayedBranch = useMemo(() => {
    if (userAssignedLocation && userAssignedLocation !== 'No Branch Assigned') {
      return userAssignedLocation;
    }
    const roleKey = currentRole?.key || '';
    if (roleKey === 'operatingManager' || roleKey === 'superAdmin') {
      return t('shell.allBranches');
    }
    return userAssignedLocation || t('shell.noBranch');
  }, [userAssignedLocation, currentRole, t]);
  const isRoleModule = isCollector || isSales || isWarehouse || isOperatingManager || isBranchManager || isCustomer || isSuperAdmin;
  const isCustomerLogin = isCustomerAuthPath(location.pathname);
  const fullPath = location.pathname + location.search;
  const page = isCollector
    ? resolveCollectorPage(location.pathname, location.search)
    : isSales
      ? resolveSalesPage(location.pathname, location.search)
      : isWarehouse
        ? resolveWarehousePage(location.pathname, location.search)
        : isOperatingManager
          ? resolveOperatingManagerPage(location.pathname)
          : isBranchManager
            ? resolveBranchManagerPage(location.pathname)
            : isCustomer
              ? resolveCustomerPage(location.pathname)
              : isSuperAdmin
                ? resolveSuperAdminPage(location.pathname)
                : ROUTE_REGISTRY[location.pathname] ?? null;
  const [showMap, setShowMap] = useState(false);
  const [filter, setFilter] = useState('All');
  const [showLogoutConfirm, setShowLogoutConfirm] = useState(false);
  const { toast, showToast, clearToast } = useToast();

  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState(() => isSidebarCollapsedPref());
  const [isMobileSidebarOpen, setIsMobileSidebarOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [announce, setAnnounce] = useState('');
  const [customerUnread, setCustomerUnread] = useState(0);

  const closeMobileSidebar = useCallback(() => setIsMobileSidebarOpen(false), []);
  const openMobileSidebar = useCallback(() => setIsMobileSidebarOpen(true), []);

  useEffect(() => {
    if (!isCustomer || isCustomerLogin) return undefined;
    let active = true;
    fetchNotifications().then((result) => {
      if (!active || !result.success) return;
      setCustomerUnread((result.data || []).filter((item) => item.status !== 'Read').length);
    });
    return () => { active = false; };
  }, [isCustomer, isCustomerLogin, location.pathname]);

  useEffect(() => {
    if (isSidebarCollapsedPref() === isSidebarCollapsed) return;
    setSidebarCollapsedPref(isSidebarCollapsed);
  }, [isSidebarCollapsed]);

  useEffect(() => {
    const onSidebar = (event) => setIsSidebarCollapsed(Boolean(event.detail));
    const syncFromSession = () => setIsSidebarCollapsed(isSidebarCollapsedPref());
    window.addEventListener(SIDEBAR_EVENT, onSidebar);
    window.addEventListener('corvex-session-ready', syncFromSession);
    window.addEventListener('corvex-signed-out', syncFromSession);
    return () => {
      window.removeEventListener(SIDEBAR_EVENT, onSidebar);
      window.removeEventListener('corvex-session-ready', syncFromSession);
      window.removeEventListener('corvex-signed-out', syncFromSession);
    };
  }, []);

  useEffect(() => {
    closeMobileSidebar();
  }, [location.pathname, location.search, closeMobileSidebar]);

  useEffect(() => {
    const handleKeyDown = (e) => {
      const tag = e.target?.tagName;
      const typing = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || e.target?.isContentEditable;
      if (e.key === 'Escape') {
        setShortcutsOpen(false);
        closeMobileSidebar();
        return;
      }
      if (typing || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === '?' ) {
        e.preventDefault();
        setShortcutsOpen((open) => !open);
        return;
      }
      if (e.key === '/') {
        const field = document.querySelector('#corvex-main input[type="search"], #corvex-main .filter-input.search');
        if (!field) return;
        e.preventDefault();
        field.focus();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [closeMobileSidebar]);

  useEffect(() => {
    if (!isMobileSidebarOpen) return undefined;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, [isMobileSidebarOpen]);

  useEffect(() => {
    const media = window.matchMedia('(min-width: 1024px)');
    const handleChange = (event) => {
      if (event.matches) closeMobileSidebar();
    };
    media.addEventListener('change', handleChange);
    return () => media.removeEventListener('change', handleChange);
  }, [closeMobileSidebar]);

  useEffect(() => {
    if (location.pathname === '/password-reset') return;
    if (!currentRole) return;
    const user = getCurrentUser();
    const token = localStorage.getItem('corvex_token');
    if (!user?.role?.slug || !token || user.mustChangePassword) {
      navigate('/login', { replace: true });
      return;
    }
    const warehouseRedirect = getWarehouseLegacyRedirect(location.pathname);
    if (warehouseRedirect) {
      navigate(warehouseRedirect, { replace: true });
      return;
    }
    const paymentHistoryRedirect = getPaymentHistoryLegacyRedirect(
      location.pathname,
      location.search || ''
    );
    if (paymentHistoryRedirect) {
      navigate(paymentHistoryRedirect, { replace: true });
      return;
    }
    const home = getEntryPathForRole(user.role.slug);
    const prefix = `/${home.split('/')[1]}`;
    const onOwnArea = location.pathname.startsWith(prefix)
      || (user.role.slug === 'operating_manager' && location.pathname.startsWith('/admin'));
    if (!onOwnArea) navigate(home, { replace: true });
  }, [location.pathname, location.search, navigate, currentRole]);

  // Keep session permissions fresh so Super Admin grant changes take effect after refresh.
  useEffect(() => {
    const token = localStorage.getItem('corvex_token');
    if (!token || !getCurrentUser()) return undefined;
    let active = true;
    refreshSessionPermissions().then(() => {
      if (active) window.dispatchEvent(new Event('corvex-permissions-updated'));
    });
    const onFocus = () => {
      refreshSessionPermissions().then(() => {
        window.dispatchEvent(new Event('corvex-permissions-updated'));
      });
    };
    window.addEventListener('focus', onFocus);
    return () => {
      active = false;
      window.removeEventListener('focus', onFocus);
    };
  }, []);

  const [permVersion, setPermVersion] = useState(0);
  useEffect(() => {
    const bump = () => setPermVersion((v) => v + 1);
    window.addEventListener('corvex-permissions-updated', bump);
    window.addEventListener('corvex-session-ready', bump);
    return () => {
      window.removeEventListener('corvex-permissions-updated', bump);
      window.removeEventListener('corvex-session-ready', bump);
    };
  }, []);

  // Block direct URL access to Super Admin pages without the matching View permission.
  useEffect(() => {
    if (!isSuperAdmin || !page?.pageType) return;
    if (canAccessSuperAdminPage(page.pageType)) return;
    navigate(firstAllowedSuperAdminPath(), { replace: true });
  }, [isSuperAdmin, page?.pageType, navigate, permVersion, location.pathname]);

  useEffect(() => {
    const handleRequestLogout = () => setShowLogoutConfirm(true);
    window.addEventListener('request-logout', handleRequestLogout);
    return () => window.removeEventListener('request-logout', handleRequestLogout);
  }, []);

  const handleLogoutConfirm = () => {
    logout();
    setShowLogoutConfirm(false);
    navigate('/login');
  };

  const topLinks = useMemo(() => {
    if (isAuthPath(location.pathname) || !currentRole) {
      return [
        { label: 'Login', to: '/login' },
        { label: 'Reset password', to: '/login?forgot=1' },
      ];
    }

    const links = withoutStandaloneProfileNav(currentRole.navPages || [], {
      keepNotifications: currentRole.key === 'customer',
    });
    if (currentRole.key === 'superAdmin') {
      return filterNavByPermissions(links);
    }
    return links;
  }, [currentRole, location.pathname, permVersion]);

  const sidebarSections = useMemo(
    () => sidebarSectionsWithoutProfile(currentRole?.navSections || [], {
      keepNotifications: currentRole?.key === 'customer',
    }),
    [currentRole]
  );

  const profilePath = useMemo(() => profilePathForRole(currentRole), [currentRole]);
  const settingsPath = useMemo(() => settingsPathForRole(currentRole), [currentRole]);
  const notificationsPath = useMemo(() => {
    const base = notificationsPathForRole(currentRole);
    if (!base) return null;
    if (isSuperAdmin && !canAccessSuperAdminPage('notifications')) return null;
    return base;
  }, [currentRole, isSuperAdmin, permVersion]);
  const accountMenuActiveId = useMemo(
    () => resolveAccountMenuActiveId(location.pathname, location.search, profilePath, settingsPath),
    [location.pathname, location.search, profilePath, settingsPath]
  );
  const isProfileActive = Boolean(
    accountMenuActiveId
    || (settingsPath && !settingsPath.includes('?') && location.pathname === settingsPath)
  );
  const isNotificationsPage = Boolean(notificationsPath && location.pathname === notificationsPath);
  const showTopNavbar = Boolean(currentRole && !isAuthPath(location.pathname) && !isCustomerLogin);

  const handleAccountMenuSelect = useCallback((itemId) => {
    closeMobileSidebar();
    if (currentRole?.key === 'customer') {
      navigate(customerAccountMenuPath(itemId));
      return;
    }
    if (!profilePath) return;
    if (itemId === 'settings' && settingsPath) {
      navigate(settingsPath);
      return;
    }
    navigate(profileTabPath(profilePath, itemId));
  }, [closeMobileSidebar, currentRole, navigate, profilePath, settingsPath]);

  const handleAccountMenuLogout = useCallback(() => {
    setShowLogoutConfirm(true);
  }, []);

  const isNavItemActive = useCallback((to) => {
    if (!to) return false;
    if (!isRoleModule) return location.pathname === to;
    if (isCollector) return isCollectorNavActive(fullPath, to);
    if (isSales) return isSalesNavActive(fullPath, to);
    if (isWarehouse) return isWarehouseNavActive(fullPath, to);
    if (isOperatingManager) return isOperatingManagerNavActive(fullPath, to);
    if (isBranchManager) return isBranchManagerNavActive(fullPath, to);
    if (isSuperAdmin) return isSuperAdminNavActive(fullPath, to);
    return isCustomerNavActive(fullPath, to);
  }, [
    fullPath,
    isBranchManager,
    isCollector,
    isOperatingManager,
    isRoleModule,
    isSales,
    isSuperAdmin,
    isWarehouse,
    location.pathname,
  ]);

  const mobileTabItems = useMemo(() => {
    if (!currentRole || isAuthPath(location.pathname) || isCustomerLogin) return [];
    const flatLinks = sidebarSections.length
      ? sidebarSections.flatMap((section) => section.items || [])
      : topLinks;
    return pickMobileTabItems(currentRole, flatLinks);
  }, [currentRole, isCustomerLogin, location.pathname, sidebarSections, topLinks]);

  const pageTitle = page?.title ?? (currentRole ? currentRole.label : 'CORVEX');

  useEffect(() => {
    if (!pageTitle) return;
    setAnnounce(`${pageTitle}`);
  }, [location.pathname, pageTitle]);

  return (
    <div className={`app-shell ${isSidebarCollapsed ? 'collapsed' : ''} ${isMobileSidebarOpen ? 'mobile-open' : ''} ${isCustomer && !isCustomerLogin ? 'customer-portal' : ''}`}>
      <a className="skip-link" href="#corvex-main">{t('action.skipToContent')}</a>
      <div className="sr-only" role="status" aria-live="polite">{announce}</div>
      <ShortcutDialog open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} />
      <LogoutConfirmDialog
        isOpen={showLogoutConfirm}
        onConfirm={handleLogoutConfirm}
        onCancel={() => setShowLogoutConfirm(false)}
      />
      {isMobileSidebarOpen && (
        <div className="sidebar-overlay" onClick={closeMobileSidebar} aria-hidden="true" />
      )}
      <aside id="corvex-sidebar" className="sidebar">
        <button
          className="sidebar-toggle-btn"
          type="button"
          onClick={() => setIsSidebarCollapsed(!isSidebarCollapsed)}
          aria-label={isSidebarCollapsed ? t('action.expandSidebar') : t('action.collapseSidebar')}
        >
          <NavIcon name={isSidebarCollapsed ? 'chevronRight' : 'chevronLeft'} />
        </button>
        <button
          className="sidebar-mobile-close"
          type="button"
          onClick={closeMobileSidebar}
          aria-label={t('action.closeNav')}
        >
          <NavIcon name="close" />
        </button>
        <div className="sidebar-inner">
          <div className="sidebar-header">
            <div className="brand-card">
              <img src={logo} alt="CORVEX logo" className="brand-logo" />
              <div className="brand-copy">
                <div className="brand-title">CORVEX</div>
              </div>
            </div>
          </div>

          {currentRole && !isAuthPath(location.pathname) && !isCustomerLogin ? (
            <>
              {/* Sidebar Navigation Links */}
              <nav className="nav-links">
                {sidebarSections.length ? (
                  /* render sections */
                  (() => {
                    const dashboardSec = sidebarSections.find(
                      (sec) => sec.title && sec.title.trim().toLowerCase() === 'dashboard'
                    );
                    const dashboardLink = dashboardSec?.items?.[0] || (currentRole?.entryPath ? { label: 'Dashboard', to: currentRole.entryPath } : null);
                    const otherSections = sidebarSections.filter(
                      (sec) => !sec.title || sec.title.trim().toLowerCase() !== 'dashboard'
                    );

                    return (
                      <>
                        {isCustomer ? sidebarSections.flatMap((section) => section.items).filter((link) => !HIDDEN_CUSTOMER_SIDEBAR_LABELS.has(link.label)).map((link) => (
                          <Link
                            key={link.to}
                            to={link.to}
                            onClick={closeMobileSidebar}
                            className={isNavItemActive(link.to) ? 'nav-link active' : 'nav-link'}
                            aria-current={isNavItemActive(link.to) ? 'page' : undefined}
                            data-tooltip={link.label}
                          >
                            <span className="nav-link-icon">
                              <NavIcon label={link.label} />
                            </span>
                            <span className="nav-link-text">{link.label}</span>
                            {link.label === 'Notifications' && customerUnread > 0 ? (
                              <span className="cp-nav-badge">{customerUnread > 9 ? '9+' : customerUnread}</span>
                            ) : null}
                          </Link>
                        )) : null}
                        {!isCustomer && dashboardLink && (
                          <Link
                            key={dashboardLink.to}
                            to={dashboardLink.to}
                            onClick={closeMobileSidebar}
                            className={isNavItemActive(dashboardLink.to) ? 'nav-link active' : 'nav-link'}
                            aria-current={isNavItemActive(dashboardLink.to) ? 'page' : undefined}
                            data-tooltip={tn(dashboardLink.label || 'Dashboard')}
                          >
                            <span className="nav-link-icon">
                              <NavIcon label={dashboardLink.label || 'Dashboard'} />
                            </span>
                            <span className="nav-link-text">{tn(dashboardLink.label || 'Dashboard')}</span>
                          </Link>
                        )}
                        {!isCustomer && otherSections.map((section) => (
                          <details
                            key={section.title}
                            className="nav-group"
                            open={
                              (isSidebarCollapsed && !isMobileSidebarOpen)
                              || (isOperatingManager && section.items.some((link) => isNavItemActive(link.to)))
                                ? true
                                : undefined
                            }
                          >
                            <summary
                              className="nav-group-summary"
                              onClick={(e) => {
                                // Desktop icon rail keeps groups forced open; mobile drawer must allow toggle.
                                if (isSidebarCollapsed && !isMobileSidebarOpen) e.preventDefault();
                              }}
                            >
                              <span>{tn(section.title)}</span>
                              <span className="nav-group-chevron" aria-hidden="true">
                                <NavIcon name="chevronRight" />
                              </span>
                            </summary>
                            <div className="nav-group-items">
                              {section.items.map((link) => (
                                <Link
                                  key={`${section.title}:${link.to}`}
                                  to={link.to}
                                  onClick={closeMobileSidebar}
                                  className={isNavItemActive(link.to) ? 'nav-link active' : 'nav-link'}
                                  aria-current={isNavItemActive(link.to) ? 'page' : undefined}
                                  data-tooltip={tn(link.label)}
                                >
                                  <span className="nav-link-icon">
                                    <NavIcon label={link.label} />
                                  </span>
                                  <span className="nav-link-text">{tn(link.label)}</span>
                                  {isCustomer && link.label === 'Notifications' && customerUnread > 0 ? (
                                    <span className="cp-nav-badge">{customerUnread > 9 ? '9+' : customerUnread}</span>
                                  ) : null}
                                </Link>
                              ))}
                            </div>
                          </details>
                        ))}
                      </>
                    );
                  })()
                ) : (
                  topLinks.map((link) => (
                    <Link
                      key={link.to}
                      to={link.to}
                      onClick={closeMobileSidebar}
                      className={isNavItemActive(link.to) ? 'nav-link active' : 'nav-link'}
                      aria-current={isNavItemActive(link.to) ? 'page' : undefined}
                      data-tooltip={tn(link.label)}
                    >
                      <span className="nav-link-icon">
                        <NavIcon label={link.label} />
                      </span>
                      <span className="nav-link-text">{tn(link.label)}</span>
                    </Link>
                  ))
                )}
              </nav>
            </>
          ) : (
            <nav className="nav-links nav-links-auth">
              {topLinks.map((link) => (
                <Link
                  key={link.to}
                  to={link.to}
                  onClick={closeMobileSidebar}
                  className={location.pathname === link.to ? 'nav-link active' : 'nav-link'}
                  data-tooltip={tn(link.label)}
                >
                  <span className="nav-link-icon">
                    <NavIcon label={link.label} />
                  </span>
                  <span className="nav-link-text">{tn(link.label)}</span>
                </Link>
              ))}
            </nav>
          )}
        </div>
        {currentRole && !isAuthPath(location.pathname) && !isCustomerLogin && (
          <div className="sidebar-footer">
            <div
              className="sidebar-branch-card"
              data-tooltip={`${t('shell.branch')}: ${displayedBranch}`}
              title={displayedBranch}
            >
               <div className="sidebar-branch-name">{displayedBranch}</div>
            </div>
          </div>
        )}
      </aside>

      {showTopNavbar ? (
        <TopNavbar
          currentRole={currentRole}
          currentUser={currentUser}
          userAssignedLocation={userAssignedLocation}
          pageTitle={pageTitle}
          breadcrumbs={page?.breadcrumbs}
          avatarSrc={avatarSrc}
          isProfileActive={isProfileActive}
          accountMenuActiveId={accountMenuActiveId}
          notificationsPath={notificationsPath}
          isNotificationsPage={isNotificationsPage}
          onSelectAccountItem={handleAccountMenuSelect}
          onLogout={handleAccountMenuLogout}
          pathname={location.pathname}
          search={location.search}
          navigate={navigate}
          showToast={showToast}
        />
      ) : null}

      <main id="corvex-main" className="content" tabIndex={-1}>
        <div className="content-ambient" aria-hidden="true" />

        <Routes>
          <Route path="/password-reset" element={<PasswordResetPage />} />
          <Route
            path="*"
            element={
              isCollector ? (
                <>
                  <CollectorPageBody page={page} navigate={navigate} showToast={showToast} />
                  <Toast toast={toast} onDismiss={clearToast} />
                </>
              ) : isSales ? (
                <>
                  <SalesPageBody page={page} navigate={navigate} showToast={showToast} />
                  <Toast toast={toast} onDismiss={clearToast} />
                </>
              ) : isWarehouse ? (
                <>
                  <WarehousePageBody page={page} navigate={navigate} showToast={showToast} />
                  <Toast toast={toast} onDismiss={clearToast} />
                </>
              ) : isOperatingManager ? (
                <>
                  <OperatingManagerPageBody page={page} navigate={navigate} showToast={showToast} />
                  <Toast toast={toast} onDismiss={clearToast} />
                </>
              ) : isBranchManager ? (
                <>
                  <BranchManagerPageBody page={page} navigate={navigate} showToast={showToast} currentUser={getCurrentUser()} />
                  <Toast toast={toast} onDismiss={clearToast} />
                </>
              ) : isCustomer && location.pathname === '/customer/home' ? (
                <Navigate to="/customer/dashboard" replace />
              ) : isCustomer && location.pathname.startsWith('/customer/statements') ? (
                <Navigate to="/customer/dashboard" replace />
              ) : isCustomer ? (
                <>
                  <CustomerPageBody page={page} navigate={navigate} showToast={showToast} />
                  <Toast toast={toast} onDismiss={clearToast} />
                </>
              ) : isSuperAdmin ? (
                <>
                  <SuperAdminPageBody page={page} navigate={navigate} showToast={showToast} />
                  <Toast toast={toast} onDismiss={clearToast} />
                </>
              ) : (
                <PageBody
                  showMap={showMap}
                  setShowMap={setShowMap}
                  filter={filter}
                  setFilter={setFilter}
                  page={page}
                  currentRole={currentRole}
                  navigate={navigate}
                />
              )
            }
          />
        </Routes>

        {mobileTabItems.length ? (
          <nav
            className="mobile-bottom-nav"
            aria-label="Primary mobile navigation"
            style={{ '--mobile-bottom-nav-cols': mobileTabItems.length + 1 }}
          >
            {mobileTabItems.map((link) => {
              const active = isNavItemActive(link.to);
              return (
                <Link
                  key={link.to}
                  to={link.to}
                  className={active ? 'mobile-bottom-nav__item active' : 'mobile-bottom-nav__item'}
                  aria-current={active ? 'page' : undefined}
                >
                  <span className="mobile-bottom-nav__icon" aria-hidden="true">
                    <NavIcon label={link.label} />
                  </span>
                  <span className="mobile-bottom-nav__label">{tn(link.label)}</span>
                </Link>
              );
            })}
            <button
              type="button"
              className={isMobileSidebarOpen ? 'mobile-bottom-nav__item active' : 'mobile-bottom-nav__item'}
              onClick={openMobileSidebar}
              aria-label={t('action.moreNav')}
              aria-expanded={isMobileSidebarOpen}
            >
              <span className="mobile-bottom-nav__icon" aria-hidden="true">
                <NavIcon name="menu" />
              </span>
              <span className="mobile-bottom-nav__label">{t('action.moreNav')}</span>
            </button>
          </nav>
        ) : null}
      </main>
    </div>
  );
}

function roleFromPath(pathname) {
  if (pathname.startsWith('/collector')) return collectorRole;
  if (pathname.startsWith('/sales')) return salesRole;
  if (pathname.startsWith('/warehouse')) return warehouseRole;
  if (pathname.startsWith('/branch-manager')) return branchManagerRole;
  if (pathname.startsWith('/operating-manager')) return operatingManagerRole;
  if (pathname.startsWith('/customer')) return customerRole;
  if (pathname.startsWith('/admin')) return operatingManagerRole;
  if (pathname.startsWith('/super-admin')) return superAdminRole;
  return null;
}

function isAuthPath(pathname) {
  return pathname === '/password-reset';
}

function isDashboardPath(pathname, role) {
  return Boolean(role && pathname === role.entryPath);
}

function actionButtonClass(variant) {
  if (variant === 'secondary') return 'button secondary';
  if (variant === 'ghost') return 'button ghost';
  return 'button';
}

function PageActions({ actions, navigate, className }) {
  if (!actions?.length) return null;

  return (
    <div className={className}>
      {actions.map((action) => (
        <button
          key={action.label}
          className={actionButtonClass(action.variant)}
          type="button"
          onClick={() => action.to && navigate(action.to)}
          disabled={!action.to}
        >
          {action.label}
        </button>
      ))}
    </div>
  );
}




function PageBody({ showMap, setShowMap, filter, setFilter, page, currentRole, navigate }) {
  const location = useLocation();
  const [formData, setFormData] = useState({});
  const isDashboard = isDashboardPath(location.pathname, currentRole);
  const quickLinks = currentRole?.navPages.filter((link) => link.to !== location.pathname) ?? [];

  if (!page) {
    return (
      <section className="panel empty-state">
        <h3>Page not found</h3>
        <p className="text-ink/70">This route is not available yet. Use the sidebar to open a supported screen.</p>
      </section>
    );
  }

  const handleFormChange = (fieldName, value) => {
    setFormData((prev) => ({ ...prev, [fieldName]: value }));
  };

  return (
    <div className="page">
      {page.stats?.length ? <StatsGrid stats={page.stats} /> : null}

      {page.actions?.length ? (
        <div className="flex justify-end gap-2 mt-4 mb-4">
          <PageActions actions={page.actions} navigate={navigate} className="flex flex-wrap gap-2" />
        </div>
      ) : null}

      {isDashboard && quickLinks.length ? (
        <section className="bg-mint rounded-xl p-[28px] shadow-card border border-surface-2 relative overflow-hidden">
          <div className="flex flex-col md:flex-row justify-between gap-4 items-start md:items-center mb-4">
            <h3>Quick access</h3>
            <p className="text-ink/70">Jump to the screens you use most.</p>
          </div>
          <div className="quick-link-grid">
            {quickLinks.map((link) => (
              <Link key={link.to} to={link.to} className="quick-link-card">
                <span className="quick-link-icon" aria-hidden="true">
                  <NavIcon label={link.label} />
                </span>
                <span className="quick-link-copy">
                  <strong>{link.label}</strong>
                  <span className="text-ink/70">Open screen</span>
                </span>
                <span className="quick-link-arrow" aria-hidden="true">→</span>
              </Link>
            ))}
          </div>
        </section>
      ) : null}

      {page.showMap && (
        <section className="bg-mint rounded-xl p-[28px] shadow-card border border-surface-2 relative overflow-hidden">
          <div className="flex flex-col md:flex-row justify-between gap-4 items-start md:items-center mb-4">
            <h3>Map overview</h3>
            <div className="flex flex-wrap items-center gap-2 mt-2">
              <div className="segmented-control">
                {['All', 'Pending', 'Completed'].map((item) => (
                  <button key={item} className={filter === item ? 'segment active' : 'segment'} type="button" onClick={() => setFilter(item)}>
                    {item}
                  </button>
                ))}
              </div>
              <button className="button secondary" type="button" onClick={() => setShowMap(!showMap)}>
                {showMap ? 'Show list view' : 'Show map view'}
              </button>
            </div>
          </div>
          {showMap ? (
            <div style={{ marginTop: 16 }}>
              <LeafletMap
                center={[7.1907, 125.4553]}
                zoom={12}
                height={500}
                markers={[
                  { id: '1', position: [7.1907, 125.4553], label: 'A', color: 'var(--text)', popup: 'Marker A' },
                  { id: '2', position: [7.2000, 125.4500], label: 'B', color: '#153450', popup: 'Marker B' }
                ]}
              />
            </div>
          ) : (
            <div className="placeholder-map">List view for {filter} records</div>
          )}
        </section>
      )}

      {page.table && (
        <section className="bg-mint rounded-xl p-[28px] shadow-card border border-surface-2 relative overflow-hidden">
          {(page.table.hasFilter || page.table.hasMap) && (
            <div className="panel-section-header panel-section-header-compact">
              <div className="flex flex-wrap items-center justify-end gap-2 mt-2 mb-2">
                {page.table.hasFilter && (
                  <div className="segmented-control">
                    {['All', 'Pending', 'Completed'].map((item) => (
                      <button key={item} className={filter === item ? 'segment active' : 'segment'} type="button" onClick={() => setFilter(item)}>
                        {item}
                      </button>
                    ))}
                  </div>
                )}
                {page.table.hasMap && (
                  <button className="button secondary" type="button" onClick={() => setShowMap(!showMap)}>
                    {showMap ? 'Show list view' : 'Show map view'}
                  </button>
                )}
              </div>
            </div>
          )}

          {showMap && page.table.hasMap ? (
            <div style={{ marginTop: 16 }}>
              <LeafletMap
                center={[7.1907, 125.4553]}
                zoom={12}
                height={500}
                markers={[
                  { id: '1', position: [7.1907, 125.4553], label: 'P1', color: 'var(--text)', popup: 'Location 1' },
                  { id: '2', position: [7.2000, 125.4500], label: 'P2', color: '#153450', popup: 'Location 2' }
                ]}
              />
            </div>
          ) : (
            <div className="corvex-table-wrapper">
              <table className="corvex-table">
                <thead>
                  <tr>
                    {page.table.columns.map((col) => (
                      <th key={col}>{col}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {page.table.rows.map((row, idx) => (
                    <tr key={idx}>
                      {Object.values(row).map((cell, cIdx) => (
                        <td key={cIdx}>
                          {/status|severity|availability/i.test(page.table.columns[cIdx] || '')
                            ? <StatusBadge status={cell} />
                            : cell}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {/* Form rendering */}
      {page.form && (
        <section className="panel form-panel content-panel">
          <div className="flex flex-col md:flex-row justify-between gap-4 items-start md:items-center mb-4">
            <h3>{page.form.title}</h3>
          </div>
          {page.form.fields.map((field) => (
            <div key={field.name} className="form-group">
              <label>
                {field.label}
                {field.required && <span className="required">*</span>}
              </label>
              {field.type === 'text' && (
                <input
                  type="text"
                  placeholder={field.placeholder}
                  value={formData[field.name] || ''}
                  onChange={(e) => handleFormChange(field.name, e.target.value)}
                  disabled={field.disabled}
                />
              )}
              {field.type === 'number' && (
                <input
                  type="number"
                  placeholder={field.placeholder}
                  value={formData[field.name] || ''}
                  onChange={(e) => handleFormChange(field.name, e.target.value)}
                  disabled={field.disabled}
                />
              )}
              {field.type === 'textarea' && (
                <textarea
                  placeholder={field.placeholder}
                  value={formData[field.name] || ''}
                  onChange={(e) => handleFormChange(field.name, e.target.value)}
                  disabled={field.disabled}
                />
              )}
              {field.type === 'select' && (
                <select value={formData[field.name] || ''} onChange={(e) => handleFormChange(field.name, e.target.value)}>
                  <option value="">{field.placeholder}</option>
                  {field.options?.map((opt) => (
                    <option key={opt} value={opt}>
                      {opt}
                    </option>
                  ))}
                </select>
              )}
              {field.type === 'toggle' && (
                <label className="toggle-label">
                  <input
                    type="checkbox"
                    checked={formData[field.name] || false}
                    onChange={(e) => handleFormChange(field.name, e.target.checked)}
                  />
                  {field.toggleLabel}
                </label>
              )}
            </div>
          ))}
        </section>
      )}

      {/* Custom content sections */}
      {page.sections?.map((section) => (
        <section key={section.title} className="bg-mint rounded-xl p-[28px] shadow-card border border-surface-2 relative overflow-hidden">
          <div className="flex flex-col md:flex-row justify-between gap-4 items-start md:items-center mb-4">
            <h3>{section.title}</h3>
          </div>
          {section.type === 'bullet-list' && (
            <ul className="info-grid">
              {section.items?.map((item) => (
                <li key={item}><span className="info-item-value">{item}</span></li>
              ))}
            </ul>
          )}
          {section.type === 'text' && <p className="section-text">{section.content}</p>}
        </section>
      ))}
    </div>
  );
}

export default App;
