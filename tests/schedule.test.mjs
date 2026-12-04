import test from "node:test";
import assert from "node:assert/strict";
import { collectDue, defaultSettings, loadSettings, nextCustomReminderAt, removeCustomReminder, updateFocus } from "../src/reminders/schedule.ts";

function at(year, month, date, hour, minute) {
  return new Date(year, month - 1, date, hour, minute);
}

test("lunch defaults to 11:00, appears once daily, and accepts a custom time", () => {
  const settings = defaultSettings(at(2026, 11, 20, 8, 0));
  assert.equal(settings.lunchTime, "11:00");
  const first = collectDue(settings, at(2026, 11, 20, 11, 0));
  assert.deepEqual(first.due.map((event) => event.kind), ["lunch"]);
  assert.equal(first.due[0].title, "午饭时间到啦");
  const second = collectDue(first.settings, at(2026, 11, 20, 11, 1));
  assert.equal(second.due.length, 0);
  const tomorrow = collectDue(second.settings, at(2026, 11, 21, 11, 0));
  assert.equal(tomorrow.due.filter((event) => event.kind === "lunch").length, 1);
  const custom = defaultSettings(at(2026, 11, 22, 8, 0));
  custom.lunchTime = "12:15";
  assert.equal(collectDue(custom, at(2026, 11, 22, 12, 14)).due.length, 0);
  assert.equal(collectDue(custom, at(2026, 11, 22, 12, 15)).due[0].kind, "lunch");
  assert.equal(collectDue(custom, at(2026, 11, 22, 12, 46)).due.length, 0);
});

test("existing settings gain the new lunch time without losing other choices", () => {
  const previousStorage = globalThis.localStorage;
  const saved = { ...defaultSettings(at(2026, 11, 20, 8, 0)), drinkMinutes: 45 };
  delete saved.lunchTime;
  globalThis.localStorage = { getItem: () => JSON.stringify(saved) };
  try {
    const migrated = loadSettings(at(2026, 11, 20, 8, 0));
    assert.equal(migrated.lunchTime, "11:00");
    assert.equal(migrated.drinkMinutes, 45);
  } finally {
    globalThis.localStorage = previousStorage;
  }
});

test("check-in keeps the original headline at both daily times", () => {
  const settings = defaultSettings(at(2026, 11, 20, 8, 0));
  const morning = collectDue(settings, at(2026, 11, 20, 9, 0));
  assert.equal(morning.due.find((event) => event.kind === "checkin")?.title, "叮～打卡");
  const evening = collectDue(morning.settings, at(2026, 11, 20, 18, 0));
  assert.equal(evening.due.find((event) => event.kind === "checkin")?.title, "叮～打卡");
});

test("focus suppresses routine reminders and restarts intervals on exit", () => {
  const start = at(2026, 11, 20, 8, 0);
  const settings = updateFocus(defaultSettings(start), true, start);
  assert.equal(collectDue(settings, at(2026, 11, 20, 11, 30)).due.length, 0);
  const resumed = updateFocus(settings, false, at(2026, 11, 20, 12, 0));
  assert.equal(resumed.nextEyeAt, at(2026, 11, 20, 12, 40).getTime());
  assert.equal(resumed.nextDrinkAt, at(2026, 11, 20, 13, 0).getTime());
});

test("sleeping through interval reminders skips stale popups", () => {
  const settings = defaultSettings(at(2026, 11, 20, 8, 0));
  const result = collectDue(settings, at(2026, 11, 20, 10, 0));
  assert.equal(result.due.filter((event) => event.kind === "eye" || event.kind === "drink").length, 0);
  assert.equal(result.settings.nextEyeAt, at(2026, 11, 20, 10, 40).getTime());
});

test("monthly custom reminder clamps day 31 to a short month's last day", () => {
  const now = at(2027, 2, 28, 10, 0);
  const settings = defaultSettings(now);
  settings.customReminders = [{
    id: "monthly",
    title: "月底回顾",
    hour: 10,
    minute: 0,
    repeat: "monthly",
    dayOfMonth: 31,
    advanceMinutes: [0],
    enabled: true,
  }];
  assert.equal(collectDue(settings, now).due.filter((event) => event.kind === "custom").length, 1);
});

test("one-week advance notice fires on the correct day", () => {
  const now = at(2026, 11, 20, 9, 0);
  const target = at(2026, 11, 27, 9, 0);
  const settings = defaultSettings(now);
  settings.customReminders = [{
    id: "once",
    title: "重要事项",
    hour: 9,
    minute: 0,
    repeat: "once",
    date: `${target.getFullYear()}-${String(target.getMonth() + 1).padStart(2, "0")}-${String(target.getDate()).padStart(2, "0")}`,
    advanceMinutes: [10080],
    enabled: true,
  }];
  assert.equal(collectDue(settings, now).due.filter((event) => event.kind === "custom").length, 1);
});

test("custom menu shows the next local occurrence, including distant one-time dates", () => {
  const now = at(2026, 11, 20, 13, 0);
  const daily = { id: "daily", title: "喝药", hour: 12, minute: 0, repeat: "daily", advanceMinutes: [0], enabled: true };
  assert.equal(nextCustomReminderAt(daily, now)?.getTime(), at(2026, 11, 21, 12, 0).getTime());
  const weekly = { ...daily, repeat: "weekly", weekdays: [1] };
  assert.equal(nextCustomReminderAt(weekly, now)?.getTime(), at(2026, 11, 23, 12, 0).getTime());
  const once = { ...daily, repeat: "once", date: "2028-01-01" };
  assert.equal(nextCustomReminderAt(once, now)?.getTime(), at(2028, 1, 1, 12, 0).getTime());
  assert.equal(nextCustomReminderAt({ ...daily, advanceMinutes: [0, 5] }, at(2026, 11, 20, 11, 50))?.getTime(), at(2026, 11, 20, 11, 55).getTime());
  assert.equal(nextCustomReminderAt({ ...once, date: "2025-01-01" }, now), null);
});

test("deleting one custom reminder preserves the rest, including legacy duplicate IDs", () => {
  const base = { title: "提醒", hour: 18, minute: 0, repeat: "daily", advanceMinutes: [0], enabled: true };
  const oldReminders = [
    { ...base, id: "old", title: "第一条" },
    { ...base, id: "old", title: "第二条" },
    { ...base, id: "third", title: "第三条" },
  ];
  const previousStorage = globalThis.localStorage;
  let saved = JSON.stringify({ ...defaultSettings(), customReminders: oldReminders });
  globalThis.localStorage = { getItem: () => saved, setItem: (_key, value) => { saved = value; } };
  try {
    const reminders = loadSettings().customReminders;
    assert.equal(new Set(reminders.map((item) => item.id)).size, 3);
    assert.deepEqual(loadSettings().customReminders.map((item) => item.id), reminders.map((item) => item.id));
    const remaining = removeCustomReminder(reminders, reminders[1].id);
    assert.deepEqual(remaining.map((item) => item.title), ["第一条", "第三条"]);
    assert.equal(removeCustomReminder(remaining, "missing"), remaining);
  } finally {
    globalThis.localStorage = previousStorage;
  }
});
