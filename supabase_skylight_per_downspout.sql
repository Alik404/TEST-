-- السكاي لايت لكل نزلة (skylight pieces per downspout), shown with the
-- triangle-head replacement share and the scattered application in the
-- per-downspout table of the marble distribution screen.
--
-- Safe to re-run: nothing is dropped and existing data is kept.

begin;

alter table public.sub_units
  add column if not exists skylight_white integer not null default 0,
  add column if not exists skylight_brown integer not null default 0;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'sub_units_skylight_non_negative') then
    alter table public.sub_units
      add constraint sub_units_skylight_non_negative check (skylight_white >= 0 and skylight_brown >= 0);
  end if;
end $$;

-- "تطبيك النزلات" in the marble distribution is the scattered application.
update public.marble_distribution set task_name = 'تطبيق المتفرقات' where task_name = 'تطبيك النزلات';

commit;
