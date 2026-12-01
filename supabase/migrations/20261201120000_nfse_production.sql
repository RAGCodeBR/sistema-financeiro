-- Fiscal environments share the issuer and certificate, but keep distinct drafts,
-- series, counters and connection results. Existing data remain in homologation.
alter table nfse_private.fiscal_drafts
  add column environment smallint not null default 2 check (environment in (1, 2));
alter table nfse_private.fiscal_emissions
  drop constraint fiscal_emissions_environment_check,
  add constraint fiscal_emissions_environment_check check (environment in (1, 2)),
  add column rejection_pending boolean not null default false,
  add column submission_attempted boolean not null default false;
alter table nfse_private.dps_counters
  drop constraint dps_counters_environment_check,
  add constraint dps_counters_environment_check check (environment in (1, 2));
alter table nfse_private.fiscal_checks
  add column environment smallint not null default 2 check (environment in (1, 2)),
  drop constraint fiscal_checks_pkey,
  add primary key (issuer_cnpj, environment);

-- Activation is an explicit database administrator operation after the fiscal
-- review. Ordinary users and the service credential cannot write approvals.
create table nfse_private.production_approval (
  issuer_cnpj text primary key references nfse_private.issuers(cnpj),
  config_revision bigint not null check (config_revision > 0),
  layout text not null check (layout in ('nt004', 'nt009')),
  series integer not null check (series between 2 and 49998),
  first_number bigint not null check (first_number between 1 and 999999999999999),
  review_reference text not null check (length(trim(review_reference)) between 1 and 300),
  approved_at timestamptz not null default now(),
  valid_until timestamptz not null check (valid_until > approved_at),
  enabled boolean not null default false
);
alter table nfse_private.production_approval enable row level security;
revoke all on nfse_private.production_approval from public, anon, authenticated, service_role;

drop function public.nfse_fiscal_load(uuid,text);
drop function public.nfse_fiscal_draft_save(uuid,text,uuid,jsonb,bigint);
drop function public.nfse_fiscal_draft_remove(uuid,text,uuid,bigint);
drop function public.nfse_fiscal_record(uuid,text,uuid);
drop function public.nfse_fiscal_check_save(text,text,jsonb);
drop function public.nfse_fiscal_begin(uuid,text,uuid,bigint,bigint);


create function public.nfse_fiscal_load(p_actor_id uuid,p_issuer_cnpj text,p_environment integer default 2) returns jsonb language plpgsql security definer set search_path='' as $$
declare result jsonb; master boolean;
begin
 perform nfse_private.require_fiscal_access(p_actor_id);
 select role='master' into master from public.profiles where id=p_actor_id;
 select jsonb_build_object('config',s.payload,'configRevision',s.revision,
 'drafts',coalesce((select jsonb_agg(jsonb_build_object('payload',d.payload,'revision',d.revision) order by d.updated_at desc,d.id) from nfse_private.fiscal_drafts d where d.issuer_cnpj=p_issuer_cnpj and d.environment=p_environment and d.deleted_at is null and (master or d.created_by=p_actor_id)),'[]'),
 'emissions',coalesce((select jsonb_agg(jsonb_build_object('id',e.id,'draftId',e.draft_id,'draftRevision',e.draft_revision,'status',e.status,'dpsId',e.dps_id,'number',e.dps_number::text,'series',e.series,'environment',e.environment,'submissionAttempted',e.submission_attempted,'accessKey',e.access_key,'errors',e.errors,'createdAt',e.created_at,'updatedAt',e.updated_at) order by e.created_at desc) from nfse_private.fiscal_emissions e where e.issuer_cnpj=p_issuer_cnpj and e.environment=p_environment and (master or e.created_by=p_actor_id)),'[]'),
 'connection',(select jsonb_build_object('revocationStatus',c.revocation_status,'checkedAt',c.checked_at,'validUntil',c.valid_until,'eligible',c.eligible,'details',c.connection) from nfse_private.fiscal_checks c join nfse_private.certificates cert on cert.issuer_cnpj=c.issuer_cnpj and cert.metadata->>'fingerprint'=c.certificate_fingerprint where c.issuer_cnpj=p_issuer_cnpj and c.environment=p_environment),
 'canConfigure',master,'canIssue',master,'environment',p_environment,'productionEnabled',false,
 'approvedLayout',case when p_environment=1 then (select a.layout from nfse_private.production_approval a
   where a.issuer_cnpj=p_issuer_cnpj and a.enabled and a.valid_until>now() and a.config_revision=s.revision) end)
 into result from nfse_private.fiscal_settings s where s.issuer_cnpj=p_issuer_cnpj;
 if result is null then raise exception 'NFSE_SETTINGS_NOT_CONFIGURED'; end if;
 return result;
