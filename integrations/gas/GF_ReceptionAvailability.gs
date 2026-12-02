/** 台帳A列の空車には、納車待ちの割当車両も含まれる。案内・仮押さえはこの判定を使う。 */
function GF_ReceptionVehicleIsAvailable_(headers, row) {
  const read = name => {
    const index = headers.indexOf(name);
    if (index < 0 || headers.lastIndexOf(name) !== index) throw Error('車両台帳の列を確認してください ' + name);
    return String(row[index] || '').trim();
  };
  return read('区分/ステータス') === '空車' &&
    !read('DriverID') && !read('現在使用者') && !read('管理区分');
}
