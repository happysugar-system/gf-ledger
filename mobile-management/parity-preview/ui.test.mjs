import {chromium} from 'playwright';
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import assert from 'node:assert/strict';
const root=new URL('./',import.meta.url);
const server=createServer(async(req,res)=>{
 const path=req.url==='/'?'index.html':req.url.slice(1);
 if(!['index.html','bridge.mjs','write-contract.mjs'].includes(path)){res.writeHead(404).end();return;}
 res.setHeader('Content-Type',path.endsWith('mjs')?'text/javascript':'text/html; charset=utf-8');
 res.end(await readFile(new URL(path,root)));
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const browser=await chromium.launch({...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{}),headless:true,args:['--no-sandbox']});
try{
 for(const viewport of [{width:390,height:844},{width:1200,height:900}]){
  const page=await browser.newPage({viewport});let errors=[],writes=0;
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('https://cdn.jsdelivr.net/**',route=>route.fulfill({contentType:'text/javascript',body:"window.supabase={createClient:()=>({auth:{getUser:async()=>({data:{user:{id:'fake'}}}),getSession:async()=>({data:{session:{access_token:'fake'}}})},rpc:async()=>({data:[{access_granted:true}]})})};"}));
  await page.route('https://tgxrnrqxafytyqfwwsag.supabase.co/**',async route=>{
   const u=new URL(route.request().url());if(route.request().method()==='POST'){writes++;return route.abort();}
   const body=u.pathname.endsWith('links-read')?{items:[]}:u.pathname.endsWith('read-preview')?{items:[{'受付ID':'123','氏名':'テストドライバー','ステータス':'名変待ち'}],history:[]}: {vehicles:[{vehicle_id:'V000001',vehicle_number:'87-84',vehicle_data:{'車体番号':'TEST-001','管轄':'大宮','管理区分':'通常管理','区分/ステータス':'空車','車種':'テスト車種','備考':'テスト','返却予定日':'2026-12-20','返却日':'','12点検予定日':'','12点検終了日':'','板金予定日':'','鈑金実施日':'','名変予定日':'','名義変更日':'','納車予定日':'','引渡し':''}}]};
   return route.fulfill({json:body,headers:{'Access-Control-Allow-Origin':'*'}});
  });
  page.on('dialog',d=>d.accept());
  await page.goto('http://127.0.0.1:'+server.address().port);
  await page.locator('#metricAll').getByText('1',{exact:true}).waitFor();
  await page.locator('#metricWait').getByText('1',{exact:true}).waitFor();
  await page.locator('#search').fill('878');assert.equal(await page.locator('#cars .car').count(),1);
  await page.locator('#search').fill('999');assert.equal(await page.locator('#cars .car').count(),0);
  await page.locator('#search').fill('');await page.locator('#cars .car').click();
  await page.getByRole('button',{name:'予定・実績',exact:true}).click();
  assert.deepEqual(await page.locator('#fields .field label').allTextContents().then(x=>x.slice(0,10)),['返却予定日','返却日','12点検予定日','12点検終了日','鈑金予定日','鈑金実施日','名変予定日','名変日','納車予定日','納車日']);
  await page.getByRole('button',{name:'基本情報',exact:true}).click();
  await page.locator('#fields input').filter({hasNot:page.locator('[disabled]')}).count();
  await page.locator('#addVehicleBtn').click();assert.equal(await page.locator('#addGroup').inputValue(),'通常管理');
  await page.locator('#addPlate').fill('12-34');await page.locator('#submitVehicleBtn').click();
  await page.locator('#addVehicleMessage').getByText(/保存していません/).waitFor();
  await page.locator('#cancelVehicleBtn').click();
  await page.locator('#viewWaiting').click();await page.locator('#waitingList').getByText('テストドライバー').waitFor();
  await page.locator('#waitingList select').selectOption('V000001');await page.locator('#waitingList').getByRole('button',{name:'この車両を割り当てる'}).click();
  await page.locator('#releaseNotice').getByText(/保存していません/).waitFor();
  assert.equal(writes,0);assert.deepEqual(errors,[]);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  console.log('PASS UI '+viewport.width+'px');
  await page.close();
 }
}finally{await browser.close();server.close();}
