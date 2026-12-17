create trigger gf_notify_accepted after insert or update of intake_status,accepted_at,driver_id,receipt_id
 on public.gf_vehicle_fast_intake_jobs for each row
 when (new.intake_status='accepted') execute function gf_notify.enqueue_vehicle();
-- No external deliveries until authenticated channels are enabled separately.
select cron.schedule('gf-receipt-notify','* * * * *','select gf_notify.dispatch()');