end;
$$;

create function public.nfse_fiscal_draft_save(p_actor_id uuid,p_issuer_cnpj text,p_id uuid,p_payload jsonb,p_expected_revision bigint default null,p_environment integer default 2) returns bigint language plpgsql security definer set search_path='' as $$
declare current_row nfse_private.fiscal_drafts; rev bigint; master boolean;
begin
 perform nfse_private.require_fiscal_access(p_actor_id);
 select role='master' into master from public.profiles where id=p_actor_id;
 if p_payload->>'id' is distinct from p_id::text or length(trim(coalesce(p_payload->>'customerName','')))=0 or octet_length(p_payload::text)>40000
 or p_payload-array['id','customerName','customerDocument','customerEmail','competence','description','amount','createdAt','updatedAt','serviceDate','customerPostalCode','customerStreet','customerNumber','customerComplement','customerDistrict','customerCity','customerState','customerMunicipalityCode','serviceCity','serviceMunicipalityCode','serviceCode','municipalServiceCode','nbsCode','issWithheld','issRate','federalRetention'] <> '{}' then raise exception 'NFSE_INVALID_DATA';end if;
 perform 1 from nfse_private.issuers where cnpj=p_issuer_cnpj for no key update;
 select * into current_row from nfse_private.fiscal_drafts where id=p_id for update;
 if found then
  if current_row.issuer_cnpj<>p_issuer_cnpj or current_row.environment<>p_environment or not(master or current_row.created_by=p_actor_id)then raise exception 'NFSE_FORBIDDEN' using errcode='42501';end if;
  if current_row.deleted_at is not null or current_row.revision is distinct from p_expected_revision then raise exception 'NFSE_CONFLICT';end if;
  if exists(select 1 from nfse_private.fiscal_emissions where draft_id=p_id and status in ('preparing','prepared','sending','unknown','authorized'))then raise exception 'NFSE_DRAFT_LOCKED';end if;
  update nfse_private.fiscal_drafts set payload=p_payload,revision=revision+1,updated_at=now() where id=p_id returning revision into rev;
 else
  if p_expected_revision is not null then raise exception 'NFSE_CONFLICT';end if;
  insert into nfse_private.fiscal_drafts(id,issuer_cnpj,payload,created_by,environment)values(p_id,p_issuer_cnpj,p_payload,p_actor_id,p_environment) returning revision into rev;
 end if;
 insert into nfse_private.fiscal_events(actor_id,issuer_cnpj,action,record_id)values(p_actor_id,p_issuer_cnpj,'draft_saved',p_id);
 return rev;
end;
$$;

create function public.nfse_fiscal_draft_remove(p_actor_id uuid,p_issuer_cnpj text,p_id uuid,p_expected_revision bigint,p_environment integer default 2)returns void language plpgsql security definer set search_path='' as $$
declare row nfse_private.fiscal_drafts;master boolean;
begin
 perform nfse_private.require_fiscal_access(p_actor_id);select role='master'into master from public.profiles where id=p_actor_id;
 select * into row from nfse_private.fiscal_drafts where id=p_id and issuer_cnpj=p_issuer_cnpj and environment=p_environment for update;
 if not found or not(master or row.created_by=p_actor_id)then raise exception 'NFSE_FORBIDDEN' using errcode='42501';end if;
 if row.revision<>p_expected_revision or row.deleted_at is not null then raise exception 'NFSE_CONFLICT';end if;
 if exists(select 1 from nfse_private.fiscal_emissions where draft_id=p_id)then raise exception 'NFSE_DRAFT_LOCKED';end if;
 update nfse_private.fiscal_drafts set deleted_at=now(),revision=revision+1 where id=p_id;
 insert into nfse_private.fiscal_events(actor_id,issuer_cnpj,action,record_id)values(p_actor_id,p_issuer_cnpj,'draft_removed',p_id);
end;
$$;

