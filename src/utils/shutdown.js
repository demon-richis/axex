function createShutdownCoordinator({ drain, close, timeoutMs = 25_000, logger = console }) {
  let shutdownPromise = null;
  return function shutdown() {
    if (shutdownPromise) return shutdownPromise;
    shutdownPromise = (async () => {
      let timeout;
      const timedOut = new Promise((resolve) => {
        timeout = setTimeout(() => resolve(false), timeoutMs);
        timeout.unref?.();
      });
      try {
        const drained = await Promise.race([Promise.resolve().then(drain).then(() => true), timedOut]);
        if (!drained) logger.error("[Axex] Shutdown drain timed out; unfinished durable jobs remain reclaimable after their leases expire.");
      } catch (error) {
        logger.error("[Axex] Shutdown drain failed:", error?.code || error?.name || "unknown");
      } finally {
        clearTimeout(timeout);
        await close();
      }
    })();
    return shutdownPromise;
  };
}

module.exports = { createShutdownCoordinator };
