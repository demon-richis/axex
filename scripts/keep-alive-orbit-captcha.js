const ORBIT_HEALTH_URL = "https://axex-orbit.onrender.com/health/live";
const PING_INTERVAL_MS = 10 * 60 * 1000;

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

void pingOrbitCaptcha();
setInterval(() => void pingOrbitCaptcha(), PING_INTERVAL_MS);
console.log("[Orbit Captcha KeepAlive] enabled every 10 minute(s)");
