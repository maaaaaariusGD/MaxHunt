-- MANHUNT : à exécuter une fois dans Supabase > SQL Editor
create table games(id uuid primary key default gen_random_uuid(), code text unique not null, host uuid not null,
 mode text not null check(mode in('classique','infection','survivant')), status text not null default 'lobby',
 duration int not null check(duration between 60 and 10800), max_players int not null check(max_players between 2 and 30),
 lat float8 not null, lng float8 not null, radius int not null check(radius between 50 and 3000),
 started_at timestamptz, ends_at timestamptz, paused_at timestamptz, ended_at timestamptz, winner text);
create table players(game_id uuid references games on delete cascade, uid uuid, name text not null,
 role text not null default 'fugitif', start_role text, caught_at timestamptz, captures int not null default 0,
 gone boolean not null default false, out_zone boolean not null default false, primary key(game_id,uid));
create table positions(game_id uuid, uid uuid, lat float8, lng float8, at timestamptz default now(),
 primary key(game_id,uid), foreign key(game_id,uid) references players on delete cascade);
create table captures(id bigserial primary key, game_id uuid references games on delete cascade,
 hunter uuid, target uuid, status text default 'attente', at timestamptz default now());
-- Aucune règle de lecture : les tables sont inaccessibles, tout passe par les fonctions.
alter table games enable row level security; alter table players enable row level security;
alter table positions enable row level security; alter table captures enable row level security;

create function dist(a float8,b float8,c float8,d float8) returns float8 language sql immutable as
$$ select 12742000*asin(sqrt(least(1, power(sin(radians(c-a)/2),2)+cos(radians(a))*cos(radians(c))*power(sin(radians(d-b)/2),2)))) $$;

create function member(g uuid) returns void language plpgsql security definer set search_path=public as $$
begin if not exists(select 1 from players where game_id=g and uid=auth.uid() and not gone) then raise exception 'Accès refusé'; end if; end $$;

create function check_end(g uuid) returns void language plpgsql security definer set search_path=public as $$
declare x games; w text;
begin
 select * into x from games where id=g for update;
 if x.status not in('playing','paused') then return; end if;
 if not exists(select 1 from players where game_id=g and role='chasseur' and not gone) then w:='fugitifs';
 elsif not exists(select 1 from players where game_id=g and role='fugitif' and caught_at is null and not gone) then w:='chasseurs';
 elsif x.status='playing' and now()>=x.ends_at then w:='fugitifs';
 else return; end if;
 update games set status='ended', winner=w, ended_at=least(now(),coalesce(x.ends_at,now())) where id=g;
 delete from positions where game_id=g;
end $$;

create function create_game(p_name text,p_mode text,p_minutes int,p_max int,p_lat float8,p_lng float8,p_radius int)
returns uuid language plpgsql security definer set search_path=public as $$
declare g uuid;
begin
 if auth.uid() is null then raise exception 'Connexion requise'; end if;
 delete from positions where at < now()-interval '1 hour';
 insert into games(code,host,mode,duration,max_players,lat,lng,radius)
 values(upper(substr(replace(gen_random_uuid()::text,'-',''),1,8)),auth.uid(),p_mode,p_minutes*60,p_max,p_lat,p_lng,p_radius) returning id into g;
 insert into players(game_id,uid,name) values(g,auth.uid(),left(p_name,20));
 return g;
end $$;

create function join_game(p_code text,p_name text) returns uuid language plpgsql security definer set search_path=public as $$
declare x games;
begin
 if auth.uid() is null then raise exception 'Connexion requise'; end if;
 select * into x from games where code=upper(trim(p_code)) for update;
 if x.id is null then raise exception 'Code inconnu'; end if;
 if exists(select 1 from players where game_id=x.id and uid=auth.uid()) then
  update players set gone=false where game_id=x.id and uid=auth.uid(); return x.id; end if;
 if x.status<>'lobby' then raise exception 'Partie déjà lancée'; end if;
 if (select count(*) from players where game_id=x.id and not gone)>=x.max_players then raise exception 'Partie complète'; end if;
 insert into players(game_id,uid,name) values(x.id,auth.uid(),left(p_name,20));
 return x.id;
