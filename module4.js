// PaliTNHS admin dashboard (real time).
// Replaces the older admin page, which was assembled by many stacked patches in script.js.
// Firestore listeners (onSnapshot) keep notifications, listings, transactions and accounts up to date
// without refreshing. Students also get real-time notifications.
import { onSnapshot, collection, query, where, doc, getDoc, getDocs, writeBatch } from "https://www.gstatic.com/firebasejs/13.4.0/firebase-firestore.js";

const W = window;
const live = { uid: '', role: '', unsubs: [], notes: null, listings: null, txs: null, users: null, firstNotes: true, usersSig: '' };
const lrnCache = {};   // uid -> LRN, read once from studentPrivate
const idCache = {};    // listing firestoreId -> stable local numeric id
let renderTimer = null;

const esc = s => W.esc(s);
const peso = p => W.peso(p);
const when = ms => (ms ? new Date(ms).toLocaleString() : '');
const ms = v => (!v ? 0 : typeof v === 'number' ? v : typeof v.toMillis === 'function' ? v.toMillis() : 0);
const isAdmin = () => !!(W.me && W.me.role === 'admin');

/* ---------------- Live listeners ---------------- */

function stopLive() {
  live.unsubs.forEach(u => { try { u(); } catch (e) {} });
  Object.assign(live, { uid: '', role: '', unsubs: [], notes: null, listings: null, txs: null, users: null, firstNotes: true, usersSig: '', buyTxs: null, sellTxs: null, myListings: null });
}

function startLive() {
  const m = W.me, fs = W.firebaseDB;
  live.uid = m.uid; live.role = m.role;
  const admin = m.role === 'admin';
  const stopped = name => e => console.warn('Live ' + name + ' updates stopped:', e);
  const target = admin ? W.PALI_ADMIN_UID : m.uid;

  live.unsubs.push(onSnapshot(query(collection(fs, 'notifications'), where('toUid', '==', target)), onNotes, stopped('notifications')));
  if (!admin) {
    const txs = collection(fs, 'transactions');
    const onTx = key => snap => { live[key] = snap.docs; applyMyTxs(); if (W.paliRepairStuckSales) W.paliRepairStuckSales(); changed('tx'); };
    live.unsubs.push(onSnapshot(query(txs, where('buyerUid', '==', m.uid)), onTx('buyTxs'), stopped('buy requests')));
    live.unsubs.push(onSnapshot(query(txs, where('sellerUid', '==', m.uid)), onTx('sellTxs'), stopped('selling requests')));
    live.unsubs.push(onSnapshot(query(collection(fs, 'listings'), where('sellerUid', '==', m.uid)), snap => { live.myListings = snap.docs; applyMyListings(); changed('listings'); }, stopped('my listings')));
    return;
  }
  live.unsubs.push(onSnapshot(collection(fs, 'listings'), snap => { live.listings = snap.docs; applyListings(); changed(); }, stopped('listings')));
  live.unsubs.push(onSnapshot(collection(fs, 'transactions'), snap => { live.txs = snap.docs; applyTxs(); if (W.paliRepairStuckSales) W.paliRepairStuckSales(); changed(); }, stopped('transactions')));
  live.unsubs.push(onSnapshot(collection(fs, 'users'), snap => {
    live.users = snap.docs;
    const sig = snap.docs.map(d => d.id + ':' + (d.data().status || '')).sort().join('|');
    if (live.usersSig && sig !== live.usersSig) W.adminStudentsLoaded = false; // reload presence/profile details
    live.usersSig = sig;
    applyUsers(); fetchLrns(); changed();
  }, stopped('users')));
}

function ensureLive() {
  const m = W.me;
  if (!m || !m.uid || !W.firebaseDB) { if (live.uid) stopLive(); return; }
  if (live.uid !== m.uid || live.role !== m.role) { stopLive(); startLive(); }
}

// Re-render only the screens that show live data, at most once per 150 ms.
function changed(kind) {
  if (typeof W.refreshCloudTabBadges === 'function') W.refreshCloudTabBadges();
  const show = isAdmin() ? W.view === 'admin' : W.view === 'inbox';
  if (!show) return;
  clearTimeout(renderTimer);
  renderTimer = setTimeout(() => {
    if (isAdmin() && W.view === 'admin' && W.paliAdminTab === 'notifications') markNotesSeen();
    W.render();
  }, 150);
}

/* ---------------- Apply live data to the app's data ---------------- */

function onNotes(snap) {
  const added = live.firstNotes ? [] : snap.docChanges().filter(c => c.type === 'added').map(c => c.doc.data());
  live.firstNotes = false;
  live.notes = snap.docs;
  applyNotes();
  if (added.length && typeof W.toast === 'function') {
    W.toast(added.length === 1 ? '🔔 ' + (added[0].message || 'New notification') : '🔔 ' + added.length + ' new notifications');
  }
  changed('notes');
}

function applyNotes() {
  const m = W.me;
  if (!m || !live.notes || !W.db) return;
  const readHere = {};
  W.db.notes.forEach(n => { if (n.cloudId && n.read) readHere[n.cloudId] = true; });
  const cloud = live.notes.map(d => {
    const x = d.data();
    return { to: m.u, text: x.message || 'You have a new notification.', read: !!x.read || !!readHere[d.id], ts: Number(x.createdAtMs) || ms(x.createdAt), cloudId: d.id };
  });
  W.db.notes = W.db.notes.filter(n => !n.cloudId).concat(cloud).sort((a, b) => b.ts - a.ts);
}

function mapListing(d) {
  const x = d.data();
  if (!idCache[d.id]) idCache[d.id] = Number(x.localId) || W.nid();
  return {
    id: idCache[d.id], firestoreId: d.id, seller: x.seller || '', sellerUid: x.sellerUid || '', name: x.name || '',
    cat: x.cat || 'Other', price: Number(x.price) || 0, cond: x.cond || 'Good', loc: x.loc || '', when: x.when || '',
    meetupDate: x.meetupDate || '', meetupTime: x.meetupTime || '', availabilityDate: x.availabilityDate || x.meetupDate || '',
    availabilityStart: x.availabilityStart || x.meetupTime || '', availabilityEnd: x.availabilityEnd || '',
    photo: x.photo || '', st: x.status || 'pending', ts: x.createdAtMs || 0
  };
}

function mapTx(d) {
  const x = d.data();
  return {
    id: Number(x.localId) || 0, firestoreId: d.id, item: Number(x.itemLocalId) || 0, listingId: x.listingId || '',
    buyer: x.buyerUsername || '', seller: x.sellerUsername || '', buyerUid: x.buyerUid || '', sellerUid: x.sellerUid || '',
    buyerName: x.buyerName || 'Student', sellerName: x.sellerName || 'Student', productName: x.productName || 'Item',
    productPhoto: x.productPhoto || '', price: Number(x.price) || 0, loc: x.location || '', when: x.availableWhen || '',
    buyerMeetDate: x.buyerMeetDate || '', buyerMeetTime: x.buyerMeetTime || '', availableDate: x.availableDate || '',
    availableStart: x.availableStart || '', availableEnd: x.availableEnd || '', st: x.status || 'pending',
    ts: x.createdAtMs || 0, updated: x.updatedAtMs || x.createdAtMs || 0,
    buyerCompleted: !!x.buyerCompleted, sellerCompleted: !!x.sellerCompleted, hiddenFor: Array.isArray(x.hiddenFor) ? x.hiddenFor : []
  };
}

