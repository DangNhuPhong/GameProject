-- Run in the Supabase SQL Editor after google_sign_in.sql.
begin;

create or replace function public.set_google_ingame_name(p_username text) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_user_id uuid := auth.uid();
  v_username text := btrim(p_username);
  v_provider text;
  v_name_set boolean;
begin
  -- Serialize setup attempts for the same account across tabs and devices.
  select raw_app_meta_data ->> 'provider',
         raw_app_meta_data -> 'ingame_name_set' = 'true'::jsonb
    into v_provider, v_name_set
    from auth.users
    where id = v_user_id
    for update;

  if v_provider is distinct from 'google' then
    raise exception 'Sign in with Google to set your in-game name.';
  end if;

  if v_name_set then
    return;
  end if;

  if v_username is null or char_length(v_username) not between 2 and 20
     or v_username ~ '[[:cntrl:]]' then
    raise exception 'Enter a name with 2–20 characters.';
  end if;

  insert into public.profiles (id, username)
  values (v_user_id, v_username)
  on conflict (id) do update set username = excluded.username;

  update auth.users
    set raw_user_meta_data = coalesce(raw_user_meta_data, '{}'::jsonb)
      || jsonb_build_object('username', v_username),
      raw_app_meta_data = raw_app_meta_data || jsonb_build_object('ingame_name_set', true)
    where id = v_user_id;
end;
$$;

revoke all on function public.set_google_ingame_name(text) from public, anon;
grant execute on function public.set_google_ingame_name(text) to authenticated;

commit;
