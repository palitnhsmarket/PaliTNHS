// Deletes every PaliTNHS account except the admin accounts.
// Removes the Firebase Authentication login AND the account's Firestore docs
// (users, publicProfiles, studentPrivate, wishlists).
//
// Setup (once):
//   1. Firebase console > Project settings > Service accounts > "Generate new private key".
//      Save the file as tools/serviceAccountKey.json. Keep it secret; never upload it to GitHub.
//   2. In the tools folder run:  npm install firebase-admin
//
// Run:
//   node delete-accounts.js          (preview only: lists what would be deleted)
//   node delete-accounts.js --yes    (really deletes)

const admin = require('firebase-admin');
const key = require('./serviceAccountKey.json');

admin.initializeApp({ credential: admin.credential.cert(key) });
const auth = admin.auth();
const db = admin.firestore();

const MAIN_ADMIN_UID = 'S65iNGLklegGI0z8VBxNQSgVg9F3';
const REALLY_DELETE = process.argv.includes('--yes');

async function main() {
  // Admins = the main admin + everyone in the "admins" collection.
  const keep = new Set([MAIN_ADMIN_UID]);
  (await db.collection('admins').get()).forEach(d => keep.add(d.id));
  console.log('Keeping admin accounts:', [...keep].join(', '));

  // Every login in Firebase Authentication.
  const toDelete = [];
  let page;
  do {
    page = await auth.listUsers(1000, page && page.pageToken);
    page.users.forEach(u => { if (!keep.has(u.uid)) toDelete.push(u); });
  } while (page.pageToken);

  // Profiles in Firestore that have no login (left over) are removed too.
  const uids = new Set(toDelete.map(u => u.uid));
  for (const name of ['users', 'publicProfiles', 'studentPrivate', 'wishlists']) {
    (await db.collection(name).get()).forEach(d => { if (!keep.has(d.id)) uids.add(d.id); });
  }

  console.log('\nAccounts to delete: ' + toDelete.length + ' logins, ' + uids.size + ' profiles');
  toDelete.forEach(u => console.log('  - ' + (u.email || '(no email)') + '  ' + u.uid));

  if (!REALLY_DELETE) {
    console.log('\nPreview only. Run again with --yes to delete.');
    return;
  }

  // Delete logins (max 1000 per call).
  const authUids = toDelete.map(u => u.uid);
  for (let i = 0; i < authUids.length; i += 1000) {
    const r = await auth.deleteUsers(authUids.slice(i, i + 1000));
    if (r.failureCount) r.errors.forEach(e => console.error('  Login delete failed:', authUids[i + e.index], e.error.message));
  }

  // Delete their Firestore docs.
  let batch = db.batch(), n = 0;
  for (const uid of uids) {
    for (const name of ['users', 'publicProfiles', 'studentPrivate', 'wishlists']) {
      batch.delete(db.collection(name).doc(uid));
      if (++n % 400 === 0) { await batch.commit(); batch = db.batch(); }
    }
  }
  await batch.commit();

  console.log('\nDone. Deleted ' + authUids.length + ' logins and ' + uids.size + ' profiles. Admin accounts were kept.');
}

main().catch(e => { console.error(e); process.exit(1); });
