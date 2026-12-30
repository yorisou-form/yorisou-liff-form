function staffRelayConfig_() {
  const p = PropertiesService.getScriptProperties().getProperties();
  return {
    enabled: p.STAFF_SCHEDULE_ENABLED === 'true',
    env: p.STAFF_SCHEDULE_ENV,
    hosts: (p.STAFF_ALLOWED_HOSTS || "").split(",").map(h => h.trim().toLowerCase()),
    url: p.STAFF_SCHEDULE_GYOMU_URL,
    credential: p.STAFF_SCHEDULE_RELAY_SECRET
  };
}
