# Triton Event Feed

**Find out what's happening at UC San Diego right now.** Triton Event Feed is a free
web app that lists campus events (club meetings, pop-ups, talks, free food) on a
single feed and a map. Anyone at UCSD can post an event, and you can follow the
ones you care about to hear when they change.

**Open the app: <https://triton-event-feed.fly.dev>**

## Table of contents

- [What you can do](#what-you-can-do)
  - [Find events](#find-events)
  - [See them on a map](#see-them-on-a-map)
  - [Get there and save the date](#get-there-and-save-the-date)
  - [Follow events and get updates](#follow-events-and-get-updates)
  - [Post your own events](#post-your-own-events)
  - [Groups for clubs and orgs](#groups-for-clubs-and-orgs)
  - [Works on bad campus WiFi](#works-on-bad-campus-wifi)
- [Why use Triton Event Feed](#why-use-triton-event-feed)
- [Built on the AT Protocol](#built-on-the-at-protocol)
- [Getting started](#getting-started)
  - [1. Open the app](#1-open-the-app)
  - [2. Install it (optional)](#2-install-it-optional)
  - [3. Browse events, no account needed](#3-browse-events-no-account-needed)
  - [4. Log in with Bluesky to post and follow](#4-log-in-with-bluesky-to-post-and-follow)
  - [5. Post your first event](#5-post-your-first-event)
- [Privacy: what is public and what is not](#privacy-what-is-public-and-what-is-not)
- [Frequently asked questions](#frequently-asked-questions)
- [Getting help](#getting-help)
- [For developers](#for-developers)

## What you can do

### Find events

- **One feed of upcoming events**, grouped by day, soonest first. Each card shows
  the name, time, place and tags. Badges such as "Ending soon" tell you what's
  about to finish.
- **Filter the feed** by tag (for example `free food` or `music`), by group (a club
  or org), or by searching for any word.
- **Pick a day** with the quick choices (Today, Tomorrow, This weekend, All upcoming)
  or choose dates on the calendar.
- **Sort** by Soonest, Newest or **Near me**. Near me uses your location, which stays
  on your device (see [Privacy](#privacy-what-is-public-and-what-is-not)).
- All times are shown in Pacific time, UC San Diego's own time zone.

### See them on a map

Every event has a pin on the campus map. Click a pin, or an event in the list, to
open its details; the map moves to the event and highlights its pin. On a laptop the
list and the map sit side by side, and the layout adjusts to fit a phone. Light and
dark themes are both available.

### Get there and save the date

From any event:

- **Get directions** opens the location in Google Maps, Apple Maps or
  OpenStreetMap, or copies its coordinates.
- **Add to calendar** downloads a `.ics` file (Apple Calendar, Outlook) or adds the
  event to Google Calendar.

### Follow events and get updates

Press **Subscribe** on an event to follow it. If the host moves the room or changes
the time, you get a notification while the app is open, and catch up on anything you
missed the next time you open it. **My subscriptions** lists everything you follow;
you can unsubscribe from there.

### Post your own events

Press **Create event** to post one: a name, a start and end time, a place, a
description and some tags. Every event needs a map position: pick one of the
suggested places or addresses as you type the location, or press **Use my
location**.

- **Campus places are understood.** Type a building code and room such as
  `WLH 2005`, and the app suggests "Warren Lecture Hall 2005" and puts the pin in
  the right spot. Campus places and street addresses are suggested as you type.
- **Times in any U.S. time zone.** Pick the time zone you're thinking in; visitors
  see it in Pacific time.
- **Edit or delete it later.** Only you see the Edit and Delete buttons on your
  events. Everyone following your event is told about the change.
- **Post updates from Bluesky.** Give the event a hashtag (for example
  `ucsdhackathon`), and your Bluesky posts with that hashtag appear as updates on
  the event.
- Events tidy themselves away: once an event ends, followers are told, and it
  leaves the feed.

### Groups for clubs and orgs

Press **New group** to create a page for your club or organization, then add your
events to it. Visitors can open the group's page from any of its events to see
everything else it has coming up.

### Works on bad campus WiFi

Triton Event Feed keeps a copy of what you've already seen: the feed, events
you've opened, and the parts of the map you've looked at. If your connection drops,
the app still opens and shows those saved events, with a banner that says
"You're offline — showing saved events". Posting and subscribing need a connection,
so those buttons are dimmed until you're back online. Then the banner goes away and
fresh events load on their own.

## Why use Triton Event Feed

- **Everything on campus, in one place.** No more scrolling through a dozen club
  Instagram accounts and Discord servers.
- **Built for UCSD.** Building codes, campus places and Pacific time are understood
  out of the box.
- **You own your events.** Events are saved in your own Bluesky account, not in our
  database ([why](#built-on-the-at-protocol)). They stay yours even if this app goes away.
- **We never see your password or your location.** You log in on Bluesky's own
  page, and "Near me" is worked out on your device.
- **Works on slow or no connection.** On a repeat visit with no internet at all,
  your saved feed appears in well under a second.
- **Free, with nothing to download from an app store.** It runs in your browser, and
  you can install it like an app if you'd like.

## Built on the AT Protocol

Triton Event Feed is built on the **AT Protocol**, the same open network that
Bluesky runs on. You don't need to know how it works to use the app, but it's the
reason for a few things that make Triton Event Feed different from most apps:

- **One account, many apps.** You log in with your Bluesky account, the same one
  you may already use to post. There is no new account or password to create.
- **Your events belong to you.** When you post an event, it's saved in *your*
  account, not locked inside our app. If Triton Event Feed ever shut down, your
  events would still be in your account.
- **Not tied to one app.** Because events live on an open network, other apps could
  show them too, and you could switch to a different app without starting over.
- **Works with Bluesky.** Hosts can post updates on Bluesky with an event's hashtag,
  and they show up on the event here.

The trade-off: like a post on Bluesky, everything you post on the network is public
(see [Privacy](#privacy-what-is-public-and-what-is-not)).

## Getting started

### 1. Open the app

Go to **<https://triton-event-feed.fly.dev>** in any modern browser (Chrome, Safari,
Firefox or Edge) on your phone or computer.

### 2. Install it (optional)

Installing puts Triton Event Feed on your home screen or dock, opens it in its own
window, and lets it start even when you're offline.

| Device | How to install |
|---|---|
| iPhone or iPad (Safari) | Tap the **Share** button, then **Add to Home Screen** |
| Android (Chrome) | Tap the **⋮** menu, then **Install app** (or **Add to Home screen**) |
| Laptop or desktop (Chrome or Edge) | Click the install icon at the right end of the address bar, then **Install** |

### 3. Browse events, no account needed

You can browse, search, filter, view the map, get directions and add events to your
calendar without logging in.

### 4. Log in with Bluesky to post and follow

Posting events, creating groups and subscribing need an account, because your
events and subscriptions are saved in it. Triton Event Feed uses
[Bluesky](https://bsky.app) accounts, so there is no new password to remember.

1. No Bluesky account yet? Create one for free at <https://bsky.app>.
2. In Triton Event Feed, press **Log in**.
3. On the **Bluesky** tab, type your handle (for example `yourname.bsky.social`).
4. Bluesky's own sign-in page opens. Approve Triton Event Feed there, and you come
   back logged in.

The second tab, **App password**, is an alternative for accounts that can't use
the first method. You create an app password in Bluesky's settings; never use your
main Bluesky password there.

### 5. Post your first event

Press **Create event**, fill in the form and press **Create event** at the bottom of
the form to publish it. Your event
shows up in the feed within a few seconds. Share it, and anyone can subscribe to it
to hear about changes.

## Privacy: what is public and what is not

| What | Who can see it |
|---|---|
| Events and groups you post | **Everyone.** They are public records in your Bluesky account |
| Events you subscribe to | **Everyone.** Subscriptions are also public records in your Bluesky account |
| Your location ("Near me") | **Only your device.** It is never sent to us. (If you press **Use my location** while posting, that spot becomes the event's public location.) |
| Your Bluesky password | **Only Bluesky.** You log in on Bluesky's own page |
| Your notifications | **Only you.** The app proves who you are before showing them |

## Frequently asked questions

**Do I need an account to use it?**
No. Browsing, searching, the map, directions and calendar export all work without
one. You only need a (free) Bluesky account to post events, create groups or
subscribe.

**Is it free?**
Yes.

**I posted an event. Why isn't it in the feed yet?**
New events travel from your Bluesky account to the app over the network, which
usually takes a few seconds. Refresh the page if it hasn't shown up after a minute.

**Will I get notified when the app is closed?**
Not yet. Notifications arrive while the app is open, and anything you missed is
shown the next time you open it.

**Why can't I post while I'm offline?**
Posting saves the event to your Bluesky account, which needs the internet. The app
tells you so and lets you try again once you're back online.

**When do events disappear?**
Shortly after they end. Followers get an "ended" notice first. The event record
itself stays in the host's Bluesky account; it just leaves this app's feed.

## Getting help

- **Found a bug or have an idea?** Open an issue on GitHub:
  <https://github.com/CSE-210-F26-02/triton-event-feed/issues>. Say what you did,
  what you expected and what happened instead, and include your device and
  browser.
- **Trouble with your Bluesky account** (signing up, passwords, app passwords):
  see Bluesky's help at <https://bsky.social/about/support>.
- **Something wrong with an event** (wrong time, wrong place): contact the host.
  Their Bluesky handle is on the event.

## For developers

Want to run the app locally, understand how it works, or contribute? See
**[CONTRIBUTING.md](CONTRIBUTING.md)** for the architecture, codebase tour, coding
standards and setup guide.
