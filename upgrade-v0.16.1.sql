begin;
-- JPEGs are stored separately from private trial media and are only available
-- via the authenticated/publication-gated thumbnail RPC.
create table if not exists immerse_ops.trial_thumbnails(
 trial_id uuid primary key references immerse_ops.trial_publications(trial_id) on delete cascade,
 thumb_jpeg text not null check(
    char_length(thumb_jpeg) between 128 and 65536 and char_length(thumb_jpeg)%4=0
    and thumb_jpeg ~ '^/9j/[A-Za-z0-9+/]+={0,2}$'
 )
);
alter table immerse_ops.trial_thumbnails enable row level security;
revoke all on table immerse_ops.trial_thumbnails from public,anon,authenticated;

create or replace function public.immerse_trial_publish_with_thumbnail(trial_id uuid,thumb_jpeg text)
returns void language plpgsql security definer set search_path='' as $$
begin
 if auth.uid() is null or not coalesce(public.immerse_is_admin(),false) then
  raise exception 'Admin required' using errcode='42501';
 end if;
 -- Both writes occur in the same transaction: an invalid thumbnail rolls back publication.
 perform public.immerse_trial_publish($1);
 insert into immerse_ops.trial_thumbnails(trial_id,thumb_jpeg) values($1,$2)
 on conflict on constraint trial_thumbnails_pkey do nothing;
end $$;

create or replace function public.immerse_collection_thumbnail(requested_scene_id integer)
returns text language sql stable security definer set search_path='' as $$
 select s.thumb_jpeg from immerse_ops.trial_publications p
 join immerse_ops.trial_thumbnails s on s.trial_id=p.trial_id
 where auth.uid() is not null and p.scene_id=requested_scene_id
$$;
revoke all on function public.immerse_trial_publish_with_thumbnail(uuid,text),public.immerse_collection_thumbnail(integer) from public,anon;
grant execute on function public.immerse_trial_publish_with_thumbnail(uuid,text),public.immerse_collection_thumbnail(integer) to authenticated;

notify pgrst,'reload schema';
commit;
