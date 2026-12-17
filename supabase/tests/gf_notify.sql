begin;
create temporary table gf_fixture as select * from public.gf_vehicle_fast_intake_jobs with no data;
create trigger test_notify after insert or update on gf_fixture for each row execute function gf_notify.enqueue_vehicle();
insert into gf_fixture(intake_status,receipt_id,driver_id,accepted_at,line_user_id,intake_payload)
 values ('draft','GF-20000101000000-ABCD12345678','TEST',timestamptz '2000-01-01 00:00:00+00','TEST_ONLY','{"name":"検証","email":"notify@example.invalid"}');
do $$ declare k uuid=gen_random_uuid(); jobs jsonb; item jsonb; begin
 if exists(select from gf_notify.outbox where receipt='GF-20000101000000-ABCD12345678') then raise exception 'draft sent'; end if;
 update gf_notify.settings set enabled='{}';
 update gf_fixture set intake_status='accepted';
 if (select count(*) from gf_notify.outbox where receipt='GF-20000101000000-ABCD12345678' and channel='line')<>1
 or exists(select from gf_notify.outbox where receipt='GF-20000101000000-ABCD12345678' and channel='email') then raise exception 'disabled email'; end if;
 update gf_notify.settings set enabled=array['line','email'];
 update gf_fixture set intake_status='accepted';
 if exists(select from gf_notify.outbox where receipt='GF-20000101000000-ABCD12345678' and channel='email') then raise exception 'backfill'; end if;
 update gf_fixture set receipt_id='GF-20000101000001-ABCD12345678';
 update gf_fixture set intake_status='accepted';
 insert into gf_fixture select * from gf_fixture;
 if (select count(*) from gf_notify.outbox where receipt='GF-20000101000001-ABCD12345678' and payload->>'jst'='2000年01月01日 09:00:00')<>2 then raise exception 'count or JST'; end if;
 insert into gf_notify.tickets values(k,now()+interval '90 seconds');
 update gf_notify.settings set enabled=array['line','email'];
 update gf_notify.outbox set next_at=now()+interval '2 days' where receipt<>'GF-20000101000001-ABCD12345678';
 jobs=public.gf_notify_worker(k,'claim');
 if jsonb_array_length(jobs)<>2 or public.gf_notify_worker(k,'claim')<>'[]'::jsonb then raise exception 'lease'; end if;
 for item in select value from jsonb_array_elements(jobs) loop
 perform public.gf_notify_worker(k,'finish',item||jsonb_build_object('ok',item->>'channel'='line','error','HTTP_503'));
 end loop;
 update gf_notify.outbox set next_at=now() where receipt='GF-20000101000001-ABCD12345678';
 jobs=public.gf_notify_worker(k,'claim');
 if jsonb_array_length(jobs)<>1 or jobs->0->>'channel'<>'email' or jobs->0->>'retries'<>'1' then raise exception 'retry'; end if;
 perform public.gf_notify_worker(k,'finish',(jobs->0)||'{"ok":true}'::jsonb);
end $$;
select channel,state,retries,(select count(*) from gf_notify.history h where h.job=o.id) logs from gf_notify.outbox o where receipt='GF-20000101000001-ABCD12345678';
rollback;