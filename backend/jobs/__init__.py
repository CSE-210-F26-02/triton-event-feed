"""
Background jobs that main.py starts next to the web server and stops with
it: expiry.py (tells subscribers an event ended, then purges it) and
ical_poll.py (re-imports the operator's iCal feeds). Each runs forever and
logs, rather than raises, a failed round.
"""
