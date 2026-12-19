import { VEHICLE_HEADERS } from './vehicle-schema.mjs';

const fieldIndexes = names => names.map(name => {
  const index = VEHICLE_HEADERS.indexOf(name);
  if (index < 0) throw new Error('Unknown vehicle UI field: ' + name);
  return index;
});

export const groups = [
  ['基本・車両情報', fieldIndexes([
    'VehicleID','区分/ステータス','管理区分','管轄','車番','車体番号','車種','カラー','所在地','稼働拠点',
    '駆動','所有者','スペア','カギNo.','タイヤサイズ','走行距離(km)','仕入れ値','GPS番号','GPS有無',
    '仕入れ日/会場','保険会社','免責','備考','メモ'
  ])],
  ['使用者・契約情報', fieldIndexes([
    '現在使用者','DriverID','前使用者','前々使用者','フリガナ','電話番号','紹介元','所属会社名','稼働エリア',
    '契約者メールアドレス','緊急連絡先氏名','緊急連絡先メールアドレス','ドライバーステータス','ドライバー備考'
  ])]
];

export const section = {
  action: fieldIndexes(['引渡し','代車開始日','代車貸出先','代車貸出エリア','代車貸出備考','代車返却日','返却日','返却/12点検','代車優先順位']),
  schedule: fieldIndexes(['納車予定日','返却予定日','代車予定日','代車返却予定日','12点検予定日','車検予定日','名変予定日','板金予定日','整備予定日','車検満了日','名義変更日']),
  files: fieldIndexes(['車両画像','車両フォルダ','フォルダ備考','📄 最新車両書類','📁 車両書類フォルダ']),
  history: fieldIndexes(['更新日時','予定反映状況','返却/12点検_備考'])
};

export function validateVehicleUiMap() {
  const mapped = [...groups.flatMap(([, indices]) => indices), ...Object.values(section).flat()];
  const duplicates = mapped.filter((index, i) => mapped.indexOf(index) !== i);
  const missing = VEHICLE_HEADERS.map((_, index) => index).filter(index => !mapped.includes(index));
  const extra = mapped.filter(index => !Number.isInteger(index) || index < 0 || index >= VEHICLE_HEADERS.length);
  return { ok: mapped.length === VEHICLE_HEADERS.length && !duplicates.length && !missing.length && !extra.length, mappedCount: mapped.length, duplicates, missing, extra };
}