end $$;

create function set_role(g uuid,p_uid uuid,p_role text) returns void language plpgsql security definer set search_path=public as $$
begin
 if p_role not in('chasseur','fugitif') or not exists(select 1 from games where id=g and host=auth.uid() and status='lobby') then raise exception 'Réservé à l''hôte'; end if;
 update players set role=p_role where game_id=g and uid=p_uid;
end $$;

create function start_game(g uuid,p_random boolean,p_hunters int) returns void language plpgsql security definer set search_path=public as $$
declare n int;
begin
 perform 1 from games where id=g and host=auth.uid() and status='lobby' for update;
 if not found then raise exception 'Réservé à l''hôte'; end if;
 select count(*) into n from players where game_id=g and not gone;
 if p_random then
  if p_hunters<1 or p_hunters>=n then raise exception 'Il faut au moins 1 chasseur et 1 fugitif'; end if;
  update players set role='fugitif' where game_id=g;
  update players set role='chasseur' where game_id=g and uid in(select uid from players where game_id=g and not gone order by random() limit p_hunters);
 end if;
 if (select count(distinct role) from players where game_id=g and not gone)<2 then raise exception 'Il faut au moins 1 chasseur et 1 fugitif'; end if;
 update players set start_role=role, caught_at=null, captures=0 where game_id=g;
 update games set status='playing', started_at=now(), ends_at=now()+duration*interval '1 second' where id=g;
end $$;

create function pause_game(g uuid) returns void language plpgsql security definer set search_path=public as $$
declare x games;
begin
 perform member(g);
 select * into x from games where id=g for update;
 if x.status='playing' then
  update games set status='paused', paused_at=now() where id=g; delete from positions where game_id=g;
 elsif x.status='paused' then
  if x.host<>auth.uid() then raise exception 'Seul l''hôte peut reprendre'; end if;
  update games set status='playing', ends_at=ends_at+(now()-paused_at) where id=g;
 end if;
end $$;

create function leave_game(g uuid) returns void language plpgsql security definer set search_path=public as $$
begin
 perform member(g);
 delete from positions where game_id=g and uid=auth.uid();
 update players set gone=true where game_id=g and uid=auth.uid();
 update games set host=coalesce((select uid from players where game_id=g and not gone limit 1),host) where id=g and host=auth.uid();
 perform check_end(g);
end $$;

create function ping(g uuid,p_lat float8,p_lng float8) returns void language plpgsql security definer set search_path=public as $$
begin
 perform member(g);
 if not exists(select 1 from games x join players p on p.game_id=x.id and p.uid=auth.uid()
   where x.id=g and x.status='playing' and (p.role='chasseur' or p.caught_at is null)) then return; end if;
 insert into positions values(g,auth.uid(),p_lat,p_lng,now()) on conflict(game_id,uid) do update set lat=excluded.lat,lng=excluded.lng,at=now();
 update players set out_zone=(select dist(p_lat,p_lng,lat,lng)>radius from games where id=g) where game_id=g and uid=auth.uid();
end $$;

