-- À exécuter APRÈS schema.sql
create table profiles(uid uuid primary key, username text not null unique check(char_length(username) between 3 and 20));
create table secrets(game_id uuid references games on delete cascade, uid uuid, code text, primary key(game_id,uid));
create table messages(id bigserial primary key, game_id uuid references games on delete cascade, uid uuid, body text, at timestamptz default now());
create table reports(id bigserial primary key, game_id uuid references games on delete cascade, uid uuid, target uuid, reason text, detail text, done boolean default false, at timestamptz default now());
create table results(id bigserial primary key, uid uuid, at timestamptz default now(), role text, won boolean, captures int);
create unique index on profiles(lower(username));
alter table profiles enable row level security; alter table secrets enable row level security;
alter table messages enable row level security; alter table reports enable row level security; alter table results enable row level security;
alter table games add shape text not null default 'cercle', add h2 int not null default 300, add gps_every int not null default 5, add slow int not null default 5;
alter table players add elim boolean not null default false, add banned boolean not null default false, add out_since timestamptz, add seen timestamptz default now();
drop function propose_capture(uuid); drop function answer_capture(bigint,boolean);

create function on_player() returns trigger language plpgsql security definer set search_path=public as $$
begin
 if tg_op='INSERT' then
  select username into new.name from profiles where uid=new.uid;
  if not found then raise exception 'Choisissez d''abord un nom d''utilisateur'; end if;
 elsif old.banned then new.gone:=true; end if;
 return new;
end $$;
create trigger on_player before insert or update on players for each row execute function on_player();

create function on_game() returns trigger language plpgsql security definer set search_path=public as $$
begin
 if old.status='lobby' and new.status='playing' then
  update players set elim=false, out_since=null where game_id=new.id;
  delete from secrets where game_id=new.id;
  insert into secrets select new.id,a.uid,lpad(c.n::text,4,'0')
   from (select uid,row_number() over() r from players where game_id=new.id and not gone) a
   join (select n,row_number() over() r from (select n from generate_series(0,9999) n order by random() limit 30) q) c using(r);
 elsif new.status='ended' and old.status<>'ended' then
  insert into results(uid,role,won,captures) select uid,start_role,coalesce(new.winner=start_role||'s',false),captures from players where game_id=new.id;
 end if;
 return new;
end $$;
create trigger on_game after update on games for each row execute function on_game();

create or replace function check_end(g uuid) returns void language plpgsql security definer set search_path=public as $$
declare x games; w text;
begin
 select * into x from games where id=g for update;
 if x.status not in('playing','paused') then return; end if;
 if not exists(select 1 from players where game_id=g and role='chasseur' and not gone and not elim) then w:='fugitifs';
 elsif not exists(select 1 from players where game_id=g and role='fugitif' and caught_at is null and not gone) then w:='chasseurs';
 elsif x.status='playing' and now()>=x.ends_at then w:='fugitifs';
 else return; end if;
 update games set status='ended', winner=w, ended_at=least(now(),x.ends_at) where id=g;
 delete from positions where game_id=g;
end $$;

create function inside(x games,a float8,b float8) returns boolean language sql immutable as $$
 select case when x.shape='cercle' then dist(a,b,x.lat,x.lng)<=x.radius
 else dist(x.lat,x.lng,a,x.lng)<=x.h2 and dist(x.lat,x.lng,x.lat,b)<=x.radius end $$;

create or replace function ping(g uuid,p_lat float8,p_lng float8) returns void language plpgsql security definer set search_path=public as $$
declare x games; p players; fresh boolean;
begin
 perform member(g);
 select * into x from games where id=g;
 select * into p from players where game_id=g and uid=auth.uid();
 if x.status<>'playing' or p.elim or (p.role='fugitif' and p.caught_at is not null) then return; end if;
 fresh:=exists(select 1 from positions where game_id=g and uid=p.uid and at>now()-interval '30 seconds');
 insert into positions values(g,p.uid,p_lat,p_lng,now()) on conflict(game_id,uid) do update set lat=excluded.lat,lng=excluded.lng,at=now();
 if inside(x,p_lat,p_lng) then update players set out_zone=false,out_since=null where game_id=g and uid=p.uid;
 elsif not fresh or p.out_since is null then update players set out_zone=true,out_since=now() where game_id=g and uid=p.uid;
 elsif now()-p.out_since>interval '60 seconds' then
  update players set elim=true, caught_at=coalesce(caught_at,now()) where game_id=g and uid=p.uid;
  delete from positions where game_id=g and uid=p.uid; perform check_end(g);
 end if;
end $$;

create function eliminate(g uuid,p_code text) returns void language plpgsql security definer set search_path=public as $$
declare t uuid; x games;
begin
 perform member(g);
 select * into x from games where id=g for update;
 if x.status<>'playing' or not exists(select 1 from players where game_id=g and uid=auth.uid() and role='chasseur' and not elim) then raise exception 'Action impossible'; end if;
 select p.uid into t from secrets s join players p using(game_id,uid) where s.game_id=g and s.code=p_code and p.role='fugitif' and p.caught_at is null and not p.gone;
 if t is null then raise exception 'Code invalide'; end if;
 update players set caught_at=now(), role=case when x.mode='infection' then 'chasseur' else role end where game_id=g and uid=t;
 update players set captures=captures+1 where game_id=g and uid=auth.uid();
 insert into captures(game_id,hunter,target,status) values(g,auth.uid(),t,'ok');
 delete from positions where game_id=g and uid=t; perform check_end(g);
