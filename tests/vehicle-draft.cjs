const vm=require('node:vm'),assert=require('node:assert/strict'),fs=require('node:fs');
const src=fs.readFileSync('vehicle-request.html','utf8').split('const draft = (()=>{')[1].split('</script>')[0];
let row=null,entry='a'.repeat(64),fail=false;
const el=()=>({style:{},value:'',checked:false,append(){},lastElementChild:{},firstElementChild:{nextElementSibling:{}},buttons:[{},{}],querySelector(){return this.buttons[0]},querySelectorAll(){return this.buttons},remove(){}});
async function open(){
 const elements={},pages=Array.from({length:5},el);
 const by=id=>elements[id]??=el();
 const ctx={location:{search:'?gf_entry='+entry},URLSearchParams,AbortSignal,clearTimeout,setTimeout:(f,t)=>t===12000?null:setTimeout(f,t),
 window:{addEventListener(){},liff:{getIDToken:()=> 'mock'}},liffInitialized:Promise.resolve(),gfSubmitting:false,
 document:{createElement:el,getElementById:by,addEventListener(){}},showPage:n=>{ctx.page=n;ctx.api.change(n)},deliveryChoiceChanged(){},startChoiceChanged(){},confirm:()=>true,
 fetch:async(url,opt)=>{
   const {op,revision,fields}=JSON.parse(opt.body);
   assert(!url.includes(entry));
   if(fail)return {ok:false};
   if(op==='save')row={fields,revision:'test',saved_at:new Date().toISOString()};
   if(op==='discard')row=null;
   return {ok:true,json:()=>({ok:true,data:op==='discard'?{removed:true}:row})}
 }};
 Object.assign(by('vehicleForm'),{querySelectorAll:s=>s==='.page'?pages:[],before:p=>ctx.panel=p,addEventListener(k,f){ctx[k]=f}});
 vm.runInNewContext('this.api=(()=>{'+src,ctx);await ctx.api.open();return {ctx,by}
}
(async()=>{
 const {ctx,by}=await open();assert(ctx.api.active);
 by('name').value='TEST';by('contractConfirmed').checked=true;by('residentFile').value='TEST.pdf';
 ctx.api.change(5);ctx.input({target:{id:'name'}});
 await new Promise(r=>setTimeout(r,950));
 assert.equal(row.fields.name,'TEST');assert.equal(row.fields.page,'5');
 assert(!('contractConfirmed' in row.fields));assert(!JSON.stringify(row).includes('TEST.pdf'));
 entry='b'.repeat(64);
 const again=await open();assert(!again.ctx.api.active);
 again.ctx.panel.buttons[0].onclick();
 assert.equal(again.by('name').value,'TEST');assert.equal(again.ctx.page,3);
 assert(!again.by('contractConfirmed').checked);assert.equal(again.by('residentFile').value,'');
 fail=true;assert.equal(await again.ctx.api.flush(),null);assert(row);fail=false;
 const fresh=await open();fresh.ctx.confirm=()=>false;await fresh.ctx.panel.buttons[1].onclick();assert(row);
 fresh.ctx.confirm=()=>true;await fresh.ctx.panel.buttons[1].onclick();assert(!row);
 console.log('UI draft checks passed')
})()