create function public.nfse_fiscal_check_save(p_issuer_cnpj text,p_fingerprint text,p_result jsonb,p_environment integer default 2)returns void language plpgsql security definer set search_path='' as $$
begin
 if not exists(select 1 from nfse_private.certificates where issuer_cnpj=p_issuer_cnpj and metadata->>'fingerprint'=p_fingerprint)then raise exception 'NFSE_CERTIFICATE_CHANGED';end if;
 if p_result->>'status' not in('good','unknown','revoked')or octet_length(p_result::text)>64000 then raise exception 'NFSE_INVALID_DATA';end if;
 insert into nfse_private.fiscal_checks(issuer_cnpj,certificate_fingerprint,revocation_status,checked_at,valid_until,eligible,connection,environment)
 values(p_issuer_cnpj,p_fingerprint,p_result->>'status',now(),(p_result->>'validUntil')::timestamptz,(p_result->>'eligible')::boolean,coalesce(p_result->'connection','{}'),p_environment)
 on conflict(issuer_cnpj,environment)do update set certificate_fingerprint=excluded.certificate_fingerprint,revocation_status=excluded.revocation_status,checked_at=excluded.checked_at,valid_until=excluded.valid_until,eligible=excluded.eligible,connection=excluded.connection;
end;
$$;

create function public.nfse_fiscal_begin(p_actor_id uuid,p_issuer_cnpj text,p_draft_id uuid,p_draft_revision bigint,p_config_revision bigint,p_environment integer default 2,p_layout text default 'nt009')returns jsonb language plpgsql security definer set search_path='' as $$
declare d nfse_private.fiscal_drafts;c nfse_private.fiscal_settings;e nfse_private.fiscal_emissions;num bigint; selected_series integer := 1; first_number bigint := 1;new_id uuid;token uuid;
begin
 perform nfse_private.require_master(p_actor_id);
 select * into d from nfse_private.fiscal_drafts where id=p_draft_id and issuer_cnpj=p_issuer_cnpj and environment=p_environment and deleted_at is null for update;
 if not found or d.revision<>p_draft_revision then raise exception 'NFSE_CONFLICT';end if;
 select * into c from nfse_private.fiscal_settings where issuer_cnpj=p_issuer_cnpj for share;
 if c.revision is distinct from p_config_revision then raise exception 'NFSE_CONFLICT';end if;
 if p_environment=1 then
   select a.series,a.first_number into selected_series,first_number
   from nfse_private.production_approval a
   where a.issuer_cnpj=p_issuer_cnpj and a.enabled and a.valid_until>now()
     and a.config_revision=c.revision and a.layout=p_layout
   for share;
   if not found then raise exception 'NFSE_FISCAL_APPROVAL_REQUIRED'; end if;
 end if;
 select * into e from nfse_private.fiscal_emissions where draft_id=p_draft_id and draft_revision=p_draft_revision;
 if found then
  if e.config_revision<>c.revision or (p_environment=1 and e.snapshot->>'layout' is distinct from p_layout) then
   if e.status in ('failed','preparing') and e.lease_until<now() then
    update nfse_private.fiscal_emissions set status='failed' where id=e.id;
   end if;
   return jsonb_build_object('existing',true,'record',to_jsonb(e));
  end if;
  if e.status in('failed','preparing')and e.lease_until<now() then update nfse_private.fiscal_emissions set lease=gen_random_uuid(),lease_until=now()+interval '2 minutes',status='preparing',errors='[]' where id=e.id returning * into e;
  else return jsonb_build_object('existing',true,'record',to_jsonb(e));end if;
 else
  insert into nfse_private.dps_counters(issuer_cnpj,environment,series,last_number)values(p_issuer_cnpj,p_environment,selected_series,first_number)
  on conflict(issuer_cnpj,environment,series)do update set last_number=greatest(nfse_private.dps_counters.last_number+1,excluded.last_number) returning last_number into num;
  new_id=gen_random_uuid();token=gen_random_uuid();
  insert into nfse_private.fiscal_emissions(id,issuer_cnpj,draft_id,draft_revision,config_revision,environment,series,dps_number,dps_id,status,snapshot,lease,lease_until,created_by)
  values(new_id,p_issuer_cnpj,p_draft_id,d.revision,c.revision,p_environment,selected_series,num,'DPS'||(c.payload->'issuer'->>'municipalityCode')||'2'||p_issuer_cnpj||lpad(selected_series::text,5,'0')||lpad(num::text,15,'0'),'preparing',jsonb_build_object('config',c.payload,'draft',d.payload,'layout',p_layout),token,now()+interval '2 minutes',p_actor_id) returning * into e;
  insert into nfse_private.fiscal_events(actor_id,issuer_cnpj,action,record_id,details)values(p_actor_id,p_issuer_cnpj,'dps_reserved',new_id,jsonb_build_object('environment',p_environment,'dpsId',e.dps_id));
 end if;
 return jsonb_build_object('existing',false,'record',to_jsonb(e));
