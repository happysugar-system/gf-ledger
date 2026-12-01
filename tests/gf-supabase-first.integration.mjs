import {readFileSync} from 'node:fs';
import {createRequire, stripTypeScriptTypes} from 'node:module';
import path from 'node:path';
import {runInNewContext} from 'node:vm';
import {createHmac, randomUUID} from 'node:crypto';
import {test} from 'node:test';
import assert from 'node:assert/strict';

const require = createRequire(path.resolve(process.env.GF_TEST_DEPS || '.', 'package.json'));
const {PGlite} = require('@electric-sql/pglite');
const mypage = path.resolve(process.env.GF_MYPAGE_REPO || '../gf-mypage-demo');
const phase = (dir, name) => path.join(dir, 'supabase/functions', name, 'index.ts');
const origin = 'https://happysugar-system.github.io';
const line = 'U' + 'a'.repeat(32);
const outsider = 'U' + 'b'.repeat(32);
const secret = 'integration-dummy-secret-'.repeat(3);
const payload = {
  name: '検証 太郎', kana: '', phone: '090-1234-5678', email: 'driver@example.invalid',
  company: '検証会社', area: '', referrer: '', guarantorName: '検証 次郎',
  guarantorPhone: '080-1234-5678', guarantorEmail: 'contact@example.invalid',
  deliveryWish: '最短希望', startWish: '未定'
};
const dummyJpeg = Uint8Array.from([255,216,255,...Array(120).fill(0)]);
const dummyPdf = new TextEncoder().encode('%PDF-' + ' '.repeat(120));
const sqlFixture = `
  create role anon; create role authenticated; create role service_role;
  create schema storage;
  create table storage.buckets(id text,name text,public boolean,file_size_limit integer,allowed_mime_types text[]);
  create table storage.objects(bucket_id text);
  create table gf_vehicle_fast_intake_jobs (
    id uuid primary key default gen_random_uuid(), request_key_hash text unique not null, receipt_id text unique,
    intake_status text, drive_status text, resident_method text, required_document_count smallint,
    verified_document_count smallint, accepted_at timestamptz, transferred_at timestamptz, drive_folder_url text,
    created_at timestamptz default now(), updated_at timestamptz
  );
  create table gf_driver_match_master_prod (
    driver_id text primary key, full_name text not null, name_key text not null,
    phone_number text, email text, driver_status text, synced_at timestamptz
  );
  create table gf_line_auth_identities (line_user_id text primary key, last_verified_at timestamptz);
  create table gf_line_auth_role_links (
    line_user_id text references gf_line_auth_identities, role_type text, subject_id text, status text,
    verified_at timestamptz, primary key(line_user_id, role_type, subject_id)
  );
  create unique index subject_active on gf_line_auth_role_links(role_type,subject_id) where status='active';
  create table gf_driver_self_registration_staging (
    line_user_id text unique, claimed_driver_id text, full_name text not null check(length(full_name)<=80),
    phone_number text, email text, status text, updated_at timestamptz
  );
  create table gf_line_driver_profile_settings (
    driver_id text primary key references gf_driver_match_master_prod, name_kana text, referral_source text,
    company_name text, preferred_contact_method text, emergency_contact_name text,
    emergency_contact_phone text check(emergency_contact_phone ~ '^0[0-9]{9,10}$'),
    setup_completed boolean default false, updated_at timestamptz
  );
  create table gf_line_driver_profile_sync_queue (
    driver_id text primary key, updated_at timestamptz, synced_at timestamptz, last_error text
  );
  create table gf_reception_access(email text,role text,enabled boolean);
  insert into gf_reception_access values ('staff@example.invalid','staff',true);
`;

