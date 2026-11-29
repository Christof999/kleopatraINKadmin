// Einmalige Migration: Originale ohne Wasserzeichen aus dem öffentlichen Ordner
// gallery/orig_* nach originals/ (nur Admins lesbar) verschieben und die öffentliche
// Download-URL (originalSrc) aus den Galerie-Einträgen entfernen.
//
// Idempotent: bereits migrierte Einträge/Dateien werden übersprungen.
//   GOOGLE_APPLICATION_CREDENTIALS=/pfad/service-account.json npm run migrate:originals
//   (--dry-run zeigt nur an, was passieren würde)
import { applicationDefault, initializeApp } from 'firebase-admin/app';
import { FieldValue, getFirestore } from 'firebase-admin/firestore';
import { getStorage } from 'firebase-admin/storage';

const PROJECT_ID = 'kleopatraink-a4dc1';
const BUCKET = `${PROJECT_ID}.firebasestorage.app`;
const dryRun = process.argv.includes('--dry-run');

initializeApp({ credential: applicationDefault(), projectId: PROJECT_ID, storageBucket: BUCKET });
const db = getFirestore();
const bucket = getStorage().bucket();

// gallery/orig_123.jpg → originals/123.jpg
const targetPath = (sourcePath) => `originals/${sourcePath.slice('gallery/orig_'.length)}`;

function pathFromDownloadUrl(url) {
  const m = /\/o\/([^?]+)/.exec(url || '');
  return m ? decodeURIComponent(m[1]) : null;
}

async function moveFile(sourcePath) {
  const dest = targetPath(sourcePath);
  const [srcExists] = await bucket.file(sourcePath).exists();
  const [destExists] = await bucket.file(dest).exists();
  if (dryRun) return dest;
  if (srcExists && !destExists) {
    await bucket.file(sourcePath).copy(bucket.file(dest));
    // Download-Token der Quelle nicht übernehmen – alte (öffentlich bekannte) Links sterben mit der Quelle.
    await bucket.file(dest).setMetadata({ metadata: { firebaseStorageDownloadTokens: null } });
  }
  if (srcExists) await bucket.file(sourcePath).delete();
  return dest;
}

const moved = new Set();
const snap = await db.collection('gallery').get();
let docs = 0;
for (const d of snap.docs) {
  const { originalSrc } = d.data();
  if (!originalSrc) continue;
  const sourcePath = pathFromDownloadUrl(originalSrc);
  const update = { originalSrc: FieldValue.delete() };
  if (sourcePath?.startsWith('gallery/orig_')) {
    update.originalPath = await moveFile(sourcePath);
    moved.add(sourcePath);
  }
  console.log(`${dryRun ? '[dry] ' : ''}gallery/${d.id}: ${sourcePath} → ${update.originalPath ?? '(nur URL entfernt)'}`);
  if (!dryRun) await d.ref.update(update);
  docs += 1;
}

// Verwaiste Originale ohne Galerie-Eintrag ebenfalls aus dem öffentlichen Ordner holen.
const [files] = await bucket.getFiles({ prefix: 'gallery/orig_' });
let orphans = 0;
for (const f of files) {
  if (moved.has(f.name)) continue;
  console.log(`${dryRun ? '[dry] ' : ''}verwaist: ${f.name} → ${await moveFile(f.name)}`);
  orphans += 1;
}
console.log(`Fertig: ${docs} Einträge, ${orphans} verwaiste Dateien${dryRun ? ' (dry run)' : ''}.`);
