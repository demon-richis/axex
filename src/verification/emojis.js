// Axex custom emoji catalog. IDs and names must match the Discord emoji assets.
const emoji = (name, id, animated = false) =>
  animated ? `<a:${name}:${id}>` : `<:${name}:${id}>`;

const E = {
  support: emoji('Axex_Support', '1581579869639409704'),
  admin: emoji('Axex_Admin', '1581589407071215677'),
  staff: emoji('Axex_Staff', '1581592825169059912'),
  antiNuke: emoji('Anti_Nuke', '1581594604455723099'),
  verify: emoji('Axex_Verify', '1581603755085013003'),
  antiRaid: emoji('Anti_Raid', '1581605351898222663'),
  idCard: emoji('Axex_ID', '1581728981374210199'),
  webhook: emoji('Axex_Webhook', '1581729594673991882'),
  vpn: emoji('Axex_Vpn', '1581730312524796024'),
  timeout: emoji('Axex_Timeout', '1581734407658803270'),
  role: emoji('Axex_Role', '1581734995989635244'),
  newAccount: emoji('Axex_New_Account', '1581735390870765670'),
  logs: emoji('Axex_Logs', '1581735953062690846'),
  kick: emoji('Axex_Kick', '1581736656011001947'),
  honeypot: emoji('Axex_Honeypot', '1581737506511134790'),
  channel: emoji('Axex_Channel', '1581738015599108187'),
  ban: emoji('Axex_Ban', '1581738671705555024'),
  warning: emoji('Axex_Warning', '1581739046873473086'),
  success: emoji('Axex_Success', '1581739368790622399'),
  server: emoji('Axex_Server', '1582353288375050341'),
  quarantine: emoji('Axex_Quarantine', '1582354651192365247'),
  help: emoji('Axex_Help', '1582355100045680783'),
  failed: emoji('Axex_Failed', '1582355774368121006'),
  cooldown: emoji('Axex_Cooldown', '1582357109025148938'),
  arrow: emoji('Axex_Arrow', '1582357531345424384'),
  user: emoji('Axex_User', '1582358001032106164'),
  loading: emoji('Axex_Loading', '1582359118755274904', true),
  link: emoji('Axex_Link', '1582359646398582926'),
  creation: emoji('Axex_Create', '1582360258184216636'),
  owner: emoji('Axex_Owner', '1582360871949312061'),
  bot: emoji('Axex_Bot', '1582361538038202471'),
  protected: emoji('Axex_Protected', '1582362421367152752'),
  reminder: emoji('Axex_Reminder', '1582363120679129159'),
  scan: emoji('Axex_Scan', '1582363957899829380'),
  captcha: emoji('Axex_Captcha', '1582782941916958762'),
  pending: emoji('Axex_Panding', '1582372695729774592'),
  unverified: emoji('Axex_Unverified', '1582374587214077992'),
  suspicious: emoji('Axex_Suspicious', '1582382895115542618'),
  verified: emoji('Axex_Verified', '1582390076405448716'),
  // The invisible spacer intentionally retains its existing emoji ID.
  invisible: emoji('axex_invisible', '1555969322902495283'),
};

// Compatibility aliases used by existing message and logging modules.
Object.assign(E, {
  memberjoined: E.user,
  id: E.idCard,
  error: E.warning,
  unsuccessful: E.failed,
});

E.fallback = {
  support: '🆘', admin: '🛡️', staff: '🧑‍💼', creation: '🗓️', owner: '👑', bot: '🤖',
  protected: '🛡️', reminder: '💡', scan: '🔎', captcha: '🧩', verify: '✅', server: '🏠',
  quarantine: '🚫', unverified: '🚫', help: '❔', failed: '❌', cooldown: '⏳', pending: '⌛',
  arrow: '➜', user: '👤', loading: '🔄', link: '🔗', warning: '⚠️', success: '✅',
  verified: '✅', suspicious: '🔎', timeout: '⌛', role: '🎭', vpn: '🌐', logs: '📋',
  antiRaid: '🚨', antiNuke: '💥',
};

module.exports = E;
