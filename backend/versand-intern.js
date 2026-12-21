// Interner Versand: Mails, die nur an uns selbst gehen, sind Testmails und kein
// Kundenversand. Sie stehen im Verlauf als „Testmail intern", legen keine
// Review-Runde an und zählen im Liegenbleiber-Wächter nicht als Versand.

import { TEAM_MEMBERS } from './team.js';

export const TYP_TESTMAIL = 'testmail_intern';

const INTERNE_DOMAINS = ['nowagwirth.de', 'talent-one.de'];
const TESTKUNDE_ENTHAELT = '(TEST)';

export function empfaengerListe(empfaenger) {
  return String(empfaenger || '').split(/[,;]/)
    .map(s => (/<([^>]+)>/.exec(s)?.[1] ?? s).trim().toLowerCase())
    .filter(Boolean);
}

export function istInterneAdresse(mail) {
  const domain = mail.slice(mail.lastIndexOf('@') + 1);
  return INTERNE_DOMAINS.includes(domain)
    || TEAM_MEMBERS.some(m => m.email.toLowerCase() === mail);
}

// Intern = Testkunde ODER ausschließlich interne Empfänger. Sobald eine echte
// Kundenadresse dabei ist, ist es ein Kundenversand.
export function istInternerVersand(empfaenger, kunde) {
  if ((kunde?.firmenname || '').includes(TESTKUNDE_ENTHAELT)) return true;
  const liste = empfaengerListe(empfaenger);
  return liste.length > 0 && liste.every(istInterneAdresse);
}
