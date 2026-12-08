begin;

-- Separate time-coded captions; no Storage policy or publication changes.
create table if not exists immerse_ops.trial_timed_captions (
 trial_id uuid primary key references immerse_ops.trials(id) on delete restrict,
 cues jsonb not null check (jsonb_typeof(cues)='array')
);
alter table immerse_ops.trial_timed_captions enable row level security;
revoke all on table immerse_ops.trial_timed_captions from public,anon,authenticated;

-- Admins may stage an editorial scene even when nobody has saved its expression yet.
create or replace function public.immerse_trial_start_manual(phrase text)
returns uuid language plpgsql security definer set search_path='' as $$
declare canonical text; result uuid;
begin
 if auth.uid() is null or not coalesce(public.immerse_is_admin(),false) then raise exception 'Admin required' using errcode='42501'; end if;
 canonical:=lower(btrim(regexp_replace($1,'[[:space:]]+',' ','g')));
 if canonical is null or char_length(canonical) not between 1 and 120 or canonical !~ '[a-z]' or canonical ~ '[[:cntrl:]]' then raise exception 'Invalid expression'; end if;
 insert into immerse_ops.trials(expression) values(canonical)
 on conflict(expression) do nothing returning id into result;
 if result is null then select t.id into result from immerse_ops.trials t where t.expression=canonical; end if;
 return result;
end $$;

create or replace function public.immerse_trial_save_draft_cues(trial_id uuid,draft_cues jsonb,meaning_ja text)
returns void language plpgsql security definer set search_path='' as $$
declare c jsonb; first_a jsonb; first_b jsonb; normalized jsonb:='[]'; prev_end int:=0; lo int; hi int;
begin
 if auth.uid() is null or not coalesce(public.immerse_is_admin(),false) then raise exception 'Admin required' using errcode='42501'; end if;
 perform 1 from immerse_ops.trials t where t.id=$1 for update;
 if not found then raise exception 'Missing trial'; end if;
 if exists(select 1 from immerse_ops.trial_publications p where p.trial_id=$1) then raise exception 'Already published'; end if;
 if jsonb_typeof($2) is distinct from 'array' or octet_length($2::text)>35000 then raise exception 'Invalid cues'; end if;
 if jsonb_array_length($2) not between 2 and 32 or char_length(coalesce($3,''))>200 then raise exception 'Invalid cues'; end if;
 for c in select value from jsonb_array_elements($2) loop
  if jsonb_typeof(c) is distinct from 'object' then raise exception 'Invalid cue'; end if;
  if jsonb_typeof(c->'start_ms') is distinct from 'number' or jsonb_typeof(c->'end_ms') is distinct from 'number'
     or c->>'start_ms' !~ '^[0-9]{1,7}$' or c->>'end_ms' !~ '^[0-9]{1,7}$'
     or coalesce(c->>'speaker','') not in ('A','B')
     or jsonb_typeof(c->'en') is distinct from 'string' or char_length(btrim(c->>'en')) not between 1 and 300
     or jsonb_typeof(c->'ja') is distinct from 'string' or char_length(btrim(c->>'ja')) > 300
  then raise exception 'Invalid cue'; end if;
  lo:=(c->>'start_ms')::int; hi:=(c->>'end_ms')::int;
  if lo<prev_end or hi<=lo or hi>1800000 then raise exception 'Invalid cue time'; end if;
  prev_end:=hi;
  c:=jsonb_build_object('start_ms',lo,'end_ms',hi,'speaker',c->>'speaker','en',btrim(c->>'en'),'ja',btrim(c->>'ja'));
  normalized:=normalized||jsonb_build_array(c);
  if first_a is null and c->>'speaker'='A' then first_a:=c;
  elsif first_b is null and c->>'speaker'='B' then first_b:=c; end if;
 end loop;
 if first_a is null or first_b is null then raise exception 'Both speakers required'; end if;
 insert into immerse_ops.trial_timed_captions(trial_id,cues) values($1,normalized)
 on conflict on constraint trial_timed_captions_pkey do update set cues=excluded.cues;
 -- Keep old clients working and preserve existing publish prerequisites.
 insert into immerse_ops.trial_captions(trial_id,line_a,line_b,ja_a,ja_b,meaning)
 values($1,first_a->>'en',first_b->>'en',first_a->>'ja',first_b->>'ja',btrim(coalesce($3,'')))
 on conflict on constraint trial_captions_pkey do update set line_a=excluded.line_a,line_b=excluded.line_b,
  ja_a=excluded.ja_a,ja_b=excluded.ja_b,meaning=excluded.meaning;
 -- Changing captions invalidates any prior approval; no path here can approve.
 update immerse_ops.trials t set review_state='要修正' where t.id=$1 and t.review_state='試写OK';
end $$;

create or replace function public.immerse_trial_release_list_v2()
returns table(id uuid,expression text,review_state text,line_a text,line_b text,ja_a text,ja_b text,meaning text,published boolean,cues jsonb)
language sql stable security definer set search_path='' as $$
 select r.*,c.cues from public.immerse_trial_release_list() r left join immerse_ops.trial_timed_captions c on c.trial_id=r.id
$$;

create or replace function public.immerse_published_feed_v2()
returns table(scene_id integer,expression text,media_path text,line_a text,line_b text,ja_a text,ja_b text,meaning text,cues jsonb)
language sql stable security definer set search_path='' as $$
 select r.*,c.cues from public.immerse_published_feed() r
 join immerse_ops.trial_publications p on p.scene_id=r.scene_id
 left join immerse_ops.trial_timed_captions c on c.trial_id=p.trial_id
 order by p.published_at desc,p.scene_id desc
$$;

revoke all on function public.immerse_trial_start_manual(text),public.immerse_trial_save_draft_cues(uuid,jsonb,text),
 public.immerse_trial_release_list_v2(),public.immerse_published_feed_v2() from public,anon;
grant execute on function public.immerse_trial_start_manual(text),public.immerse_trial_save_draft_cues(uuid,jsonb,text),
 public.immerse_trial_release_list_v2(),public.immerse_published_feed_v2() to authenticated;

notify pgrst,'reload schema';
commit;
