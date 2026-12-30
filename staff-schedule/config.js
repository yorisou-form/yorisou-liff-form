// 配信時に環境と中継先を設定する。認証情報は置かない。
(() => {
  if (window.STAFF_SCHEDULE_ENV === undefined && window.STAFF_SCHEDULE_CONFIG) return;
  const env = window.STAFF_SCHEDULE_ENV ?? 'test';
  const profiles = {
    test: {endpoint:'', allowedHosts:[], allowedRedirectHosts:[]},
    prod: {
      endpoint: 'https://script.google.com/macros/s/AKfycbzMHv2CTbCxAB4vxDeyXj_n_qb_KWCVTSJrVtD2km0VCU4bBZv9_1Y3mvdRPgaH1ig/exec',
      allowedHosts: ['script.google.com'],
      allowedRedirectHosts: ['script.googleusercontent.com']
    }
  };
  const profile = env === 'test' || env === 'prod' ? profiles[env] : {endpoint:''};
  window.STAFF_SCHEDULE_CONFIG = {env, redirectMode:'follow', ...profile};
})();
