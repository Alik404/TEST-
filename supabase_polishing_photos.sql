-- متابعة أعمال الجلي، الجزء الثاني: نسبة الانجاز وصور كل نزلة.
-- (Polishing follow-up, part 2: achievement percentage and photos per downspout.)
--
-- Run ONCE in the Supabase SQL Editor of the project the site uses, AFTER
-- supabase_polishing.sql. Safe to re-run: nothing is dropped, data is kept.
-- The photos use the private bucket 'handover-photos' that handover notes
-- already use, so no storage set-up is needed.

begin;

alter table public.sub_units
  add column if not exists polish_percent integer,
  add column if not exists polish_photos  jsonb not null default '[]'::jsonb;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'sub_units_polish_percent_range') then
    alter table public.sub_units
      add constraint sub_units_polish_percent_range
      check (polish_percent is null or polish_percent between 0 and 100);
  end if;
end $$;

commit;

-- Check: both columns should be listed.
select column_name, data_type
from information_schema.columns
where table_schema = 'public' and table_name = 'sub_units'
  and column_name in ('polish_percent', 'polish_photos')
order by column_name;
