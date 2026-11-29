import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import test from 'node:test';
import vm from 'node:vm';

test('fast endpoint keeps staff authorization and bypasses queue for a current snapshot',async()=>{
  const origin='https://happysugar-system.github.io';
  const project='https://tgxrnrqxafytyqfwwsag.supabase.co';
  const data={vehicles:[],waiting:[],drivers:[],links:[]};
  let allowed=false,age=0,reads=0,handler;
  const client={auth:{getUser:async()=>({data:{user:{id:'staff-id'}}})},from:table=>{
    assert.equal(table,'gf3_pages_snapshot_review');
    reads++;
    return {select:()=>({eq:()=>({maybeSingle:async()=>({data:{payload:data,observed_at:new Date(Date.now()-age).toISOString()}})})})};
  }};
  const context={Date,performance,Response,AbortSignal,createClient:()=>client,
    fetch:async()=>Response.json([{access_granted:allowed}]),
    Deno:{env:{get:k=>k==='SUPABASE_URL'?project:'fixture-key'},serve:fn=>{handler=fn;}}};
  const src=readFileSync(new URL('../supabase/validation/gf3-staff-fast-review/index.ts',import.meta.url),'utf8');
  vm.runInNewContext(stripTypeScriptTypes(src).replace(/^import.*$/m,''),context);
  const request=()=>new Request(project,{method:'POST',headers:{origin,authorization:'Bearer fixture'},body:JSON.stringify({action:'snapshot'})});
  assert.equal((await handler(request())).status,403);
  assert.equal(reads,0);
  allowed=true;
  const response=await handler(request());
  assert.equal(response.status,200);
  assert.deepEqual((await response.json()).result,data);
  age=151000;
  assert.equal((await handler(request())).status,404);
});
