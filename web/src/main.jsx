import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './styles.css';
import { applyBranding, logoUrl } from './theme.js';
import { call, logout, IS_DEMO, IS_TRAINING, demoPersonas, demoSwitch, demoCurrent, getConfig, billingPortal } from './api.js';
import { Ctx, Icon, Avatar, useToasts, Modal, setStartTimesOnly } from './ui.jsx';
import { refreshApp } from './push.js'; // the top bar's refresh button
import { canManageSchedule, canChangeSettings, canManageEvents, canApprove, roleLabel, useCustomRoles } from '../../core/roles.js';
import ScheduleLog, { MyChanges } from './pages/ScheduleLog.jsx';
import WhoWorksWhere from './pages/WhoWorksWhere.jsx';
import Schedule from './pages/Schedule.jsx';
import CalendarPage from './pages/Calendar.jsx';
import MyShifts from './pages/MyShifts.jsx';
import Swaps from './pages/Swaps.jsx';
import Events from './pages/Events.jsx';
import Forecast from './pages/Forecast.jsx';
import Tips from './pages/Tips.jsx';
import Team from './pages/Team.jsx';
import TimeOff from './pages/TimeOff.jsx';
import Settings from './pages/Settings.jsx';
import Venue from './pages/Venue.jsx';
import Training from './pages/Training.jsx';
import Learning from './pages/Learning.jsx'; // Learning: AI quizzes, policy builder, sign-offs, onboarding, points (core/learning.js)
import Recipes from './pages/Recipes.jsx'; // Recipes and cocktail batches (core/recipes.js)
import StaffReviews, { MyReviews } from './pages/StaffReviews.jsx'; // staff performance reviews (core/perf-reviews.js)
import EightySix from './pages/EightySix.jsx';
import Stock, { Library } from './pages/Stock.jsx'; // Stock lists and the product catalog (#/stock, #/stock/products)
import Inventory from './pages/Inventory.jsx'; // Inventory control, a plan add-on (#/inventory/<tab>)
import Reports from './pages/Reports.jsx';
import Account from './pages/Security.jsx';
import Announcements from './pages/Announcements.jsx';
import Chat from './pages/Chat.jsx'; // Team chat (core/chat.js)
import TradeStats from './pages/reports/TradeStats.jsx';
import { ViewAsButton, ViewAsBanner, ViewAsDialog, endView } from './pages/ViewAs.jsx';
import { setTradesOn } from './pages/TradeHint.jsx';
import ImpactReport from './pages/reports/Impact.jsx'; // Positive impact (the Reports hub registers it later)
import Kudos from './pages/Kudos.jsx';
import Assistant from './pages/Assistant.jsx'; // Ask ShiftBoard (#/ask)
import Feedback from './pages/Feedback.jsx'; // Feedback box (#/feedback): write, My feedback, You said, we did
import FeedbackInbox from './pages/FeedbackInbox.jsx'; // the readers' inbox (#/feedback-inbox)
import DraftWithAi from './pages/DraftWithAi.jsx'; // Draft with AI (#/draft-ai/<week>/<run>): the week's pars, rules, AI drafts
import { SignIn, ResetPassword, LinkSignIn } from './pages/SignIn.jsx';
import { Welcome, ConsentGate } from './pages/Onboarding.jsx';
import ConnectClaude from './pages/ConnectClaude.jsx'; // connecting Claude (OAuth sign-in and consent)
import { AuthCard, SignInBrand, BrandMark, DEFAULT_NAME } from './pages/AuthCard.jsx';
import { t as tr, useT, I18nCtx, setCurrentLang, resolveLang, saveDeviceLang, deviceLang, unsavedDeviceLang, clearUnsaved, isLang, prettyDate, stamp, fmtTime } from './i18n/index.js';
import LanguageSwitch from './LanguageSwitch.jsx';
import ErrorBoundary from './ErrorBoundary.jsx';
import ReportProblem from './pages/ReportProblem.jsx';
import { installErrorReporting } from './errors.js';
import { getLang } from './i18n/index.js';
import './tour.css';
import { Tour, LearnButton, practiceRole } from './Tour.jsx'; // guided tours and Learn this feature
import { enterTraining, exitTraining, takePendingTour } from './training.js'; // Training mode: practice data in this tab

// Crashes go to DubLow Digital (web/src/errors.js, Errors & reports in the console). Not from the demo: no server.
installErrorReporting({ enabled: !IS_DEMO, lang: getLang });
export { BrandMark }; // the sign-in card lives in pages/AuthCard.jsx now

