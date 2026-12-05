create or replace function sgr_private.task_due(recurrence text, schedule jsonb, d date) returns boolean
language plpgsql immutable set search_path = '' as $$
declare anchor date; months integer; weekday integer := extract(dow from d)::int;
begin
  -- New recurring tasks must not produce reminders before their chosen start date.
  -- Older schedules omit starts_on and keep their original behavior.
  if schedule->>'starts_on' is not null and d < (schedule->>'starts_on')::date then return false; end if;
  case recurrence
    when 'weekday' then return weekday between 1 and 5;
    when 'weekly' then return weekday = (schedule->>'weekday')::int;
    when 'monthly_first' then return weekday = (schedule->>'weekday')::int and extract(day from d) <= 7;
    when 'once' then return d = (schedule->>'anchor')::date;
    when 'quarterly' then
      anchor := (schedule->>'anchor')::date;
      if anchor is null or d < anchor then return false; end if;
      months := (extract(year from d)-extract(year from anchor))::int*12 + (extract(month from d)-extract(month from anchor))::int;
      return months % 3 = 0 and extract(day from d) = least(extract(day from anchor), extract(day from (date_trunc('month',d) + interval '1 month - 1 day')));
    else return false;
  end case;
exception when invalid_text_representation or invalid_datetime_format or datetime_field_overflow or numeric_value_out_of_range then
  return false;
end;
$$;