function applyListings() {
  if (!live.listings || !W.db) return;
  const cloud = live.listings.map(mapListing);
  const ids = {};
  cloud.forEach(x => { ids[String(x.id)] = true; });
  W.db.items = W.db.items.filter(x => !x.firestoreId && !ids[String(x.id)]).concat(cloud);
  W.cloudListingsLoaded = true;
}

function applyTxs() {
  if (!live.txs || !W.db) return;
  W.db.reqs = W.db.reqs.filter(r => !r.firestoreId).concat(live.txs.map(mapTx));
}

// Student: own buy requests + requests for own items, and own listings, all live.
function applyMyTxs() {
  if (!live.buyTxs || !live.sellTxs || !W.db) return;
  const seen = {}, cloud = [];
  live.buyTxs.concat(live.sellTxs).forEach(d => { if (!seen[d.id]) { seen[d.id] = true; cloud.push(mapTx(d)); } });
  W.db.reqs = W.db.reqs.filter(r => !r.firestoreId).concat(cloud);
}

function applyMyListings() {
  if (!live.myListings || !W.db || !W.me) return;
  const mine = live.myListings.map(mapListing), ids = {};
  mine.forEach(x => { ids[x.firestoreId] = true; });
  const uid = W.me.uid;
  // Replace my own cloud listings; keep everyone else's approved listings from the marketplace sync.
  W.db.items = W.db.items.filter(x => !(x.firestoreId && (ids[x.firestoreId] || x.sellerUid === uid))).concat(mine);
}

function applyUsers() {
  if (!live.users) return;
  const pend = [];
  live.users.forEach(d => {
    const u = d.data() || {};
    if (u.status === 'pending' && (u.role || 'user') === 'user') {
      pend.push({ uid: d.id, name: u.name || '', gs: u.gradeSection || '', u: u.username || '', email: u.email || '', lrn: lrnCache[d.id] || '', applied: ms(u.createdAt) });
    }
  });
  pend.sort((a, b) => (a.applied || 0) - (b.applied || 0));
  W.pendingUsers = pend;
  W.pendingUsersLoaded = true;
  W.pendingUsersError = '';
}

async function fetchLrns() {
  const missing = (W.pendingUsers || []).filter(p => !(p.uid in lrnCache));
  if (!missing.length) return;
  await Promise.all(missing.map(async p => {
    try { const s = await getDoc(doc(W.firebaseDB, 'studentPrivate', p.uid)); lrnCache[p.uid] = s.exists() ? (s.data().lrn || '') : ''; }
    catch (e) { lrnCache[p.uid] = ''; }
  }));
  applyUsers(); changed();
}

function userName(uid, fallback) {
  const d = live.users && live.users.find(x => x.id === uid);
  return (d && d.data().name) || fallback || 'Student';
}

/* ---------------- Status logic ---------------- */

const STATE = {
  review: ['Pending review', 'review'], posted: ['Posted', 'posted'], ordered: ['Ordered', 'ordered'],
  reserved: ['Reserved', 'reserved'], sold: ['Sold', 'sold'], declined: ['Declined', 'declined'], removed: ['Removed', 'declined']
};
const tag = k => { const s = STATE[k] || [k, 'review']; return '<span class="tag pali-st pali-st-' + s[1] + '">' + s[0] + '</span>'; };

// Both buyer and seller said yes = sold, even before the status field catches up.
const isDone = r => r.st === 'completed' || (r.buyerCompleted && r.sellerCompleted && r.st !== 'declined');
function txsFor(i) {
  return (W.db.reqs || []).filter(r => (i.firestoreId && r.listingId === i.firestoreId) || (!r.listingId && r.item === i.id));
}
function listingFor(r) {
  return (W.db.items || []).find(i => (r.listingId && i.firestoreId === r.listingId) || (!r.listingId && i.id === r.item));
}
// Posted = on the market; Ordered = buy request waiting for the seller; Reserved = seller accepted, meet-up pending.
function listingState(i) {
  if (i.st === 'pending') return 'review';
  if (i.st === 'declined') return 'declined';
  if (i.st === 'removed') return 'removed';
  const t = txsFor(i);
  if (i.st === 'sold' || t.some(isDone)) return 'sold';
  if (t.some(r => r.st === 'accepted')) return 'reserved';
  if (t.some(r => r.st === 'pending')) return 'ordered';
  return 'posted';
}
// The item's live status from a transaction's point of view: Sold, Reserved or Still posted.
function txItemState(r) {
  if (isDone(r)) return 'sold';
  const i = listingFor(r);
  if (!i) return 'removed';
  const s = listingState(i);
  if (r.st === 'accepted') return 'reserved';
  if (r.st === 'pending') return s === 'sold' || s === 'reserved' ? s : 'posted';
  return s === 'ordered' ? 'posted' : s;
}
const TXST = { pending: ['Waiting for seller', 'review'], accepted: ['Accepted, meet-up pending', 'reserved'], completed: ['Completed', 'posted'], declined: ['Declined', 'declined'] };
const txTag = st => { const s = TXST[st] || [st, 'review']; return '<span class="tag pali-st pali-st-' + s[1] + '">' + s[0] + '</span>'; };

