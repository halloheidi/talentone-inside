// Selbst gehostete Karriereseiten (karriere.talent-one.de): KO-Markierung aus dem
// Profil, Lebenslauf-Anhang als Top-Level-Feld, Datei-Signaturprüfung beim Upload.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extractContact, evaluateKoKriterium, uploadSignaturPasst } from '../routes/webhooks.js';
import { extractAnhaenge, eigenerBucketPfad } from '../anhaenge.js';

const signed = 'https://x.supabase.co/storage/v1/object/sign/talentone-bewerber-anhaenge/eingang/job/1-cv.pdf?token=abc';

const payload = {
  profile: {
    first_name: { title: 'Vorname', value: 'Max' },
    last_name: { title: 'Nachname', value: 'Muster' },
    email: { title: 'E-Mail', value: 'max@example.com' },
    phone: { title: 'Telefon', value: '0151 1234567' },
    position: { title: 'Position', value: 'Area Sales Manager DX - Deutschland Mitte / Süd' },
    branche: { title: 'Branchenerfahrung', value: 'Nein, mit Split-Klimaanlagen habe ich keine Erfahrung', ko: true },
  },
  Lebenslauf: { url: signed, name: 'Lebenslauf Max.pdf' },
  quelle: 'Karriereseite Clivet',
};

test('KO-Flag aus dem Profil wird an die Antwort durchgereicht', () => {
  const c = extractContact(payload);
  const branche = c.antworten.find(a => a.frage_text === 'Branchenerfahrung');
  assert.equal(branche.ko, true);
  assert.equal(c.antworten.find(a => a.frage_text === 'Position').ko, undefined);
  // Lebenslauf-Feld ist kein Profil-Eintrag → keine "Antwort" mit langer URL
  assert.ok(!c.antworten.some(a => /token=/.test(a.antwort)));
});

test('vorab markierte KO-Antwort setzt ko_kriterium auch ohne Funnel-Fragen', () => {
  const c = extractContact(payload);
  assert.equal(evaluateKoKriterium(c.antworten, null).ko, true);
  const ohneKo = extractContact({ ...payload, profile: { ...payload.profile, branche: { title: 'Branchenerfahrung', value: 'Ja' } } });
  assert.equal(evaluateKoKriterium(ohneKo.antworten, null).ko, false);
});

test('Lebenslauf als Top-Level-Feld wird als Anhang erkannt (mit Originalname)', () => {
  const a = extractAnhaenge(payload);
  assert.equal(a.length, 1);
  assert.equal(a[0].label, 'Lebenslauf');
  assert.equal(a[0].dateiname, 'Lebenslauf Max.pdf');
  assert.equal(a[0].url_original, signed);
});

test('Datei-Signatur muss zur Endung passen', () => {
  const pad = b => Buffer.concat([b, Buffer.alloc(16)]);
  assert.equal(uploadSignaturPasst('pdf', pad(Buffer.from('%PDF-1.7'))), true);
  assert.equal(uploadSignaturPasst('pdf', pad(Buffer.from('<html>'))), false);
  assert.equal(uploadSignaturPasst('docx', pad(Buffer.from([0x50, 0x4b, 0x03, 0x04]))), true);
  assert.equal(uploadSignaturPasst('jpg', pad(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))), true);
  assert.equal(uploadSignaturPasst('png', pad(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))), true);
  assert.equal(uploadSignaturPasst('exe', pad(Buffer.from('MZ'))), false);
  assert.equal(uploadSignaturPasst('pdf', Buffer.from('%PDF')), false); // zu kurz
});

test('Upload-Link aus eigenem Bucket → dauerhafter Pfad (Ersatz, falls Kopieren scheitert)', () => {
  assert.equal(eigenerBucketPfad(signed), 'eingang/job/1-cv.pdf');
  assert.equal(eigenerBucketPfad('https://x.supabase.co/storage/v1/object/sign/anderer-bucket/a.pdf?token=t'), null);
  assert.equal(eigenerBucketPfad('https://onepage.example/files/cv.pdf'), null);
  assert.equal(eigenerBucketPfad('https://x.supabase.co/storage/v1/object/sign/talentone-bewerber-anhaenge/%2E%2E/geheim.pdf?token=t'), null);
  assert.equal(eigenerBucketPfad('kein link'), null);
});
