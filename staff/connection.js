const StaffConnection = (() => {
  async function open({liffId,endpoint}) {
    if (!liffId || !/^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(endpoint))
      throw Error('接続設定を確認してください。');
    await new Promise((resolve,reject) => {
      const sdk = document.createElement('script');
      sdk.src = 'https://static.line-scdn.net/liff/edge/2/sdk.js';
      sdk.onload = resolve;
      sdk.onerror = () => reject(Error('LINEを読み込めません。'));
      document.head.append(sdk);
    });
    await liff.init({liffId});
    if (!liff.isLoggedIn()) {
      liff.login();
      return;
    }
    return async (action,params = {}) => {
      const idToken = liff.getIDToken();
      if (!idToken) throw Error('LINEに再ログインしてください。');
      let result;
      try {
        const response = await fetch(endpoint,{
          method:'POST',credentials:'omit',referrerPolicy:'no-referrer',
          headers:{'Content-Type':'text/plain;charset=UTF-8'},
          body:JSON.stringify({...params,action,idToken})
        });
        if (!response.ok) throw Error();
        result = await response.json();
        if (typeof result?.ok !== 'boolean') throw Error();
      } catch {
        throw Error('通信結果を確認できません。入力を変えずに再試行してください。');
      }
      if (!result.ok) throw Error(result.error);
      return result;
    };
  }
  return {open};
})();
