-- Reminders on Telegram (Raj, Dec 2026). Run once in Supabase > SQL Editor. Safe to run again.
-- Every minute the database looks for a diary reminder that is due. Only when there is one, it calls the telegram function, which sends it to the linked chat.
create extension if not exists pg_cron;
create extension if not exists pg_net;

select cron.unschedule(jobid) from cron.job where jobname = 'firstbox-reminders';
select cron.schedule('firstbox-reminders', '* * * * *', $$
  select net.http_post(
    url := 'https://zxphitjhwssycbrokbrs.supabase.co/functions/v1/telegram',
    headers := '{"Content-Type": "application/json"}'::jsonb,
    body := '{"action": "tick"}'::jsonb)
  where exists (
    select 1 from public.docs
    where col = 'diary' and data->>'remind' is not null and data->>'reminded' is null and data->>'done' is null
      and data->>'remind' <= to_char(now() at time zone 'Asia/Kolkata', 'YYYY-MM-DD"T"HH24:MI'))
$$);

-- One call now, so the app knows that reminders are switched on.
select net.http_post(
  url := 'https://zxphitjhwssycbrokbrs.supabase.co/functions/v1/telegram',
  headers := '{"Content-Type": "application/json"}'::jsonb,
  body := '{"action": "tick"}'::jsonb);
