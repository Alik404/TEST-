-- متابعة أعمال الجلي (polishing follow-up): three fields per downspout in the
-- existing sub_units table: daily achievement, notes, and the last update.
--
-- Run ONCE in the Supabase SQL Editor of the project the site uses.
-- Safe to re-run: nothing is dropped and existing data is kept.
-- The audit trigger already on sub_units records every change to these fields.

begin;

alter table public.sub_units
  add column if not exists polish_daily      text not null default '',
  add column if not exists polish_notes      text not null default '',
  add column if not exists polish_updated_at timestamptz,
  add column if not exists polish_updated_by text;

commit;

-- Check: the four columns should be listed.
select column_name, data_type
from information_schema.columns
where table_schema = 'public' and table_name = 'sub_units' and column_name like 'polish\_%'
order by column_name;