function useHashRoute() {
  const get = () => (location.hash.replace(/^#\/?/, '').split('?')[0] || '').split('/'); // the route, without ?query (read with hashParams)
  const [parts, setParts] = useState(get);
  useEffect(() => {
    const on = () => { setParts(get()); window.scrollTo(0, 0); };
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  return parts;
}
const go = (path) => { location.hash = `#/${path}`; };

// feature: the feature a page needs: the plan's (server/platform/plans.js) and the role's (Settings → Roles &
// features, core/role-features.js). bootstrap's `features` has both; pages without one are always there.
const NAV = [
  { key: 'schedule', label: 'main.schedule', icon: 'grid', feature: 'schedule' },
  { key: 'calendar', label: 'main.calendar', icon: 'calendar', feature: 'calendar' },
  { key: 'my', label: 'main.myShifts', icon: 'user', feature: 'myShifts' },
  { key: '86', group: 'floor', label: 'main.eightySix', icon: 'ban', feature: 'eightySix' },
  { key: 'stock', group: 'floor', label: 'stock.nav', icon: 'box', feature: 'stock' }, // Stock lists: everyone (core/stock.js)
  { key: 'products', side: false, label: 'stock.libraryNav', icon: 'search', feature: 'stock' }, // the product library: look anything up
  { key: 'swaps', label: 'main.swapsTrades', short: 'main.swaps', icon: 'swap', badge: 'swaps', feature: 'trades' },
  { key: 'chat', label: 'chat.nav', icon: 'chat', badge: 'chat', chat: true }, // Team chat: everyone, unless an admin turned it off (core/chat.js)
  { key: 'announcements', group: 'floor', label: 'announcements.title', icon: 'megaphone', feature: 'announcements' },
  { key: 'ask', group: 'people', label: 'assistant.nav', icon: 'sparkle', feature: 'assistant' }, // Ask ShiftBoard (plan ∩ role)
  { key: 'trade-stats', label: 'tradeStats.title', icon: 'chart', mgr: true, hide: true }, // linked from Team and Swaps
  { key: 'schedule-log', group: 'manage', label: 'scheduleLog.title', icon: 'clock', mgr: true, feature: 'schedule' }, // every schedule change (core/schedule-log.js)
  { key: 'my-changes', label: 'scheduleLog.mineTitle', icon: 'clock', hide: true }, // what changed for me (linked from My Shifts)
  { key: 'who-works-where', label: 'whoWorks.title', icon: 'users', mgr: true, hide: true }, // positions × rooms (from Rooms & positions)
  { key: 'draft-ai', label: 'aiDraft.title', icon: 'sparkle', mgr: true, hide: true, feature: 'scheduleDraft' }, // from the schedule's toolbar and Settings
  { key: 'events', label: 'main.eventsBeos', short: 'common.events', icon: 'glass', feature: 'events' },
  { key: 'timeoff', label: 'main.timeOff', icon: 'sun', badge: 'timeoff', feature: 'timeOff' },
  { key: 'tips', group: 'floor', label: 'main.tips', icon: 'dollar', feature: 'tips' },
  { key: 'training', group: 'floor', label: 'main.training', icon: 'book', feature: 'training' },
  { key: 'recipes', group: 'floor', label: 'recipes.nav', icon: 'glass', feature: 'recipes' }, // plan: Menu training; role: Recipes
  { key: 'learning', group: 'floor', label: 'learning.nav', icon: 'award', feature: 'training' }, // Learning: sign-offs, onboarding, AI quizzes, policy builder
  { key: 'forecast', group: 'manage', label: 'main.forecastLabor', icon: 'chart', mgr: true, feature: 'forecast' },
  { key: 'inventory', group: 'manage', label: 'inventory.nav', icon: 'layers', feature: 'inventoryManage' }, // Inventory control: plan add-on ∩ role (core/inventory.js)
  { key: 'reports', group: 'manage', label: 'reports.nav', icon: 'report', mgr: true, feature: 'reports' }, // managers and up (core/reports.js)
  { key: 'impact', label: 'main.impact', icon: 'star', mgr: true, feature: 'impact', hide: true }, // a card in Reports
  { key: 'kudos', group: 'people', label: 'main.myKudos', icon: 'sparkle', feature: 'impact' },
  // Feedback box (core/feedback.js): everyone writes; the inbox for the people who read it (bootstrap's feedbackInbox
  // is the role feature ∩ who reads: managers and up, supervisors when an admin allows it).
  { key: 'feedback', group: 'people', label: 'feedback.nav', icon: 'message', feature: 'feedback' },
  { key: 'feedback-inbox', group: 'people', label: 'feedback.inboxNav', icon: 'inbox', feature: 'feedbackInbox' },
  { key: 'venue', group: 'manage', label: 'main.venueFloorPlans', short: 'main.venue', icon: 'map', mgr: true, feature: 'venue' },
  { key: 'team', group: 'manage', label: 'main.teamJobCodes', icon: 'users', mgr: true, feature: 'team' },
  // Staff reviews (core/perf-reviews.js): others' reviews per the reviewsView role feature; My reviews (shared with me) is linked from its notification.
  { key: 'staff-reviews', group: 'people', label: 'staffReviews.nav', icon: 'star', feature: 'reviewsView' },
  { key: 'my-reviews', label: 'staffReviews.myNav', icon: 'star', hide: true },
  // Managers get Settings for Rooms & positions (the schedule's layout); the rest of it is admins'.
  { key: 'settings', group: 'manage', label: 'main.settings', icon: 'settings', mgr: true },
  { key: 'account', side: false, label: 'security.mySettings', icon: 'lock' }, // My settings: profile, Sign-in & security
];

// The sidebar's sections: the everyday pages first, then the rest under headings that fold (remembered per browser).
const NAV_GROUPS = ['', 'floor', 'people', 'manage'];
const readClosed = () => { try { return JSON.parse(localStorage.getItem('sb.navClosed') || '{}'); } catch { return {}; } };

// Shorter page titles for the phone's top bar, where the language switch and the bell sit too.
const PHONE_TITLE = { swaps: 'main.phoneTitleSwaps', events: 'main.phoneTitleEvents', forecast: 'main.phoneTitleForecast', venue: 'main.phoneTitleVenue', team: 'main.phoneTitleTeam', 'trade-stats': 'tradeStats.phoneTitle', ask: 'assistant.phoneTitle', stock: 'stock.phoneTitle', inventory: 'inventory.phoneTitle', feedback: 'feedback.phoneTitle', 'feedback-inbox': 'feedback.inboxPhoneTitle' };

// The address has no restaurant, or the restaurant's account is paused (server/platform/). Signed out or in.
function NoticeCard({ title, help, icon = 'alert' }) {
  return (
    <AuthCard onSubmit={(e) => e.preventDefault()}>
      <div className="alert warn"><Icon name={icon} size={16} /><b>{title}</b></div>
      {help && <div className="small muted">{help}</div>}
    </AuthCard>
  );
}

/**
 * Banners on the platform: support mode (DubLow staff signed in as the owner, for everyone to see), and for the
 * restaurant's admins only, the free trial ending or a failed payment. The button opens billing (phase 2: Stripe).
 */
function TenantBanners({ onEndSupport }) {
  const t = useT();
  const { tenant, me, toast } = React.useContext(Ctx);
  const [hidden, setHidden] = useState(false);
  if (!tenant) return null;
  const support = tenant.support;
  const billing = !hidden && tenant.billing;
  const openBilling = async () => {
    try {
      const r = await billingPortal();
      if (r?.url) location.href = r.url;
      else toast(t('platform.billingByDublow'));
    } catch (e) { toast(e.message, 'bad'); }
  };
  const until = support ? (() => { const d = new Date(support.until); return fmtTime(`${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`); })() : '';
  return (
    <>
      {support && (
        <div className="tenant-banner support no-print" role="status">
          <Icon name="alert" size={16} />
          <span className="tenant-banner-text">{t('platform.supportBanner', { by: support.by, name: me.name, time: until })}</span>
          <button className="btn sm" onClick={onEndSupport}>{t('platform.endSupport')}</button>
        </div>
      )}
      {billing && (
        <div className={`tenant-banner ${billing.kind === 'pastDue' ? 'bad' : 'info'} no-print`} role="status">
          <Icon name={billing.kind === 'pastDue' ? 'alert' : 'clock'} size={16} />
          <span className="tenant-banner-text">{billing.kind === 'pastDue' ? t('platform.paymentFailed')
            : billing.daysLeft > 0 ? t('platform.trialEndsIn', { count: billing.daysLeft }) : t('platform.trialEndsToday')}</span>
          <button className="btn sm" onClick={openBilling}>{billing.kind === 'pastDue' ? t('platform.updateCard') : t('platform.choosePlan')}</button>
          <button className="btn ghost icon sm" aria-label={t('platform.dismiss')} onClick={() => setHidden(true)}><Icon name="x" /></button>
        </div>
      )}
    </>
  );
}

// Reload the app: a home-screen (PWA) app has no browser reload button, so this is the way to pull the latest data and version.
function RefreshButton() {
  const t = useT();
  const [spinning, setSpinning] = useState(false);
  return (
    <button className="btn ghost icon topbar-refresh no-print" aria-label={t('main.refresh')} title={t('main.refresh')} disabled={spinning}
      onClick={() => { setSpinning(true); refreshApp(); }}>
      <span className={spinning ? 'refresh-spin' : ''} style={{ display: 'inline-flex' }}><Icon name="refresh" /></span>
    </button>
  );
}

function Notifications({ onClose, viewing }) {
  const t = useT();
  const [items, setItems] = useState(null);
  useEffect(() => {
    call('notifications.list').then((r) => { setItems(r); if (!viewing) call('notifications.readAll'); }); // View as: read-only
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <>
      <div className="overlay" style={{ background: 'rgba(15,23,42,.25)' }} onClick={onClose} />
      <div className="drawer">
        <div className="modal-head"><h2 style={{ flex: 1 }}>{t('main.notifications')}</h2><button className="btn ghost icon sm" onClick={onClose}><Icon name="x" /></button></div>
        <div style={{ overflowY: 'auto', flex: 1 }}>
          {items?.length === 0 && <div className="empty">{t('main.youreAllCaughtUp')}</div>}
          {items?.map((n) => (
            <div key={n.id} className={`notif ${n.read ? '' : 'unread'}`} onClick={() => { if (n.link) location.hash = n.link; onClose(); }}>
              <Icon name="bell" size={16} style={{ marginTop: 2, flex: 'none', color: 'var(--text-3)' }} />
              <div><div>{n.text}</div>{n.publishNote && <div className="notif-note">{n.publishNote}</div>}<div className="tiny faint">{stamp(n.at)}</div></div>
            </div>
          ))}
        </div>
      </div>
    </>
  );
}

function App() {
  const [navClosed, setNavClosed] = useState(readClosed); // the sidebar's folded sections
  const toggleGroup = (g) => setNavClosed((c) => { const next = { ...c, [g]: !c[g] }; try { localStorage.setItem('sb.navClosed', JSON.stringify(next)); } catch { /* private mode */ } return next; });
  const [boot, setBoot] = useState(null);
  const [authed, setAuthed] = useState(IS_DEMO ? true : null);
  const [version, setVersion] = useState(0);
  const [notifOpen, setNotifOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [viewAsOpen, setViewAsOpen] = useState(false);
  const [reportOpen, setReportOpen] = useState(false); // Report a problem
  const [tour, setTour] = useState(null); // the guided tour running (web/src/tours.js)
  const [chat, setChat] = useState({ on: false, unread: 0 }); // Team chat: on, and its unread badge (chat.summary)
  useEffect(() => {
    if (!boot) return undefined;
    let live = true;
    const tick = () => { if (document.visibilityState !== 'hidden') call('chat.summary').then((r) => { if (live) setChat(r); }).catch(() => {}); };
    tick();
    const id = setInterval(tick, 30_000);
    window.addEventListener('sb:chat', tick);
    window.addEventListener('focus', tick);
    return () => { live = false; clearInterval(id); window.removeEventListener('sb:chat', tick); window.removeEventListener('focus', tick); };
  }, [boot?.me?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const [toast, toasts] = useToasts();
  const parts = useHashRoute();
  const [config, setConfig] = useState({ email: false, emailFrom: null });
  // admin.<platform domain> is the platform console, not a restaurant: /api/config says where it lives.
  useEffect(() => { getConfig().then((c) => { if (c?.console) location.replace(c.console); else setConfig(c); }); }, []);
  // The restaurant's colors and logo: from its settings once signed in, from /api/config before.
  useEffect(() => {
    const st = boot?.settings;
    if (st) applyBranding({ color: st.brandColor, nav: st.navColor, bg: st.bgColor, mode: boot.me?.appearance || st.appearance, logo: logoUrl(st, IS_DEMO) });
    else if (config.brand) applyBranding(config.brand);
  }, [boot, config]);

  const load = useCallback(async () => {
    try {
      const b = await call('app.bootstrap');
      setBoot(b); setAuthed(true);
    } catch (e) {
      if (e.status === 401) setAuthed(false);
      else toast(e.message, 'bad');
    }
  }, [toast]);

  useEffect(() => { load(); }, [load, version]);
  // Training mode opened from Learn this feature (or the menu): its tour starts once the practice data is in.
  const booted = !!boot;
  useEffect(() => { if (booted && IS_TRAINING) { const pending = takePendingTour(); if (pending) setTour(pending); } }, [booted]);
  const refresh = useCallback(() => setVersion((v) => v + 1), []);

  // ----- language (web/src/i18n): the person's, the restaurant's, this device's or the browser's -----
  const [, setLangTick] = useState(0);
  // While viewing as someone (View as), the app speaks the Super Admin's language, not the viewed person's.
  const lang = resolveLang(boot ? { me: boot.viewAs ? { ...boot.me, language: boot.viewAs.by.language } : boot.me, settings: boot.settings } : { configLanguage: config.language });
  setCurrentLang(lang); // before the pages render, for the plain helpers (t, prettyDate…)
  const t = useMemo(() => (key, params) => tr(key, params), [lang]); // eslint-disable-line react-hooks/exhaustive-deps
  /** Switch language right away, on the same screen. Signed in, it's saved on the account too ('' = automatic). */
  const setLang = useCallback((l) => {
    if (boot?.viewAs) { // read-only while viewing: this device only
      saveDeviceLang(isLang(l) ? l : null);
      setBoot((b) => ({ ...b, viewAs: { ...b.viewAs, by: { ...b.viewAs.by, language: isLang(l) ? l : '' } } }));
    } else if (boot) {
      saveDeviceLang(isLang(l) ? l : null);
      setBoot((b) => (b ? { ...b, me: { ...b.me, language: isLang(l) ? l : '' } } : b));
      // Then reload, so what the server writes (notifications, warnings) comes in the new language too.
      call('account.preferences', { language: isLang(l) ? l : '' }).then(() => refresh(), (e) => toast(e.message, 'bad'));
    } else {
      saveDeviceLang(l, { unsaved: true });
      setLangTick((n) => n + 1);
    }
  }, [boot, refresh, toast]);
  // Signed in: a language picked on the sign-in screen goes to the account; the account's choice is
  // remembered on this device for the next sign-in screen. The demo keeps one language for every persona.
  const meId = boot?.me?.id;
  const meLang = boot?.me?.language || '';
  useEffect(() => {
    if (!meId || boot?.viewAs) return;
    const pending = unsavedDeviceLang();
    clearUnsaved();
    if (pending && pending !== meLang) { setLang(pending); return; }
    if (IS_DEMO && deviceLang() && deviceLang() !== meLang) { setLang(deviceLang()); return; }
    if (isLang(meLang)) saveDeviceLang(meLang);
  }, [meId, meLang]); // eslint-disable-line react-hooks/exhaustive-deps
  const i18n = useMemo(() => ({ lang, setLang, choice: meLang }), [lang, setLang, meLang]);

  const ctx = useMemo(() => {
    if (!boot) return null;
    const jobs = Object.fromEntries(boot.jobCodes.map((j) => [j.id, j]));
    const people = Object.fromEntries(boot.employees.map((e) => [e.id, e]));
    const isMgr = canManageSchedule(boot.me);
    useCustomRoles(boot.settings?.customRoles); // role labels: Bar Manager, Shift Lead… (core/roles.js)
    setStartTimesOnly(boot.settings?.startTimesOnly);
    // The features this person gets: the restaurant's plan (on the platform) ∩ their role's (Roles & features).
    const features = boot.features || boot.tenant?.features || null;
    const has = (feature) => !features || features[feature] !== false;
    setTradesOn(has('trades') && has('tradeRequests')); // the Trade buttons on shifts
    return { ...boot, jobs, people, isMgr, emailEnabled: config.email, emailFrom: config.emailFrom, isAdmin: canChangeSettings(boot.me), isEvents: canManageEvents(boot.me),
      canApprove: canApprove(boot.me, boot.settings), call, toast, refresh, version, go, lang, setLang,
      tenant: boot.tenant || null, has, managed: !!boot.tenant?.managed, viewAs: boot.viewAs || null,
      canViewAs: !boot.viewAs && boot.me?.role === 'super_admin' && !boot.tenant?.support };
  }, [boot, toast, refresh, version, config, lang, setLang]);

  const notice = config.notFound ? { title: t('platform.notFoundTitle'), help: t('platform.notFoundHelp') }
    : config.paused ? { title: t('platform.pausedTitle'), help: t('platform.pausedHelp') } : null;
  if (notice) return <I18nCtx.Provider value={i18n}><SignInBrand.Provider value={config.brand}><NoticeCard {...notice} /></SignInBrand.Provider></I18nCtx.Provider>;

  // Links from emails: an invitation (the welcome wizard), a password reset, a sign-in link. The demo can preview
  // the wizard and the consent screen (#/welcome?preview=1) without any server.
  const hashParams = new URLSearchParams(location.hash.split('?')[1] || '');
  const signedOut = (node) => <I18nCtx.Provider value={i18n}><SignInBrand.Provider value={config.brand}>{node}</SignInBrand.Provider></I18nCtx.Provider>;
  const signedInNow = (to = '#/') => { location.hash = to; setAuthed(true); refresh(); };
  if (parts[0]?.startsWith('welcome')) {
    const preview = hashParams.get('preview') === '1';
    if (preview && !IS_DEMO) { location.hash = '#/'; return null; }
    return signedOut(<Welcome token={hashParams.get('token') || ''} preview={preview} startAt={hashParams.get('step') || ''} onDone={() => signedInNow('#/my')} />);
  }
  if (parts[0]?.startsWith('reset')) return signedOut(<ResetPassword token={hashParams.get('token') || ''} onDone={() => signedInNow()} />);
  if (parts[0]?.startsWith('link')) return signedOut(<LinkSignIn token={hashParams.get('token') || ''} onDone={() => signedInNow()} />);
  if (parts[0]?.startsWith('authorize')) return signedOut(<ConnectClaude r={hashParams.get('r') || ''} />); // from /oauth/authorize
  if (authed === false) return signedOut(<SignIn emailEnabled={config.email} onDone={() => { setAuthed(true); refresh(); }} />);
  if (!ctx) return <div className="empty" style={{ paddingTop: 120 }}>{t('common.loading')}</div>;
  // Signed in without having agreed to the terms (people from before consent records): the consent screen, once.
  // Not in the demo, and not while DubLow Digital is signed in for support (only the person can agree).
  if (ctx.me.needsTerms && !IS_DEMO && !ctx.tenant?.support && !ctx.viewAs) {
    const sms = !!config.sms && ctx.has('sms') && ctx.settings.smsNotifications !== false;
    return signedOut(<ConsentGate me={ctx.me} sms={sms} legal={config.legal} call={call} onDone={refresh} onSignOut={async () => { await logout(); setBoot(null); setAuthed(false); }} />);
  }

  const nav = NAV.filter((n) => (!n.mgr || ctx.isMgr) && (!n.admin || ctx.isAdmin) && (!n.feature || ctx.has(n.feature)) && (!n.chat || chat.on) && !n.hide);
  const home = [ctx.isMgr ? 'schedule' : 'my', 'my', 'schedule', 'calendar'].find((k) => nav.some((n) => n.key === k)) || nav[0]?.key || 'account';
  const offPlan = (key) => NAV.some((n) => n.key === key && n.feature && !ctx.has(n.feature));
  // The phone app sends people who still need a second step to #/security-setup: My settings → Sign-in & security.
  const asked = parts[0] === 'security-setup' ? 'account' : parts[0];
  const route = asked && !offPlan(asked) ? asked : home;
  const badges = { swaps: (ctx.canApprove ? ctx.pendingApprovals : 0) + ctx.openOffers, timeoff: 0, chat: chat.unread || 0 };
  const current = NAV.find((n) => n.key === route) || NAV[0];

  const Page = {
    schedule: Schedule, calendar: CalendarPage, my: MyShifts, swaps: Swaps, events: Events, tips: Tips,
    forecast: Forecast, team: Team, timeoff: TimeOff, settings: Settings, venue: Venue, training: Training, 86: EightySix, reports: Reports,
    account: Account, announcements: Announcements, chat: Chat, 'trade-stats': TradeStats,
    forecast: Forecast, team: Team, timeoff: TimeOff, settings: Settings, venue: Venue, training: Training, 86: EightySix,
    account: Account, impact: ImpactReport, kudos: Kudos, ask: Assistant, feedback: Feedback, 'feedback-inbox': FeedbackInbox, stock: Stock, products: Library, inventory: Inventory,
    recipes: Recipes, learning: Learning, 'staff-reviews': StaffReviews, 'my-reviews': MyReviews, 'schedule-log': ScheduleLog, 'my-changes': MyChanges, 'who-works-where': WhoWorksWhere, 'draft-ai': DraftWithAi,
  }[route] || Schedule;

  const signOut = async () => { await logout(); setBoot(null); setAuthed(false); };
  const startTraining = () => enterTraining({ role: practiceRole(ctx.me, ctx.isMgr), tour: 'start', route: '' });
  const exitView = () => endView({ refresh, toast });
  // View as: a bright banner the whole time (with the header, so it never scrolls away) and a frame around the screen.
  const header = (
    <header className="topbar">
      <span className="mobile-only topbar-logo"><BrandMark name={ctx.settings.restaurantName} logo={logoUrl(ctx.settings, IS_DEMO)} size={28} /></span>
      <h1 className="topbar-title"><span className="desktop-only">{t(current.label)}</span><span className="mobile-only">{t(PHONE_TITLE[current.key] || current.label)}</span></h1>
      {!ctx.viewAs && <LearnButton route={route} me={ctx.me} isMgr={ctx.isMgr} onStart={setTour} />}
      {ctx.canViewAs && <ViewAsButton onOpen={() => setViewAsOpen(true)} />}
      <LanguageSwitch />
      <RefreshButton />
      {chat.on && (
        <button className="btn ghost icon topbar-bell topbar-chat" onClick={() => { location.hash = '#/chat'; }} aria-label={t('chat.open')} title={t('chat.open')} style={{ position: 'relative' }}>
          <Icon name="chat" />
          {chat.unread > 0 && <span className="count" style={{ position: 'absolute', top: -2, right: -4 }}>{chat.unread}</span>}
        </button>
      )}
      <button className="btn ghost icon topbar-bell" onClick={() => setNotifOpen(true)} aria-label={t('main.notifications')} style={{ position: 'relative' }}>
        <Icon name="bell" />
        {ctx.unread > 0 && <span className="count" style={{ position: 'absolute', top: -2, right: -4 }}>{ctx.unread}</span>}
      </button>
      <a className="mobile-only topbar-avatar" href="#/account" aria-label={t('security.mySettings')}><Avatar user={ctx.me} size="sm" /></a>
    </header>
  );

  const sideLogo = logoUrl(ctx.settings, IS_DEMO); // with a logo uploaded, the sidebar shows it without the name beside it
  return (
    <I18nCtx.Provider value={i18n}>
    <Ctx.Provider value={ctx}>
      <div className="app">
        <aside className="sidebar">
          <div className="brand">
            <BrandMark name={ctx.settings.restaurantName} logo={sideLogo} size={sideLogo ? 44 : 32} alt={sideLogo ? (ctx.settings.restaurantName || t('main.shiftboard')) : ''} />
            {sideLogo ? null /* an uploaded logo stands alone: the name already is in it */
              : ctx.settings.restaurantName && ctx.settings.restaurantName !== DEFAULT_NAME
              ? <div style={{ minWidth: 0 }}><div className="brand-name">{ctx.settings.restaurantName}</div><div className="brand-sub">{t('main.shiftboard')}</div></div>
              : <div style={{ minWidth: 0 }}><div className="brand-name">{t('main.shiftboard')}</div><div className="brand-sub">{ctx.settings.restaurantName}</div></div>}
          </div>
          <div className="sidebar-scroll">
            {NAV_GROUPS.map((g) => {
              const items = nav.filter((n) => n.side !== false && (n.group || '') === g); // Products is a tab in Stock lists; My settings is the name at the bottom
              if (!items.length) return null;
              const open = !g || !navClosed[g] || items.some((n) => n.key === route);
              return (
                <div key={g || 'main'}>
                  {g && <button className="nav-section" aria-expanded={open} onClick={() => toggleGroup(g)}>{t(`main.navGroup_${g}`)}<Icon name={open ? 'down' : 'right'} size={14} /></button>}
                  {open && items.map((n) => (
                    <button key={n.key} data-tour={`nav-${n.key}`} className={`nav-item ${route === n.key ? 'active' : ''}`} onClick={() => go(n.key)}>
                      <Icon name={n.icon} />{t(n.label)}
                      {n.badge && badges[n.badge] > 0 && <span className="count">{badges[n.badge]}</span>}
                    </button>
                  ))}
                </div>
              );
            })}
          </div>
          <div className="sidebar-foot">
            <div className="row" style={{ padding: '4px 8px 10px', cursor: 'pointer' }} onClick={() => go('account')} title={t('security.mySettings')}>
              <Avatar user={ctx.me} />
              <div style={{ minWidth: 0, flex: 1 }}>
                <div className="sidebar-user" style={{ fontWeight: 600, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{ctx.me.name}</div>
                <div className="tiny" style={{ color: '#94a3b8' }}>{roleLabel(ctx.me, lang)}</div>
              </div>
            </div>
            {!IS_DEMO && !ctx.viewAs && <button className="nav-item" onClick={startTraining} title={t('trainingMode.enterTip')}><Icon name="help" />{t('trainingMode.enter')}</button>}
            {!IS_DEMO && <button className="nav-item" onClick={() => setReportOpen(true)}><Icon name="alert" />{t('report.menu')}</button>}
            {ctx.viewAs ? <button className="nav-item" onClick={exitView}><Icon name="x" />{t('viewAs.exitView')}</button>
              : !IS_DEMO && <button className="nav-item" onClick={signOut}><Icon name="logout" />{t('main.signOut')}</button>}
          </div>
        </aside>

        <div className="main">
          {IS_TRAINING ? <TrainingBar onSwitch={refresh} onTour={() => setTour('start')} route={route} /> : IS_DEMO && <DemoBar onSwitch={refresh} />}
          <TenantBanners onEndSupport={signOut} />
          {ctx.viewAs ? <div className="viewas-head"><ViewAsBanner onSwitch={() => setViewAsOpen(true)} />{header}</div> : header}
          <main className="content">
            <ErrorBoundary key={`${route}:${ctx.me.id}`} where="page" reportable={!IS_DEMO}><Page parts={parts} /></ErrorBoundary>{/* a new page or person (View as, or its Exit): every page starts fresh */}
          </main>
        </div>

        <nav className="bottomnav">
          {[
            { key: ctx.isMgr ? 'schedule' : 'my', label: ctx.isMgr ? t('main.schedule') : t('main.myShifts'), icon: ctx.isMgr ? 'grid' : 'user' },
            { key: ctx.isMgr ? 'my' : 'schedule', label: ctx.isMgr ? t('main.mine') : t('main.schedule'), icon: ctx.isMgr ? 'user' : 'grid' },
            { key: 'swaps', label: t('main.swaps'), icon: 'swap', badge: badges.swaps },
            ctx.isMgr && ctx.has('events') ? { key: 'events', label: t('common.events'), icon: 'glass' } : { key: 'timeoff', label: t('main.timeOff'), icon: 'sun' },
          ].filter((n) => nav.some((x) => x.key === n.key)).map((n) => (
            <button key={n.key} data-tour={`nav-${n.key}`} className={route === n.key ? 'active' : ''} onClick={() => go(n.key)}>
              <Icon name={n.icon} />{n.label}
              {n.badge > 0 && <span className="dot" />}
            </button>
          ))}
          <button className={moreOpen ? 'active' : ''} onClick={() => setMoreOpen(true)}><Icon name="more" />{t('main.more')}</button>
        </nav>

        {moreOpen && (
          <Modal title={t('main.menu')} onClose={() => setMoreOpen(false)}>
            <div className="list" style={{ margin: '-8px -18px' }}>
              {nav.map((n) => (
                <div key={n.key} className="list-item click" onClick={() => { go(n.key); setMoreOpen(false); }}>
                  <Icon name={n.icon} size={20} /><span style={{ fontWeight: 600, flex: 1 }}>{t(n.label)}</span>
                  {n.badge && badges[n.badge] > 0 && <span className="count">{badges[n.badge]}</span>}
                </div>
              ))}
              {!IS_DEMO && !ctx.viewAs && <div className="list-item click" onClick={startTraining}><Icon name="help" size={20} /><span style={{ fontWeight: 600 }}>{t('trainingMode.enter')}</span></div>}
              {!IS_DEMO && <div className="list-item click" onClick={() => { setMoreOpen(false); setReportOpen(true); }}><Icon name="alert" size={20} /><span style={{ fontWeight: 600 }}>{t('report.menu')}</span></div>}
              {ctx.canViewAs && <div className="list-item click" onClick={() => { setMoreOpen(false); setViewAsOpen(true); }}><Icon name="eye" size={20} /><span style={{ fontWeight: 600 }}>{t('main.viewAs')}</span></div>}
              {ctx.viewAs ? <div className="list-item click" onClick={() => { setMoreOpen(false); exitView(); }}><Icon name="x" size={20} /><span style={{ fontWeight: 600 }}>{t('viewAs.exitView')}</span></div>
                : !IS_DEMO && <div className="list-item click" onClick={signOut}><Icon name="logout" size={20} /><span style={{ fontWeight: 600 }}>{t('main.signOut')}</span></div>}
            </div>
          </Modal>
        )}
        {reportOpen && <ReportProblem page={t(current.label)} onClose={() => setReportOpen(false)} />}
        {notifOpen && <Notifications viewing={!!ctx.viewAs} onClose={() => { setNotifOpen(false); refresh(); }} />}
        {viewAsOpen && <ViewAsDialog onClose={() => setViewAsOpen(false)} />}
        {ctx.viewAs && <div className="viewas-frame" aria-hidden="true" />}
        {tour && <Tour key={tour} tourId={tour} available={(k) => nav.some((n) => n.key === k)} go={go} onClose={() => setTour(null)} />}
        {toasts}
      </div>
    </Ctx.Provider>
    </I18nCtx.Provider>
  );
}

function DemoBar({ onSwitch }) {
  const t = useT();
  const [cur, setCur] = useState(demoCurrent());
  const personas = useMemo(() => demoPersonas(), []);
  return (
    <div className="demo-bar no-print">
      <strong>{t('main.liveDemo')}</strong>
      <span className="desktop-only" style={{ opacity: .85 }}>{t('main.clockSetToDateThe', { date: prettyDate('2026-09-27') })}</span>
      <span className="spacer" />
      <label className="row" style={{ gap: 6 }}><span>{t('viewAs.demoSignedInAs')}</span>
        <select value={cur} onChange={(e) => { demoSwitch(e.target.value); setCur(e.target.value); onSwitch(); location.hash = '#/'; }}>
          {personas.map((p) => <option key={p.id} value={p.id}>{p.name} ({roleLabel(p.role, t.lang)})</option>)}
        </select>
      </label>
    </div>
  );
}

/** Training mode's bar (web/src/training.js): it's practice, who you practice as, the tour, and the way out. */
function TrainingBar({ onSwitch, onTour, route }) {
  const t = useT();
  const [cur, setCur] = useState(demoCurrent());
  const personas = useMemo(() => demoPersonas(), []);
  return (
    <div className="demo-bar training-bar no-print">
      <strong>{t('trainingMode.banner')}</strong>
      <span className="desktop-only" style={{ opacity: .9 }}>{t('trainingMode.bannerHelp')}</span>
      <span className="spacer" />
      <label className="row desktop-only" style={{ gap: 6 }}><span>{t('trainingMode.practiceAs')}</span>
        <select value={cur} onChange={(e) => { demoSwitch(e.target.value); setCur(e.target.value); onSwitch(); location.hash = '#/'; }}>
          {personas.map((p) => <option key={p.id} value={p.id}>{p.name} ({roleLabel(p.role, t.lang)})</option>)}
        </select>
      </label>
      <button className="btn sm" onClick={onTour}><Icon name="help" />{t('trainingMode.startTour')}</button>
      <button className="btn sm" data-tour="exit-training" onClick={() => exitTraining(route)}><Icon name="x" />{t('trainingMode.exit')}</button>
    </div>
  );
}

createRoot(document.getElementById('root')).render(<ErrorBoundary where="app" reportable={!IS_DEMO}><App /></ErrorBoundary>);
