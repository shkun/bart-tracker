"""Tests of the weekly timetable update: npm run test:timetable"""
import copy, unittest

import update_timetable as u

HELD = u.load()
TODAY = u.first_day(HELD)
START = u.shift(u.last_day(HELD), 1)

def following(weeks=0):
    """A made-up next timetable: the last one again, starting the day after it ends."""
    new = copy.deepcopy(HELD)
    last = [s for s in new['services'] if s['end'] >= u.shift(u.last_day(HELD), -6)]
    begin = u.date(min(s['start'] for s in last))
    # Whole weeks, so that weekdays stay weekdays.
    days = -(-(u.date(START) - begin).days // 7) * 7 + weeks * 7
    for s in last:
        s['start'], s['end'] = u.shift(s['start'], days), u.shift(s['end'], days)
        s['add'], s['drop'] = [], []
    new['services'] = last
    return new

class Update(unittest.TestCase):
    def rejects(self, new, why):
        with self.assertRaisesRegex(u.Rejected, why):
            u.update(HELD, new, TODAY)

    def test_changes_over_on_the_day_the_new_one_starts(self):
        new = following()
        out = u.update(HELD, new, TODAY)
        cut = u.first_day(new)
        for n in range(-10, 10):
            day = u.shift(cut, n)
            self.assertEqual(u.trips_on(out, day), u.trips_on(HELD if n < 0 else new, day), day)
        self.assertEqual(u.last_day(out), u.last_day(new))

    def test_same_timetable_again_is_nothing_new(self):
        new = following()
        out = u.update(HELD, new, TODAY)
        self.assertIsNone(u.update(out, new, TODAY))
        self.assertIsNone(u.update(out, new, u.shift(u.first_day(new), 30)))

    def test_a_corrected_timetable_replaces_the_first_one(self):
        new = following()
        out = u.update(HELD, new, TODAY)
        fixed = copy.deepcopy(new)
        for s in fixed['services']:
            s['trips'] = s['trips'][1:]
        again = u.update(out, fixed, TODAY)
        self.assertEqual(u.trips_on(again, START), u.trips_on(fixed, START))
        self.assertEqual(len(again['services']), len(out['services']))

    def test_leaves_out_timetables_that_have_ended(self):
        new = following()
        out = u.update(HELD, new, u.shift(u.first_day(new), 7))
        self.assertEqual(len(out['services']), len(new['services']))
        self.assertLessEqual(len(out['patterns']), len(HELD['patterns']))

    def test_refuses_a_new_station_or_line_change(self):
        new = following()
        new['stations']['NEWS'] = ['New Station', 0, 0]
        new['lines']['BLUE'] = new['lines']['BLUE'] + ['NEWS']
        self.rejects(new, 'New station: NEWS; The blue line has different stations')

    def test_refuses_a_missing_station(self):
        new = following()
        del new['stations']['EMBR']
        self.rejects(new, 'Missing station: EMBR')

    def test_refuses_strange_travel_times(self):
        new = following()
        for p in new['patterns']:
            p[3] = [t * 3 for t in p[3]]
        self.rejects(new, 'takes .* seconds, and took')

    def test_refuses_a_line_without_trips(self):
        new = following()
        for s in new['services']:
            s['trips'] = [x for x in s['trips'] if new['patterns'][x[0]][0] != 'RED']
        self.rejects(new, '0 red trips on a Monday')

    def test_refuses_days_without_trains(self):
        self.rejects(following(weeks=2), 'No trains on')

    def test_refuses_an_older_timetable(self):
        new = following()
        for s in new['services']:
            s['start'], s['end'] = u.shift(s['start'], -371), u.shift(s['end'], -371)
        self.rejects(new, 'before the one in use')

    def test_says_when_the_timetable_has_ended(self):
        with self.assertRaisesRegex(u.Rejected, 'has not posted the next one'):
            u.update(HELD, HELD, u.shift(u.last_day(HELD), 1))

if __name__ == '__main__':
    unittest.main()
