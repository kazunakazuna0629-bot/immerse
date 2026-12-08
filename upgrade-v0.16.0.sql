begin;

-- Existing trial media stays in its private bucket. Publication grants access
-- only to the exact MP4 chosen by an Immerse admin.
do $$
begin
 if not exists(select 1 from storage.buckets b where b.id='immerse-trials' and not b.public) then
  raise exception 'Immerse v0.15.0 and a private immerse-trials bucket are required';
 end if;
end $$;

create table if not exists immerse_ops.trial_captions (
 trial_id uuid primary key references immerse_ops.trials(id) on delete restrict,
 line_a text not null check(char_length(btrim(line_a)) between 1 and 300),
 line_b text not null check(char_length(btrim(line_b)) between 1 and 300),
 ja_a text not null default '' check(char_length(ja_a)<=300),
 ja_b text not null default '' check(char_length(ja_b)<=300),
 meaning text not null default '' check(char_length(meaning)<=200)
);
alter table immerse_ops.trial_captions enable row level security;
revoke all on table immerse_ops.trial_captions from public,anon,authenticated;

create table if not exists immerse_ops.trial_publications (
 trial_id uuid primary key references immerse_ops.trial_captions(trial_id) on delete restrict,
 scene_id integer generated always as identity (start with 1000 maxvalue 1000000) unique not null,
 published_at timestamptz not null default now()
);
alter table immerse_ops.trial_publications enable row level security;
revoke all on table immerse_ops.trial_publications from public,anon,authenticated;

-- Prefill the known script. This does not approve or publish this trial.
insert into immerse_ops.trial_captions(trial_id,line_a,line_b,ja_a,ja_b,meaning)
select t.id, 'Are they still playing music upstairs?', 'Yeah. I can''t put up with this noise anymore.',
 'まだ上の階で音楽を流してるの？','うん。もうこの騒音には我慢できないよ。','我慢する・耐える'
from immerse_ops.trials t where t.expression='put up with'
on conflict(trial_id) do nothing;

create or replace function public.immerse_trial_release_list()
returns table(id uuid,expression text,review_state text,line_a text,line_b text,ja_a text,ja_b text,meaning text,published boolean)
language plpgsql stable security definer set search_path='' as $$
begin
 if not coalesce(public.immerse_is_admin(),false) or auth.uid() is null then raise exception 'Admin required' using errcode='42501'; end if;
 return query select t.id,t.expression,t.review_state,c.line_a,c.line_b,c.ja_a,c.ja_b,c.meaning,p.trial_id is not null
 from immerse_ops.trials t left join immerse_ops.trial_captions c on c.trial_id=t.id
 left join immerse_ops.trial_publications p on p.trial_id=t.id order by t.created_at desc;
end $$;

create or replace function public.immerse_trial_approve_with_captions(trial_id uuid,a_en text,b_en text,a_ja text,b_ja text,meaning_ja text)
returns void language plpgsql security definer set search_path='' as $$
begin
 if not coalesce(public.immerse_is_admin(),false) or auth.uid() is null then raise exception 'Admin required' using errcode='42501'; end if;
 perform 1 from immerse_ops.trials t where t.id=$1 for update;
 if not found then raise exception 'Missing trial'; end if;
 if exists(select 1 from immerse_ops.trial_publications p where p.trial_id=$1) then raise exception 'Already published'; end if;
 perform public.immerse_trial_review($1,'試写OK');
 insert into immerse_ops.trial_captions(trial_id,line_a,line_b,ja_a,ja_b,meaning)
 values($1,btrim($2),btrim($3),btrim(coalesce($4,'')),btrim(coalesce($5,'')),btrim(coalesce($6,'')))
 on conflict on constraint trial_captions_pkey do update set line_a=excluded.line_a,line_b=excluded.line_b,
 ja_a=excluded.ja_a,ja_b=excluded.ja_b,meaning=excluded.meaning;
