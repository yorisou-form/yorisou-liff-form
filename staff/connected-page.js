// 接続用HTMLだけに許可先を設定。初期配布の index.html は通信禁止のまま。
const fs = require('node:fs');
const html = fs.readFileSync(__dirname+'/index.html','utf8')
  .replace("script-src 'self'", "script-src 'self' https://static.line-scdn.net")
  .replace("connect-src 'none'", "connect-src https://api.line.me https://access.line.me https://liff.line.me https://script.google.com https://script.googleusercontent.com")
  .replace('通信なし・テスト用','接続設定を確認中')
  .replace('本人の予定にテスト登録','本人の予定に登録')
  .replace('架空データのみ使用してください。再読み込みで消去されます。','本人のカレンダーに確定登録します。')
  .replace('<main>', '<main data-connected="true">');
if (require.main === module) process.stdout.write(html);
module.exports = html;
