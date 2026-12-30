// 配信時に環境と中継先を設定する。認証情報は置かない。
(() => {
  if (window.STAFF_SCHEDULE_ENV === undefined && window.STAFF_SCHEDULE_CONFIG) return;
  const env = window.STAFF_SCHEDULE_ENV ?? 'test';
  const profiles = {
    test: {endpoint:'', allowedHosts:[], allowedRedirectHosts:[]},
    prod: {endpoint:'', allowedHosts:[], allowedRedirectHosts:[]}
  };
  const profile = env === 'test' || env === 'prod' ? profiles[env] : {endpoint:''};
  window.STAFF_SCHEDULE_CONFIG = {env, redirectMode:'follow', ...profile};
})();
