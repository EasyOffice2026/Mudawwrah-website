// The admin sidebar, and who sees each page. ADMIN is the owner; a BRANCH account only ever gets the order desk
// (its own branch's orders, sold-out list, closing and printer). App.jsx enforces the same split on the routes, so
// hiding a link here is never the only guard. Plain JavaScript (no JSX) so the tests can read it.
const OWNER = ['ADMIN'];
const STAFF = ['ADMIN', 'STAFF'];
const DESK = ['ADMIN', 'STAFF', 'BRANCH'];
// The call centre (CALL_CENTER) gets the inbox with its complaints and the orders to look up (view only), nothing else.
const DESK_AND_CALLS = [...DESK, 'CALL_CENTER'];
const STAFF_AND_CALLS = [...STAFF, 'CALL_CENTER'];

export const links = [
  // Relative paths: the admin is mounted under /r/:slug/admin, so absolute
  // "/admin/..." links would leave the restaurant behind.
  { to: '', labelKey: 'admin.dashboard', end: true, roles: STAFF },
  // Sales figures, like the dashboard: never shown to branch accounts.
  { to: 'reports', labelKey: 'admin.reports.title', roles: STAFF },
  { to: 'menu', labelKey: 'admin.menu', roles: STAFF },
  { to: 'orders', labelKey: 'admin.orders', roles: DESK_AND_CALLS },
  // The WhatsApp bot's orders on their own page, for the owner and staff (branch screens keep the one order list).
  { to: 'whatsapp-orders', labelKey: 'admin.whatsappOrders.title', roles: STAFF_AND_CALLS },
  // WhatsApp conversations and complaints, for the call centre (STAFF or CALL_CENTER) and the owner.
  { to: 'inbox', labelKey: 'admin.inbox.title', roles: STAFF_AND_CALLS },
  { to: 'sold-out', labelKey: 'admin.soldOut', roles: DESK },
  { to: 'closing', labelKey: 'admin.closing.title', roles: DESK },
  // The owner's daily report: the owner only, never branch accounts or other staff.
  { to: 'daily-report', labelKey: 'admin.dailyReport.title', roles: OWNER },
  { to: 'media', labelKey: 'admin.media', roles: STAFF },
  { to: 'banners', labelKey: 'admin.banners', roles: STAFF },
  { to: 'promotions', labelKey: 'admin.promotions', roles: STAFF },
  { to: 'feedback', labelKey: 'admin.feedback', roles: STAFF },
  { to: 'zones', labelKey: 'admin.zones', roles: OWNER },
  // A branch account sees its own branch's print station only, so each branch sets up its printer itself.
  { to: 'printing', labelKey: 'admin.printing.title', roles: DESK },
  { to: 'users', labelKey: 'admin.users', roles: OWNER },
  { to: 'settings', labelKey: 'admin.settings', roles: STAFF },
];

/** The sidebar links one role sees, in order. */
export const linksFor = (role) => links.filter((link) => link.roles.includes(role));

/** Whether a role may open one admin page ('' is the dashboard), by the same list as the sidebar. */
export const canOpen = (role, page) => links.some((link) => link.to === page && link.roles.includes(role));

/** Where the call centre lands: its inbox. */
export const CALL_CENTER_HOME = 'inbox';
