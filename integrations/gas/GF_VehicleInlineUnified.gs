// Call from existing GF_SB_統合同期 before reverse vehicle synchronization.
// Do not install a separate trigger. Keep disabled until integration tests pass.
function GF_VehicleInlineUnified_run_(){
 const p=PropertiesService.getScriptProperties();
 if(p.getProperty('GF_VEHICLE_INLINE_SYNC_ENABLED')!=='true')return {enabled:false};
 const ledger=GF_VehicleInlineSync_run_();
 if(!ledger||ledger.ok!==true)return {enabled:true,ok:false,phase:'ledger',ledger:ledger};
 const documents=GF_VehicleInlineDocuments_run_();
 return {enabled:true,ok:!!documents&&documents.synced!==false,ledger:ledger,documents:documents};
}
