-- 134 Eigenes Datum der letzten Zahlungserinnerung. Bisher hing die 5-Tage-Sperre an
-- last_synced_at, das der Rechnungsabgleich alle 15 Minuten neu setzt.
alter table public.talentone_invoices
  add column if not exists reminder_sent_at timestamptz;