// Notification categories for the admin feed.
function noteKind(text) {
  const t = String(text || '').toLowerCase();
  if (/successful transaction|both confirmed|completed transaction|is successful|bought "|was sold|marked as sold/.test(t)) return 'sold';
  if (/new listing submitted|listing .*approved|now on the market/.test(t)) return 'posted';
  if (/pending|wants to buy|registration|new report|waiting|one party confirmed|please review|confirmed completion/.test(t)) return 'pending';
  return 'update';
}
const NOTEKIND = { pending: ['Pending', 'review'], posted: ['Posted', 'posted'], sold: ['Sold', 'sold'], update: ['Update', 'update'] };

/* ---------------- Admin dashboard ---------------- */

const TABS = [['overview', 'Overview'], ['notifications', 'Notifications'], ['accounts', 'Account applications'], ['postings', 'Listing applications'], ['listings', 'Listings'], ['transactions', 'Transactions'], ['users', 'Users']];
W.paliAdminTab = W.paliAdminTab || 'overview';
W.paliAdminFilter = W.paliAdminFilter || { notifications: 'all', listings: 'all', transactions: 'active', users: 'active' };
let newNoteIds = {};

function adminNotes() { return (W.db.notes || []).filter(n => n.to === W.me.u); }
function pendingListings() { return (W.db.items || []).filter(i => i.firestoreId && i.st === 'pending').sort((a, b) => a.ts - b.ts); }
function cloudListings() { return (W.db.items || []).filter(i => i.firestoreId); }
function cloudTxs() { return (W.db.reqs || []).filter(r => r.firestoreId && !(r.hiddenFor || []).includes(W.me.uid)); }

function markNotesSeen() {
  adminNotes().forEach(n => { if (!n.read && n.cloudId) newNoteIds[n.cloudId] = true; });
  if (adminNotes().some(n => !n.read) && typeof W.markRead === 'function') W.markRead();
}

W.paliAdminGo = function (tab) {
  W.paliAdminTab = tab;
  if (tab === 'notifications') { newNoteIds = {}; markNotesSeen(); }
  W.render(); W.scrollTo(0, 0);
};
W.paliAdminFilterSet = function (tab, value) { W.paliAdminFilter[tab] = value; W.render(); };
W.paliAdminListing = async function (id, ok) {
  const i = W.item(id);
  if (!i) return;
  if (!confirm((ok ? 'Approve' : 'Decline') + ' the listing "' + i.name + '"?' + (ok ? '\nIt will appear on the marketplace.' : ''))) return;
  await W.adm('i', id, ok);
};

// Permanently delete a listing (any status). Open buy requests for it are closed and those buyers
// are told; the seller is told unless the item was already sold. Sale records stay in Transactions.
W.paliAdminDeleteListing = async function (firestoreId) {
  const i = (W.db.items || []).find(x => x.firestoreId === firestoreId);
  if (!i || !isAdmin()) return;
  const s = listingState(i), open = txsFor(i).filter(r => r.firestoreId && (r.st === 'pending' || r.st === 'accepted') && !isDone(r));
  const warn = s === 'sold' ? '\nThe sale record stays in Transactions.'
    : open.length ? '\n' + open.length + ' open buy request(s) will be closed and the buyers notified.' : '';
  if (!confirm('Delete "' + i.name + '" permanently? This cannot be undone.' + warn)) return;
  try {
    await W.firebaseDeleteDoc(W.firebaseDoc(W.firebaseDB, 'listings', firestoreId));
  } catch (e) {
    console.error('Listing delete failed:', e);
    W.toast('Could not delete the listing. Check the Firestore rules for listings.');
    return;
  }
  for (const r of open) {
    try {
      await W.firebaseUpdateDoc(W.firebaseDoc(W.firebaseDB, 'transactions', r.firestoreId), { status: 'declined', updatedAtMs: Date.now() });
      await W.sendCloudNotification(r.buyerUid, '"' + i.name + '" was removed by an admin. Your buy request was closed.', r.firestoreId);
    } catch (e) { console.warn('Could not close a request for the deleted listing:', e); }
  }
  if (s !== 'sold' && i.sellerUid) {
    try { await W.sendCloudNotification(i.sellerUid, 'Your listing "' + i.name + '" was deleted by an admin.', firestoreId); } catch (e) {}
  }
  W.db.items = W.db.items.filter(x => x.firestoreId !== firestoreId);
  if (typeof W.save === 'function') W.save();
  W.toast('Listing deleted.');
  W.render();
};

function chips(tab, options, counts) {
  const cur = W.paliAdminFilter[tab];
  return '<div class="chips">' + options.map(o => '<button class="chip ' + (cur === o[0] ? 'on' : '') + '" onclick="paliAdminFilterSet(\'' + tab + '\',\'' + o[0] + '\')">' + o[1] + (counts && counts[o[0]] != null ? ' (' + counts[o[0]] + ')' : '') + '</button>').join('') + '</div>';
}
const badge = n => (n ? '<span class="pali-admin-badge">' + n + '</span>' : '');
const empty = text => '<div class="pali-admin-empty sm-t">' + text + '</div>';

function vOverview() {
  const items = cloudListings(), states = {};
  items.forEach(i => { const s = listingState(i); states[s] = (states[s] || 0) + 1; });
  const txs = cloudTxs(), active = txs.filter(r => r.st === 'pending' || r.st === 'accepted').length;
  const students = live.users ? live.users.filter(d => (d.data().role || 'user') === 'user' && d.data().status === 'approved').length : 0;
  const tile = (n, label, onclick, hot) => '<button class="pali-tile' + (hot && n ? ' hot' : '') + '" onclick="' + onclick + '"><b>' + n + '</b>' + label + '</button>';
  let h = '<div class="pali-tiles">' +
    tile((W.pendingUsers || []).length, 'Account applications', "paliAdminGo('accounts')", true) +
    tile(pendingListings().length, 'Listing applications', "paliAdminGo('postings')", true) +
    tile(states.posted || 0, 'Posted', "paliAdminFilter.listings='posted';paliAdminGo('listings')") +
    tile((states.ordered || 0) + (states.reserved || 0), 'Ordered / reserved', "paliAdminFilter.listings='reserved';paliAdminGo('listings')") +
    tile(states.sold || 0, 'Sold', "paliAdminFilter.listings='sold';paliAdminGo('listings')") +
    tile(active, 'Active transactions', "paliAdminFilter.transactions='active';paliAdminGo('transactions')") +
    tile(students, 'Students', "paliAdminGo('users')") + '</div>';
  const recent = adminNotes().slice(0, 6);
  h += '<div class="row"><h3>Latest activity</h3><button class="lnk" onclick="paliAdminGo(\'notifications\')">See all</button></div>';
  h += recent.length ? recent.map(noteCard).join('') : empty('No activity yet.');
  h += '<div class="card"><div>Student reports about users and listings are in the Support tab.</div><div class="acts"><button class="btn alt sm" onclick="view=\'support\';render();window.scrollTo(0,0)">Open reports</button></div></div>';
  h += '<div class="card" style="border:1px solid var(--rd)"><b>Danger zone: reset system data</b><div class="sm-t" style="margin:6px 0">Permanently deletes every listing, transaction, notification, support ticket, announcement, activity log, wishlist and student account. Admin accounts are kept. This cannot be undone.</div><div class="acts"><button class="btn bad sm" onclick="paliResetAllData()">Reset all data</button></div></div>';
  return h;
}

function noteCard(n) {
  const k = NOTEKIND[noteKind(n.text)], isNew = !n.read || newNoteIds[n.cloudId];
  return '<div class="card pali-note' + (isNew ? ' new' : '') + '"><div class="row"><span class="tag pali-st pali-st-' + k[1] + '">' + k[0] + '</span><span class="sm-t">' + (isNew ? '<b class="pali-new">NEW</b> ' : '') + esc(when(n.ts)) + '</span></div><div style="margin-top:6px">' + esc(n.text) + '</div>' +
    (n.cloudId ? '<div class="acts"><button class="btn bad sm" onclick="deleteInboxNotification(\'c:' + esc(n.cloudId) + '\')">Delete</button></div>' : '') + '</div>';
}

function vNotifications() {
  const all = adminNotes(), counts = { all: all.length };
  all.forEach(n => { const k = noteKind(n.text); counts[k] = (counts[k] || 0) + 1; });
  const f = W.paliAdminFilter.notifications;
  const list = f === 'all' ? all : all.filter(n => noteKind(n.text) === f);
  return '<p class="sm-t">Updates appear here instantly. New ones also pop up at the bottom of the screen.</p>' +
    chips('notifications', [['all', 'All'], ['pending', 'Pending'], ['posted', 'Posted'], ['sold', 'Sold'], ['update', 'Updates']], counts) +
    '<div class="acts" style="margin:0 0 10px"><button class="btn alt sm" onclick="clearReadNotifications()">Delete read</button><button class="btn bad sm" onclick="deleteAllInboxNotifications()">Delete all</button></div>' +
    (list.length ? list.map(noteCard).join('') : empty('No notifications here.'));
}

function vAccounts() {
  const list = W.pendingUsers || [];
  let h = '<p class="sm-t">New students waiting for approval. Check each one against the class list. Approved students can log in right away.</p>';
  if (!list.length) return h + empty('No account applications right now.');
  return h + list.map(u => '<div class="card pali-app-card"><div class="row"><b>' + esc(u.name) + '</b><span class="tag pali-st pali-st-review">Pending</span></div>' +
    '<table class="pali-app-table"><tr><td>Grade / Section</td><td>' + esc(u.gs) + '</td></tr><tr><td>LRN</td><td>' + esc(u.lrn || (u.uid in lrnCache ? 'Not provided' : 'Loading...')) + '</td></tr><tr><td>Username</td><td>@' + esc(u.u) + '</td></tr><tr><td>Email</td><td>' + esc(u.email) + '</td></tr><tr><td>Applied</td><td>' + esc(when(u.applied) || 'Unknown') + '</td></tr></table>' +
    '<div class="acts"><button class="btn sm" onclick="reviewApplication(\'' + esc(u.uid) + '\',true)">Approve</button><button class="btn bad sm" onclick="reviewApplication(\'' + esc(u.uid) + '\',false)">Disapprove</button></div></div>').join('');
}

function vPostings() {
  const list = pendingListings();
  let h = '<p class="sm-t">Items students want to post. Approved items appear on the marketplace right away.</p>';
  if (!list.length) return h + empty('No listing applications right now.');
  return h + list.map(i => '<div class="card">' + W.ph(i, true) + '<div class="row"><b>' + esc(i.name) + '</b><span class="price">' + peso(i.price) + '</span></div>' +
    '<table class="pali-app-table"><tr><td>Seller</td><td>' + esc(userName(i.sellerUid, i.seller)) + ' (@' + esc(i.seller) + ')</td></tr><tr><td>Category</td><td>' + esc(i.cat) + '</td></tr><tr><td>Condition</td><td>' + esc(i.cond) + '</td></tr><tr><td>Meet-up</td><td>' + esc(i.loc) + '</td></tr><tr><td>Availability</td><td>' + esc(i.when) + '</td></tr><tr><td>Submitted</td><td>' + esc(when(i.ts)) + '</td></tr></table>' +
    '<div class="acts"><button class="btn sm" onclick="paliAdminListing(' + i.id + ',true)">Approve</button><button class="btn bad sm" onclick="paliAdminListing(' + i.id + ',false)">Decline</button></div></div>').join('');
}

function vListings() {
  const all = cloudListings().slice().sort((a, b) => b.ts - a.ts), counts = { all: all.length };
  all.forEach(i => { const s = listingState(i); counts[s] = (counts[s] || 0) + 1; });
  counts.reserved = (counts.reserved || 0) + (counts.ordered || 0);
  const f = W.paliAdminFilter.listings;
  const list = all.filter(i => { const s = listingState(i); return f === 'all' || s === f || (f === 'reserved' && s === 'ordered'); });
  return '<p class="sm-t">Every listing and where it is now. <b>Ordered</b>: a buyer sent a request. <b>Reserved</b>: the seller accepted and the meet-up is pending.</p>' +
    chips('listings', [['all', 'All'], ['review', 'Pending review'], ['posted', 'Posted'], ['reserved', 'Ordered / reserved'], ['sold', 'Sold'], ['declined', 'Declined']], counts) +
    (f === 'declined' ? bulkDelete('listings', list.length) : '') +
    (list.length ? list.map(i => {
      const s = listingState(i), t = txsFor(i);
      const deal = t.find(r => r.st === 'completed') || t.find(r => r.st === 'accepted') || t.find(r => r.st === 'pending');
      const buyer = deal ? '<br>' + (s === 'sold' ? 'Bought by ' : 'Requested by ') + esc(deal.buyerName || deal.buyer) + (deal.buyerMeetDate ? ' · meet-up ' + esc(deal.buyerMeetDate + ' ' + deal.buyerMeetTime) : '') : '';
      return '<div class="card pali-listing"><div class="pali-thumb">' + W.ph(i) + '</div><div class="pali-listing-body"><div class="row"><b>' + esc(i.name) + '</b>' + tag(s) + '</div>' +
        '<div class="sm-t"><span class="price">' + peso(i.price) + '</span> · ' + esc(i.cat) + '<br>Seller: ' + esc(userName(i.sellerUid, i.seller)) + buyer + '<br>Posted: ' + esc(when(i.ts)) + '</div>' +
        (s === 'review' ? '<div class="acts"><button class="btn sm" onclick="paliAdminListing(' + i.id + ',true)">Approve</button><button class="btn bad sm" onclick="paliAdminListing(' + i.id + ',false)">Decline</button></div>' : '') +
        '<div class="acts"><button class="btn bad sm" onclick="paliAdminDeleteListing(\'' + esc(i.firestoreId) + '\')">Delete</button></div></div></div>';
    }).join('') : empty('No listings in this group.'));
}

function vTransactions() {
  const all = cloudTxs().slice().sort((a, b) => (b.updated || b.ts) - (a.updated || a.ts));
  const counts = { all: all.length, active: 0, completed: 0, declined: 0 };
  all.forEach(r => { if (r.st === 'pending' || r.st === 'accepted') counts.active++; else if (r.st === 'completed') counts.completed++; else if (r.st === 'declined') counts.declined++; });
  const f = W.paliAdminFilter.transactions;
  const list = all.filter(r => f === 'all' || (f === 'active' ? (r.st === 'pending' || r.st === 'accepted') : r.st === f));
  return '<p class="sm-t">Buy requests and deals, with the item\'s live status: <b>Still posted</b>, <b>Reserved</b> or <b>Sold</b>.</p>' +
    chips('transactions', [['active', 'Active'], ['completed', 'Completed'], ['declined', 'Declined'], ['all', 'All']], counts) +
    (f === 'declined' ? bulkDelete('transactions', list.length) : '') +
    (list.length ? list.map(r => {
      const s = txItemState(r), itemLabel = s === 'posted' ? '<span class="tag pali-st pali-st-posted">Still posted</span>' : tag(s);
      const photo = r.productPhoto || ((listingFor(r) || {}).photo) || '';
      const done = r.st === 'completed' ? '<div class="acts"><button class="btn alt sm" onclick="removeCompletedFromAdminInbox(\'' + esc(r.firestoreId) + '\')">Hide from my view</button><button class="btn bad sm" onclick="deleteCompletedTransaction(\'' + esc(r.firestoreId) + '\')">Delete record</button></div>'
        : r.st === 'declined' ? '<div class="acts"><button class="btn bad sm" onclick="paliAdminDeleteTx(\'' + esc(r.firestoreId) + '\')">Delete</button></div>' : '';
      return '<div class="card pali-listing">' + (photo ? '<div class="pali-thumb"><div class="ph pali-photo-frame" style="height:110px"><img src="' + esc(photo) + '" alt="' + esc(r.productName) + '" style="width:100%;height:100%;object-fit:cover;display:block"></div></div>' : '') +
        '<div class="pali-listing-body"><div class="row"><b>' + esc(r.productName) + '</b><span class="price">' + peso(r.price) + '</span></div>' +
        '<div class="pali-tags"><span class="sm-t">Item:</span> ' + itemLabel + ' <span class="sm-t">Deal:</span> ' + txTag(r.st) + '</div>' +
        '<div class="sm-t">Buyer: ' + esc(r.buyerName || r.buyer) + '<br>Seller: ' + esc(r.sellerName || r.seller) +
        (r.buyerMeetDate ? '<br>Meet-up: ' + esc(r.buyerMeetDate + ' ' + r.buyerMeetTime) + (r.loc ? ' · ' + esc(r.loc) : '') : '') +
        (r.st === 'accepted' ? '<br>Buyer confirmed: ' + (r.buyerCompleted ? 'Yes' : 'No') + ' · Seller confirmed: ' + (r.sellerCompleted ? 'Yes' : 'No') : '') +
        '<br>Requested: ' + esc(when(r.ts)) + (r.updated && r.updated !== r.ts ? '<br>Last update: ' + esc(when(r.updated)) : '') + '</div>' + done + '</div></div>';
    }).join('') : empty('No transactions in this group.'));
}

function vUsers() {
  if (!live.users) return empty('Loading students...');
  const extra = {};
  (W.adminStudents || []).forEach(s => { extra[s.uid] = s; });
  const all = live.users.map(d => Object.assign({ uid: d.id }, d.data()))
    .filter(u => (u.role || 'user') === 'user' && ['approved', 'blocked', 'declined'].includes(u.status))
    .sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')));
  const group = { active: 'approved', blocked: 'blocked', declined: 'declined' };
  const counts = { active: 0, blocked: 0, declined: 0 };
  all.forEach(u => { Object.keys(group).forEach(k => { if (u.status === group[k]) counts[k]++; }); });
  const onlineNow = all.filter(u => u.status === 'approved' && isOnline(extra[u.uid])).length;
  const f = group[W.paliAdminFilter.users] ? W.paliAdminFilter.users : 'active';
  const list = all.filter(u => u.status === group[f]);
  const intro = {
    active: 'Approved students who can log in and use the marketplace' + (onlineNow ? ' · <span style="color:#2aa765">' + onlineNow + ' online now</span>' : '') + '.',
    blocked: 'Students blocked by an admin. They cannot log in until unblocked.',
    declined: 'Applications that were disapproved. These students cannot log in. You can still approve them.'
  }[f];
  return chips('users', [['active', 'Active'], ['blocked', 'Blocked'], ['declined', 'Declined']], counts) +
    '<p class="sm-t">' + intro + '</p>' +
    (f === 'declined' ? bulkDelete('users', list.length) : '') +
    (list.length ? list.map(u => userCard(u, extra[u.uid] || {})).join('') : empty({ active: 'No active students yet.', blocked: 'No blocked students.', declined: 'No declined applications.' }[f]));
}

const isOnline = x => !!x && x.isOnline !== false && Number(x.lastActiveAt) > Date.now() - 120000;

function userCard(u, x) {
  const id = esc(u.uid), st = u.status;
  const label = { approved: ['Active', 'posted'], blocked: ['Blocked', 'declined'], declined: ['Declined', 'review'] }[st];
  const seen = st === 'approved' && x.lastActiveAt ? ' · ' + (isOnline(x) ? '<span style="color:#2aa765">● Online</span>' : 'Last active ' + esc(when(x.lastActiveAt))) : '';
  const action = st === 'approved' ? '<button class="btn bad sm" onclick="setAdminStudentStatus(\'' + id + '\',\'blocked\')">Block</button>'
    : st === 'blocked' ? '<button class="btn sm" onclick="setAdminStudentStatus(\'' + id + '\',\'approved\')">Unblock</button><button class="btn bad sm" onclick="paliAdminDeleteUser(\'' + id + '\')">Delete account</button>'
    : '<button class="btn sm" onclick="paliAdminApproveDeclined(\'' + id + '\')">Approve</button><button class="btn bad sm" onclick="paliAdminDeleteUser(\'' + id + '\')">Delete account</button>';
  return '<div class="card"><div class="row"><b>' + esc(u.name || 'Student') + '</b><span class="tag pali-st pali-st-' + label[1] + '">' + label[0] + '</span></div>' +
    '<div class="sm-t">' + esc(u.gradeSection || '') + ' · @' + esc(u.username || '') + seen + (st === 'declined' ? '<br>Email: ' + esc(u.email || '') + (ms(u.createdAt) ? '<br>Applied: ' + esc(when(ms(u.createdAt))) : '') : '') + '</div>' +
    '<div class="acts"><button class="btn alt sm" onclick="openAdminStudentProfile(\'' + id + '\')">View full profile</button>' + action + '</div></div>';
}

// Approve a student whose application was declined earlier.
W.paliAdminApproveDeclined = async function (uid) {
  const d = live.users && live.users.find(x => x.id === uid), name = d ? d.data().name : 'this student';
  if (!confirm('Approve ' + name + '? They will be able to log in right away.')) return;
  await W.setAdminStudentStatus(uid, 'approved');
  try { await W.sendCloudNotification(uid, 'Your PaliTNHS account has been approved. You may now log in.', String(uid)); } catch (e) {}
};

/* ---------------- Delete declined / blocked records ---------------- */

// Permanently removes an account's Firestore records (profile, public profile, LRN, wishlist).
// The student can no longer log in ("Account profile not found"). Their Firebase Authentication
// login stays until it is removed in the Firebase console (tools/delete-accounts.js does it in bulk).
async function removeAccountDocs(uid) {
  await W.firebaseDeleteDoc(W.firebaseDoc(W.firebaseDB, 'users', uid)); // must succeed
  for (const name of ['publicProfiles', 'studentPrivate', 'wishlists']) {
    try { await W.firebaseDeleteDoc(W.firebaseDoc(W.firebaseDB, name, uid)); } catch (e) { console.warn('Could not delete ' + name + '/' + uid, e); }
  }
}

function afterDelete(message) {
  W.adminStudentsLoaded = false;
  if (typeof W.save === 'function') W.save();
  W.toast(message);
  W.render();
}

// Delete a blocked or declined account.
W.paliAdminDeleteUser = async function (uid) {
  if (!isAdmin()) return;
  const d = live.users && live.users.find(x => x.id === uid), name = d ? d.data().name : 'this student';
  if (!confirm('Permanently delete the account of ' + name + '? This cannot be undone.')) return;
  try {
    await removeAccountDocs(uid);
    afterDelete('Account deleted.');
  } catch (e) {
    console.error('Account delete failed:', e);
    W.toast('Could not delete the account. Check the Firestore rules for users.');
  }
};

// Delete one declined transaction.
W.paliAdminDeleteTx = async function (firestoreId) {
  if (!isAdmin()) return;
  const r = (W.db.reqs || []).find(x => x.firestoreId === firestoreId);
  if (!r) { W.toast('Transaction not found. Refresh the page.'); return; }
  if (r.st !== 'declined') { W.toast('Only declined transactions can be deleted here.'); return; }
  if (!confirm('Permanently delete the declined request for "' + (r.productName || 'this item') + '"?')) return;
  try {
    await W.firebaseDeleteDoc(W.firebaseDoc(W.firebaseDB, 'transactions', firestoreId));
    W.db.reqs = W.db.reqs.filter(x => x.firestoreId !== firestoreId);
    afterDelete('Transaction deleted.');
  } catch (e) {
    console.error('Transaction delete failed:', e);
    W.toast('Could not delete the transaction. Check the Firestore rules for transactions.');
  }
};

// Delete every declined account, listing or transaction at once.
W.paliAdminDeleteDeclined = async function (kind) {
  if (!isAdmin()) return;
  let ids = [], label = '';
  if (kind === 'users') {
    ids = (live.users || []).filter(d => (d.data().role || 'user') === 'user' && d.data().status === 'declined').map(d => d.id);
    label = 'declined account(s)';
  } else if (kind === 'listings') {
    ids = cloudListings().filter(i => listingState(i) === 'declined').map(i => i.firestoreId);
    label = 'declined listing(s)';
  } else if (kind === 'transactions') {
    ids = cloudTxs().filter(r => r.st === 'declined').map(r => r.firestoreId);
    label = 'declined transaction(s)';
  } else return;
  if (!ids.length) { W.toast('Nothing to delete.'); return; }
  if (!confirm('Permanently delete all ' + ids.length + ' ' + label + '? This cannot be undone.')) return;

  let failed = 0;
  for (const id of ids) {
    try {
      if (kind === 'users') await removeAccountDocs(id);
      else await W.firebaseDeleteDoc(W.firebaseDoc(W.firebaseDB, kind, id));
    } catch (e) { failed++; console.error('Delete failed for ' + kind + '/' + id, e); }
  }
  if (kind === 'listings') W.db.items = W.db.items.filter(i => !(i.firestoreId && ids.includes(i.firestoreId)));
  if (kind === 'transactions') W.db.reqs = W.db.reqs.filter(r => !(r.firestoreId && ids.includes(r.firestoreId)));
  afterDelete(failed ? (ids.length - failed) + ' deleted, ' + failed + ' could not be deleted. Check Firestore rules.' : 'Deleted ' + ids.length + ' ' + label + '.');
};

const bulkDelete = (kind, n) => n ? '<div class="acts" style="margin:0 0 10px"><button class="btn bad sm" onclick="paliAdminDeleteDeclined(\'' + kind + '\')">Delete all declined (' + n + ')</button></div>' : '';

W.vAdmin = function () {
  // Always draw from the latest live data, even if an older one-time sync just overwrote it.
  applyListings(); applyTxs(); applyUsers(); applyNotes();
  const tab = TABS.some(t => t[0] === W.paliAdminTab) ? W.paliAdminTab : 'overview';
  const unread = adminNotes().filter(n => !n.read).length;
  const counts = { notifications: unread, accounts: (W.pendingUsers || []).length, postings: pendingListings().length, transactions: cloudTxs().filter(r => r.st === 'pending').length };
  const nav = '<div class="pali-admin-tabs pali-admin-v2">' + TABS.map(t => '<button type="button" class="' + (t[0] === tab ? 'active' : '') + '" onclick="paliAdminGo(\'' + t[0] + '\')">' + t[1] + badge(counts[t[0]]) + '</button>').join('') + '</div>';
  const isLive = live.uid && live.role === 'admin' && live.listings && live.txs && live.users;
  const body = { overview: vOverview, notifications: vNotifications, accounts: vAccounts, postings: vPostings, listings: vListings, transactions: vTransactions, users: vUsers }[tab]();
  return '<div class="row"><h2>Admin dashboard</h2><span class="pali-live' + (isLive ? ' on' : '') + '">' + (isLive ? '● Live' : 'Connecting...') + '</span></div>' + nav + '<div class="pali-admin-v2-body">' + body + '</div>';
};

/* ---------------- Student Inbox ---------------- */

const INBOX_TABS = [['notifications', 'Notifications'], ['buy', 'My buy requests'], ['selling', 'Selling requests'], ['completed', 'Completed']];
W.paliInboxTab = W.paliInboxTab || 'notifications';
W.paliInboxFilter = W.paliInboxFilter || { buy: 'active', selling: 'active' };

const mine = r => r.firestoreId && !(r.hiddenFor || []).includes(W.me.uid);
const myBuys = () => (W.db.reqs || []).filter(r => mine(r) && r.buyerUid === W.me.uid);
const mySales = () => (W.db.reqs || []).filter(r => mine(r) && r.sellerUid === W.me.uid);
const myListings = () => (W.db.items || []).filter(i => i.firestoreId && i.sellerUid === W.me.uid && i.st !== 'removed');
const byNewest = (a, b) => (b.updated || b.ts) - (a.updated || a.ts);
// What I still have to do on a deal: seller answers pending requests; both confirm after the meet-up.
const needsMe = r => (r.st === 'pending' && r.sellerUid === W.me.uid) ||
  (r.st === 'accepted' && !isDone(r) && !(W.me.uid === r.buyerUid ? r.buyerCompleted : r.sellerCompleted));

W.paliInboxGo = function (tab) { if (tab === 'notifications') newNoteIds = {}; W.paliInboxTab = tab; W.render(); W.scrollTo(0, 0); };
W.paliInboxFilterSet = function (tab, value) { W.paliInboxFilter[tab] = value; W.render(); };

function inboxChips(tab, options, counts) {
  const cur = W.paliInboxFilter[tab];
  return '<div class="chips">' + options.map(o => '<button class="chip ' + (cur === o[0] ? 'on' : '') + '" onclick="paliInboxFilterSet(\'' + tab + '\',\'' + o[0] + '\')">' + o[1] + (counts[o[0]] != null ? ' (' + counts[o[0]] + ')' : '') + '</button>').join('') + '</div>';
}
function txPhoto(r) {
  const photo = r.productPhoto || ((listingFor(r) || {}).photo) || '';
  return photo ? '<div class="pali-thumb"><div class="ph pali-photo-frame"><img src="' + esc(photo) + '" alt="' + esc(r.productName) + '" style="width:100%;height:100%;object-fit:cover;display:block"></div></div>' : '';
}
const meetText = r => (r.buyerMeetDate ? esc(r.buyerMeetDate) + ' at ' + esc(r.buyerMeetTime) : 'the agreed time') + (r.loc ? ', ' + esc(r.loc) : ', inside campus');
const STUDENT_TX = { pending: ['Waiting for seller', 'review'], accepted: ['Accepted', 'reserved'], completed: ['Sold', 'sold'], declined: ['Declined', 'declined'] };
const studentTag = r => { const s = isDone(r) ? STUDENT_TX.completed : (STUDENT_TX[r.st] || [r.st, 'review']); return '<span class="tag pali-st pali-st-' + s[1] + '">' + s[0] + '</span>'; };

function confirmBox(r, asBuyer) {
  const mineDone = asBuyer ? r.buyerCompleted : r.sellerCompleted, otherDone = asBuyer ? r.sellerCompleted : r.buyerCompleted;
  const who = asBuyer ? 'seller' : 'buyer';
  if (mineDone) return '<p class="pali-step">You confirmed. Waiting for the ' + who + ' to confirm.</p>';
  return (otherDone ? '<p class="pali-step">The ' + who + ' already confirmed. Confirm too to finish the sale.</p>' : '') +
    '<div class="acts"><button class="btn sm" onclick="confirmTransaction(\'' + esc(r.firestoreId) + '\')">' + (asBuyer ? 'I received the item, confirm' : 'Meet-up done, confirm') + '</button></div>';
}

function buyCard(r) {
  let step = '';
  if (isDone(r)) step = '<p class="pali-step ok">Both of you confirmed. You bought this item.</p>';
  else if (r.st === 'pending') step = '<p class="pali-step">Waiting for the seller to accept. The item is still posted.</p>';
  else if (r.st === 'accepted') step = '<p class="pali-step ok">The seller accepted! Meet on ' + meetText(r) + '. Pay and receive the item in person.</p>' + confirmBox(r, true);
  else if (r.st === 'declined') step = '<p class="pali-step">The seller declined, or the item was sold to another buyer.</p>';
  return '<div class="card pali-listing' + (needsMe(r) ? ' pali-needs' : '') + '">' + txPhoto(r) + '<div class="pali-listing-body"><div class="row"><b>' + esc(r.productName) + '</b>' + studentTag(r) + '</div>' +
    '<div class="sm-t"><span class="price">' + peso(r.price) + '</span><br>Seller: ' + esc(r.sellerName || r.seller) + '<br>Requested: ' + esc(when(r.ts)) + (r.updated && r.updated !== r.ts ? '<br>Last update: ' + esc(when(r.updated)) : '') + '</div>' + step + '</div></div>';
}

function vInboxBuy() {
  const all = myBuys().sort(byNewest);
  const groups = { active: all.filter(r => !isDone(r) && (r.st === 'pending' || r.st === 'accepted')), done: all.filter(isDone), closed: all.filter(r => r.st === 'declined') };
  const counts = { active: groups.active.length, done: groups.done.length, closed: groups.closed.length, all: all.length };
  const f = W.paliInboxFilter.buy, list = f === 'all' ? all : groups[f] || [];
  return inboxChips('buy', [['active', 'Active'], ['done', 'Bought'], ['closed', 'Declined'], ['all', 'All']], counts) +
    (list.length ? list.map(buyCard).join('') : empty(f === 'active' ? 'No active buy requests. Find something on the Market!' : 'Nothing here.'));
}

function requestRow(r) {
  let step = '';
  if (isDone(r)) step = '<p class="pali-step ok">Sold to ' + esc(r.buyerName || r.buyer) + '. Both of you confirmed.</p>';
  else if (r.st === 'pending') step = '<div class="acts"><button class="btn sm" onclick="resp(\'' + esc(r.firestoreId) + '\',true)">Accept</button><button class="btn bad sm" onclick="resp(\'' + esc(r.firestoreId) + '\',false)">Decline</button></div>';
  else if (r.st === 'accepted') step = '<p class="pali-step ok">Reserved for this buyer. Meet on ' + meetText(r) + '.</p>' + confirmBox(r, false);
  else if (r.st === 'declined') step = '<p class="pali-step">Declined.</p>';
  return '<div class="pali-req' + (needsMe(r) ? ' pali-needs' : '') + '"><div class="row"><span>Buyer: <b>' + esc(r.buyerName || r.buyer) + '</b></span>' + studentTag(r) + '</div>' +
    '<div class="sm-t">Wants to meet: ' + meetText(r) + '<br>Requested: ' + esc(when(r.ts)) + '</div>' + step + '</div>';
}

function vInboxSelling() {
  const sales = mySales(), listings = myListings().slice().sort((a, b) => b.ts - a.ts);
  const reqsFor = i => sales.filter(r => (i.firestoreId && r.listingId === i.firestoreId) || (!r.listingId && r.item === i.id)).sort(byNewest);
  const groupOf = i => { const s = listingState(i); return s === 'sold' ? 'sold' : (s === 'declined' ? 'closed' : 'active'); };
  const counts = { active: 0, sold: 0, closed: 0, all: listings.length };
  listings.forEach(i => { counts[groupOf(i)]++; });
  const f = W.paliInboxFilter.selling, list = listings.filter(i => f === 'all' || groupOf(i) === f);
  const note = { review: 'Waiting for admin approval before it appears on the Market.', posted: 'On the Market. No buy requests yet.', ordered: 'A buyer sent a request. Accept or decline below.', reserved: 'Reserved: you accepted a buyer. Meet up, then confirm.', sold: 'Sold.', declined: 'The admin declined this listing. Check the details and post it again.' };
  let h = inboxChips('selling', [['active', 'Selling'], ['sold', 'Sold'], ['closed', 'Declined'], ['all', 'All']], counts);
  h += list.length ? list.map(i => {
    const s = listingState(i), reqs = reqsFor(i), waiting = reqs.filter(needsMe).length;
    const shown = s === 'sold' ? reqs.filter(isDone) : reqs.filter(r => r.st !== 'declined');
    return '<div class="card' + (waiting ? ' pali-needs' : '') + '"><div class="pali-listing"><div class="pali-thumb">' + W.ph(i) + '</div><div class="pali-listing-body"><div class="row"><b>' + esc(i.name) + '</b>' + tag(s) + '</div>' +
      '<div class="sm-t"><span class="price">' + peso(i.price) + '</span> · ' + esc(i.cat) + '<br>Posted: ' + esc(when(i.ts)) + '</div><p class="pali-step">' + (note[s] || '') + '</p></div></div>' +
      (shown.length ? '<div class="pali-reqs"><div class="sm-t"><b>Buy requests (' + shown.length + ')</b>' + (waiting ? ' · <span style="color:var(--rd)">' + waiting + ' need your action</span>' : '') + '</div>' + shown.map(requestRow).join('') + '</div>' : '') + '</div>';
  }).join('') : empty(f === 'active' ? 'You are not selling anything right now. Post an item in the Sell tab.' : 'Nothing here.');
  // Requests whose listing was removed still need to be visible.
  const orphans = sales.filter(r => !listings.some(i => (i.firestoreId && r.listingId === i.firestoreId) || i.id === r.item) && (f === 'all' || (f === 'active' && !isDone(r) && r.st !== 'declined')));
  if (orphans.length) h += '<h3>Other requests</h3>' + orphans.map(r => '<div class="card">' + '<b>' + esc(r.productName) + '</b>' + requestRow(r) + '</div>').join('');
  return h;
}

function vInboxCompleted() {
  const done = (W.db.reqs || []).filter(r => mine(r) && isDone(r) && (r.buyerUid === W.me.uid || r.sellerUid === W.me.uid)).sort(byNewest);
  return '<p class="sm-t">Sales where both the buyer and the seller confirmed.</p>' +
    (done.length ? '<div class="acts" style="margin:0 0 10px"><button class="btn bad sm" onclick="deleteAllMyCompletedTransactions()">Remove all from my Inbox</button></div>' + done.map(r => {
      const iBought = r.buyerUid === W.me.uid;
      return '<div class="card pali-listing">' + txPhoto(r) + '<div class="pali-listing-body"><div class="row"><b>' + esc(r.productName) + '</b>' + studentTag(r) + '</div><div class="sm-t"><span class="price">' + peso(r.price) + '</span><br>' +
        (iBought ? 'You bought it from ' + esc(r.sellerName || r.seller) : 'You sold it to ' + esc(r.buyerName || r.buyer)) + '<br>' + esc(when(r.updated || r.ts)) + '</div>' +
        '<div class="acts"><button class="btn alt sm" onclick="hideCompletedTransaction(\'' + esc(r.firestoreId) + '\')">Remove from my Inbox</button></div></div></div>';
    }).join('') : empty('No completed sales yet.'));
}

function vInboxNotifications() {
  const all = (W.db.notes || []).filter(n => n.to === W.me.u);
  return (all.length ? '<div class="acts" style="margin:0 0 10px"><button class="btn alt sm" onclick="clearReadNotifications()">Delete read</button><button class="btn bad sm" onclick="deleteAllInboxNotifications()">Delete all</button></div>' + all.map(noteCard).join('') : empty('No notifications yet.'));
}

W.vInbox = function () {
  applyMyTxs(); applyMyListings(); applyNotes();
  const tab = INBOX_TABS.some(t => t[0] === W.paliInboxTab) ? W.paliInboxTab : 'notifications';
  // Seeing the notifications counts as reading them (marked by the page after this renders).
  if (tab === 'notifications') (W.db.notes || []).forEach(n => { if (n.to === W.me.u && !n.read && n.cloudId) newNoteIds[n.cloudId] = true; });
  const counts = {
    notifications: (W.db.notes || []).filter(n => n.to === W.me.u && !n.read).length,
    buy: myBuys().filter(needsMe).length,
    selling: mySales().filter(needsMe).length
  };
  const isLive = live.uid && live.buyTxs && live.sellTxs && live.myListings;
  // "pali-inbox-tabs" also tells the older tab builder in script.js to leave this page alone.
  const nav = '<div class="pali-admin-tabs pali-inbox-tabs">' + INBOX_TABS.map(t => '<button type="button" class="' + (t[0] === tab ? 'active' : '') + '" onclick="paliInboxGo(\'' + t[0] + '\')">' + t[1] + badge(counts[t[0]]) + '</button>').join('') + '</div>';
  const body = { notifications: vInboxNotifications, buy: vInboxBuy, selling: vInboxSelling, completed: vInboxCompleted }[tab]();
  return '<div class="row"><h2>Inbox</h2><span class="pali-live' + (isLive ? ' on' : '') + '">' + (isLive ? '● Live' : 'Connecting...') + '</span></div>' + nav + '<div class="pali-admin-v2-body">' + body + '</div>';
};

// Top Admin badge: things that need the admin's action, plus unread notifications.
W.adminCount = function () {
  if (!isAdmin() || !W.db) return 0;
  return (W.pendingUsers || []).length + pendingListings().length + adminNotes().filter(n => !n.read).length;
};

// Start/stop listeners as people log in and out.
const priorRender = W.render;
W.render = function () {
  ensureLive();
  return priorRender.apply(this, arguments);
};

// While live, the old one-time notification fetch would only repeat what the listener already has.
const priorSyncNotes = W.syncCloudNotifications;
W.syncCloudNotifications = async function () {
  if (live.uid && live.notes) { applyNotes(); return; }
  return priorSyncNotes.apply(this, arguments);
};

const priorLoadPending = W.loadPendingUsers;
W.loadPendingUsers = async function () {
  if (live.users) { applyUsers(); return; }
  return priorLoadPending.apply(this, arguments);
};
const priorSyncListings = W.syncCloudListings;
W.syncCloudListings = async function () {
  if (isAdmin() && live.listings) { applyListings(); return; }
  return priorSyncListings.apply(this, arguments);
};

const style = document.createElement('style');
style.textContent =
  '.pali-st{white-space:nowrap}.pali-st-review{background:var(--yl);color:var(--yi)}.pali-st-posted{background:var(--gl);color:var(--g)}' +
  '.pali-st-ordered{background:#e3efff;color:#1f5fb4}.pali-st-reserved{background:#ffe9d6;color:#b55a00}.pali-st-sold{background:var(--gr);color:var(--mut)}' +
  '.pali-st-declined{background:var(--rl);color:var(--rd)}.pali-st-update{background:var(--card);color:var(--mut);border:1px solid var(--line)}' +
  ':root[data-theme="dark"] .pali-st-ordered{background:#1d3352;color:#9cc4ff}:root[data-theme="dark"] .pali-st-reserved{background:#45301b;color:#ffc58a}' +
  '.pali-live{font-size:12px;font-weight:700;color:var(--mut)}.pali-live.on{color:#2aa765}' +
  '.pali-tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(120px,1fr));gap:8px;margin-bottom:14px}' +
  '.pali-tile{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:12px 8px;text-align:center;font:inherit;font-size:12px;color:var(--mut);cursor:pointer}' +
  '.pali-tile b{display:block;font:700 26px "Bricolage Grotesque",sans-serif;color:var(--g)}.pali-tile.hot{border-color:var(--yi)}.pali-tile.hot b{color:var(--yi)}' +
  '.pali-note.new{border-left:4px solid var(--yi)}.pali-new{color:var(--rd);font-size:11px}' +
  '.pali-listing{display:flex;gap:12px;align-items:flex-start}.pali-thumb{width:96px;flex:none}.pali-thumb .ph{height:96px!important;margin:0;border-radius:10px}' +
  '.pali-listing-body{flex:1;min-width:0}.pali-tags{display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin:6px 0}' +
  '.pali-admin-empty{padding:18px;text-align:center;border:1px dashed var(--line);border-radius:12px;margin:8px 0}' +
  '.pali-app-table{width:100%;border-collapse:collapse;margin:8px 0 4px;font-size:14px}.pali-app-table td{padding:5px 0;border-bottom:1px solid var(--line);vertical-align:top}' +
  '.pali-app-table td:first-child{color:var(--mut);width:38%;padding-right:10px}.pali-app-table tr:last-child td{border-bottom:0}' +
  '.pali-admin-v2-body .acts{flex-wrap:wrap}' +
  '.pali-step{margin:8px 0 0;font-size:14px}.pali-step.ok{color:var(--g);font-weight:600}' +
  '.pali-needs{border-left:4px solid var(--yi)}.pali-reqs{margin-top:12px;padding-top:10px;border-top:1px solid var(--line)}' +
  '.pali-req{padding:10px;margin-top:8px;border:1px solid var(--line);border-radius:10px;background:var(--bg)}.pali-req.pali-needs{border-left:4px solid var(--yi)}' +
  '@media(max-width:480px){.pali-thumb{width:72px}.pali-thumb .ph{height:72px!important;font-size:26px}.pali-listing{gap:10px}.pali-tiles{grid-template-columns:repeat(2,minmax(0,1fr))}}';
document.head.appendChild(style);

/* ---------------- Reset all data (admin only) ---------------- */

// Deletes everything except the admin accounts (admins/{uid} and the admins' own users/publicProfiles docs).
// Firebase Authentication logins cannot be deleted from the browser: remove those in the Firebase console.
const RESET_COLLECTIONS = ['listings', 'transactions', 'notifications', 'supportTickets', 'announcements', 'adminActivity', 'wishlists', 'studentPrivate', 'publicProfiles', 'users'];

W.paliResetAllData = async function () {
  if (!isAdmin()) { W.toast('Admin access only.'); return; }
  const typed = prompt('This permanently deletes ALL listings, transactions, notifications, tickets, announcements and student accounts.\nAdmin accounts are kept.\n\nType RESET to continue.');
  if (typed !== 'RESET') { W.toast('Reset cancelled.'); return; }
  const fs = W.firebaseDB;
  const keep = {};
  keep[W.me.uid] = true;
  if (W.PALI_ADMIN_UID) keep[W.PALI_ADMIN_UID] = true;
  try { (await getDocs(collection(fs, 'admins'))).forEach(d => { keep[d.id] = true; }); } catch (e) { console.warn('Could not list admins; keeping only the signed-in admin.', e); }

  W.toast('Deleting data... keep this page open.');
  const done = [], failed = [];
  for (const name of RESET_COLLECTIONS) {
    try {
      const snap = await getDocs(collection(fs, name));
      const docs = snap.docs.filter(d => !(['users', 'publicProfiles', 'studentPrivate'].includes(name) && keep[d.id]));
      for (let i = 0; i < docs.length; i += 400) {
        const batch = writeBatch(fs);
        docs.slice(i, i + 400).forEach(d => batch.delete(d.ref));
        await batch.commit();
      }
      done.push(name + ' (' + docs.length + ')');
    } catch (e) {
      console.error('Reset failed for ' + name + ':', e);
      failed.push(name);
    }
  }

  // Clear this browser's cached copy too.
  Object.assign(W.db, { users: [], items: [], reqs: [], notes: [], reports: [], done: [] });
  try {
    Object.keys(localStorage).filter(k => /^paliTNHS_(saved|recent)/i.test(k)).forEach(k => localStorage.removeItem(k));
  } catch (e) {}
  W.save();
  W.adminStudentsLoaded = false;
  W.pendingUsers = [];
  W.render();

  console.log('Reset finished. Deleted:', done.join(', '));
  alert(failed.length
    ? 'Reset finished, but these could not be deleted: ' + failed.join(', ') + '.\nPublish the latest firestore.rules in the Firebase console and try again.'
    : 'All data was deleted. Admin accounts were kept.\n\nStudent logins still exist in Firebase Authentication. Delete them in Firebase console > Authentication > Users so those emails can register again.');
};

/* ---------------- Remember the open page and tab across refreshes ---------------- */

const prevRender = W.render;
W.render = function () {
  const result = prevRender.apply(this, arguments);
  if (W.me && W.me.uid) {
    try {
      localStorage.setItem('paliTNHS_nav', JSON.stringify({ uid: W.me.uid, view: W.view, adminTab: W.paliAdminTab, inboxTab: W.paliInboxTab }));
    } catch (e) {}
  }
  return result;
};

// If someone is already signed in when this loads, start listening now.
ensureLive();
if (W.me && W.view === 'admin') W.render();