end $$;

create or replace function public.immerse_trial_publish(trial_id uuid)
returns void language plpgsql security definer set search_path='' as $$
declare verdict text;
begin
 if not coalesce(public.immerse_is_admin(),false) or auth.uid() is null then raise exception 'Admin required' using errcode='42501'; end if;
 select t.review_state into verdict from immerse_ops.trials t where t.id=$1 for update;
 if verdict is distinct from '試写OK' then raise exception 'Trial must be approved first'; end if;
 if exists(select 1 from immerse_ops.trial_publications p where p.trial_id=$1) then return; end if;
 if not exists(select 1 from immerse_ops.trial_captions c where c.trial_id=$1) then raise exception 'Speaker captions required'; end if;
 if not exists(select 1 from storage.objects o where o.bucket_id='immerse-trials' and o.name=$1::text||'.mp4') then raise exception 'Missing video'; end if;
 if not exists(select 1 from storage.buckets b where b.id='immerse-trials' and not b.public) then raise exception 'Private bucket required'; end if;
 insert into immerse_ops.trial_publications(trial_id) values($1) on conflict on constraint trial_publications_pkey do nothing;
end $$;

-- Keep an older admin tab from changing a published trial back to a draft.
create or replace function immerse_ops.prevent_published_review_change()
returns trigger language plpgsql security definer set search_path='' as $$
begin
 if new.review_state is distinct from old.review_state and exists(
  select 1 from immerse_ops.trial_publications p where p.trial_id=old.id
 ) then raise exception 'Already published'; end if;
 return new;
end $$;
drop trigger if exists immerse_published_review_guard on immerse_ops.trials;
create trigger immerse_published_review_guard before update of review_state on immerse_ops.trials
for each row execute function immerse_ops.prevent_published_review_change();

create or replace function public.immerse_published_feed()
returns table(scene_id integer,expression text,media_path text,line_a text,line_b text,ja_a text,ja_b text,meaning text)
language sql stable security definer set search_path='' as $$
 select p.scene_id,t.expression,p.trial_id::text||'.mp4',c.line_a,c.line_b,c.ja_a,c.ja_b,c.meaning
 from immerse_ops.trial_publications p join immerse_ops.trials t on t.id=p.trial_id
 join immerse_ops.trial_captions c on c.trial_id=p.trial_id
 where auth.uid() is not null order by p.published_at desc,p.scene_id desc
$$;

create or replace function public.immerse_is_published_trial_path(object_name text)
returns boolean language sql stable security definer set search_path='' as $$
 select auth.uid() is not null and exists(
  select 1 from immerse_ops.trial_publications p
  where p.trial_id=case when object_name ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.mp4$'
   then left(object_name,36)::uuid else null end
 )
$$;

revoke all on function public.immerse_trial_release_list(),public.immerse_trial_approve_with_captions(uuid,text,text,text,text,text),
 public.immerse_trial_publish(uuid), public.immerse_published_feed(), public.immerse_is_published_trial_path(text)
 from public,anon;
grant execute on function public.immerse_trial_release_list(),public.immerse_trial_approve_with_captions(uuid,text,text,text,text,text),
 public.immerse_trial_publish(uuid), public.immerse_published_feed(), public.immerse_is_published_trial_path(text)
 to authenticated;

-- Do not loosen other Storage buckets or the existing anonymous deny rule.
drop policy if exists immerse_trials_read_guard on storage.objects;
create policy immerse_trials_read_guard on storage.objects as restrictive for select to authenticated
 using (bucket_id<>'immerse-trials' or (select public.immerse_is_admin()) or public.immerse_is_published_trial_path(name));
drop policy if exists immerse_trials_published_read on storage.objects;
create policy immerse_trials_published_read on storage.objects for select to authenticated
 using (bucket_id='immerse-trials' and public.immerse_is_published_trial_path(name));
commit;
