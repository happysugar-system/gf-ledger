alter table public.gf_replacement_requests_demo
 add column loan_start_date date, add column loan_return_due_date date,
 add column loan_contract_status text not null default '未送信',
 add column loan_contract_sent_at timestamptz, add column loan_updated_at timestamptz,
 add column loan_updated_by text,
 add constraint gf_loan_dates_valid check ((loan_start_date is null and loan_return_due_date is null) or (loan_start_date is not null and loan_return_due_date is not null and loan_start_date<=loan_return_due_date)),
 add constraint gf_loan_contract_valid check ((loan_contract_status='未送信' and loan_contract_sent_at is null) or (loan_contract_status in ('送信済み','契約完了') and loan_contract_sent_at is not null and loan_start_date is not null and loan_return_due_date is not null));
grant update(loan_start_date,loan_return_due_date,loan_contract_status,loan_updated_by) on public.gf_replacement_requests_demo to service_role;
create function gf_notify.validate_loan_update() returns trigger language plpgsql set search_path='' as $f$
begin
 if row(new.loan_start_date,new.loan_return_due_date,new.loan_contract_status,new.loan_updated_by) is not distinct from row(old.loan_start_date,old.loan_return_due_date,old.loan_contract_status,old.loan_updated_by) then
  if row(new.loan_contract_sent_at,new.loan_updated_at) is distinct from row(old.loan_contract_sent_at,old.loan_updated_at) then raise exception 'invalid_loan_edit'; end if;
  return new;
 end if;
 if old.booking_status='returned' or old.driver_id is null or not exists(select 1 from public.gf_reception_access where email=new.loan_updated_by and enabled and role in ('owner','staff')) then raise exception 'invalid_loan_editor'; end if;
 if new.loan_contract_status<>old.loan_contract_status and not ((old.loan_contract_status='未送信' and new.loan_contract_status='送信済み') or (old.loan_contract_status='送信済み' and new.loan_contract_status='契約完了')) then raise exception 'invalid_loan_contract_transition'; end if;
 new.loan_contract_sent_at=case when old.loan_contract_status='未送信' and new.loan_contract_status='送信済み' then clock_timestamp() else old.loan_contract_sent_at end;
 new.loan_updated_at=clock_timestamp();
 return new;
end $f$;
revoke all on function gf_notify.validate_loan_update() from public,anon,authenticated;
create trigger gf_validate_loan_update before update on public.gf_replacement_requests_demo for each row execute function gf_notify.validate_loan_update();
create function gf_notify.enqueue_loan_contract_sent() returns trigger language plpgsql security definer set search_path='' as $f$
begin
 if old.loan_contract_status<>'未送信' or new.loan_contract_status<>'送信済み' then return new; end if;
 if new.line_user_id !~ '^U[0-9a-fA-F]{32}$' or new.driver_id is null or exists(select 1 from gf_notify.exclusions where receipt=new.request_id::text) then return new; end if;
 if not exists(select 1 from gf_notify.settings where 'line'=any(enabled)) then return new; end if;
 if not exists(select 1 from public.gf_line_auth_role_links l where l.line_user_id=new.line_user_id and l.subject_id=new.driver_id and l.role_type='driver' and l.status='active') or (select count(*) from public.gf_line_auth_role_links l where l.line_user_id=new.line_user_id and l.role_type='driver' and l.status='active')<>1 then return new; end if;
 insert into gf_notify.outbox(event_type,receipt,channel,destination,payload)
 values('replacement.contract_sent',new.request_id::text,'line',new.line_user_id,jsonb_build_object('test',coalesce(new.driver_id='D999996',false))) on conflict(event_type,receipt,channel,destination) do nothing;
 return new;
end $f$;
revoke all on function gf_notify.enqueue_loan_contract_sent() from public,anon,authenticated;
create trigger gf_notify_loan_contract_sent after update of loan_contract_status on public.gf_replacement_requests_demo for each row execute function gf_notify.enqueue_loan_contract_sent();