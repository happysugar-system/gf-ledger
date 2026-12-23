CREATE OR REPLACE FUNCTION gf_notify.enqueue_updates()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare events text[] := array[]::text[]; e text;
begin
 if (nullif(new.receipt_id,'') is not null and new.receipt_id !~ '^GF-[0-9]{14}-[A-F0-9]{12}$') or exists(select 1 from gf_notify.exclusions where receipt=new.receipt_id) then return new; end if;
 if tg_table_name='gf_mypage_applications_prod' then
   if new.reception_status is distinct from old.reception_status then events:=array_append(events,'vehicle.status'); end if;
   if new.contract_status is distinct from old.contract_status then
     if btrim(new.contract_status)='送信済み' then events:=array_append(events,'contract.sent'); elsif btrim(new.contract_status) in ('契約完了','契約締結済み','契約締結済') then events:=array_append(events,'contract.completed'); end if;
   end if;
 else
   if tg_op='INSERT' then events:=array_append(events,'vehicle.progress');
   elsif row(new.stage,new.stage_dates,new.delivery_available_date,new.delivery_confirmed_date) is distinct from row(old.stage,old.stage_dates,old.delivery_available_date,old.delivery_confirmed_date) then events:=array_append(events,'vehicle.progress'); end if;
 end if;
 foreach e in array events loop
   if e in ('contract.sent','contract.completed') then
     if new.receipt_id is null or new.receipt_id !~ '^GF-[0-9]{14}-[A-F0-9]{12}$' or not exists(select 1 from gf_notify.settings s where 'line'=any(s.enabled))
       or exists(select 1 from gf_notify.outbox o where o.receipt=new.receipt_id and o.channel='line' and split_part(o.event_type,':',1)=e) then continue; end if;
     insert into gf_notify.outbox(event_type,receipt,channel,destination,payload)
     select e,new.receipt_id,'line',candidate.line_id,jsonb_build_object('driver_id',new.driver_id)
     from (
       select l.line_user_id as line_id
       from public.gf_line_auth_role_links l
       where l.role_type='driver' and l.subject_id=new.driver_id and l.status='active'
         and l.line_user_id ~ '^U[0-9a-fA-F]{32}$'
         and (select count(*) from public.gf_line_auth_role_links x where x.role_type='driver' and x.subject_id=new.driver_id and x.status='active')=1
         and not exists(select 1 from public.gf_line_auth_role_links x where x.role_type='driver' and x.line_user_id=l.line_user_id and x.subject_id<>new.driver_id and x.status='active')
         and exists(select 1 from public.gf_vehicle_fast_intake_jobs i where i.receipt_id=new.receipt_id and i.driver_id=new.driver_id and i.intake_status='accepted')
       union
       select i.line_user_id from public.gf_vehicle_fast_intake_jobs i
       where i.receipt_id=new.receipt_id and i.driver_id=new.driver_id and i.intake_status='accepted' and i.line_user_id ~ '^U[0-9a-fA-F]{32}$'
         and not exists(select 1 from public.gf_line_auth_role_links x where x.role_type='driver' and x.subject_id=new.driver_id and x.status='active')
         and not exists(select 1 from public.gf_line_auth_role_links x where x.role_type='driver' and x.line_user_id=i.line_user_id and x.status='active')
         and (exists(select 1 from public.gf_fast_upload_sessions_prod s where s.gas_receipt=i.receipt_id and s.line_user_id=i.line_user_id)
           or exists(select 1 from gf_notify.outbox o where o.receipt=i.receipt_id and o.event_type='vehicle.accepted' and o.channel='line' and o.destination=i.line_user_id and o.state='sent'))
     ) candidate
     where not exists(select 1 from gf_notify.exclusions x where x.receipt=new.receipt_id)
     on conflict do nothing;
     continue;
   end if;
 insert into gf_notify.outbox(event_type,receipt,channel,destination,payload)
 select e||':'||gen_random_uuid()::text,coalesce(nullif(new.receipt_id,''),'既存ドライバー'),'line',l.line_user_id,jsonb_build_object('driver_id',new.driver_id)
 from public.gf_line_auth_role_links l
 where l.role_type='driver' and l.subject_id=new.driver_id and l.status='active' and l.line_user_id ~ '^U[0-9a-fA-F]{32}$'
 and (select count(*) from public.gf_line_auth_role_links x where x.role_type='driver' and x.subject_id=new.driver_id and x.status='active')=1
 and not exists(select 1 from public.gf_line_auth_role_links x where x.role_type='driver' and x.line_user_id=l.line_user_id and x.subject_id<>new.driver_id and x.status='active')
 and (tg_table_name='gf_driver_vehicle_progress' or exists(select 1 from public.gf_vehicle_fast_intake_jobs i where i.receipt_id=new.receipt_id and i.driver_id=new.driver_id and i.intake_status='accepted'))
 and exists(select 1 from gf_notify.settings s where 'line'=any(s.enabled))
 on conflict do nothing;
 end loop;
 return new;
 exception when others then raise warning 'gf_notify update enqueue failed %',sqlstate; return new;
end $function$
;
revoke all on function gf_notify.enqueue_updates() from public,anon,authenticated;