end;
$$;

create function public.nfse_fiscal_record(p_actor_id uuid,p_issuer_cnpj text,p_id uuid,p_environment integer default 2)returns jsonb language plpgsql security definer set search_path='' as $$
declare e nfse_private.fiscal_emissions;master boolean;
begin
 perform nfse_private.require_fiscal_access(p_actor_id);select role='master'into master from public.profiles where id=p_actor_id;
 select * into e from nfse_private.fiscal_emissions where id=p_id and issuer_cnpj=p_issuer_cnpj and environment=p_environment;
 if not found or not(master or e.created_by=p_actor_id)then raise exception 'NFSE_FORBIDDEN' using errcode='42501';end if;
 return to_jsonb(e);
end;
$$;

create or replace function public.nfse_fiscal_transition(p_actor_id uuid,p_id uuid,p_lease uuid,p_from text,p_to text,p_data jsonb default '{}')returns void language plpgsql security definer set search_path='' as $$
declare e nfse_private.fiscal_emissions;
begin
 perform nfse_private.require_master(p_actor_id);
 if not ((p_from='preparing'and p_to in('prepared','failed'))or(p_from='prepared'and p_to in('sending','discarded','authorized'))or(p_from='sending'and p_to in('authorized','rejected','unknown'))or(p_from='unknown'and p_to in('authorized','rejected','unknown')))then raise exception 'NFSE_INVALID_TRANSITION';end if;
 select * into e from nfse_private.fiscal_emissions where id=p_id for update;
 if not found or e.lease<>p_lease or e.status<>p_from then raise exception 'NFSE_CONFLICT';end if;
 if p_from='prepared' and p_to='authorized' and e.environment<>1 then raise exception 'NFSE_INVALID_TRANSITION'; end if;
 if p_to='discarded' and e.environment=1 and e.submission_attempted then raise exception 'NFSE_LOOKUP_REQUIRED'; end if;
 if p_to='sending' and not exists(select 1 from nfse_private.certificates where issuer_cnpj=e.issuer_cnpj and metadata->>'fingerprint'=e.certificate_fingerprint)then raise exception 'NFSE_CERTIFICATE_CHANGED';end if;
 if p_to='sending' and e.environment=1 and not exists(
  select 1 from nfse_private.production_approval a
  join nfse_private.fiscal_settings s on s.issuer_cnpj=a.issuer_cnpj
  where a.issuer_cnpj=e.issuer_cnpj and a.enabled and a.valid_until>now() and a.config_revision=e.config_revision
    and s.revision=e.config_revision and a.series=e.series and a.layout=e.snapshot->>'layout'
  for share of a,s
 ) then raise exception 'NFSE_FISCAL_APPROVAL_REQUIRED'; end if;
 if p_to='rejected' and e.environment=1 and (
   p_from<>'unknown' or not e.rejection_pending
   or p_data->>'confirmedAbsence' is distinct from 'E2404'
 ) then raise exception 'NFSE_LOOKUP_REQUIRED'; end if;
 if p_to='prepared'and(coalesce(p_data->>'signedXml','')not like ('%<tpAmb>'||e.environment||'</tpAmb>%') or coalesce(p_data->>'signedXml','')like ('%<tpAmb>'||(3-e.environment)||'</tpAmb>%'))then raise exception 'NFSE_PRODUCTION_DISABLED';end if;
 if p_to='authorized'and(coalesce(p_data->>'accessKey','')!~'^[0-9]{50}$'or length(coalesce(p_data->>'responseXml',''))<50)then raise exception 'NFSE_INVALID_DATA';end if;
 update nfse_private.fiscal_emissions set status=p_to,
 signed_xml=case when p_to='prepared' then p_data->>'signedXml' else signed_xml end,
 response_xml=case when p_to='authorized' then p_data->>'responseXml' else response_xml end,
 access_key=case when p_to='authorized' then p_data->>'accessKey' else access_key end,
 certificate_fingerprint=case when p_to='prepared' then p_data->>'certificateFingerprint' else certificate_fingerprint end,
 rejection_pending=case when p_to='unknown' then rejection_pending or coalesce((p_data->>'rejectionPending')::boolean,false) else false end,
 submission_attempted=submission_attempted or p_to='sending',
 errors=coalesce(p_data->'errors',errors),updated_at=now(),lease_until=case when p_to='failed'then now() when p_to='sending' then now()+interval '3 minutes' else lease_until end where id=p_id;
 insert into nfse_private.fiscal_events(actor_id,issuer_cnpj,action,record_id,details)values(p_actor_id,e.issuer_cnpj,p_to,p_id,jsonb_build_object('environment',e.environment));
