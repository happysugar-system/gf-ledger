import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import vm from 'node:vm';

const [source,destination]=process.argv.slice(2);
if(!source||!destination)throw Error('Usage: node scripts/gf3-build-legacy-document-cutover.mjs SOURCE OUTPUT');
let code=readFileSync(resolve(source,'95_初期書類取込.js'),'utf8').replace(/\r\n/g,'\n');
function replaceOnce(pattern,replacement){
 if([...code.matchAll(new RegExp(pattern.source,'gm'))].length!==1)throw Error('Unexpected source shape: '+pattern.source);
 code=code.replace(pattern,replacement);
}

replaceOnce(/^(      const vehicle =\s*group.vehicle;\s*const driver =\s*group.driver;)/m,
 '$1\n      GF3_ReadInitialDocumentTarget_(ss,vehicle.id,driver.id);');
replaceOnce(/^      初期書類_PDF_\(\s*\[\s*group.車検証,/m,
 '      const initialPdf=初期書類_PDF_(\n        [\n          group.車検証,');
replaceOnce(/^      \[\s*group.車検証,\s*group.記録事項,\s*group.自賠責\s*\].forEach\(function\(file\) \{\s*file.setTrashed\(true\);\s*\}\);[\s\S]*?初期書類_利用者リンク_\([\s\S]*?^      \);/m,
 `      GF3_ApplyInitialDocumentLinks_(ss,vehicle.id,driver.id,[
        photoFolder.getUrl(),docsFolder.getUrl(),maintenanceFolder.getUrl(),initialPdf.getUrl()
      ]);
      [group.車検証,group.記録事項,group.自賠責].forEach(file=>file.setTrashed(true));`);
replaceOnce(/^function 初期書類_利用者リンク_\([\s\S]*?(?=^function 初期書類_行リンク_\()/m,'');
if(/getSheetByName\(\s*['"](?:車両状況|利用者管理)['"]/.test(code))
 throw Error('Legacy sheet lookup remains in initial document import');
new vm.Script(code);
mkdirSync(destination,{recursive:true});
writeFileSync(resolve(destination,'95_初期書類取込.gs'),code);
writeFileSync(resolve(destination,'GF3_CanonicalInitialDocument.gs'),
 readFileSync(new URL('../integrations/gas/review/GF3_CanonicalInitialDocument.gs',import.meta.url)));
