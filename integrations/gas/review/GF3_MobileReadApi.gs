const GF3_MOBILE_READ_ROUTES_=['gf3-mobile-vehicles-read','gf3-mobile-namechange-read','gf3-mobile-vehicle-links-read'];

function GF3_MobileVehicleRows_(rows){
 return rows.map(row=>({vehicle_id:row.VehicleID,vehicle_number:row['車番']||'',
  updated_at:row['更新日時']||null,vehicle_data:row})).sort((a,b)=>a.vehicle_id.localeCompare(b.vehicle_id));
}

function GF3_MobileVehiclePage_(rows,parameters){
 const cursor=parameters?.cursor||'';
 if(cursor&&!/^V9\d{5}$/.test(cursor))throw Error('gf3_mobile_bad_cursor');
 const requested=parameters?.limit;
 if(requested!==undefined&&!/^\d{1,3}$/.test(String(requested)))throw Error('gf3_mobile_bad_limit');
 const limit=Math.min(100,Math.max(1,Number(requested??100)));
 const remaining=rows.filter(row=>row.vehicle_id>cursor);
 const vehicles=remaining.slice(0,limit);
 return {vehicles,nextCursor:remaining.length>limit?vehicles[vehicles.length-1].vehicle_id:null};
}

function GF3_MobileVehicleLinks_(book,vehicles){
 return {items:vehicles.map(row=>{
  const vehicle=GF3_AssignmentFixtureRow_(book,'車両台帳','VehicleID',row.VehicleID,GF3_MEDIA_FIELDS_);
  return {vehicle_id:row.VehicleID,links:GF3_ReadCanonicalMedia_(vehicle)};
 })};
}

function GF3_MobileWaitingRows_(rows){
 return rows.map(({LINE受付ID,受付識別子,...row})=>row);
}

function GF3_MobileReadApi_(route,parameters){
 const book=GF3_DocumentUiOwner_();
 if(!GF3_MOBILE_READ_ROUTES_.includes(route))throw Error('gf3_mobile_route_denied');
 const snapshot=GF3_ReadFixtureSnapshot_(book);
 const source=snapshot.sheets;
 if(route==='gf3-mobile-namechange-read')return {items:GF3_MobileWaitingRows_(source['名変待ち管理']),syncedAt:new Date().toISOString()};
 if(route==='gf3-mobile-vehicle-links-read')return GF3_MobileVehicleLinks_(book,source['車両台帳']);
 return GF3_MobileVehiclePage_(GF3_MobileVehicleRows_(source['車両台帳']),parameters);
}

/** One authorized snapshot for the existing staff page. No HTTP credential forwarding. */
function GF3_ReadMobileFixtureData(){
 const book=GF3_DocumentUiOwner_();
 const snapshot=GF3_ReadFixtureSnapshot_(book);
 const source=snapshot.sheets;
 return {environment:snapshot.environment,actualWriteEnabled:snapshot.actualWriteEnabled,
  monthlyReportUrl:snapshot.monthlyReportUrl,
  vehicles:GF3_MobileVehicleRows_(source['車両台帳']),waiting:GF3_MobileWaitingRows_(source['名変待ち管理']),
  drivers:source['ドライバーマスター'],links:GF3_MobileVehicleLinks_(book,source['車両台帳']).items};
}