end;
$$;

create or replace function public.nfse_fiscal_resume(p_actor_id uuid,p_issuer_cnpj text,p_id uuid,p_lease uuid,p_checked_at timestamptz,p_http_status integer,p_national_code text)returns void language plpgsql security definer set search_path='' as $$
declare e nfse_private.fiscal_emissions;
begin
 perform nfse_private.require_master(p_actor_id);
 if p_http_status is distinct from 404 or p_national_code is distinct from 'E2404' or p_checked_at is null or p_checked_at<now()-interval '2 minutes' or p_checked_at>now()+interval '30 seconds' then raise exception 'NFSE_LOOKUP_REQUIRED';end if;
 select * into e from nfse_private.fiscal_emissions where id=p_id and issuer_cnpj=p_issuer_cnpj for update;
 if not found or e.status<>'unknown' or e.lease is distinct from p_lease or e.rejection_pending or e.signed_xml is null then raise exception 'NFSE_CONFLICT';end if;
 if not exists(select 1 from nfse_private.certificates where issuer_cnpj=p_issuer_cnpj and metadata->>'fingerprint'=e.certificate_fingerprint)then raise exception 'NFSE_CERTIFICATE_CHANGED';end if;
 update nfse_private.fiscal_emissions set status='prepared',lease=gen_random_uuid(),lease_until=now()+interval '2 minutes',errors='[]',updated_at=now()where id=e.id;
 insert into nfse_private.fiscal_events(actor_id,issuer_cnpj,action,record_id,details)values(p_actor_id,p_issuer_cnpj,'retry_prepared',e.id,jsonb_build_object('environment',e.environment,'dpsId',e.dps_id,'lookupStatus',404,'nationalCode','E2404','checkedAt',p_checked_at));
end;$$;

create or replace function public.nfse_certificate_status(p_actor_id uuid,p_issuer_cnpj text)returns jsonb language plpgsql security definer set search_path='' as $$
declare result jsonb;
begin
 perform nfse_private.require_fiscal_access(p_actor_id);
 if not exists(select 1 from nfse_private.issuers where cnpj=p_issuer_cnpj)then raise exception 'NFSE_ISSUER_NOT_CONFIGURED';end if;
 select jsonb_build_object('id',cert.id,'cnpj',cert.metadata->>'cnpj','subject',cert.metadata->>'subject','authority',cert.metadata->>'authority','fingerprint',cert.metadata->>'fingerprint','validFrom',cert.metadata->>'validFrom','validUntil',cert.metadata->>'validUntil','validatedAt',cert.metadata->>'validatedAt','chainVerified',true,
 'revocationStatus',case when c.revocation_status='good'and c.valid_until<=now()then'unknown'else coalesce(c.revocation_status,'not_checked')end,'revocationCheckedAt',c.checked_at,'fiscalReady',false,'uploadedAt',cert.uploaded_at)
 into result from nfse_private.certificates cert left join lateral (select * from nfse_private.fiscal_checks chk where chk.issuer_cnpj=cert.issuer_cnpj and chk.certificate_fingerprint=cert.metadata->>'fingerprint' order by chk.checked_at desc limit 1) c on true where cert.issuer_cnpj=p_issuer_cnpj;
 return result;
end;
$$;

do $$declare item record;begin
 for item in select p.oid::regprocedure as signature from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public'and(p.proname like 'nfse_fiscal_%'or p.proname='nfse_certificate_status')loop
  execute format('revoke all on function %s from public,anon,authenticated',item.signature);
  execute format('grant execute on function %s to service_role',item.signature);
 end loop;
end;$$;
