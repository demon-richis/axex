const { getPollingConfig, MAX_TIMER_MS } = require("../config/polling");
const { isActive, onActivity } = require("./activity");
const dbHealth = require("./dbHealth");
const { logDeduplicated } = require("./logDeduplicator");

const dueWakeups = new Map();
let activeController = null;
let roleRetryWakeup = null;

function scheduleDueWakeup(key, dueAt, job) {
  const existing = dueWakeups.get(key);
  if (existing) {
    existing.stopped = true;
    if (existing.timer) {
      if (activeController) activeController.clearDue(existing);
      else clearTimeout(existing.timer);
    }
  }
  const wakeup = { dueAt: new Date(dueAt).getTime() + 5_000, job, timer: null, stopped: false };
  dueWakeups.set(key, wakeup);
  if (activeController) activeController.armDue(key, wakeup);
}

function scheduleRoleRetryWakeup(delayMs = 0) {
  roleRetryWakeup?.(Math.max(0, Number(delayMs) || 0));
}

function createBackgroundPolling(options) {
  const config = options.config || getPollingConfig();
  const setIntervalFn = options.setInterval || setInterval;
  const clearIntervalFn = options.clearInterval || clearInterval;
  const setTimeoutFn = options.setTimeout || setTimeout;
  const clearTimeoutFn = options.clearTimeout || clearTimeout;
  const now = options.now || Date.now;
  const jobs = [
    ["case sweeps", options.sweep],
    ["role retries", options.processRetries],
    ["guild heartbeat", options.heartbeat],
    ["outbox poll", options.pollOutbox],
    ["honeypot cleanup", options.cleanup],
  ];
  let modeTimer = null;
  let sweepTimer = null;
  let retryTimer = null;
  let outboxTimer = null;
  let inFlight = null;
  let jobInFlight = null;
  const pendingJobs = new Map();
  let stopped = false;
  let removeActivityListener = null;
  let retryKickTimer = null;
  let lastCleanupAt = -24 * 60 * 60_000;

  async function checkHoneypotCleanup() {
    const due = now() - lastCleanupAt >= 24 * 60 * 60_000;
    await options.cleanup?.({ due });
    if (due && typeof options.cleanup === "function") lastCleanupAt = now();
  }

  async function runJob(name, job) {
    if (stopped || typeof job !== "function") return;
    if (pendingJobs.has(name)) return pendingJobs.get(name);
    const execution = (async () => {
      while (jobInFlight && !stopped) await jobInFlight;
      if (stopped) return;
      if (dbHealth.isDbUnavailable() && !(await dbHealth.runProbe())) return;
      if (dbHealth.isDbUnavailable()) return;
      const currentJob = (async () => {
      try {
        await job();
      } catch (error) {
        dbHealth.noteDbError(error);
        if (!dbHealth.isDbQuotaError(error)) {
          const message = error?.message || "unknown";
          logDeduplicated(console, "error", `background:${name}:${message}`, `[BackgroundPolling] ${name} failed:`, message);
        }
      }
      })();
      jobInFlight = currentJob;
      try {
        await currentJob;
      } finally {
        if (jobInFlight === currentJob) jobInFlight = null;
      }
    })();
    pendingJobs.set(name, execution);
    try {
      return await execution;
    } finally {
      if (pendingJobs.get(name) === execution) pendingJobs.delete(name);
    }
  }

  function runAll() {
    if (stopped || inFlight) return inFlight || Promise.resolve();
    inFlight = (async () => {
      if (jobInFlight) await jobInFlight;
      if (dbHealth.isDbUnavailable() && !(await dbHealth.runProbe())) return;
      for (const [name, job] of jobs) {
        if (stopped || dbHealth.isDbUnavailable()) break;
        if (name === "honeypot cleanup") {
          await runJob(name, checkHoneypotCleanup);
          continue;
        }
        await runJob(name, job);
      }
    })().finally(() => { inFlight = null; });
    return inFlight;
  }

  function clearModeTimers() {
    if (modeTimer) clearIntervalFn(modeTimer);
    if (sweepTimer) clearIntervalFn(sweepTimer);
    if (retryTimer) clearIntervalFn(retryTimer);
    if (outboxTimer) clearIntervalFn(outboxTimer);
    modeTimer = sweepTimer = retryTimer = outboxTimer = null;
  }

  function enterActive() {
    if (stopped || sweepTimer) return;
    clearModeTimers();
    sweepTimer = setIntervalFn(() => void runJob("case sweeps", async () => {
      await options.sweep?.();
      if (!dbHealth.isDbUnavailable()) await options.heartbeat?.();
      if (!dbHealth.isDbUnavailable()) await checkHoneypotCleanup();
    }), config.sweepActiveIntervalMs);
    retryTimer = setIntervalFn(() => void runJob("role retries", options.processRetries), config.roleRetryIntervalMs);
    outboxTimer = setIntervalFn(() => void runJob("outbox poll", options.pollOutbox), config.outboxPollSeconds * 1000);
    sweepTimer.unref?.();
    retryTimer.unref?.();
    outboxTimer.unref?.();
    modeTimer = setIntervalFn(() => {
      if (!isActive(now(), config.activeWindowMs)) enterIdle();
    }, Math.min(config.activeWindowMs, 60_000));
    modeTimer.unref?.();
  }

  function enterIdle() {
    if (stopped || (!sweepTimer && modeTimer)) return;
    clearModeTimers();
    modeTimer = setIntervalFn(() => void runAll(), Math.min(config.maintenanceIntervalMs, config.heartbeatIntervalMs));
    modeTimer.unref?.();
  }

  function armDue(key, wakeup) {
    if (stopped || wakeup.stopped) return;
    const delay = Math.min(MAX_TIMER_MS, Math.max(0, wakeup.dueAt - now()));
    wakeup.timer = setTimeoutFn(() => {
      if (stopped || wakeup.stopped) return;
      if (now() < wakeup.dueAt) {
        armDue(key, wakeup);
        return;
      }
      dueWakeups.delete(key);
      const callback = {
        memberTimeout: options.sweepMemberTimeouts,
        reviewTimeout: options.sweepReviewTimeouts,
        menuExpiry: options.sweepMenus,
        caseExpiry: options.sweep,
      }[wakeup.job];
      void runJob(`due ${wakeup.job}`, callback);
    }, delay);
    wakeup.timer.unref?.();
  }

  function clearDue(wakeup) {
    if (wakeup.timer) clearTimeoutFn(wakeup.timer);
    wakeup.timer = null;
  }

  function scheduleRetry(delayMs) {
    if (stopped || typeof options.processRetries !== "function") return;
    if (retryKickTimer) clearTimeoutFn(retryKickTimer);
    retryKickTimer = setTimeoutFn(() => {
      retryKickTimer = null;
      void runJob("role retries", options.processRetries);
    }, Math.min(MAX_TIMER_MS, Math.max(0, delayMs)));
    retryKickTimer.unref?.();
  }

  function start() {
    if (activeController && activeController !== controller) activeController.stop();
    stopped = false;
    activeController = controller;
    roleRetryWakeup = scheduleRetry;
    removeActivityListener = onActivity(() => enterActive());
    for (const [key, wakeup] of dueWakeups) armDue(key, wakeup);
    void runAll();
    if (isActive(now(), config.activeWindowMs)) enterActive();
    else enterIdle();
    return controller;
  }

  function stop() {
    stopped = true;
    clearModeTimers();
    removeActivityListener?.();
    removeActivityListener = null;
    if (retryKickTimer) clearTimeoutFn(retryKickTimer);
    retryKickTimer = null;
    for (const wakeup of dueWakeups.values()) {
      wakeup.stopped = true;
      if (wakeup.timer) clearTimeoutFn(wakeup.timer);
    }
    dueWakeups.clear();
    if (activeController === controller) activeController = null;
    if (roleRetryWakeup === scheduleRetry) roleRetryWakeup = null;
    return Promise.allSettled([...pendingJobs.values(), ...(inFlight ? [inFlight] : [])]);
  }

  const controller = {
    start,
    stop,
    runAll,
    armDue,
    clearDue,
    get inFlight() { return inFlight; },
  };
  return controller;
}

module.exports = {
  createBackgroundPolling,
  scheduleDueWakeup,
  scheduleRoleRetryWakeup,
};
