-- Fix the number of downspouts per zone in Supabase:
--   Zone A = 38 (A1 - A38)     was 37
--   Zone B = 37 (B1 - B37)     was 38
--   Zone C = 38 (C1 - C38)     unchanged
-- The total stays 113.
--
-- Run ONCE in the Supabase SQL Editor of the project the site uses.
-- Safe to re-run: when the counts are already right it changes nothing.
-- Everything runs as one unit: if anything fails, nothing is changed.
--
-- What it does:
--   1. B38 is removed ONLY if it is empty (no marble figures, no dates, no
--      polishing entry). If it holds any data the script stops with a message
--      and changes nothing, so no record is ever lost silently.
--   2. A38 is added if missing, as "منجز" like the rest of zone A.
--      Change its status in "سجل النزلات التفصيلي" if it is not finished.
--   3. Serial numbers are set again so the order is A1..A38, B1..B37, C1..C38.
--   4. The cached progress of the downspouts task is refreshed.
--
-- Does not need supabase_polishing.sql to be run first.

begin;

do $$
declare
  b38 public.sub_units%rowtype;
  b38_json jsonb;
  has_auto_id boolean;
  nazalat_task integer;
begin
  -- 1. Remove B38 only when it is empty.
  select * into b38 from public.sub_units where zone = 'Zone B' and code = 'B38' limit 1;
  if found then
    b38_json := to_jsonb(b38);
    if coalesce(b38.white_marked, 0) + coalesce(b38.white_extra, 0) + coalesce(b38.white_applied, 0)
       + coalesce(b38.brown_marked, 0) + coalesce(b38.brown_extra, 0) + coalesce(b38.brown_applied, 0) > 0
       or coalesce(b38.white_date, '') <> '' or coalesce(b38.brown_date, '') <> ''
       or coalesce(b38_json ->> 'polish_daily', '') <> '' or coalesce(b38_json ->> 'polish_notes', '') <> ''
    then
      raise exception 'B38 contains recorded data (marble figures, dates or a polishing entry). Nothing was changed. Move or clear that data first, then run this script again.';
    end if;
    delete from public.sub_units where id = b38.id;
  end if;

  -- 2. Add A38 when missing, in the same task as the other downspouts.
  if not exists (select 1 from public.sub_units where code = 'A38') then
    select task_id into nazalat_task from public.sub_units
    order by (zone = 'Zone A') desc, serial_number limit 1;

    select (column_default is not null or is_identity = 'YES') into has_auto_id
    from information_schema.columns
    where table_schema = 'public' and table_name = 'sub_units' and column_name = 'id';

    if coalesce(has_auto_id, false) then
      insert into public.sub_units (task_id, serial_number, zone, code, status, notes)
      values (nazalat_task, 38, 'Zone A', 'A38', 'منجز', 'مطابق لجرودات الموقع');
    else
      insert into public.sub_units (id, task_id, serial_number, zone, code, status, notes)
      values ((select coalesce(max(id), 0) + 1 from public.sub_units), nazalat_task, 38, 'Zone A', 'A38', 'منجز', 'مطابق لجرودات الموقع');
    end if;
  end if;

  -- 3. Order: A1..A38 = 1..38, B1..B37 = 39..75, C1..C38 = 76..113.
  update public.sub_units
  set serial_number = (case zone when 'Zone A' then 0 when 'Zone B' then 38 else 75 end)
                      + substring(code from 2)::integer
  where zone in ('Zone A', 'Zone B', 'Zone C') and code ~ '^[ABC][0-9]+$';

  -- 4. Refresh the cached progress of the downspouts task, as the app does.
  select task_id into nazalat_task from public.sub_units where code = 'A1' limit 1;
  if nazalat_task is not null then
    update public.tasks t
    set completed_quantity = c.done,
        progress_percent = round(c.done::numeric / nullif(c.total, 0) * 100, 2)
    from (select count(*) filter (where status = 'منجز') as done, count(*) as total
          from public.sub_units where task_id = nazalat_task) c
    where t.id = nazalat_task;
  end if;
end $$;

commit;

-- Check: should show  Zone A | 38,  Zone B | 37,  Zone C | 38  and a total of 113.
select zone, count(*) as downspouts, min(serial_number) as first_serial, max(serial_number) as last_serial
from public.sub_units
group by zone
union all
select 'Total', count(*), min(serial_number), max(serial_number) from public.sub_units
order by 1;