function mockSupabase(pg, files){
  const query = (table) => {
    let columns = '*', data, operation, max, singular = false;
    const where = [], order = [], params = [];
    const bind = value => '$' + params.push(value);
    const api = {
      select(value){columns=value;return api;},
      insert(value){operation='insert';data=value;return api;},
      update(value){operation='update';data=value;return api;},
      eq(field,value){where.push(field+'='+bind(value));return api;},
      lte(field,value){where.push(field+'<='+bind(value));return api;},
      is(field,value){assert.equal(value,null);where.push(field+' is null');return api;},
      not(field,op,value){assert.equal(op,'is');assert.equal(value,null);where.push(field+' is not null');return api;},
      or(value){
        assert.match(value,/^ends_at\.is\.null,ends_at\.gt\./);
        where.push('(ends_at is null or ends_at>'+bind(value.slice('ends_at.is.null,ends_at.gt.'.length))+')');
        return api;
      },
      order(field,{ascending}){order.push(field+(ascending?' asc':' desc'));return api;},
      limit(n){max=n;return api;},
      single(){singular=true;return api;},
      maybeSingle(){singular=true;return api;},
      then(resolve,reject){
        const filter=where.length?' where '+where.join(' and '):'';
        let sql='select '+columns+' from '+table+filter+(order.length?' order by '+order.join(','):'')+(max?' limit '+max:'');
        if(operation==='insert'){
          sql='insert into '+table+'('+Object.keys(data).join(',')+') values ('+
            Object.values(data).map(bind).join(',')+') returning '+columns;
        }else if(operation==='update'){
          sql='update '+table+' set '+Object.entries(data).map(([key,value])=>key+'='+bind(value)).join(',')+
            filter+' returning '+columns;
        }
        return pg.query(sql,params).then(({rows})=>({data:singular?(rows[0]||null):rows,error:null}),
          error=>({data:null,error})).then(resolve,reject);
      }
    };
    return api;
  };
  return {
    from:query,
    rpc(name, params){
      return {single:()=>receive(true),then:(resolve,reject)=>receive(false).then(resolve,reject)};
      async function receive(single){
        const values=Object.values(params);
        try{
          const {rows}=await pg.query('select * from '+name+'('+values.map((_,i)=>'$'+(i+1)).join(',')+')',values);
          return {data:single?rows[0]:rows[0][name],error:null};
        }catch(error){return {data:null,error};}
      }
    },
    auth:{getUser:async token=>token==='staff-fixture'?({data:{user:{email:'staff@example.invalid'}}}):({data:{user:null}})},
    storage:{from:()=>({
      upload:async (key,bytes,{contentType})=>{
        if(files.has(key))return {error:new Error('exists')};
        files.set(key,new Blob([bytes],{type:contentType}));
        return {error:null};
      },
      download:async key=>({data:files.get(key),error:!files.has(key)}),
      remove:async keys=>{for(const key of keys)files.delete(key);return {error:null};}
    })}
  };
}
function loadEdge(source,db) {
  let handler;
  const env={SUPABASE_URL:'https://supabase.fixture.invalid',SUPABASE_SERVICE_ROLE_KEY:'fixture-value',
    GF_FAST_PROD_INTAKE_SECRET:secret,GF_CONTACT_SYNC_TOKEN:secret};
  const code=stripTypeScriptTypes(readFileSync(source,'utf8').replace(/^import .*;\r?\n/m,''));
  runInNewContext(code,{
    Deno:{env:{get:key=>env[key]},serve:fn=>{handler=fn;}},createClient:()=>db,
    fetch:async (url,{body})=>{
      assert.equal(url,'https://api.line.me/oauth2/v2.1/verify');
      assert.equal(body.get('client_id'),'2012058414');
      const token=body.get('id_token');
      if(!['a'.repeat(100),'b'.repeat(100)].includes(token))return new Response('',{status:401});
      return Response.json({sub:token.startsWith('a')?line:outsider,iss:'https://access.line.me',
        aud:'2012058414',exp:Date.now()/1000+120});
    },
    TextEncoder,TextDecoder,Response,Blob,URL,URLSearchParams,AbortSignal,Uint8Array,crypto,console
  },{filename:source});
  return handler;
}
const send = (handler, body, {suffix='', token='', kind='', mime='application/json'}={}) =>
  handler(new Request('https://supabase.fixture.invalid/'+suffix,{
    method:'POST',headers:{origin,'content-type':mime,authorization:token?'Bearer '+token:'','x-document-type':kind},
    body:mime==='application/json'?JSON.stringify(body):body
  }));