-- La vérification de proximité (20 m, positions de moins de 20 s) se fait ici, côté serveur.
create function propose_capture(g uuid) returns void language plpgsql security definer set search_path=public as $$
declare t uuid;
begin
 perform member(g);
 if not exists(select 1 from players p join games x on x.id=p.game_id where x.id=g and x.status='playing' and p.uid=auth.uid() and p.role='chasseur') then raise exception 'Impossible'; end if;
 delete from captures where game_id=g and status='attente' and at<now()-interval '30 seconds';
 select f.uid into t from positions me join positions o on o.game_id=g and o.uid<>me.uid
  join players f on f.game_id=g and f.uid=o.uid and f.role='fugitif' and f.caught_at is null and not f.gone
  where me.game_id=g and me.uid=auth.uid() and me.at>now()-interval '20 seconds' and o.at>now()-interval '20 seconds'
  and dist(me.lat,me.lng,o.lat,o.lng)<=20 and not exists(select 1 from captures c where c.game_id=g and c.target=f.uid and c.status='attente')
  order by dist(me.lat,me.lng,o.lat,o.lng) limit 1;
 if t is null then raise exception 'Aucun fugitif à moins de 20 m'; end if;
 insert into captures(game_id,hunter,target) values(g,auth.uid(),t);
end $$;

create function answer_capture(c bigint,ok boolean) returns void language plpgsql security definer set search_path=public as $$
declare k captures; m text;
begin
 select * into k from captures where id=c and target=auth.uid() and status='attente' and at>now()-interval '30 seconds' for update;
 if k.id is null then raise exception 'Demande expirée'; end if;
 perform member(k.game_id);
 select mode into m from games where id=k.game_id and status='playing';
 if m is null then raise exception 'Partie non active'; end if;
 update captures set status=case when ok then 'ok' else 'refus' end where id=c;
 if ok then
  update players set caught_at=now(), role=case when m='infection' then 'chasseur' else role end where game_id=k.game_id and uid=k.target;
  update players set captures=captures+1 where game_id=k.game_id and uid=k.hunter;
  delete from positions where game_id=k.game_id and uid=k.target;
  perform check_end(k.game_id);
 end if;
end $$;

-- Ne renvoie JAMAIS de coordonnées d'un autre joueur, seulement une tranche de distance.
create function state(g uuid) returns jsonb language plpgsql security definer set search_path=public as $$
declare x games; me players; d float8;
begin
 perform member(g); perform check_end(g);
 select * into x from games where id=g;
 select * into me from players where game_id=g and uid=auth.uid();
 select min(dist(a.lat,a.lng,b.lat,b.lng)) into d from positions a
  join positions b on b.game_id=g and b.uid<>a.uid and b.at>now()-interval '20 seconds'
  join players p on p.game_id=g and p.uid=b.uid and p.role<>me.role and not p.gone and (p.role='chasseur' or p.caught_at is null)
  where a.game_id=g and a.uid=me.uid and (me.role='chasseur' or me.caught_at is null);
 return jsonb_build_object('game',to_jsonb(x),'me',to_jsonb(me),
  'left',greatest(0,extract(epoch from x.ends_at-case when x.status='paused' then x.paused_at else now() end)),
  'near',case when d is null then null when d<50 then 'proche' when d<150 then 'moyen' else 'loin' end,
  'players',(select jsonb_agg(to_jsonb(p)) from players p where game_id=g),
  'ask',(select id from captures where game_id=g and target=me.uid and status='attente' and at>now()-interval '30 seconds' limit 1),
  'history',(select coalesce(jsonb_agg(jsonb_build_object('h',a.name,'t',b.name,'s',round(extract(epoch from c.at-x.started_at))) order by c.at),'[]')
   from captures c join players a on a.game_id=g and a.uid=c.hunter join players b on b.game_id=g and b.uid=c.target
   where c.game_id=g and c.status='ok' and c.at>=x.started_at));
end $$;

create function new_round(g uuid) returns void language plpgsql security definer set search_path=public as $$
begin
 update games set status='lobby', winner=null, ends_at=null, paused_at=null where id=g and host=auth.uid() and status='ended';
 if not found then raise exception 'Seul l''hôte peut relancer'; end if;
 delete from captures where game_id=g;
 update players set caught_at=null, captures=0, role=coalesce(start_role,'fugitif') where game_id=g;
end $$;

revoke execute on function check_end(uuid), member(uuid) from public, anon, authenticated;
