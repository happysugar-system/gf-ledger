-- STAGED ONLY: do not execute until the general Drive save and approval bridge are configured,
-- both document types pass verified end-to-end tests, and the staff request UI is enabled.
-- This expands notifications for newly requested documents only; no historical backfill.
-- No changes to active LINE identity uniqueness, exclusions, or accepted receipt checks.
CREATE OR REPLACE FUNCTION gf_notify.enqueue_document_request_v1()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE event_key text;
BEGIN
 IF NEW.document_type NOT IN ('driver_license','residence_certificate') OR NEW.status <> 'requested' THEN RETURN NEW; END IF;
 IF TG_OP='UPDATE' THEN IF OLD.status NOT IN ('submitted','requested') OR OLD.updated_at=NEW.updated_at THEN RETURN NEW; END IF; END IF;
 IF NEW.receipt_id !~ '^GF-[0-9]{14}-[A-F0-9]{12}$'
 OR EXISTS(SELECT 1 FROM gf_notify.exclusions WHERE receipt=NEW.receipt_id)
 OR NOT EXISTS(SELECT 1 FROM gf_notify.settings WHERE 'line'=ANY(enabled))
 OR NOT EXISTS(SELECT 1 FROM public.gf_mypage_applications_prod a WHERE a.receipt_id=NEW.receipt_id AND a.driver_id=NEW.driver_id AND COALESCE(NULLIF(btrim(a.contract_status),''),'未送信') IN ('未送信','送信済み'))
 OR NOT EXISTS(SELECT 1 FROM public.gf_vehicle_fast_intake_jobs j WHERE j.receipt_id=NEW.receipt_id AND j.driver_id=NEW.driver_id AND j.intake_status='accepted')
 THEN RETURN NEW; END IF;
 event_key:='document.requested:'||NEW.id::text||':'||(extract(epoch from NEW.updated_at)*1000000)::bigint::text;
 INSERT INTO gf_notify.outbox(event_type,receipt,channel,destination,payload)
 SELECT event_key,NEW.receipt_id,'line',l.line_user_id,jsonb_build_object('request_id',NEW.id,'driver_id',NEW.driver_id,'request_version',NEW.updated_at,'document_type',NEW.document_type)
 FROM public.gf_line_auth_role_links l
 WHERE l.role_type='driver' AND l.subject_id=NEW.driver_id AND l.status='active'
 AND l.line_user_id ~ '^U[0-9a-fA-F]{32}$'
 AND (SELECT count(*) FROM public.gf_line_auth_role_links x WHERE x.role_type='driver' AND x.subject_id=NEW.driver_id AND x.status='active')=1
 AND NOT EXISTS(SELECT 1 FROM public.gf_line_auth_role_links x WHERE x.role_type='driver' AND x.line_user_id=l.line_user_id AND x.subject_id<>NEW.driver_id AND x.status='active')
 ON CONFLICT DO NOTHING;
 RETURN NEW;
END $function$
