/** Editor-only synthetic LINE intake integration test. No real documents. */
function GF_FAST_LINE受付一括検証() {
  const start = Date.now();
  if (GF_FAST_property_('GF_FAST_ISOLATED_TEST_ENABLED') !== 'true' ||
      GF_FAST_property_('GF_FAST_TEST_ENABLED') === 'true') throw Error('FAST_DIAG_FLAGS');
  const ss = GF_FAST_lineTestBook_();
  if (ss.getId() !== '1cyoGorl67jbSkdgSE3m2ofZF8TWh3-MhPaRNW2OyRcA') throw Error('FAST_DIAG_BOOK');
  const request = (Utilities.getUuid()+Utilities.getUuid()).replace(/-/g,'').toLowerCase();
  const user = 'U'+Utilities.getUuid().replace(/-/g,'').toLowerCase();
  const cache = CacheService.getScriptCache();
  const key = 'GF_FAST_TEST_ENTRY_'+request;
  // Synthetic 1x1 PNG; no personal data.
  const png = 'data:image/png;base64,' + GF_FAST_DIAG_PNG_();
  const p = {action:'gf_vehicle_submit_fast_test_v1',gf_entry:request,
    front:png,back:png,residentMethod:'mail',name:'高速受付架空連携診断',
    kana:'コウソクウケツケカクウシンダン',phone:'09000000000',
    referrer:'検証',company:'架空テスト',area:'検証地域',email:'gf-fast-diag@example.invalid',
    guarantorName:'架空緊急連絡先',guarantorPhone:'09000000001',
    guarantorEmail:'gf-fast-contact@example.invalid',deliveryWish:'未定',startWish:'未定'};
  const detail = ss.getSheetByName('車両依頼受付');
  const master = ss.getSheetByName('LINE受付管理');
  function count(sh,header,value) {
    const h=sh.getRange(1,1,1,sh.getLastColumn()).getDisplayValues()[0];
    const i=h.indexOf(header);
    if(i<0 || i!==h.lastIndexOf(header)) throw Error('FAST_DIAG_HEADER');
    return sh.getLastRow()<2?0:sh.getRange(2,i+1,sh.getLastRow()-1,1).getDisplayValues().filter(r=>r[0]===value).length;
  }
  try {
    cache.put(key,user,600);
    const t=Date.now();
    const first=GF_車両テスト送信_({parameter:p}).getContent();
    const a={complete:first.includes('vehicle-request-complete.html?receipt='),detail:count(detail,'受付識別子',request),master:count(master,'受付ID','TEST-FAST-'+request),ms:Date.now()-t};
    console.log(JSON.stringify({test:'fast_line_first',...a}));
    if(!a.complete || a.detail!==1 || a.master!==1) throw Error('FAST_DIAG_FIRST_FAILED');
    const t2=Date.now();
    const second=GF_車両テスト送信_({parameter:p}).getContent();
    const b={complete:second.includes('vehicle-request-complete.html?receipt='),detail:count(detail,'受付識別子',request),master:count(master,'受付ID','TEST-FAST-'+request),ms:Date.now()-t2};
    console.log(JSON.stringify({test:'fast_line_retry',...b}));
    if(!b.complete || b.detail!==1 || b.master!==1) throw Error('FAST_DIAG_RETRY_FAILED');
    console.log(JSON.stringify({test:'fast_line_integration',ok:true,ms:Date.now()-start}));
  } finally {cache.remove(key);}
}
function GF_FAST_DIAG_PNG_(){
  // Fixed synthetic 1x1 PNG, no external data.
  return 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jR1sAAAAASUVORK5CYII=';
}
