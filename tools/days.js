// Days for the tests, taken from the saved timetable, so that the tests still work when it is updated.
global.window ||= {};
require('../public/schedule.js');
const S = window.SCHEDULE;
const lastDate = S.services.reduce((m, s) => (s.end > m ? s.end : m), '');
const DAY = 86400e3, noon = date => Date.parse(date.replace(/(....)(..)(..)/, '$1-$2-$3') + 'T12:00:00Z');
const text = ms => new Date(ms).toISOString().slice(0, 10).replace(/-/g, '');

// The last ordinary Sunday (0), Monday (1) and so on that the timetable covers, as yyyymmdd.
function last(weekday) {
  for (let ms = noon(lastDate); ; ms -= DAY)
    if (new Date(ms).getUTCDay() === weekday && !S.services.some(s => s.add.includes(text(ms)) || s.drop.includes(text(ms)))) return text(ms);
}
const later = (date, days) => text(noon(date) + days * DAY);
// The moment when clocks in the Bay Area show this time, in summer or winter.
function at(date, time) {
  const utc = Date.parse(date.replace(/(....)(..)(..)/, '$1-$2-$3') + 'T' + time + 'Z');
  const hour = ms => +new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', hourCycle: 'h23', hour: 'numeric' }).format(ms);
  return [7, 8].map(h => utc + h * 3600e3).find(ms => hour(ms) === +time.slice(0, 2));
}
module.exports = { S, lastDate, last, later, at };