const signed = (requestId, receipt, lineUserId, residentMethod) => {
  const timestamp=Math.floor(Date.now()/1000),nonce=randomUUID();
  const signature=createHmac('sha256',secret).update([timestamp,nonce,requestId,receipt,lineUserId,residentMethod].join('\n')).digest('hex');
  return {timestamp,nonce,requestId,receipt,lineUserId,residentMethod,signature};
};

test('dummy receipt through real migration, registration, Drive worker and notices',async()=>{
  const pg = new PGlite();
  try{
    await pg.exec(sqlFixture);
    for(const name of ['20261130151500_gf_vehicle_fast_intake_prod.sql','20261201120000_gf_supabase_first_intake_payload.sql']){
      await pg.exec(readFileSync('supabase/migrations/'+name,'utf8'));
    }
    await pg.exec(readFileSync(path.join(mypage,'supabase/migrations/202611250001_driver_notices.sql'),'utf8'));
    const files = new Map(), db=mockSupabase(pg,files);
    const upload=loadEdge(phase('.','gf-fast-upload-prod'),db);
    const worker=loadEdge(phase('.','gf-fast-drive-worker-prod'),db);
    const registration=loadEdge(phase(mypage,'gf-driver-self-registration-staging'),db);
    const notices=loadEdge(phase(mypage,'gf-line-driver-vehicles-detail-review'),db);
    const staff=loadEdge(phase(mypage,'gf-driver-notice-admin-review'),db);
    const myToken='a'.repeat(100),foreignToken='b'.repeat(100);
    const receipt='GF-20261201220000-000000000001', requestId='c'.repeat(64);
    const issue=async(owner,method,req=requestId,id=receipt)=>
      send(upload,signed(req,id,owner,method),{suffix:'?action=issue'});
    const session=await (await issue(line,'upload')).json();
    assert.equal(session.receipt,receipt);
    assert.equal((await issue(outsider,'upload')).status,409);
    const transfer=(kind,bytes,mime)=>send(upload,bytes,{suffix:'?action=upload',token:session.upload_token,kind,mime});
    for(const kind of ['license_front','license_back'])assert.equal((await transfer(kind,dummyJpeg,'image/jpeg')).status,201);
    const accept=token=>send(upload,payload,{suffix:'?action=accept',token});
    assert.equal((await accept(session.upload_token)).status,409);
    assert.equal((await transfer('resident_pdf',dummyPdf,'application/pdf')).status,201);
    const [accepted, concurrent]=await Promise.all([accept(session.upload_token),accept(session.upload_token)])
      .then(responses=>Promise.all(responses.map(response=>response.json())));
    assert.deepEqual(concurrent,accepted);
    assert.deepEqual(accepted,{ok:true,accepted:true,receipt,driver_id:'D800000',sheet_status:'pending'});
    assert.equal((await pg.query('select count(*)::int as n from gf_line_auth_role_links')).rows[0].n,0);

    const prefill=async token=>(await send(registration,{action:'prefill',line_id_token:token})).json();
    assert.equal((await prefill(foreignToken)).intake,null);
    assert.equal((await send(registration,{action:'prefill',line_id_token:'z'.repeat(100)})).status,401);
    assert.equal((await prefill(myToken)).intake.profile.company,'検証会社');
    const confirm=(token,rcpt=receipt)=>send(registration,{action:'confirm_intake',line_id_token:token,receipt:rcpt,
      missing:{kana:'ケンショウ タロウ',area:'千葉',company:'変更されない',preferredContact:'line'}});
    assert.equal((await confirm(foreignToken)).status,409);
    assert.equal((await confirm(myToken)).status,200);
    assert.equal((await confirm(myToken)).status,200);
    assert.deepEqual((await pg.query('select subject_id from gf_line_auth_role_links')).rows,[{subject_id:'D800000'}]);
    assert.deepEqual((await pg.query('select name_kana,company_name,operating_area from gf_line_driver_profile_settings')).rows,
      [{name_kana:'ケンショウ タロウ',company_name:'検証会社',operating_area:'千葉'}]);

    const bridge=(action,extra={})=>send(worker,{action,receipt,requestId,...extra},{token:secret});
    assert.equal((await send(worker,{action:'payload',receipt,requestId},{token:'bad'})).status,401);
    const work=await (await bridge('payload')).json();
    assert.equal(work.driverId,accepted.driver_id);
    assert.equal(work.payload.area,'千葉');
    assert.deepEqual(new Uint8Array(await (await bridge('read',{kind:'license_front'})).arrayBuffer()),dummyJpeg);
    const driveFolderUrl='https://drive.google.com/drive/folders/dummy-folder';
    assert.equal((await bridge('cleanup',{driveFolderUrl})).status,409);
    assert.equal((await bridge('sheet_ack',{sheetStatus:'synced'})).status,200);
    assert.equal((await bridge('cleanup',{driveFolderUrl})).status,200);
    assert.equal((await bridge('cleanup',{driveFolderUrl})).status,200);
    assert.equal((await pg.query('select drive_status from gf_vehicle_fast_intake_jobs')).rows[0].drive_status,'completed');
    assert.equal(files.size,0);
    const resumed=await (await issue(line,'upload',requestId,'GF-20261201221111-000000000009')).json();
    assert.equal(resumed.receipt,receipt);
    assert.equal(resumed.documents_already_accepted,true);
    const repeated=await (await accept(resumed.upload_token)).json();
    assert.equal(repeated.driver_id,accepted.driver_id);
    assert.equal(repeated.sheet_status,'synced');
    const changed=await send(upload,{...payload,company:'変更'},{suffix:'?action=accept',token:resumed.upload_token});
    assert.equal(changed.status,409);
    assert.equal((await pg.query('select count(*)::int as n from gf_vehicle_fast_intake_jobs')).rows[0].n,1);

    const save=(body,starts_at,ends_at,enabled=true)=>send(staff,{action:'save',body,starts_at,ends_at,enabled},{token:'staff-fixture'});
    const past='2000-01-01T00:00:00Z',future='2099-01-01T00:00:00Z';
    assert.equal((await save('公開中',past,null)).status,200);
    assert.equal((await save('非表示',past,null,false)).status,200);
    assert.equal((await save('掲載前',future,null)).status,200);
    assert.equal((await save('掲載終了',past,'2000-01-02T00:00:00Z')).status,200);
    assert.deepEqual(await (await send(notices,{action:'notices',line_id_token:myToken})).json(),{notices:['公開中']});
    assert.equal((await send(notices,{action:'notices',line_id_token:foreignToken})).status,403);

    const prior=await (await issue(line,'mail','d'.repeat(64),'GF-20261201220000-000000000002')).json();
    for(const kind of ['license_front','license_back']){
      assert.equal((await send(upload,dummyJpeg,{suffix:'?action=upload',token:prior.upload_token,kind,mime:'image/jpeg'})).status,201);
    }
    const next=await (await accept(prior.upload_token)).json();
    assert.equal(next.driver_id,accepted.driver_id);
    const conflict=await (await issue(outsider,'mail','e'.repeat(64),'GF-20261201220000-000000000003')).json();
    for(const kind of ['license_front','license_back']){
      assert.equal((await send(upload,dummyJpeg,{suffix:'?action=upload',token:conflict.upload_token,kind,mime:'image/jpeg'})).status,201);
    }
    assert.deepEqual(await (await accept(conflict.upload_token)).json(),{error:'intake_driver_review'});
    assert.equal((await pg.query('select count(*)::int as n from gf_driver_match_master_prod')).rows[0].n,1);
    assert.equal((await pg.query("select has_function_privilege('anon','gf_fast_accept_vehicle_intake(uuid,text,jsonb)','execute') as allowed")).rows[0].allowed,false);
  }finally{await pg.close();}
});