end $$;

create function set_username(p text) returns void language plpgsql security definer set search_path=public as $$
begin
 insert into profiles values(auth.uid(),trim(p)) on conflict(uid) do update set username=excluded.username;
exception when unique_violation then raise exception 'Nom déjà pris'; end $$;

create function configure(g uuid,p_lat float8,p_lng float8,p_shape text,p_w int,p_h int,p_minutes int,p_gps int,p_slow int) returns void language plpgsql security definer set search_path=public as $$
begin
 if not exists(select 1 from games where id=g and host=auth.uid()) then raise exception 'Réservé à l''hôte'; end if;
 if p_gps not in(3,5,10,15) or p_slow not in(5,10,15,30) or p_minutes%15<>0 or p_shape not in('cercle','carre','rectangle') or p_h not between 50 and 3000 then raise exception 'Réglage invalide'; end if;
 update games set gps_every=p_gps, slow=p_slow where id=g;
 update games set lat=p_lat,lng=p_lng,shape=p_shape,radius=p_w,h2=case when p_shape='rectangle' then p_h else p_w end,duration=p_minutes*60 where id=g and status='lobby';
end $$;

create function kick(g uuid,p uuid) returns void language plpgsql security definer set search_path=public as $$
begin
 if p=auth.uid() or not exists(select 1 from games where id=g and host=auth.uid()) then raise exception 'Action impossible'; end if;
 update players set banned=true, gone=true where game_id=g and uid=p;
 delete from positions where game_id=g and uid=p; perform check_end(g);
end $$;

create function end_game(g uuid) returns void language plpgsql security definer set search_path=public as $$
begin
 update games set status='ended', winner='personne (arrêt par l''hôte)', ended_at=now() where id=g and host=auth.uid() and status in('playing','paused');
 if not found then raise exception 'Action impossible'; end if;
 delete from positions where game_id=g;
end $$;

create function send(g uuid,p text) returns void language plpgsql security definer set search_path=public as $$
declare w int;
begin
 perform member(g);
 perform 1 from players where game_id=g and uid=auth.uid() for update;
 select ceil(x.slow-extract(epoch from now()-max(m.at))) into w from games x join messages m on m.game_id=x.id and m.uid=auth.uid() where x.id=g group by x.slow;
 if w>0 then raise exception 'Slow mode : attendez % s',w; end if;
 insert into messages(game_id,uid,body) values(g,auth.uid(),left(p,300));
end $$;

create function report(g uuid,p_target uuid,p_reason text,p_detail text) returns void language plpgsql security definer set search_path=public as $$
begin perform member(g); insert into reports(game_id,uid,target,reason,detail) values(g,auth.uid(),p_target,left(p_reason,60),left(p_detail,300)); end $$;

create function handle(r bigint,act text) returns void language plpgsql security definer set search_path=public as $$
declare k reports;
begin
 select a.* into k from reports a join games x on x.id=a.game_id where a.id=r and x.host=auth.uid();
 if k.id is null then raise exception 'Réservé à l''hôte'; end if;
 if act='kick' then perform kick(k.game_id,k.target);
 elsif act='warn' then insert into messages(game_id,uid,body) select k.game_id,auth.uid(),'Avertissement pour '||name from players where game_id=k.game_id and uid=k.target; end if;
 update reports set done=true where id=r;
end $$;

create function extra(g uuid) returns jsonb language plpgsql security definer set search_path=public as $$
declare x games; me players;
begin
 perform member(g);
 update players set seen=now() where game_id=g and uid=auth.uid();
 update games set host=auth.uid() where id=g and exists(select 1 from players where game_id=g and uid=games.host and (gone or seen<now()-interval '45 seconds'));
 select * into x from games where id=g;
 select * into me from players where game_id=g and uid=auth.uid();
 return jsonb_build_object('code',(select code from secrets where game_id=g and uid=me.uid and me.role='fugitif'),
  'codes',(select jsonb_object_agg(uid,code) from secrets where game_id=g and x.host=me.uid and me.role<>'chasseur'),
  'pos',(select jsonb_agg(jsonb_build_object('n',p.name,'r',p.role,'u',p.uid,'lat',o.lat,'lng',o.lng,'age',round(extract(epoch from now()-o.at)))) from positions o join players p using(game_id,uid) where o.game_id=g and x.status='playing' and not p.gone),
  'chat',(select jsonb_agg(q order by q.at) from (select p.name,m.body,m.at from messages m join players p using(game_id,uid) where m.game_id=g order by m.at desc limit 50) q),
  'reports',(select jsonb_agg(jsonb_build_object('id',r.id,'by',a.name,'on',b.name,'reason',r.reason,'detail',r.detail,'at',r.at)) from reports r join players a on a.game_id=g and a.uid=r.uid join players b on b.game_id=g and b.uid=r.target where r.game_id=g and not r.done and x.host=me.uid));
end $$;

create function my_stats() returns jsonb language sql security definer set search_path=public as $$
 select jsonb_build_object('name',(select username from profiles where uid=auth.uid()),
 'games',(select coalesce(jsonb_agg(r order by r.at desc),'[]') from results r where uid=auth.uid())) $$;
revoke execute on function on_player(), on_game() from public, anon, authenticated;
