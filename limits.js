// Keeps a public phone number from running up a large bill.
// Counts live in memory, so they start again if the server restarts.
const MINUTE = 60_000;

export function createLimits({ maxCalls, maxCallMinutes, dailyMinutes }, now = Date.now) {
  const active = new Map();
  let day = "";
  let usedToday = 0;
  function rollOver() {
    const today = new Date(now()).toISOString().slice(0, 10);
    if (today !== day) [day, usedToday] = [today, 0];
  }
  return {
    maxCallMs: maxCallMinutes * MINUTE,
    hasRoom() {
      rollOver();
      let used = usedToday;
      for (const startedAt of active.values()) used += now() - startedAt;
      return active.size < maxCalls && used < dailyMinutes * MINUTE;
    },
    started(callSid) { active.set(callSid, now()); },
    ended(callSid) {
      if (!active.has(callSid)) return;
      rollOver();
      usedToday += now() - active.get(callSid);
      active.delete(callSid);
    },
  };
}
