const ORBIT_HEALTH_URL = "https://axex-orbit.onrender.com/health/live";
const KEEPALIVE_INTERVAL_MINUTES = 10;

async function pingOrbitCaptcha() {
  try {
    const response = await fetch(ORBIT_HEALTH_URL, {
      signal: AbortSignal.timeout(10_000),
    });
    const log = response.ok ? console.log : console.warn;
    log(`[Orbit Captcha KeepAlive] ${response.status} ${ORBIT_HEALTH_URL}`);
  } catch (error) {
    console.warn(`[Orbit Captcha KeepAlive] failed: ${error.message}`);
  }
}

function startOrbitCaptchaKeepAlive() {
  const timer = setInterval(
    () => void pingOrbitCaptcha(),
    KEEPALIVE_INTERVAL_MINUTES * 60_000,
  );
  timer.unref?.();
  void pingOrbitCaptcha();
  console.log(
    `[Orbit Captcha KeepAlive] enabled every ${KEEPALIVE_INTERVAL_MINUTES} minute(s)`,
  );
  return timer;
}

module.exports = { pingOrbitCaptcha, startOrbitCaptchaKeepAlive };
