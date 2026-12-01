import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';

const source = readFileSync(new URL('../gas/fast-intake-prod/GF_FAST_本番車両依頼.gs', import.meta.url), 'utf8');
const handler = source.slice(source.indexOf('function GF_FAST_PROD_車両依頼送信_'), source.indexOf('function GF_FAST_PROD_ドライバー連携_'));

test('受付完了はSupabaseの書類確認・受付保存・DriverID確定の後に返す', () => {
  const accept = source.slice(source.indexOf('function GF_FAST_PROD_仮保存_'),source.indexOf('function GF_FAST_PROD_転送API_'));
  assert.ok(accept.indexOf("data.verified!==true") < accept.indexOf("action=accept"));
  assert.match(accept, /accepted\.driver_id/);
  assert.ok(handler.indexOf('GF_FAST_PROD_仮保存_(') < handler.indexOf('受付が完了しました'));
  assert.doesNotMatch(handler, /GF_FAST_PROD_STORE_本番受付保存_|GF_FAST_PROD_受付済_|SpreadsheetApp/);
});

test('receipt is stable for retries of the same form request', () => {
  const receipt = source.slice(source.indexOf('function GF_FAST_PROD_受付番号_'), source.indexOf('function GF_FAST_PROD_仮保存_'));
  assert.match(receipt, /GF_FAST_PROD_RECEIPT_/);
  assert.match(receipt, /props\.getProperty\(key\)/);
  assert.match(receipt, /props\.setProperty\(key,receipt\)/);
});

test('Drive transfer remains outside the customer response path', () => {
  assert.ok(handler.indexOf('GF_FAST_PROD_後処理') < 0);
  assert.ok(handler.indexOf('GF_FAST_PROD_DOCS_本番書類保存_') < 0);
});

test('作業失敗後は同じDriverIDで再試行し、検証済みDrive書類だけ一時保存を削除する', async () => {
  const {runInNewContext} = await import('node:vm');
  const requestId='c'.repeat(64), receipt='GF-20261201220000-000000000001';
  const key='GF_FAST_PROD_JOB_'+receipt;
  const data=new Map([['GF_FAST_PROD_ENABLED','YES'],[key,JSON.stringify({requestId,receipt,method:'mail'})]]);
  const calls=[];
  const req={getRange(_row,column){
    return {getDisplayValue:()=>column===19?'https://drive.google.com/drive/folders/example':'準備済み'};
  }};
  const line={getRange:()=>({getDisplayValue:()=> 'U'+'a'.repeat(32)})};
  const ctx={
    PropertiesService:{getScriptProperties:()=>({
      getProperty:key=>data.get(key),getProperties:()=>Object.fromEntries(data),
      setProperty:(key,value)=>data.set(key,value),deleteProperty:key=>data.delete(key),
    })},
    LockService:{getUserLock:()=>({tryLock:()=>true,releaseLock(){}})},
    Utilities:{base64Encode:()=> 'fixture'},
    console:{warn(){}},
  };
  runInNewContext(source,ctx);
  let ready=false, fail=true;
  ctx.GF_FAST_PROD_シート受付確保_=job=>{job.driverId='D800000';return {req,line,row:2,lineRow:2};};
  ctx.GF_FAST_PROD_ドライバー連携_=job=>{assert.equal(job.driverId,'D800000');calls.push('driver');};
  ctx.GF_FAST_PROD_Drive確認_=()=>ready;
  ctx.GF_FAST_PROD_転送API_=(action,job,kind,folder)=>{
    assert.equal(job.receipt,receipt);
    if(action==='read'){
      calls.push(kind);
      return {getBlob:()=>({getContentType:()=> 'image/jpeg',getBytes:()=> [1,2,3]})};
    }
    assert.equal(action,'cleanup');
    assert.equal(folder,'https://drive.google.com/drive/folders/example');
    assert.ok(ready);
    calls.push(action);
  };
  ctx.GF_FAST_PROD_DOCS_本番書類保存_=()=>{
    calls.push('pdf');
    if(fail)throw Error('temporary_failure');
    ready=true;
  };
  ctx.GF_FAST_PROD_後処理();
  assert.deepEqual(calls,['driver','license_front','license_back','pdf']);
  const pending=JSON.parse(data.get(key));
  assert.equal(pending.attempt,1);
  assert.ok(pending.next>Date.now());
  data.set(key,JSON.stringify({...pending,next:0}));
  fail=false;
  ctx.GF_FAST_PROD_後処理();
  assert.deepEqual(calls.slice(4),['license_front','license_back','pdf','cleanup','driver']);
  assert.equal(data.has(key),false);
});

test('GASの通常発番はSupabaseのDriverIDを最大値に含めない',async()=>{
  const {runInNewContext}=await import('node:vm');
  const helper=readFileSync(new URL('../gas/fast-intake-prod/30_車両同期_発番関数差し替え.txt',import.meta.url),'utf8');
  const ctx={
    列番号を取得する_:()=>1,正規表現用にエスケープする_:x=>x,
    PropertiesService:{getScriptProperties:()=>({getProperty:()=> '183'})},
  };
  runInNewContext(helper,ctx);
  const workbook={getLastRow:()=>4,getRange:()=>({getDisplayValues:()=>[['D000180'],['D800000'],['D999999']]})};
  assert.equal(ctx.次のIDを発番する_(workbook,'DriverID',{接頭文字:'D',桁数:6}),'D000184');
});
