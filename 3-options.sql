-- À exécuter UNE fois dans Supabase > SQL Editor
alter table games add head int not null default 0, add reveal int not null default 0, add shrink boolean not null default false, add snap_at timestamptz;
alter table messages add team text;
create table shots(game_id uuid references games on delete cascade, uid uuid, lat float8, lng float8, at timestamptz, primary key(game_id,uid));
alter table shots enable row level security;

create function elapsed(x games) returns float8 language sql stable as
$$ select x.duration-extract(epoch from x.ends_at-case when x.status='paused' then x.paused_at else now() end)::float8 $$;

create or replace function inside(x games,a float8,b float8) returns boolean language plpgsql stable as $$
declare f float8:=1;
begin
 if x.shrink and x.status='playing' then
  if elapsed(x)>=x.duration*0.75 then f:=0.5625; elsif elapsed(x)>=x.duration*0.5 then f:=0.75; end if;
 end if;
 if x.shape='cercle' then return dist(a,b,x.lat,x.lng)<=x.radius*f; end if;
 return dist(x.lat,x.lng,a,x.lng)<=x.h2*f and dist(x.lat,x.lng,x.lat,b)<=x.radius*f;
end $$;

create function options(g uuid,p_head int,p_reveal int,p_shrink boolean) returns void language plpgsql security definer set search_path=public as $$
begin
 if p_head not in(0,60,120,180,300) or p_reveal not in(0,30,60,120,300) then raise exception 'Réglage invalide'; end if;
 update games set head=p_head,reveal=p_reveal,shrink=p_shrink where id=g and host=auth.uid() and status='lobby';
 if not found then raise exception 'Réservé à l''hôte, avant le départ'; end if;
end $$;

create function send2(g uuid,p text,p_team boolean) returns void language plpgsql security definer set search_path=public as $$
begin
 perform send(g,p);
 if p_team then update messages set team=(select role from players where game_id=g and uid=auth.uid())
  where id=(select max(id) from messages where game_id=g and uid=auth.uid()); end if;
end $$;

alter function extra(uuid) rename to extra_base;
create function extra(g uuid) returns jsonb language plpgsql security definer set search_path=public as $$
declare r jsonb; x games; me players; early boolean; v jsonb;
begin
 r:=extra_base(g);
 select * into x from games where id=g;
 select * into me from players where game_id=g and uid=auth.uid();
 early:=x.status='playing' and elapsed(x)<x.head;
 if x.status='playing' and me.role='chasseur' and (early or x.reveal>0) then
  if not early then
   update games set snap_at=now() where id=g and (snap_at is null or snap_at<x.started_at or now()-snap_at>=make_interval(secs=>x.reveal));
   if found then
    delete from shots where game_id=g;
    insert into shots select o.game_id,o.uid,o.lat,o.lng,o.at from positions o join players p using(game_id,uid) where o.game_id=g and p.role='fugitif';
   end if;
  end if;
  select coalesce(jsonb_agg(e),'[]') into v from jsonb_array_elements(case when jsonb_typeof(r->'pos')='array' then r->'pos' else '[]' end) e where e->>'r'='chasseur';
  if not early then
   v:=v||coalesce((select jsonb_agg(jsonb_build_object('n',p.name,'r',p.role,'u',p.uid,'lat',s.lat,'lng',s.lng,'age',round(extract(epoch from now()-s.at))))
     from shots s join players p using(game_id,uid) where s.game_id=g and p.role='fugitif' and p.caught_at is null and not p.gone),'[]');
  end if;
  r:=jsonb_set(r,'{pos}',v);
 end if;
 return jsonb_set(r,'{chat}',coalesce((select jsonb_agg(q order by q.at) from (select p.name,m.body,m.at,m.team from messages m join players p using(game_id,uid)
   where m.game_id=g and (m.team is null or m.team=me.role) order by m.at desc limit 50) q),'[]'));
end $$;

alter function state(uuid) rename to state_base;
create function state(g uuid) returns jsonb language plpgsql security definer set search_path=public as $$
declare r jsonb; x games;
begin
 r:=state_base(g);
 select * into x from games where id=g;
 if r->'me'->>'role'='chasseur' and (x.reveal>0 or (x.status='playing' and elapsed(x)<x.head)) then r:=jsonb_set(r,'{near}','null'); end if;
 return r;
end $$;

create function drop_shots() returns trigger language plpgsql security definer set search_path=public as $$
begin if new.status<>'playing' and old.status<>new.status then delete from shots where game_id=new.id; end if; return new; end $$;
create trigger drop_shots after update on games for each row execute function drop_shots();

create function delete_me() returns void language plpgsql security definer set search_path=public as $$
declare k record; me uuid:=auth.uid();
begin
 if me is null then raise exception 'Connexion requise'; end if;
 for k in select game_id from players where uid=me and not gone loop perform leave_game(k.game_id); end loop;
 update players set name='Compte supprimé' where uid=me;
 delete from messages where uid=me; delete from reports where uid=me or target=me;
 delete from results where uid=me; delete from shots where uid=me; delete from profiles where uid=me;
 delete from auth.users where id=me;
end $$;

revoke execute on function extra_base(uuid), state_base(uuid), drop_shots() from public, anon, authenticated;
grant execute on function extra, state, options, send2, delete_me to authenticated;
