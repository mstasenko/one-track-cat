#!/bin/sh
# The development desktop entry runs this. A click while an earlier development session still runs restarts it: that
# session may run main-process code older than the checkout (a blank window once main has moved on), and systemd-run
# refuses an existing unit name without a word, since the entry has no terminal. Stopping the unit closes the window
# through its usual session-save handshake; a session too broken to answer is killed after TimeoutStopSec.
unit=one-track-cat-dev
systemctl --user stop "$unit.service" 2>/dev/null
systemd-run --user --collect --quiet --unit="$unit" --property=TimeoutStopSec=20s --same-dir /usr/local/bin/npm run dev && exit 0
notify-send 'OneTrackCat Dev' "The development session did not start. See: journalctl --user -u $unit" 2>/dev/null
exit 1
