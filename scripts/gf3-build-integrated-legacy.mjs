import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import vm from 'node:vm';
import { boundaries, staffReads } from './gf3-readonly-boundaries.mjs';

const [source, destination] = process.argv.slice(2).map(path => resolve(path));
if (!source || !destination) throw Error('Usage: node scripts/gf3-build-integrated-legacy.mjs SOURCE NEW_OUTPUT');

const files = new Map();
for (const name of readdirSync(source)) {
  if (/\.(js|html)$/.test(name)) files.set(name.replace(/\.js$/, '.gs'), readFileSync(join(source, name), 'utf8'));
}

const settingsFile = '00_共通設定.gs';
const settings = files.get(settingsFile).replace(/\r\n/g, '\n');
const originalContract = /function 契約情報を取得する_\(ClientID\) \{[\s\S]*?(?=^function 現在の契約情報を取得する_)/m;
if (!originalContract.test(settings)) throw Error(`Unexpected contract source shape in ${settingsFile}`);
files.set(settingsFile, settings
  .replace(/^  契約ライセンススプレッドシートID:.*\n/m, '')
  .replace(/^  (?:利用者管理|車両状況):.*\n/gm, '')
  .replace(/^const (?:利用者管理|車両状況)の列 = \[[\s\S]*?^\];\n/gm, '')
  .replace(originalContract, `function 契約情報を取得する_(ClientID) {
  const properties = PropertiesService.getScriptProperties();
  const bookId = properties.getProperty('GF3_APPROVED_BOOK_ID');
  const folderId = properties.getProperty('GF3_INTEGRATED_VALIDATION_DRIVE_ROOT');
  const owner = properties.getProperty('GF3_DOCUMENT_UI_OWNER_EMAIL');
  if (properties.getProperty('GF3_VALIDATION_ENABLED') !== 'true' ||
      properties.getProperty('GF3_EXPECTED_SCRIPT_ID') !== ScriptApp.getScriptId() ||
      bookId !== '1WvKxm91E98FoCpge1d_iwmb9RDRhATrSgxR2K7rjAn0' ||
      folderId !== '1WMPFMkP292gilphGsqbTV8God81x7AiM' || !owner ||
      Session.getEffectiveUser().getEmail() !== owner ||
      Session.getActiveUser().getEmail() !== owner || ClientID !== システム設定.ClientID) {
    throw Error('gf3_integrated_validation_contract_denied');
  }
  return {ClientID, 会社名:'GOLD FIRST 検証専用', ステータス:'ACTIVE',
    対象スプレッドシートID:bookId, Drive親フォルダID:folderId};
}

`));

const replacements = new Set();
for (const kind of ['setup', 'sync', 'media', 'document']) {
  const stage = mkdtempSync(join(tmpdir(), `gf3-integrated-${kind}-`));
  const builder = new URL(`./gf3-build-legacy-${kind}-cutover.mjs`, import.meta.url);
  execFileSync(process.execPath, [resolve(import.meta.dirname, basename(builder.pathname)), source, stage], { stdio: 'inherit' });
  for (const name of readdirSync(stage)) {
    if (replacements.has(name)) throw Error(`Conflicting replacement ${name}`);
    replacements.add(name);
    files.set(name, readFileSync(join(stage, name), 'utf8'));
  }
}

const review = name => readFileSync(new URL(`../integrations/gas/review/${name}`, import.meta.url), 'utf8');
const required = new Set();
for (const code of files.values()) {
  for (const [name] of code.matchAll(/\bGF3_[A-Za-z0-9_]+(?=\s*\()/g)) required.add(name);
}
const modules = readdirSync(new URL('../integrations/gas/review/', import.meta.url)).filter(name => name.endsWith('.gs'));
const localFunctions = new Set();
const declarations = code => Array.from(code.matchAll(/^function\s+([^\s(]+)\s*\(/gm), match => match[1]);
for (const code of files.values()) for (const name of declarations(code)) localFunctions.add(name);

// Attach uniquely identifiable dependencies only. Report ambiguities for review.
for (const name of required) {
  if (localFunctions.has(name)) continue;
  const candidates = modules.filter(module => declarations(review(module)).includes(name));
  if (candidates.length !== 1) continue;
  const module = candidates[0];
  const code = review(module);
  if (declarations(code).some(entry => localFunctions.has(entry))) continue;
  files.set(module, code);
  for (const entry of declarations(code)) localFunctions.add(entry);
  for (const [call] of code.matchAll(/\bGF3_[A-Za-z0-9_]+(?=\s*\()/g)) required.add(call);
}

const definitions = new Map();
const legacy = [];
const externalAccess = [];
const scripts = [];
for (const [file, code] of files) {
  if (!file.endsWith('.gs')) continue;
  scripts.push(code);
  for (const name of declarations(code)) {
    if (!definitions.has(name)) definitions.set(name, []);
    definitions.get(name).push(file);
  }
  let entry;
  code.split(/\r?\n/).forEach((line, index) => {
    entry = declarations(line)[0] || entry;
    const location = { file, line: index + 1 };
    if (/シート名\s*\.\s*(?:車両状況|利用者管理)|(?:getSheetByName|必須シートを取得する_)\([^)]*['"](?:車両状況|利用者管理)['"]/.test(line)) legacy.push(location);
    if (/\b(?:openById|getFolderById|getCalendarById|newTrigger)\s*\(|\bUrlFetchApp\s*\./.test(line)) externalAccess.push({...location, entry});
  });
}
const duplicates = Object.fromEntries([...definitions].filter(([, hits]) => hits.length > 1));
const unresolved = [...required].filter(name => !definitions.has(name)).sort();
for (const item of externalAccess) {
  const boundary=boundaries[item.entry];
  if (!boundary) throw Error(`Unclassified external access: ${item.file}:${item.line}`);
  [item.category,,item.effect]=boundary;
}
for (const [entry,[,count]] of Object.entries(boundaries)) {
  if (externalAccess.filter(item=>item.entry===entry).length!==count) throw Error(`Unexpected external call count: ${entry}`);
}
externalAccess.unshift({file:settingsFile,entry:'契約情報を取得する_',category:'B',effect:'本番契約台帳参照を削除。検証台帳への接続に置換'});
if (Object.keys(duplicates).length || unresolved.length || legacy.length) throw Error(JSON.stringify({duplicates,unresolved,legacy}));

for (const [file,code] of files) {
  if (!file.endsWith('.gs')) continue;
  files.set(file,code.replace(/^function\s+([^\s(]+)\s*\(([^)]*)\)\s*\{/gm,(declaration,name,args)=>{
    if (name==='doGet') return 'function doGet(e){return GF3_IntegratedGet_(e);}\nfunction GF3_LegacyStaffPage_(){';
    if (name==='doPost') return 'function doPost(e){return GF3_PagesPost_(e);}\nfunction GF3_LegacyWebhookDisabled_(){GF3_IntegratedUnavailable_("LINE","C");';
    if (name==='対象スプレッドシートを開く_') return declaration+'\n  return GF3_IntegratedReadBook_();\n}\nfunction GF3_LegacyUnusedWorkbook_(){';
    if (staffReads.has(name)) return declaration+'\n  GF3_RequireIntegratedOwner_();';
    const category=boundaries[name]?.[0];
    if (!category && name.endsWith('_')) return declaration;
    return declaration+`\n  GF3_IntegratedUnavailable_(${JSON.stringify(name)},${JSON.stringify(category||'C')});`;
  }));
}
const mobileRead=review('GF3_MobileReadApi.gs');
const mobileHtml=review('GF3_MobileManagement.html');
const vehicleHeaders=mobileHtml.match(/^const VEHICLE_HEADERS = (\[[\s\S]*?^\]);/m)?.[1];
if(!vehicleHeaders || !Array.isArray(JSON.parse(vehicleHeaders)))throw Error('Missing Ver.9 vehicle headers');
files.set('GF3_MobileManagement.html',mobileHtml.replace('data-gf3-host="true"','data-gf3-host="true" data-gf3-read-only="true"'));
files.set('GF3_IntegratedReadOnly.gs',review('GF3_IntegratedReadOnly.gs')+'\n'+
  `const GF3_INTEGRATED_VEHICLE_HEADERS_=${vehicleHeaders};\n`+
  mobileRead.slice(mobileRead.indexOf('function GF3_MobileVehicleRows_'),mobileRead.indexOf('function GF3_MobileVehicleLinks_')));
const section=(source,start,end)=>{
  const first=source.indexOf('function '+start+'(');
  const last=end ? source.indexOf('function '+end+'(',first+1) : source.length;
  if(first<0||last<=first)throw Error('Unexpected validation source section: '+start);
  return source.slice(first,last);
};
const sourceSnapshot=review('GF3_FixtureSnapshot.gs');
const sourceStorage=review('GF3_ActualStorageClient.gs');
const assignment=readFileSync(new URL('../integrations/gas/172_GF138_名変待ち連携.gs',import.meta.url),'utf8');
const syncHistory=readFileSync(new URL('../integrations/gas/GFA3_SyncHistoryClient.gs',import.meta.url),'utf8');
const syncValidation=readFileSync(new URL('../integrations/gas/bundles/GF3_SyncValidationBundle.gs',import.meta.url),'utf8');
if(!syncHistory.includes("ScriptApp.getScriptId() !== '1h5czlOaSO0WeERVDxiGajVipVL4PAVyWPdaIB0kGVZsR11GMU12JwEE-'"))
  throw Error('Unexpected validation history guard');
const vehicleFields=section(sourceSnapshot,'GF3_SaveFixtureFolderNote','GF3_MobileManagementDoGet_')
  .replace(/return (GF3_SaveFixtureVehicleField_\([^;]+\));/g,'return GF3_IntegratedRefreshAfterVehicleEdit_($1);');
files.set('GF3_IntegratedFixtureWrite.gs',[
  review('GF3_IntegratedFixtureWrite.gs'),section(syncValidation,'GF3_Columns_','GF3_GF_SyncStorageTest_'),
  vehicleFields,section(sourceSnapshot,'GF3_CheckFixtureAssignment'),
  section(assignment,'GFA_割当照合行_','GFA_割当照合シート_'),
  syncHistory.replace("ScriptApp.getScriptId() !== '1h5czlOaSO0WeERVDxiGajVipVL4PAVyWPdaIB0kGVZsR11GMU12JwEE-'",'!GF3_IntegratedFixtureWritesEnabled_()'),
  review('GF3_FixtureProgress.gs'),review('GF3_ReturnHistoryPlan.gs'),review('GF3_ActualPlan.gs'),
  review('GF3_ActualFixtureWorker.gs'),
  section(sourceStorage,'GF3_AssertActualWriteEnabled_','スマホ用車両予定一覧を取得する')
    .replace("if(props.getProperty('GF3_VALIDATION_ENABLED')", "if(!GF3_IntegratedFixtureWritesEnabled_()||props.getProperty('GF3_VALIDATION_ENABLED')")
    .replace("if(action==='ledger-sync'&&props.getProperty('GF3_LEDGER_SYNC_TEST_ENABLED')!=='true')", "if(action==='ledger-sync'&&!GF3_IntegratedFixtureWritesEnabled_())")
    .replace('const book=GF3_DocumentUiOwner_();','const book=GF3_OpenIntegratedFixtureBook_();'),
  section(sourceStorage,'GF3_ReadActualDeliveryMonths','GF3_ActualHealth')
    .replace('GF3_ActualDeliveryMonths_(GF3_DocumentUiOwner_())','GF3_ActualDeliveryMonths_(GF3_OpenIntegratedFixtureBook_())'),
  review('GF3_LedgerFixtureSync.gs').split('function GF3_OnLedgerFixtureEdit')[0],
  section(review('GF3_LedgerFixtureSync.gs'),'GF3_RefreshFixtureProjections_','GF3_RefreshLedgerFixtureSync'),
  review('GF3_MonthlyDelivery.gs').split('function GF3_InstallMonthlyDelivery')[0],
].join('\n'));
files.set('GF3_PagesBridge.gs',review('GF3_PagesBridge.gs'));
files.set('GF3_PagesOwnerQueue.gs',review('GF3_PagesOwnerQueue.gs'));
const runtime=[...files].filter(([name])=>name.endsWith('.gs')).map(([,code])=>code).join('\n;\n');
new vm.Script(runtime, { filename: 'gf3-integrated-legacy.gs' });
const runtimeFunctions=declarations(runtime);
const runtimeDuplicates=runtimeFunctions.filter((name,index)=>runtimeFunctions.indexOf(name)!==index);
const runtimeUnresolved=[...new Set([...runtime.matchAll(/\b(?:GF3|GFA3|GFA)_[\p{L}\p{N}_]+(?=\s*\()/gu)].map(([name])=>name))]
  .filter(name=>!runtimeFunctions.includes(name));
if(runtimeDuplicates.length||runtimeUnresolved.length)throw Error(JSON.stringify({runtimeDuplicates,runtimeUnresolved}));
files.set('appsscript.json',JSON.stringify({timeZone:'Asia/Tokyo',runtimeVersion:'V8',exceptionLogging:'STACKDRIVER',
  webapp:process.argv[4]==='--pages-bridge'?{executeAs:'USER_DEPLOYING',access:'ANYONE_ANONYMOUS'}:{executeAs:'USER_ACCESSING',access:'MYSELF'},
  oauthScopes:['https://www.googleapis.com/auth/spreadsheets','https://www.googleapis.com/auth/userinfo.email',
    'https://www.googleapis.com/auth/script.external_request'],
  dependencies:{enabledAdvancedServices:[{userSymbol:'Sheets',version:'v4',serviceId:'sheets'}]}},null,2)+'\n');
mkdirSync(destination);
for (const [name, code] of files) writeFileSync(join(destination, name), code);
// The legacy manifest and clasp binding never enter the build.
const report = { scripts: scripts.length, files: files.size, duplicates, unresolved, legacy, externalAccess };
writeFileSync(join(destination, 'integration-audit.json'), JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify(report));
