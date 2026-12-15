create or replace function public.set_community_event_interest(
  p_event_id uuid, p_installation_id uuid, p_interested boolean
)
returns table (interested boolean, count integer, growth integer)
language plpgsql
security invoker
set search_path = ''
as $$
declare
  total integer;
  recent integer;
begin
  -- Serialize votes on the same event before reading or writing its counters.
  perform 1 from public.community_events e
  where e.id = p_event_id and e.status = 'published'
    and coalesce(e.ends_at, e.starts_at) >= now()
  for no key update;
  if not found then return; end if;

  if p_interested then
    insert into public.community_event_interests (event_id, installation_id)
    values (p_event_id, p_installation_id)
    on conflict (event_id, installation_id) do nothing;
  else
    delete from public.community_event_interests i
    where i.event_id = p_event_id and i.installation_id = p_installation_id;
  end if;

  select count(*)::integer, count(*) filter (where i.created_at >= now() - interval '24 hours')::integer
    into total, recent
  from public.community_event_interests i
  where i.event_id = p_event_id;

  update public.community_events e set interest_count = total, interest_last_24h = recent
  where e.id = p_event_id and (e.interest_count, e.interest_last_24h) is distinct from (total, recent);
  return query select p_interested, total, recent;
end;
$$;

revoke all on function public.set_community_event_interest(uuid, uuid, boolean) from public, anon, authenticated;
grant execute on function public.set_community_event_interest(uuid, uuid, boolean) to service_role;
